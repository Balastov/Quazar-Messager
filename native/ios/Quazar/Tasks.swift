import QuazarCore
import SwiftUI

private let statuses = [("open", "Открыта"), ("in_progress", "В работе"), ("done", "Готово")]

private func statusName(_ task: StarTask) -> String { statuses.first { $0.0 == task.status }?.1 ?? task.status }
private func assignee(_ task: StarTask, _ star: StarView) -> String { task.assigneeId == nil ? "Без исполнителя" : star.nameOf(userId: task.assigneeId) }
private func due(_ task: StarTask) -> String? { task.dueOn.flatMap(Dates.plain).map { Calendar.current.isDateInToday($0) ? "до сегодня" : "до \(Dates.full($0))" } }

/// Открытая задача поверх списка.
private struct Opened: Hashable { let id: String }

/// Задачи рабочей Звезды.
struct TasksView: View {
    let desk: Desk
    let starId: String
    @State private var mine = false
    @State private var tasks: [StarTask]?
    @State private var more = false
    @State private var loading = false
    @State private var error: String?
    /// Ответ на прежний вопрос уже не нужен.
    @State private var asked = 0
    @State private var watch: Watch?
    @State private var opened: Opened?
    @State private var adding = false

    private var star: StarView? { desk.stars.star.flatMap { $0.id == starId ? $0 : nil } }

    var body: some View {
        ScrollView {
            if let star {
                VStack(alignment: .leading, spacing: 10) {
                    Options(all: [("Все", false), ("Назначены мне", true)], chosen: $mine)
                    if let error { Hint(text: error, color: Tone.danger) }
                    if let tasks {
                        if tasks.isEmpty { Hint(text: mine ? "Вам пока ничего не назначено." : "Задач пока нет. Создать первую можно кнопкой «+» вверху.", center: true).padding(32) }
                        LazyVStack(spacing: 8) {
                            ForEach(tasks, id: \.id) { task in
                                Button { opened = Opened(id: task.id) } label: { TaskRow(task: task, star: star) }.buttonStyle(.plain).accessibilityIdentifier("task-\(task.title)")
                            }
                            if more { SecondButton(title: "Показать ещё") { load(after: tasks.last) }.disabled(loading) }
                        }
                    } else if error == nil { ProgressView().controlSize(.large).frame(maxWidth: .infinity).padding(40) }
                }
                .frame(maxWidth: 720).padding(16).frame(maxWidth: .infinity)
            }
        }
        .background(Sky()).navigationTitle("Задачи").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { if star?.settled == true { Button("Новая задача", systemImage: "plus") { adding = true } } } }
        .navigationDestination(item: $opened) { TaskScreen(desk: desk, starId: starId, id: $0.id) }
        .sheet(isPresented: $adding) { if let star { TaskForm(desk: desk, star: star, before: nil) { _ in load(after: nil) } } }
        .task { if watch == nil { watch = desk.talks.stars.watchTasks(starId: starId) { MainActor.assumeIsolated { load(after: nil) } } } }
        .onDisappear { if opened == nil { watch?.stop(); watch = nil } }
        .onChange(of: mine) { tasks = nil; load(after: nil) }
    }

    private func load(after last: StarTask?) {
        asked += 1
        let question = asked
        loading = true
        desk.talks.stars.tasks(starId: starId, mine: mine, after: last) { page, problem in
            MainActor.assumeIsolated {
                guard question == asked else { return }
                loading = false
                error = page == nil ? problem ?? "Задачи не загрузились" : nil
                guard let page else { return }
                tasks = last == nil ? page.items : (tasks ?? []) + page.items
                more = page.more
            }
        }
    }
}

private struct TaskRow: View {
    let task: StarTask
    let star: StarView

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(task.title).onest(16, 600).foregroundStyle(Tone.text).lineLimit(3).multilineTextAlignment(.leading)
            Text([assignee(task, star), due(task)].compactMap { $0 }.joined(separator: ", ")).onest(14).foregroundStyle(Tone.muted)
            HStack(spacing: 6) {
                Text(statusName(task)).onest(14, 500).foregroundStyle(task.status == "done" ? Tone.online : Tone.accentText)
                Spacer(minLength: 4)
                let spent = task.spentMinutes > 0 ? TaskClock.shared.spentText(minutes: task.spentMinutes) : nil
                let estimate = task.estimateHours.map { TaskClock.shared.estimateText(hours: $0.int32Value) }
                if spent != nil || estimate != nil {
                    Image(systemName: "clock").font(.system(size: 13)).accessibilityLabel("Время")
                    Text([spent, estimate].compactMap { $0 }.joined(separator: " из ")).onest(14)
                }
            }
            .foregroundStyle(Tone.muted)
        }
        .padding(.horizontal, 16).padding(.vertical, 12).frame(maxWidth: .infinity, alignment: .leading)
        .background(Tone.surface, in: .rect(cornerRadius: 20)).overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(Tone.line) }.contentShape(.rect)
    }
}

