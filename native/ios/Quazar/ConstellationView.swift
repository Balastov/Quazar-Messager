import QuazarCore
import SwiftUI

private enum StarSheet: Identifiable {
    case settings, picker, members, create, join, invite, satellite, build(String?), room(String)
    var id: String { switch self { case let .room(id): id; case let .build(floor): "build \(floor ?? "")"; default: "\(self)" } }
}

/// «Созвездие»: Звезда, её Спутники и Комнаты с людьми.
struct ConstellationView: View {
    @Bindable var desk: Desk
    @State private var sheet: StarSheet?

    var body: some View {
        List(selection: $desk.spot) { if let star = desk.stars.star { content(star) } }
            .listStyle(.plain).scrollContentBackground(.hidden).background(Sky()).environment(\.defaultMinListRowHeight, 1)
            .overlay { if desk.stars.star == nil { NoStars(stars: desk.stars, teachers: desk.teachers, onVisit: { desk.go(visit: $0) }, onCreate: { sheet = .create }, onJoin: { sheet = .join }) } }
            .refreshable { await withCheckedContinuation { (back: CheckedContinuation<Void, Never>) in desk.talks.stars.refresh { back.resume() } } }
            .navigationTitle("Созвездие").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { sheet = .settings } label: { Avatar(name: desk.talks.me.title, id: desk.talks.me.id, path: desk.talks.me.avatarUrl, size: 34, pictures: desk.pictures) }.accessibilityLabel("Настройки")
                }
                ToolbarItem(placement: .topBarTrailing) { if desk.stars.star != nil { Button("Участники", systemImage: "person.2") { sheet = .members } } }
            }
            .sheet(item: $sheet) { which in
                switch which {
                case .settings: SettingsView(desk: desk)
                case .picker: StarPicker(desk: desk, onCreate: { sheet = .create }, onJoin: { sheet = .join })
                case .create: NewStarView(desk: desk)
                case .join: JoinStarView(desk: desk)
                case .invite: if let star = desk.stars.star { InviteView(desk: desk, star: star) }
                case .satellite: if let star = desk.stars.star { NewSatelliteView(desk: desk, star: star) }
                case let .build(floor): if let star = desk.stars.star { NewRoomView(desk: desk, star: star, floor: floor ?? star.floor) }
                case .members: if let star = desk.stars.star { MembersView(star: star, pictures: desk.pictures) { sheet = .invite } }
                case let .room(id): if let star = desk.stars.star, let room = star.rooms.first(where: { $0.channel.id == id }) { RoomView(star: star, room: room, pictures: desk.pictures, talking: desk.talking, onCalendar: { desk.spot = .calendar(star.id, id) }) { desk.spot = Spot(star: star.id, channel: id) } }
                }
            }
    }

    @ViewBuilder private func content(_ star: StarView) -> some View {
        StarHead(star: star, stars: desk.stars, pictures: desk.pictures) { sheet = .picker }.plainRow()
        // Позвать людей в новую Звезду — первое, что в ней нужно.
        if star.members.count == 1 && star.canInvite {
            VStack(alignment: .leading, spacing: 12) {
                Text("Пока здесь только вы").onest(16, 600).foregroundStyle(Tone.text)
                SecondButton(title: "Пригласить людей") { sheet = .invite }
            }
            .padding(16).card(top: true, bottom: true)
            Color.clear.frame(height: 12).plainRow()
        }
        let chats = "\(star.id)/chats", office = "\(star.id)/rooms"
        let chatsOpen = !desk.stars.folded.contains(chats), officeOpen = !desk.stars.folded.contains(office)
        if !star.satellites.isEmpty || star.canBuild {
            SectionHead(title: "Чаты", symbol: "bubble.left.and.bubble.right", open: chatsOpen, fresh: star.satellites.contains { $0.unread > 0 }, add: star.canBuild ? ("Новый Спутник", { sheet = .satellite }) : nil) { desk.talks.stars.fold(what: chats) }.card(top: true, bottom: !chatsOpen)
            if chatsOpen {
                if star.satellites.isEmpty { Hint(text: "Спутников пока нет").padding(.horizontal, 16).padding(.vertical, 12).card(bottom: true) }
                ForEach(star.satellites, id: \.channel.id) { line in
                    let spot = Spot(star: star.id, channel: line.channel.id)
                    SatelliteRow(line: line).tag(spot).card(bottom: line.channel.id == star.satellites.last?.channel.id, chosen: spot == desk.spot)
                }
            }
            Color.clear.frame(height: 12).plainRow()
        }
        if star.stargazer { section(.gazer(star.id), "Звездочёт", "sparkles", "gazer") }
        if star.isWork { section(.tasks(star.id), "Задачи", "checklist", "tasks") }
        if star.isGuide { Cabinet(desk: desk, star: star).plainRow() }
        if !star.isGuide, !star.rooms.isEmpty || star.floors.count > 1 || star.canBuild {
            SectionHead(title: star.isWork ? "Офис" : "Планеты", symbol: star.isWork ? "building.2" : "circle.hexagongrid", open: officeOpen, people: star.rooms.reduce(0) { $0 + $1.people.count }, add: star.canBuild ? (star.isWork ? "Новая Комната" : "Новая Планета", { sheet = .build(nil) }) : nil) { desk.talks.stars.fold(what: office) }
                .card(top: true, bottom: !officeOpen)
            if officeOpen {
                if star.floors.isEmpty {
                    if star.rooms.isEmpty { Hint(text: star.isWork ? "Комнат пока нет" : "Планет пока нет").padding(.horizontal, 16).padding(.vertical, 12).card(bottom: true) }
                    rooms(star, star.rooms, last: true)
                }
                ForEach(Array(star.floors.enumerated()), id: \.offset) { at, floor in
                    // Единственный этаж сворачивать незачем.
                    let foldable = star.floors.count > 1 && floor.id != nil, last = at == star.floors.count - 1
                    let open = !foldable || !desk.stars.folded.contains(floor.id ?? "")
                    FloorHead(floor: floor, foldable: foldable, open: open) { if let id = floor.id { desk.talks.stars.fold(what: id) } }.card(bottom: last && !open)
                    if open {
                        if floor.rooms.isEmpty { Hint(text: "На этом этаже пока нет Комнат").padding(.horizontal, 16).padding(.vertical, 12).card(bottom: last) }
                        rooms(star, floor.rooms, last: last)
                    }
                }
            }
            Color.clear.frame(height: 12).plainRow()
        }
        if star.satellites.isEmpty && star.rooms.isEmpty && !star.isGuide { Hint(text: "В этой Звезде пока пусто.", center: true).padding(32).plainRow() }
    }

    /// Раздел Звезды, который открывается справа.
    @ViewBuilder private func section(_ spot: Spot, _ title: String, _ symbol: String, _ id: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).font(.system(size: 18)).foregroundStyle(Tone.accentText).frame(width: 26)
            Text(title).onest(19, 700).foregroundStyle(Tone.text)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16).frame(minHeight: 56).contentShape(.rect).accessibilityElement(children: .combine).accessibilityAddTraits(.isButton).accessibilityIdentifier(id)
        .tag(spot).card(top: true, bottom: true, chosen: desk.spot == spot)
        Color.clear.frame(height: 12).plainRow()
    }

    private func rooms(_ star: StarView, _ rooms: [OfficeRoom], last: Bool) -> some View {
        ForEach(rooms, id: \.channel.id) { room in
            let spot = Spot(star: star.id, channel: room.channel.id)
            HStack(spacing: 0) {
                Button { sheet = .room(room.channel.id) } label: { RoomRow(room: room, pictures: desk.pictures) }.buttonStyle(.plain)
                if room.bookable {
                    Button("Календарь броней: \(room.channel.name)", systemImage: "calendar") { desk.spot = .calendar(star.id, room.channel.id) }
                        .labelStyle(.iconOnly).buttonStyle(.plain).font(.system(size: 18)).foregroundStyle(Tone.online).frame(width: 48, height: 48).contentShape(.rect).padding(.trailing, 4).frame(maxHeight: .infinity, alignment: .top).padding(.top, 5)
                }
            }
            .tag(spot)
                .card(bottom: last && room.channel.id == rooms.last?.channel.id, chosen: spot == desk.spot || desk.spot == .calendar(star.id, room.channel.id))
        }
    }
}

