import QuazarCore
import SwiftUI

extension OAuthProvider { var title: String { self == .yandex ? "Яндекс ID" : "Битрикс24" } }

/// Новый аккаунт, шаг 2. Правила — те же, что на сайте и в Android (ui/Signup.kt).
struct ProfileStep: View {
    let state: LoginState
    let form: Signup
    let act: LoginActions

    var body: some View {
        Text("Новый аккаунт").onest(28, 700).accessibilityAddTraits(.isHeader)
        Lead(text: "Шаг 2 из 2. Настройте профиль")
        Hint(text: "Номер \(state.number) подтверждён\(form.confirmedPhone != nil && form.confirmedPhone == state.e164 ? " в Яндекс ID" : "")", center: true, color: Night.online)
        Group {
            Field(label: "Никнейм, обязательно", error: (form.check as? NameCheckBad)?.why) {
                // Пробелы и @ в никнейме не бывают: телефон любит подставить их сам.
                TextField("", text: entry(form.nickname) { form.with(nickname: String($0.filter { !$0.isWhitespace && $0 != "@" }.prefix(32))) }, prompt: Text("anna_ivanova").foregroundStyle(Night.muted.opacity(0.6)))
                    .onest(18).keyboardType(.asciiCapable).textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(.username).submitLabel(.next).accessibilityIdentifier("nickname")
            }
            nickname
            Field(label: "Имя") {
                TextField("", text: entry(form.firstName) { form.with(firstName: String($0.prefix(64))) }).onest(18).textContentType(.givenName).textInputAutocapitalization(.words).accessibilityIdentifier("first-name")
            }
            Field(label: "Фамилия") {
                TextField("", text: entry(form.lastName) { form.with(lastName: String($0.prefix(64))) }).onest(18).textContentType(.familyName).textInputAutocapitalization(.words)
            }
            if form.provider == nil {
                Field(label: "Почта") {
                    TextField("", text: entry(form.email) { form.with(email: String($0.filter { !$0.isWhitespace }.prefix(254))) }).onest(18).keyboardType(.emailAddress).textContentType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
            }
        }
        .disabled(state.busy)
        Hint(text: about)
        Text("Разрешить искать меня в Quazar по моему номеру?").onest(17, 600).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4)
        VStack(spacing: 10) {
            Answer(title: "Да", text: "Вас можно найти по номеру, и другие пользователи увидят его в вашем профиле.", chosen: form.discoverable?.boolValue == true) { act.profile(value: form.with(discoverable: true)) }
            Answer(title: "Нет", text: "По номеру вас не найдут, и в вашем профиле он будет скрыт.", chosen: form.discoverable?.boolValue == false) { act.profile(value: form.with(discoverable: false)) }
        }
        .disabled(state.busy)
        Hint(text: "Потом выбор можно изменить в настройках на сайте.")
        if let error = state.error { Hint(text: error, center: true, color: Night.danger) } else if !missing.isEmpty { Hint(text: missing, center: true) }
        MainButton(title: "Создать аккаунт", busy: state.busy, action: act.create).disabled(!(form.check is NameCheckFree) || form.discoverable == nil)
    }

    private func entry(_ value: String, _ change: @escaping (String) -> Signup) -> Binding<String> {
        Binding { value } set: { if $0 != value { act.profile(value: change($0)) } }
    }

    @ViewBuilder private var nickname: some View {
        switch form.check {
        case is NameCheckIdle: Hint(text: "Латиницей. По никнейму вас смогут найти и упомянуть.")
        case is NameCheckChecking: Hint(text: "Проверяем никнейм…")
        case is NameCheckFree: Hint(text: "Никнейм свободен", color: Night.online)
        case is NameCheckFailed:
            Hint(text: "Не удалось проверить никнейм.", color: Night.danger)
            LinkButton(title: "Повторить проверку", action: act.recheck)
        default: EmptyView()
        }
    }

    private var about: String {
        guard let from = form.provider else { return "Имя, фамилию и почту можно не указывать." }
        return "Имя и фамилию можно не указывать." + (form.email.isEmpty ? "" : " К аккаунту привяжется почта \(form.email) из \(from.title).")
    }

    /// Чего ещё не хватает: иначе непонятно, почему кнопка не нажимается.
    private var missing: String {
        [form.check is NameCheckIdle ? "Введите никнейм." : form.check is NameCheckBad ? "Исправьте никнейм." : nil,
         form.discoverable == nil ? "Выберите, можно ли найти вас по номеру." : nil].compactMap { $0 }.joined(separator: " ")
    }
}

private struct Answer: View {
    let title: String
    let text: String
    let chosen: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).onest(17, 600).foregroundStyle(chosen ? Night.onSelected : Night.text)
                Text(text).onest(14).foregroundStyle(chosen ? Night.onSelected : Night.muted).multilineTextAlignment(.leading)
            }
            .padding(16).frame(maxWidth: .infinity, alignment: .leading)
            .background(chosen ? Night.selected : Night.surface, in: .rect(cornerRadius: 20))
            .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(chosen ? Night.accent : Night.line) }
            .contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityAddTraits(chosen ? .isSelected : [])
    }
}

private extension Signup {
    /// Та же анкета с одним новым ответом.
    func with(nickname: String? = nil, firstName: String? = nil, lastName: String? = nil, email: String? = nil, discoverable: Bool? = nil) -> Signup {
        doCopy(nickname: nickname ?? self.nickname, check: check, firstName: firstName ?? self.firstName, lastName: lastName ?? self.lastName, email: email ?? self.email,
               discoverable: discoverable.map { KotlinBoolean(bool: $0) } ?? self.discoverable, provider: provider, confirmedPhone: confirmedPhone, phoneTaken: phoneTaken)
    }
}
