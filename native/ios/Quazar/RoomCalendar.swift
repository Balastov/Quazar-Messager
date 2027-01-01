import QuazarCore
import SwiftUI

private let weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]
private let hour: CGFloat = 60

/// День — номер от 1 января 1970 года, как в ядре; время везде московское.
private enum Days {
    static let calendar: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = .gmt; c.firstWeekday = 2; return c }()
    private static func words(_ pattern: String) -> DateFormatter { let f = DateFormatter(); f.locale = Locale(identifier: "ru_RU"); f.timeZone = .gmt; f.dateFormat = pattern; return f }
    private static let long = words("EEEE, d MMMM"), dayMonth = words("d MMMM"), brief = words("d MMM"), month = words("LLLL yyyy")

    static func date(_ day: Int64, _ minutes: Int = 0) -> Date { Date(timeIntervalSince1970: Double(day) * 86_400 + Double(minutes) * 60) }
    static func day(_ date: Date) -> Int64 { Int64((date.timeIntervalSince1970 / 86_400).rounded(.down)) }
    static func number(_ day: Int64) -> Int { calendar.component(.day, from: date(day)) }
    static func sameMonth(_ a: Int64, _ b: Int64) -> Bool { calendar.isDate(date(a), equalTo: date(b), toGranularity: .month) }
    static func addMonths(_ day: Int64, _ n: Int) -> Int64 { calendar.date(byAdding: .month, value: n, to: date(day)).map(Self.day) ?? day }

    static func title(_ day: Int64) -> String { capital(long.string(from: date(day))) }
    static func monthTitle(_ day: Int64) -> String { capital(month.string(from: date(day))) }
    static func weekTitle(_ week: [Int64]) -> String {
        sameMonth(week[0], week[6]) ? "\(number(week[0]))–\(dayMonth.string(from: date(week[6])))" : "\(brief.string(from: date(week[0]))) – \(brief.string(from: date(week[6])))"
    }
    private static func capital(_ text: String) -> String { text.prefix(1).uppercased() + text.dropFirst() }

    static func week(_ day: Int64) -> [Int64] { let monday = day - Int64(RoomDays.shared.weekday(day: day)); return (0..<7).map { monday + $0 } }
    /// Недели месяца целиком, с хвостами соседних.
    static func month(_ day: Int64) -> [Int64] {
        let first = day - Int64(number(day) - 1)
        return Array(week(first)[0]...week(addMonths(first, 1) - 1)[6])
    }
    static func clock(_ from: Int32, _ to: Int32) -> String { "\(RoomDays.shared.clock(minutes: from))–\(RoomDays.shared.clock(minutes: to))" }
}

private enum Mode: String, CaseIterable { case day = "День", week = "Неделя", month = "Месяц" }

private enum CalendarSheet: Identifiable {
    case show(Booking), form(Booking?, BookingDraft), remind(Booking), cancel(Booking)
    var id: String { switch self { case let .show(b): "show \(b.id)"; case let .form(b, _): "form \(b?.id ?? "")"; case let .remind(b): "remind \(b.id)"; case let .cancel(b): "cancel \(b.id)" } }
}

/// Кому принадлежит встреча и какого она цвета.
private struct Meetings {
    let star: StarView
    let me: String

    func author(_ b: Booking) -> String { b.createdBy == me ? "Вы" : star.nameOf(userId: b.createdBy) }
    func tone(_ m: DayMeeting) -> Color { m.live ? Tone.eject : base(m) }
    func base(_ m: DayMeeting) -> Color { m.mine ? Tone.online : Tone.accent }
}

/// Календарь броней Комнаты.
struct RoomCalendar: View {
    let desk: Desk
    let starId: String
    @State var room: String
    @State private var day = BookingDays.shared.today()
    @State private var mode = Mode.week
    /// Брони всей Звезды за показанные дни.
    @State private var all: [Booking]?
    @State private var near: [Booking] = []
    @State private var error: String?
    @State private var asked = 0
    @State private var watch: Watch?
    @State private var sheet: CalendarSheet?
    /// Раз в полминуты сдвигает «сейчас».
    @State private var tick = 0

    private var star: StarView? { desk.stars.star.flatMap { $0.id == starId ? $0 : nil } }
    private var days: [Int64] { mode == .month ? Days.month(day) : Days.week(day) }
    private var bookings: [Booking] { (all ?? []).filter { $0.channelId == room } }
    /// Когда бронировать нельзя: в «Путеводной» учитель один на все Комнаты.
    private var taken: [Booking] { star?.isGuide == true ? all ?? [] : bookings }