private extension View {
    /// Строка внутри карточки: у первой скруглён верх, у последней — низ.
    func card(top: Bool = false, bottom: Bool = false, chosen: Bool = false) -> some View {
        padding(.horizontal, 12).listRowSeparator(.hidden).listRowInsets(EdgeInsets()).listRowBackground(
            UnevenRoundedRectangle(topLeadingRadius: top ? 24 : 0, bottomLeadingRadius: bottom ? 24 : 0, bottomTrailingRadius: bottom ? 24 : 0, topTrailingRadius: top ? 24 : 0).fill(Tone.surface)
                .overlay { if chosen { RoundedRectangle(cornerRadius: 16).fill(Tone.selected).padding(4) } }.padding(.horizontal, 12).background(NoFocusFrame())
        )
    }
}

private struct NoStars: View {
    let stars: StarsView
    let teachers: [SavedVisit]
    let onVisit: (String) -> Void
    let onCreate: () -> Void
    let onJoin: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            if stars.list?.isEmpty == true {
                Planet(id: "пусто", size: 96, lit: true)
                Text("Здесь будут ваши Звёзды").onest(18, 600).foregroundStyle(Tone.text)
                Hint(text: "Звезда — общее место команды: Комнаты для разговоров и Спутники для переписки.", center: true)
                ForEach(teachers.prefix(3), id: \.code) { one in SecondButton(title: "Учитель: \(one.teacher)") { onVisit(one.code) } }
                MainButton(title: "Создать Звезду", action: onCreate)
                SecondButton(title: "Вступить по ссылке", action: onJoin)
            } else if let error = stars.error { Hint(text: error, center: true) } else { ProgressView().controlSize(.large) }
        }
        .frame(maxWidth: 400).padding(32)
    }
}

