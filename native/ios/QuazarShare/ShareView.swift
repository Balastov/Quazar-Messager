import QuazarCore
import SwiftUI

struct ShareView: View {
    @Bindable var parcel: Parcel
    @State private var query = ""
    @State private var chosen: String?

    var body: some View {
        NavigationStack {
            Group { if let dead = parcel.dead { Nothing(text: dead) } else { chats } }
                .background(Sky())
                .navigationTitle("Кому отправить?").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Отмена") { parcel.cancel() }.disabled(parcel.sending) } }
        }
    }

    private var chats: some View {
        List {
            ForEach(parcel.found(query), id: \.id) { line in
                Button { chosen = line.id } label: {
                    HStack(spacing: 14) {
                        if let pictures = parcel.pictures { ChatAvatar(line: line, size: 44, pictures: pictures) }
                        Text(line.title).onest(16, 500).foregroundStyle(Tone.text).lineLimit(1)
                        Spacer(minLength: 0)
                        if chosen == line.id { Image(systemName: "checkmark.circle.fill").font(.system(size: 22)).foregroundStyle(Tone.accentText) }
                    }
                    .frame(minHeight: 60).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityIdentifier("target-\(line.title)").accessibilityAddTraits(chosen == line.id ? .isSelected : [])
                .listRowBackground(Color.clear).listRowSeparator(.hidden).listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
            }
        }
        .listStyle(.plain).scrollContentBackground(.hidden).scrollDismissesKeyboard(.interactively)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Поиск чата")
        .overlay {
            if parcel.talks == nil { ProgressView().controlSize(.large) }
            else if parcel.found(query).isEmpty { Hint(text: query.isEmpty ? "Чатов пока нет" : "Такого чата нет", center: true).padding(32) }
        }
        .disabled(parcel.sending)
        .safeAreaInset(edge: .bottom, spacing: 0) { bottom }
    }

    private var bottom: some View {
        VStack(alignment: .leading, spacing: 12) {
            if parcel.reading { HStack(spacing: 10) { ProgressView(); Hint(text: "Готовим к отправке…") } }
            else if !parcel.about.isEmpty { Text(parcel.about).onest(14, 500).foregroundStyle(Tone.lead).lineLimit(2).accessibilityIdentifier("parcel") }
            TextField(parcel.files.isEmpty ? "Сообщение" : "Добавить подпись", text: $parcel.text, axis: .vertical).onest(16).foregroundStyle(Tone.text).lineLimit(1...4)
                .padding(.horizontal, 16).padding(.vertical, 12).background(Tone.surfaceHigh, in: .rect(cornerRadius: 20)).disabled(parcel.sending).accessibilityIdentifier("words")
            if let problem = parcel.problem { Hint(text: problem, color: Tone.danger) }
            MainButton(title: "Отправить", busy: parcel.sending) { if let chosen { parcel.send(to: chosen) } }.disabled(chosen == nil || !parcel.ready).accessibilityIdentifier("deliver")
        }
        .padding(16).background(Tone.surface)
    }
}

private struct Nothing: View {
    let text: String

    var body: some View {
        VStack(spacing: 16) {
            GlowingMark(size: 88)
            Hint(text: text, center: true)
        }
        .padding(32).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
