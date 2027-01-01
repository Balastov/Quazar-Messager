import QuazarCore
import SwiftUI

/// Поле поиска над лентой.
struct SearchBar: View {
    @Bindable var model: ChatModel
    @FocusState private var typing: Bool

    var body: some View {
        HStack(spacing: 4) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Tone.muted).accessibilityHidden(true)
                TextField("", text: Binding { model.query ?? "" } set: { model.find($0) }, prompt: Text(model.star == nil ? "Поиск в этом чате" : "Поиск в этой переписке").foregroundStyle(Tone.muted))
                    .onest(16).foregroundStyle(Tone.text).focused($typing).submitLabel(.search).autocorrectionDisabled()
                    .accessibilityLabel("Поиск в этом чате").accessibilityIdentifier("chat-search")
            }
            .padding(.horizontal, 14).frame(minHeight: 44).background(Tone.surfaceHigh, in: .capsule)
            Button("Закрыть поиск", systemImage: "xmark") { model.find(nil) }.labelStyle(.iconOnly).foregroundStyle(Tone.muted).frame(width: 44, height: 44)
        }
        .padding(.leading, 12).padding(.trailing, 4).padding(.vertical, 8)
        .onAppear { typing = true }
    }
}

/// Найденное. Сначала ищем в загруженной ленте, а по кнопке — глубже в истории.
struct SearchResults: View {
    let model: ChatModel

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                if let hits = model.findings?.hits {
                    ForEach(hits, id: \.id) { hit in
                        Button { model.show(hit) } label: { Row(hit: hit) }.buttonStyle(.plain).accessibilityIdentifier("hit")
                    }
                    status(hits.count)
                } else if let error = model.findings?.error { Hint(text: error, color: Tone.danger).padding(16) }
                else if model.findings?.served == true, (model.query ?? "").trimmingCharacters(in: .whitespaces).count >= 2 { ProgressView().padding(24) }
                else { Hint(text: "Введите хотя бы две буквы.").padding(16) }
            }
            .frame(maxWidth: 860).frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively).background(Tone.background)
    }

    @ViewBuilder private func status(_ count: Int) -> some View {
        let whole = model.findings?.complete == true
        let found = count == 0 ? "Ничего не нашлось" : "Найдено: \(count)"
        VStack(spacing: 8) {
            Hint(text: model.findings?.served == true ? found : whole ? "\(found). Просмотрена вся история" : "\(found) в загруженных сообщениях", center: true)
            if model.deepening { ProgressView() } else if !whole { LinkButton(title: model.findings?.served == true ? "Показать ещё" : "Искать глубже в истории") { model.deeper() } }
        }
        .padding(16)
    }

    private struct Row: View {
        let hit: Found

        var body: some View {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 8) {
                    Text(hit.root == nil ? hit.author : "\(hit.author), в ветке").onest(13, 600).foregroundStyle(Tone.accentText).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                    Text(Dates.brief(hit.at)).onest(12).foregroundStyle(Tone.muted)
                }
                Text(marked).onest(15).foregroundStyle(Tone.text).lineLimit(3).multilineTextAlignment(.leading)
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).padding(.horizontal, 16).padding(.vertical, 8).contentShape(.rect)
        }

        private var marked: AttributedString {
            hit.parts.reduce(into: AttributedString()) { out, part in
                var piece = AttributedString(part.text)
                if part.hit { piece.backgroundColor = Tone.selected; piece.foregroundColor = Tone.onSelected; piece.font = Onest.scaled(15, 600) }
                out += piece
            }
        }
    }
}
