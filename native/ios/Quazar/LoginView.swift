import AuthenticationServices
import QuazarCore
import SwiftUI

/// Состояние входа. Шаги, проверки и тексты ошибок — в ядре (Login), они общие с Android.
@MainActor @Observable
final class LoginModel {
    let login: Login
    @ObservationIgnored private let core: AppCore
    private(set) var state = LoginModel.blank
    /// Страница Яндекса или Битрикс24, которую пора открыть.
    var page: URL?
    @ObservationIgnored private nonisolated(unsafe) var watches: [Watch] = []

    private static let blank = LoginState(step: LoginStepPhone.shared, phone: "", busy: false, error: nil, providers: LoginProviders(yandex: false, bitrix24: false, telegramCodes: false), signup: nil)

    init(core: AppCore) {
        login = core.login
        self.core = core
        watches = [
            core.watchLogin { [weak self] now in MainActor.assumeIsolated { self?.state = now } },
            core.watchPages { [weak self] url in MainActor.assumeIsolated { self?.page = URL(string: url) } },
        ]
    }

    func passkey() { core.signIn(keys: FaceDesk.shared) }

    deinit { watches.forEach { $0.stop() } }
}

struct LoginRoute: View {
    let notice: String?
    @State private var model: LoginModel
    @Environment(\.webAuthenticationSession) private var browser

    init(core: AppCore, notice: String?) {
        self.notice = notice
        _model = State(initialValue: LoginModel(core: core))
    }

    var body: some View {
        LoginView(state: model.state, notice: notice, act: model.login, onPasskey: model.passkey)
            .task(id: model.page) {
                guard let page = model.page else { return }
                // Закрыл страницу сам — остаёмся на экране входа, сообщать нечего.
                if let back = try? await browser.authenticate(using: page, callbackURLScheme: "quazar") { model.login.returned(link: back.absoluteString) }
                model.page = nil
            }
    }
}

struct LoginView: View {
    let state: LoginState
    let notice: String?
    let act: LoginActions
    let onPasskey: () -> Void

    /// iPad на боку. Меряем весь экран: клавиатура место отнимает, но экран не поворачивает.
    @State private var sideways = false

    private var profile: Bool { state.step is LoginStepProfile }

    var body: some View {
        ZStack {
            Sky()
            Color.clear.onGeometryChange(for: Bool.self) { $0.size.width > 800 && $0.size.width > $0.size.height } action: { sideways = $0 }
                .ignoresSafeArea()
            GeometryReader { space in
                // На боку знак слева, поля справа.
                let wide = sideways && !profile
                HStack(spacing: 0) {
                    if wide { GlowingMark(size: min(space.size.width * 0.3, space.size.height * 0.8)).frame(maxWidth: .infinity, maxHeight: .infinity) }
                    ScrollView {
                        VStack(spacing: 12) {
                            // Знаку достаётся место, свободное от полей и клавиатуры.
                            if !wide && !profile && space.size.height > 560 {
                                Spacer(minLength: 0)
                                GlowingMark(size: min(space.size.height * 0.3, space.size.width * 0.62, 300))
                                Spacer(minLength: 0)
                            }
                            steps
                        }
                        .padding(24).frame(maxWidth: 508).frame(maxWidth: .infinity, minHeight: space.size.height)
                    }
                    // На низком экране и с клавиатурой сначала видны поле и кнопки. Анкету читают сверху.
                    .defaultScrollAnchor(profile ? .top : .bottom).scrollBounceBehavior(.basedOnSize).scrollDismissesKeyboard(.interactively)
                }
            }
        }
        .foregroundStyle(Tone.text)
    }

