import QuazarCore
import SwiftUI

// «Путеводная» глазами учителя. Тексты и правила — те же, что на сайте (web/src/components/constellation/guide).

/// Почему человек в Очереди.
private func reason(_ q: QueueEntry) -> String {
    if q.channelId == nil { return "новое устройство, скажите, кто это" }
    if !q.known { return "был на одной встрече, пришёл снова" }
    switch q.reason {
    case "schedule":
        let at = q.startsAt.flatMap(Dates.parse) ?? .now
        return "по графику, \(at > .now ? "в" : "с") \(moscow(at))"
    case "returning": return "не по графику, вернулся на встречу"
    case "again": return "не по графику, встреча сегодня уже была"
    default: return "не по графику"
    }
}

private func moscow(_ at: Date) -> String {
    var style = Date.FormatStyle.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits)
    style.timeZone = TimeZone(identifier: "Europe/Moscow") ?? .current
    style.locale = Locale(identifier: "ru_RU")
    return at.formatted(style)
}

/// Когда следующая встреча.
private func plan(_ room: GuideRoom?) -> String {
    guard let next = room?.next, let from = Dates.parse(next.startsAt) else { return "Без расписания" }
    if from <= .now { return "Сейчас, до \(Dates.parse(next.endsAt).map(moscow) ?? "")" }
    let text = Dates.ahead(next.startsAt, moscow: true)
    return text.prefix(1).uppercased() + text.dropFirst()
}

private enum GuideSheet: Identifiable {
    case room(String), link, add, setup(String)
    var id: String { switch self { case let .room(id): "room \(id)"; case let .setup(id): "setup \(id)"; default: "\(self)" } }
}

/// «Кабинет»: кто ждёт, ученики и ссылка для них.
struct Cabinet: View {
    let desk: Desk
    let star: StarView
    @State private var sheet: GuideSheet?

    private var guide: GuideNow? { desk.guide.flatMap { $0.starId == star.id ? $0 : nil } }

    var body: some View {
        VStack(spacing: 10) {
            if let guide { content(guide) } else { ProgressView().controlSize(.large).padding(40) }
        }
        .padding(.horizontal, 12).padding(.bottom, 12)
        .sheet(item: $sheet) { which in
            if let guide {
                switch which {
                case let .room(id): if let room = room(id) { PupilRoom(desk: desk, star: star, guide: guide, room: room) { sheet = .setup(id) } }
                case let .setup(id): if let room = room(id) { PupilSetup(desk: desk, star: star, guide: guide, room: room) }
                case .link: GuideLinkView(desk: desk, guide: guide)
                case .add: NewPupilView(desk: desk, guide: guide)
                }
            }
        }
        .sheet(item: Binding(get: { desk.talking.place == nil ? desk.deciding.map(Entry.init) : nil }, set: { if $0 == nil { desk.deciding = nil } })) { DecideView(desk: desk, id: $0.id) }
    }

    private func room(_ id: String) -> OfficeRoom? { star.rooms.first { $0.channel.id == id } }

    @ViewBuilder private func content(_ guide: GuideNow) -> some View {
        let state = guide.state, next = state.next.flatMap { $0.channelId == nil ? nil : $0 }
        Block(title: state.queue.isEmpty ? "Очередь: никто не ждёт" : "Очередь: \(state.queue.count)", symbol: "clock") {
            if !state.queue.isEmpty {
                VStack(spacing: 8) {
                    ForEach(state.queue, id: \.id) { q in Waiter(desk: desk, entry: q, starId: star.id, plain: next?.id == q.id && !q.offSchedule) }
                    if let next, let room = next.channelId { GreenButton(title: "\(guide.here != nil && guide.here != room ? "Следующий" : "Впустить"): \(next.name)", busy: false) { desk.talking.enter(star.id, room) } }
                }
                .padding(.horizontal, 8).padding(.bottom, 4)
            }
        }
        let archive = star.rooms.filter { state.isArchive(channelId: $0.channel.id) }, pupils = star.rooms.filter { !state.isArchive(channelId: $0.channel.id) }
        Block(title: "Ученики", symbol: "person.2") {
            ForEach(pupils, id: \.channel.id) { row($0, guide, plan(state.room(channelId: $0.channel.id))) }
            if pupils.isEmpty { Hint(text: "Добавьте первого ученика или отправьте ссылку: кто придёт, появится в Очереди.").padding(.horizontal, 16).padding(.vertical, 8) }
            SecondButton(title: "Добавить ученика") { sheet = .add }.padding(.horizontal, 12).padding(.vertical, 8)
        }
        Button { sheet = .link } label: {
            HStack(spacing: 12) {
                Image(systemName: "link").font(.system(size: 18)).foregroundStyle(Tone.accentText).frame(width: 26)
                Text("Ссылка для учеников").onest(19, 700).foregroundStyle(Tone.text)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16).frame(minHeight: 56).background(Tone.surface, in: .rect(cornerRadius: 24)).contentShape(.rect)
        }
        .buttonStyle(.plain)
        if !archive.isEmpty { Block(title: "Архив", symbol: "lock") { ForEach(archive, id: \.channel.id) { row($0, guide, "Видите только вы") } } }
    }