private struct StarHead: View {
    let star: StarView
    let stars: StarsView
    let pictures: Pictures
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                StarFace(name: star.name, path: star.avatarUrl, size: 46, pictures: pictures)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(star.name).onest(19, 600).foregroundStyle(Tone.text).lineLimit(1)
                        Image(systemName: "chevron.down").font(.system(size: 13, weight: .semibold)).foregroundStyle(Tone.muted)
                    }
                    Text(stars.connected ? "\(star.members.count) \(plural(star.members.count, "участник", "участника", "участников"))" : "соединяемся…").onest(13).foregroundStyle(Tone.muted)
                }
                Spacer(minLength: 0)
                // В другой Звезде что-то новое: иначе об этом не узнать, не открыв список.
                if stars.list?.contains(where: { $0.info.id != star.id && $0.fresh > 0 }) == true { Circle().fill(Tone.online).frame(width: 9, height: 9).accessibilityLabel("Новое в другой Звезде") }
            }
            .padding(.horizontal, 20).padding(.vertical, 12).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityHint("Выбрать Звезду").accessibilityIdentifier("star")
    }
}

private struct SectionHead: View {
    let title: String
    let symbol: String
    let open: Bool
    var people = 0
    var fresh = false
    /// Что можно добавить в раздел.
    var add: (title: String, action: () -> Void)?
    let action: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            head
            if let add { Button(add.title, systemImage: "plus", action: add.action).labelStyle(.iconOnly).buttonStyle(.plain).font(.system(size: 18, weight: .medium)).foregroundStyle(Tone.accentText).frame(width: 48, height: 48).contentShape(.rect).padding(.trailing, 4) }
        }
    }

    private var head: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: symbol).font(.system(size: 18)).foregroundStyle(Tone.accentText).frame(width: 26)
                Text(title).onest(19, 700).foregroundStyle(Tone.text).lineLimit(1)
                Spacer(minLength: 4)
                if !open && fresh { Circle().fill(Tone.online).frame(width: 9, height: 9).accessibilityLabel("Есть непрочитанное") }
                if !open && people > 0 { Headcount(people: people) }
                Image(systemName: "chevron.down").font(.system(size: 14, weight: .semibold)).foregroundStyle(Tone.muted).rotationEffect(.degrees(open ? 0 : -90)).accessibilityHidden(true)
            }
            .padding(.horizontal, 16).frame(minHeight: 56).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityHint(open ? "Свернуть" : "Развернуть").accessibilityAddTraits(.isHeader)
    }
}

private struct SatelliteRow: View {
    let line: SatelliteLine

    var body: some View {
        let fresh = line.unread > 0
        HStack(spacing: 14) {
            Image(systemName: (line.channel.announcement ? SatelliteKind.news : .talk).symbol).font(.system(size: 17)).foregroundStyle(fresh ? Tone.accentText : Tone.muted).frame(width: 26)
            VStack(alignment: .leading, spacing: 1) {
                Text(line.channel.name).onest(16, fresh ? 600 : 500).foregroundStyle(Tone.text).lineLimit(1)
                if let from = line.channel.sharedFrom { Text("Из Звезды «\(from.name)»").onest(13).foregroundStyle(Tone.muted).lineLimit(1) }
            }
            Spacer(minLength: 4)
            if line.mentioned { Text("@").onest(17, 700).foregroundStyle(Tone.online).accessibilityLabel("Вас упомянули") }
            if fresh { Counter(count: Int(line.unread)) }
        }
        .padding(.horizontal, 16).frame(minHeight: 54).contentShape(.rect)
        .accessibilityElement(children: .combine).accessibilityAddTraits(.isButton).accessibilityIdentifier("satellite-\(line.channel.name)")
    }
}

