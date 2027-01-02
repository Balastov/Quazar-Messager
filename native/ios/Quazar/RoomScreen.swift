import QuazarCore
import SwiftUI

/// Человек в Комнате, каким его показываем. name == nil — скрыто.
struct Soul: Identifiable {
    let id: String
    let name: String?
    let face: String?
    let level: Float
    let quiet: Bool
    let status: String
    var me = false
    var deaf = false
    var hand = false

    static let speaks: Float = 0.06
    var title: String { name ?? "Имя скрыто" }
    var speaks: Bool { !quiet && level > Self.speaks }
    /// Есть о чём рассказать: это не мы и не кто-то скрытый.
    var known: Bool { !me && name != nil }
}

/// Плитка: человек с камерой или без неё либо показанный им экран.
private struct Seat: Identifiable {
    let soul: Soul
    /// nil — без картинки.
    let screen: Bool?
    var id: String { Films.key(soul.id, screen: screen == true) }
    var title: String { screen == true ? "Экран, \(soul.title)" : soul.title }
}

/// Комната с голосом и видео.
struct RoomScreen: View {
    let desk: Desk
    /// Кого попросили крупно; чьи экраны, наоборот, с большого экрана убрали.
    @State private var chosen: String?
    @State private var away: Set<String> = []
    /// Кто из снимающих говорил последним: его и возьмём с собой, свернув Quazar.
    @State private var speaker: String?
    /// Касание большого экрана прячет всё остальное.
    @State private var bare = false
    @State private var about: String?
    @State private var calling = false
    @Environment(\.verticalSizeClass) private var height

    private var talking: Talking { desk.talking }

    var body: some View {
        if let now = talking.room {
            if talking.drawing, let slate = talking.rooms.board() { BoardScreen(slate: slate, speaks: now.stay.silenced || now.stay.listenOnly ? nil : now.stay.speaks, clears: now.clears, onMute: talking.mute) { talking.drawing = false } } else if talking.cinema, let cinema = now.cinema {
                CinemaScreen(desk: talking.rooms.cinema, now: cinema, me: now.me, speaks: now.stay.silenced || now.stay.listenOnly ? nil : now.stay.speaks, deaf: now.stay.deaf, onMute: talking.mute, onProblem: { desk.problem = $0 }) { talking.cinema = false }
            } else { content(now) }
        } else {
            // Экран открывается одновременно со входом и может его опередить.
            ProgressView().controlSize(.large).tint(Tone.accent).task { try? await Task.sleep(for: .seconds(2)); if talking.room == nil { talking.show(nil) } }
        }
    }

    private func content(_ now: RoomNow) -> some View {
        let stay = now.stay, souls = people(now), seats = seats(souls, now.pictures)
        let big = seats.first { $0.screen != nil && $0.id == chosen } ?? seats.first { $0.screen == true && !away.contains($0.id) }
        let hidden = bare && big != nil
        let others = seats.filter { $0.screen == false && !$0.soul.me }, loudest = others.filter(\.soul.speaks).max { $0.soul.level < $1.soul.level }?.id
        let peep = (big?.soul.me == true ? nil : big) ?? others.first { $0.id == speaker } ?? others.first
        return VStack(spacing: 0) {
            if !hidden { head(now) }
            Group {
                if let big {
                    VStack(spacing: 0) {
                        Stage(seat: big, track: talking.studio.films?.tracks[big.id], bare: hidden, pictures: desk.pictures, onTap: { withAnimation { bare.toggle() } }, onFlip: talking.rooms.flip, onPerson: { about = big.soul.id }) {
                            chosen = nil
                            if big.screen == true { away.insert(big.id) }
                        }
                        if !hidden {
                            ScrollView(.horizontal) {
                                HStack(spacing: 10) { ForEach(seats.filter { $0.id != big.id }) { tile($0, face: 52).frame(width: 112, height: 124) } }.padding(.horizontal, 12).padding(.vertical, 10)
                            }
                            .scrollIndicators(.hidden)
                        }
                    }
                } else if now.pictures.isEmpty { Orbit(room: stay.channelId, souls: souls, pictures: desk.pictures) { about = $0 } } else { tiles(seats) }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity).opacity(stay.phase == .lost ? 0.5 : 1)
            if !hidden {
                if let trouble = trouble(stay) { Bubbled(text: trouble) }
                if now.teaches, let guide = desk.guide { MeetingStrip(desk: desk, guide: guide, here: stay.channelId) }
                ViewThatFits(in: .horizontal) {
                    pills(now)
                    ScrollView(.horizontal) { pills(now).padding(.horizontal, 12) }.scrollIndicators(.hidden)
                }
                .padding(.top, 8)
                dock(now)
            }
        }
        .background(PeepSpot(reel: peep.flatMap { talking.studio.films?.tracks[$0.id] }.map(Reel.room)))
        .onChange(of: loudest) { _, now in if let now { speaker = now } }
        .onChange(of: seats.filter { $0.screen != nil }.map(\.id)) { _, films in
            if let old = chosen, !films.contains(old) { chosen = nil }
            away.formIntersection(films)
            if films.isEmpty { bare = false }
        }
        .sheet(isPresented: Binding(get: { about.map { id in now.others.contains { $0.id == id && $0.name != nil } } ?? false }, set: { if !$0 { about = nil } })) {
            if let who = now.others.first(where: { $0.id == about }) { PersonSheet(desk: desk, now: now, who: who) }
        }
        .sheet(isPresented: $calling) { CallInView(desk: desk) }
        .sheet(item: Binding(get: { desk.deciding.map(Entry.init) }, set: { if $0 == nil { desk.deciding = nil } })) { DecideView(desk: desk, id: $0.id) }
    }

