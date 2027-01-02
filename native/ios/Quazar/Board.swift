import QuazarCore
import SwiftUI

// Доска Комнаты, та же, что на сайте (web/src/components/constellation/RoomBoard.tsx) и в Android (BoardScreen.kt).

enum BoardTool: CaseIterable {
    case pen, move, eraser

    var title: String { switch self { case .pen: "Рисовать"; case .move: "Двигать"; case .eraser: "Ластик" } }
    var symbol: String { switch self { case .pen: "pencil.tip"; case .move: "hand.draw"; case .eraser: "eraser" } }
}

private struct Ink: Identifiable {
    let id: String
    let title: String
    let color: Color

    static let all = [
        Ink(id: "green", title: "Зелёный", color: Color(hex: 0x34D399)), Ink(id: "purple", title: "Фиолетовый", color: Color(hex: 0xC084FC)), Ink(id: "amber", title: "Жёлтый", color: Color(hex: 0xFBBF24)),
        Ink(id: "pink", title: "Розовый", color: Color(hex: 0xF472B6)), Ink(id: "blue", title: "Синий", color: Color(hex: 0x60A5FA)), Ink(id: "white", title: "Белый", color: Self.chalk),
    ]
    static func color(_ id: String) -> Color { all.first { $0.id == id }?.color ?? chalk }
    /// Доска тёмная и в светлой теме: цвета линий подобраны под неё.
    static let slate = Color(hex: 0x0C0B14), card = Color(hex: 0x171323), chalk = Color(hex: 0xF4F1FF)
}

/// Размеры доски и заметки — как на сервере.
private enum Sheet {
    static let size = CGSize(width: 1200, height: 700), note = CGSize(width: 200, height: 120), longest = 1000
}

/// Что из доски видно: во сколько раз приблизили и на сколько сдвинули от середины.
struct Look: Equatable {
    var zoom: CGFloat = 1
    var shift = CGSize.zero

    func scale(_ area: CGSize) -> CGFloat { max(min(area.width / Sheet.size.width, area.height / Sheet.size.height), 0.01) * zoom }

    func frame(_ area: CGSize) -> CGRect {
        let k = scale(area), size = CGSize(width: Sheet.size.width * k, height: Sheet.size.height * k)
        return CGRect(origin: CGPoint(x: (area.width - size.width) / 2 + shift.width, y: (area.height - size.height) / 2 + shift.height), size: size)
    }

    func at(_ point: CGPoint, _ area: CGSize) -> CGPoint {
        let frame = frame(area), k = scale(area)
        return CGPoint(x: (point.x - frame.minX) / k, y: (point.y - frame.minY) / k)
    }

    /// Точка доски под пальцами остаётся под ними. Края доски внутрь экрана не заходят.
    func moved(by: CGFloat, around: CGPoint, pan: CGSize, _ area: CGSize) -> Look {
        let next = min(max(zoom * by, 1), 6), grown = next / zoom
        let x = around.x - area.width / 2, y = around.y - area.height / 2
        let size = Look(zoom: next).frame(area).size
        let wide = max((size.width - area.width) / 2, 0), high = max((size.height - area.height) / 2, 0)
        return Look(zoom: next, shift: CGSize(width: min(max((shift.width - x) * grown + x + pan.width, -wide), wide), height: min(max((shift.height - y) * grown + y + pan.height, -high), high)))
    }
}

/// Заметка, которую пишем или правим.
private struct Writing: Identifiable {
    let item: BoardItem
    var id: String { item.id }
}

/// Открытая доска: что на ней, чем рисуем и что сейчас под пальцем.
@MainActor @Observable
private final class BoardModel {
    let slate: Slate
    private(set) var board: Board?
    private(set) var items: [BoardItem] = []
    private(set) var paths: [String: Path] = [:]
    var tool = BoardTool.pen
    var color = "green"
    var look = Look()
    var area = CGSize.zero
    /// Линия под пальцем или заметка, которую тащат.
    private(set) var draft: BoardItem?
    private(set) var trail = Path()
    var writing: Writing?

    /// Одно касание: откуда начали, какую заметку взяли и сдвинулись ли.
    @ObservationIgnored private var from = CGPoint.zero
    @ObservationIgnored private var last = CGPoint.zero
    @ObservationIgnored private var held: BoardItem?
    @ObservationIgnored private var travelled = false
    @ObservationIgnored private var near: CGFloat = 0
    @ObservationIgnored private nonisolated(unsafe) var watch: Watch?

