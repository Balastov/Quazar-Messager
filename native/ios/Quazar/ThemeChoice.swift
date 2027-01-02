import SwiftUI
import UIKit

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
