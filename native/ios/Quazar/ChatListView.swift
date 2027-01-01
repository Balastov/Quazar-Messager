import QuazarCore
import SwiftUI

enum ChatFilter: String, CaseIterable {
    case all = "Все", unread = "Непрочитанные", direct = "Личные", groups = "Группы"

    var empty: String { switch self { case .all: ""; case .unread: "Всё прочитано"; case .direct: "Личных чатов пока нет"; case .groups: "Групп пока нет" } }
    func match(_ line: ChatLine) -> Bool { switch self { case .all: true; case .unread: line.unread > 0; case .direct: line.type == "direct"; case .groups: line.type == "group" } }
}

private enum Sheet: String, Identifiable { case settings, new, keys; var id: String { rawValue } }

struct ChatListView: View {
    @Bindable var desk: Desk
    @State private var query = ""
    @State private var finding = false
    @State private var filter = ChatFilter.all
    @State private var sheet: Sheet?
    @State private var finder = Finder()

    private var searching: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        List(selection: $desk.open) {
            if searching { results } else { chats }
        }
        .listStyle(.plain).scrollContentBackground(.hidden).background(Sky())
        .overlay { if !searching && desk.list.lines.isEmpty { Empty(list: desk.list) } }
        .refreshable { await withCheckedContinuation { (back: CheckedContinuation<Void, Never>) in desk.talks.refresh { back.resume() } } }
        .searchable(text: $query, isPresented: $finding, placement: .navigationBarDrawer(displayMode: .always), prompt: "Поиск в Quazar")
        // Чат нашли и открыли: вернутся уже к списку, а не к поиску.
        .onChange(of: desk.open) { _, now in if now != nil { query = ""; finding = false } }
        .onChange(of: query) { _, now in finder.look(for: now, in: desk.talks) }
        .navigationTitle(desk.list.connected ? "Чаты" : "Соединяемся…")
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button { sheet = .settings } label: { Avatar(name: desk.talks.me.title, id: desk.talks.me.id, path: desk.talks.me.avatarUrl, size: 34, pictures: desk.pictures) }
                    .accessibilityLabel("Настройки")
            }
            ToolbarItem(placement: .topBarTrailing) { Button("Новый чат", systemImage: "square.and.pencil") { sheet = .new } }
        }
        .sheet(item: $sheet) { which in
            switch which {
            case .settings: SettingsView(desk: desk)
            case .new: NewChatView(desk: desk)
            case .keys: KeysView(talks: desk.talks)
            }
        }
    }

    @ViewBuilder private var chats: some View {
        switch desk.list.keys {
        case is KeyStatusNeedsKeys: Notice(text: "Личные сообщения на этом устройстве пока не читаются.", button: "Открыть переписку") { sheet = .keys }.plainRow()
        case is KeyStatusFailed: Notice(text: "Не получилось проверить ключи переписки.", button: "Подробнее") { sheet = .keys }.plainRow()
        default: EmptyView()
        }
        if !desk.list.lines.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) { ForEach(ChatFilter.allCases, id: \.self) { f in Chip(text: f.rawValue, chosen: f == filter) { filter = f } } }.padding(.horizontal, 16)
            }
            .plainRow()
            let shown = desk.list.lines.filter(filter.match)
            if shown.isEmpty { Hint(text: filter.empty, center: true).padding(40).plainRow() }
            ForEach(shown, id: \.id) { line in row(line) }
        }
    }

    /// Свои чаты — сразу и без связи, остальные люди — с сервера.
    @ViewBuilder private var results: some View {
        let chats = desk.list.lines.filter { $0.matches(query: query) }
        let known = Set(chats.compactMap { $0.person?.id })
        if !chats.isEmpty { Subtitle(text: "Чаты").plainRow() }
        ForEach(chats, id: \.id) { line in row(line) }
        PeopleRows(found: finder.found, query: query, skip: known, quiet: !chats.isEmpty, pictures: desk.pictures) { desk.write(to: $0) }
    }

    private func row(_ line: ChatLine) -> some View {
        ChatRow(line: line, pictures: desk.pictures).tag(line.id).listRowSeparator(.hidden).listRowInsets(EdgeInsets())
            .listRowBackground(RoundedRectangle(cornerRadius: 16).fill(line.id == desk.open ? Tone.selected : .clear).padding(.horizontal, 8).background(NoFocusFrame()))
    }
}