    private func pills(_ now: RoomNow) -> some View {
        HStack(spacing: 8) {
            if now.hands { Pill(symbol: "hand.raised.fill", text: now.stay.hand ? "Опустить руку" : "Поднять руку", bright: now.stay.hand) { talking.rooms.hand(up: !now.stay.hand) } }
            Pill(symbol: "scribble.variable", text: "Доска", bright: false) { talking.drawing = true }
            if let cinema = now.cinema {
                let on = cinema.watching.video?.playing == true
                Pill(symbol: "play.rectangle.fill", text: on ? "Идёт просмотр" : "Смотреть вместе", bright: on) { talking.cinema = true }
            }
            if Screening.works, let screening = talking.screening {
                let on = screening.phase != .idle
                Pill(symbol: "rectangle.on.rectangle", text: on ? "Остановить показ" : "Экран", label: on ? "Остановить показ экрана" : "Показать экран", bright: on, action: screening.toggle).disabled(screening.phase == .starting || now.stay.phase != .inside)
            }
        }
    }

    private func people(_ now: RoomNow) -> [Soul] {
        let inside = now.stay.phase == .inside, stay = now.stay
        let mine = stay.speaks ? talking.voices[now.me] ?? 0 : 0
        let me = Soul(id: now.me, name: "Вы", face: desk.talks.me.avatarUrl, level: mine, quiet: !stay.speaks,
                      status: !inside ? "" : stay.deaf ? "звук выключен" : stay.listenOnly ? "слушаете" : !stay.speaks ? "вас не слышно" : mine > Soul.speaks ? "говорите" : "вас слышно", me: true, deaf: stay.deaf, hand: stay.hand)
        return [me] + now.others.map { who in
            let level = inside ? talking.voices[who.id] ?? 0 : 0
            return Soul(id: who.id, name: who.name, face: who.face, level: level, quiet: who.quiet, status: level > Soul.speaks ? "говорит" : who.deaf ? "не слышит" : who.guest ? "гость" : "слушает", deaf: who.deaf, hand: who.hand)
        }
    }

    /// Экраны и камеры — первыми: их и пришли смотреть.
    private func seats(_ souls: [Soul], _ pictures: [Picture]) -> [Seat] {
        func has(_ soul: Soul, _ screen: Bool) -> Bool { pictures.contains { $0.userId == soul.id && $0.screen == screen } }
        let filmed = souls.filter { has($0, false) }, rest = souls.filter { !has($0, false) }
        return souls.filter { has($0, true) }.map { Seat(soul: $0, screen: true) } + filmed.map { Seat(soul: $0, screen: false) } + rest.map { Seat(soul: $0, screen: nil) }
    }

    private func trouble(_ stay: Stay) -> String? { stay.listenOnly ? "Здесь только слушают: микрофоны выключены у всех" : stay.silenced ? "Модератор выключил ваш микрофон" : stay.trouble }

    private func head(_ now: RoomNow) -> some View {
        let stay = now.stay
        return HStack(spacing: 2) {
            RoundButton(symbol: "chevron.down", label: "Свернуть") { talking.show(nil) }
            VStack(alignment: .leading, spacing: 0) {
                Text(now.name).onest(20, 600).lineLimit(1).accessibilityAddTraits(.isHeader)
                Text(stay.phase == .entering ? "Соединяем…" : stay.phase == .lost ? "Переподключаемся…" : (stay.work ? "Комната" : "Планета") + ", \(now.others.count + 1)" + (now.capacity.map { " из \($0.intValue)" } ?? ""))
                    .onest(13).foregroundStyle(stay.phase == .lost ? Tone.eject : Tone.muted).accessibilityIdentifier("room-state")
            }
            .padding(.leading, 4)
            Spacer(minLength: 4)
            if now.invites { RoundButton(symbol: "person.badge.plus", label: stay.work ? "Позвать в Комнату" : "Позвать на Планету", tint: Tone.online) { calling = true }.disabled(stay.phase != .inside) }
            if now.bookable { RoundButton(symbol: "calendar", label: "Календарь броней", tint: Tone.online) { talking.calendar() } }
            if now.talkative {
                RoundButton(symbol: "bubble.left.and.bubble.right", label: stay.work ? "Чат Комнаты" : "Чат Планеты", tint: Tone.online) { talking.chat() }
                    .overlay(alignment: .topTrailing) { if now.unread > 0 { Counter(count: Int(now.unread)).scaleEffect(0.85) } }
            }
        }
        .padding(.horizontal, 6).frame(minHeight: 60)
    }