    private func row(_ room: OfficeRoom, _ guide: GuideNow, _ plan: String) -> some View {
        let here = guide.here == room.channel.id
        return Button { sheet = .room(room.channel.id) } label: {
            HStack(spacing: 12) {
                Avatar(name: room.channel.name, id: room.channel.id, path: nil, size: 42, pictures: desk.pictures)
                VStack(alignment: .leading, spacing: 1) {
                    Text(room.channel.name).onest(16, room.unread > 0 ? 600 : 500).foregroundStyle(Tone.text).lineLimit(1)
                    Text(here ? "Вы сейчас здесь" : plan).onest(13).foregroundStyle(here ? Tone.online : Tone.muted)
                }
                Spacer(minLength: 4)
                if room.unread > 0 { Counter(count: Int(room.unread)) }
            }
            .padding(.horizontal, 16).frame(minHeight: 60).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityElement(children: .combine).accessibilityIdentifier("pupil-\(room.channel.name)")
    }
}

struct Entry: Identifiable { let id: String }

private struct Block<Content: View>: View {
    let title: String
    let symbol: String
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                Image(systemName: symbol).font(.system(size: 18)).foregroundStyle(Tone.accentText).frame(width: 26)
                Text(title).onest(19, 700).foregroundStyle(Tone.text)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16).frame(minHeight: 56).accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
            content
        }
        .padding(.bottom, 4).background(Tone.surface, in: .rect(cornerRadius: 24))
    }
}

/// Кто ждёт: свои — «Впустить», остальные — «Решить». plain — без кнопки: этого зовёт «Следующий».
private struct Waiter: View {
    let desk: Desk
    let entry: QueueEntry
    let starId: String
    let plain: Bool

    var body: some View {
        HStack(spacing: 12) {
            Avatar(name: entry.name, id: entry.id, path: nil, size: 40, pictures: desk.pictures)
            VStack(alignment: .leading, spacing: 1) {
                Text(entry.name).onest(16, 600).foregroundStyle(Tone.text).lineLimit(1)
                Text(reason(entry)).onest(13).foregroundStyle(Tone.muted)
            }
            Spacer(minLength: 4)
            if let room = entry.channelId, entry.known { if !plain { button("Впустить") { desk.talking.enter(starId, room) } } } else { button("Решить") { desk.deciding = entry.id } }
        }
        .padding(.leading, 12).padding(.trailing, 8).padding(.vertical, 6).frame(minHeight: 60).background(Tone.surfaceHigh, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(entry.offSchedule ? Tone.eject : Tone.line, lineWidth: entry.offSchedule ? 2 : 1) }
    }

    private func button(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(title).onest(15, 600).foregroundStyle(Tone.onSelected).padding(.horizontal, 16).frame(minHeight: 44).background(Tone.selected, in: .capsule) }.buttonStyle(.plain).accessibilityLabel("\(title): \(entry.name)")
    }
}

/// В Комнате над кнопками: кто просится сюда или незнаком и «Следующий».
struct MeetingStrip: View {
    let desk: Desk
    let guide: GuideNow
    let here: String

    var body: some View {
        let asking = desk.talks.guide.asking(state: guide.state, roomId: here), next = guide.state.next.flatMap { $0.channelId == nil || $0.channelId == here ? nil : $0 }
        if !asking.isEmpty || next != nil {
            VStack(spacing: 8) {
                // Больше двух закрыли бы ученика; остальные покажутся следом.
                ForEach(asking.prefix(2), id: \.id) { Waiter(desk: desk, entry: $0, starId: guide.starId, plain: false) }
                if asking.count > 2 { Hint(text: "И ещё \(asking.count - 2) в Очереди") }
                if let next, let room = next.channelId { GreenButton(title: "Следующий: \(next.name)", busy: false) { desk.talking.enter(guide.starId, room) } }
            }
            .frame(maxWidth: 560).padding(.horizontal, 12).padding(.top, 8)
        }
    }
}