    init(slate: Slate) { self.slate = slate }
    deinit { watch?.stop() }

    var editable: Bool { board?.editable == true }
    var undoable: Bool { editable && items.contains { $0.isStroke && $0.updatedBy == slate.me } }

    func start() {
        guard watch == nil else { return }
        watch = slate.watch { [weak self] now in MainActor.assumeIsolated { self?.show(now) } }
    }

    func stop() { drop(); watch?.stop(); watch = nil }

    private func show(_ now: Board) {
        board = now
        items = now.items
        // Линии не меняются: считаем только новые.
        paths = Dictionary(uniqueKeysWithValues: items.filter(\.isStroke).map { ($0.id, paths[$0.id] ?? Self.path($0)) })
        if !now.editable { drop() }
    }

    private static func path(_ item: BoardItem) -> Path {
        Path { path in for (i, p) in item.points.enumerated() { if i == 0 { path.move(to: CGPoint(x: p.x, y: p.y)) } else { path.addLine(to: CGPoint(x: p.x, y: p.y)) } } }
    }

    private func busy(_ item: BoardItem) -> Bool { board?.busy(id: item.id) == true }
    private func onBoard(_ p: CGPoint) -> Bool { CGRect(origin: .zero, size: Sheet.size).insetBy(dx: -0.001, dy: -0.001).contains(p) }

    // MARK: касания

    func down(_ point: CGPoint) {
        (from, last, travelled, held) = (point, point, false, nil)
        near = 14 / look.scale(area)
        guard editable else { return }
        let at = look.at(point, area)
        switch tool {
        case .pen:
            guard onBoard(at) else { return }
            draft = slate.fresh(kind: "stroke", color: color).through(at: BoardPoint(x: at.x, y: at.y))
            trail = Path { $0.move(to: at) }
        case .move: held = items.last { !$0.isStroke && $0.touched(at: BoardPoint(x: at.x, y: at.y), near: 0) && !busy($0) }
        case .eraser: break
        }
    }

    func move(_ points: [CGPoint]) {
        guard let point = points.last else { return }
        if hypot(point.x - from.x, point.y - from.y) > 8 { travelled = true }
        if var line = draft, line.isStroke {
            for at in points.map({ look.at($0, area) }) where onBoard(at) {
                line = line.through(at: BoardPoint(x: at.x, y: at.y))
                trail.addLine(to: at)
            }
            draft = line
        } else if let held {
            guard travelled else { return }
            let start = look.at(from, area), at = look.at(point, area)
            draft = held.movedTo(x: held.x + at.x - start.x, y: held.y + at.y - start.y)
        } else if travelled, !editable || tool != .eraser {
            // Мимо заметки — возим саму доску.
            look = look.moved(by: 1, around: .zero, pan: CGSize(width: point.x - last.x, height: point.y - last.y), area)
        }
        last = point
    }

    func up() {
        let touched = look.at(from, area)
        if let draft { slate.put(item: draft.isStroke ? draft.finished() : draft) }
        else if travelled || !editable {}
        else if let held { writing = Writing(item: held) }
        else if tool == .eraser, let item = items.last(where: { $0.touched(at: BoardPoint(x: touched.x, y: touched.y), near: near) && !busy($0) }) { slate.remove(item: item) }
        drop()
    }

    /// Второй палец лёг почти сразу — хотели приблизить, а не рисовать.
    func pinch() { if let draft, draft.isStroke, travelled { slate.put(item: draft.finished()) }; drop() }

    /// Касание забрали — правки не было.
    func drop() { draft = nil; held = nil }

    func note() {
        // В середине того, что сейчас видно; следующая — чуть в стороне, чтобы не закрыть прежнюю.
        let middle = look.at(CGPoint(x: area.width / 2, y: area.height / 2), area), aside = Double(items.count % 6) * 18
        writing = Writing(item: slate.fresh(kind: "note", color: color).movedTo(x: middle.x - Sheet.note.width / 2 + aside, y: middle.y - Sheet.note.height / 2 + aside))
    }
}

/// Доска на весь экран. speaks — включён ли микрофон, nil вне встречи.
struct BoardScreen: View {
    @State private var model: BoardModel
    private let speaks: Bool?
    private let clears: Bool
    private let onMute: (Bool) -> Void
    private let onClose: () -> Void
    @State private var clearing = false
    @Environment(\.verticalSizeClass) private var height
    @Environment(\.scenePhase) private var phase

