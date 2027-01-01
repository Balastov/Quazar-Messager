import QuazarCore
import SwiftUI

/// Звездочёт: вопросы о жизни Звезды и ответы по её данным.
struct GazerView: View {
    let desk: Desk
    let starId: String
    @State private var items: [Insight]?
    @State private var draft = ""
    /// Вопрос, на который ещё ждём ответа.
    @State private var asked: String?
    @State private var rewriting: String?
    @State private var failed: String?
    @State private var doing = Doing()
    @State private var clearing = false
    @State private var watch: Watch?
    @FocusState private var typing: Bool

    private var star: StarView? { desk.stars.star.flatMap { $0.id == starId ? $0 : nil } }

    var body: some View {
        ScrollViewReader { page in
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if let items {
                        if items.isEmpty, asked == nil { welcome }
                        ForEach(items, id: \.exchange.id) { item in
                            VStack(alignment: .leading, spacing: 10) {
                                question(item.exchange.question)
                                if rewriting == item.exchange.id { Pondering() } else { answer(item) }
                            }
                            .id(item.exchange.id)
                        }
                    } else if failed == nil, asked == nil { ProgressView().controlSize(.large).frame(maxWidth: .infinity).padding(40) }
                    if let asked { VStack(alignment: .leading, spacing: 10) { question(asked); Pondering() }.id("asked") }
                }
                .frame(maxWidth: 720).padding(16).frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            // Новый вопрос и новый ответ — в начало экрана: длинный ответ читают сверху.
            .onChange(of: asked) { _, now in if now != nil { withAnimation { page.scrollTo("asked", anchor: .top) } } }
            .onChange(of: items?.last?.exchange.id) { _, now in if let now { page.scrollTo(now, anchor: .top) } }
        }
        .background(Sky()).navigationTitle("Звездочёт").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { if items?.isEmpty == false { Button("Очистить историю", systemImage: "trash") { clearing = true }.tint(Tone.muted).disabled(doing.busy) } } }
        .alert("Очистить историю?", isPresented: $clearing) {
            Button("Очистить", role: .destructive) { doing.run({ desk.talks.gazer.clear(starId: starId, done: $0) }) { (_: KotlinUnit) in items = [] } }
            Button("Отмена", role: .cancel) {}
        } message: { Text("Она сотрётся на всех ваших устройствах.") }
        .safeAreaInset(edge: .bottom, spacing: 0) { composer }
        .onAppear { if watch == nil { watch = desk.talks.gazer.watch(starId: starId) { MainActor.assumeIsolated { load() } } } }
        .onDisappear { watch?.stop(); watch = nil }
        .onChange(of: doing.error) { _, now in if now != nil { if draft.isEmpty, let asked { draft = asked }; asked = nil; rewriting = nil } }
    }

    private func load() {
        desk.talks.gazer.history(starId: starId) { now, why in
            MainActor.assumeIsolated {
                guard let now else { failed = why ?? "История не загрузилась"; return }
                // Событие о готовом ответе обгоняет сам ответ: второй раз тот же вопрос не показываем.
                if let last = now.last, last.exchange.question == asked, items?.contains(where: { $0.exchange.id == last.exchange.id }) != true { asked = nil }
                items = now
                failed = nil
            }
        }
    }

    private func ask(_ text: String) {
        let question = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !doing.busy, question.count >= 2 else { return }
        asked = question
        draft = ""
        typing = false
        doing.run({ desk.talks.gazer.ask(starId: starId, question: question, done: $0) }) { (now: [Insight]) in items = now; asked = nil }
    }

    private func rewrite(_ id: String, _ how: Rewrite) {
        rewriting = id
        doing.run({ desk.talks.gazer.rewrite(starId: starId, id: id, how: how, done: $0) }) { (now: [Insight]) in items = now; rewriting = nil }
    }

    /// Посещения Комнат видят только владелец и админы: остальным такой вопрос не предлагаем. Вопросы те же, что на сайте (stargazer.ts).
    private var welcome: some View {
        VStack(spacing: 10) {
            Image(systemName: "sparkles").font(.system(size: 46)).foregroundStyle(Tone.accentText).padding(.top, 12)
            Text("Спросите о жизни Звезды").onest(20, 600).foregroundStyle(Tone.text)
            Hint(text: "Звездочёт ищет в чатах, расшифровках и итогах встреч «\(star?.name ?? "")» — только в том, что открыто вам.", center: true).padding(.bottom, 8)
            ForEach([star?.isAdmin == true ? "Кто вчера посещал «Переговорную»?" : "Что обсуждали в чатах на этой неделе?", "Какие записи встреч появились за неделю?", "Дай итоги последней встречи и состав участников", "Сколько пользователей присоединились к Звезде за 30 дней?"], id: \.self) { text in
                SecondButton(title: text) { ask(text) }.disabled(doing.busy)
            }
        }
    }

    private func question(_ text: String) -> some View {
        Text(text).onest(16).foregroundStyle(Tone.outgoingText).padding(.horizontal, 14).padding(.vertical, 10).background(Tone.outgoing, in: .rect(cornerRadius: 20)).frame(maxWidth: 420, alignment: .trailing).frame(maxWidth: .infinity, alignment: .trailing)
    }

    private func answer(_ item: Insight) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            MarkupText(blocks: item.answer, ink: Tone.text, quiet: Tone.muted).textSelection(.enabled)
            ForEach(Array(item.exchange.result.cards.enumerated()), id: \.offset) { at, card in DataCard(card: card, decisions: item.decisions[KotlinInt(int: Int32(at))] ?? [], open: { open($0, $1, nil) }) }
            ForEach(item.exchange.result.sources, id: \.number) { source in
                Button { if let id = source.messageId { open(source.channelId, id, source.threadId) } } label: {
                    HStack(spacing: 10) {
                        Text("\(source.number)").onest(14, 700).foregroundStyle(Tone.accentText)
                        Text("\(source.kind == "transcript" ? "Расшифровка" : source.kind == "recap" ? "Итоги" : "Сообщение"), \(source.title)").onest(14).foregroundStyle(Tone.text).lineLimit(2).multilineTextAlignment(.leading)
                        Spacer(minLength: 4)
                        if let date = source.date { Text(Dates.brief(date)).onest(13).foregroundStyle(Tone.muted) }
                    }
                    .padding(.horizontal, 14).padding(.vertical, 8).frame(minHeight: 46).background(Tone.surface, in: .rect(cornerRadius: 14)).contentShape(.rect)
                }
                .buttonStyle(.plain).disabled(source.messageId == nil)
            }
            Menu("Ответить иначе") {
                Button("Ещё раз") { rewrite(item.exchange.id, .again) }
                Button("Подробнее") { rewrite(item.exchange.id, .longer) }
                Button("Короче") { rewrite(item.exchange.id, .shorter) }
            }
            .onest(15).foregroundStyle(Tone.accentText).frame(minHeight: 44).disabled(doing.busy)
        }
    }

    private func open(_ channel: String, _ message: String, _ root: String?) {
        let spot = Spot(star: starId, channel: channel), branch = root.map { Spot(star: starId, channel: channel, root: $0) }
        desk.spot = spot
        if let branch { desk.chat(branch).expect(message); desk.branch = branch } else { desk.chat(spot).reach(message) }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let error = doing.error ?? failed { Hint(text: error, color: Tone.danger).padding(.horizontal, 8) }
            HStack(alignment: .bottom, spacing: 8) {
                TextField("Вопрос о Звезде", text: $draft, axis: .vertical).lineLimit(1...6).focused($typing).onest(16).foregroundStyle(Tone.text).padding(.horizontal, 18).padding(.vertical, 14).background(Tone.surfaceHigh, in: .rect(cornerRadius: 26)).accessibilityIdentifier("gazer-question")
                Button { ask(draft) } label: { Image(systemName: "arrow.up").font(.system(size: 20, weight: .semibold)).foregroundStyle(.white).frame(width: 50, height: 50).background(Tone.button, in: .circle) }
                    .buttonStyle(.plain).disabled(doing.busy || draft.trimmingCharacters(in: .whitespacesAndNewlines).count < 2).accessibilityLabel("Спросить")
            }
            Text("Ответ видите только вы. Вопрос и найденные данные уходят облачной модели.").onest(12).foregroundStyle(Tone.muted).padding(.horizontal, 12)
        }
        .frame(maxWidth: 720).padding(.horizontal, 12).padding(.vertical, 8).frame(maxWidth: .infinity).background(Tone.background.opacity(0.92))
        .onChange(of: draft) { _, now in if now.count > 1000 { draft = String(now.prefix(1000)) } }
    }
}