    var body: some View {
        GeometryReader { box in
            if let star, let place = star.rooms.first(where: { $0.channel.id == room && $0.bookable }) { page(star, place, wide: box.size.width >= 700) }
            else { Hint(text: "Этой Комнаты больше нет.", center: true).padding(40) }
        }
        .background(Sky()).navigationTitle("Календарь").navigationBarTitleDisplayMode(.inline)
        .task {
            watch = desk.talks.stars.watchBookings(starId: starId) { MainActor.assumeIsolated { load() } }
            while !Task.isCancelled { try? await Task.sleep(for: .seconds(30)); tick += 1 }
        }
        .onDisappear { watch?.stop(); watch = nil }
        .onChange(of: days) { all = nil; load() }
        .sheet(item: $sheet) { what in
            if let star, let place = star.rooms.first(where: { $0.channel.id == room }) {
                switch what {
                case let .show(b): BookingView(who: Meetings(star: star, me: desk.talks.me.id), booking: b) { sheet = $0 }
                case let .form(b, draft): BookingForm(desk: desk, star: star, room: place.channel, editing: b, start: draft, onDone: load)
                case let .remind(b): RemindView(name: b.title, startsAt: b.startsAt, usual: Reminders.shared.BOOKING, series: b.seriesId != nil, moscow: true, value: b.remind) { value, scope, done in
                    desk.talks.stars.remindBooking(starId: starId, booking: b, remind: value, scope: scope) { ok, problem in done(ok, problem); MainActor.assumeIsolated { load() } }
                }
                case let .cancel(b): CancelBooking(desk: desk, star: star, booking: b, onDone: load)
                }
            }
        }
    }

    private func load() {
        asked += 1
        let question = asked, now = BookingDays.shared.today()
        desk.talks.stars.bookings(starId: starId, from: days.first ?? day, to: days.last ?? day) { found, problem in
            MainActor.assumeIsolated {
                guard question == asked else { return }
                error = found == nil ? problem ?? "Брони не загрузились" : nil
                if let found { all = found }
            }
        }
        // Точка «сейчас занята» у соседних Комнат — без оглядки на то, какие дни открыты.
        desk.talks.stars.bookings(starId: starId, from: now, to: now) { found, _ in MainActor.assumeIsolated { near = found ?? near } }
    }

    private func book(_ day: Int64, _ span: Stretch? = nil) {
        let free = BookingDays.shared.suggest(all: taken, day: day)
        sheet = .form(nil, BookingDraft(title: "", day: span == nil ? free.day : day, from: span?.from ?? free.from, length: span?.length ?? free.length, attendees: [], record: star?.isGuide != true))
    }

    private func page(_ star: StarView, _ place: OfficeRoom, wide: Bool) -> some View {
        let _ = tick, who = Meetings(star: star, me: desk.talks.me.id), week = Days.week(day)
        return VStack(spacing: 6) {
            rooms(star)
            HStack(spacing: 0) {
                step("Раньше", "chevron.left", -1)
                Text(mode == .day ? Days.title(day) : mode == .week ? Days.weekTitle(week) : Days.monthTitle(day)).onest(18, 600).foregroundStyle(Tone.text).lineLimit(1).minimumScaleFactor(0.7)
                step("Позже", "chevron.right", 1)
                Spacer(minLength: 0)
                if day != BookingDays.shared.today() { Button("Сегодня") { day = BookingDays.shared.today() }.buttonStyle(.plain).onest(15, 600).foregroundStyle(Tone.accentText).frame(minHeight: 44).padding(.trailing, 16) }
            }
            .padding(.leading, 4)
            Picker("Вид", selection: $mode) { ForEach(Mode.allCases, id: \.self) { Text($0.rawValue).tag($0) } }.pickerStyle(.segmented).padding(.horizontal, 16)
            if let error { Hint(text: error, color: Tone.danger).padding(.horizontal, 20) }
            switch mode {
            case .week:
                Strip(who: who, week: week, all: bookings, day: day, dials: false, lead: wide ? 52 : 0) { day = $0 }
                Grid(who: who, days: wide ? week : [day], all: bookings, ready: all != nil, onShow: { sheet = .show($0) }, onBook: { book($0, $1) })
            case .day: DayPage(who: who, week: week, day: day, all: bookings, ready: all != nil, onDay: { day = $0 }, onShow: { sheet = .show($0) }, onBook: { book(day, $0) })
            case .month: MonthPage(who: who, day: day, all: bookings) { day = $0; mode = .day }
            }
            HStack(spacing: 14) {
                legend("Мои", Tone.online); legend("Коллег", Tone.accent); legend("Идёт сейчас", Tone.eject)
                Spacer(minLength: 0)
                Text("Время московское").onest(12).foregroundStyle(Tone.muted).lineLimit(1).minimumScaleFactor(0.8)
            }
            .padding(.horizontal, 16)
            GreenButton(title: "Забронировать") { book(day) }.frame(maxWidth: 460).padding(.horizontal, 16).padding(.bottom, 10)
        }
    }