/// Два числа рядом: дни и часы или часы и минуты.
private struct TwoNumbers: View {
    let first: String
    let second: String
    let length: Int
    @Binding var big: String
    @Binding var small: String

    var body: some View {
        HStack(spacing: 10) {
            number(first, $big, length)
            number(second, $small, 2)
        }
    }

    private func number(_ label: String, _ value: Binding<String>, _ length: Int) -> some View {
        Field(label: label) {
            TextField("", text: Binding { value.wrappedValue } set: { value.wrappedValue = TaskClock.shared.digits(value: $0, length: Int32(length)) }).onest(16).keyboardType(.numberPad).accessibilityIdentifier(label)
        }
    }
}

private struct TaskScreen: View {
    let desk: Desk
    let starId: String
    let id: String
    @State private var page: TaskView?
    @State private var error: String?
    @State private var watch: Watch?
    @State private var editing = false
    @State private var doing = Doing()
    @State private var days = ""
    @State private var hours = ""
    @State private var logHours = ""
    @State private var logMinutes = ""
    @State private var comment = ""
    /// Меняется после удачной записи: повтор после обрыва связи не спишет время дважды.
    @State private var request = UUID().uuidString.lowercased()
    @State private var doomed: TaskTime?

    private var star: StarView? { desk.stars.star.flatMap { $0.id == starId ? $0 : nil } }
    private var me: String { desk.talks.me.id }

