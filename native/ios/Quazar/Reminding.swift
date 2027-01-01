import QuazarCore
import SwiftUI

/// Сбор группы в ленте Спутника.
struct GatheringCard: View {
    let part: GatheringPart
    let message: Message
    let model: ChatModel
    let ink: Color
    let quiet: Color
    @State private var reminding = false

    private var lfg: Gathering { part.lfg }
    private var full: Bool { lfg.members.count >= Int(lfg.slots) }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("🎮 \(lfg.title)").onest(16, 600).foregroundStyle(ink).fixedSize(horizontal: false, vertical: true)
            line(state)
            if !part.names.isEmpty { line(part.names.joined(separator: ", ")) }
            if lfg.open {
                if lfg.startsAt != nil, let remind = lfg.remind { line(remind.isEmpty ? "Без напоминаний" : "Напомним \(Reminders.shared.describe(all: remind))") }
                if part.member && !part.joined && !full { MainButton(title: "Записаться") { step(.join) } }
                Flow(gap: 18) {
                    if part.manager && lfg.startsAt != nil { action("Напоминания", ink) { reminding = true } }
                    if part.manager { action("Начать сейчас", ink) { step(.start) } }
                    if part.joined { action("Выйти из сбора", quiet) { step(.leave) } }
                    if part.manager { action("Отменить", quiet) { step(.cancel) } }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).transaction { $0.animation = nil }
        .sheet(isPresented: $reminding) {
            RemindView(name: lfg.title, startsAt: lfg.startsAt ?? "", usual: Reminders.shared.GATHERING, series: false, value: lfg.remind) { value, _, done in model.star?.remindGathering(message: message, remind: value, done: done) }
        }
    }

    private var state: String {
        switch lfg.status {
        case "cancelled": return "Сбор отменён"
        case "started": return "Сбор начался. Вход — в списке \(part.work ? "Комнат" : "Планет")"
        default: return "\(lfg.members.count) из \(lfg.slots)" + (full ? ", группа собрана" : "") + (lfg.startsAt.map { ", начало \(Dates.ahead($0))" } ?? "")
        }
    }

    private func step(_ step: GatheringStep) { model.star?.gathering(message: message, step: step) }
    private func line(_ text: String) -> some View { Text(text).onest(13).foregroundStyle(quiet).lineLimit(3) }
    private func action(_ title: String, _ color: Color, _ act: @escaping () -> Void) -> some View { Button(title, action: act).buttonStyle(.plain).onest(14, 600).foregroundStyle(color).frame(minHeight: 44) }
}

/// Плашка, которых можно выбрать несколько.
struct Tick: View {
    let text: String
    let on: Bool
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if on { Image(systemName: "checkmark").font(.system(size: 12, weight: .bold)).foregroundStyle(Tone.online) }
                Text(text).onest(14, 500).lineLimit(1)
            }
            .foregroundStyle(on ? Tone.onSelected : Tone.muted).padding(.horizontal, 14).padding(.vertical, 8)
            .background(on ? Tone.selected : .clear, in: .capsule).overlay { Capsule().strokeBorder(on ? Tone.online : Tone.line) }
            .opacity(enabled ? 1 : 0.5).frame(minHeight: 48).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// Какие встречи серии менять; titles — по порядку SeriesScope.
struct SeriesChoice: View {
    let title: String
    var titles = ["Только этой", "Этой и следующим", "Всем"]
    @Binding var scope: SeriesScope

    var body: some View {
        FormLabel(text: title)
        Options(all: [(titles[0], SeriesScope.one), (titles[1], .following), (titles[2], .all)], chosen: $scope)
    }
}

/// Когда напомнить: несколько вариантов сразу и свои.
struct RemindView: View {
    let name: String
    let startsAt: String
    let usual: [KotlinInt]
    /// Спросить, у каких встреч серии менять.
    let series: Bool
    var moscow = false
    /// nil — как обычно.
    @State var value: [KotlinInt]?
    let onSave: ([KotlinInt]?, SeriesScope, @escaping (KotlinUnit?, String?) -> Void) -> Void
    @State private var scope = SeriesScope.one
    @State private var amount = ""
    @State private var unit = 1
    @State private var doing = Doing()
    @Environment(\.dismiss) private var close

    private let rules = Reminders.shared
    private var chosen: [KotlinInt] { value ?? usual }
    private var own: Int? { Int(amount).map { $0 * unit } }

    var body: some View {
        FormCard(title: "Когда напомнить", button: "Сохранить", ready: true, doing: doing) {
            doing.run { onSave(value, scope, $0) } then: { (_: KotlinUnit) in close() }
        } content: {
            Hint(text: "\(name), начало \(Dates.ahead(startsAt, moscow: moscow))\(moscow ? " по Москве" : ""). Напоминания придут всем участникам.")
            Flow {
                ForEach(rules.sorted(all: rules.PRESETS + chosen), id: \.intValue) { m in
                    let on = chosen.contains(m)
                    Tick(text: rules.label(minutes: m.int32Value), on: on) { value = rules.sorted(all: on ? chosen.filter { $0 != m } : chosen + [m]) }.disabled(!on && chosen.count >= Int(rules.MOST))
                }
            }
            FormLabel(text: "Своё время до начала")
            HStack(spacing: 10) {
                Field(label: "За") { TextField("", text: Binding { amount } set: { amount = String($0.filter(\.isNumber).prefix(4)) }).onest(16).keyboardType(.numberPad).accessibilityIdentifier("amount") }.frame(width: 104)
                Options(all: [("минут", 1), ("часов", 60), ("дней", 1440)], chosen: $unit)
            }
            LinkButton(title: "Добавить") { if let own { value = rules.sorted(all: chosen + [KotlinInt(int: Int32(own))]); amount = "" } }.disabled(!fits || chosen.count >= Int(rules.MOST))
            if own != nil && !fits { Hint(text: "От 1 минуты до 30 дней") }
            if chosen.isEmpty { Hint(text: "Напоминаний не будет") }
            let late = BookingDays.shared.missed(remind: chosen, startsAt: startsAt)
            if !late.isEmpty { Hint(text: "Уже не успеет: \(late.map { rules.label(minutes: $0.int32Value).lowercased() }.joined(separator: ", "))") }
            if value != nil { LinkButton(title: "Вернуть как обычно: \(rules.describe(all: usual))") { value = nil } }
            if series { SeriesChoice(title: "Каким встречам серии", scope: $scope) }
        }
    }

    private var fits: Bool { own.map { (1...Int(rules.EARLIEST)).contains($0) } ?? false }
}
