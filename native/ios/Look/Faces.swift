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