    var body: some View {
        ScrollView {
            if let star, let page { content(star, page).frame(maxWidth: 720).padding(20).frame(maxWidth: .infinity) }
            else if let error { Hint(text: error, center: true).padding(40) } else { ProgressView().controlSize(.large).padding(40).frame(maxWidth: .infinity) }
        }
        .scrollDismissesKeyboard(.interactively).background(Sky()).navigationTitle("Задача").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { if let star, let page, manages(star, page.task) { Button("Изменить задачу", systemImage: "pencil") { editing = true } } } }
        .sheet(isPresented: $editing) { if let star, let page { TaskForm(desk: desk, star: star, before: page.task) { _ in load() } } }
        .confirmationDialog("Удалить запись о времени?", isPresented: Binding { doomed != nil } set: { if !$0 { doomed = nil } }, titleVisibility: .visible) {
            Button("Удалить", role: .destructive) { if let task = page?.task, let entry = doomed { doing.run { desk.talks.stars.deleteTime(task: task, entry: entry, done: $0) } then: { (_: KotlinUnit) in load() } } }
        }
        .task { if watch == nil { watch = desk.talks.stars.watchTasks(starId: starId) { MainActor.assumeIsolated { load() } } } }
        .onDisappear { watch?.stop(); watch = nil }
    }

    /// Кому что можно, как на сайте; последнее слово за сервером.
    private func manages(_ star: StarView, _ task: StarTask) -> Bool { star.settled && (star.isAdmin || task.createdBy == me) }

    private func load() {
        desk.talks.stars.task(starId: starId, id: id) { found, problem in
            MainActor.assumeIsolated {
                error = found == nil ? problem ?? "Задача не загрузилась" : nil
                if let found { show(found.task, time: found.time) }
            }
        }
    }

    private func show(_ task: StarTask, time: [TaskTime]?) {
        if page == nil || page?.task.estimateHours != task.estimateHours { let now = TaskClock.shared.fields(hours: task.estimateHours); days = now.first as String? ?? ""; hours = now.second as String? ?? "" }
        page = TaskView(task: task, time: time ?? page?.time ?? [])
    }

    @ViewBuilder private func content(_ star: StarView, _ page: TaskView) -> some View {
        let task = page.task, editable = manages(star, task) || star.settled && task.assigneeId == me
        let place = star.satellites.first { $0.channel.id == task.channelId }.map { "Спутник «\($0.channel.name)»" }
        VStack(alignment: .leading, spacing: 12) {
            Text(task.title).onest(20, 600).foregroundStyle(Tone.text).accessibilityAddTraits(.isHeader)
            Hint(text: [assignee(task, star), due(task), place].compactMap { $0 }.joined(separator: ", "))
            if let problem = doing.error ?? error { Hint(text: problem, color: Tone.danger) }
            if editable {
                Options(all: statuses.map { ($0.1, $0.0) }, chosen: Binding { task.status } set: { now in
                    if now != task.status { doing.run { desk.talks.stars.setStatus(task: task, status: now, done: $0) } then: { (fresh: StarTask) in show(fresh, time: nil) } }
                })
                estimate(task)
            } else { Text(statusName(task)).onest(16, 500).foregroundStyle(task.status == "done" ? Tone.online : Tone.accentText) }
            spent(star, page)
            if star.settled { log(task) }
            ForEach(page.time, id: \.id) { entry in row(star, entry) }
        }
    }

    @ViewBuilder private func estimate(_ task: StarTask) -> some View {
        let typed = TaskClock.shared.estimate(days: days, hours: hours)
        FormLabel(text: "Оценка")
        TwoNumbers(first: "Дни", second: "Часы", length: 3, big: $days, small: $hours)
        if let typed, typed.int32Value > TaskClock.shared.MAX_ESTIMATE { Hint(text: "Не больше 999 дней", color: Tone.danger) }
        else if typed != task.estimateHours {
            SecondButton(title: typed == nil ? "Убрать оценку" : "Сохранить оценку") { doing.run { desk.talks.stars.setEstimate(task: task, hours: typed, done: $0) } then: { (fresh: StarTask) in show(fresh, time: nil) } }.disabled(doing.busy)
        } else { Hint(text: "Достаточно одного поля. День — 8 часов.") }
    }

    private func spent(_ star: StarView, _ page: TaskView) -> some View {
        let clock = TaskClock.shared, spent = page.time.reduce(Int32(0)) { $0 + $1.minutes }, hours = page.task.estimateHours?.int32Value ?? 0, estimate = hours * 60
        let over = estimate > 0 && spent > estimate
        return VStack(alignment: .leading, spacing: 8) {
            Text("Списано \(clock.spentText(minutes: spent))").onest(17, 600).foregroundStyle(Tone.text)
            if estimate > 0 {
                Hint(text: over ? "На \(clock.spentText(minutes: spent - estimate)) больше оценки в \(clock.estimateText(hours: hours))" : "Из \(clock.estimateText(hours: hours))")
                GeometryReader { box in
                    Capsule().fill(Tone.surfaceHigh)
                    Capsule().fill(over ? Tone.eject : Tone.online).frame(width: box.size.width * min(1, CGFloat(spent) / CGFloat(estimate)))
                }
                .frame(height: 6).accessibilityHidden(true)
            }
            if page.people.count > 1 {
                ForEach(Array(page.people.enumerated()), id: \.offset) { _, share in
                    HStack { Text(star.nameOf(userId: share.userId)); Spacer(); Text(clock.spentText(minutes: share.minutes)) }.onest(14).foregroundStyle(Tone.muted)
                }
            }
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Tone.surface, in: .rect(cornerRadius: 20)).overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(Tone.line) }
    }

    @ViewBuilder private func log(_ task: StarTask) -> some View {
        let total = TaskClock.shared.minutes(hours: logHours, minutes: logMinutes), most = TaskClock.shared.MAX_ENTRY
        let blank = comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        FormLabel(text: "Списать время")
        HStack(spacing: 10) { TwoNumbers(first: "Часов", second: "Минут", length: 2, big: $logHours, small: $logMinutes) }
        Field(label: "Что сделано") { TextField("", text: $comment, axis: .vertical).lineLimit(1...4).onest(16).onChange(of: comment) { _, now in if now.count > 500 { comment = String(now.prefix(500)) } }.accessibilityIdentifier("comment") }
        if total > 0 && blank { Hint(text: "Комментарий обязателен: напишите, на что ушло время.") }
        if total > most { Hint(text: "Одной записью можно списать до 99 часов 59 минут", color: Tone.danger) }
        MainButton(title: "Списать", busy: doing.busy) {
            doing.run { desk.talks.stars.logTime(task: task, request: request, minutes: total, comment: comment, done: $0) } then: { (_: KotlinUnit) in
                request = UUID().uuidString.lowercased()
                logHours = ""; logMinutes = ""; comment = ""
                load()
            }
        }
        .disabled(total <= 0 || total > most || blank)
    }

    private func row(_ star: StarView, _ entry: TaskTime) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 8) {
                Text(star.nameOf(userId: entry.userId)).onest(15, 600).foregroundStyle(Tone.text).lineLimit(1)
                Spacer(minLength: 4)
                Text(TaskClock.shared.spentText(minutes: entry.minutes)).onest(15, 600).foregroundStyle(Tone.online)
                if entry.userId == me && star.settled { Button("Удалить запись", systemImage: "trash") { doomed = entry }.labelStyle(.iconOnly).foregroundStyle(Tone.muted).frame(width: 40, height: 40) }
            }
            Text("\(Dates.day(entry.createdAt)), \(Dates.time(entry.createdAt))").onest(13).foregroundStyle(Tone.muted)
            Text(entry.comment).onest(15).foregroundStyle(Tone.text)
        }
        .padding(.vertical, 4)
    }
}