    private func step(_ name: String, _ symbol: String, _ n: Int) -> some View {
        Button(name, systemImage: symbol) { day = mode == .day ? day + Int64(n) : mode == .week ? day + Int64(7 * n) : Days.addMonths(day, n) }
            .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(Tone.text).frame(width: 44, height: 44).contentShape(.rect)
    }

    private func legend(_ text: String, _ color: Color) -> some View {
        HStack(spacing: 6) { Circle().fill(color).frame(width: 9, height: 9); Text(text).onest(12).foregroundStyle(Tone.muted).lineLimit(1) }
    }

    /// Соседние Комнаты: жёлтая точка — занята прямо сейчас, зелёная — свободна.
    private func rooms(_ star: StarView) -> some View {
        let places = star.rooms.filter(\.bookable)
        return ScrollView(.horizontal) {
            HStack(spacing: 8) {
                // Открытая Комната первой: иначе в большом офисе её не видно, пока не пролистаешь.
                ForEach(places.filter { $0.channel.id == room } + places.filter { $0.channel.id != room }, id: \.channel.id) { place in
                    let on = place.channel.id == room, busy = near.contains { $0.channelId == place.channel.id && BookingDays.shared.isLive(b: $0) }
                    Button { room = place.channel.id } label: {
                        HStack(spacing: 8) {
                            Circle().fill(busy ? Tone.eject : Tone.online).frame(width: 8, height: 8)
                            Text(place.channel.name).onest(14, 500).foregroundStyle(on ? Tone.text : Tone.muted).lineLimit(1)
                        }
                        .padding(.horizontal, 14).padding(.vertical, 8).background(on ? Tone.online.opacity(0.14) : .clear, in: .capsule).overlay { Capsule().strokeBorder(on ? Tone.online : Tone.line) }
                        .frame(minHeight: 48).contentShape(.rect)
                    }
                    .buttonStyle(.plain).accessibilityLabel("\(place.channel.name), \(busy ? "занята сейчас" : "свободна сейчас")").accessibilityAddTraits(on ? .isSelected : [])
                }
            }
            .padding(.horizontal, 16)
        }
        .scrollIndicators(.hidden).fixedSize(horizontal: false, vertical: true)
    }
}

/// Главное действие календаря — зелёное, как свободное время в нём.
struct GreenButton: View {
    let title: String
    var busy = false
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) {
            Text(busy ? "Сохраняем…" : title).onest(17, 600).foregroundStyle(Tone.onOnline).frame(maxWidth: .infinity, minHeight: 54).background(Tone.online, in: .capsule).contentShape(.capsule).opacity(enabled ? 1 : 0.45)
        }
        .buttonStyle(.plain).disabled(busy)
    }
}

/// Дни недели: в «Неделе» — с точками встреч, в «Дне» — с маленькими циферблатами.
private struct Strip: View {
    let who: Meetings
    let week: [Int64]
    let all: [Booking]
    let day: Int64
    let dials: Bool
    /// Отступ, чтобы дни встали над столбцами сетки.
    var lead: CGFloat = 0
    let onDay: (Int64) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(week.enumerated()), id: \.element) { at, d in
                let on = d == day, meetings = BookingDays.shared.meetings(all: all, day: d, me: who.me)
                Button { onDay(d) } label: {
                    VStack(spacing: 3) {
                        Text(weekdays[at]).onest(12).foregroundStyle(Tone.muted)
                        if dials { ZStack { Dial(who: who, meetings: meetings, today: d == BookingDays.shared.today(), night: false, big: false); DayNumber(day: d) }.frame(maxWidth: 52).aspectRatio(1, contentMode: .fit).padding(.horizontal, 2) }
                        else {
                            DayNumber(day: d)
                            HStack(spacing: 3) { ForEach(meetings.prefix(3), id: \.booking.id) { Circle().fill(who.tone($0)).frame(width: 5, height: 5) } }.frame(height: 5)
                        }
                    }
                    .padding(.vertical, 7).frame(maxWidth: .infinity).background(on ? Tone.online.opacity(0.14) : .clear, in: .rect(cornerRadius: 16))
                    .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(on ? Tone.online : .clear) }.contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityElement(children: .ignore).accessibilityLabel("\(Days.title(d)), встреч: \(meetings.count)").accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
            }
        }
        .padding(.leading, lead).padding(.horizontal, 12)
    }
}

private struct DayNumber: View {
    let day: Int64
    var muted = false

    var body: some View {
        let today = day == BookingDays.shared.today()
        Text("\(Days.number(day))").onest(15, 600).foregroundStyle(today ? Tone.onOnline : muted ? Tone.muted : Tone.text).lineLimit(1).fixedSize().padding(.horizontal, 5).padding(.vertical, 1).background(today ? Tone.online : .clear, in: .capsule)
    }
}

