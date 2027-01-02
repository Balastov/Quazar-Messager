import QuazarCore
import UserNotifications

/// Сервер присылает «имя — Новое сообщение» и номер сообщения. Расширение забирает его и расшифровывает прямо
/// на устройстве, мимо Apple. Не вышло или не успели — остаётся то, что пришло.
final class NoticeService: UNNotificationServiceExtension {
    /// Одно на процесс: система держит его живым между уведомлениями.
    private static let reader = Vault.reader()

    private let lock = NSLock()
    private var show: ((UNNotificationContent) -> Void)?
    private var plain: UNNotificationContent?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
        lock.withLock { show = handler; plain = request.content }
        let data = request.content.userInfo
        guard let chat = data["chatId"] as? String, let id = data["messageId"] as? String else { return finish(nil) }
        // Приложение на экране посчитает точнее и само.
        if data["kind"] as? String == "message" { Glance.bump(chat: chat, name: request.content.title) }
        Self.reader.words(chatId: chat, messageId: id) { [weak self] in self?.finish($0) }
    }

    override func serviceExtensionTimeWillExpire() { finish(nil) }

    private func finish(_ words: String?) {
        let (show, plain) = lock.withLock { defer { self.show = nil }; return (self.show, self.plain) }
        guard let show, let plain else { return }
        guard let words, let full = plain.mutableCopy() as? UNMutableNotificationContent else { return show(plain) }
        full.body = words
        show(full)
    }
}
