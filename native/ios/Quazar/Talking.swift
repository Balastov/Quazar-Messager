import AudioToolbox
import AVFoundation
import LiveKit
import LiveKitWebRTC
import QuazarCore
import SwiftUI

private typealias Hall = LiveKit.AudioManager

/// Комнаты и звонки вошедшего: что происходит, куда идёт звук и что из этого на экране.
@MainActor @Observable
final class Talking {
    enum Place { case room, call }

    let rooms: RoomDesk
    let calls: CallDesk
    let studio: Studio
    /// Показ своего экрана; появляется в init.
    private(set) var screening: Screening?
    private(set) var room: RoomNow?
    private(set) var voices: [String: Float] = [:]
    private(set) var doors = Doors(open: [], visitors: [], knock: nil)
    private(set) var call: CallNow?
    private(set) var peerLevel: Float = 0
    private(set) var myLevel: Float = 0
    /// Громкая связь.
    private(set) var loud = false
    /// Что открыто поверх всего остального.
    private(set) var place: Place?
    @ObservationIgnored private weak var desk: Desk?
    @ObservationIgnored private let curtain = Curtain()
    @ObservationIgnored private let tones = Tones()
    @ObservationIgnored private nonisolated(unsafe) var watches: [Watch] = []
    /// Звонок кончился в фоне: теперь и ядру пора спать.
    @ObservationIgnored var onSilence: () -> Void = {}
    @ObservationIgnored var onMissed: (String, String) -> Void = { _, _ in }
    /// Входящие показывает система.
    @ObservationIgnored weak var bell: Bell?

    init(desk: Desk, studio: Studio) {
        self.desk = desk
        self.studio = studio
        rooms = desk.talks.rooms
        calls = desk.talks.calls
        screening = Screening(talking: self) { [weak desk] in desk?.problem = $0 }
        watches = [
            rooms.watch { [weak self] now in MainActor.assumeIsolated { self?.sit(now) } },
            rooms.watchVoices { [weak self] now in MainActor.assumeIsolated { self?.voices = now.mapValues(\.floatValue) } },
            rooms.watchDoors { [weak self] now in MainActor.assumeIsolated { self?.doors = now } },
            rooms.watchAdmitted { [weak self] door in MainActor.assumeIsolated { self?.enter(door.starId, door.channelId) } },
            rooms.watchNotices { [weak self] text in MainActor.assumeIsolated { self?.desk?.problem = text } },
            rooms.watchHands { [weak self] in MainActor.assumeIsolated { self?.tones.play(.hand) } },
            desk.talks.guide.watchArrived { [weak self] name in MainActor.assumeIsolated { self?.desk?.problem = "\(name): ждёт в Очереди"; self?.tones.play(.hand) } },
            desk.talks.visits.watchAdmitted { [weak self] code in MainActor.assumeIsolated { self?.admitted(code) } },
            calls.watchMissed { [weak self] name, chat in MainActor.assumeIsolated { self?.onMissed(name, chat) } },
            calls.watch { [weak self] now in MainActor.assumeIsolated { self?.ring(now) } },
            calls.watchVoices { [weak self] peer, mine in MainActor.assumeIsolated { self?.peerLevel = peer.floatValue; self?.myLevel = mine.floatValue } },
        ]
    }

    deinit { watches.forEach { $0.stop() } }

    /// Вышли из аккаунта.
    func close() { watches.forEach { $0.stop() }; screening?.stop(); tones.stop(); curtain.drop() }

    /// Разговор идёт: в фоне его не прерываем.
    var busy: Bool { room != nil || call?.call.ours == true || Bell.works && call?.call.phase == .incoming }

    // --- Комнаты ---

    func enter(_ star: String, _ room: String) {
        // В «Путеводной» входим и туда, где уже стоим: ждущие эту Комнату войдут следом.
        if self.room?.stay.channelId == room, self.room?.teaches != true || desk?.guide?.state.queue.contains(where: { $0.channelId == room && $0.known }) != true { return show(.room) }
        Task {
            // Не разрешили микрофон — слушать это не мешает.
            var speak = true
            if !rooms.listens(starId: star, roomId: room) { speak = await AVAudioApplication.requestRecordPermission() }
            rooms.enter(starId: star, roomId: room, speak: speak) { [weak self] why in
                MainActor.assumeIsolated { if let why { self?.desk?.problem = why } else { self?.show(.room) } }
            }
        }
    }