    private func tiles(_ all: [Seat]) -> some View {
        GeometryReader { box in
            let wide = box.size.width > box.size.height
            let columns = all.count == 1 ? 1 : wide ? min(all.count, 4) : all.count == 2 ? 1 : 2
            let rows = (all.count + columns - 1) / columns
            let tall = max((box.size.height - 10 * CGFloat(rows + 1)) / CGFloat(rows), 148)
            ScrollView {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: columns), spacing: 10) { ForEach(all) { tile($0, face: min(96, tall * 0.5)).frame(height: tall) } }
                    .padding(.horizontal, 12).padding(.vertical, 10)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
    }

    private func tile(_ seat: Seat, face: CGFloat) -> some View {
        Tile(seat: seat, track: seat.screen == nil ? nil : talking.studio.films?.tracks[seat.id], face: face, pictures: desk.pictures, onFlip: talking.rooms.flip, onPerson: { about = seat.soul.id }) {
            chosen = seat.id
            away.remove(seat.id)
        }
    }

    private func dock(_ now: RoomNow) -> some View {
        let stay = now.stay, locked = stay.silenced || stay.listenOnly
        return HStack(alignment: .top, spacing: 0) {
            DockButton(symbol: stay.speaks ? "mic.fill" : "mic.slash.fill", title: "Микрофон", label: stay.speaks ? "Выключить микрофон" : "Включить микрофон", look: stay.speaks || locked ? .plain : .off) { talking.mute(stay.speaks) }.disabled(locked)
            DockButton(symbol: stay.camera ? "video.fill" : "video.slash.fill", title: "Камера", label: stay.camera ? "Выключить камеру" : "Включить камеру", look: stay.camera ? .on : .plain) { talking.film(!stay.camera) }.disabled(now.unfilmed)
            DockButton(symbol: stay.deaf ? "ear.trianglebadge.exclamationmark" : "ear", title: "Звук", label: stay.deaf ? "Включить звук" : "Выключить звук", look: stay.deaf ? .off : .plain) { talking.rooms.deaf(on: !stay.deaf) }
            if UIDevice.current.userInterfaceIdiom == .phone {
                DockButton(symbol: "speaker.wave.2.fill", title: "Динамик", label: talking.loud ? "Выключить динамик" : "Включить динамик", look: talking.loud ? .on : .plain) { talking.speaker(!talking.loud) }
            }
            // Встречу заканчивает учитель, ученик просто выходит.
            DockButton(symbol: "rectangle.portrait.and.arrow.right", title: now.teaches ? "Закончить" : "Выйти", label: now.teaches ? "Закончить встречу" : stay.work ? "Выйти из Комнаты" : "Покинуть Планету", look: .end) { talking.rooms.leave() }
        }
        .docked()
    }
}

/// Люди на орбите вокруг Комнаты, вы — внизу. Когда на орбите тесно, встают рядами.
private struct Orbit: View {
    let room: String
    let souls: [Soul]
    let pictures: Pictures
    let onPerson: (String) -> Void

    var body: some View {
        GeometryReader { box in
            let wide = box.size.width, high = box.size.height, text: CGFloat = 44
            let face = min(wide * 0.22, high * 0.17, 104), cell = min(wide / 3.1, 220)
            // Полный круг держит столько людей, сколько их подписей помещается по высоте.
            let fits = high < 300 ? 1 : min(max(2 * Int(high / (face + text + 8)) - 1, 1), 6)
            if souls.count > fits {
                ScrollView {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 4, alignment: .top)], spacing: 20) { ForEach(souls.filter { !$0.me } + souls.filter(\.me)) { One(soul: $0, size: 68, pictures: pictures, onPerson: onPerson) } }
                        .padding(.horizontal, 12).padding(.vertical, 20)
                }
            } else {
                let tall = high - face - text - 24, half = CGSize(width: min((wide - cell) * 0.46, tall * 0.9), height: tall / 2)
                let middle = CGPoint(x: wide / 2, y: 16 + face / 2 + tall / 2), planet = min(wide * 0.4, tall * 0.42, 220)
                Ellipse().stroke(Tone.ring.opacity(0.4), lineWidth: 1.5).frame(width: half.width * 2, height: half.height * 2).position(middle)
                Ellipse().stroke(Tone.ring.opacity(0.14), lineWidth: 1.5).frame(width: half.width * 2 + 96, height: half.height * 2 + 80).position(middle)
                Planet(id: room, size: planet, lit: true).position(middle)
                ForEach(Array(souls.enumerated()), id: \.element.id) { i, soul in
                    let angle = Double.pi / 2 + 2 * .pi * Double(i) / Double(souls.count)
                    One(soul: soul, size: face, pictures: pictures, onPerson: onPerson).frame(width: cell)
                        // Точка на орбите — середина лица, а не лица с подписью.
                        .position(x: middle.x + half.width * cos(angle), y: middle.y + half.height * sin(angle) + text / 2)
                }
            }
        }
    }
}

