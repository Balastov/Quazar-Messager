import QuazarCore
import SwiftUI

/// Одно дело за раз: пока ждём ответ, кнопка крутится, а неудача остаётся на экране.
@MainActor @Observable
final class Doing {
    private(set) var busy = false
    var error: String?

    /// ask получает замыкание, которое ядро зовёт с ответом или с причиной неудачи.
    func run<T>(_ ask: (@escaping (T?, String?) -> Void) -> Void, then: @escaping @MainActor (T) -> Void) {
        guard !busy else { return }
        busy = true
        error = nil
        ask { [weak self] answer, problem in
            MainActor.assumeIsolated {
                self?.busy = false
                if let answer { then(answer) } else { self?.error = problem ?? "Не получилось. Попробуйте ещё раз" }
            }
        }
    }
}

/// Лист с полями: внизу ошибка и главная кнопка.
struct FormCard<Content: View>: View {
    let title: String
    let button: String
    let ready: Bool
    let doing: Doing
    let action: () -> Void
    @ViewBuilder let content: Content

    var body: some View {
        Card(title: title) {
            VStack(alignment: .leading, spacing: 14) { content }.frame(maxWidth: .infinity, alignment: .leading)
            if let error = doing.error { Hint(text: error, color: Tone.danger) }
            MainButton(title: button, busy: doing.busy, action: action).disabled(!ready)
        }
    }
}

struct FormLabel: View {
    let text: String

    var body: some View { Text(text).onest(14, 500).foregroundStyle(Tone.muted).padding(.top, 4) }
}

/// Варианты строкой, с переносом.
struct Flow: Layout {
    var gap: CGFloat = 8

    private func rows(_ width: CGFloat, _ subviews: Subviews) -> (places: [CGPoint], size: CGSize) {
        var x: CGFloat = 0, y: CGFloat = 0, tall: CGFloat = 0, wide: CGFloat = 0
        var places: [CGPoint] = []
        for view in subviews {
            let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0, x + size.width > width { x = 0; y += tall; tall = 0 }
            places.append(CGPoint(x: x, y: y))
            x += size.width + gap
            wide = max(wide, x - gap)
            tall = max(tall, size.height)
        }
        return (places, CGSize(width: wide, height: y + tall))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { rows(proposal.width ?? .infinity, subviews).size }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, place) in zip(subviews, rows(bounds.width, subviews).places) {
            view.place(at: CGPoint(x: bounds.minX + place.x, y: bounds.minY + place.y), proposal: ProposedViewSize(width: bounds.width, height: nil))
        }
    }
}

/// Один вариант из нескольких.
struct Options<Value: Hashable>: View {
    let all: [(String, Value)]
    @Binding var chosen: Value

    var body: some View {
        Flow { ForEach(all, id: \.0) { option in Chip(text: option.0, chosen: option.1 == chosen) { chosen = option.1 } } }
    }
}

struct SwitchRow: View {
    let title: String
    var hint: String?
    @Binding var on: Bool

    var body: some View {
        Toggle(isOn: $on) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).onest(16).foregroundStyle(Tone.text)
                if let hint { Text(hint).onest(13).foregroundStyle(Tone.muted) }
            }
        }
        .tint(Tone.accent).frame(minHeight: 48)
    }
}

// MARK: Звёзды

struct NewStarView: View {
    let desk: Desk
    @State private var name = ""
    @State private var kind: StarKind?
    @State private var limits: StarLimits?
    @State private var doing = Doing()
    @Environment(\.dismiss) private var close

    private var full: Bool { limits?.reached == true }
    private var locked: Bool { kind == .work && limits?.work == false || kind == .guide && limits?.guide?.boolValue == false }

