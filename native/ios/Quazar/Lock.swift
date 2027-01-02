import SwiftUI

/// Замок приложения: своё окно над перепиской, но под разговором — ответить на звонок можно и не открывая Quazar.
@MainActor
final class Lock {
    static let shared = Lock()
    private var window: UIWindow?
    private var open = false
    /// Когда ушли из Quazar.
    private var left: ContinuousClock.Instant?
    /// Окно Face ID само показываем один раз за возвращение: отказались — дальше кнопкой.
    private var fresh = true

    /// Включили или выключили в настройках: сейчас мы точно внутри.
    func settle() { open = true; left = nil }

    /// Вышли из аккаунта: охранять больше нечего.
    func forget() { Latch.on = false; drop() }

    /// Ушли в фон. Закрываем сразу: снимок экрана для списка приложений система делает сейчас.
    func hide() {
        guard Latch.on else { return }
        if open, left == nil { left = .now }
        fresh = true
        cover()
    }

    /// Вернулись. Окно Face ID тоже уводит приложение с экрана, поэтому сюда попадаем и после него.
    func wake() {
        guard Latch.on else { return drop() }
        if open, left.map({ $0.duration(to: .now) < .seconds(Latch.wait) }) ?? true { left = nil; return drop() }
        open = false
        left = nil
        cover()
        if fresh { fresh = false; ask() }
    }

    private func ask() {
        Task {
            guard await Latch.ask("Чтобы открыть переписку") != .no else { return }
            settle()
            // Пока спрашивали, могли и уйти.
            if UIApplication.shared.applicationState != .background { drop() } else { left = .now }
        }
    }

    private func cover() {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard window == nil, let scene = scenes.first(where: { $0.activationState != .unattached }) ?? scenes.first else { return }
        scene.windows.forEach { $0.endEditing(true) }
        let fresh = UIWindow(windowScene: scene)
        fresh.windowLevel = .normal + 0.5
        fresh.overrideUserInterfaceStyle = scene.windows.first?.overrideUserInterfaceStyle ?? .unspecified
        let door = UIHostingController(rootView: LatchView { [weak self] in self?.ask() }.tint(Tone.accentText))
        door.view.accessibilityViewIsModal = true
        fresh.rootViewController = door
        // Набранное на внешней клавиатуре не должно попадать в чат под замком. Ввод разговора, если он идёт, не трогаем.
        if scene.windows.contains(where: { $0.windowLevel > .normal + 0.5 && !$0.isHidden }) { fresh.isHidden = false } else { fresh.makeKeyAndVisible() }
        window = fresh
    }

    private func drop() {
        guard let old = window else { return }
        window = nil
        old.isHidden = true
        old.windowScene?.windows.first { $0 !== old && $0.windowLevel == .normal }?.makeKey()
    }
}

/// Настройка замка.
struct LockSetting: View {
    @State private var on = Latch.on
    @State private var wait = Latch.wait
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Замок").onest(14, 600).foregroundStyle(Tone.muted)
            VStack(spacing: 0) {
                Toggle(isOn: Binding(get: { on }, set: turn)) { Text("Открывать по \(Latch.means)").onest(16, 500) }.tint(Tone.accent).accessibilityIdentifier("lock").padding(.horizontal, 18).frame(minHeight: 54)
                if on {
                    Divider().overlay(Tone.line)
                    HStack {
                        Text("Закрывать").onest(16, 500)
                        Spacer()
                        Picker("Закрывать", selection: $wait) { Text("Сразу").tag(0); Text("Через минуту").tag(60); Text("Через 5 минут").tag(300); Text("Через час").tag(3600) }.labelsHidden().onChange(of: wait) { _, now in Latch.wait = now }
                    }
                    .padding(.horizontal, 18).frame(minHeight: 54)
                }
            }
            .background(Tone.surface, in: .rect(cornerRadius: 20))
            Hint(text: error ?? "Переписку не увидит тот, кому вы дали телефон. Уведомления приходят как обычно, на звонок можно ответить и не открывая замок.", color: error == nil ? Tone.muted : Tone.danger)
        }
    }

    private func turn(_ want: Bool) {
        on = want
        error = nil
        Task {
            let answer = await Latch.ask(want ? "Чтобы включить замок" : "Чтобы выключить замок")
            if want ? answer == .yes : answer != .no { Latch.on = want; Lock.shared.settle() } else { on = !want }
            if answer == .none, want { error = "Сначала включите код-пароль в настройках устройства: без него замок открывать нечем." }
        }
    }
}