private struct FloorHead: View {
    let floor: FloorLine
    let foldable: Bool
    let open: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if foldable { Image(systemName: "chevron.down").font(.system(size: 12, weight: .semibold)).rotationEffect(.degrees(open ? 0 : -90)).accessibilityHidden(true) }
                Text(floor.name).onest(15, 700).lineLimit(1)
                Spacer(minLength: 4)
                if floor.people > 0 { Headcount(people: Int(floor.people)) } else if !open { Text("\(floor.rooms.count)").onest(14) }
            }
            .foregroundStyle(Tone.onSelected).padding(.horizontal, 14).frame(minHeight: 44).background(Tone.selected, in: .rect(cornerRadius: 14)).contentShape(.rect)
        }
        .buttonStyle(.plain).disabled(!foldable).padding(.horizontal, 8).padding(.vertical, 4).accessibilityHint(foldable ? open ? "Свернуть этаж" : "Развернуть этаж" : "")
    }
}

private struct Headcount: View {
    let people: Int

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "person.fill").font(.system(size: 11))
            Text("\(people)").onest(14, 600)
        }
        .foregroundStyle(Tone.online).accessibilityElement(children: .ignore).accessibilityLabel("людей: \(people)")
    }
}

/// «2 из 8» или «3 человека».
private func seats(_ room: OfficeRoom) -> String {
    let inside = room.people.count
    return room.channel.capacity.map { "\(inside) из \($0.intValue)" } ?? "\(inside) \(plural(inside, "человек", "человека", "человек"))"
}

private struct RoomRow: View {
    let room: OfficeRoom
    let pictures: Pictures

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                Planet(id: room.channel.id, size: 40, lit: !room.people.isEmpty)
                VStack(alignment: .leading, spacing: 1) {
                    Text(room.channel.name).onest(16, 500).foregroundStyle(Tone.text).lineLimit(1)
                    Text(seats(room)).onest(13).foregroundStyle(room.people.isEmpty ? Tone.muted : Tone.online)
                }
                Spacer(minLength: 4)
                if room.unread > 0 { Counter(count: Int(room.unread)) }
                if room.channel.access != "open" { Image(systemName: "lock").font(.system(size: 14)).foregroundStyle(Tone.muted).accessibilityLabel(room.channel.access == "personal" ? "Кабинет" : "По приглашениям") }
            }
            .frame(minHeight: 58)
            if !room.people.isEmpty { inside.padding(.leading, 52).padding(.bottom, 8) }
        }
        .padding(.horizontal, 16).contentShape(.rect).accessibilityElement(children: .combine).accessibilityIdentifier("room-\(room.channel.name)")
    }

    private var inside: some View {
        let known = room.people.filter { $0.name != nil }, hidden = room.people.count - known.count
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(known, id: \.id) { who in
                HStack(spacing: 10) {
                    Avatar(name: who.name ?? "", id: who.id, path: who.face, size: 24, pictures: pictures)
                    Text(who.name ?? "").onest(14).foregroundStyle(Tone.text).lineLimit(1)
                    Spacer(minLength: 4)
                    if who.guest { Text("гость").onest(13).foregroundStyle(Tone.muted) }
                    QuietMarks(who: who)
                }
                .frame(minHeight: 32)
            }
            if hidden > 0 { Text(known.isEmpty ? "Кто внутри, скрыто" : "и ещё \(hidden), скрыто").onest(14).foregroundStyle(Tone.muted).frame(minHeight: 32) }
        }
    }
}

/// Поднята рука, выключены микрофон или звук. Всё как обычно — ничего.
private struct QuietMarks: View {
    let who: Inmate

    var body: some View {
        HStack(spacing: 8) {
            if who.hand { Image(systemName: "hand.raised.fill").foregroundStyle(Tone.online).accessibilityLabel("Поднята рука") }
            if who.mute { Image(systemName: "mic.slash").foregroundStyle(Tone.danger).accessibilityLabel(who.silenced ? "Микрофон выключил модератор" : "Микрофон выключен") }
            if who.deaf { Image(systemName: "speaker.slash").foregroundStyle(Tone.danger).accessibilityLabel("Звук выключен") }
        }
        .font(.system(size: 14))
    }
}

