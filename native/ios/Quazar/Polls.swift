import QuazarCore
import SwiftUI

/// Опрос в ленте Спутника.
struct PollCard: View {
    let part: StarPart
    let poll: Poll
    let message: Message
    let model: ChatModel
    let ink: Color
    let quiet: Color
    /// В опросе с несколькими ответами сначала выбирают, потом голосуют.
    @State private var picked: Set<Int> = []

    private var mine: Set<Int> { Set(poll.myVotes.map(\.intValue)) }
    private var results: Bool { !mine.isEmpty || poll.closed }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(poll.question).onest(16, 600).foregroundStyle(ink).fixedSize(horizontal: false, vertical: true)
            Text([poll.anonymous ? "Анонимный опрос" : "Открытый опрос", poll.multiple ? "можно несколько" : nil, poll.closed ? "закрыт" : poll.closesAt.map { "до \(Dates.until($0))" }].compactMap { $0 }.joined(separator: ", "))
                .onest(13).foregroundStyle(quiet)
            ForEach(Array(poll.options.enumerated()), id: \.offset) { at, option in row(at, option) }
            if !picked.isEmpty && mine.isEmpty { MainButton(title: "Проголосовать") { vote(picked); picked = [] } }
            HStack {
                Text("\(poll.totalVoters) \(plural(Int(poll.totalVoters), "голос", "голоса", "голосов"))").onest(13).foregroundStyle(quiet)
                Spacer(minLength: 8)
                if part.closable { Button("Закрыть опрос") { model.star?.closePoll(message: message) }.buttonStyle(.plain).onest(13, 600).foregroundStyle(ink).frame(minHeight: 36) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).transaction { $0.animation = nil }
    }

    private func row(_ at: Int, _ option: PollOption) -> some View {
        let chosen = mine.contains(at) || picked.contains(at)
        let top = max(1, poll.options.map { Int($0.votes) }.max() ?? 1)
        let names = at < part.voters.count ? part.voters[at] : []
        let shape = RoundedRectangle(cornerRadius: 14)
        return Button { tap(at) } label: {
            HStack(spacing: 10) {
                Image(systemName: poll.multiple ? chosen ? "checkmark.square.fill" : "square" : chosen ? "largecircle.fill.circle" : "circle").font(.system(size: 18)).foregroundStyle(ink.opacity(0.8))
                VStack(alignment: .leading, spacing: 1) {
                    Text(option.text).onest(15).foregroundStyle(ink).multilineTextAlignment(.leading)
                    if results && !names.isEmpty { Text(names.joined(separator: ", ")).onest(12).foregroundStyle(quiet).lineLimit(1).transition(.identity) }
                }
                Spacer(minLength: 4)
                // Без переходов: в ячейке таблицы появившийся текст так и оставался прозрачным.
                Text("\(option.votes)").onest(14, 600).foregroundStyle(ink).opacity(results ? 1 : 0).accessibilityHidden(!results)
            }
            .padding(.horizontal, 12).padding(.vertical, 7).frame(minHeight: 48)
            .background(alignment: .leading) {
                ZStack(alignment: .leading) {
                    ink.opacity(0.06)
                    if results { GeometryReader { box in Tone.accent.opacity(0.28).frame(width: box.size.width * CGFloat(option.votes) / CGFloat(top)) } }
                }
            }
            .clipShape(shape).overlay { shape.strokeBorder(ink.opacity(chosen ? 0.7 : 0.18)) }.contentShape(.rect)
        }
        .buttonStyle(.plain).disabled(poll.closed).accessibilityAddTraits(chosen ? .isSelected : []).accessibilityIdentifier("option")
    }

    private func tap(_ at: Int) {
        if !poll.multiple { vote(mine.contains(at) ? [] : [at]) }
        else if !mine.isEmpty { vote(mine.symmetricDifference([at])) }
        else { picked.formSymmetricDifference([at]) }
    }

    private func vote(_ options: Set<Int>) { model.star?.vote(message: message, options: options.sorted().map { KotlinInt(int: Int32($0)) }) }
}

/// Ветка под сообщением.
struct RepliesChip: View {
    let count: Int
    let fresh: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Image(systemName: "bubble.left.and.bubble.right").font(.system(size: 13)).foregroundStyle(Tone.accentText)
                Text("\(count) \(plural(count, "ответ", "ответа", "ответов"))").onest(14, 600).foregroundStyle(Tone.accentText)
                if fresh > 0 { Text("+\(fresh)").onest(14, 600).foregroundStyle(Tone.online) }
            }
            .padding(.horizontal, 12).frame(minHeight: 36).background(Tone.surfaceHigh, in: .capsule).overlay { Capsule().strokeBorder(Tone.line) }.contentShape(.capsule)
        }
        .buttonStyle(.plain).accessibilityHint("Открыть ветку").accessibilityIdentifier("replies")
    }
}
