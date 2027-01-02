import AuthenticationServices
import CryptoKit
import LocalAuthentication
import QuazarCore
import SwiftUI

/// Ключи доступа: чем входить вместо звонка и что хранит копию ключа переписки.
struct PasskeysView: View {
    let talks: Talks
    /// nil — ещё не загрузились.
    @State private var all: [Passkey]?
    @State private var busy = false
    @State private var done: String?
    @State private var error: String?
    /// Куда позвонить, чтобы подтвердить, что это владелец.
    @State private var phone: String?
    /// Подтвердили.
    @State private var proof: String?
    @State private var call: Watch?
    @State private var chatsOpen = false
    @State private var keys: Watch?
    @State private var removing: Passkey?
    @Environment(\.openURL) private var open

    var body: some View {
        Card(title: "Ключи доступа") {
            Hint(text: "Ключ доступа заменяет звонки и коды. Он хранится в «Паролях» и есть на всех ваших устройствах Apple. Если система умеет, в нём лежит и ключ переписки: сервер прочитать его не может.")
            if let all {
                ForEach(all, id: \.id) { row($0) }
                if all.isEmpty { Hint(text: "Ключей доступа пока нет.") }
            }
            if let error { Hint(text: error, color: Tone.danger) } else if let done { Hint(text: done, color: Tone.accentText) }
            if let phone {
                Hint(text: "Вы вошли давно, поэтому подтвердите, что это вы. Позвоните со своего номера \(talks.me.phone.map { Phone.shared.display(e164: $0) } ?? "") на проверочный номер:", center: true)
                Text(Phone.shared.display(e164: phone)).onest(24, 600).foregroundStyle(Tone.accentText).contextMenu { Button("Скопировать") { UIPasteboard.general.string = phone } }
                if UIDevice.current.userInterfaceIdiom == .phone { MainButton(title: "Позвонить") { if let url = URL(string: "tel:\(phone)") { open(url) } } }
                Hint(text: "Говорить ничего не нужно. Ждём звонка…", center: true)
                ProgressView()
            } else {
                if proof != nil { Hint(text: "Подтверждено. Осталось добавить ключ.", center: true) }
                if all == nil, !busy { SecondButton(title: "Загрузить ещё раз", action: load) } else { MainButton(title: "Добавить ключ доступа", busy: busy, action: add) }
            }
        }
        .onAppear { load(); keys = talks.watchKeys { now in MainActor.assumeIsolated { chatsOpen = now is KeyStatusReady } } }
        .onDisappear { call?.stop(); keys?.stop() }
        .alert("Удалить ключ доступа?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { passkey in
            Button("Удалить", role: .destructive) { remove(passkey) }
            Button("Отмена", role: .cancel) {}
        } message: { _ in Text("Войти с ним в Quazar больше не получится. Останутся вход по звонку и другие ваши способы.") }
    }