/// Кто пришёл и куда его. Прошлую переписку открываем только после переспроса, если человек назвался иначе: ошибка показала бы чужое.
struct DecideView: View {
    private enum Step { case who, pupils, rooms, place }
    private struct Asking { let text: String; let yes: String; let decision: QueueDecision }

    let desk: Desk
    let id: String
    @State private var step: Step?
    @State private var room: String?
    @State private var asking: Asking?
    @State private var doing = Doing()
    @Environment(\.dismiss) private var close

    var body: some View {
        Card(title: "Очередь") { if let guide = desk.guide, let entry = guide.state.queue.first(where: { $0.id == id }) { content(guide, entry) } else { Hint(text: "Этот человек больше не ждёт.", center: true) } }
            .presentationDetents([.medium, .large])
    }

    private func name(_ id: String?) -> String { desk.stars.star?.rooms.first { $0.channel.id == id }?.channel.name ?? "Комната" }

    private func decide(_ guide: GuideNow, _ entry: QueueEntry, _ decision: QueueDecision) {
        doing.run({ desk.talks.guide.decide(starId: guide.starId, entry: entry, decision: decision, done: $0) }) { (room: String) in
            close()
            desk.deciding = nil
            if !room.isEmpty { desk.talking.enter(guide.starId, room) }
        }
    }

    @ViewBuilder private func content(_ guide: GuideNow, _ entry: QueueEntry) -> some View {
        let first: Step = entry.channelId == nil ? .who : .place, step = step ?? first, room = room ?? entry.channelId, here = guide.here
        let alike = guide.pupils.filter { desk.talks.guide.alike(a: $0.person.name, b: entry.name) }, others = guide.pupils.filter { one in !alike.contains { $0.person.id == one.person.id } }
        // Архив не предлагаем: в нём чужая переписка.
        let rooms = guide.state.rooms.filter { !$0.people.isEmpty || $0.channelId == entry.channelId }
        Headline(text: step == .place ? "\(entry.name): в Комнату «\(name(room))»" : "Кто пришёл: «\(entry.name)»?")
        if let asking {
            Text(asking.text).onest(16).foregroundStyle(Tone.text)
            problem
            MainButton(title: asking.yes, busy: doing.busy) { decide(guide, entry, asking.decision) }
            SecondButton(title: "Назад") { self.asking = nil }.disabled(doing.busy)
        } else {
            Hint(text: "Пока вы не решили, \(entry.name) не видит ни людей, ни переписки.")
            switch step {
            case .who:
                ForEach(alike, id: \.person.id) { p in option("Это \(p.person.name)", "Откроется Комната «\(name(p.room.channelId))», а это устройство мы запомним") { decide(guide, entry, QueueDecision.Same(person: p.person)) } }
                if !others.isEmpty { option(alike.isEmpty ? "Это ученик из списка…" : "Это другой ученик…", "Выберите, кто это") { self.step = .pupils } }
                option("Новый ученик", "Появится отдельная Комната с пустой перепиской") { decide(guide, entry, desk.talks.guide.newcomer()) }
                if !rooms.isEmpty { option("Гость в чью-то Комнату", "Родитель, второй врач: на одну встречу или насовсем") { self.step = .rooms } }
            case .pupils:
                ForEach(others, id: \.person.id) { p in
                    let its = name(p.room.channelId)
                    option(p.person.name, its == p.person.name ? nil : "Комната «\(its)»") {
                        asking = Asking(text: "Человек назвался «\(entry.name)». Открыть ему Комнату «\(its)» как «\(p.person.name)»? \(p.person.history ? "Он увидит всю прошлую переписку, файлы и доску." : "Он увидит то же, что и с прежнего устройства.")", yes: "Да, это \(p.person.name)", decision: QueueDecision.Same(person: p.person))
                    }
                }
            case .rooms:
                ForEach(rooms, id: \.channelId) { r in option(name(r.channelId), r.channelId == here ? "Вы сейчас здесь" : nil) { self.room = r.channelId; self.step = .place } }
            case .place:
                if let room {
                    if here == room { option("Только на эту встречу", "Увидит лишь то, что будет в Комнате с этой минуты и до конца встречи") { decide(guide, entry, QueueDecision.Once(room: room)) } }
                    option("Добавить насовсем, с этого момента", "Прошлая переписка останется скрытой") { decide(guide, entry, QueueDecision.FromNow(room: room)) }
                    option("Добавить насовсем, со всей историей", "Увидит всё, что было в Комнате «\(name(room))»") {
                        asking = Asking(text: "Человек назвался «\(entry.name)». Открыть ему всю прошлую переписку, файлы и доску Комнаты «\(name(room))»?", yes: "Да, открыть", decision: QueueDecision.Everything(room: room))
                    }
                    option("Новая Комната на всех", "Личная переписка «\(name(room))» останется отдельно") { decide(guide, entry, QueueDecision.Together(room: room)) }
                    if here != room { Hint(text: "Вы сейчас не в этой Комнате: \(entry.name) останется в Очереди, пока вы туда не войдёте.") }
                }
            }
            problem
            if step != first { SecondButton(title: "Назад") { self.step = step == .place ? .rooms : .who }.disabled(doing.busy) } else {
                SecondButton(title: "Не впускать") { decide(guide, entry, desk.talks.guide.dismissal()) }.disabled(doing.busy)
                LinkButton(title: "Решу позже") { close() }
            }
        }
    }

