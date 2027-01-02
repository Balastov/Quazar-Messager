import Foundation
import WidgetKit

/// Что видно на виджете. Пишет приложение, а пока оно закрыто — расширение уведомлений; сам виджет в сеть не ходит.
struct Glance: Codable, Equatable {
    struct Chat: Codable, Equatable, Identifiable { let id: String; var name: String; var count: Int }
    struct Meeting: Codable, Equatable { let star: String, room: String, title: String, place: String, starts: Date, ends: Date }

    /// Непрочитанных в личных чатах, и отдельно — в Звёздах.
    var unread = 0
    var stars = 0
    /// Первые непрочитанные чаты.
    var chats: [Chat] = []
    var meetings: [Meeting] = []
    /// Включён замок: имён и названий виджет не показывает.
    var hidden = false

    private static var store: UserDefaults? { UserDefaults(suiteName: "group.ru.quazarmsg.app") }

    /// nil — не вошли.
    static var now: Glance? {
        get { store?.data(forKey: "glance").flatMap { try? JSONDecoder().decode(Glance.self, from: $0) } }
        set {
            guard newValue != now else { return }
            store?.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: "glance")
            WidgetCenter.shared.reloadAllTimelines()
        }
    }

    /// Пришло уведомление о личном сообщении, а приложение закрыто.
    static func bump(chat: String, name: String) {
        guard var glance = now else { return }
        glance.unread += 1
        if let i = glance.chats.firstIndex(where: { $0.id == chat }) {
            var one = glance.chats.remove(at: i)
            one.count += 1
            glance.chats.insert(one, at: 0)
        } else { glance.chats = [Chat(id: chat, name: glance.hidden ? "" : name, count: 1)] + glance.chats.prefix(2) }
        now = glance
    }

    /// Куда ведёт нажатие. Такие ссылки приходят только от своего виджета.
    static func link(chat: String) -> URL { URL(string: "quazar://chat/\(chat)")! }
    static func link(_ meeting: Meeting) -> URL { URL(string: "quazar://room/\(meeting.star)/\(meeting.room)")! }
}