/// Сутки сеткой: на широком экране вся неделя, на узком один день. Нажали на свободное — бронь на час.
private struct Grid: View {
    let who: Meetings
    let days: [Int64]
    let all: [Booking]
    let ready: Bool
    let onShow: (Booking) -> Void
    let onBook: (Int64, Stretch) -> Void

    var body: some View {
        let now = CGFloat(BookingDays.shared.minutes()) / 60 * hour, today = BookingDays.shared.today()
        ScrollViewReader { reader in
            ScrollView {
                HStack(alignment: .top, spacing: 0) {
                    VStack(spacing: 0) {
                        ForEach(0..<24, id: \.self) { h in Text(h == 0 ? "" : "\(h):00").onest(12).foregroundStyle(Tone.muted).lineLimit(1).offset(y: -8).frame(width: 44, height: hour, alignment: .topTrailing).padding(.trailing, 8).id(h) }
                    }
                    .accessibilityHidden(true)
                    ForEach(days, id: \.self) { d in column(d, now: d == today ? now : nil) }
                }
                .overlay(alignment: .topLeading) {
                    if days.contains(today) { Text(RoomDays.shared.clock(minutes: BookingDays.shared.minutes())).onest(12, 700).foregroundStyle(Tone.onEject).padding(.horizontal, 6).frame(height: 20).background(Tone.eject, in: .capsule).offset(x: 4, y: now - 10) }
                }
            }
            .background(Tone.surface).clipShape(.rect(cornerRadius: 20)).overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(Tone.line) }.padding(.horizontal, 12)
            // Открываем на рабочем утре, а сегодня — рядом с «сейчас».
            .onAppear { start(reader) }
            .onChange(of: days) { start(reader) }
        }
    }

    private func start(_ reader: ScrollViewProxy) {
        reader.scrollTo(days.contains(BookingDays.shared.today()) ? max(0, Int(BookingDays.shared.minutes()) / 60 - 1) : 8, anchor: .top)
    }

    private func column(_ d: Int64, now: CGFloat?) -> some View {
        ZStack(alignment: .topLeading) {
            Canvas { paper, size in
                var lines = Path()
                for h in 0..<24 { lines.addRect(CGRect(x: 0, y: CGFloat(h) * hour, width: size.width, height: 0.5)) }
                lines.addRect(CGRect(x: 0, y: 0, width: 0.5, height: size.height))
                paper.fill(lines, with: .color(Tone.line))
            }
            .contentShape(.rect)
            .onTapGesture { spot in
                let at = Int32(min(max(spot.y / hour * 60, 0), 24 * 60 - 1))
                if ready, let span = BookingDays.shared.pick(all: all, day: d, at: at) { onBook(d, span) }
            }
            .accessibilityIdentifier("grid")
            if let now { Rectangle().fill(Tone.eject).frame(height: 2).offset(y: now - 1).allowsHitTesting(false) }
            ForEach(BookingDays.shared.meetings(all: all, day: d, me: who.me), id: \.booking.id) { meeting($0) }
        }
        .frame(maxWidth: .infinity).frame(height: hour * 24)
    }

    private func meeting(_ m: DayMeeting) -> some View {
        let tall = CGFloat(m.to - m.from) / 60 * hour, short = m.to - m.from < 40, times = Days.clock(m.from, m.to), shape = RoundedRectangle(cornerRadius: 10)
        return Button { onShow(m.booking) } label: {
            HStack(alignment: .top, spacing: 0) {
                Rectangle().fill(who.tone(m)).frame(width: 4)
                VStack(alignment: .leading, spacing: 1) {
                    Text(short ? "\(m.booking.title), \(times)" : m.booking.title).onest(short ? 12 : 14, 600).foregroundStyle(Tone.text).lineLimit(1)
                    if !short { Text("\(times), \(who.author(m.booking))").onest(12).foregroundStyle(Tone.muted).lineLimit(1) }
                }
                .padding(.horizontal, 8).padding(.top, short ? 0 : 5)
                Spacer(minLength: 0)
            }
            .frame(height: max(tall - 2, 12), alignment: .top).background(who.base(m).opacity(0.24)).background(Tone.surface).clipShape(shape)
            .overlay { shape.strokeBorder(m.live ? Tone.eject : .clear, lineWidth: 2) }.contentShape(.rect)
        }
        .buttonStyle(.plain).opacity(m.past ? 0.55 : 1).padding(.horizontal, 4).offset(y: CGFloat(m.from) / 60 * hour + 1)
    }
}

/// День «Орбитой»: циферблат, а под ним встречи и свободные окна.
private struct DayPage: View {
    let who: Meetings
    let week: [Int64]
    let day: Int64
    let all: [Booking]
    let ready: Bool
    let onDay: (Int64) -> Void
    let onShow: (Booking) -> Void
    let onBook: (Stretch) -> Void
    /// nil — сам решил по времени.
    @State private var night: Bool?