    @ViewBuilder private var problem: some View { if let error = doing.error { Hint(text: error, color: Tone.danger) } }

    private func option(_ title: String, _ note: String?, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).onest(16, 600).foregroundStyle(Tone.text)
                if let note { Text(note).onest(13).foregroundStyle(Tone.muted) }
            }
            .multilineTextAlignment(.leading).padding(.horizontal, 16).padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: 56, alignment: .leading).background(Tone.surfaceHigh, in: .rect(cornerRadius: 18)).contentShape(.rect)
        }
        .buttonStyle(.plain).disabled(doing.busy)
    }
}

/// Комната ученика по нажатию в «Кабинете».
private struct PupilRoom: View {
    let desk: Desk
    let star: StarView
    let guide: GuideNow
    let room: OfficeRoom
    let onSetup: () -> Void
    @Environment(\.dismiss) private var close

    var body: some View {
        let id = room.channel.id, here = guide.here == id, waiting = guide.state.queue.first { $0.channelId == id && $0.known }
        let archive = guide.state.isArchive(channelId: id) && !guide.state.queue.contains { $0.channelId == id }
        Card(title: "Комната ученика") {
            HStack(spacing: 16) {
                Avatar(name: room.channel.name, id: id, path: nil, size: 56, pictures: desk.pictures)
                VStack(alignment: .leading, spacing: 2) {
                    Text(room.channel.name).onest(20, 600)
                    Text(here ? "Вы сейчас здесь" : archive ? "Архив, видите только вы" : plan(guide.state.room(channelId: id))).onest(14).foregroundStyle(here ? Tone.online : Tone.muted)
                }
                Spacer(minLength: 0)
            }
            if archive { Hint(text: "Чтобы открыть архив ученику, добавьте его в «Комната и устройства».") } else {
                MainButton(title: here ? "Вернуться в Комнату" : waiting.map { "Впустить: \($0.name)" } ?? "Войти в Комнату") { close(); desk.talking.enter(star.id, id) }
                if let other = guide.here, !here { Hint(text: "Сейчас вы в Комнате «\(star.rooms.first { $0.channel.id == other }?.channel.name ?? "")». Войдёте сюда, и та встреча закончится.") }
                else if guide.here == nil, waiting == nil { Hint(text: "Можно войти заранее и подождать: ученик войдёт к вам сразу.") }
            }
            SecondButton(title: room.unread > 0 ? "Чат Комнаты, новых: \(room.unread)" : "Чат Комнаты") { close(); desk.spot = Spot(star: star.id, channel: id) }
            if !archive { SecondButton(title: "Расписание") { close(); desk.spot = .calendar(star.id, id) } }
            SecondButton(title: "Комната и устройства", action: onSetup)
        }
        .presentationDetents([.medium, .large])
    }
}

/// Ссылка одна на всех и постоянная.
private struct GuideLinkView: View {
    let desk: Desk
    let guide: GuideNow
    @State private var sure = false
    @State private var doing = Doing()