/// На iPad система обводит выбранную строку прямоугольной рамкой, и `focusEffectDisabled` на список не действует:
/// рамку рисует ячейка. Выбранный чат и так виден по заливке.
private struct NoFocusFrame: UIViewRepresentable {
    final class Probe: UIView {
        override func didMoveToWindow() { super.didMoveToWindow(); clear() }
        override func layoutSubviews() { super.layoutSubviews(); clear() }
        func clear() {
            var above = superview
            while let view = above, !(view is UICollectionViewCell) { above = view.superview }
            above?.focusEffect = nil
        }
    }

    func makeUIView(context: Context) -> Probe { let probe = Probe(); probe.isUserInteractionEnabled = false; return probe }
    func updateUIView(_ probe: Probe, context: Context) { probe.clear() }
}

extension View {
    /// Строка списка, которую нельзя выбрать.
    func plainRow() -> some View { listRowBackground(Color.clear).listRowSeparator(.hidden).listRowInsets(EdgeInsets()).selectionDisabled() }
}

private struct Empty: View {
    let list: ChatList

    var body: some View {
        VStack(spacing: 12) {
            if list.loaded {
                GlowingMark(size: 72)
                Text("Чатов пока нет").onest(18, 600).foregroundStyle(Tone.text)
                Hint(text: "Найдите человека по имени или никнейму и напишите первым.", center: true)
            } else {
                ProgressView().controlSize(.large)
                if !list.connected { Hint(text: "Ждём связи с сервером Quazar", center: true) }
            }
        }
        .padding(32)
    }
}

private struct ChatRow: View {
    let line: ChatLine
    let pictures: Pictures

    var body: some View {
        HStack(spacing: 14) {
            ChatAvatar(line: line, size: 52, pictures: pictures)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(line.title).onest(16, 600).foregroundStyle(Tone.text).lineLimit(1)
                    Spacer(minLength: 4)
                    if let mark = line.mark { StatusMark(mark: mark, quiet: Tone.muted, read: Tone.readTick) }
                    if let time = line.time { Text(Dates.brief(time)).onest(12).foregroundStyle(line.unread > 0 ? Tone.online : Tone.muted) }
                }
                HStack(spacing: 8) {
                    Text(line.typing ? "печатает…" : line.preview).onest(14).foregroundStyle(line.typing ? Tone.online : Tone.muted).lineLimit(1)
                    Spacer(minLength: 0)
                    if line.unread > 0 {
                        Text(line.unread > 999 ? "999+" : "\(line.unread)").onest(12, 700).foregroundStyle(Tone.onOnline).padding(.horizontal, 6)
                            .frame(minWidth: 22, minHeight: 22).background(Tone.online, in: .capsule).accessibilityLabel("Непрочитанных: \(line.unread)")
                    }
                }
                .frame(minHeight: 22)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 8).frame(minHeight: 72).contentShape(.rect)
        .accessibilityElement(children: .combine).accessibilityAddTraits(.isButton).accessibilityIdentifier("chat-\(line.title)")
    }
}

/// Поиск людей на сервере: каждая новая буква отменяет прежний вопрос.
@MainActor @Observable
final class Finder {
    private(set) var found = People(people: nil, error: nil)
    @ObservationIgnored private var asking: Watch?

    func look(for query: String, in talks: Talks) {
        asking?.stop()
        found = People(people: nil, error: nil)
        guard query.trimmingCharacters(in: .whitespaces).count >= 2 else { return }
        asking = talks.search(query: query) { [weak self] answer in MainActor.assumeIsolated { self?.found = answer } }
    }
}

