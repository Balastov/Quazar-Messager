import QuazarCore
import SwiftUI

/// Временный экран вошедшего: на его месте появятся чаты.
struct HomeView: View {
    let user: User
    let onSignOut: () -> Void
    @State private var asking = false

    var body: some View {
        ZStack {
            Sky()
            VStack(spacing: 12) {
                Spacer()
                GlowingMark(size: 150)
                Text(user.title).onest(28, 700).multilineTextAlignment(.center)
                Hint(text: ["@\(user.username)", user.phone.map { Phone.shared.display(e164: $0) }].compactMap { $0 }.joined(separator: " · "), center: true)
                Lead(text: "Вы вошли в Quazar. Чаты появятся в следующей сборке.").padding(.top, 12)
                Spacer()
                SecondButton(title: "Выйти") { asking = true }
            }
            .foregroundStyle(Night.text).padding(24).frame(maxWidth: 460)
        }
        .alert("Выйти из аккаунта?", isPresented: $asking) {
            Button("Выйти", role: .destructive, action: onSignOut)
            Button("Отмена", role: .cancel) {}
        }
    }
}