    var body: some View {
        let meetings = BookingDays.shared.meetings(all: all, day: day, me: who.me), today = day == BookingDays.shared.today(), at = BookingDays.shared.minutes()
        let dark = night ?? (today && !(480..<1200).contains(at)), words = state(meetings, at, today)
        let hidden = meetings.filter { dark ? $0.to > 480 && $0.from < 1200 : $0.from < 480 || $0.to > 1200 }.count
        let free = ready ? BookingDays.shared.free(all: all, day: day) : []
        ScrollView {
            VStack(spacing: 10) {
                Strip(who: who, week: week, all: all, day: day, dials: true, onDay: onDay).padding(.horizontal, -12)
                VStack(spacing: 0) {
                    ZStack {
                        Dial(who: who, meetings: meetings, today: today, night: dark, big: true)
                        VStack(spacing: 2) {
                            Image(systemName: "calendar").font(.system(size: 22)).foregroundStyle(Tone.accentText)
                            Text(words.0).onest(22, 700).foregroundStyle(Tone.text)
                            Text(words.1).onest(15).foregroundStyle(Tone.text)
                            if !words.2.isEmpty { Text(words.2).onest(13, 600).foregroundStyle(Tone.online) }
                        }
                        .multilineTextAlignment(.center).frame(maxWidth: 170).accessibilityElement(children: .combine)
                    }
                    .frame(maxWidth: 340).aspectRatio(1, contentMode: .fit)
                    LinkButton(title: (dark ? "День, 8–20" : "Вечер и ночь") + (hidden > 0 ? ", встреч: \(hidden)" : "")) { night = !dark }
                }
                .padding(12).frame(maxWidth: .infinity).background(Tone.surface, in: .rect(cornerRadius: 24)).overlay { RoundedRectangle(cornerRadius: 24).strokeBorder(Tone.line) }
                ForEach(rows(meetings, free), id: \.from) { row in
                    if let m = row.meeting { listed(m) } else if let span = row.free { window(span) }
                }
                if meetings.isEmpty && free.isEmpty && ready { Hint(text: BookingDays.shared.far(day: day) ? "Бронировать можно на \(RoomDays.shared.AHEAD) дней вперёд" : "Встреч нет", center: true).padding(12) }
            }
            .frame(maxWidth: 560).padding(.horizontal, 12).frame(maxWidth: .infinity)
        }
        .onChange(of: day) { night = nil }
    }

    private struct Row { let from: Int32; var meeting: DayMeeting?; var free: Stretch? }
    private func rows(_ meetings: [DayMeeting], _ free: [Stretch]) -> [Row] {
        (meetings.map { Row(from: $0.from, meeting: $0) } + free.map { Row(from: $0.from, free: $0) }).sorted { $0.from < $1.from }
    }

    /// Середина циферблата: главное, подробность и что дальше.
    private func state(_ meetings: [DayMeeting], _ at: Int32, _ today: Bool) -> (String, String, String) {
        let rules = BookingDays.shared, words = RoomDays.shared
        if !ready { return ("…", "", "") }
        if day < rules.today() { return ("Прошло", meetings.isEmpty ? "встреч не было" : "встреч: \(meetings.count)", "") }
        if !today {
            if rules.far(day: day) { return ("Рано", "бронь за \(words.AHEAD) дней", "") }
            if meetings.isEmpty { return ("Свободна", "весь день", "") }
            let free = rules.free(all: all, day: day).reduce(Int32(0)) { $0 + $1.length }
            return (free > 0 ? "Есть места" : "Занята", "встреч: \(meetings.count)", free > 0 ? "днём свободно \(words.duration(minutes: free))" : "")
        }
        guard let live = meetings.first(where: { $0.from <= at && $0.to > at }) else {
            return ("Свободна", meetings.first { $0.from > at }.map { "до \(words.clock(minutes: $0.from))" } ?? "до конца дня", "")
        }
        // Встречи встык — одна сплошная занятость.
        let end = meetings.reduce(live.to) { $1.from <= $0 ? max($0, $1.to) : $0 }
        let next = meetings.first { $0.from >= end }
        return ("Занята", "до \(words.clock(minutes: end))", end >= 1440 ? "" : next.map { "потом свободна \(words.duration(minutes: $0.from - end))" } ?? "потом свободна")
    }