    /// Учитель впустил нас по своей ссылке.
    private func admitted(_ code: String) {
        Task {
            desk?.talks.visits.join(code: code, speak: await AVAudioApplication.requestRecordPermission())
            show(.room)
        }
    }

    private func sit(_ now: RoomNow?) {
        let before = room
        room = now
        if before == nil, now != nil { begin(aloud: true) }
        if before?.stay.phase == .entering, now?.stay.phase == .inside { tones.play(.joined) }
        if now == nil, before != nil {
            voices = [:]
            screening?.stop()
            if place == .room { show(nil) }
            finish()
        }
        desk?.teach()
        awake()
    }

    func mute(_ on: Bool) {
        if on { return rooms.mute(on: true) }
        Task { if await AVAudioApplication.requestRecordPermission() { rooms.mute(on: false) } else { desk?.problem = "Без микрофона вас не услышат. Разрешить его можно в Настройках" } }
    }

    func film(_ on: Bool) {
        if !on { return rooms.camera(on: false) }
        Task { if await Lens.allowed() { rooms.camera(on: true) } else { desk?.problem = Self.noCamera } }
    }

    func chat() {
        guard let stay = room?.stay, let desk else { return }
        show(nil)
        desk.side = .stars
        if let guest = stay.guest { desk.spot = .visit(guest.code); desk.branch = .pupil(guest.code, stay.channelId) } else { desk.spot = Spot(star: stay.starId, channel: stay.channelId) }
    }

    func calendar() {
        guard let stay = room?.stay, let desk else { return }
        show(nil)
        desk.side = .stars
        desk.spot = .calendar(stay.starId, stay.channelId)
    }

    // --- звонки ---

    func dial(_ chatId: String) {
        // Уже говорим: возвращаемся к этому звонку.
        if call?.call.ours == true { return show(.call) }
        Task {
            guard await AVAudioApplication.requestRecordPermission() else { desk?.problem = "Без микрофона не позвонить. Разрешить его можно в Настройках"; return }
            calls.start(chatId: chatId)
        }
    }

    func accept(camera: Bool = false) {
        filmed = camera
        guard let id = call?.call.id, bell?.answer(id) == true else { return picked() }
    }

    /// Отвечаем с камерой.
    @ObservationIgnored private var filmed = false

    /// Ответили: на нашем экране или на системном.
    func picked() {
        Task {
            guard await AVAudioApplication.requestRecordPermission() else { desk?.problem = "Без микрофона не ответить. Разрешить его можно в Настройках"; if bell != nil, Bell.works { hangUp() }; return }
            var film = filmed
            filmed = false
            if film { film = await Lens.allowed() }
            calls.accept(camera: film)
        }
    }

    /// Отклонить, сбросить или закончить.
    func hangUp() { if let id = call?.call.id, bell?.end(id) == true { return }; calls.hangUp() }
    func muteCall(_ on: Bool) { if let id = call?.call.id, bell?.mute(id, on) == true { return }; calls.mute(on: on) }

    /// Система включила звук разговора: динамик выбираем заново.
    func sounded() { if call?.call.ours == true { route() } }

    func filmCall(_ on: Bool) {
        if !on { return calls.camera(on: false) }
        Task { if await Lens.allowed() { calls.camera(on: true) } else { desk?.problem = Self.noCamera } }
    }

    func write() {
        guard let call = call?.call, let desk else { return }
        if call.phase == .ended { calls.dismiss() }
        show(nil)
        desk.side = .chats
        desk.open = call.chatId
    }

    private func ring(_ now: CallNow?) {
        let old = call, before = old?.call, next = now?.call
        call = now
        let ours = next?.ours == true, was = before?.ours == true
        bell?.follow(old, now)
        // Входящий показывает система; наш экран — когда ответили.
        let systems = Bell.works && next?.phase == .incoming
        if next != nil, !systems, before?.id != next?.id || Bell.works && before?.phase == .incoming && ours { show(.call) }
        if next == nil { if place == .call { show(room != nil && behind ? .room : nil) } }
        // Звонок сменяет Комнату: звук начинаем заново, уже у уха.
        if ours, !was { begin(aloud: false) }
        if ours, !loud, !watching, next?.camera == true || next?.seen == true { speaker(true) }
        watching = ours && (next?.camera == true || next?.seen == true)
        if before?.phase != next?.phase || before?.id != next?.id || before?.ringing != next?.ringing {
            switch next?.phase {
            case .incoming where systems: break
            case .incoming: if before?.phase != .incoming || before?.id != next?.id { Player.shared.stop(); tones.play(.ring) }
            // Гудки только когда у собеседника и правда звонит.
            case .outgoing: if next?.ringing == true { tones.play(.wait) } else { tones.stop() }
            case .active: tones.stop(); tones.play(.joined); route()
            case .ended: tones.stop(); if was { tones.play(.over) }
            default: tones.stop()
            }
        }
        if was || Bell.works && before?.phase == .incoming, !ours { finish() }
        awake()
    }