    init(slate: Slate, speaks: Bool? = nil, clears: Bool = false, onMute: @escaping (Bool) -> Void = { _ in }, onClose: @escaping () -> Void) {
        _model = State(initialValue: BoardModel(slate: slate))
        self.speaks = speaks
        self.clears = clears
        self.onMute = onMute
        self.onClose = onClose
    }

    private var phone: Bool { UIDevice.current.userInterfaceIdiom == .phone }

    var body: some View {
        Group { if height == .compact { lying } else { standing } }
            .background(Tone.background.ignoresSafeArea()).foregroundStyle(Tone.text).defersSystemGestures(on: .all)
            .onAppear { model.start(); Turn.free(true) }
            .onDisappear { model.stop(); Turn.free(false) }
            .onChange(of: phase) { _, now in if now == .background { model.stop() } else if now == .active { model.start() } }
            .sheet(item: $model.writing) { NoteSheet(slate: model.slate, item: $0.item) }
            .confirmationDialog("Очистить доску?", isPresented: $clearing, titleVisibility: .visible) { Button("Очистить", role: .destructive) { model.slate.clear() } } message: { Text("Линии и заметки пропадут у всех. Вернуть их нельзя.") }
    }

    private var standing: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                RoundButton(symbol: "chevron.left", label: "Закрыть доску", action: onClose)
                Text("Доска").onest(20, 600).padding(.leading, 4).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 4)
                if phone { RoundButton(symbol: "rotate.right", label: "Повернуть доску") { Turn.over() } }
                actions
            }
            .padding(.horizontal, 6).frame(minHeight: 60)
            slate
            VStack(spacing: 4) {
                news.padding(.horizontal, 16).padding(.vertical, 6)
                if model.editable {
                    HStack(spacing: 8) { tools }
                    HStack(spacing: 0) { inks }
                }
            }
            .padding(.vertical, 8).frame(maxWidth: .infinity).background(Tone.surface.ignoresSafeArea(edges: .bottom))
        }
    }

    /// На боку доска больше всего: инструменты — по сторонам.
    private var lying: some View {
        HStack(spacing: 4) {
            VStack(spacing: 0) {
                RoundButton(symbol: "chevron.left", label: "Закрыть доску", action: onClose)
                Spacer(minLength: 0)
                actions
                RoundButton(symbol: "rotate.left", label: "Повернуть доску") { Turn.over() }
            }
            VStack(spacing: 0) { slate; news.padding(4) }
            if model.editable {
                ScrollView { VStack(spacing: 0) { tools } }.scrollIndicators(.hidden).frame(width: 48)
                ScrollView { VStack(spacing: 0) { inks } }.scrollIndicators(.hidden).frame(width: 48)
            }
        }
        .padding(.vertical, 6)
    }

    @ViewBuilder private var actions: some View {
        if model.editable {
            if clears { RoundButton(symbol: "trash", label: "Очистить доску", tint: Tone.danger) { clearing = true }.disabled(model.items.isEmpty) }
            RoundButton(symbol: "arrow.uturn.backward", label: "Отменить мою линию") { model.slate.undo() }.disabled(!model.undoable)
        }
        if let speaks { RoundButton(symbol: speaks ? "mic.fill" : "mic.slash.fill", label: speaks ? "Выключить микрофон" : "Включить микрофон", tint: speaks ? Tone.online : Tone.danger) { onMute(speaks) } }
    }

    @ViewBuilder private var tools: some View {
        ForEach(BoardTool.allCases, id: \.self) { tool in
            let chosen = tool == model.tool
            Button { model.tool = tool } label: { Image(systemName: tool.symbol).font(.system(size: 20, weight: .medium)).foregroundStyle(chosen ? Tone.onSelected : Tone.text).frame(width: 48, height: 48).background(chosen ? Tone.selected : .clear, in: .circle).contentShape(.circle) }
                .buttonStyle(.plain).accessibilityLabel(tool.title).accessibilityAddTraits(chosen ? .isSelected : [])
        }
        RoundButton(symbol: "note.text.badge.plus", label: "Добавить заметку") { model.note() }.frame(width: 48, height: 48)
    }

    private var inks: some View { Inks(chosen: Binding { model.color } set: { model.color = $0; if model.tool == .eraser { model.tool = .pen } }) }

    @ViewBuilder private var news: some View {
        let trouble = model.board?.error ?? model.board?.lost
        if let text = trouble ?? (model.board?.loaded != true ? "Открываем доску…" : !model.editable ? "Рисовать можно во время встречи." : nil) { Hint(text: text, center: true, color: trouble != nil ? Tone.danger : Tone.muted).accessibilityIdentifier("board-news") }
    }

    private var slate: some View {
        Canvas { page, size in
            let frame = model.look.frame(size), k = model.look.scale(size), whole = Path(CGRect(origin: .zero, size: Sheet.size))
            page.translateBy(x: frame.minX, y: frame.minY)
            page.scaleBy(x: k, y: k)
            page.fill(whole, with: .color(Ink.slate))
            for item in model.items where item.id != model.draft?.id { draw(item, model.paths[item.id], on: page) }
            page.stroke(whole, with: .color(Tone.line), lineWidth: 1 / k)
            if let draft = model.draft { draw(draft, draft.isStroke ? model.trail : nil, on: page, held: true) }
        }
        .clipped()
        .overlay { Fingers(model: model, notes: model.items.filter { !$0.isStroke }.map(\.text), lines: model.items.count(where: \.isStroke)) }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { now in if now != model.area { model.area = now; model.look = Look() } }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// Размеры — в единицах доски: масштаб уже применён.
    private func draw(_ item: BoardItem, _ path: Path?, on page: GraphicsContext, held: Bool = false) {
        let ink = Ink.color(item.color)
        if let path {
            // Пока палец не сдвинулся, у линии одна точка: путь из неё не виден.
            if item.points.count == 1, let dot = item.points.first { page.fill(Path(ellipseIn: CGRect(x: dot.x, y: dot.y, width: 0, height: 0).insetBy(dx: -CGFloat(item.width) / 2, dy: -CGFloat(item.width) / 2)), with: .color(ink)) }
            return page.stroke(path, with: .color(ink), style: StrokeStyle(lineWidth: CGFloat(item.width), lineCap: .round, lineJoin: .round))
        }
        let box = CGRect(origin: CGPoint(x: item.x, y: item.y), size: Sheet.note), note = item.kind == "note"
        let shape = Path(roundedRect: box, cornerRadius: note ? 2 : 12)
        page.fill(shape, with: .color(note ? ink.opacity(0.18) : Ink.card))
        page.stroke(shape, with: .color(held ? Ink.chalk : ink.opacity(0.75)), lineWidth: held ? 2 : 1)
        page.draw(Text(item.text).font(Font(Onest.font(14, 400) as CTFont)).foregroundStyle(Ink.chalk), in: box.insetBy(dx: 12, dy: 9))
    }
}