    private func listed(_ m: DayMeeting) -> some View {
        let shape = RoundedRectangle(cornerRadius: 16)
        return Button { onShow(m.booking) } label: {
            HStack(spacing: 14) {
                VStack(alignment: .leading) { Text(RoomDays.shared.clock(minutes: m.from)).onest(15, 600).foregroundStyle(Tone.text); Text(RoomDays.shared.clock(minutes: m.to)).onest(13).foregroundStyle(Tone.muted) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(m.booking.title).onest(16, 600).foregroundStyle(Tone.text).lineLimit(2).multilineTextAlignment(.leading)
                    Text([m.live ? "Идёт сейчас" : nil, who.author(m.booking), m.booking.seriesId != nil ? "повторяется" : nil].compactMap { $0 }.joined(separator: ", ")).onest(14).foregroundStyle(Tone.muted)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16).padding(.vertical, 9).frame(minHeight: 60).background(who.base(m).opacity(0.16), in: shape).overlay { shape.strokeBorder(m.live ? Tone.eject : Tone.line, lineWidth: m.live ? 2 : 1) }.contentShape(.rect)
        }
        .buttonStyle(.plain).opacity(m.past ? 0.55 : 1)
    }

    private func window(_ span: Stretch) -> some View {
        Button { onBook(Stretch(from: span.from, to: min(span.from + 60, span.to))) } label: {
            HStack(spacing: 10) {
                Text("\(Days.clock(span.from, span.to)), свободно \(RoomDays.shared.duration(minutes: span.length))").onest(15, 600).multilineTextAlignment(.leading)
                Spacer(minLength: 4)
                Image(systemName: "plus")
            }
            .foregroundStyle(Tone.online).padding(.horizontal, 16).frame(minHeight: 52).overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(Tone.online.opacity(0.55)) }.contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityHint("Забронировать")
    }
}

/// Полсуток кругом, как на обычных часах: 12 наверху. Днём — с 8 до 20, ночью — остальное.
private struct Dial: View {
    let who: Meetings
    let meetings: [DayMeeting]
    let today: Bool
    let night: Bool
    let big: Bool

    var body: some View {
        let parts: [(Int32, Int32)] = night ? [(0, 480), (1200, 1440)] : [(480, 1200)]
        let at = BookingDays.shared.minutes()
        Canvas { paper, size in
            let wide: CGFloat = big ? 20 : 4, center = CGPoint(x: size.width / 2, y: size.height / 2), radius = min(size.width, size.height) / 2 - (big ? 26 : 2) - wide / 2
            func angle(_ minutes: CGFloat) -> Angle { .degrees(Double(minutes) / 2 - 90) }
            var track = Path()
            track.addArc(center: center, radius: radius, startAngle: .zero, endAngle: .degrees(360), clockwise: false)
            paper.stroke(track, with: .color(Tone.text.opacity(0.1)), lineWidth: wide)
            for m in meetings {
                for part in parts {
                    let from = CGFloat(max(part.0, m.from)), to = CGFloat(min(part.1, m.to))
                    guard to > from else { continue }
                    var arc = Path()
                    arc.addArc(center: center, radius: radius, startAngle: angle(from), endAngle: angle(max(from + 4, to - (big ? 1.6 : 4))), clockwise: false)
                    paper.stroke(arc, with: .color(who.tone(m).opacity(m.past ? 0.45 : 1)), lineWidth: wide)
                }
            }
            if today, parts.contains(where: { at >= $0.0 && at < $0.1 }) {
                let a = angle(CGFloat(at)).radians, x = CGFloat(cos(a)), y = CGFloat(sin(a))
                var hand = Path()
                hand.move(to: CGPoint(x: center.x + x * (radius - wide), y: center.y + y * (radius - wide)))
                hand.addLine(to: CGPoint(x: center.x + x * (radius + wide * 0.8), y: center.y + y * (radius + wide * 0.8)))
                paper.stroke(hand, with: .color(Tone.text), style: StrokeStyle(lineWidth: big ? 3 : 1.5, lineCap: .round))
            }
            if big {
                for i in 0..<12 {
                    let a = Double(i) * .pi / 6 - .pi / 2, far = min(size.width, size.height) / 2 - 11
                    let h = i + (night ? i < 8 ? 0 : 12 : i < 8 ? 12 : 0)
                    paper.draw(Text(i == 8 ? night ? "20·8" : "8·20" : "\(h)").font(.system(size: 12)).foregroundStyle(Tone.muted), at: CGPoint(x: center.x + far * CGFloat(cos(a)), y: center.y + far * CGFloat(sin(a))))
                }
            }
        }
        .accessibilityHidden(true)
    }
}

private struct MonthPage: View {
    let who: Meetings
    let day: Int64
    let all: [Booking]
    let onDay: (Int64) -> Void