    private func row(_ passkey: Passkey) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(passkey.name).onest(16, 600).foregroundStyle(Tone.text)
            Hint(text: [day(passkey.createdAt).map { "Добавлен \($0)" }, passkey.lastUsedAt.flatMap(day).map { "вход \($0)" }, passkey.keyBackup != nil ? "хранит переписку" : nil].compactMap { $0 }.joined(separator: " · "))
            HStack(spacing: 20) {
                if passkey.keyBackup == nil, chatsOpen { Button("Сохранить переписку") { act { talks.passkeys.saveChats(keys: FaceDesk.shared, passkey: passkey, done: $0) } then: { saved in replace(saved); done = "Переписка сохранена в ключ доступа" } } }
                Button("Удалить") { removing = passkey }
            }
            .onest(15, 600).foregroundStyle(Tone.accentText).buttonStyle(.plain).disabled(busy).frame(minHeight: 44)
        }
        .padding(.horizontal, 16).padding(.top, 14).frame(maxWidth: .infinity, alignment: .leading).background(Tone.surface, in: .rect(cornerRadius: 20))
    }

    private func day(_ at: String) -> String? { Dates.parse(at).map(Dates.full) }

    private func load() {
        busy = true
        error = nil
        talks.passkeys.list { found, why in MainActor.assumeIsolated { busy = false; if let found { all = found } else { error = why ?? "Не получилось загрузить" } } }
    }

    private func act(_ ask: (@escaping (KeyDeed) -> Void) -> Void, then: @escaping (Passkey) -> Void) {
        guard !busy else { return }
        busy = true
        done = nil
        error = nil
        ask { deed in
            MainActor.assumeIsolated {
                busy = false
                error = deed.error
                if let passkey = deed.passkey { then(passkey) } else if deed.prove { prove() }
            }
        }
    }

    private func add() {
        let used = proof
        proof = nil
        act { talks.passkeys.add(keys: FaceDesk.shared, name: "Quazar на \(UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone")", proof: used, done: $0) } then: { added in
            all = (all ?? []) + [added]
            done = added.keyBackup != nil ? "Готово. На новом устройстве войдёте одним касанием, и переписка откроется сама." : "Готово. Входить можно по Face ID или Touch ID. Переписку этот ключ не хранит."
        }
    }

    private func prove() {
        busy = true
        talks.startProof { found, why in
            MainActor.assumeIsolated {
                busy = false
                guard let found else { error = why ?? "Не получилось. Попробуйте ещё раз"; return }
                guard let token = found.token, let number = found.callPhone else { error = PasskeyDesk.companion.SIGN_IN_AGAIN; return }
                phone = number
                call = talks.watchProof(token: token) { why in MainActor.assumeIsolated { phone = nil; if let why { error = why } else { proof = token } } }
            }
        }
    }

    private func replace(_ one: Passkey) { all = all?.map { $0.id == one.id ? one : $0 } }

    private func remove(_ passkey: Passkey) {
        busy = true
        done = nil
        error = nil
        talks.passkeys.remove(passkey: passkey) { ok, why in
            MainActor.assumeIsolated {
                busy = false
                guard ok != nil else { error = why ?? "Не получилось. Попробуйте ещё раз"; return }
                all?.removeAll { $0.id == passkey.id }
                done = "Входить этим ключом больше нельзя. Удалите его и в приложении «Пароли»."
            }
        }
    }
}

/// Окно Apple «Войти по Face ID?». К ключам quazar-msg.ru систему пускает файл apple-app-site-association на сайте.
final class FaceDesk: NSObject, FaceKeys, @unchecked Sendable {
    static let shared = FaceDesk()

    static var symbol: String {
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        return switch context.biometryType { case .faceID: "faceid"; case .touchID: "touchid"; default: "person.badge.key" }
    }

    /// Окно одно: новое закрывает прежнее.
    @MainActor private var current: Window?

    func create(request: String, done: @escaping (String?, String?) -> Void) { start(request, done) { Self.registration($0) } }
    func get(request: String, done: @escaping (String?, String?) -> Void) { start(request, done) { Self.assertion($0) } }

    private func start(_ request: String, _ done: @escaping (String?, String?) -> Void, _ make: @escaping ([String: Any]) -> ASAuthorizationRequest?) {
        Task { @MainActor in
            guard let asked = (try? JSONSerialization.jsonObject(with: Data(request.utf8))) as? [String: Any], let ready = make(asked) else { return done(nil, "Сервер ответил непонятно. Попробуйте ещё раз") }
            current?.cancel()
            let window = Window(ready) { [weak self] window, answer, why in
                if self?.current === window { self?.current = nil }
                done(answer, why)
            }
            current = window
            window.show()
        }
    }

