import QuazarCore
import SwiftUI

@main
struct QuazarApp: App {
    @State private var session = Session(core: makeCore())
    @Environment(\.scenePhase) private var phase
    @AppStorage(ThemeChoice.key) private var theme = ThemeChoice.system

    var body: some Scene {
        WindowGroup {
            Root(session: session).tint(Tone.accentText).onAppear { theme.apply() }.onChange(of: theme) { _, now in now.apply() }
        }
        .onChange(of: phase, initial: true) { _, now in
            switch now {
            case .active: session.core.wake()
            case .background: session.core.sleep()
            default: break
            }
        }
    }
}

/// Вошли мы или нет. Всё остальное знает ядро.
@MainActor @Observable
final class Session {
    let core: AppCore
    private(set) var state: SessionState = SessionStateLoading.shared
    /// Переписка вошедшего; живёт от входа до выхода.
    private(set) var desk: Desk?
    @ObservationIgnored private var watch: Watch?

    init(core: AppCore) {
        self.core = core
        watch = core.watchSession { [weak self] now in MainActor.assumeIsolated { self?.enter(now) } }
        core.start()
    }

    private func enter(_ now: SessionState) {
        state = now
        desk = (now as? SessionStateSignedIn).map { Desk(core: core, talks: core.talks(signedIn: $0)) }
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