private struct Inks: View {
    @Binding var chosen: String

    var body: some View {
        ForEach(Ink.all) { ink in
            Button { chosen = ink.id } label: {
                Circle().fill(ink.color).overlay { Circle().strokeBorder(Tone.line) }.frame(width: 28, height: 28)
                    .background { if ink.id == chosen { Circle().strokeBorder(Tone.text, lineWidth: 2).frame(width: 38, height: 38) } }.frame(width: 48, height: 48).contentShape(.circle)
            }
            .buttonStyle(.plain).accessibilityLabel(ink.title).accessibilityAddTraits(ink.id == chosen ? .isSelected : [])
        }
    }
}

/// Один палец или карандаш рисует, двигает или стирает, два пальца приближают и возят.
private struct Fingers: UIViewRepresentable {
    let model: BoardModel
    let notes: [String]
    let lines: Int

    func makeUIView(context _: Context) -> Pad { Pad(model) }

    func updateUIView(_ pad: Pad, context _: Context) {
        pad.accessibilityLabel = notes.isEmpty ? "Общая доска Комнаты" : "Общая доска Комнаты. Заметки: \(notes.joined(separator: ". "))"
        pad.accessibilityValue = "Линий: \(lines), заметок: \(notes.count)"
    }

    final class Pad: UIView {
        private let model: BoardModel
        private var touches: [UITouch] = []
        /// Тот, кто рисует.
        private var first: UITouch?
        private var pinched = false
        private var grip: (middle: CGPoint, spread: CGFloat)?

        init(_ model: BoardModel) {
            self.model = model
            super.init(frame: .zero)
            isMultipleTouchEnabled = true
            backgroundColor = .clear
            isAccessibilityElement = true
            accessibilityIdentifier = "slate"
            accessibilityTraits = .allowsDirectInteraction
        }

        required init?(coder _: NSCoder) { nil }