private struct One: View {
    let soul: Soul
    let size: CGFloat
    let pictures: Pictures
    let onPerson: (String) -> Void

    var body: some View {
        Button { onPerson(soul.id) } label: {
            VStack(spacing: 0) {
                Group {
                    if let name = soul.name { Crowned(name: name, id: soul.id, face: soul.face, size: size, level: soul.quiet ? 0 : soul.level, pictures: pictures) }
                    else { Image(systemName: "person.fill").font(.system(size: size * 0.42)).foregroundStyle(Tone.muted).frame(width: size, height: size).background(Tone.surfaceHigh, in: .circle) }
                }
                .overlay(alignment: .bottomTrailing) { if soul.quiet { badge("mic.slash.fill", soul.me ? "" : "Микрофон выключен").offset(x: 3, y: 3) } }
                .overlay(alignment: .bottomLeading) { if soul.deaf { badge("speaker.slash.fill", soul.me ? "" : "Звук выключен").offset(x: -3, y: 3) } }
                .overlay(alignment: .topTrailing) { if soul.hand { HandMark(size: 30).offset(x: 4, y: -4) } }
                Text(soul.title).onest(14, 600).foregroundStyle(soul.name == nil ? Tone.muted : Tone.text).lineLimit(1).padding(.top, 10)
                Text(soul.status).onest(12).foregroundStyle(soul.speaks ? Tone.online : Tone.muted).lineLimit(1)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain).disabled(!soul.known).accessibilityElement(children: .combine).accessibilityHint(soul.known ? "Громкость и действия" : "").accessibilityIdentifier("soul-\(soul.title)")
    }

    private func badge(_ symbol: String, _ label: String) -> some View {
        Image(systemName: symbol).font(.system(size: 12)).foregroundStyle(Tone.danger).frame(width: 26, height: 26).background(Tone.surfaceHigh, in: .circle).overlay { Circle().strokeBorder(Tone.background, lineWidth: 2) }.accessibilityLabel(label)
    }
}

/// Аватарка с короной: чем громче голос, тем она шире.
struct Crowned: View {
    let name: String
    let id: String
    let face: String?
    let size: CGFloat
    let level: Float
    let pictures: Pictures

    var body: some View {
        let crown = level > Soul.speaks ? 0.5 + CGFloat(min(level, 1)) / 2 : 0
        Avatar(name: name, id: id, path: face, size: size, pictures: pictures)
            .background {
                if crown > 0 {
                    ZStack {
                        RadialGradient(colors: [Tone.online.opacity(0.45 * crown), .clear], center: .center, startRadius: 0, endRadius: size * 1.05).frame(width: size * 2.1, height: size * 2.1)
                        Circle().fill(Tone.online.opacity(0.3 * crown)).frame(width: size * (1.05 + 0.16 * crown), height: size * (1.05 + 0.16 * crown))
                        Circle().fill(Tone.online.opacity(min(1, crown * 1.6))).frame(width: size * 1.05, height: size * 1.05)
                    }
                }
            }
            .animation(.linear(duration: 0.16), value: crown)
    }
}

/// Рука поднята: ярко-жёлтая, как «Катапультирование».
private struct HandMark: View {
    let size: CGFloat

    var body: some View { Image(systemName: "hand.raised.fill").font(.system(size: size * 0.5)).foregroundStyle(Tone.onEject).frame(width: size, height: size).background(Tone.eject, in: .circle).accessibilityLabel("Рука поднята") }
}

private struct SeatLabel: View {
    let seat: Seat

