import QuazarCore
import UIKit
import UserNotifications

/// Адрес для уведомлений система отдаёт только делегату приложения.
final class Doorman: NSObject, UIApplicationDelegate {
    static weak var notices: Notices?

    func application(_ app: UIApplication, didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        // Адрес нужен и без разрешения показывать: его могут дать позже.
        app.registerForRemoteNotifications()
        return true
    }

    func application(_: UIApplication, supportedInterfaceOrientationsFor _: UIWindow?) -> UIInterfaceOrientationMask { UIDevice.current.userInterfaceIdiom == .pad ? .all : Turn.sideways ? .allButUpsideDown : .portrait }

    func application(_: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) { Self.notices?.token = token.map { String(format: "%02x", $0) }.joined() }
    func application(_: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) { NSLog("Quazar: Apple не дала адрес для уведомлений: %@", error.localizedDescription) }
}

/// Уведомления: разрешение, адреса устройства, что показать при открытом приложении и куда ведёт нажатие.
@MainActor @Observable
final class Notices: NSObject {
    /// Куда вести по нажатию.
    enum Target { case chat(String), spot(Spot), star(String) }

    private let pushes: Pushes
    @ObservationIgnored private let center = UNUserNotificationCenter.current()
    /// nil — ещё не спрашивали систему или человека.
    private(set) var allowed: Bool?
    @ObservationIgnored weak var desk: Desk? { didSet { if let target = waiting, desk != nil { waiting = nil; open(target) } } }
    /// Нажали на уведомление, а вход ещё не открыт.
    @ObservationIgnored private var waiting: Target?
    @ObservationIgnored var token: String? { didSet { tell() } }
    @ObservationIgnored var calls: String? { didSet { tell() } }
    /// Проверки в симуляторе: разрешение спрашиваем только там, где проверяем сами уведомления.
    @ObservationIgnored private let quiet: Bool

    init(pushes: Pushes) {
        self.pushes = pushes
        let checks = ProcessInfo.processInfo.environment
        quiet = checks["QUAZAR_SERVER"] != nil && checks["QUAZAR_NOTICES"] == nil
        super.init()
        center.delegate = self
        Doorman.notices = self
        #if DEBUG
        // Симулятору без подписи Apple адреса не даёт. Сервер проверок (native/tools/test_server.py) узнаёт этот и шлёт через simctl.
        if checks["QUAZAR_NOTICES"] != nil {
            token = String(repeating: "5e", count: 32)
            tell()  // didSet внутри init не срабатывает.
        }
        #endif
    }

    /// Сборка из Xcode получает уведомления через пробный сервер Apple.
    private var sandbox: Bool {
        #if DEBUG
        true
        #else
        false
        #endif
    }

    private func tell() { if let token { pushes.address(token: token, calls: calls, sandbox: sandbox) } }

    /// Переписка открыта, и понятно зачем: спрашиваем один раз, дальше — в настройках системы.
    func ask() async {
        guard !quiet else { return }
        if await center.notificationSettings().authorizationStatus == .notDetermined { _ = try? await center.requestAuthorization(options: [.alert, .sound]) }
        await look()
    }

    func look() async {
        let status = await center.notificationSettings().authorizationStatus
        allowed = status == .notDetermined ? nil : status != .denied
    }

    func test() async -> String { await withCheckedContinuation { back in pushes.test { back.resume(returning: $0) } } }

    func missed(_ name: String, _ chat: String) {
        let card = UNMutableNotificationContent()
        card.title = name
        card.body = "Пропущенный звонок"
        card.sound = .default
        card.threadIdentifier = "quazar-chat-\(chat)"
        card.userInfo = ["kind": "message", "chatId": chat]
        center.add(UNNotificationRequest(identifier: "missed-\(UUID().uuidString)", content: card, trigger: nil))
    }

    /// Переписка перед глазами: её уведомления больше не нужны.
    func seen(_ target: Target) {
        center.getDeliveredNotifications { [center] all in
            let old = all.filter { Self.target($0.request.content.userInfo).map { Self.same($0, target) } == true }.map(\.request.identifier)
            if !old.isEmpty { center.removeDeliveredNotifications(withIdentifiers: old) }
        }
    }

    /// Вышли из аккаунта.
    func clear() { center.removeAllDeliveredNotifications() }

    private func open(_ target: Target) {
        guard let desk else { waiting = target; return }
        desk.talking.show(nil)
        switch target {
        case let .chat(id): desk.side = .chats; desk.open = id
        case let .spot(spot): desk.side = .stars; desk.talks.stars.choose(starId: spot.star); desk.spot = Spot(star: spot.star, channel: spot.channel); if spot.root != nil { desk.branch = spot }
        case let .star(id): desk.side = .stars; desk.talks.stars.choose(starId: id); desk.spot = nil
        }
    }

    private nonisolated static func target(_ data: [AnyHashable: Any]) -> Target? {
        func field(_ name: String) -> String? { (data[name] as? String).flatMap { $0.isEmpty ? nil : $0 } }
        switch field("kind") {
        case "message", "call": return field("chatId").map { .chat($0) }
        case "star" where field("queue") == nil:
            guard let star = field("starId"), let channel = field("channelId") else { return nil }
            return .spot(Spot(star: star, channel: channel, root: field("threadId")))
        case "star", "door", "inbox": return field("starId").map { .star($0) }
        default: return nil
        }
    }

    private nonisolated static func same(_ a: Target, _ b: Target) -> Bool {
        switch (a, b) {
        case let (.chat(a), .chat(b)): a == b
        case let (.spot(a), .spot(b)): a == b
        default: false
        }
    }
}

extension Notices: UNUserNotificationCenterDelegate {
    // Не async: после него система получила бы ответ не на главном потоке и закрыла бы приложение.

    /// Приложение на экране: открытая переписка и так перед глазами, стук и приглашения показываем сами.
    nonisolated func userNotificationCenter(_: UNUserNotificationCenter, willPresent notice: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        let data = notice.request.content.userInfo, target = Self.target(data), kind = data["kind"] as? String
        if kind == "door" || data["queue"] != nil { return done([]) }
        DispatchQueue.main.async {
            let open = MainActor.assumeIsolated { self.desk?.watched }
            if let target, let open, Self.same(target, open) { return done([]) }
            done([.banner, .list, .sound])
        }
    }

    nonisolated func userNotificationCenter(_: UNUserNotificationCenter, didReceive answer: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let data = answer.notification.request.content.userInfo
        #if DEBUG
        if ProcessInfo.processInfo.environment["QUAZAR_NOTICES"] != nil { Self.rehearse(data) }
        #endif
        DispatchQueue.main.async {
            if let target = Self.target(data) { MainActor.assumeIsolated { self.open(target) } }
            done()
        }
    }

    #if DEBUG
    /// simctl push расширение не запускает. Чтобы проверить его работу в симуляторе, текст достаём тем же путём и показываем сами.
    private nonisolated static func rehearse(_ data: [AnyHashable: Any]) {
        guard let chat = data["chatId"] as? String, let id = data["messageId"] as? String else { return }
        let reader = Vault.reader()
        reader.words(chatId: chat, messageId: id) { words in
            let card = UNMutableNotificationContent()
            card.title = "Текст из расширения"
            card.body = words ?? "не расшифрован"
            UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "rehearsal", content: card, trigger: nil))
            _ = reader  // Пока не ответил, нужен живым.
        }
    }
    #endif
}