    var body: some View {
        let days = Days.month(day), weeks = days.count / 7
        VStack(spacing: 6) {
            HStack(spacing: 0) { ForEach(weekdays, id: \.self) { Text($0).onest(13).foregroundStyle(Tone.muted).frame(maxWidth: .infinity) } }.accessibilityHidden(true)
            GeometryReader { box in
                ScrollView {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: 0) {
                        ForEach(days, id: \.self) { d in cell(d).frame(height: max(box.size.height / CGFloat(weeks), 64), alignment: .top).overlay(alignment: .top) { Tone.line.frame(height: 0.5) } }
                    }
                }
            }
            .background(Tone.surface).clipShape(.rect(cornerRadius: 20)).overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(Tone.line) }
        }
        .padding(.horizontal, 12)
    }

    private func cell(_ d: Int64) -> some View {
        let meetings = BookingDays.shared.meetings(all: all, day: d, me: who.me)
        return Button { onDay(d) } label: {
            VStack(spacing: 3) {
                DayNumber(day: d, muted: !Days.sameMonth(d, day))
                ForEach(meetings.prefix(3), id: \.booking.id) { Capsule().fill(who.tone($0)).frame(height: 5).opacity($0.past ? 0.45 : 1) }
                if meetings.count > 3 { Text("+\(meetings.count - 3)").onest(11).foregroundStyle(Tone.muted) }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 3).padding(.vertical, 6).frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityElement(children: .ignore).accessibilityLabel("\(Days.title(d)), встреч: \(meetings.count)").accessibilityAddTraits(.isButton)
    }
}

/// Карточка встречи: что, когда, кто — и действия тем, кому можно.
private struct BookingView: View {
    let who: Meetings
    let booking: Booking
    let onNext: (CalendarSheet) -> Void

    var body: some View {
        let draft = BookingDays.shared.draft(b: booking), live = BookingDays.shared.isLive(b: booking), past = BookingDays.shared.isPast(b: booking)
        Card(title: "Бронь") {
            Headline(text: booking.title)
            fact(live ? "Идёт сейчас" : "Когда", "\(Days.title(draft.day)), \(Days.clock(draft.from, draft.from + draft.length)) по Москве")
            fact("Кто бронирует", who.author(booking))
            if !booking.attendees.isEmpty { fact("Позвали", booking.attendees.map { $0 == who.me ? "вас" : who.star.nameOf(userId: $0) }.joined(separator: ", ")) }
            if booking.seriesId != nil { fact("Повтор", "встреча повторяется") }
            if booking.record { fact("Запись", "включится сама") }
            if !past {
                let words = Reminders.shared.describe(all: booking.remind ?? Reminders.shared.BOOKING)
                fact("Напоминания", words.prefix(1).uppercased() + words.dropFirst())
                if booking.createdBy == who.me || who.star.isAdmin {
                    SecondButton(title: "Изменить") { onNext(.form(booking, draft)) }
                    SecondButton(title: "Когда напомнить") { onNext(.remind(booking)) }
                    SecondButton(title: "Отменить бронь") { onNext(.cancel(booking)) }
                }
            }
        }
        .presentationDetents([.large])
    }

    private func fact(_ name: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) { Text(name).onest(13).foregroundStyle(Tone.muted); Text(value).onest(16).foregroundStyle(Tone.text) }.frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .combine)
    }
}

private struct CancelBooking: View {
    let desk: Desk
    let star: StarView
    let booking: Booking
    let onDone: () -> Void
    @State private var scope = SeriesScope.one
    @State private var doing = Doing()
    @Environment(\.dismiss) private var close

    var body: some View {
        FormCard(title: "Отменить бронь?", button: "Отменить бронь", ready: true, doing: doing) {
            doing.run { desk.talks.stars.cancelBooking(starId: star.id, booking: booking, scope: scope, done: $0) } then: { (_: KotlinUnit) in onDone(); close() }
        } content: {
            Hint(text: "«\(booking.title)», \(Dates.ahead(booking.startsAt, moscow: true)) по Москве. \(star.isGuide ? "Со страницы ученика она исчезнет." : "Участникам придёт уведомление.")")
            if booking.seriesId != nil { SeriesChoice(title: "Какие встречи отменить", titles: ["Только эту", "Эту и следующие", "Все"], scope: $scope) }
        }
        .presentationDetents([.medium, .large])
    }
}

private struct BookingForm: View {
    let desk: Desk
    let star: StarView
    let room: Channel
    let editing: Booking?
    let start: BookingDraft
    let onDone: () -> Void
    @State private var title = ""
    /// Московское время, записанное как UTC.
    @State private var when = Date.now
    @State private var length: Int32 = 60
    @State private var people: [String] = []
    @State private var record = true
    @State private var scope = SeriesScope.one
    @State private var search = ""
    @State private var filled = false
    /// Брони рядом с выбранным временем: с ними сверяемся до отправки.
    @State private var around: [Booking] = []
    @State private var doing = Doing()
    @Environment(\.dismiss) private var close

