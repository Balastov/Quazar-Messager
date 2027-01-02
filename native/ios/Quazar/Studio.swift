import AVFoundation
import LiveKit
import QuazarCore
import SwiftUI

private typealias Hall = LiveKit.Room

/// Звук и видео разговоров: Комнаты идут через LiveKit, личные звонки — напрямую через WebRTC. Ходом разговора правит ядро.
@MainActor @Observable
final class Studio {
    /// Что сейчас можно показать: одна Комната и один звонок.
    fileprivate(set) var films: Films?
    fileprivate(set) var call: CallVoice?
    @ObservationIgnored fileprivate weak var voice: RoomVoice?

    /// Отдать экран в Комнату; ответ — почему не вышло.
    func share() async -> String? { await voice?.share() ?? "Экран показывают в Комнате. Сначала войдите в неё" }
    func unshare() async { await voice?.unshare() }
    /// false — показ сняли: модератор или сервер.
    var sharing: Bool { voice?.sharing == true }
}

final class SoundDesk: SoundMaker, @unchecked Sendable {
    let studio: Studio

    init(studio: Studio) { self.studio = studio }

    func room(signals: RoomSignals) -> any RoomSound {
        let voice = RoomVoice(signals: signals)
        Task { @MainActor [studio] in studio.films = voice.films; studio.voice = voice }
        return voice
    }

    func call(servers: [QuazarCore.IceServer], signals: CallSignals) -> any CallSound {
        let voice = CallVoice(servers: servers, signals: signals)
        Task { @MainActor [studio] in studio.call = voice }
        return voice
    }
}

/// Чьи камеры и экраны сейчас идут.
@MainActor @Observable
final class Films {
    fileprivate(set) var tracks: [String: VideoTrack] = [:]
    nonisolated init() {}

    nonisolated static func key(_ id: String, screen: Bool) -> String { screen ? "screen \(id)" : id }
}

/// Голос и видео одной Комнаты. Состав спрашиваем у LiveKit сами несколько раз в секунду: так ни одно пропущенное событие не оставит экран в прошлом.
private final class RoomVoice: NSObject, RoomSound, RoomDelegate, @unchecked Sendable {
    let films = Films()
    private let signals: RoomSignals
    private let hall = Hall(roomOptions: RoomOptions(defaultCameraCaptureOptions: CameraCaptureOptions(position: .front, dimensions: .h720_169, fps: 30), adaptiveStream: true, dynacast: true))
    private let lock = NSLock()
    private var gains: [String: Float] = [:]
    private var deafened = false
    private var closed = false
    private var watch: Task<Void, Never>?

    init(signals: RoomSignals) {
        self.signals = signals
        super.init()
        hall.add(delegate: self)
    }

    private var over: Bool { lock.withLock { closed } }

    func connect(url: String, token: String, done: @escaping (String?) -> Void) {
        Task {
            do {
                try await hall.connect(url: url, token: token)
                look()
                done(nil)
                follow()
            } catch { done(error.localizedDescription) }
        }
    }