    var body: some View {
        Card(title: "Ссылка для учеников") {
            if let link = guide.link { VisitLink(link: link) }
            Hint(text: "Она одна на всех и постоянная: её можно разослать или напечатать на визитке. В первый раз человек называет имя и ждёт в Очереди, а вы отмечаете, кто это. Дальше мы узнаём его устройство сами.")
            Hint(text: "Сама ссылка ничего не открывает: чужой сможет только постучаться.")
            if let error = doing.error { Hint(text: error, color: Tone.danger) }
            LinkButton(title: "Заменить ссылку") { sure = true }.disabled(doing.busy)
        }
        .alert("Заменить ссылку?", isPresented: $sure) {
            Button("Заменить", role: .destructive) { doing.run({ desk.talks.guide.replaceLink(starId: guide.starId, done: $0) }) { (_: KotlinUnit) in } }
            Button("Отмена", role: .cancel) {}
        } message: { Text("Старая перестанет открываться, новую придётся разослать всем. Знакомые устройства мы узнаем и по новой.") }
    }
}

private struct VisitLink: View {
    let link: String
    @State private var copied = false

    var body: some View {
        Text(link).onest(15).foregroundStyle(Tone.text).textSelection(.enabled).padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Tone.surfaceHigh, in: .rect(cornerRadius: 18))
        ShareLink(item: link) { Text("Отправить").onest(16, 600).foregroundStyle(.white).frame(maxWidth: .infinity, minHeight: 56).background(Tone.button, in: .rect(cornerRadius: 28)) }
        SecondButton(title: copied ? "Скопировано" : "Скопировать") { UIPasteboard.general.string = link; copied = true }
    }
}

private struct NewPupilView: View {
    let desk: Desk
    let guide: GuideNow
    @State private var text = ""
    @State private var made: [String] = []
    @State private var doing = Doing()
    @Environment(\.dismiss) private var close

    var body: some View {
        let names = desk.talks.guide.names(text: text)
        if made.isEmpty {
            FormCard(title: "Новый ученик или семья", button: "Создать Комнату", ready: !names.isEmpty, doing: doing) {
                doing.run({ desk.talks.guide.add(starId: guide.starId, names: names, done: $0) }) { (room: GuideRoom) in made = room.people.map(\.name) }
            } content: {
                Field(label: "Кто будет в Комнате") { TextField("", text: $text, prompt: Text("Например: Соня, Ирина")).textInputAutocapitalization(.words).accessibilityIdentifier("pupils") }
                Hint(text: "Несколько человек пишите через запятую: у них будет общая Комната.")
            }
        } else {
            FormCard(title: "Комната готова", button: "Готово", ready: true, doing: doing) { close() } content: {
                Hint(text: "Отправьте ссылку: она одна на всех ваших учеников, регистрация не нужна. Когда в Очереди появится \(made.joined(separator: " или ")), отметьте, кто это. Дальше мы узнаем устройство сами.")
                if let link = guide.link { VisitLink(link: link) }
            }
        }
    }
}

/// «Комната и устройства»: кто в ней свой и откуда приходит.
private struct PupilSetup: View {
    private enum Sure { case unlink(GuideDevice, GuidePerson), remove(GuidePerson), show(String), delete }

    let desk: Desk
    let star: StarView
    let guide: GuideNow
    let room: OfficeRoom
    @State private var adding = ""
    @State private var history = false
    @State private var title = ""
    /// Кого переименовываем.
    @State private var naming: GuidePerson?
    @State private var name = ""
    @State private var sure: Sure?
    @State private var doing = Doing()
    @Environment(\.dismiss) private var close

