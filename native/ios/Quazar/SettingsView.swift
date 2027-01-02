import QuazarCore
import SwiftUI

struct SettingsView: View {
    let desk: Desk
    @AppStorage(ThemeChoice.key) private var theme = ThemeChoice.system
    @State private var leaving = false
    @State private var ejecting = false
    @State private var hasBackup = true
    @State private var deleting = false
    @State private var unlocking = false
    @State private var busy = false
    @State private var error: String?
    @State private var checking = false
    @State private var checked: String?
    @Environment(Notices.self) private var notices
    @Environment(\.openURL) private var open
    @Environment(\.scenePhase) private var phase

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
            VStack(alignment: .leading, spacing: 8) {
                Text("Уведомления").onest(14, 600).foregroundStyle(Tone.muted)
                if notices.allowed == false {
                    SecondButton(title: "Включить уведомления") { if let url = URL(string: UIApplication.openNotificationSettingsURLString) { open(url) } }
                    Hint(text: "Сейчас они выключены в настройках устройства. Кнопка откроет нужную страницу.")
                } else {
                    SecondButton(title: checking ? "Проверяем…" : "Проверить уведомления") {
                        checking = true
                        Task { checked = await notices.test(); checking = false }
                    }
                    .disabled(checking)
                    Hint(text: checked ?? "Личные сообщения расшифровывает само устройство: Apple видит только, от кого пришло новое сообщение.")
                }
            }
            .padding(.top, 10)
            .onChange(of: phase, initial: true) { _, now in if now == .active { Task { await notices.look() } } }
            VStack(alignment: .leading, spacing: 8) {
                Text("Вход").onest(14, 600).foregroundStyle(Tone.muted)
                SecondButton(title: "Ключи доступа") { unlocking = true }
                Hint(text: "Вход по Face ID или Touch ID вместо звонка. На новом устройстве и переписка откроется сама.")
            }
            .padding(.top, 10)
            LockSetting().padding(.top, 10)
            if let error { Hint(text: error, center: true, color: Tone.danger) }
            SecondButton(title: "Выйти") { leaving = true }.disabled(busy).padding(.top, 10)
            Button { desk.talks.hasBackup { has in MainActor.assumeIsolated { hasBackup = has.boolValue; ejecting = true } } } label: {
                Label { Text("Катапультирование").onest(16, 600) } icon: { Image(systemName: "exclamationmark.triangle") }
                    .foregroundStyle(Tone.onEject).frame(maxWidth: .infinity, minHeight: 56).background(Tone.eject, in: .rect(cornerRadius: 28))
            }
            .buttonStyle(.plain).disabled(busy)
            Button { deleting = true } label: { Text("Удалить аккаунт").onest(15, 600).foregroundStyle(Tone.danger).frame(maxWidth: .infinity, minHeight: 48) }.buttonStyle(.plain).disabled(busy)
            Hint(text: "Quazar \(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")", center: true).padding(.top, 8)
        }
        .sheet(isPresented: $unlocking) { PasskeysView(talks: desk.talks) }
        .sheet(isPresented: $deleting) { DeletionView(desk: desk) }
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

/// Удаление аккаунта: что пропадёт, подтверждение, что это владелец, и последний вопрос.
struct DeletionView: View {
    private enum Step { case terms, proof(String, String?), sure }

    let desk: Desk
    @State private var plan: DeletionPlan?
    @State private var step = Step.terms
    /// Чем доказываем: null — в аккаунте нет подтверждённого номера.
    @State private var proof: String?
    @State private var code = ""
    @State private var call: Watch?
    @State private var doing = Doing()
    @Environment(\.dismiss) private var close
    @Environment(\.openURL) private var open