    var body: some View {
        let screen = seat.screen == true
        HStack(spacing: 6) {
            if seat.soul.quiet && !screen { Image(systemName: "mic.slash.fill").font(.system(size: 11)).foregroundStyle(Tone.danger).accessibilityLabel("Микрофон выключен") }
            if seat.soul.deaf && !screen { Image(systemName: "speaker.slash.fill").font(.system(size: 11)).foregroundStyle(Tone.danger).accessibilityLabel("Звук выключен") }
            Text(seat.title).onest(13, 600).foregroundStyle(seat.soul.speaks && !screen ? Tone.online : Tone.text).lineLimit(1)
        }
        .padding(.horizontal, 10).padding(.vertical, 5).background(Tone.surfaceHigh.opacity(0.85), in: .capsule)
    }
}

private struct Tile: View {
    let seat: Seat
    let track: RoomTrack?
    let face: CGFloat
    let pictures: Pictures
    let onFlip: () -> Void
    let onPerson: () -> Void
    let onPick: () -> Void

    var body: some View {
        let soul = seat.soul, loud = soul.speaks && seat.screen != true
        ZStack {
            Tone.surface
            if let track { RoomFilm(track: track, fit: .fill) }
            else if seat.screen == nil { Avatar(name: soul.title, id: soul.id, path: soul.face, size: face, symbol: soul.name == nil ? "person.fill" : nil, pictures: pictures).padding(.bottom, 22) }
        }
        .overlay(alignment: .bottomLeading) { SeatLabel(seat: seat).padding(8) }
        .overlay(alignment: .topLeading) { if soul.hand && seat.screen != true { HandMark(size: 28).padding(10) } }
        .clipShape(.rect(cornerRadius: 20))
        .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(loud ? Tone.online : Tone.line, lineWidth: loud ? 3 : 1) }
        .contentShape(.rect(cornerRadius: 20))
        .onTapGesture { if seat.screen != nil { onPick() } else if soul.known { onPerson() } }
        .onLongPressGesture { if soul.known { onPerson() } }
        .accessibilityElement(children: .combine).accessibilityLabel(seat.screen == false ? "Камера, \(soul.title)" : seat.title).accessibilityAddTraits(.isButton)
        .overlay(alignment: .topTrailing) { if soul.me && seat.screen == false { FlipButton(action: onFlip) } }
    }
}

/// Большой экран: показанный экран или чья-то камера. Увеличивается пальцами, а касание прячет всё остальное.
private struct Stage: View {
    let seat: Seat
    let track: RoomTrack?
    let bare: Bool
    let pictures: Pictures
    let onTap: () -> Void
    let onFlip: () -> Void
    let onPerson: () -> Void
    let onClose: () -> Void

    var body: some View {
        Zoomable(onTap: onTap) { if let track { RoomFilm(track: track, fit: seat.screen == true ? .whole : .near) } else { ProgressView().tint(Tone.accent) } }
            .id(seat.id).accessibilityElement().accessibilityLabel("Крупно: \(seat.title)")
            .overlay(alignment: .bottomLeading) { if !bare { SeatLabel(seat: seat).padding(12) } }
            .overlay(alignment: .topLeading) { if !bare && seat.soul.hand && seat.screen != true { HandMark(size: 32).padding(12) } }
            .overlay(alignment: .topTrailing) {
                if !bare {
                    HStack(spacing: 0) {
                        if seat.soul.me && seat.screen != true { FlipButton(action: onFlip) }
                        if seat.soul.known { FloatButton(symbol: "person.fill", label: "Громкость и действия, \(seat.soul.title)", action: onPerson) }
                        FloatButton(symbol: "xmark", label: "Показать всех", action: onClose)
                    }
                }
            }
    }
}

/// Картинка на чёрном, которую можно увеличить и подвинуть.
struct Zoomable<Content: View>: View {
    let onTap: () -> Void
    @ViewBuilder let content: Content
    @State private var zoom: CGFloat = 1
    @State private var shift = CGSize.zero
    @GestureState private var pinch: CGFloat = 1
    @GestureState private var drag = CGSize.zero

    var body: some View {
        GeometryReader { box in
            content.frame(width: box.size.width, height: box.size.height)
                .scaleEffect(min(max(zoom * pinch, 1), 5))
                .offset(x: shift.width + drag.width, y: shift.height + drag.height)
                .frame(width: box.size.width, height: box.size.height).background(.black).clipped().contentShape(.rect)
                .gesture(MagnifyGesture().updating($pinch) { now, pinch, _ in pinch = now.magnification }.onEnded { end in
                    withAnimation { zoom = min(max(zoom * end.magnification, 1), 5); shift = bounded(shift, box.size) }
                })
                .simultaneousGesture(DragGesture(minimumDistance: zoom > 1 ? 8 : 10_000).updating($drag) { now, drag, _ in drag = now.translation }.onEnded { end in
                    let next = CGSize(width: shift.width + end.translation.width, height: shift.height + end.translation.height)
                    shift = next
                    withAnimation { shift = bounded(next, box.size) }
                })
                .onTapGesture(perform: onTap)
        }
    }