/// Кто в Комнате и её чат.
private struct RoomView: View {
    let star: StarView
    let room: OfficeRoom
    let pictures: Pictures
    let talking: Talking
    let onCalendar: () -> Void
    let onChat: () -> Void
    @Environment(\.dismiss) private var close

    var body: some View {
        let planet = !star.isWork && !star.isGuide
        Card(title: planet ? "Планета" : "Комната") {
            HStack(spacing: 16) {
                Planet(id: room.channel.id, size: 68, lit: !room.people.isEmpty)
                VStack(alignment: .leading, spacing: 3) {
                    Text(room.channel.name).onest(20, 600).accessibilityAddTraits(.isHeader)
                    Text([seats(room), access].compactMap { $0 }.joined(separator: ", ")).onest(14).foregroundStyle(room.people.isEmpty ? Tone.muted : Tone.online)
                }
                Spacer(minLength: 0)
            }
            if room.people.isEmpty { Hint(text: "Сейчас здесь никого") }
            ForEach(room.people, id: \.id) { who in
                HStack(spacing: 14) {
                    Avatar(name: who.name ?? "?", id: who.id, path: who.face, size: 40, symbol: who.name == nil ? "person.fill" : nil, pictures: pictures)
                    Text(who.name ?? "Имя скрыто").onest(16, 500).foregroundStyle(who.name == nil ? Tone.muted : Tone.text).lineLimit(1)
                    Spacer(minLength: 4)
                    if who.guest { Text("гость").onest(13).foregroundStyle(Tone.muted) }
                    QuietMarks(who: who)
                }
                .frame(minHeight: 48)
            }
            switch room.way {
            case .inside: MainButton(title: planet ? "Вернуться на Планету" : "Вернуться в Комнату") { close(); talking.show(.room) }
            case .open: MainButton(title: planet ? "Отправиться на Планету" : "Войти в Комнату") { close(); talking.enter(star.id, room.channel.id) }
            case .knock: MainButton(title: "Постучаться") { close(); talking.rooms.knock(starId: star.id, roomId: room.channel.id) }
            case .knocking: Hint(text: "Вы постучались, ждём ответа", center: true)
            default: Hint(text: "Все места заняты", center: true)
            }
            if !room.channel.isLobby {
                let chat = planet ? "Чат Планеты" : "Чат Комнаты"
                SecondButton(title: room.unread > 0 ? "\(chat), новых: \(room.unread)" : chat) { close(); onChat() }
            }
            if room.bookable { SecondButton(title: "Календарь броней") { close(); onCalendar() } }
        }
        .presentationDetents([.medium, .large])
    }

    private var access: String? { switch room.channel.access { case "invite": "по приглашениям"; case "personal": "кабинет"; case "gathering": "сбор группы"; default: room.channel.listenOnly ? "только слушать" : nil } }
}

private struct StarPicker: View {
    let desk: Desk
    let onCreate: () -> Void
    let onJoin: () -> Void
    @Environment(\.dismiss) private var close

    var body: some View {
        Card(title: "Ваши Звёзды") {
            ForEach(desk.stars.list ?? [], id: \.info.id) { line in
                let star = line.info, chosen = star.id == desk.stars.star?.id
                Button { if !chosen { desk.spot = nil }; desk.talks.stars.choose(starId: star.id); close() } label: {
                    HStack(spacing: 14) {
                        StarFace(name: star.name, path: star.avatarUrl, size: 44, pictures: desk.pictures)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(star.name).onest(16, 600).foregroundStyle(Tone.text).lineLimit(1)
                            Text(star.isGuide ? "Путеводная" : star.kind == "work" ? "Работа" : "Игры").onest(13).foregroundStyle(Tone.muted)
                        }
                        Spacer(minLength: 4)
                        if line.fresh > 0 { Counter(count: Int(line.fresh)) }
                        if chosen { Image(systemName: "checkmark").foregroundStyle(Tone.accentText).accessibilityHidden(true) }
                    }
                    .frame(minHeight: 56).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityAddTraits(chosen ? .isSelected : [])
            }
            if !desk.teachers.isEmpty { Text("Ваши учителя").onest(18, 600).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 8).accessibilityAddTraits(.isHeader) }
            ForEach(desk.teachers, id: \.code) { one in
                Button { close(); desk.go(visit: one.code) } label: {
                    HStack(spacing: 14) {
                        StarFace(name: one.starName, path: nil, size: 44, pictures: desk.pictures)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(one.teacher).onest(16, 600).foregroundStyle(Tone.text).lineLimit(1)
                            Text(one.starName).onest(13).foregroundStyle(Tone.muted).lineLimit(1)
                        }
                        Spacer(minLength: 4)
                    }
                    .frame(minHeight: 56).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityElement(children: .combine).accessibilityAddTraits(.isButton).accessibilityIdentifier("teacher-\(one.teacher)")
            }
            SecondButton(title: "Создать Звезду", action: onCreate).padding(.top, 8)
            SecondButton(title: "Вступить по ссылке", action: onJoin)
        }
        .presentationDetents([.medium, .large])
    }
}