    private func follow() {
        let task = Task { [weak self] in
            var turn = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(120))
                guard let self, !self.over else { return }
                listen()
                turn += 1
                if turn % 3 == 0 { look() }
            }
        }
        lock.withLock { watch = task }
    }

    /// Кто как громко говорит.
    private func listen() {
        let gains = lock.withLock { self.gains }
        var levels: [String: KotlinFloat] = [:]
        for who in [hall.localParticipant as Participant] + hall.remoteParticipants.values.map { $0 as Participant } {
            guard let id = who.identity?.stringValue, who.isSpeaking, gains[id] != 0 else { continue }
            // Обычная речь — около 0,1–0,3 от предела; растягиваем, чтобы её было видно.
            levels[id] = KotlinFloat(float: min(1, max(0.1, who.audioLevel * 2.5)))
        }
        signals.heard(levels: levels)
    }

    private func look() {
        guard !over else { return }
        var people: [String: String] = [:], open = Set<String>(), pictures: [QuazarCore.Picture] = [], tracks: [String: VideoTrack] = [:]
        func film(_ who: Participant, _ id: String) {
            for one in who.trackPublications.values where !one.isMuted {
                guard let track = one.track as? VideoTrack else { continue }
                let screen = one.source == .screenShareVideo
                // Свой экран внутри своего экрана — бесконечный коридор.
                if screen, who === hall.localParticipant { continue }
                pictures.append(QuazarCore.Picture(userId: id, screen: screen))
                tracks[Films.key(id, screen: screen)] = track
            }
        }
        for who in hall.remoteParticipants.values {
            guard let id = who.identity?.stringValue else { continue }
            people[id] = who.name.flatMap { $0.isEmpty ? nil : $0 } ?? "Участник"
            if who.isMicrophoneEnabled() { open.insert(id) }
            film(who, id)
        }
        let me = hall.localParticipant
        if let id = me.identity?.stringValue { film(me, id) }
        tune()
        let shown = tracks
        Task { @MainActor [films] in if films.tracks.mapValues({ ObjectIdentifier($0 as AnyObject) }) != shown.mapValues({ ObjectIdentifier($0 as AnyObject) }) { films.tracks = shown } }
        signals.inside(people: people, open: open, pictures: pictures)
        let rights = me.permissions
        signals.allowed(speak: rights.canPublish && rights.canPublishSources.allow(.microphone), film: rights.canPublish && rights.canPublishSources.allow(.camera), filming: camera != nil)
    }

    private func tune() {
        let (gains, deaf) = lock.withLock { (self.gains, deafened) }
        for who in hall.remoteParticipants.values {
            let want = deaf ? 0 : Double(who.identity.flatMap { gains[$0.stringValue] } ?? 1)
            for one in who.trackPublications.values { if let track = one.track as? RemoteAudioTrack, track.volume != want { track.volume = want } }
        }
    }

    func microphone(on: Bool, done: @escaping (String?) -> Void) {
        Task {
            do { try await hall.localParticipant.setMicrophone(enabled: on); done(nil) } catch { done(on ? "Микрофон не включился" : nil) }
        }
    }

    private var camera: LocalTrackPublication? { hall.localParticipant.trackPublications.values.first { $0.source == .camera && $0.track != nil } as? LocalTrackPublication }

    /// Выключенную камеру убираем совсем: огонёк гаснет, а другим приложениям она свободна.
    func camera(on: Bool, done: @escaping (String?) -> Void) {
        Task {
            do {
                if on { try await hall.localParticipant.setCamera(enabled: true) } else if let old = camera { try await hall.localParticipant.unpublish(publication: old) }
                look()
                done(nil)
            } catch { done(on ? "Камера не включилась. Возможно, она занята другим приложением" : nil) }
        }
    }

    func flip() {
        Task { if let lens = (camera?.track as? LocalVideoTrack)?.capturer as? CameraCapturer { _ = try? await lens.switchCameraPosition() } }
    }

    private var screen: LocalTrackPublication? { hall.localParticipant.trackPublications.values.first { $0.source == .screenShareVideo } as? LocalTrackPublication }
    var sharing: Bool { screen?.track != nil }

    /// Картинку присылает расширение QuazarScreen. Место у сервера уже есть, но LiveKit узнаёт о нём чуть позже.
    func share() async -> String? {
        let failed = "Не удалось показать экран. Попробуйте ещё раз"
        let me = hall.localParticipant
        var waited = 0
        while !(me.permissions.canPublish && me.permissions.canPublishSources.allow(.screenShareVideo)) {
            guard waited < 50, !over else { return failed }
            waited += 1
            try? await Task.sleep(for: .milliseconds(100))
        }
        let track = await LocalVideoTrack.createBroadcastScreenCapturerTrack(options: ScreenShareCaptureOptions(dimensions: .h1080_169, fps: 15))
        do {
            // Как на сайте в режиме «Текст»: чёткость важнее плавности.
            try await me.publish(videoTrack: track, options: VideoPublishOptions(screenShareEncoding: VideoEncoding(maxBitrate: 2_500_000, maxFps: 15), degradationPreference: .maintainResolution))
            return nil
        } catch { return failed }
    }

    func unshare() async { if let old = screen { try? await hall.localParticipant.unpublish(publication: old) } }

    func deaf(on: Bool) { lock.withLock { deafened = on }; tune() }
    func gains(levels: [String: KotlinFloat]) { lock.withLock { gains = levels.mapValues(\.floatValue) }; tune() }

    func close() {
        let task = lock.withLock { closed = true; return watch }
        task?.cancel()
        Task { @MainActor [films] in films.tracks = [:] }
        Task { await hall.disconnect() }
    }

    func roomIsReconnecting(_: LiveKit.Room) { if !over { signals.lost() } }
    func roomDidReconnect(_: LiveKit.Room) { if !over { signals.back() } }

    func room(_: LiveKit.Room, didDisconnectWithError error: LiveKitError?) {
        guard !over else { return }
        let why: RoomEnd = switch error?.type { case .participantRemoved: .removed; case .roomDeleted: .closed; case .duplicateIdentity: .otherdevice; default: .broken }
        signals.ended(why: why)
    }
}

/// Пустой список прав значит «можно всё».
private extension Collection where Element == Track.Source { func allow(_ what: Track.Source) -> Bool { isEmpty || contains(what) } }
private extension Collection where Element == Int { func allow(_ what: Track.Source) -> Bool { isEmpty || contains(what.rawValue) } }

/// Как вписать видео.
enum Fit {
    /// Заполнить всё место; целиком; заполнить, если почти ничего не отрежется.
    case fill, whole, near

    func fills(_ film: CGSize, in box: CGSize) -> Bool {
        guard self == .near else { return self == .fill }
        guard film.width > 0, film.height > 0, box.width > 0, box.height > 0 else { return false }
        let ratio = (film.width / film.height) / (box.width / box.height)
        return max(ratio, 1 / ratio) < 1.4
    }
}

/// Чья-то камера или экран в Комнате. Размер на экране LiveKit передаёт серверу сам: чего не видно, того он не присылает.
struct RoomFilm: UIViewRepresentable {
    let track: VideoTrack
    let fit: Fit

    final class Box: UIView {
        let film = VideoView()
        var fit = Fit.fill { didSet { setNeedsLayout() } }

        init() {
            super.init(frame: .zero)
            clipsToBounds = true
            isUserInteractionEnabled = false
            addSubview(film)
        }

        @available(*, unavailable) required init?(coder _: NSCoder) { fatalError() }

        override func layoutSubviews() {
            super.layoutSubviews()
            film.frame = bounds
            let size = (film.track as? Track)?.dimensions.map { CGSize(width: CGFloat($0.width), height: CGFloat($0.height)) } ?? .zero
            film.layoutMode = fit.fills(size, in: bounds.size) ? .fill : .fit
        }
    }

    func makeUIView(context _: Context) -> Box { Box() }

    func updateUIView(_ box: Box, context _: Context) {
        if box.film.track as AnyObject !== track as AnyObject { box.film.track = track }
        box.fit = fit
    }

    static func dismantleUIView(_ box: Box, coordinator _: ()) { box.film.track = nil }
}

/// Дорожка для экранов, которым сам LiveKit не нужен.
typealias RoomTrack = VideoTrack
