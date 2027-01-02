import QuazarCore
import SwiftUI

// «Путеводная» глазами ученика: та же страница, что на сайте (web/src/pages/PersonPage.tsx), и те же слова.

private func title(_ room: VisitRoom) -> String { room.others.isEmpty ? "Личная Комната" : "Вместе с: \(room.others.joined(separator: ", "))" }

/// Что сейчас происходит. Кто у учителя, не говорим никогда.
private func waiting(_ state: VisitState) -> String {
    if !state.approved { return "\(state.teacher) видит, что вы пришли, и скоро решит, впустить ли вас. Не закрывайте этот экран." }
    return state.busy ? "Учитель пока занят, вас скоро позовут. Не закрывайте этот экран." : "Учитель видит, что вы пришли, и скоро вас впустит. Не закрывайте этот экран."
}

private func meeting(_ room: VisitRoom) -> String? {
    guard let at = room.startsAt, let start = Dates.parse(at) else { return nil }
    return start <= .now ? "Встреча уже идёт" : "Следующая встреча: \(Dates.ahead(at, moscow: true)) по Москве"
}

private struct Drawn: Identifiable {
    let id: String
    let slate: Slate
}

/// Одна ссылка учителя: назвать себя, подождать, войти; чат, файлы и доска — в любое время.
struct VisitView: View {
    let desk: Desk
    let code: String
    @State private var doing = Doing()
    @State private var drawn: Drawn?

    private var visits: VisitDesk { desk.talks.visits }

    var body: some View {
        ScrollView {
            VStack(spacing: 14) { if let visit = desk.visit, visit.code == code, let info = visit.info { content(visit, info) } else { opening(desk.visit?.trouble, desk.visit?.dead == true) } }
                .frame(maxWidth: 440).padding(.horizontal, 20).padding(.vertical, 16).frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively).background(Sky()).foregroundStyle(Tone.text)
        .navigationTitle("Путеводная").navigationBarTitleDisplayMode(.inline)
        .fullScreenCover(item: $drawn) { one in BoardScreen(slate: one.slate) { drawn = nil } }
        // Учитель впустил или Комнаты больше нет: доска между встречами закрывается.
        .onChange(of: desk.talking.place) { _, now in if now != nil { drawn = nil } }
        .onChange(of: drawn.map { one in desk.visit.map { visits.lost(visit: $0, channelId: one.id) } ?? true } ?? false) { _, lost in if lost { drawn = nil } }
    }

    @ViewBuilder private func opening(_ trouble: String?, _ dead: Bool) -> some View {
        Hint(text: trouble ?? "Открываем вашу Комнату…", center: true, color: trouble == nil ? Tone.muted : Tone.danger).padding(.vertical, 32)
        if dead { SecondButton(title: "Убрать этого учителя") { visits.forget(code: code); desk.spot = nil } }
    }

    @ViewBuilder private func content(_ visit: Visit, _ info: VisitInfo) -> some View {
        let state = visit.state, teacher = state?.teacher ?? info.teacher, known = state?.approved == true
        Planet(id: visit.room?.channelId ?? info.starId, size: 96, lit: true)
        Text(known ? "Ваша Комната" : teacher).onest(24, 700).multilineTextAlignment(.center).accessibilityAddTraits(.isHeader)
        Hint(text: known ? "\(state?.name ?? "") · \(teacher)" : state?.starName ?? info.starName, center: true)
        if let error = doing.error { Hint(text: error, center: true, color: Tone.danger) }
        if visit.me == nil { Acquaintance(visit: visit, account: desk.talks.me.title.split(separator: " ").first.map(String.init) ?? "", doing: doing, visits: visits) }
        else if let state { inside(visit, state) } else { Hint(text: "Открываем вашу Комнату…", center: true) }
    }