/// Модель сначала строит план, потом смотрит данные и пишет ответ: подписи по времени, как на сайте.
private struct Pondering: View {
    @State private var since = Date.now

    var body: some View {
        TimelineView(.periodic(from: since, by: 1)) { at in
            let seconds = at.date.timeIntervalSince(since)
            HStack(spacing: 10) { ProgressView().tint(Tone.accent); Text(seconds < 3 ? "Разбираю вопрос…" : seconds < 9 ? "Смотрю данные Звезды…" : "Собираю ответ…").onest(14).foregroundStyle(Tone.muted) }
        }
    }
}

/// Точные данные под ответом.
private struct DataCard: View {
    let card: StargazerCard
    let decisions: [any TextBlock]
    let open: (String, String) -> Void

    var body: some View {
        switch card.type {
        case "visits":
            frame(card.room ?? "", period) {
                if card.people.isEmpty { Hint(text: "Никто не заходил.") }
                ForEach(Array(card.people.enumerated()), id: \.offset) { _, who in
                    line(who.name, [who.rooms.joined(separator: ", "), moment(who.firstAt).map { "с \($0)" }, who.now ? "сейчас в Комнате" : moment(who.lastAt).map { "по \($0)" }, "\(who.visits) \(plural(Int(who.visits), "визит", "визита", "визитов"))", lasted(who.minutes)])
                }
            }
        case "recordings":
            frame("\(card.items.count)\(card.more ? "+" : "") \(plural(card.items.count, "запись", "записи", "записей"))", period) {
                if card.items.isEmpty { Hint(text: "Записей за этот период нет.") }
                ForEach(Array(card.items.enumerated()), id: \.offset) { _, item in
                    line(item.title, [item.room, moment(item.startedAt), item.minutes.map { lasted($0.int32Value) }, item.participants.isEmpty ? nil : "\(item.participants.count) \(plural(item.participants.count, "участник", "участника", "участников"))"], chat(item.channelId, item.messageId))
                }
            }
        case "meeting":
            frame(card.title, join([card.room, moment(card.startedAt), card.minutes.map { lasted($0.int32Value) }])) {
                if !card.participants.isEmpty { line(card.participantsFrom == "booking" ? "Приглашены" : "Участники", [card.participants.joined(separator: ", ")]) }
                if let recap = card.recap {
                    if !decisions.isEmpty { MarkupText(blocks: decisions, ink: Tone.text, quiet: Tone.muted) }
                    ForEach(Array(recap.actions.enumerated()), id: \.offset) { _, action in line(action.title, [action.assignee, action.dueOn.flatMap(Dates.plain).map { "до \(Dates.full($0))" }]) }
                } else { Hint(text: "Итоги к этой встрече ещё не написаны.") }
                if let go = chat(card.channelId, card.messageId) { LinkButton(title: "Запись в чате", action: go) }
                if !card.others.isEmpty { Hint(text: "Похожие встречи: \(card.others.joined(separator: ", ")). Уточните название, если нужна другая.") }
            }
        case "members":
            frame("Новых участников: \(card.count)", period) {
                Hint(text: "Сейчас в Звезде \(card.total) \(plural(Int(card.total), "участник", "участника", "участников"))")
                ForEach(Array(card.items.enumerated()), id: \.offset) { _, item in line(item.name, [moment(item.joinedAt)]) }
                if Int(card.count) > card.items.count { Hint(text: "Показаны последние \(card.items.count).") }
            }
        case "task_time":
            frame("Списанное время", period) {
                if card.count == 0 { Hint(text: "Время на задачи не списывали.") } else {
                    line("Всего", [lasted(card.minutes?.int32Value ?? 0)])
                    ForEach(Array(card.items.enumerated()), id: \.offset) { _, item in line(item.title, [lasted(item.minutes?.int32Value ?? 0) + (item.estimateHours.map { " из \($0.intValue) ч" } ?? "")]) }
                    if card.more { Hint(text: "Показаны первые \(card.items.count).") }
                    line("Кто списывал", [card.people.map { "\($0.name) — \(lasted($0.minutes))" }.joined(separator: ", ")])
                }
            }
        case "notice": Hint(text: card.text)
        default: EmptyView()
        }
    }

