import AVFoundation
import CallKit
import LiveKitWebRTC
import PushKit
import QuazarCore
import UIKit

/// Входящие звонки через систему: она будит приложение, звонит и показывает, кто это, поверх блокировки.
/// Ходом звонка правит ядро (Calls), здесь только перевод на язык CallKit и обратно.
@MainActor
final class Bell: NSObject {
    /// В симуляторе CallKit звонков не показывает: там звоним сами, как раньше.
    #if targetEnvironment(simulator)
    static let works = false
    #else
    static let works = true
    #endif

    private let core: AppCore
    private let provider: CXProvider
    private let control = CXCallController()
    private let registry = PKPushRegistry(queue: .main)
    weak var talking: Talking? { didSet { if let act = waiting { waiting = nil; act() } } }
    /// Приложение проснулось ради звонка: ядру пора на связь.
    var onWake: () -> Void = {}
    /// Звонить было незачем.
    var onSilence: () -> Void = {}
    /// Адрес, на который сервер шлёт звонки.
    var onAddress: (String?) -> Void = { _ in }
    /// О каких звонках система знает: её номер → номер на сервере.
    private var told: [UUID: String] = [:]
    /// Кончившиеся: ядро узнаёт о конце чуть позже системы, и без этого звонок зазвонил бы снова.
    private var over: Set<String> = []
    /// Ответили раньше, чем ядро открыло вход.
    private var waiting: (() -> Void)?

    init(core: AppCore) {
        self.core = core
        let plan = CXProviderConfiguration()
        plan.supportsVideo = true
        plan.maximumCallGroups = 1
        plan.maximumCallsPerCallGroup = 1
        plan.supportedHandleTypes = [.generic]
        // Пропущенные показываем сами: из системного журнала перезвонить в Quazar нельзя.
        plan.includesCallsInRecents = false
        provider = CXProvider(configuration: plan)
        super.init()
        guard Self.works else { return }
        provider.setDelegate(self, queue: .main)
        registry.delegate = self
        registry.desiredPushTypes = [.voIP]
    }

    private func number(_ id: String) -> UUID { told.first { $0.value == id }?.key ?? UUID(uuidString: id) ?? UUID() }
    private func known(_ id: String) -> UUID? { told.first { $0.value == id }?.key }

    private func report(_ id: String, _ name: String, _ video: Bool, done: @escaping () -> Void = {}) {
        let number = number(id), card = CXCallUpdate()
        told[number] = id
        card.remoteHandle = CXHandle(type: .generic, value: name)
        card.localizedCallerName = name
        card.hasVideo = video
        card.supportsHolding = false
        card.supportsGrouping = false
        card.supportsUngrouping = false
        card.supportsDTMF = false
        // Звук разговора включит сама система, когда ответят.
        if talking?.busy != true { LKRTCAudioSession.sharedInstance().useManualAudio = true }
        provider.reportNewIncomingCall(with: number, update: card) { [weak self] error in
            MainActor.assumeIsolated {
                // «Не беспокоить»: система промолчала, звонок останется пропущенным.
                if let error = error as? CXErrorCodeIncomingCallError, error.code != .callUUIDAlreadyExists { self?.forget(number) }
                done()
            }
        }
    }

    private func forget(_ number: UUID) {
        if let id = told.removeValue(forKey: number) { over.insert(id) }
        if told.isEmpty { LKRTCAudioSession.sharedInstance().useManualAudio = false }
    }

    // --- что происходит в ядре ---

    /// Звонок пришёл по живому соединению или изменился.
    func follow(_ before: CallNow?, _ now: CallNow?) {
        guard Self.works else { return }
        if let call = now?.call, call.phase == .incoming, known(call.id) == nil, !over.contains(call.id) { report(call.id, now?.name ?? "Собеседник", call.video) }
        guard let old = before?.call, let number = known(old.id), now?.call.id != old.id || now?.call.phase == .ended else { return }
        provider.reportCall(with: number, endedAt: nil, reason: old.phase == .incoming ? .unanswered : .remoteEnded)
        forget(number)
    }

    private func end(unanswered id: String) {
        guard let number = known(id) else { return }
        provider.reportCall(with: number, endedAt: nil, reason: .unanswered)
        forget(number)
    }