    /// Поверх Комнаты открыта доска.
    var drawing = false { didSet { awake() } }

    /// Поверх Комнаты открыт «Совместный просмотр».
    var cinema = false { didSet { awake() } }

    /// Смотрим видео или снимаем сами: телефон не у уха.
    @ObservationIgnored private var watching = false
    /// Под экраном звонка был экран Комнаты.
    @ObservationIgnored private var behind = false

    // --- экран ---

    func show(_ next: Place?) {
        guard next != place else { return }
        if next == .call { behind = place == .room }
        place = next
        if next != .room { drawing = false; cinema = false }
        // Камера снимает, только пока виден экран разговора: иначе легко забыть, что она включена.
        rooms.hidden(on: next != .room)
        calls.hidden(on: next != .call)
        if next == nil { curtain.close() } else if let desk { curtain.open(desk) }
        awake()
    }

    func visible(_ on: Bool) {
        rooms.hidden(on: !on || place != .room)
        calls.hidden(on: !on || place != .call)
        // Ответили на заблокированном телефоне: окну тогда негде было появиться.
        if on, place != nil, let desk { curtain.open(desk) }
    }

    /// Пока смотрят видео, рисуют или ждут учителя, экран не гаснет.
    func awake() {
        UIApplication.shared.isIdleTimerDisabled = desk?.visit?.state?.waiting == true || drawing || cinema || place == .room && room?.pictures.isEmpty == false || place == .call && (call?.call.ours == true)
        near()
    }

    // --- звук ---

    private func begin(aloud: Bool) {
        Player.shared.stop()
        let pad = UIDevice.current.userInterfaceIdiom == .pad
        if !aloud {
            let plan = LKRTCAudioSessionConfiguration()
            plan.category = AVAudioSession.Category.playAndRecord.rawValue
            plan.mode = AVAudioSession.Mode.voiceChat.rawValue
            plan.categoryOptions = [.allowBluetoothHFP, .allowBluetoothA2DP, .allowAirPlay]
            LKRTCAudioSessionConfiguration.setWebRTC(plan)
        }
        // У iPad нет разговорного динамика, а Комнату слушают часами: в обоих случаях — вслух.
        loud = aloud || pad
        route()
    }

    func speaker(_ on: Bool) { loud = on; route(); near() }

    /// Подключённые наушники система выбирает сама.
    private func route() {
        if call?.call.ours == true {
            let session = LKRTCAudioSession.sharedInstance()
            session.lockForConfiguration()
            try? session.overrideOutputAudioPort(loud && !worn ? .speaker : .none)
            session.unlockForConfiguration()
        } else { Hall.shared.isSpeakerOutputPreferred = loud }
    }

    private var worn: Bool { AVAudioSession.sharedInstance().currentRoute.outputs.contains { [.headphones, .bluetoothHFP, .bluetoothA2DP, .bluetoothLE, .usbAudio].contains($0.portType) } }

    /// У уха экран гаснет.
    private func near() { UIDevice.current.isProximityMonitoringEnabled = call?.call.ours == true && !loud && !watching && !worn }

    private func finish() {
        guard !busy else { return }
        loud = false
        onSilence()
    }

    static let noCamera = "Без камеры вас не увидят. Разрешить её можно в Настройках"
}

/// Отдельное окно поверх приложения: звонок должен быть виден и тогда, когда открыт лист. Разговор — всегда космос, поэтому окно тёмное.
@MainActor
private final class Curtain {
    private var window: UIWindow?