    var body: some View {
        FormCard(title: "Новая Звезда", button: "Создать Звезду", ready: !name.trimmingCharacters(in: .whitespaces).isEmpty && kind != nil && !locked && !full, doing: doing) {
            guard let kind else { return }
            doing.run { desk.talks.stars.create(name: name, kind: kind, done: $0) } then: { (_: Star) in desk.spot = nil; close() }
        } content: {
            if full, let limits { Hint(text: "У вас уже \(limits.owned) \(plural(Int(limits.owned), "своя Звезда", "свои Звезды", "своих Звёзд")), больше пока нельзя.") }
            else {
                Field(label: "Название") { TextField("", text: $name).onest(16).onChange(of: name) { _, now in if now.count > 64 { name = String(now.prefix(64)) } }.accessibilityIdentifier("name") }
                Text("Для чего вам Звезда?").onest(17, 600).foregroundStyle(Tone.text)
                Hint(text: "Переписка, голос, камера и файлы есть в любой. Разница в том, как всё устроено:")
                variant("Игры", .gaming, ["Для друзей и сообществ", "Голосовые Планеты простым списком", places])
                variant("Работа", .work, ["Для команды и компании", "Карта офиса: этажи и Комнаты", "Брони, запись встреч, задачи"] + (limits?.work == false ? ["Нужен Quazar Premium"] : []))
                // Прежний сервер о «Путеводной» не знает.
                if let guide = limits?.guide { variant("Путеводная", .guide, ["Для репетитора или врача", "У каждого ученика своя Комната, а ссылка одна на всех", "Следующий не видит предыдущего"] + (guide.boolValue ? [] : ["Нужна подписка «Бизнес»"])) }
                Hint(text: locked ? kind == .guide ? "«Путеводную» можно создать только с подпиской «Бизнес»." : "Звёзды «Работа» создаются с Quazar Premium, в пробном месяце тоже." : "Выбирайте сразу: сменить тип потом нельзя.")
            }
        }
        // Не узнали пределы — не беда: их всё равно проверит сервер.
        .onAppear { desk.talks.stars.limits { found, _ in MainActor.assumeIsolated { limits = found } } }
    }

    private var places: String {
        let satellites = Int(limits?.satellites ?? 3), planets = Int(limits?.planets ?? 5)
        return satellites > 0 && planets > 0 ? "До \(satellites) Спутников и \(planets) Планет" : "Спутников и Планет без ограничений"
    }

    private func variant(_ title: String, _ value: StarKind, _ points: [String]) -> some View {
        let chosen = kind == value
        return Button { kind = value; doing.error = nil } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).onest(17, 600).foregroundStyle(chosen ? Tone.onSelected : Tone.text)
                ForEach(points, id: \.self) { Text("•  \($0)").onest(14).foregroundStyle(chosen ? Tone.onSelected : Tone.muted).multilineTextAlignment(.leading) }
            }
            .padding(16).frame(maxWidth: .infinity, alignment: .leading).background(chosen ? Tone.selected : Tone.surface, in: .rect(cornerRadius: 20))
            .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(chosen ? Tone.accent : Tone.line) }.contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityAddTraits(chosen ? .isSelected : [])
    }
}

struct JoinStarView: View {
    let desk: Desk
    /// Приглашение уже известно: сразу показываем, куда зовут.
    @State var link = ""
    @State private var preview: InvitePreview?
    @State private var doing = Doing()
    @Environment(\.dismiss) private var close

    var body: some View {
        FormCard(title: "Вступить в Звезду", button: preview == nil ? "Проверить" : preview?.member == true ? "Открыть Звезду" : "Вступить", ready: !link.isEmpty, doing: doing, action: next) {
            Field(label: "Ссылка-приглашение") {
                TextField("", text: $link).onest(16).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled().onChange(of: link) { preview = nil; doing.error = nil }.accessibilityIdentifier("link")
            }
            if let preview {
                HStack(spacing: 14) {
                    StarFace(name: preview.name, path: preview.avatarUrl, size: 56, pictures: desk.pictures)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(preview.name).onest(18, 600).foregroundStyle(Tone.text).lineLimit(2)
                        Text("\(preview.kind == "work" ? "Работа" : "Игры"), \(preview.members) \(plural(Int(preview.members), "участник", "участника", "участников"))").onest(14).foregroundStyle(Tone.muted)
                    }
                    Spacer(minLength: 0)
                }
                .padding(16).background(Tone.surface, in: .rect(cornerRadius: 20))
                Hint(text: "Переписка в Звёздах не защищена сквозным шифрованием, в отличие от личных чатов.")
            }
        }
        .onAppear { if !link.isEmpty, preview == nil, !doing.busy { next() } }
    }

    private func next() {
        let stars = desk.talks.stars
        // Ссылка учителя «Путеводной» ведёт не в Звезду, а в свою Комнату.
        if let code = desk.talks.visits.code(text: link) { close(); desk.go(visit: code); return }
        guard let found = preview else {
            guard let code = stars.code(text: link) else { doing.error = "Вставьте ссылку-приглашение целиком"; return }
            doing.run { stars.preview(code: code, done: $0) } then: { preview = $0 }
            return
        }
        if found.member { desk.spot = nil; stars.choose(starId: found.starId); close(); return }
        doing.run { stars.join(code: found.code, done: $0) } then: { (_: Star) in desk.spot = nil; close() }
    }
}

