import QuazarCore
import SwiftUI

struct SettingsView: View {
    let desk: Desk
    @AppStorage(ThemeChoice.key) private var theme = ThemeChoice.system
    @State private var leaving = false
    @State private var ejecting = false
    @State private var hasBackup = true
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        let me = desk.talks.me
        Card(title: "Настройки") {
            Avatar(name: me.title, id: me.id, path: me.avatarUrl, size: 84, pictures: desk.pictures)
            Headline(text: me.title)
            Hint(text: ["@\(me.username)", me.phone.map { Phone.shared.display(e164: $0) }].compactMap { $0 }.joined(separator: " · "), center: true)
            VStack(alignment: .leading, spacing: 8) {
                Text("Вид").onest(14, 600).foregroundStyle(Tone.muted)
                VStack(spacing: 0) {
                    ForEach(ThemeChoice.allCases, id: \.self) { choice in
                        Button { theme = choice } label: {
                            HStack {
                                Text(choice.title).onest(16, 500)
                                Spacer()
                                if choice == theme { Image(systemName: "checkmark").foregroundStyle(Tone.accentText) }
                            }
                            .padding(.horizontal, 18).frame(minHeight: 50).contentShape(.rect)
                        }
                        .buttonStyle(.plain).accessibilityAddTraits(choice == theme ? .isSelected : [])
                    }
                }
                .background(Tone.surface, in: .rect(cornerRadius: 20))
            }
            .padding(.top, 10)
            if let error { Hint(text: error, center: true, color: Tone.danger) }
            SecondButton(title: "Выйти") { leaving = true }.disabled(busy).padding(.top, 10)
            Button { desk.talks.hasBackup { has in MainActor.assumeIsolated { hasBackup = has.boolValue; ejecting = true } } } label: {
                Label { Text("Катапультирование").onest(16, 600) } icon: { Image(systemName: "exclamationmark.triangle") }
                    .foregroundStyle(Tone.onEject).frame(maxWidth: .infinity, minHeight: 56).background(Tone.eject, in: .rect(cornerRadius: 28))
            }
            .buttonStyle(.plain).disabled(busy)
            Hint(text: "Quazar \(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")", center: true).padding(.top, 8)
        }
        .alert("Выйти из аккаунта?", isPresented: $leaving) {
            Button("Выйти") { desk.core.signOut(forgetKeys: false) }
            Button("Выйти и стереть ключи", role: .destructive) { desk.core.signOut(forgetKeys: true) }
            Button("Отмена", role: .cancel) {}
        } message: {
            Text("Чаты с этого устройства уберутся, неотправленные сообщения пропадут. Если стереть и ключи, прочитать личные сообщения получится только с другого своего устройства или из резервной копии. Если их нет, переписка потеряется навсегда.")
        }
        .alert("Катапультирование", isPresented: $ejecting) {
            Button("Да", role: .destructive) {
                busy = true
                error = nil
                desk.core.eject { problem in MainActor.assumeIsolated { busy = false; error = problem } }
            }
            Button("Нет", role: .cancel) {}
        } message: {
            // Слова — как на сайте (web/src/components/exit/ExitButtons.tsx).
            Text("Вы действительно хотите выйти на всех устройствах и удалить ключи шифрования на них? Повторный вход будет возможен только через доверенный номер." + (hasBackup ? "" : "\n\nКопии ключа на сервере нет: после удаления старую переписку будет не прочитать ни на одном устройстве."))
        }
    }
}