    private static let lengths: [Int32] = [15, 30, 45, 60, 90, 120, 180, 240, 480]
    /// Стольких участников показываем сразу; остальных ищут по имени.
    private static let crowd = 8

    private var day: Int64 { Days.day(when) }
    private var draft: BookingDraft {
        let name = title.trimmingCharacters(in: .whitespaces)
        // В «Путеводной» хватит имени ученика.
        return BookingDraft(title: name.isEmpty && star.isGuide ? room.name : name, day: day, from: Int32((when.timeIntervalSince1970 - Double(day) * 86_400) / 60), length: length, attendees: people, record: record)
    }

    var body: some View {
        let late = BookingDays.shared.late(draft: draft), clash = BookingDays.shared.clash(all: around, draft: draft, except: editing?.id), today = BookingDays.shared.today()
        Card(title: editing == nil ? "Новая бронь" : "Изменить бронь") {
            VStack(alignment: .leading, spacing: 14) {
                Hint(text: "\(room.name), время московское")
                Field(label: "О чём встреча") { TextField("", text: $title).onest(16).onChange(of: title) { _, now in if now.count > 100 { title = String(now.prefix(100)) } }.accessibilityIdentifier("title") }
                if editing?.seriesId != nil { SeriesChoice(title: "Каким встречам серии", scope: $scope) }
                // У нескольких встреч серии меняется только время, день у каждой свой.
                DatePicker("Начало", selection: $when, in: Days.date(min(today, start.day))...Days.date(today + Int64(RoomDays.shared.AHEAD), 1439), displayedComponents: scope == .one ? [.date, .hourAndMinute] : .hourAndMinute)
                    .onest(16).environment(\.timeZone, .gmt).environment(\.calendar, Days.calendar).environment(\.locale, Locale(identifier: "ru_RU")).tint(Tone.accent).frame(minHeight: 48)
                FormLabel(text: "Сколько длится")
                Options(all: Array(Set(Self.lengths + [length])).sorted().map { (RoomDays.shared.duration(minutes: $0), $0) }, chosen: $length)
                if late { Hint(text: "Это время уже прошло", color: Tone.danger) }
                else if let clash { Hint(text: star.isGuide ? "У вас в это время встреча: «\(clash.title)»" : "Комната занята: «\(clash.title)», \(clash.createdBy == desk.talks.me.id ? "Вы" : star.nameOf(userId: clash.createdBy))", color: Tone.danger) }
                crowd
                if star.isGuide { Hint(text: "Напоминания придут вам. Ученик увидит время на своей странице.") }
                else { SwitchRow(title: "Записывать встречу", hint: "Запись включится сама, когда соберутся участники", on: $record) }
                if editing == nil { Hint(text: "Повторяющуюся встречу пока можно создать на сайте quazar-msg.ru.") }
            }
            if let error = doing.error { Hint(text: error, color: Tone.danger) }
            GreenButton(title: editing == nil ? "Забронировать" : "Сохранить", busy: doing.busy, action: save).disabled(late || clash != nil || title.trimmingCharacters(in: .whitespaces).isEmpty && !star.isGuide).accessibilityIdentifier("save")
        }
        .onAppear {
            guard !filled else { return }
            filled = true
            title = start.title; when = Days.date(start.day, Int(start.from)); length = start.length; people = start.attendees; record = start.record
        }
        .task(id: day) {
            desk.talks.stars.bookings(starId: star.id, from: day, to: day + 1) { found, _ in MainActor.assumeIsolated { around = (found ?? []).filter { star.isGuide || $0.channelId == room.id } } }
        }
    }

    @ViewBuilder private var crowd: some View {
        let others = star.members.map(\.user).filter { $0.id != desk.talks.me.id }, query = search.trimmingCharacters(in: .whitespaces)
        let found = others.filter { !people.contains($0.id) && (query.isEmpty || $0.title.localizedCaseInsensitiveContains(query)) }
        if !others.isEmpty {
            FormLabel(text: "Кого позвать")
            if others.count > Self.crowd { Field(label: "Найти по имени") { TextField("", text: $search).onest(16) } }
            Flow {
                ForEach(others.filter { people.contains($0.id) } + found.prefix(Self.crowd), id: \.id) { user in
                    let on = people.contains(user.id)
                    Tick(text: user.title, on: on) { if on { people.removeAll { $0 == user.id } } else { people.append(user.id) } }
                }
            }
            if found.count > Self.crowd { Hint(text: "И ещё \(found.count - Self.crowd), их можно найти по имени") }
        }
    }

    private func save() {
        let stars = desk.talks.stars
        doing.run { if let editing { stars.rebook(starId: star.id, booking: editing, draft: draft, scope: scope, done: $0) } else { stars.book(starId: star.id, roomId: room.id, draft: draft, done: $0) } } then: { (_: KotlinUnit) in onDone(); close() }
    }
}