    var body: some View {
        Card(title: "Удалить аккаунт") {
            switch step {
            case .terms: terms
            case let .proof(token, phone): if let phone { ring(phone) } else { telegram(token) }
            case .sure:
                Headline(text: "Удалить аккаунт насовсем?")
                Hint(text: "Отменить это будет нельзя, и мы не сможем помочь.", center: true)
                problem
                Button { doing.run({ done in desk.core.deleteAccount(proof: proof) { why in done(why == nil ? true : nil, why) } }) { (_: Bool) in } } label: {
                    Text(doing.busy ? "Удаляем…" : "Удалить насовсем").onest(17, 600).foregroundStyle(.white).frame(maxWidth: .infinity, minHeight: 56).background(Tone.end, in: .rect(cornerRadius: 28))
                }
                .buttonStyle(.plain).disabled(doing.busy)
                SecondButton(title: "Оставить аккаунт") { close() }.disabled(doing.busy)
            }
        }
        .interactiveDismissDisabled(doing.busy)
        .onAppear { if plan == nil { doing.run({ desk.talks.deletionPlan(done: $0) }) { plan = $0 } } }
        .onDisappear { call?.stop(); call = nil }
    }

    @ViewBuilder private var problem: some View { if let error = doing.error { Hint(text: error, color: Tone.danger) } }

    @ViewBuilder private var terms: some View {
        if let plan {
            VStack(alignment: .leading, spacing: 14) {
                point("person.crop.circle.badge.xmark", "Профиль, номер телефона, контакты и «Избранное» сотрутся сразу.")
                point("bubble.left.and.bubble.right", "Ваши сообщения у собеседников и в Звёздах останутся, но без вашего имени.")
                ForEach(plan.stars, id: \.id) { star in
                    if let heir = star.heir { point("crown", "Звезда «\(star.name)» перейдёт к участнику \(heir).") } else { point("trash", "Звезда «\(star.name)» удалится вместе с чатами и файлами: других участников в ней нет.") }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            problem
            MainButton(title: "Продолжить", busy: doing.busy, action: start)
            SecondButton(title: "Оставить аккаунт") { close() }
        } else if let error = doing.error { Hint(text: error, center: true) } else { ProgressView().controlSize(.large).padding(30) }
    }

    private func point(_ symbol: String, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: symbol).font(.system(size: 17)).foregroundStyle(Tone.accentText).frame(width: 26)
            Text(text).onest(16).foregroundStyle(Tone.text)
        }
    }

    private func start() {
        doing.run({ desk.talks.startProof(done: $0) }) { (found: Proof) in
            guard let token = found.token else { step = .sure; return }
            step = .proof(token, found.callPhone)
            guard found.callPhone != nil else { return }
            call = desk.talks.watchProof(token: token) { why in
                MainActor.assumeIsolated { if let why { doing.error = why; step = .terms } else { proof = token; step = .sure } }
            }
        }
    }

    @ViewBuilder private func ring(_ phone: String) -> some View {
        Hint(text: "Подтвердите, что это вы: позвоните со своего номера \(desk.talks.me.phone.map { Phone.shared.display(e164: $0) } ?? "")", center: true)
        Text(Phone.shared.display(e164: phone)).onest(24, 600).foregroundStyle(Tone.accentText).contextMenu { Button("Скопировать") { UIPasteboard.general.string = phone } }
        if UIDevice.current.userInterfaceIdiom == .phone { MainButton(title: "Позвонить") { if let url = URL(string: "tel:\(phone)") { open(url) } } }
        Hint(text: "Говорить ничего не нужно. После звонка спросим ещё раз, и только потом удалим.", center: true)
        ProgressView()
        SecondButton(title: "Оставить аккаунт") { close() }
    }

    @ViewBuilder private func telegram(_ token: String) -> some View {
        Hint(text: "Подтвердите, что это вы: код пришёл вам в Telegram.", center: true)
        Field(label: "Код") { TextField("", text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode) }
        problem
        MainButton(title: "Подтвердить", busy: doing.busy) { doing.run({ desk.talks.checkProof(token: token, code: code, done: $0) }) { (_: KotlinUnit) in proof = token; step = .sure } }.disabled(code.count < 4)
    }
}