    @ViewBuilder private var steps: some View {
        if !profile {
            Text(state.signup == nil ? "Quazar" : "Новый аккаунт").onest(state.signup == nil ? 44 : 32, 700).accessibilityAddTraits(.isHeader)
        }
        switch state.step {
        case let call as LoginStepCall: CallStep(state: state, step: call)
        case is LoginStepTelegram:
            CodeStep(state: state, act: act, length: 6, label: "Код из Telegram",
                     text: "Мы отправили код в Telegram аккаунта с номером \(state.number). Код действует 5 минут.")
        case let code as LoginStepCode:
            CodeStep(state: state, act: act, length: 5, label: "Код из сообщения",
                     text: "Код пришёл от Quazar_Admin_bot. Откройте Quazar на телефоне или компьютере, где вы уже вошли.")
            TimelineView(.periodic(from: .now, by: 1)) { time in
                let wait = Int(code.resendAt.epochSeconds) - Int(time.date.timeIntervalSince1970)
                LinkButton(title: wait > 0 ? "Новый код через \(wait) с" : "Отправить код ещё раз", action: act.codeLogin).disabled(wait > 0 || state.busy)
            }
        case is LoginStepProfile: if let form = state.signup { ProfileStep(state: state, form: form, act: act) }
        default: if let form = state.signup { SignupPhone(state: state, form: form, act: act) } else { PhoneStep(state: state, notice: notice, act: act, onPasskey: onPasskey) }
        }
        if state.signup == nil {
            if !(state.step is LoginStepPhone) { LinkButton(title: "Другой номер или способ", action: act.back) }
        } else if state.step is LoginStepPhone {
            LinkButton(title: "У меня уже есть аккаунт", action: act.back).disabled(state.busy)
        } else {
            LinkButton(title: "Другой номер", action: act.back).disabled(state.busy && profile)
        }
    }
}

extension LoginState {
    /// Набранный номер, как его показывают людям.
    var number: String { Phone.shared.display(e164: e164 ?? "") }
    /// Номер другой страны подтверждают кодом из Telegram.
    var byTelegram: Bool { providers.telegramCodes && e164.map { Phone.shared.isForeign(e164: $0) } == true }
}

private struct PhoneEntry: View {
    let state: LoginState
    let act: LoginActions

    var body: some View {
        Field(label: "Номер телефона", error: state.error) {
            PhoneField(value: state.phone, onChange: act.phone(value:)) { if state.e164 != nil && !state.busy { act.verify() } }
        }
    }
}

private struct PhoneStep: View {
    let state: LoginState
    let notice: String?
    let act: LoginActions
    let onPasskey: () -> Void

    var body: some View {
        Lead(text: state.error == nil ? notice ?? "Войдите по номеру телефона" : "Войдите по номеру телефона")
        PhoneEntry(state: state, act: act)
        MainButton(title: state.byTelegram ? "Войти с кодом из Telegram" : "Войти по звонку", busy: state.busy, action: act.verify).disabled(state.e164 == nil)
        SecondButton(title: "Получить код в Quazar", action: act.codeLogin).disabled(state.e164 == nil || state.busy)
        SecondButton(title: "Войти ключом доступа", action: onPasskey) { Image(systemName: "person.badge.key").font(.system(size: 20)).foregroundStyle(Tone.accentText) }.disabled(state.busy)
        if state.providers.yandex || state.providers.bitrix24 {
            HStack(spacing: 12) {
                Rectangle().fill(Tone.line).frame(height: 1)
                Text("или").onest(14).foregroundStyle(Tone.muted)
                Rectangle().fill(Tone.line).frame(height: 1)
            }
            .padding(.vertical, 4)
            // С крупным шрифтом рядом не помещаются.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { providers }
                VStack(spacing: 12) { providers }
            }
            .disabled(state.busy)
        }
        LinkButton(title: "Создать аккаунт", action: act.signup).disabled(state.busy)
    }

    @ViewBuilder private var providers: some View {
        if state.providers.bitrix24 { SecondButton(title: "Битрикс24", action: { act.oauth(provider: .bitrix24) }) { Badge(text: "Б24", color: Color(hex: 0x0B7FA8)) } }
        if state.providers.yandex { SecondButton(title: "Яндекс ID", action: { act.oauth(provider: .yandex) }) { Badge(text: "Я", color: Color(hex: 0xE0301E)) } }
    }
}