    private func frame(_ title: String, _ meta: String, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).onest(16, 600).foregroundStyle(Tone.text)
            if !meta.isEmpty { Hint(text: meta) }
            content()
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Tone.surface, in: .rect(cornerRadius: 20)).overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(Tone.line) }
    }

    private func line(_ title: String, _ details: [String?], _ action: (() -> Void)? = nil) -> some View {
        Button { action?() } label: {
            VStack(alignment: .leading, spacing: 1) {
                Text(title).onest(15, 500).foregroundStyle(action == nil ? Tone.text : Tone.accentText).multilineTextAlignment(.leading)
                let more = join(details)
                if !more.isEmpty { Text(more).onest(14).foregroundStyle(Tone.muted).multilineTextAlignment(.leading) }
            }
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
        }
        .buttonStyle(.plain).allowsHitTesting(action != nil)
    }

    private func chat(_ channel: String?, _ message: String?) -> (() -> Void)? { if let channel, let message { { open(channel, message) } } else { nil } }
    private func join(_ parts: [String?]) -> String { parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ") }
    private func moment(_ value: String?) -> String? { value.flatMap(Dates.parse).map { "\(Dates.full($0)), \(Dates.time(value ?? ""))" } }
    private func lasted(_ minutes: Int32) -> String { minutes < 1 ? "меньше минуты" : minutes < 60 ? "\(minutes) мин" : "\(minutes / 60) ч" + (minutes % 60 > 0 ? " \(minutes % 60) мин" : "") }

    private var period: String {
        let from = card.since.flatMap(Dates.plain).map(Dates.full), to = card.until.flatMap(Dates.plain).map(Dates.full)
        return switch (from, to) {
        case (nil, nil): "за всё время"
        case let (nil, to?): "по \(to)"
        case let (from?, nil): "с \(from)"
        case let (from?, to?): from == to ? from : "\(from) – \(to)"
        }
    }
}