    private func bounded(_ shift: CGSize, _ box: CGSize) -> CGSize {
        let x = box.width * (zoom - 1) / 2, y = box.height * (zoom - 1) / 2
        return CGSize(width: min(max(shift.width, -x), x), height: min(max(shift.height, -y), y))
    }
}

// --- кнопки разговора ---

struct RoundButton: View {
    let symbol: String
    let label: String
    var tint = Tone.text
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    var body: some View { Button(label, systemImage: symbol, action: action).labelStyle(.iconOnly).buttonStyle(.plain).font(.system(size: 19, weight: .medium)).foregroundStyle(enabled ? tint : Tone.muted).frame(width: 46, height: 46).contentShape(.rect) }
}

/// Кнопка поверх картинки.
struct FloatButton: View {
    let symbol: String
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) { Image(systemName: symbol).font(.system(size: 15, weight: .medium)).foregroundStyle(Tone.text).frame(width: 34, height: 34).background(Tone.surfaceHigh.opacity(0.9), in: .circle).frame(width: 48, height: 48).contentShape(.rect) }
            .buttonStyle(.plain).accessibilityLabel(label)
    }
}

struct FlipButton: View {
    let action: () -> Void

    var body: some View { FloatButton(symbol: "arrow.triangle.2.circlepath.camera", label: "Сменить камеру", action: action) }
}

struct DockButton: View {
    enum Look { case plain, on, off, end }
    let symbol: String
    let title: String
    let label: String
    let look: Look
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    private var paint: (back: Color, front: Color) {
        switch look {
        case .plain: (Tone.surfaceHigh, Tone.text)
        case .on: (Tone.selected, Tone.onSelected)
        case .off: (Color(hex: 0xF4F1FF), Color(hex: 0x07060F))
        case .end: (Tone.end, .white)
        }
    }

    var body: some View {
        Button(action: action) {
            VStack(spacing: 6) {
                Image(systemName: symbol).font(.system(size: 20, weight: .medium)).foregroundStyle(enabled ? paint.front : Tone.muted).frame(width: 54, height: 54).background(paint.back, in: .circle)
                Text(title).onest(12).foregroundStyle(Tone.muted).lineLimit(1).minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityLabel(label)
    }
}

extension View {
    /// Полоса с кнопками внизу разговора.
    func docked() -> some View {
        padding(.horizontal, 6).padding(.vertical, 12).background(Tone.surface, in: .rect(cornerRadius: 28)).overlay { RoundedRectangle(cornerRadius: 28).strokeBorder(Tone.line) }.frame(maxWidth: 560).padding(12)
    }
}

private struct Pill: View {
    let symbol: String
    let text: String
    var label: String?
    let bright: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label(text, systemImage: symbol).onest(15, 600).foregroundStyle(bright ? Tone.onEject : Tone.text).padding(.horizontal, 16).frame(minHeight: 46)
                .background(bright ? Tone.eject : Tone.surfaceHigh, in: .capsule).overlay { Capsule().strokeBorder(Tone.line) }
        }
        .buttonStyle(.plain).accessibilityLabel(label ?? text)
    }
}

/// Сообщение внутри разговора: что не так с микрофоном или камерой.
struct Bubbled: View {
    let text: String

    var body: some View { Text(text).onest(14).foregroundStyle(Tone.muted).multilineTextAlignment(.center).padding(.horizontal, 18).padding(.vertical, 12).background(Tone.surfaceHigh, in: .rect(cornerRadius: 18)).padding(.horizontal, 16) }
}

// --- люди ---

/// Человек в Комнате: его громкость для нас, а модератору и главному — ещё и порядок.
private struct PersonSheet: View {
    private enum Sure: Identifiable { case crown, expel; var id: Self { self } }

    let desk: Desk
    let now: RoomNow
    let who: Neighbour
    @State private var volume: Double = 1
    @State private var sure: Sure?
    @Environment(\.dismiss) private var close

