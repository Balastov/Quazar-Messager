import QuazarCore
import SwiftUI

/// Ключи переписки на новом устройстве: попросить у другого своего или открыть копию паролем.
struct KeysView: View {
    let talks: Talks
    @State private var keys: KeyStatus = KeyStatusChecking.shared
    @State private var request: KeyRequestState?
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    @State private var watch: Watch?
    @State private var asking: Watch?
    /// Ключи доступа, которые хранят переписку.
    @State private var passkeys: [Passkey] = []
    @Environment(\.dismiss) private var close

    var body: some View {
        Card(title: "Личная переписка") {
            if keys is KeyStatusReady {
                Headline(text: "Переписка открыта")
                Hint(text: "Личные сообщения на этом устройстве читаются.", center: true)
                MainButton(title: "К чатам") { close() }
            } else if let failed = keys as? KeyStatusFailed {
                Headline(text: "Не получилось проверить ключи")
                Hint(text: failed.message, center: true)
                MainButton(title: "Проверить ещё раз", busy: busy) { busy = true; talks.retryKeys { MainActor.assumeIsolated { busy = false } } }
            } else if let number = request as? KeyRequestStateNumber {
                Hint(text: "Нажмите это число на другом устройстве", center: true)
                Text("\(number.value)").onest(84, 700).foregroundStyle(Tone.accentText).accessibilityIdentifier("number")
                Hint(text: "Если там другое число, нажмите «Это не я».", center: true)
                LinkButton(title: "Отменить", action: cancel)
            } else if let request {
                ProgressView().controlSize(.large)
                Headline(text: request is KeyRequestStateSending ? "Отправляем запрос" : "Ждём ответа")
                Hint(text: "Откройте Quazar на другом своём устройстве, где переписка читается, и подтвердите, что это вы.", center: true)
                LinkButton(title: "Отменить", action: cancel)
            } else { choice }
        }
        .onAppear {
            watch = talks.watchKeys { now in MainActor.assumeIsolated { keys = now } }
            talks.passkeys.list { found, _ in MainActor.assumeIsolated { passkeys = (found ?? []).filter { $0.keyBackup != nil } } }
        }
        .onDisappear { watch?.stop(); cancel() }
    }

    @ViewBuilder private var choice: some View {
        Headline(text: "Откройте переписку на этом устройстве")
        Hint(text: "Личные чаты зашифрованы, ключ хранится только на ваших устройствах. Передайте его сюда с телефона или компьютера, где Quazar уже открыт.", center: true)
        if let error { Hint(text: error, center: true, color: Tone.danger) }
        if passkeys.isEmpty { MainButton(title: "Запросить с другого устройства", action: ask).disabled(busy) } else {
            MainButton(title: "Открыть ключом доступа", busy: busy, action: unlock)
            SecondButton(title: "Запросить с другого устройства", action: ask).disabled(busy)
        }
        if (keys as? KeyStatusNeedsKeys)?.hasBackup == true {
            Hint(text: "Или откройте резервную копию паролем, который вы для неё придумали:", center: true).padding(.top, 12)
            Field(label: "Пароль резервной копии") { SecureField("", text: $password).onest(16).submitLabel(.done).onSubmit(restore) }
            SecondButton(title: busy ? "Открываем копию…" : "Открыть копию", action: restore).disabled(password.isEmpty || busy)
        }
    }

    private func ask() {
        error = nil
        request = KeyRequestStateSending.shared
        asking = talks.askKeys(deviceName: "Quazar на \(UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone")") { step in
            MainActor.assumeIsolated {
                if let failed = step as? KeyRequestStateFailed { error = failed.message; request = nil } else { request = step }
            }
        }
    }

    private func unlock() {
        busy = true
        error = nil
        talks.passkeys.open(keys: FaceDesk.shared, passkeys: passkeys) { deed in MainActor.assumeIsolated { busy = false; error = deed.error } }
    }

    private func cancel() { asking?.stop(); asking = nil; request = nil }

    private func restore() {
        guard !password.isEmpty, !busy else { return }
        busy = true
        error = nil
        talks.restoreKeys(password: password) { problem in MainActor.assumeIsolated { busy = false; error = problem } }
    }
}

/// Сверка кода безопасности с собеседником.
struct SafetyView: View {
    let model: ChatModel
    let peer: User
    /// Что показал сканер.
    @State private var match: Bool?
    @State private var scanning = false

