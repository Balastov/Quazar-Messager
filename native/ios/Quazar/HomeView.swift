import QuazarCore
import SwiftUI

/// На iPhone чат открывается поверх списка, на iPad список слева, чат справа.
struct HomeView: View {
    @Bindable var desk: Desk
    @State private var columns = NavigationSplitViewVisibility.all

    var body: some View {
        NavigationSplitView(columnVisibility: $columns) {
            ChatListView(desk: desk).navigationSplitViewColumnWidth(min: 300, ideal: 360, max: 420)
        } detail: {
            if let id = desk.open { ChatScreen(model: desk.chat(id)).id(id) } else { Nothing() }
        }
        .navigationSplitViewStyle(.balanced)
        .overlay(alignment: .bottom) { if let problem = desk.problem { Toast(text: problem) { desk.problem = nil }.id(problem) } }
        .animation(.default, value: desk.problem)
    }
}

private struct Nothing: View {
    var body: some View {
        ZStack {
            Sky()
            VStack(spacing: 12) {
                GlowingMark(size: 120)
                Hint(text: "Выберите чат слева или начните новый.", center: true)
            }
            .padding(24)
        }
    }
}

/// Сообщение внизу экрана, исчезает само.
struct Toast: View {
    let text: String
    let onGone: () -> Void

    var body: some View {
        Text(text).onest(15).foregroundStyle(Tone.text).multilineTextAlignment(.center).padding(.horizontal, 18).padding(.vertical, 12)
            .background(Tone.surfaceHigh, in: .rect(cornerRadius: 18)).overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(Tone.line) }
            .padding(.horizontal, 24).padding(.bottom, 84).onTapGesture(perform: onGone)
            .task { try? await Task.sleep(for: .seconds(4)); if !Task.isCancelled { onGone() } }
    }
}