private struct Badge: View {
    let text: String
    let color: Color

    var body: some View {
        Text(text).onest(13, 700).foregroundStyle(.white).padding(.horizontal, 6).frame(minWidth: 26, minHeight: 26).background(color, in: .capsule).accessibilityHidden(true)
    }
}

/// Новый аккаунт, шаг 1: чей это номер.
private struct SignupPhone: View {
    let state: LoginState
    let form: Signup
    let act: LoginActions

    var body: some View {
        Lead(text: "Шаг 1 из 2. Подтвердите номер телефона")
        if form.phoneTaken, let from = form.provider?.title {
            Hint(text: "Номер из вашего профиля \(from) уже есть в Quazar. Если это ваш аккаунт, войдите по номеру и привяжите \(from) в настройках на сайте.", center: true)
        }
        PhoneEntry(state: state, act: act)
        MainButton(title: state.byTelegram ? "Получить код в Telegram" : "Подтвердить звонком", busy: state.busy, action: act.verify).disabled(state.e164 == nil)
    }
}

private struct CallStep: View {
    let state: LoginState
    let step: LoginStepCall
    @Environment(\.openURL) private var open

    var body: some View {
        Text("Позвоните с номера \(state.number) на проверочный номер").onest(17).lineSpacing(3).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        Text(Phone.shared.display(e164: step.callPhone)).onest(24, 600).foregroundStyle(Tone.accentText)
            .contextMenu { Button("Скопировать") { UIPasteboard.general.string = step.callPhone } }
        // С iPad не позвонить: номер набирают на телефоне.
        if UIDevice.current.userInterfaceIdiom == .phone {
            MainButton(title: "Позвонить", busy: state.busy) { if let url = URL(string: "tel:\(step.callPhone)") { open(url) } }
        }
        Hint(text: "Говорить и вводить код не нужно: робот скажет, что номер подтверждён, и \(state.signup != nil ? "останется заполнить профиль" : "вы войдёте"). "
            + (Phone.shared.isForeign(e164: state.e164 ?? "") ? "Проверочный номер российский: оператор может взять плату за международный звонок." : "Звонок из России бесплатный."), center: true)
        TimelineView(.periodic(from: .now, by: 1)) { time in
            let left = max(0, Int(step.until.epochSeconds) - Int(time.date.timeIntervalSince1970))
            Hint(text: "Ждём звонка, осталось \(left / 60):\(String(format: "%02d", left % 60))", center: true).monospacedDigit()
        }
    }
}

private struct CodeStep: View {
    let state: LoginState
    let act: LoginActions
    let length: Int
    let label: String
    let text: String
    @State private var code = ""
    /// Что уже отправляли: одно и то же второй раз само не уходит.
    @State private var sent = ""
    @FocusState private var focused: Bool

    var body: some View {
        Hint(text: text, center: true)
        Field(label: label, error: state.error) {
            TextField("", text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode).onest(26).tracking(8).multilineTextAlignment(.center)
                .disabled(state.busy).accessibilityIdentifier("code")
        }
        .focused($focused).onAppear { focused = true }
        .onChange(of: code) { _, typed in
            let digits = String(typed.filter { ("0"..."9").contains($0) }.prefix(length))
            if digits != typed { code = digits }
            if digits.count == length, digits != sent { sent = digits; act.submitCode(code: digits) }
        }
        .onChange(of: state.error) { _, error in if error != nil { code = ""; sent = ""; focused = true } }
        MainButton(title: state.signup != nil ? "Подтвердить" : "Войти", busy: state.busy) { act.submitCode(code: code) }.disabled(code.count != length)
    }
}
