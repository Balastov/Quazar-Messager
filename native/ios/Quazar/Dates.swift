import Foundation
import QuazarCore

/// Время сервера — словами для человека, в часовом поясе устройства.
enum Dates {
    private static func format(_ pattern: String) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ru_RU")
        f.dateFormat = pattern
        return f
    }
    private static let clock = format("HH:mm"), dayMonth = format("d MMMM"), dayMonthYear = format("d MMMM yyyy"), short = format("dd.MM.yy"), weekday = format("EE")
    private static let exact = ISO8601DateFormatter.with([.withInternetDateTime, .withFractionalSeconds]), whole = ISO8601DateFormatter.with([.withInternetDateTime])
    private static var calendar: Calendar { .current }

    static func parse(_ value: String) -> Date? {
        // Сервер иногда отдаёт время без пояса — это UTC.
        for text in [value, value + "Z"] { if let date = exact.date(from: text) ?? whole.date(from: text) { return date } }
        return nil
    }

    static func time(_ value: String) -> String { parse(value).map(clock.string) ?? "" }

    static func day(_ value: String) -> String {
        guard let date = parse(value) else { return "" }
        if calendar.isDateInToday(date) { return "Сегодня" }
        if calendar.isDateInYesterday(date) { return "Вчера" }
        return full(date)
    }

    static func full(_ date: Date) -> String { (calendar.isDate(date, equalTo: .now, toGranularity: .year) ? dayMonth : dayMonthYear).string(from: date) }

    /// Для списка чатов: сегодня — время, на этой неделе — день недели, раньше — дата.
    static func brief(_ value: String) -> String {
        guard let date = parse(value) else { return "" }
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: .now)).day ?? 0
        return (days <= 0 ? clock : days < 7 ? weekday : short).string(from: date)
    }

    /// День без времени, как его хранит сервер: 2026-12-30.
    private static let dayOnly: DateFormatter = { let f = format("yyyy-MM-dd"); f.locale = Locale(identifier: "en_US_POSIX"); f.calendar = Calendar(identifier: .gregorian); return f }()
    static func plain(_ value: String) -> Date? { dayOnly.date(from: value) }
    static func plain(_ date: Date) -> String { dayOnly.string(from: date) }

    private static let moscowClock = moscow("HH:mm"), moscowDay = moscow("d MMMM"), moscowCalendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "Europe/Moscow") ?? .current; return c }()
    private static func moscow(_ pattern: String) -> DateFormatter { let f = format(pattern); f.timeZone = TimeZone(identifier: "Europe/Moscow"); return f }

    /// О том, что впереди: «сегодня в 18:30», «3 января в 12:00».
    static func ahead(_ value: String, moscow: Bool = false) -> String {
        guard let date = parse(value) else { return "" }
        let days = moscow ? moscowCalendar : calendar
        let day = days.isDateInToday(date) ? "сегодня" : days.isDateInTomorrow(date) ? "завтра" : (moscow ? moscowDay : dayMonth).string(from: date)
        return "\(day) в \((moscow ? moscowClock : clock).string(from: date))"
    }

    /// Когда что-то закончится: «18:00» сегодня, иначе с датой.
    static func until(_ value: String) -> String {
        guard let date = parse(value) else { return "" }
        return calendar.isDateInToday(date) ? clock.string(from: date) : "\(full(date)), \(clock.string(from: date))"
    }

    static func presence(_ p: Presence?) -> String {
        guard let p else { return "" }
        if p.online { return p.status == "away" ? "отошёл(ла)" : "в сети" }
        guard let seen = p.lastSeen.flatMap(parse) else { return "не в сети" }
        let minutes = Int(Date.now.timeIntervalSince(seen) / 60)
        if minutes < 1 { return "был(а) только что" }
        if minutes < 60 { return "был(а) \(minutes) мин назад" }
        if calendar.isDateInToday(seen) { return "был(а) в \(clock.string(from: seen))" }
        if calendar.isDateInYesterday(seen) { return "был(а) вчера в \(clock.string(from: seen))" }
        return "был(а) \(full(seen))"
    }
}

private extension ISO8601DateFormatter {
    static func with(_ options: Options) -> ISO8601DateFormatter {
        let f = ISO8601DateFormatter()
        f.formatOptions = options
        return f
    }
}