/// Найденные люди и слова о том, почему их нет.
struct PeopleRows: View {
    let found: People
    let query: String
    let skip: Set<String>
    /// Выше уже что-то нашлось.
    let quiet: Bool
    let pictures: Pictures
    let onPerson: (User) -> Void

    var body: some View {
        let people = found.people?.filter { !skip.contains($0.id) }
        if let people, !people.isEmpty {
            Subtitle(text: "Люди в Quazar").plainRow()
            ForEach(people, id: \.id) { user in PersonRow(user: user, title: user.title, subtitle: "@\(user.username)", pictures: pictures) { onPerson(user) }.plainRow() }
        }
        if let rest = words(people) { Hint(text: rest).padding(16).plainRow() }
    }

    private func words(_ people: [User]?) -> String? {
        if let error = found.error { return error }
        if query.trimmingCharacters(in: .whitespaces).count < 2 { return "Введите ещё букву, чтобы найти новых людей." }
        guard let people else { return "Ищем людей…" }
        return people.isEmpty && !quiet ? "Никого не нашли. Проверьте имя или попросите никнейм." : nil
    }
}

struct PersonRow: View {
    let user: User
    let title: String
    let subtitle: String
    let pictures: Pictures
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Avatar(name: title, id: user.id, path: user.avatarUrl, size: 48, pictures: pictures)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).onest(16, 600).foregroundStyle(Tone.text).lineLimit(1)
                    Text(subtitle).onest(13).foregroundStyle(Tone.muted).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16).padding(.vertical, 8).frame(minHeight: 64).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// Кому написать: «Записная книжка», контакты и поиск по всему Quazar.
struct NewChatView: View {
    let desk: Desk
    @State private var query = ""
    @State private var contacts: [Contact] = []
    @State private var finder = Finder()
    @Environment(\.dismiss) private var close

    var body: some View {
        let text = query.trimmingCharacters(in: .whitespaces)
        let nick = text.hasPrefix("@") ? String(text.dropFirst()) : text
        let known = contacts.filter { c in text.isEmpty || [c.title, c.user.title, c.user.username].contains { $0.localizedCaseInsensitiveContains(nick) } }
        NavigationStack {
            List {
                if text.isEmpty {
                    Button { close(); desk.openNotes() } label: {
                        HStack(spacing: 14) {
                            Image(systemName: "bookmark").font(.system(size: 20)).foregroundStyle(Tone.onSelected).frame(width: 48, height: 48).background(Tone.selected, in: .rect(cornerRadius: 14))
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Записная книжка").onest(16, 600).foregroundStyle(Tone.text)
                                Text("Заметки и файлы для себя").onest(13).foregroundStyle(Tone.muted)
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 16).frame(minHeight: 64).contentShape(.rect)
                    }
                    .buttonStyle(.plain).plainRow().accessibilityIdentifier("notes")
                }
                if !known.isEmpty { Subtitle(text: "Контакты").plainRow() }
                ForEach(known, id: \.user.id) { c in PersonRow(user: c.user, title: c.title, subtitle: "@\(c.user.username)", pictures: desk.pictures) { pick(c.user) }.plainRow() }
                if !text.isEmpty { PeopleRows(found: finder.found, query: query, skip: Set(known.map(\.user.id)), quiet: !known.isEmpty, pictures: desk.pictures, onPerson: pick) }
                else if contacts.isEmpty { Hint(text: "Введите хотя бы две буквы, чтобы найти человека.").padding(16).plainRow() }
            }
            .listStyle(.plain).scrollContentBackground(.hidden).background(Tone.background)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Имя, никнейм или номер")
            .onChange(of: query) { _, now in finder.look(for: now, in: desk.talks) }
            .navigationTitle("Новый чат").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Отмена") { close() } } }
        }
        .onAppear { desk.talks.contacts { found in MainActor.assumeIsolated { contacts = found } } }
    }

    private func pick(_ user: User) { close(); desk.write(to: user) }
}
