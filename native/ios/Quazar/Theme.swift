import SwiftUI
import UIKit

/// Тёмная тема «Квазар», те же цвета, что в приложении для Android (ui/Theme.kt).
enum Night {
    static let background = Color(hex: 0x07060F), surface = Color(hex: 0x14111F), surfaceHigh = Color(hex: 0x1F1A30)
    static let line = Color(hex: 0xC4B5FD).opacity(0.14)
    static let text = Color(hex: 0xF4F1FF), muted = Color(hex: 0xA79FC4), lead = Color(hex: 0xE3D0FA)
    static let accent = Color(hex: 0xA855F7), accentText = Color(hex: 0xC4A1FF), selected = Color(hex: 0x3A2562), onSelected = Color(hex: 0xEBDDFF)
    static let online = Color(hex: 0x34D399), danger = Color(hex: 0xF87171)
    static let button = LinearGradient(colors: [Color(hex: 0x9A48E6), Color(hex: 0x7C3AED)], startPoint: .topLeading, endPoint: .bottomTrailing)
    static let ring = Color(hex: 0xA78BFA), jet = Color(hex: 0x2EE59D)
}

extension Color {
    init(hex: UInt32) {
        self.init(.sRGB, red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

/// Onest: один файл на все насыщенности, поэтому насыщенность задаём осью шрифта.
enum Onest {
    static func font(_ size: CGFloat, _ weight: CGFloat) -> UIFont {
        let axis = 0x7767_6874 // «wght»
        let descriptor = UIFontDescriptor(fontAttributes: [
            .name: "Onest-Regular", UIFontDescriptor.AttributeName(rawValue: kCTFontVariationAttribute as String): [axis: weight],
        ])
        return UIFont(descriptor: descriptor, size: size)
    }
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