    var body: some View {
        let id = room.channel.id, people = guide.state.room(channelId: id)?.people ?? [], api = desk.talks.guide
        Card(title: room.channel.name) {
            VStack(alignment: .leading, spacing: 14) {
                if let error = doing.error { Hint(text: error, color: Tone.danger) }
                if people.isEmpty { Hint(text: "Это архив: его видите только вы. Добавьте человека, и он сможет сюда приходить.") }
                ForEach(people, id: \.id) { person($0) }
                FormLabel(text: "Добавить человека")
                Field(label: "Имя") { TextField("", text: $adding).textInputAutocapitalization(.words) }
                SwitchRow(title: "Показать и прошлую переписку", on: $history)
                SecondButton(title: "Добавить") {
                    // Архив: здесь могли писать все прежние ученики сразу.
                    if history, people.isEmpty { sure = .show(trimmed(adding)) } else { add() }
                }
                .disabled(doing.busy || trimmed(adding).isEmpty)
                FormLabel(text: "Название Комнаты")
                Field(label: "Название") { TextField("", text: $title) }
                SecondButton(title: "Переименовать") { doing.run({ api.renameRoom(room: room.channel, starId: star.id, name: trimmed(title), done: $0) }) { (_: KotlinUnit) in } }.disabled(doing.busy || trimmed(title).isEmpty || trimmed(title) == room.channel.name)
                Button { sure = .delete } label: { Text("Удалить Комнату").onest(15, 600).foregroundStyle(Tone.danger).frame(maxWidth: .infinity, minHeight: 48) }.buttonStyle(.plain).disabled(doing.busy)
            }
        }
        .onAppear { title = room.channel.name }
        .alert("Как зовут?", isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } }), presenting: naming) { who in
            TextField("Имя", text: $name)
            Button("Сохранить") { if !trimmed(name).isEmpty { doing.run({ api.rename(starId: star.id, person: who, name: trimmed(name), done: $0) }) { (_: KotlinUnit) in } } }
            Button("Отмена", role: .cancel) {}
        }
        .alert(question.title, isPresented: Binding(get: { sure != nil }, set: { if !$0 { sure = nil } })) {
            Button(question.yes, role: .destructive, action: agree)
            Button("Отмена", role: .cancel) {}
        } message: { Text(question.text) }
    }

    private func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespaces) }

    private func add() {
        doing.run({ desk.talks.guide.addPerson(starId: star.id, roomId: room.channel.id, name: trimmed(adding), history: history, done: $0) }) { (_: KotlinUnit) in adding = ""; history = false }
    }

    private func person(_ p: GuidePerson) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(p.name).onest(18, 600).foregroundStyle(Tone.text)
            Hint(text: (p.devices.isEmpty ? "По ссылке ещё не приходили, " : "") + (p.history ? "видит всю историю" : "видит то, что было после добавления"))
            ForEach(p.devices, id: \.id) { d in
                HStack(spacing: 8) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(d.label + (d.account ? ", аккаунт Quazar" : "")).onest(15).foregroundStyle(Tone.text)
                        Hint(text: "Представились: «\(d.guestName)», \(Dates.brief(d.since))")
                    }
                    small("Отвязать") { sure = .unlink(d, p) }
                }
                .padding(.top, 6)
            }
            HStack(spacing: 20) { small("Изменить имя") { name = p.name; naming = p }; small("Убрать") { sure = .remove(p) } }
        }
        .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 4).frame(maxWidth: .infinity, alignment: .leading).background(Tone.surface, in: .rect(cornerRadius: 24))
    }

    private func small(_ title: String, _ action: @escaping () -> Void) -> some View { Button(title, action: action).onest(15).foregroundStyle(Tone.accentText).frame(minHeight: 44).buttonStyle(.plain).disabled(doing.busy) }

    private var question: (title: String, text: String, yes: String) {
        switch sure {
        case let .unlink(_, p): ("Отвязать устройство?", "Оно сразу перестанет видеть Комнату, а в следующий раз \(p.name) снова попадёт в Очередь.", "Отвязать")
        case let .remove(p): ("Закрыть Комнату для \(p.name)?", "Сообщения останутся, но \(p.name) их больше не увидит.", "Закрыть")
        case let .show(who): ("Показать всю переписку?", "\(who) увидит всё, что писали в «\(room.channel.name)», в том числе другие люди.", "Показать")
        case .delete: ("Удалить Комнату?", "Вместе с ней удалятся переписка, файлы и доска. Вернуть их нельзя.", "Удалить")
        case nil: ("", "", "")
        }
    }

    private func agree() {
        let api = desk.talks.guide
        switch sure {
        case let .unlink(d, _): doing.run({ api.unlink(starId: star.id, device: d, done: $0) }) { (_: KotlinUnit) in }
        case let .remove(p): doing.run({ api.remove(starId: star.id, roomId: room.channel.id, person: p, done: $0) }) { (_: KotlinUnit) in }
        case .show: add()
        case .delete: doing.run({ api.deleteRoom(room: room.channel, starId: star.id, done: $0) }) { (_: KotlinUnit) in close() }
        case nil: break
        }
    }
}