        override func touchesBegan(_ new: Set<UITouch>, with _: UIEvent?) {
            for touch in new {
                if let first, touches.contains(first) {
                    // Рисуют карандашом — ладонь на экране не в счёт.
                    if first.type == .pencil { continue }
                    if touch.type == .pencil { model.drop(); touches = []; begin(touch); continue }
                    touches.append(touch)
                    if !pinched { pinched = true; model.pinch() }
                } else if pinched { touches.append(touch) } else { begin(touch) }
            }
            grip = hold()
        }

        private func begin(_ touch: UITouch) { touches.append(touch); first = touch; pinched = false; model.down(touch.location(in: self)) }

        override func touchesMoved(_ moved: Set<UITouch>, with event: UIEvent?) {
            if pinched {
                guard let was = grip, let now = hold() else { return }
                model.look = model.look.moved(by: was.spread > 0 ? now.spread / was.spread : 1, around: was.middle, pan: CGSize(width: now.middle.x - was.middle.x, height: now.middle.y - was.middle.y), bounds.size)
                grip = now
            } else if let first, moved.contains(first) { model.move((event?.coalescedTouches(for: first) ?? [first]).map { $0.location(in: self) }) }
        }

        override func touchesEnded(_ gone: Set<UITouch>, with _: UIEvent?) { lift(gone) { model.up() } }
        override func touchesCancelled(_ gone: Set<UITouch>, with _: UIEvent?) { lift(gone) { model.drop() } }

        private func lift(_ gone: Set<UITouch>, _ act: () -> Void) {
            if !pinched, let first, gone.contains(first) { act() }
            touches.removeAll(where: gone.contains)
            if touches.isEmpty { first = nil; pinched = false }
            grip = hold()
        }

        /// Середина между двумя пальцами и расстояние между ними.
        private func hold() -> (middle: CGPoint, spread: CGFloat)? {
            guard touches.count > 1 else { return nil }
            let a = touches[0].location(in: self), b = touches[1].location(in: self)
            return (CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2), hypot(a.x - b.x, a.y - b.y))
        }
    }
}

private struct NoteSheet: View {
    let slate: Slate
    let item: BoardItem
    @State private var text: String
    @State private var kind: String
    @State private var color: String
    @State private var doing = Doing()
    @Environment(\.dismiss) private var close

    init(slate: Slate, item: BoardItem) {
        self.slate = slate
        self.item = item
        _text = State(initialValue: item.text)
        _kind = State(initialValue: item.kind)
        _color = State(initialValue: item.color)
    }

    var body: some View {
        let new = item.revision == 0
        FormCard(title: new ? "Новая заметка" : "Заметка", button: new ? "Добавить на доску" : "Сохранить", ready: !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, doing: doing) {
            let again = doing.error != nil
            doing.run { slate.save(item: slate.rewritten(item: item, kind: kind, color: color, text: text), again: again, done: $0) } then: { (_: KotlinUnit) in close() }
        } content: {
            Field(label: "Текст") { TextField("", text: $text, axis: .vertical).lineLimit(3...6).onest(16).accessibilityIdentifier("note") }.onChange(of: text) { if text.count > Sheet.longest { text = String(text.prefix(Sheet.longest)) } }
            if new { Options(all: [("Заметка", "note"), ("Карточка", "card")], chosen: $kind) }
            HStack(spacing: 0) { Inks(chosen: $color) }
            if !new { Button("Удалить с доски", role: .destructive) { slate.remove(item: item); close() }.onest(16, 600).foregroundStyle(Tone.danger).frame(maxWidth: .infinity, minHeight: 48).disabled(doing.busy) }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Приложение на iPhone стоит вертикально, и только доску можно положить на бок: так она почти вдвое больше.
@MainActor
enum Turn {
    static var sideways = false

    private static var scene: UIWindowScene? { UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first }

    static func free(_ on: Bool) {
        guard UIDevice.current.userInterfaceIdiom == .phone, sideways != on else { return }
        sideways = on
        refresh()
        if !on { scene?.requestGeometryUpdate(.iOS(interfaceOrientations: .portrait)) }
    }

    static func over() {
        guard let scene else { return }
        scene.requestGeometryUpdate(.iOS(interfaceOrientations: scene.interfaceOrientation.isLandscape ? .portrait : .landscapeRight))
    }

    /// Можно ли повернуть, решает верхний экран каждого окна.
    private static func refresh() {
        for window in scene?.windows ?? [] {
            var top = window.rootViewController
            while let next = top?.presentedViewController { top = next }
            top?.setNeedsUpdateOfSupportedInterfaceOrientations()
        }
    }
}