    var body: some View {
        let name = who.name ?? "Имя скрыто", rooms = desk.talking.rooms, room = now.stay.work
        let about = [who.guest ? "гость" : nil, who.host ? "главный" : nil, who.silenced ? "микрофон выключил модератор" : who.quiet ? "микрофон выключен" : nil,
                     who.deaf ? "звук выключен" : nil, who.hand ? "рука поднята" : nil, who.sharing ? "показывает экран" : nil].compactMap { $0 }.joined(separator: ", ")
        Card(title: "Участник") {
            HStack(spacing: 16) {
                Avatar(name: name, id: who.id, path: who.face, size: 56, pictures: desk.pictures)
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).onest(20, 600).lineLimit(2)
                    if !about.isEmpty { Text(about.prefix(1).uppercased() + about.dropFirst()).onest(14).foregroundStyle(Tone.muted) }
                }
                Spacer(minLength: 0)
            }
            VStack(spacing: 4) {
                let percent = Int((volume * 100).rounded())
                HStack {
                    VStack(alignment: .leading, spacing: 0) { Text("Громкость").onest(16, 500); Text("Меняется только для вас").onest(13).foregroundStyle(Tone.muted) }
                    Spacer()
                    Text("\(percent) %").onest(16, 600).foregroundStyle(percent == 100 ? Tone.muted : Tone.accentText)
                }
                Slider(value: $volume, in: 0...2, step: 0.05).tint(Tone.accent).accessibilityLabel("Громкость")
                LinkButton(title: percent == 100 ? "Не слышать" : "Как было") { volume = percent == 100 ? 0 : 1 }
            }
            .onChange(of: volume) { _, now in rooms.volume(userId: who.id, level: Float(now)) }
            if who.moderated, !now.stay.listenOnly {
                Deed(symbol: who.silenced ? "mic" : "mic.slash", text: who.silenced ? "Вернуть микрофон" : "Выключить микрофон") { rooms.silence(userId: who.id, on: !who.silenced); close() }
                if who.films || who.unfilmed { Deed(symbol: who.unfilmed ? "video" : "video.slash", text: who.unfilmed ? "Разрешить камеру" : "Выключить камеру") { rooms.unfilm(userId: who.id, on: !who.unfilmed); close() } }
            }
            if who.stoppable { Deed(symbol: "rectangle.on.rectangle.slash", text: "Остановить показ экрана") { rooms.stopScreen(userId: who.id); close() } }
            if who.crownable { Deed(symbol: "crown", text: "Сделать главным") { sure = .crown } }
            if who.moderated { Deed(symbol: "rectangle.portrait.and.arrow.right", text: room ? "Вывести из Комнаты" : "Вывести с Планеты", danger: true) { sure = .expel } }
        }
        .onAppear { volume = Double(now.volumes[who.id]?.floatValue ?? 1) }
        .alert(sure == .crown ? "Сделать главным?" : room ? "Вывести из Комнаты?" : "Вывести с Планеты?", isPresented: Binding(get: { sure != nil }, set: { if !$0 { sure = nil } }), presenting: sure) { what in
            Button(what == .crown ? "Сделать главным" : "Вывести", role: what == .crown ? nil : .destructive) { if what == .crown { rooms.crown(userId: who.id) } else { rooms.expel(userId: who.id) }; close() }
            Button("Отмена", role: .cancel) {}
        } message: { what in Text(what == .crown ? "Впускать и звать сюда сможет \(name), а вы уже нет." : "\(name) больше не будет в разговоре.") }
        .presentationDetents([.medium, .large])
    }
}

private struct Deed: View {
    let symbol: String
    let text: String
    var danger = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 16) { Image(systemName: symbol).font(.system(size: 18)).frame(width: 26); Text(text).onest(16, 500); Spacer(minLength: 0) }
                .foregroundStyle(danger ? Tone.danger : Tone.text).frame(minHeight: 50).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// Кого позвать: участники Звезды, которых здесь нет. Кто в сети — первыми.
private struct CallInView: View {
    let desk: Desk
    @State private var query = ""

    var body: some View {
        let now = desk.talking.room, all = now?.absent ?? []
        let text = query.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "@", with: "")
        let shown = text.isEmpty ? all : all.filter { $0.user.title.localizedCaseInsensitiveContains(text) || $0.user.username.localizedCaseInsensitiveContains(text) }
        Card(title: "Позвать в «\(now?.name ?? "")»") {
            if all.count > 8 { Field(label: "Имя или никнейм") { TextField("", text: $query).textInputAutocapitalization(.never).autocorrectionDisabled() } }
            if shown.isEmpty { Hint(text: all.isEmpty ? "Все участники Звезды уже здесь." : "Такого участника нет.") }
            LazyVStack(spacing: 6) {
                ForEach(shown, id: \.user.id) { line in
                    HStack(spacing: 14) {
                        Avatar(name: line.user.title, id: line.user.id, path: line.user.avatarUrl, size: 44, online: line.online, pictures: desk.pictures)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(line.user.title).onest(16, 500).lineLimit(1)
                            Text(line.online ? "в сети" : "@\(line.user.username)").onest(13).foregroundStyle(line.online ? Tone.online : Tone.muted).lineLimit(1)
                        }
                        Spacer(minLength: 4)
                        if now?.called.contains(line.user.id) == true { Text("Позвали").onest(14, 600).foregroundStyle(Tone.online) }
                        else { Button("Позвать") { desk.talking.rooms.callIn(userId: line.user.id) }.onest(15, 600).foregroundStyle(Tone.accentText).frame(minHeight: 44).accessibilityLabel("Позвать, \(line.user.title)") }
                    }
                    .frame(minHeight: 56)
                }
            }
        }
    }
}

