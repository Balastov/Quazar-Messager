import LocalAuthentication
import SwiftUI

/// Замок по Face ID: включён ли он и как его открыть. Один на приложение и на «Поделиться».
@MainActor
enum Latch {
    private static var store: UserDefaults { UserDefaults(suiteName: Vault.group) ?? .standard }

    static var on: Bool {
        get { store.bool(forKey: "lock") }
        set { store.set(newValue, forKey: "lock") }
    }

    /// Сколько секунд после ухода из Quazar можно вернуться без проверки.
    static var wait: Int {
        get { store.integer(forKey: "lock-wait") }
        set { store.set(newValue, forKey: "lock-wait") }
    }

    private static var kind: LABiometryType {
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        return context.biometryType
    }

    static var symbol: String { switch kind { case .faceID: "faceid"; case .touchID: "touchid"; default: "lock.fill" } }
    /// «Открывать по …»
    static var means: String { switch kind { case .faceID: "Face ID"; case .touchID: "Touch ID"; default: "код-паролю" } }

    enum Answer { case yes, no, none }

    /// Не узнал лицо — система сама предложит код-пароль. none — на устройстве нет и его, проверять нечем.
    static func ask(_ why: String) async -> Answer {
        #if DEBUG
        // В симуляторе нет ни лица, ни код-пароля.
        if let pass = ProcessInfo.processInfo.environment["QUAZAR_LOCK"] { return pass == "1" ? .yes : .no }
        #endif
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return .none }
        return await (try? context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: why)) == true ? .yes : .no
    }
}

/// Закрытая дверь вместо переписки.
struct LatchView: View {
    let onOpen: () -> Void

    var body: some View {
        ZStack {
            Sky()
            VStack(spacing: 20) {
                Image(systemName: Latch.symbol).font(.system(size: 56)).foregroundStyle(Tone.accentText).accessibilityHidden(true)
                Text("Quazar закрыт").onest(24, 600).foregroundStyle(Tone.text)
                MainButton(title: "Открыть", action: onOpen).frame(maxWidth: 280)
            }
            .padding(32)
        }
    }
}
