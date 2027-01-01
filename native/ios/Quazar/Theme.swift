import SwiftUI
import UIKit

/// Цвета тем «Квазар» (тёмная) и «Пульсар» (светлая), те же, что в приложении для Android (ui/Theme.kt).
enum Tone {
    static let background = Color(night: 0x07060F, day: 0xF4F2FA), surface = Color(night: 0x14111F, day: 0xFFFFFF), surfaceHigh = Color(night: 0x1F1A30, day: 0xEAE4F7)
    static let line = Color(night: 0xC4B5FD, day: 0x3B2A6B).opacity(0.14)
    static let text = Color(night: 0xF4F1FF, day: 0x1F1834), muted = Color(night: 0xA79FC4, day: 0x645C80), lead = Color(night: 0xE3D0FA, day: 0x3F3560)
    static let accent = Color(night: 0xA855F7, day: 0x9333EA), accentText = Color(night: 0xC4A1FF, day: 0x7C3AED)
    static let selected = Color(night: 0x3A2562, day: 0xE0D0FC), onSelected = Color(night: 0xEBDDFF, day: 0x4C1D95)
    static let online = Color(night: 0x34D399, day: 0x0B7D57), onOnline = Color(night: 0x052E1F, day: 0xFFFFFF), danger = Color(night: 0xF87171, day: 0xC81E1E)
    static let button = LinearGradient(colors: [Color(night: 0x9A48E6, day: 0x9A5CF0), Color(hex: 0x7C3AED)], startPoint: .topLeading, endPoint: .bottomTrailing)
    static let ring = Color(night: 0xA78BFA, day: 0x6D28D9), jet = Color(night: 0x2EE59D, day: 0x059669)
    /// «Завершить» и «Выйти».
    static let end = Color(hex: 0xDC2F4B)
    static let star = Color(night: 0xFFFFFF, day: 0xF4F2FA)
    static let incoming = Color(night: 0x241F38, day: 0xFFFFFF), outgoingText = Color(night: 0xFFFFFF, day: 0x140E26)
    static let outgoingMuted = Color(night: 0xE3D0FA, day: 0x65597F), readTick = Color(night: 0x6EE7B7, day: 0x0B7D57)
    static let outgoing = LinearGradient(colors: [Color(night: 0x8A3BD8, day: 0xF1E8FF), Color(night: 0x7B2CBF, day: 0xEADDFF), Color(night: 0x5A189A, day: 0xE3D3FF)], startPoint: .topLeading, endPoint: .bottomTrailing)
    /// «Катапультирование» — одного цвета в обеих темах.
    static let eject = Color(hex: 0xFFD60A), onEject = Color(hex: 0x1A1500)
}

enum ThemeChoice: String, CaseIterable {
    case system, dark, light
    static let key = "theme"

    var title: String { switch self { case .system: "Как в системе"; case .dark: "Тёмная"; case .light: "Светлая" } }

    /// Через окно, а не preferredColorScheme: тот не возвращает «как в системе», пока открыт лист.
    @MainActor func apply() {
        let style: UIUserInterfaceStyle = switch self { case .system: .unspecified; case .dark: .dark; case .light: .light }
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes { scene.windows.forEach { $0.overrideUserInterfaceStyle = style } }
    }
}

extension Color {
    init(night: UInt32, day: UInt32) {
        self.init(uiColor: UIColor { UIColor(Color(hex: $0.userInterfaceStyle == .dark ? night : day)) })
    }

    init(hex: UInt32) {
        self.init(.sRGB, red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

/// Onest: один файл на все насыщенности, поэтому насыщенность задаём осью шрифта.
enum Onest {
    static func font(_ size: CGFloat, _ weight: CGFloat, slanted: Bool = false) -> UIFont {
        let axis = 0x7767_6874 // «wght»
        var descriptor = UIFontDescriptor(fontAttributes: [
            .name: "Onest-Regular", UIFontDescriptor.AttributeName(rawValue: kCTFontVariationAttribute as String): [axis: weight],
        ])
        // Курсива у Onest нет: наклоняем сами.
        if slanted { descriptor = descriptor.withMatrix(CGAffineTransform(a: 1, b: 0, c: 0.2, d: 1, tx: 0, ty: 0)) }
        return UIFont(descriptor: descriptor, size: size)
    }

    /// Для размеченного текста: размер уже с поправкой на настройки человека.
    static func scaled(_ size: CGFloat, _ weight: CGFloat, slanted: Bool = false) -> Font { Font(UIFontMetrics.default.scaledFont(for: font(size, weight, slanted: slanted)) as CTFont) }
}

private struct OnestText: ViewModifier {
    @ScaledMetric var size: CGFloat
    let weight: CGFloat

    init(size: CGFloat, weight: CGFloat) {
        _size = ScaledMetric(wrappedValue: size)
        self.weight = weight
    }

    func body(content: Content) -> some View { content.font(Font(Onest.font(size, weight) as CTFont)) }
}

extension View {
    /// Растёт вместе с размером текста, который человек выбрал в настройках.
    func onest(_ size: CGFloat, _ weight: CGFloat = 400) -> some View { modifier(OnestText(size: size, weight: weight)) }
}