/// Новая задача или правка: before — какой она была.
struct TaskForm: View {
    let desk: Desk
    let star: StarView
    let before: StarTask?
    let onDone: (StarTask) -> Void
    @State private var title = ""
    @State private var person: String?
    @State private var due: Date?
    @State private var days = ""
    @State private var hours = ""
    @State private var satellite: String?
    @State private var request = UUID().uuidString.lowercased()
    @State private var doing = Doing()
    @State private var filled = false
    @Environment(\.dismiss) private var close

    var body: some View {
        let estimate = TaskClock.shared.estimate(days: days, hours: hours)
        let long = (estimate?.int32Value ?? 0) > TaskClock.shared.MAX_ESTIMATE
        FormCard(title: before == nil ? "Новая задача" : "Изменить задачу", button: before == nil ? "Создать задачу" : "Сохранить", ready: !title.trimmingCharacters(in: .whitespaces).isEmpty && !long, doing: doing) {
            let draft = TaskDraft(title: title, assigneeId: person, dueOn: due.map(Dates.plain), estimateHours: estimate, channelId: satellite)
            doing.run { if let before { desk.talks.stars.editTask(before: before, draft: draft, done: $0) } else { desk.talks.stars.createTask(starId: star.id, request: request, draft: draft, done: $0) } } then: { (task: StarTask) in onDone(task); close() }
        } content: {
            Field(label: "Название") { TextField("", text: $title, axis: .vertical).lineLimit(1...3).onest(16).onChange(of: title) { _, now in if now.count > 160 { title = String(now.prefix(160)) } }.accessibilityIdentifier("title") }
            Choice(label: "Исполнитель", none: "Без исполнителя", all: star.members.map { ($0.user.id, $0.user.title) }, chosen: $person)
            SwitchRow(title: "Срок", on: Binding { due != nil } set: { due = $0 ? due ?? .now : nil })
            if due != nil { DatePicker("День", selection: Binding { due ?? .now } set: { due = $0 }, displayedComponents: .date).onest(16).environment(\.locale, Locale(identifier: "ru_RU")).tint(Tone.accent) }
            FormLabel(text: "Оценка")
            TwoNumbers(first: "Дни", second: "Часы", length: 3, big: $days, small: $hours)
            if long { Hint(text: "Не больше 999 дней", color: Tone.danger) } else { Hint(text: "Достаточно одного поля. День — 8 часов.") }
            // Спутник выбирают только у новой.
            if before == nil && !star.taskSatellites.isEmpty { Choice(label: "Спутник", none: "Без Спутника", all: star.taskSatellites.map { ($0.id, $0.name) }, chosen: $satellite) }
        }
        .onAppear {
            guard !filled, let task = before else { return }
            filled = true
            let now = TaskClock.shared.fields(hours: task.estimateHours)
            title = task.title; person = task.assigneeId; due = task.dueOn.flatMap(Dates.plain); satellite = task.channelId
            days = now.first as String? ?? ""; hours = now.second as String? ?? ""
        }
    }
}

/// Выбор одного из многих в выпадающем списке.
struct Choice: View {
    let label: String
    let none: String
    let all: [(String, String)]
    @Binding var chosen: String?

    var body: some View {
        Menu {
            Picker(label, selection: $chosen) {
                Text(none).tag(String?.none)
                ForEach(all, id: \.0) { Text($0.1).tag(Optional($0.0)) }
            }
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(label).onest(12).foregroundStyle(Tone.muted)
                    Text(all.first { $0.0 == chosen }?.1 ?? none).onest(16).foregroundStyle(Tone.text).lineLimit(1)
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 13)).foregroundStyle(Tone.muted)
            }
            .padding(.horizontal, 16).frame(maxWidth: .infinity, minHeight: 60).background(Tone.surface, in: .rect(cornerRadius: 18)).overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(Tone.line) }.contentShape(.rect)
        }
        .accessibilityLabel("\(label): \(all.first { $0.0 == chosen }?.1 ?? none)")
    }
}