private struct MembersView: View {
    let star: StarView
    let pictures: Pictures
    let onInvite: () -> Void

    var body: some View {
        Card(title: "Участники") {
            if star.canInvite { SecondButton(title: "Пригласить в Звезду", action: onInvite) }
            LazyVStack(spacing: 0) {
                ForEach(star.members, id: \.user.id) { m in
                    HStack(spacing: 14) {
                        Avatar(name: m.user.title, id: m.user.id, path: m.user.avatarUrl, size: 42, online: m.online, pictures: pictures)
                        Text(m.user.title).onest(16, 500).lineLimit(1)
                        Spacer(minLength: 4)
                        if let role = Self.roles[m.role] { Text(role).onest(13).foregroundStyle(Tone.muted) }
                    }
                    .frame(minHeight: 58)
                }
            }
        }
    }

    private static let roles = ["owner": "владелец", "admin": "админ", "moderator": "модератор"]
}

struct StarFace: View {
    let name: String
    let path: String?
    let size: CGFloat
    let pictures: Pictures
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Rectangle().fill(Tone.button)
            if let picture = image ?? path.flatMap(pictures.cached) { Image(uiImage: picture).resizable().scaledToFill().frame(width: size, height: size) }
            else { Text(name.initials).font(Font(Onest.font(size * 0.34, 700) as CTFont)).foregroundStyle(.white) }
        }
        .frame(width: size, height: size).clipShape(.rect(cornerRadius: size * 0.28))
        .task(id: path) { if let path { image = await pictures.avatar(path) } else { image = nil } }
        .accessibilityHidden(true)
    }
}

/// Комната — планета с кольцом, пустая — тусклая. Цвет тот же, что в приложении для Android.
struct Planet: View {
    let id: String
    let size: CGFloat
    let lit: Bool

    private static let paints: [UInt32] = [0x8B4DFF, 0x1F9E86, 0xD63B80, 0x2F7BFF, 0xD9772B]

    var body: some View {
        let own = Color(hex: Self.paints[id.hue(Self.paints.count)])
        Canvas { space, box in
            let radius = box.height * 0.46, center = CGPoint(x: box.width / 2, y: box.height / 2)
            let ring = CGSize(width: box.width * 0.98, height: box.height * 0.34)
            space.translateBy(x: center.x, y: center.y)
            space.rotate(by: .degrees(-16))
            func arc(_ from: Double, _ to: Double) -> Path {
                Path { $0.addArc(center: .zero, radius: 1, startAngle: .degrees(from), endAngle: .degrees(to), clockwise: false) }.applying(CGAffineTransform(scaleX: ring.width / 2 - 1, y: ring.height / 2))
            }
            let light = GraphicsContext.Shading.color(own.opacity(1)), line = box.height * 0.05
            space.stroke(arc(180, 360), with: .color(own.opacity(0.55)), lineWidth: line)
            let ball = Path(ellipseIn: CGRect(x: -radius, y: -radius, width: radius * 2, height: radius * 2))
            space.fill(ball, with: light)
            space.fill(ball, with: .radialGradient(Gradient(colors: [.white.opacity(0.55), .clear, .black.opacity(0.55)]), center: CGPoint(x: -radius * 0.4, y: -radius * 0.4), startRadius: 0, endRadius: radius * 1.7))
            space.stroke(arc(0, 180), with: light, lineWidth: line)
            space.stroke(arc(0, 180), with: .color(.white.opacity(0.55)), lineWidth: line)
        }
        .frame(width: size, height: size * 0.72).saturation(lit ? 1 : 0.55).opacity(lit ? 1 : 0.6).accessibilityHidden(true)
    }
}

extension SatelliteKind {
    var symbol: String { switch self { case .news: "megaphone"; case .room: "circle.hexagongrid"; case .thread: "bubble.left.and.bubble.right"; default: "number" } }
}