    private static func registration(_ ask: [String: Any]) -> ASAuthorizationRequest? {
        guard let site = (ask["rp"] as? [String: Any])?["id"] as? String, let user = ask["user"] as? [String: Any], let name = user["name"] as? String,
              let id = (user["id"] as? String).flatMap(Data.init(url64:)), let challenge = (ask["challenge"] as? String).flatMap(Data.init(url64:)) else { return nil }
        let request = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: site).createCredentialRegistrationRequest(challenge: challenge, name: name, userID: id)
        request.userVerificationPreference = .required
        if #available(iOS 17.4, *) { request.excludedCredentials = known(ask["excludeCredentials"]) }
        if #available(iOS 18.0, *), let salt = salt(ask) { request.prf = .inputValues(.init(saltInput1: salt)) }
        return request
    }

    private static func assertion(_ ask: [String: Any]) -> ASAuthorizationRequest? {
        guard let site = ask["rpId"] as? String, let challenge = (ask["challenge"] as? String).flatMap(Data.init(url64:)) else { return nil }
        let request = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: site).createCredentialAssertionRequest(challenge: challenge)
        request.userVerificationPreference = .required
        request.allowedCredentials = known(ask["allowCredentials"])
        if #available(iOS 18.0, *), let salt = salt(ask) { request.prf = .inputValues(.init(saltInput1: salt)) }
        return request
    }

    private static func known(_ list: Any?) -> [ASAuthorizationPlatformPublicKeyCredentialDescriptor] {
        ((list as? [[String: Any]]) ?? []).compactMap { ($0["id"] as? String).flatMap(Data.init(url64:)) }.map(ASAuthorizationPlatformPublicKeyCredentialDescriptor.init(credentialID:))
    }

    /// Соль общая у сайта, Android и iPhone: из неё ключ доступа делает секрет, который открывает переписку.
    private static func salt(_ ask: [String: Any]) -> Data? {
        let prf = (ask["extensions"] as? [String: Any])?["prf"] as? [String: Any]
        return ((prf?["eval"] as? [String: Any])?["first"] as? String).flatMap(Data.init(url64:))
    }

    @MainActor
    fileprivate final class Window: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
        private let controller: ASAuthorizationController
        private let over: (Window, String?, String?) -> Void

        init(_ request: ASAuthorizationRequest, over: @escaping (Window, String?, String?) -> Void) {
            controller = ASAuthorizationController(authorizationRequests: [request])
            self.over = over
            super.init()
            controller.delegate = self
            controller.presentationContextProvider = self
        }

        func show() { controller.performRequests() }
        func cancel() { controller.cancel() }

        func presentationAnchor(for _: ASAuthorizationController) -> ASPresentationAnchor {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            return scenes.compactMap(\.keyWindow).first ?? scenes.first.map(UIWindow.init(windowScene:)) ?? UIWindow()
        }

        func authorizationController(controller _: ASAuthorizationController, didCompleteWithAuthorization given: ASAuthorization) {
            var response: [String: Any] = [:], prf: [String: Any] = [:], id = Data()
            func output(_ key: SymmetricKey?) { if let key { prf["results"] = ["first": key.withUnsafeBytes { Data($0) }.url64] } }
            switch given.credential {
            case let made as ASAuthorizationPlatformPublicKeyCredentialRegistration:
                id = made.credentialID
                response = ["clientDataJSON": made.rawClientDataJSON.url64, "attestationObject": (made.rawAttestationObject ?? Data()).url64, "transports": ["internal", "hybrid"]]
                if #available(iOS 18.0, *), let secret = made.prf { prf["enabled"] = secret.isSupported; output(secret.first) }
            case let signed as ASAuthorizationPlatformPublicKeyCredentialAssertion:
                id = signed.credentialID
                response = ["clientDataJSON": signed.rawClientDataJSON.url64, "authenticatorData": signed.rawAuthenticatorData.url64, "signature": signed.signature.url64, "userHandle": signed.userID.url64]
                if #available(iOS 18.0, *) { output(signed.prf?.first) }
            default: return over(self, nil, "Система ответила непонятно. Попробуйте ещё раз")
            }
            let answer: [String: Any] = ["id": id.url64, "rawId": id.url64, "type": "public-key", "authenticatorAttachment": "platform", "response": response, "clientExtensionResults": ["prf": prf]]
            guard let data = try? JSONSerialization.data(withJSONObject: answer) else { return over(self, nil, "Система ответила непонятно. Попробуйте ещё раз") }
            over(self, String(decoding: data, as: UTF8.self), nil)
        }

        func authorizationController(controller _: ASAuthorizationController, didCompleteWithError error: any Error) {
            let code = (error as? ASAuthorizationError)?.code
            if code == .canceled { return over(self, nil, nil) }
            if #available(iOS 18.0, *), code == .matchedExcludedCredential { return over(self, nil, "На этом устройстве ключ доступа уже есть") }
            over(self, nil, "Ключ доступа сейчас не сработал. Проверьте, что на устройстве включены код-пароль и «Связка ключей iCloud», или войдите по номеру")
        }
    }
}

private extension Data {
    /// Base64url, как в WebAuthn.
    init?(url64 text: String) {
        let plain = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        self.init(base64Encoded: plain + String(repeating: "=", count: (4 - plain.count % 4) % 4))
    }

    var url64: String { base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
}
