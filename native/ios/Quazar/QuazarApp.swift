import QuazarCore
import SwiftUI

@main
struct QuazarApp: App {
    @State private var session = Session(core: makeCore())
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            Root(session: session).preferredColorScheme(.dark).tint(Night.accentText)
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
    @ObservationIgnored private var watch: Watch?

    init(core: AppCore) {
        self.core = core
        watch = core.watchSession { [weak self] now in MainActor.assumeIsolated { self?.state = now } }
        core.start()
    }
}

struct Root: View {
    let session: Session

    var body: some View {
        switch session.state {
        case let out as SessionStateSignedOut: LoginRoute(core: session.core, notice: out.notice)
        case let inside as SessionStateSignedIn: HomeView(user: inside.account.user) { session.core.signOut(forgetKeys: false) }
        default: Night.background.ignoresSafeArea()
        }
    }
}