struct InviteView: View {
    let desk: Desk
    let star: StarView
    @State private var hours: Int?
    @State private var uses: Int?
    @State private var invites: [StarInvite] = []
    @State private var doing = Doing()

    var body: some View {
        FormCard(title: "Пригласить в Звезду", button: "Создать ссылку", ready: true, doing: doing) {
            doing.run { desk.talks.stars.invite(starId: star.id, hours: hours.map { KotlinInt(int: Int32($0)) }, uses: uses.map { KotlinInt(int: Int32($0)) }, done: $0) } then: { invites.insert($0, at: 0) }
        } content: {
            Hint(text: "По ссылке человек вступит в Звезду «\(star.name)». Отправить её можно в любом приложении.")
            FormLabel(text: "Сколько действует")
            Options(all: [("Без срока", nil), ("1 день", 24), ("7 дней", 24 * 7)], chosen: $hours)
            FormLabel(text: "Сколько человек могут вступить")
            Options(all: [("Без ограничений", nil), ("1 человек", 1), ("10 человек", 10)], chosen: $uses)
            if !invites.isEmpty { FormLabel(text: "Действующие ссылки") }
            ForEach(invites, id: \.code) { invite in
                VStack(alignment: .leading, spacing: 2) {
                    Text("…/invite/\(invite.code)").onest(15, 500).foregroundStyle(Tone.text).lineLimit(1)
                    Hint(text: "\(invite.expiresAt.map { "До \(Dates.until($0))" } ?? "Без срока"), \(invite.maxUses.map { "вступили \(invite.uses) из \($0)" } ?? "вступили: \(invite.uses)")")
                    HStack(spacing: 20) {
                        if let url = URL(string: desk.talks.stars.link(invite: invite)) { ShareLink("Отправить", item: url).accessibilityIdentifier("share") }
                        if star.isAdmin || invite.createdBy == desk.talks.me.id { Button("Отозвать") { revoke(invite) }.disabled(doing.busy) }
                    }
                    .onest(15, 600).foregroundStyle(Tone.accentText).buttonStyle(.plain).frame(minHeight: 44)
                }
                .padding(.horizontal, 16).padding(.top, 12).frame(maxWidth: .infinity, alignment: .leading).background(Tone.surface, in: .rect(cornerRadius: 20))
            }
        }
        .onAppear { doing.run { desk.talks.stars.invites(starId: star.id, done: $0) } then: { (found: [StarInvite]) in invites = found } }
    }

    private func revoke(_ invite: StarInvite) {
        doing.run { desk.talks.stars.revoke(starId: star.id, invite: invite, done: $0) } then: { (_: KotlinUnit) in invites.removeAll { $0.code == invite.code } }
    }
}

struct NewSatelliteView: View {
    let desk: Desk
    let star: StarView
    @State private var name = ""
    @State private var announcement = false
    @State private var doing = Doing()
    @Environment(\.dismiss) private var close

    var body: some View {
        FormCard(title: "Новый Спутник", button: "Создать", ready: !name.trimmingCharacters(in: .whitespaces).isEmpty, doing: doing) {
            doing.run { desk.talks.stars.createSatellite(starId: star.id, name: name, announcement: announcement, done: $0) } then: { (made: Channel) in close(); desk.spot = Spot(star: star.id, channel: made.id) }
        } content: {
            PlaceName(name: $name)
            SwitchRow(title: "Объявления", hint: "Пишут только владелец и админы, остальные читают", on: $announcement)
        }
    }
}