// --- полоски над остальными экранами ---

/// Мы в Комнате, а смотрим другое.
struct RoomCapsule: View {
    let now: RoomNow
    let onOpen: () -> Void
    let onLeave: () -> Void

    var body: some View {
        let stay = now.stay, live = stay.phase == .inside
        Capsuled(label: stay.work ? "Вернуться в Комнату" : "Вернуться на Планету", symbol: "rectangle.portrait.and.arrow.right", end: stay.work ? "Выйти из Комнаты" : "Покинуть Планету", onOpen: onOpen, onEnd: onLeave) {
            Planet(id: stay.channelId, size: 42, lit: true)
            VStack(alignment: .leading, spacing: 0) {
                Text(now.name).onest(15, 600).foregroundStyle(Tone.text).lineLimit(1)
                Text(stay.phase == .entering ? "Соединяем…" : !live ? "Переподключаемся…" : stay.speaks ? "Вас слышно" : "Вас не слышно").onest(13).foregroundStyle(live && stay.speaks ? Tone.online : Tone.muted)
            }
        }
    }
}

struct Capsuled<Content: View>: View {
    let label: String
    let symbol: String
    let end: String
    let onOpen: () -> Void
    let onEnd: () -> Void
    @ViewBuilder let content: Content

    var body: some View {
        HStack(spacing: 8) {
            Button(action: onOpen) { HStack(spacing: 12) { content; Spacer(minLength: 0) }.padding(.leading, 6).contentShape(.rect) }.buttonStyle(.plain).accessibilityHint(label).accessibilityIdentifier("capsule")
            Button(action: onEnd) { Image(systemName: symbol).font(.system(size: 17, weight: .medium)).foregroundStyle(.white).frame(width: 44, height: 44).background(Tone.end, in: .circle) }.buttonStyle(.plain).accessibilityLabel(end)
        }
        .padding(5).background(Tone.surfaceHigh, in: .capsule).overlay { Capsule().strokeBorder(Tone.online.opacity(0.5)) }.frame(maxWidth: 560).padding(.horizontal, 8).padding(.vertical, 5).frame(maxWidth: .infinity)
    }
}

/// Чего ждут от человека у дверей: его зовут, к нему стучатся или он стучится сам.
struct DoorCards: View {
    let desk: Desk

    var body: some View {
        let talking = desk.talking, doors = talking.doors, rooms = talking.rooms
        VStack(spacing: 8) {
            // Больше двух закрыли бы экран; остальные покажутся следом.
            ForEach(doors.open.prefix(2), id: \.channelId) { door in
                let free = door.kind == .free
                card(free ? "«\(door.room)» освободилась" : door.from.map { "\($0) зовёт в «\(door.room)»" } ?? "Вас зовут в «\(door.room)»", free ? "Можно войти · \(door.star)" : door.star) {
                    button("Войти") { rooms.dismiss(door: door); talking.enter(door.starId, door.channelId) }
                    button("Не сейчас") { rooms.dismiss(door: door) }
                }
            }
            ForEach(doors.visitors.prefix(2 - min(2, doors.open.count)), id: \.knockId) { who in
                card("\(who.name) стучится в «\(who.room)»", who.waiting ? "Ждёт в зале ожидания" : "Впустить?") {
                    button("Впустить") { rooms.answer(visitor: who, reply: .admit) }
                    if !who.waiting { button("Подождать") { rooms.answer(visitor: who, reply: .wait) } }
                    button("Отказать") { rooms.answer(visitor: who, reply: .deny) }
                }
            }
            if let knock = doors.knock { card("Вы постучались в «\(knock.room)»", knock.waiting ? "Попросили подождать, вас впустят" : "Ждём ответа") { button("Отменить") { rooms.cancelKnock() } } }
        }
        .padding(.horizontal, 12).padding(.top, 6)
    }

    private func card(_ title: String, _ more: String, @ViewBuilder _ buttons: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).onest(15, 600).foregroundStyle(Tone.text).lineLimit(2)
            Text(more).onest(13).foregroundStyle(Tone.muted).lineLimit(1)
            HStack(spacing: 20, content: buttons)
        }
        .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 2).frame(maxWidth: 480, alignment: .leading)
        .background(Tone.surfaceHigh, in: .rect(cornerRadius: 20)).overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(Tone.accent.opacity(0.5)) }.shadow(color: .black.opacity(0.2), radius: 12, y: 4)
    }

    private func button(_ title: String, _ action: @escaping () -> Void) -> some View { Button(title, action: action).onest(15, 600).foregroundStyle(Tone.accentText).frame(minHeight: 44).buttonStyle(.plain) }
}
