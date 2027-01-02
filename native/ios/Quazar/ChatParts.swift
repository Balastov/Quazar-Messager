import QuazarCore
import SwiftUI

struct Avatar: View {
    let name: String
    let id: String
    let path: String?
    let size: CGFloat
    var symbol: String?
    var online = false
    let pictures: Pictures
    @State private var image: UIImage?

    private static let paints: [(UInt32, UInt32)] = [
        (0x17806A, 0x0F5F55), (0xD42E7C, 0xA31C5E), (0x2F74E0, 0x1E55B5), (0x9A48E6, 0x6D28D9), (0xC2571A, 0x93380F), (0x1583A0, 0x0D5C74),
    ]

    var body: some View {
        // Цвет тот же, что в приложении для Android: человек узнаёт собеседника и по нему.
        let paint = Self.paints[id.hue(Self.paints.count)]
        ZStack {
            Circle().fill(LinearGradient(colors: [Color(hex: paint.0), Color(hex: paint.1)], startPoint: .topLeading, endPoint: .bottomTrailing))
            if let picture = image ?? path.flatMap(pictures.cached) { Image(uiImage: picture).resizable().scaledToFill().frame(width: size, height: size).clipShape(.circle) }
            else if let symbol { Image(systemName: symbol).font(.system(size: size * 0.42)).foregroundStyle(.white) }
            else { Text(name.initials).font(Font(Onest.font(size * 0.35, 600) as CTFont)).foregroundStyle(.white) }
        }
        .frame(width: size, height: size)
        .overlay(alignment: .bottomTrailing) { if online { Circle().fill(Tone.online).frame(width: size * 0.24, height: size * 0.24).overlay { Circle().strokeBorder(Tone.background, lineWidth: 2) } } }
        .task(id: path) { if let path { image = await pictures.avatar(path) } else { image = nil } }
        .accessibilityHidden(true)
    }
}

extension String {
    /// Номер цвета из count: одинаковый на всех устройствах (hashCode из Java).
    func hue(_ count: Int) -> Int { Int(utf16.reduce(Int32(0)) { $0 &* 31 &+ Int32($1) } & .max) % count }

    var initials: String {
        let words = split(whereSeparator: \.isWhitespace).filter { $0.first.map { $0.isLetter || $0.isNumber } == true }
        return (words.isEmpty ? "?" : words.count == 1 ? String(words[0].prefix(2)) : "\(words[0].first!)\(words[1].first!)").uppercased()
    }
}

struct ChatAvatar: View {
    let line: ChatLine
    let size: CGFloat
    let pictures: Pictures

    var body: some View {
        Avatar(name: line.title, id: line.person?.id ?? line.id, path: line.person?.avatarUrl, size: size, symbol: line.type == "saved" ? "bookmark" : nil, online: line.online, pictures: pictures)
    }
}

/// Галочки: одна — отправлено, две — доставлено, две цветные — прочитано.
struct StatusMark: View {
    let mark: LineMark
    let quiet: Color
    let read: Color

    var body: some View {
        switch mark {
        case .waiting: Image(systemName: "clock").font(.system(size: 12)).foregroundStyle(quiet).accessibilityLabel("Ждёт отправки")
        case .failed: Image(systemName: "exclamationmark.circle").font(.system(size: 13)).foregroundStyle(Tone.danger).accessibilityLabel("Не отправлено")
        case .read: Ticks(two: true).stroke(read, style: Ticks.line).frame(width: 16, height: 16).accessibilityLabel("Прочитано")
        case .delivered: Ticks(two: true).stroke(quiet, style: Ticks.line).frame(width: 16, height: 16).accessibilityLabel("Доставлено")
        default: Ticks(two: false).stroke(quiet, style: Ticks.line).frame(width: 16, height: 16).accessibilityLabel("Отправлено")
        }
    }
}

/// Рисунок Lucide, тот же, что на сайте.
private struct Ticks: Shape {
    static let line = StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round)
    let two: Bool

    func path(in rect: CGRect) -> Path {
        let k = rect.width / 24
        return Path { p in
            func draw(_ points: [(CGFloat, CGFloat)]) { p.addLines(points.map { CGPoint(x: $0.0 * k, y: $0.1 * k) }) }
            if two { draw([(18, 6), (7, 17), (2, 12)]); draw([(22, 10), (14.5, 17.5), (13, 16)]) } else { draw([(20, 6), (9, 17), (4, 12)]) }
        }
    }
}

struct Chip: View {
    let text: String
    let chosen: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(text).onest(14, 500).foregroundStyle(chosen ? Tone.onSelected : Tone.muted).lineLimit(1).padding(.horizontal, 14).padding(.vertical, 8)
                .background(chosen ? Tone.selected : .clear, in: .rect(cornerRadius: chosen ? 18 : 10))
                .overlay { RoundedRectangle(cornerRadius: chosen ? 18 : 10).strokeBorder(chosen ? .clear : Tone.line) }
                .frame(minHeight: 48).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityAddTraits(chosen ? .isSelected : [])
    }
}

struct Subtitle: View {
    let text: String

    var body: some View {
        Text(text).onest(14, 600).foregroundStyle(Tone.muted).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 6)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Полоска с важным: что случилось и что с этим сделать.
struct Notice: View {
    let text: String
    let button: String
    var onClose: (() -> Void)?
    let action: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 8) {
                Hint(text: text, color: Tone.text)
                Button(action: action) { Text(button).onest(15, 600).foregroundStyle(Tone.accentText).frame(minHeight: 32).contentShape(.rect) }.buttonStyle(.plain)
            }
            if let onClose { Button("Скрыть", systemImage: "xmark", action: onClose).labelStyle(.iconOnly).foregroundStyle(Tone.muted).frame(width: 32, height: 32).buttonStyle(.plain) }
        }
        .padding(14).background(Tone.surfaceHigh, in: .rect(cornerRadius: 18)).padding(.horizontal, 12).padding(.vertical, 6)
    }
}

/// Лист поверх чатов: заголовок, «Закрыть» и содержимое посередине.
struct Card<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content
    @Environment(\.dismiss) private var close

    var body: some View {
        NavigationStack {
            ScrollView { VStack(spacing: 14) { content }.frame(maxWidth: 460).padding(24).frame(maxWidth: .infinity) }
                .scrollDismissesKeyboard(.interactively).background(Tone.background).foregroundStyle(Tone.text)
                .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Закрыть") { close() } } }
        }
    }
}

struct Headline: View {
    let text: String

    var body: some View { Text(text).onest(22, 600).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader) }
}

/// Сколько непрочитанного.
struct Counter: View {
    let count: Int

    var body: some View {
        Text(count > 999 ? "999+" : "\(count)").onest(12, 700).foregroundStyle(Tone.onOnline).padding(.horizontal, 6)
            .frame(minWidth: 22, minHeight: 22).background(Tone.online, in: .capsule).accessibilityLabel("Непрочитанных: \(count)")
    }
}

/// «1 голос, 2 голоса, 5 голосов».
func plural(_ n: Int, _ one: String, _ few: String, _ many: String) -> String {
    (11...14).contains(n % 100) ? many : n % 10 == 1 ? one : (2...4).contains(n % 10) ? few : many
}
