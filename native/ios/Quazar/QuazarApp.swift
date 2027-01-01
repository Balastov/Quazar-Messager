import QuazarCore
import SwiftUI

@main
struct QuazarApp: App {
    @State private var session = Session()
    @Environment(\.scenePhase) private var phase
    @AppStorage(ThemeChoice.key) private var theme = ThemeChoice.system

    var body: some Scene {
        WindowGroup {
            Root(session: session).tint(Tone.accentText).onAppear { theme.apply() }.onChange(of: theme) { _, now in now.apply() }
        }
        .onChange(of: phase, initial: true) { _, now in
            switch now {
            case .active: session.wake()
            case .background: session.sleep()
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
    private(set) var state: SessionState = SessionStateLoading.shared
    /// Переписка вошедшего; живёт от входа до выхода.
    private(set) var desk: Desk?
    @ObservationIgnored private var watch: Watch?

    init() {
        core = makeCore(studio)
        watch = core.watchSession { [weak self] now in MainActor.assumeIsolated { self?.enter(now) } }
        core.start()
    }

    private func enter(_ now: SessionState) {
        state = now
        desk?.talking.close()
        desk = (now as? SessionStateSignedIn).map { Desk(core: core, talks: core.talks(signedIn: $0), studio: studio) }
        desk?.talking.onSilence = { [weak self] in if self?.asleep == true { self?.core.sleep() } }
    }

    @ObservationIgnored private var asleep = false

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
        case is SessionStateSignedIn: if let desk = session.desk { HomeView(desk: desk) }
        default: Tone.background.ignoresSafeArea()
        }
    }
}