    @ViewBuilder private func inside(_ visit: Visit, _ state: VisitState) -> some View {
        let room = visit.room, here = desk.talking.room?.stay.guest?.code == code
        if here { GreenButton(title: "Вернуться в Комнату") { desk.talking.show(.room) } }
        else if state.waiting {
            VStack(spacing: 6) {
                Text("Вы в Очереди").onest(19, 700).accessibilityIdentifier("waiting")
                Hint(text: waiting(state), center: true)
            }
            .padding(20).frame(maxWidth: .infinity).background(Tone.surface, in: .rect(cornerRadius: 24)).overlay { RoundedRectangle(cornerRadius: 24).strokeBorder(Tone.online.opacity(0.6)) }
            SecondButton(title: "Не ждать") { doing.run { visits.giveUp(code: code, done: $0) } then: { (_: KotlinUnit) in } }.disabled(doing.busy)
        } else {
            if state.refused { Hint(text: "Учитель пока не может вас принять. Попробуйте через минуту.", center: true) }
            else if !state.approved { Hint(text: "Чтобы войти, попроситесь к учителю.", center: true) }
            if state.rooms.count > 1 { Options(all: state.rooms.map { (title($0), $0.channelId) }, chosen: Binding { room?.channelId ?? "" } set: { visits.pick(code: code, channelId: $0) }) }
            if let text = room.flatMap(meeting) { Text(text).onest(16, 500).multilineTextAlignment(.center) }
            if state.approved, room == nil { Hint(text: "Комнаты сейчас нет, напишите учителю.", center: true) }
            if room != nil || !state.approved {
                GreenButton(title: state.approved ? "Войти" : "Попроситься к учителю") { doing.run { visits.enter(code: code, done: $0) } then: { (_: KotlinUnit) in } }.disabled(doing.busy || state.refused)
            }
        }
        if state.approved, let room {
            SecondButton(title: visit.unread > 0 ? "Чат и файлы · \(visit.unread)" : "Чат и файлы") { desk.branch = .pupil(code, room.channelId) }
            SecondButton(title: "Доска") { drawn = visits.board(code: code, channelId: room.channelId).map { Drawn(id: room.channelId, slate: $0) } }
            Hint(text: "Писать и отправлять файлы можно в любое время, не только на встрече.", center: true)
        }
        if !state.waiting, !here { LinkButton(title: "Я не \(state.name)") { doing.error = nil; visits.notMe(code: code) }.disabled(doing.busy) }
    }
}

/// Кто пришёл: узнаём сами или просим представиться.
private struct Acquaintance: View {
    let visit: Visit
    /// Как человека зовут в Quazar: предложим, чтобы не печатать.
    let account: String
    let doing: Doing
    let visits: VisitDesk
    @State private var other = false
    @State private var name = ""

    var body: some View {
        let familiar = visit.familiar
        if !familiar.isEmpty, !other {
            Text(familiar.count > 1 ? "Кто пришёл?" : "Вы \(familiar[0])?").onest(18, 600).accessibilityAddTraits(.isHeader)
            ForEach(familiar, id: \.self) { who in
                MainButton(title: familiar.count > 1 ? who : "Да, это я", busy: doing.busy) { doing.run { visits.choose(code: visit.code, name: who, done: $0) } then: { (_: KotlinUnit) in } }
            }
            SecondButton(title: familiar.count > 1 ? "Меня здесь нет" : "Это не я") { other = true }.disabled(doing.busy)
        } else {
            Field(label: "Как вас зовут?") { TextField("", text: $name).onest(16).textInputAutocapitalization(.words).autocorrectionDisabled().accessibilityIdentifier("visitor-name") }
                .onChange(of: name) { if name.count > 40 { name = String(name.prefix(40)) } }
            MainButton(title: "Попроситься к учителю", busy: doing.busy) { doing.run { visits.introduce(code: visit.code, name: name, other: other, done: $0) } then: { (_: KotlinUnit) in } }
                .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
            if !other, name.isEmpty, !account.isEmpty { SecondButton(title: "Я \(account)") { name = String(account.prefix(40)) } }
            Hint(text: "Учитель увидит, кто пришёл, и впустит вас, а это устройство мы запомним.", center: true)
            if other, !familiar.isEmpty { LinkButton(title: "Назад") { other = false } }
        }
    }
}
