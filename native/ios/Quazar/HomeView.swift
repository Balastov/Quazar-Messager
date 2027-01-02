import QuazarCore
import SwiftUI

/// На iPhone чат открывается поверх списка, на iPad список слева, чат справа.
struct HomeView: View {
    @Bindable var desk: Desk
    @Environment(\.scenePhase) private var phase
    @Environment(\.horizontalSizeClass) private var width
    @State private var columns = NavigationSplitViewVisibility.all

    var body: some View {
        VStack(spacing: 0) {
            // Разговор свёрнут: вернуться в него можно с любого экрана.
            if let call = desk.talking.call, desk.talking.place == nil, call.call.phase != .ended { CallCapsule(desk: desk, now: call) }
            else if let room = desk.talking.room, desk.talking.place == nil { RoomCapsule(now: room, onOpen: { desk.talking.show(.room) }) { desk.talking.rooms.leave() } }
            main
        }
        .background(Tone.surface)
        .overlay(alignment: .top) { DoorCards(desk: desk) }
        .sheet(item: $desk.invited) { JoinStarView(desk: desk, link: $0.link) }
        .environment(\.openURL, desk.links)
    }

    /// Узко: один экран поверх другого. Свёрнутый NavigationSplitView не годится: «Назад» из ветки уводит сразу к списку.
    private var narrow: Bool { UIDevice.current.userInterfaceIdiom == .phone || width == .compact }

    private var main: some View {
        Group {
            if narrow {
                NavigationStack {
                    side.navigationDestination(item: $desk.front) { front in
                        switch front {
                        case let .chat(id): ChatScreen(model: desk.chat(id)).id(id)
                        case let .spot(spot): place(spot).id(spot)
                        }
                    }
                }
            } else { split }
        }
        .onChange(of: phase) { _, now in if now == .active { desk.wake() } else if now == .background { desk.sleep() } }
        .overlay(alignment: .bottom) { if let problem = desk.problem { Toast(text: problem) { desk.problem = nil }.id(problem) } }
        .animation(.default, value: desk.problem)
    }

    private var side: some View {
        Group { switch desk.side { case .chats: ChatListView(desk: desk); case .calls: CallsView(desk: desk); case .stars: ConstellationView(desk: desk) } }
            .safeAreaInset(edge: .bottom, spacing: 0) { BottomMenu(desk: desk) }
    }

    @ViewBuilder private func place(_ spot: Spot) -> some View {
        switch spot.kind {
        case .talk: ChatScreen(model: desk.chat(spot)).navigationDestination(item: $desk.branch) { ChatScreen(model: desk.chat($0)) }
        case .pupil: ChatScreen(model: desk.chat(spot))
        case .visit: VisitView(desk: desk, code: spot.star).navigationDestination(item: $desk.branch) { ChatScreen(model: desk.chat($0)) }
        case .gazer: GazerView(desk: desk, starId: spot.star)
        case .tasks: TasksView(desk: desk, starId: spot.star)
        case .calendar: RoomCalendar(desk: desk, starId: spot.star, room: spot.channel)
        }
    }

    private var split: some View {
        NavigationSplitView(columnVisibility: $columns) { side.navigationSplitViewColumnWidth(min: 300, ideal: 360, max: 420) } detail: {
            switch desk.side {
            case .chats: if let id = desk.open { ChatScreen(model: desk.chat(id)).id(id) } else { Nothing(text: "Выберите чат слева или начните новый.") }
            case .calls: Nothing(text: "Выберите, кому позвонить или написать.")
            case .stars: if let spot = desk.spot { NavigationStack { place(spot) }.id(spot) } else { Nothing(text: "Выберите Спутник слева.") }
            }
        }
        .navigationSplitViewStyle(.balanced)
    }
}

private struct Nothing: View {
    let text: String

    var body: some View {
        ZStack {
            Sky()
            VStack(spacing: 12) {
                GlowingMark(size: 120)
                Hint(text: text, center: true)
            }
            .padding(24)
        }
    }
}

/// «Чаты», «Звонки» и «Созвездие» под списком.
private struct BottomMenu: View {
    let desk: Desk

    var body: some View {
        HStack(spacing: 0) {
            item(.chats, "Чаты", "bubble.left.and.bubble.right", desk.list.lines.reduce(0) { $0 + Int($1.unread) })
            item(.calls, "Звонки", "phone", 0)
            item(.stars, "Созвездие", "sparkles", Int(desk.stars.fresh))
        }
        .padding(.top, 6).padding(.bottom, 2).background { Tone.surface.ignoresSafeArea(edges: .bottom) }.overlay(alignment: .top) { Rectangle().fill(Tone.line).frame(height: 1) }
    }

    private func item(_ side: Side, _ title: String, _ symbol: String, _ fresh: Int) -> some View {
        let chosen = desk.side == side
        return Button { desk.side = side } label: {
            VStack(spacing: 2) {
                Image(systemName: symbol).symbolVariant(chosen ? .fill : .none).font(.system(size: 20)).frame(width: 60, height: 30).background(chosen ? Tone.selected : .clear, in: .capsule)
                    .overlay(alignment: .topTrailing) { if fresh > 0 { Counter(count: fresh).scaleEffect(0.85).offset(x: 6, y: -4) } }
                Text(title).onest(12, chosen ? 600 : 400)
            }
            .foregroundStyle(chosen ? Tone.onSelected : Tone.muted).frame(maxWidth: .infinity, minHeight: 50).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityLabel(title).accessibilityAddTraits(chosen ? .isSelected : []).accessibilityIdentifier("side-\(side.rawValue)")
    }
}

/// Сообщение внизу экрана, исчезает само.
struct Toast: View {
    let text: String
    let onGone: () -> Void

    var body: some View {
        Text(text).onest(15).foregroundStyle(Tone.text).multilineTextAlignment(.center).padding(.horizontal, 18).padding(.vertical, 12)
            .background(Tone.surfaceHigh, in: .rect(cornerRadius: 18)).overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(Tone.line) }
            .padding(.horizontal, 24).padding(.bottom, 84).accessibilityIdentifier("toast").onTapGesture(perform: onGone)
            .task { try? await Task.sleep(for: .seconds(4)); if !Task.isCancelled { onGone() } }
    }
}
