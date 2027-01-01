import SwiftUI

/// Ночное небо под экраном: отсветы туманности и звёзды, всегда на одних и тех же местах.
struct Sky: View {
    private static let stars: [(x: Double, y: Double, r: Double)] = {
        var seed: UInt64 = 4
        func next() -> Double {
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Double(seed >> 33) / Double(UInt64(1) << 31)
        }
        return (0..<110).map { _ in (next(), next(), 0.6 + next() * 0.8) }
    }()

    var body: some View {
        Canvas { sky, size in
            func glow(_ color: Color, _ x: Double, _ y: Double, _ radius: Double) {
                sky.fill(Path(CGRect(origin: .zero, size: size)), with: .radialGradient(
                    Gradient(colors: [color, color.opacity(0)]), center: CGPoint(x: size.width * x, y: size.height * y), startRadius: 0, endRadius: radius))
            }
            let reach = max(300, min(size.width, size.height) * 0.7)
            glow(Color(hex: 0x7C3AED).opacity(0.3), 0.85, 0.15, reach)
            glow(Color(hex: 0x2B28BE).opacity(0.26), 0, 0.85, reach)
            for star in Self.stars {
                sky.fill(Path(ellipseIn: CGRect(x: star.x * size.width - star.r, y: star.y * size.height - star.r, width: star.r * 2, height: star.r * 2)), with: .color(.white.opacity(0.45)))
            }
        }
        .background(Night.background).ignoresSafeArea().accessibilityHidden(true)
    }
}

/// Знак «Q-джет» со свечением.
struct GlowingMark: View {
    let size: CGFloat

    var body: some View {
        let k = size / 60
        ZStack {
            RadialGradient(colors: [Night.ring.opacity(0.34), Night.ring.opacity(0.1), .clear], center: .center, startRadius: 0, endRadius: 46 * k)
                .frame(width: 92 * k, height: 92 * k)
            Circle().stroke(Night.ring, lineWidth: 5 * k).frame(width: 36 * k, height: 36 * k).shadow(color: Night.ring.opacity(0.7), radius: 5 * k)
            Path { jet in
                jet.move(to: CGPoint(x: 37 * k, y: 37 * k))
                jet.addLine(to: CGPoint(x: 50.1 * k, y: 50.1 * k))
            }
            .stroke(Night.jet, style: StrokeStyle(lineWidth: 5 * k, lineCap: .round)).frame(width: size, height: size).shadow(color: Night.jet.opacity(0.7), radius: 5 * k)
            Circle().fill(Night.jet).frame(width: 9 * k, height: 9 * k).shadow(color: Night.jet.opacity(0.8), radius: 4 * k)
        }
        .frame(width: size, height: size).accessibilityHidden(true)
    }
}

/// Главная кнопка экрана. Пока busy, вместо надписи крутится ожидание.
struct MainButton: View {
    let title: String
    var busy = false
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button { if !busy { action() } } label: {
            ZStack {
                Text(title).onest(16, 600).multilineTextAlignment(.center).opacity(busy ? 0 : 1)
                if busy { ProgressView().tint(.white) }
            }
            .foregroundStyle(.white).padding(.horizontal, 16).padding(.vertical, 12).frame(maxWidth: .infinity, minHeight: 56)
            .background(Night.button, in: .rect(cornerRadius: 28)).contentShape(.rect(cornerRadius: 28))
        }
        .buttonStyle(Pressed()).opacity(enabled || busy ? 1 : 0.45)
    }
}

struct SecondButton<Icon: View>: View {
    let title: String
    let action: () -> Void
    @ViewBuilder let icon: Icon
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                icon
                Text(title).onest(16, 600).multilineTextAlignment(.center)
            }
            .foregroundStyle(Night.text).padding(.horizontal, 16).padding(.vertical, 12).frame(maxWidth: .infinity, minHeight: 56)
            .background(Night.surfaceHigh, in: .rect(cornerRadius: 28)).contentShape(.rect(cornerRadius: 28))
        }
        .buttonStyle(Pressed()).opacity(enabled ? 1 : 0.45)
    }
}

extension SecondButton where Icon == EmptyView {
    init(title: String, action: @escaping () -> Void) { self.init(title: title, action: action) { EmptyView() } }
}

struct LinkButton: View {
    let title: String
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) {
            Text(title).onest(15).foregroundStyle(enabled ? Night.accentText : Night.muted).multilineTextAlignment(.center)
                .frame(maxWidth: .infinity, minHeight: 48).contentShape(.rect)
        }
        .buttonStyle(Pressed())
    }
}

private struct Pressed: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.7 : 1) }
}

struct Hint: View {
    let text: String
    var center = false
    var color = Night.muted

    var body: some View {
        Text(text).onest(14).lineSpacing(3).foregroundStyle(color).multilineTextAlignment(center ? .center : .leading)
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: center ? .center : .leading)
    }
}

struct Lead: View {
    let text: String

    var body: some View {
        Text(text).onest(16).lineSpacing(3).foregroundStyle(Night.lead).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity).padding(.bottom, 4)
    }
}

/// Рамка поля: подпись сверху, ошибка снизу.
struct Field<Content: View>: View {
    let label: String
    var error: String?
    @ViewBuilder let content: Content
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            VStack(alignment: .leading, spacing: 2) {
                Text(label).onest(12).foregroundStyle(focused ? Night.accentText : Night.muted).accessibilityHidden(true)
                content.focused($focused).foregroundStyle(Night.text).accessibilityLabel(label)
            }
            .padding(.horizontal, 16).padding(.vertical, 9).frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
            .background(Night.surface, in: .rect(cornerRadius: 18))
            .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(error != nil ? Night.danger : focused ? Night.accent : Night.line, lineWidth: focused ? 2 : 1) }
            .contentShape(.rect).onTapGesture { focused = true }
            if let error { Hint(text: error, color: Night.danger).padding(.horizontal, 16) }
        }
    }
}