    /// Кнопки на нашем экране: система должна знать о них первой. false — звонок не её.
    func end(_ id: String) -> Bool { known(id).map { ask(CXEndCallAction(call: $0)) } != nil }
    func answer(_ id: String) -> Bool { known(id).map { ask(CXAnswerCallAction(call: $0)) } != nil }
    func mute(_ id: String, _ on: Bool) -> Bool { known(id).map { ask(CXSetMutedCallAction(call: $0, muted: on)) } != nil }
    private func ask(_ action: CXCallAction) { control.request(CXTransaction(action: action)) { _ in } }

    /// Дело к экранам разговора; пока вход не открыт, ждёт.
    private func when(_ act: @escaping (Talking) -> Void) {
        if let talking { act(talking) } else { waiting = { [weak self] in if let talking = self?.talking { act(talking) } } }
    }
}

extension Bell: PKPushRegistryDelegate {
    nonisolated func pushRegistry(_: PKPushRegistry, didUpdate found: PKPushCredentials, for _: PKPushType) {
        let address = found.token.map { String(format: "%02x", $0) }.joined()
        MainActor.assumeIsolated { onAddress(address) }
    }

    nonisolated func pushRegistry(_: PKPushRegistry, didInvalidatePushTokenFor _: PKPushType) { MainActor.assumeIsolated { onAddress(nil) } }

    /// О каждом таком уведомлении надо сразу сказать CallKit, иначе система закроет приложение и перестанет его будить.
    nonisolated func pushRegistry(_: PKPushRegistry, didReceiveIncomingPushWith push: PKPushPayload, for _: PKPushType, completion: @escaping () -> Void) {
        let data = push.dictionaryPayload
        MainActor.assumeIsolated {
            let id = data["callId"] as? String ?? UUID().uuidString, name = data["callerName"] as? String ?? "Собеседник", video = data["video"] as? Bool ?? false
            let late = over.contains(id)
            report(id, name, video, done: completion)
            if late { return end(unanswered: id) }
            onWake()
            core.pushes.ring(id: id, chatId: data["chatId"] as? String ?? "", callerId: data["callerId"] as? String ?? "", name: name, video: video,
                             endsAt: (data["endsAt"] as? NSNumber)?.doubleValue ?? 0, token: data["declineToken"] as? String) { [weak self] rings in
                MainActor.assumeIsolated {
                    guard let self, !rings.boolValue else { return }
                    // Вышли из аккаунта, уже говорим или звонок успел кончиться.
                    self.end(unanswered: id)
                    self.onSilence()
                }
            }
        }
    }
}

extension Bell: CXProviderDelegate {
    nonisolated func providerDidReset(_: CXProvider) {
        MainActor.assumeIsolated { told.keys.forEach(forget); talking?.calls.hangUp() }
    }

    nonisolated func provider(_: CXProvider, perform action: CXAnswerCallAction) {
        MainActor.assumeIsolated {
            // Вид разговора система включит после fulfill, но каким он будет, решаем до этого.
            try? AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP, .allowBluetoothA2DP, .allowAirPlay])
            when { $0.picked() }
            action.fulfill()
        }
    }

    nonisolated func provider(_: CXProvider, perform action: CXEndCallAction) {
        MainActor.assumeIsolated {
            // Забываем раньше, чем ядро: о конце звонка система уже знает.
            forget(action.callUUID)
            when { $0.calls.hangUp() }
            action.fulfill()
        }
    }

    nonisolated func provider(_: CXProvider, perform action: CXSetMutedCallAction) {
        MainActor.assumeIsolated { talking?.calls.mute(on: action.isMuted); action.fulfill() }
    }

    nonisolated func provider(_: CXProvider, didActivate session: AVAudioSession) {
        let sound = LKRTCAudioSession.sharedInstance()
        sound.audioSessionDidActivate(session)
        sound.isAudioEnabled = true
        MainActor.assumeIsolated { talking?.sounded() }
    }

    nonisolated func provider(_: CXProvider, didDeactivate session: AVAudioSession) {
        let sound = LKRTCAudioSession.sharedInstance()
        sound.isAudioEnabled = false
        sound.audioSessionDidDeactivate(session)
    }
}