    var body: some View {
        Card(title: "Проверка шифрования") {
            if let trust = model.view?.trust, let code = model.talks.safetyCode(peer: trust) {
                let words = words(trust.state)
                Text(words.status).onest(18, 600).foregroundStyle(words.color).multilineTextAlignment(.center)
                Hint(text: words.about, center: true)
                VStack(spacing: 16) {
                    QrCode(text: code.qr)
                    // Четыре строки по три числа: так удобнее читать вслух.
                    VStack(spacing: 8) {
                        ForEach(0..<4, id: \.self) { line in HStack { ForEach(0..<3, id: \.self) { i in Text(code.groups[line * 3 + i]).onest(20, 500).monospacedDigit().tracking(1).frame(maxWidth: .infinity) } } }
                    }
                    .accessibilityElement(children: .combine)
                }
                .padding(20).background(Tone.surface, in: .rect(cornerRadius: 28)).overlay { RoundedRectangle(cornerRadius: 28).strokeBorder(Tone.line) }
                .onChange(of: code.digits) { match = nil }
                .fullScreenCover(isPresented: $scanning) { ScanView(name: peer.title) { compare($0, with: code, trust) } }
                switch match {
                case true?: Hint(text: "Коды совпали: ключ настоящий", center: true, color: Tone.online)
                case false?: Hint(text: "Коды не совпадают. Возможно, ключ подменили: не пишите ничего важного и сверьтесь лично.", center: true, color: Tone.danger)
                case nil: Hint(text: "\(peer.title) увидит такой же код, если откроет проверку шифрования в чате с вами.", center: true)
                }
                switch trust.state {
                case .verified: SecondButton(title: "Отсканировать код собеседника", action: scan)
                case .changed:
                    SecondButton(title: "Отсканировать код собеседника", action: scan)
                    MainButton(title: "Доверяю новому ключу") { verify(trust) }.disabled(match == false)
                default:
                    MainButton(title: "Отсканировать код собеседника", action: scan)
                    SecondButton(title: "Я проверил код") { verify(trust) }.disabled(match == false)
                }
            } else { Hint(text: missing, center: true).padding(.top, 24) }
        }
        .onAppear { model.talks.checkPeer(userId: peer.id) }
    }

    private func verify(_ trust: PeerKey) { model.talks.verifyPeer(userId: peer.id, key: trust) }

    private func scan() {
        match = nil
        Task { if await Lens.allowed() { scanning = true } else { model.desk.problem = "Без камеры код не отсканировать. Сверьте цифры или разрешите камеру в Настройках" } }
    }

    private func compare(_ text: String, with code: SafetyCode, _ trust: PeerKey) -> Bool {
        guard let found = SafetyCode.companion.parse(text: text) else { return false }
        match = found.digits == code.digits
        // О смене сверенного ключа решает человек: ему мало одного совпадения, надо прочитать, что случилось.
        if match == true, trust.state != .changed, trust.state != .verified { verify(trust) }
        return true
    }

    private var missing: String {
        if !(model.view?.keys is KeyStatusReady) { return "Сначала откройте переписку на этом устройстве." }
        return model.view?.connected == true ? "Собеседник ещё не настроил шифрование. Код появится, когда он откроет личные чаты." : "Код появится, когда будет связь."
    }

    private func words(_ state: PeerKey.State) -> (status: String, about: String, color: Color) {
        switch state {
        case .verified: ("Ключ проверен", "Сообщения читаете только вы и \(peer.title). Если ключ сменится, Quazar остановит отправку и спросит вас.", Tone.online)
        case .rekeyed: ("Собеседник сменил ключ, новый код вы ещё не сверяли", "Так бывает, когда человек потерял телефон или переустановил приложение. Сообщения отправляются как обычно. Если переписка важная, сверьте новый код лично или голосом.", Tone.text)
        case .changed: ("Изменился ключ, который вы проверяли", """
            Чаще всего это безопасно: собеседник потерял все устройства и создал новые ключи. Реже так выглядит попытка подменить ключ, чтобы читать вашу переписку.

            Спросите собеседника лично или голосом, менял ли он ключи, и сверьте код. Совпал — доверяйте новому ключу. Не совпал — не пишите ничего важного.

            Пока вы не подтвердите новый ключ, личные сообщения ему не отправляются. Его сообщения приходят, прежняя переписка читается.
            """, Tone.danger)
        default: ("Шифрование работает, код вы ещё не сверяли", "Сверьте код с собеседником лично или голосом: у вас обоих он должен быть одинаковым. Тогда вы точно знаете, что посередине никого нет.", Tone.text)
        }
    }
}