    func open(_ desk: Desk) {
        // Пока система о чём-то спрашивает, экран не активен, но он на месте; отключённые и фоновые не подходят.
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard window == nil, let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first(where: { $0.activationState == .foregroundInactive }) ?? scenes.first else { return }
        // Клавиатура осталась бы поверх разговора.
        scene.windows.forEach { $0.endEditing(true) }
        let fresh = UIWindow(windowScene: scene)
        fresh.windowLevel = .normal + 1
        fresh.overrideUserInterfaceStyle = .dark
        fresh.rootViewController = UIHostingController(rootView: TalkingView(desk: desk).tint(Tone.accentText))
        fresh.alpha = 0
        fresh.makeKeyAndVisible()
        UIView.animate(withDuration: 0.25) { fresh.alpha = 1 }
        window = fresh
    }

    func close() {
        guard let old = window else { return }
        window = nil
        UIView.animate(withDuration: 0.2, animations: { old.alpha = 0 }) { _ in old.isHidden = true }
        // Под разговором может быть замок.
        old.windowScene?.windows.filter { $0 !== old && !$0.isHidden && $0.windowLevel < old.windowLevel }.max { $0.windowLevel < $1.windowLevel }?.makeKey()
    }

    func drop() { window?.isHidden = true; window = nil }
}

private struct TalkingView: View {
    let desk: Desk

    var body: some View {
        ZStack {
            Sky()
            switch desk.talking.place {
            case .call: if let now = desk.talking.call { CallScreen(desk: desk, now: now) }
            case .room: RoomScreen(desk: desk)
            case nil: EmptyView()
            }
        }
        .foregroundStyle(Tone.text)
        .overlay(alignment: .bottom) { if let problem = desk.problem { Toast(text: problem) { desk.problem = nil }.id(problem) } }
    }
}

/// Гудки, рингтон и короткие сигналы. Складываем их сами: готовых звуков для звонка iOS приложению не даёт.
@MainActor
private final class Tones {
    enum Kind { case ring, wait, joined, over, hand }

    private var player: AVAudioPlayer?
    private var buzz: Task<Void, Never>?

    func play(_ kind: Kind) {
        stop()
        // Входящий слушается переключателя «Без звука», остальное идёт туда же, куда и разговор.
        if kind == .ring {
            try? AVAudioSession.sharedInstance().setCategory(.soloAmbient)
            try? AVAudioSession.sharedInstance().setActive(true)
            buzz = Task { while !Task.isCancelled { AudioServicesPlaySystemSound(kSystemSoundID_Vibrate); try? await Task.sleep(for: .seconds(2)) } }
        }
        player = try? AVAudioPlayer(data: Self.sound(kind))
        player?.volume = kind == .ring ? 1 : 0.5
        player?.numberOfLoops = kind == .ring || kind == .wait ? -1 : 0
        player?.play()
    }

    func stop() { buzz?.cancel(); buzz = nil; player?.stop(); player = nil }

    /// Ноты: частота в герцах (0 — тишина) и длительность в секундах.
    private static func sound(_ kind: Kind) -> Data {
        let notes: [(Double, Double)] = switch kind {
        case .ring: [(659, 0.18), (880, 0.18), (1319, 0.34), (0, 0.12), (659, 0.18), (880, 0.18), (1319, 0.34), (0, 1.5)]
        case .wait: [(425, 1), (0, 3)]
        case .joined: [(659, 0.09), (880, 0.14)]
        case .over: [(587, 0.12), (440, 0.2)]
        case .hand: [(988, 0.1), (0, 0.05), (988, 0.1)]
        }
        let rate = 22_050.0
        var wave: [Int16] = []
        for (pitch, length) in notes {
            let count = Int(length * rate)
            for i in 0..<count {
                // Плавные края, чтобы не щёлкало.
                let edge = min(1, Double(min(i, count - i)) / (rate * 0.012))
                wave.append(pitch == 0 ? 0 : Int16(sin(2 * .pi * pitch * Double(i) / rate) * 9_000 * edge))
            }
        }
        func bytes<T: FixedWidthInteger>(_ value: T) -> Data { withUnsafeBytes(of: value.littleEndian) { Data($0) } }
        let size = UInt32(wave.count * 2)
        var file = Data("RIFF".utf8) + bytes(36 + size) + Data("WAVEfmt ".utf8)
        file += bytes(UInt32(16)) + bytes(UInt16(1)) + bytes(UInt16(1)) + bytes(UInt32(rate)) + bytes(UInt32(rate) * 2)
        file += bytes(UInt16(2)) + bytes(UInt16(16)) + Data("data".utf8) + bytes(size)
        wave.withUnsafeBytes { file.append(contentsOf: $0) }
        return file
    }
}
