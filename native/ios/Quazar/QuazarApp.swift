import QuazarCore
import SwiftUI

@main
struct QuazarApp: App {
    @UIApplicationDelegateAdaptor(Doorman.self) private var doorman
    @State private var session = Session()
    @Environment(\.scenePhase) private var phase
    @AppStorage(ThemeChoice.key) private var theme = ThemeChoice.system

    var body: some Scene {
        WindowGroup {
            Root(session: session).tint(Tone.accentText).onAppear { theme.apply() }.onChange(of: theme) { _, now in now.apply() }.onOpenURL { session.follow($0) }
        }
        .onChange(of: phase, initial: true) { _, now in
            switch now {
            case .active: Lock.shared.wake(); session.wake()
            case .background: Lock.shared.hide(); session.sleep()
            default: break
            }
        }
    }
}

/// Вошли мы или нет. Всё остальное знает ядро.
@MainActor @Observable
final class Session {
    let core: AppCore
    private let studio = Studio()
    private let bell: Bell
    let notices: Notices
    private(set) var state: SessionState = SessionStateLoading.shared
    /// Переписка вошедшего; живёт от входа до выхода.
    private(set) var desk: Desk?
    @ObservationIgnored private var watch: Watch?

    init() {
        core = makeCore(studio)
        bell = Bell(core: core)
        notices = Notices(pushes: core.pushes)
        bell.onAddress = { [weak notices] in notices?.calls = $0 }
        bell.onWake = { [weak self] in self?.core.wake() }
        bell.onSilence = { [weak self] in self?.silence() }
        watch = core.watchSession { [weak self] now in MainActor.assumeIsolated { self?.enter(now) } }
        core.start()
        #if DEBUG
        // Симулятор отдаёт ссылки сайта браузеру: проверка передаёт нажатую сама.
        if let link = ProcessInfo.processInfo.environment["QUAZAR_LINK"].flatMap(URL.init) { follow(link) }
        #endif
    }

    private func enter(_ now: SessionState) {
        state = now
        desk?.talking.close()
        desk = (now as? SessionStateSignedIn).map { Desk(core: core, talks: core.talks(signedIn: $0), studio: studio) }
        desk?.talking.onSilence = { [weak self] in self?.silence() }
        desk?.talking.bell = bell
        desk?.talking.onMissed = { [weak notices] in notices?.missed($0, $1) }
        desk?.notices = notices
        bell.talking = desk?.talking
        notices.desk = desk
        if now is SessionStateSignedOut { notices.clear(); Lock.shared.forget(); Glance.now = nil }
        if let link { follow(link) }
    }

    /// Ссылка, по которой открыли приложение, пока мы не вошли.
    @ObservationIgnored private var link: URL?

    /// Нажали ссылку quazar-msg.ru в другом приложении.
    func follow(_ url: URL) {
        link = nil
        if let desk { _ = desk.follow(url); return }
        // К учителю на сайте пускают и без аккаунта, поэтому вход не требуем. Приглашение подождёт входа.
        if state is SessionStateSignedOut, url.path.hasPrefix("/visit/") { UIApplication.shared.open(url) } else { link = url }
    }

    /// Звонок мог разбудить приложение, которого на экране ещё не было.
    @ObservationIgnored private var asleep = true

    /// Звонок кончился, а приложение в фоне: договариваем с сервером и засыпаем.
    private func silence() {
        guard asleep else { return }
        let app = UIApplication.shared, more = app.beginBackgroundTask()
        Task {
            try? await Task.sleep(for: .seconds(3))
            if asleep, desk?.talking.busy != true { core.sleep() }
            try? await Task.sleep(for: .seconds(3))
            app.endBackgroundTask(more)
        }
    }

    func wake() {
        asleep = false
        core.wake()
        desk?.talking.visible(true)
    }

    /// В фоне ядро спит, но не посреди разговора: он продолжается и за чужим экраном.
    func sleep() {
        asleep = true
        desk?.talking.visible(false)
        if desk?.talking.busy != true { core.sleep() }
    }
}

struct Root: View {
    let session: Session

    var body: some View {
        switch session.state {
        case let out as SessionStateSignedOut: LoginRoute(core: session.core, notice: out.notice)
        case is SessionStateSignedIn: if let desk = session.desk { HomeView(desk: desk).environment(session.notices).task { await session.notices.ask() } }
        default: Tone.background.ignoresSafeArea()
        }
    }
}
