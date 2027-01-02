import SwiftUI
import WidgetKit

@main
struct QuazarWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ru.quazarmsg.glance", provider: Times()) { GlanceView(now: $0) }
            .configurationDisplayName("Quazar").description("Непрочитанные сообщения и ближайшая встреча.")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

struct Moment: TimelineEntry {
    let date: Date
    /// nil — не вошли.
    let glance: Glance?
    /// Встреча, которая идёт или будет следующей.
    var meeting: Glance.Meeting? { glance?.meetings.first { $0.ends > date } }
}

private struct Times: TimelineProvider {
    private static let sample = Glance(unread: 3, stars: 2, chats: [.init(id: "1", name: "Соня", count: 2), .init(id: "2", name: "Олег", count: 1)], meetings: [.init(star: "", room: "", title: "Планёрка", place: "Мостик", starts: .now + 1800, ends: .now + 5400)])

    func placeholder(in _: Context) -> Moment { Moment(date: .now, glance: Self.sample) }
    func getSnapshot(in context: Context, completion: @escaping (Moment) -> Void) { completion(Moment(date: .now, glance: context.isPreview ? Glance.now ?? Self.sample : Glance.now)) }

    /// Новости приносят приложение и уведомления; само время меняет только встречи и слово «завтра».
    func getTimeline(in _: Context, completion: @escaping (Timeline<Moment>) -> Void) {
        let glance = Glance.now, now = Date.now
        let turns = Set((glance?.meetings ?? []).flatMap { [$0.starts, $0.ends] }.filter { $0 > now }).union([1, 2].compactMap { Calendar.current.date(byAdding: .day, value: $0, to: Calendar.current.startOfDay(for: now)) }).sorted()
        completion(Timeline(entries: ([now] + turns).map { Moment(date: $0, glance: glance) }, policy: .never))
    }
}

/// Цвета — как в Look/Theme.swift: тянуть оттуда всё ядро маленькому виджету незачем.
private enum Hue {
    static let back = pair(0x07060F, 0xF4F2FA), text = pair(0xF4F1FF, 0x1F1834), muted = pair(0xA79FC4, 0x645C80), accent = pair(0xC4A1FF, 0x7C3AED), live = pair(0x34D399, 0x0B7D57)

    private static func pair(_ night: UInt32, _ day: UInt32) -> Color {
        Color(uiColor: UIColor { let hex = $0.userInterfaceStyle == .dark ? night : day; return UIColor(red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1) })
    }
}

private struct GlanceView: View {
    let now: Moment
    @Environment(\.widgetFamily) private var family

    private var unread: Int { now.glance.map { $0.unread + $0.stars } ?? 0 }
    private var count: String { unread > 999 ? "999+" : "\(unread)" }
    private var news: String { unread == 0 ? "Всё прочитано" : "Непрочитанных: \(count)" }

    var body: some View {
        switch family {
        case .accessoryCircular:
            ZStack { AccessoryWidgetBackground(); VStack(spacing: 0) { Image(systemName: unread == 0 ? "checkmark" : "bubble.left.fill").font(.caption2); if unread > 0 { Text(count).font(.title3.bold()).minimumScaleFactor(0.5) } } }
                .accessibilityElement().accessibilityLabel("Quazar. \(news)").containerBackground(.clear, for: .widget)
        case .accessoryInline: Text(now.meeting.map { "\(hour($0.starts)) \(title($0))" } ?? news).containerBackground(.clear, for: .widget)
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Text(now.glance == nil ? "Войдите в Quazar" : news).font(.headline)
                if let meeting = now.meeting { Text(title(meeting)).privacySensitive(); Text(when(meeting)).foregroundStyle(.secondary) } else if let first = now.glance?.chats.first, !first.name.isEmpty { Text(first.name).privacySensitive() }
            }
            .lineLimit(1).frame(maxWidth: .infinity, alignment: .leading).containerBackground(.clear, for: .widget)
        default:
            Group {
                if now.glance == nil { Text("Войдите в Quazar, и здесь появятся сообщения и встречи.").font(.footnote).foregroundStyle(Hue.muted) }
                else if family == .systemSmall { VStack(alignment: .leading, spacing: 0) { total; Spacer(minLength: 6); if let meeting = now.meeting { plan(meeting) } else { names(2) } } }
                else { HStack(alignment: .top, spacing: 16) { VStack(alignment: .leading, spacing: 0) { total; Spacer(minLength: 6); if let meeting = now.meeting { Link(destination: Glance.link(meeting)) { plan(meeting) } } else { Text("Встреч впереди нет").font(.caption).foregroundStyle(Hue.muted) } }.frame(maxWidth: .infinity, alignment: .leading); names(3).frame(maxWidth: .infinity, alignment: .leading) } }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).foregroundStyle(Hue.text).containerBackground(Hue.back, for: .widget)
        }
    }

    private var total: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(count).font(.system(size: 38, weight: .semibold, design: .rounded)).foregroundStyle(unread == 0 ? Hue.muted : Hue.accent).minimumScaleFactor(0.6).lineLimit(1)
            Text(unread == 0 ? "Всё прочитано" : "непрочитанных").font(.caption).foregroundStyle(Hue.muted)
        }
        .accessibilityElement().accessibilityLabel(news)
    }

    private func plan(_ meeting: Glance.Meeting) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(title(meeting)).font(.footnote.weight(.semibold)).lineLimit(2).privacySensitive()
            Text(when(meeting)).font(.caption).foregroundStyle(meeting.starts <= now.date ? Hue.live : Hue.muted).lineLimit(1)
        }
    }

    private func names(_ most: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach((now.glance?.chats ?? []).filter { !$0.name.isEmpty }.prefix(most)) { chat in
                Link(destination: Glance.link(chat: chat.id)) {
                    HStack(spacing: 6) {
                        Text(chat.name).font(.footnote.weight(.semibold)).lineLimit(1).privacySensitive()
                        Spacer(minLength: 0)
                        Text("\(chat.count)").font(.caption.weight(.semibold)).foregroundStyle(Hue.accent)
                    }
                }
            }
        }
    }

    private func title(_ meeting: Glance.Meeting) -> String { meeting.title.isEmpty ? "Встреча" : meeting.title }
    private func hour(_ date: Date) -> String { date.formatted(.dateTime.hour().minute().locale(Locale(identifier: "ru_RU"))) }

    private func when(_ meeting: Glance.Meeting) -> String {
        if meeting.starts <= now.date { return "Идёт до \(hour(meeting.ends))" }
        let calendar = Calendar.current, days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now.date), to: calendar.startOfDay(for: meeting.starts)).day ?? 0
        let day = days == 0 ? "Сегодня" : days == 1 ? "Завтра" : meeting.starts.formatted(.dateTime.day().month().locale(Locale(identifier: "ru_RU")))
        return "\(day) в \(hour(meeting.starts))"
    }
}