private struct PlaceName: View {
    @Binding var name: String

    var body: some View {
        Field(label: "Название") { TextField("", text: $name).onest(16).onChange(of: name) { _, now in if now.count > 48 { name = String(now.prefix(48)) } }.accessibilityIdentifier("name") }
    }
}

struct NewRoomView: View {
    let desk: Desk
    let star: StarView
    /// Этаж, на котором строим.
    @State var floor: String?
    @State private var name = ""
    @State private var kind = RoomKind.meeting
    @State private var byInvite = false
    @State private var doing = Doing()
    @Environment(\.dismiss) private var close

    var body: some View {
        let floors = star.floors.compactMap { f in f.id.map { (f.name, Optional($0)) } }
        FormCard(title: star.isWork ? "Новая Комната" : "Новая Планета", button: "Создать", ready: !name.trimmingCharacters(in: .whitespaces).isEmpty, doing: doing) {
            doing.run { desk.talks.stars.createRoom(starId: star.id, name: name, kind: star.isWork ? kind : nil, byInvite: byInvite, floorId: star.isWork ? floor : nil, done: $0) } then: { (_: Channel) in close() }
        } content: {
            PlaceName(name: $name)
            if star.isWork {
                FormLabel(text: "Какая Комната")
                Options(all: [("Коворкинг", RoomKind.coworking), ("Переговорная", .meeting), ("Курилка", .smoking), ("Кухня", .kitchen), ("Другое", .custom)], chosen: $kind)
                if floors.count > 1 {
                    FormLabel(text: "Этаж")
                    Options(all: floors, chosen: $floor)
                }
            }
            FormLabel(text: "Вход")
            Options(all: [("Свободный", false), ("По приглашениям", true)], chosen: $byInvite)
            Hint(text: byInvite ? "В пустую заходит кто угодно, а в занятую впускают те, кто внутри." : "Заходит любой участник Звезды.")
        }
    }
}

/// Пределы — как у сервера: вопрос до 300 знаков, от 2 до 10 вариантов до 100 знаков.
struct NewPollView: View {
    let model: ChatModel
    @State private var question = ""
    @State private var options = ["", ""]
    @State private var multiple = false
    @State private var anonymous = false
    @State private var minutes: Int?
    @State private var doing = Doing()
    @Environment(\.dismiss) private var close

    private var filled: [String] { options.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty } }

    var body: some View {
        FormCard(title: "Новый опрос", button: "Опубликовать", ready: !question.trimmingCharacters(in: .whitespaces).isEmpty && filled.count >= 2, doing: doing) {
            guard let talk = model.star else { return }
            doing.run { talk.createPoll(question: question, options: filled, multiple: multiple, anonymous: anonymous, minutes: minutes.map { KotlinInt(int: Int32($0)) }, done: $0) } then: { (_: KotlinUnit) in close() }
        } content: {
            Field(label: "Вопрос") { TextField("", text: $question, axis: .vertical).lineLimit(1...4).onest(16).onChange(of: question) { _, now in if now.count > 300 { question = String(now.prefix(300)) } }.accessibilityIdentifier("question") }
            ForEach(options.indices, id: \.self) { at in
                HStack(spacing: 4) {
                    Field(label: "Вариант \(at + 1)") {
                        TextField("", text: Binding { at < options.count ? options[at] : "" } set: { if at < options.count { options[at] = String($0.prefix(100)) } }).onest(16).accessibilityIdentifier("option-\(at + 1)")
                    }
                    if options.count > 2 { Button("Убрать вариант \(at + 1)", systemImage: "xmark") { options.remove(at: at) }.labelStyle(.iconOnly).foregroundStyle(Tone.muted).frame(width: 44, height: 44) }
                }
            }
            if options.count < 10 { LinkButton(title: "Ещё вариант") { options.append("") } }
            SwitchRow(title: "Можно выбрать несколько", on: $multiple)
            SwitchRow(title: "Анонимно: не показывать, кто как голосовал", on: $anonymous)
            FormLabel(text: "Когда закрыть")
            Options(all: [("Пока не закроют", nil), ("1 час", 60), ("1 день", 1440), ("1 неделя", 10_080)], chosen: $minutes)
        }
    }
}
