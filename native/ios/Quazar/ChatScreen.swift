import PhotosUI
import QuazarCore
import QuickLook
import SwiftUI

struct ChatScreen: View {
    @Bindable var model: ChatModel
    @State private var away = false
    @State private var safety = false
    @State private var keys = false

    var body: some View {
        VStack(spacing: 0) {
            if let view = model.view {
                if view.trust?.state == .rekeyed, let peer = view.line.person {
                    Notice(text: "Собеседник сменил ключ шифрования. Так бывает, когда человек переустановил приложение или потерял телефон.", button: "Подробнее", onClose: { model.talks.dismissRekey(userId: peer.id) }) { safety = true }
                }
                if model.query != nil { SearchBar(model: model) }
                FeedTable(model: model, rows: view.rows, complete: view.complete, away: $away)
                    .overlay { if view.rows.isEmpty { Silence(view: view) } }
                    .overlay(alignment: .bottomTrailing) { if away, let newest = view.rows.first?.key { Down { model.jump(to: newest) } } }
                    .accessibilityHidden(model.query != nil).overlay { if model.query != nil { SearchResults(model: model) } }
                if model.query == nil { Bottom(model: model, view: view, onKeys: { keys = true }, onSafety: { safety = true }) }
            } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .background(Sky())
        .navigationBarTitleDisplayMode(.inline).toolbarBackground(Tone.surface, for: .navigationBar).toolbarBackground(.visible, for: .navigationBar)
        .toolbar { ToolbarItem(placement: .principal) { if let view = model.view { Head(view: view, pictures: model.pictures) { safety = true } } }
            ToolbarItem(placement: .topBarTrailing) {
                if let followed = model.view?.satellite?.followed?.boolValue {
                    Button(followed ? "Отписаться от ветки" : "Следить за веткой", systemImage: followed ? "bell.fill" : "bell") { model.star?.follow(on: !followed) }.tint(followed ? Tone.accentText : Tone.muted)
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                if model.view?.line.type == "direct", model.view?.line.person != nil { Button("Позвонить", systemImage: "phone") { model.desk.talking.dial(model.id) }.tint(Tone.muted) }
            }
            ToolbarItem(placement: .topBarTrailing) { if model.view?.satellite?.kind != .thread, model.view?.satellite?.visit != true, model.view != nil, model.query == nil { Button("Поиск в чате", systemImage: "magnifyingglass") { model.find("") }.tint(Tone.muted) } }
        }
        .sheet(item: $model.menu) { row in MessageMenu(model: model, row: row, type: model.view?.line.type ?? "", satellite: model.view?.satellite) }
        .sheet(isPresented: $keys) { KeysView(talks: model.talks) }
        .sheet(isPresented: $safety) { if let peer = model.view?.line.person { SafetyView(model: model, peer: peer) } }
        .sheet(isPresented: Binding { !model.picked.isEmpty } set: { if !$0 { model.picked = [] } }) { PickedView(model: model) }
        .quickLookPreview($model.looking, in: model.album)
        .onChange(of: model.looking) { _, now in if now == nil { ChatModel.forgetLooked() } }
    }
}

extension FeedRowBubble: @retroactive Identifiable { public var id: String { key } }

private struct Head: View {
    let view: ChatView
    let pictures: Pictures
    let onPerson: () -> Void

    var body: some View {
        let changed = view.trust?.state == .changed
        Button { if view.line.person != nil { onPerson() } } label: {
            HStack(spacing: 10) {
                if let satellite = view.satellite {
                    Image(systemName: satellite.kind.symbol).font(.system(size: 15, weight: .semibold)).foregroundStyle(Tone.accentText).frame(width: 34, height: 34).background(Tone.surfaceHigh, in: .circle)
                } else { ChatAvatar(line: view.line, size: 34, pictures: pictures) }
                VStack(alignment: .leading, spacing: 0) {
                    Text(view.satellite?.kind == .thread ? "Ветка" : view.line.title).onest(16, 600).foregroundStyle(Tone.text).lineLimit(1)
                    if !subtitle.isEmpty { Text(subtitle).onest(12).foregroundStyle(changed && view.connected && view.typing == nil ? Tone.danger : view.typing != nil || view.line.online ? Tone.online : Tone.muted).lineLimit(1) }
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityHint(view.line.person == nil ? "" : "Проверка шифрования").accessibilityIdentifier("chat-head")
    }

    private var subtitle: String {
        if !view.connected { return "соединяемся…" }
        if let satellite = view.satellite { return satellite.kind == .thread ? "в «\(view.line.title)»" : satellite.star }
        if let typing = view.typing { return view.line.type == "group" ? "\(typing) печатает…" : "печатает…" }
        switch view.line.type {
        case "saved": return "видите только вы"
        case "group": return "участников: \(view.members)"
        default: return view.trust?.state == .changed ? "ключ изменился" : Dates.presence(view.presence)
        }
    }
}

/// Почему в ленте пусто.
private struct Silence: View {
    let view: ChatView

    var body: some View {
        Group {
            if view.loading && view.connected { ProgressView().controlSize(.large) }
            else if view.error != nil || !view.connected { Hint(text: "Сообщения появятся, когда будет связь", center: true) }
            else if view.satellite?.visit == true { Hint(text: "Сообщений пока нет. Эту переписку видят только те, кому открыта ваша Комната.", center: true) }
            else if let satellite = view.satellite { Hint(text: satellite.closed == nil ? "Сообщений пока нет. Напишите первым" : "Объявлений пока нет", center: true) }
            else if view.line.type == "saved" { Hint(text: "Пишите сюда заметки и сохраняйте фото. Их видите только вы.", center: true) }
            else { Hint(text: view.encrypted ? "Сообщений пока нет. Чат зашифрован: прочитать его можете только вы и собеседник." : "Сообщений пока нет", center: true) }
        }
        .frame(maxWidth: 360).padding(32)
    }
}

private struct Down: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) { Image(systemName: "chevron.down").font(.system(size: 18, weight: .medium)).foregroundStyle(Tone.text).frame(width: 46, height: 46).background(Tone.surface, in: .circle).overlay { Circle().strokeBorder(Tone.line) } }
            .buttonStyle(.plain).padding(14).accessibilityLabel("К последним сообщениям")
    }
}

/// Низ экрана: поле ввода или причина, по которой писать нельзя.
private struct Bottom: View {
    @Bindable var model: ChatModel
    let view: ChatView
    let onKeys: () -> Void
    let onSafety: () -> Void
    @State private var recorder = Recorder()
    @State private var choosingPhoto = false
    @State private var choosingFile = false
    @State private var rounding = false
    @State private var stickering = false
    @State private var polling = false
    @State private var items: [PhotosPickerItem] = []
    @FocusState private var typing: Bool
    @Environment(\.scenePhase) private var phase

    var body: some View {
        VStack(spacing: 0) {
            if model.preparing { Going(text: "Готовим к отправке…") }
            if let upload = model.upload, let first = upload.what.first {
                if let error = upload.error {
                    HStack(spacing: 8) {
                        Hint(text: "\(first.failed): \(error)", color: Tone.danger)
                        Button("Повторить") { model.retryUpload() }.foregroundStyle(Tone.accentText)
                        Button("Не отправлять", systemImage: "xmark") { model.dropUpload() }.labelStyle(.iconOnly).foregroundStyle(Tone.muted).frame(width: 40, height: 40)
                    }
                    .padding(.horizontal, 16)
                } else { Going(text: first.going) }
            }
            if let rules = view.satellite?.rules { Notice(text: "Правила Звезды: \(rules)", button: "Принимаю, можно писать") { model.star?.acceptRules() }.padding(.bottom, 8) }
            else if let closed = view.satellite?.closed { Hint(text: closed, center: true).padding(16) }
            else if view.line.type == "news" { EmptyView() }
            else if view.line.type == "direct" && view.line.person == nil { Hint(text: "Собеседник удалил аккаунт. Написать ему нельзя.", center: true).padding(16) }
            else if view.encrypted && view.keys is KeyStatusNeedsKeys { MainButton(title: "Открыть переписку на этом устройстве", action: onKeys).padding(12) }
            // Черновик остаётся: подтвердит ключ — допишет.
            else if view.trust?.state == .changed { Notice(text: "Изменился ключ, который вы проверяли. Отправка остановлена, пока вы не сверите код.", button: "Что делать?", action: onSafety).padding(.bottom, 8) }
            else { writing }
        }
        .frame(maxWidth: 860)
        .photosPicker(isPresented: $choosingPhoto, selection: $items, maxSelectionCount: 6, matching: .any(of: [.images, .videos]))
        .onChange(of: items) { _, now in
            guard !now.isEmpty else { return }
            items = []
            Task { await model.take(now) }
        }
        .fullScreenCover(isPresented: $rounding) { RoundView { model.ship([$0]) } }
        .sheet(isPresented: $stickering) {
            StickerPanel(stickers: model.desk.stickers) { stickering = false; model.send($0) }.presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $polling) { NewPollView(model: model) }
        .fileImporter(isPresented: $choosingFile, allowedContentTypes: [.item]) { model.take(file: $0) }
        .onChange(of: phase) { _, now in if now == .background { recorder.pause() } }
        .onDisappear { recorder.drop() }
    }

    /// Кружков, голосовых и стикеров в Звёздах нет.
    private var plain: Bool { view.satellite != nil }

    @ViewBuilder private var writing: some View {
        if let extra = model.editing ?? model.replyTo {
            HStack(spacing: 4) {
                Quoted(author: model.editing != nil ? "Изменить сообщение" : extra.senderId == model.talks.me.id ? "Ответ себе" : "Ответ: \(name(of: extra))",
                       text: Payloads.shared.open(payload: extra.payload).content.preview(), ink: Tone.text, accent: Tone.accentText)
                    .frame(maxWidth: .infinity, alignment: .leading).background(Tone.surfaceHigh, in: .rect(cornerRadius: 14))
                Button("Отменить", systemImage: "xmark") { model.cancelExtra() }.labelStyle(.iconOnly).foregroundStyle(Tone.muted).frame(width: 44, height: 44)
            }
            .padding(.leading, 12).padding(.trailing, 8).padding(.top, 6)
            .onChange(of: extra.id, initial: true) { typing = true }
        }
        if recorder.state != .idle { recording } else { field }
    }

    private var field: some View {
        HStack(alignment: .bottom, spacing: 8) {
            HStack(alignment: .bottom, spacing: 0) {
                if model.editing == nil {
                    Menu {
                        Button("Фото или видео", systemImage: "photo") { choosingPhoto = true }
                        if !plain { Button("Кружок", systemImage: "video.circle") { typing = false; rounding = true } }
                        Button("Файл", systemImage: "doc") { choosingFile = true }
                        if view.satellite?.pollable == true { Button("Опрос", systemImage: "chart.bar") { typing = false; polling = true } }
                    } label: { Image(systemName: "plus").font(.system(size: 20)).foregroundStyle(Tone.muted).frame(width: 44, height: 48).contentShape(.rect) }
                        .disabled(!model.canAttach).accessibilityLabel("Прикрепить")
                }
                TextField("", text: $model.draft, prompt: Text(view.satellite?.kind == .thread ? "Ответить в ветке" : "Сообщение").foregroundStyle(Tone.muted), axis: .vertical)
                    .lineLimit(1...6).onest(16).foregroundStyle(Tone.text).focused($typing).padding(.vertical, 13).padding(.leading, model.editing == nil ? 2 : 16).padding(.trailing, model.editing == nil ? 0 : 14)
                    .onChange(of: model.draft) { model.typed() }.accessibilityLabel("Сообщение").accessibilityIdentifier("message")
                if model.editing == nil && !plain {
                    Button("Стикеры", systemImage: "face.smiling") { typing = false; stickering = true }.labelStyle(.iconOnly).font(.system(size: 20)).foregroundStyle(Tone.muted).frame(width: 44, height: 48)
                }
            }
            .frame(minHeight: 48).background(Tone.surfaceHigh, in: .rect(cornerRadius: 24))
            if model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && model.editing == nil && !plain {
                SendButton(symbol: "mic", label: "Записать голосовое") {
                    typing = false
                    Task { if let problem = await recorder.start() { model.desk.problem = problem } }
                }
                .disabled(!model.canAttach)
            } else {
                SendButton(symbol: model.editing == nil ? "paperplane.fill" : "checkmark", label: model.editing == nil ? "Отправить" : "Сохранить") { model.send() }
                    .keyboardShortcut(.return, modifiers: .command).disabled(model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
    }

    private var recording: some View {
        HStack(spacing: 10) {
            Button("Удалить запись", systemImage: "trash") { recorder.drop() }.labelStyle(.iconOnly).foregroundStyle(Tone.danger).frame(width: 44, height: 48)
            HStack(spacing: 10) {
                Circle().fill(recorder.state == .recording ? Tone.danger : Tone.muted).frame(width: 10, height: 10)
                Text(ContentCompanion.shared.duration(seconds: recorder.seconds)).onest(16, 500).monospacedDigit().foregroundStyle(Tone.text)
                HStack(spacing: 2) { ForEach(Array(recorder.levels.suffix(40).enumerated()), id: \.offset) { _, v in Capsule().fill(Tone.accentText).frame(width: 2, height: 3 + CGFloat(min(v, 1000)) / 1000 * 22) } }
                    .frame(maxWidth: .infinity, alignment: .trailing).frame(height: 26).clipped().accessibilityHidden(true)
            }
            .padding(.horizontal, 16).frame(minHeight: 48).background(Tone.surfaceHigh, in: .rect(cornerRadius: 24))
            SendButton(symbol: "paperplane.fill", label: "Отправить голосовое") {
                if let voice = recorder.finish() { model.ship([voice]) } else { model.desk.problem = "Запись слишком короткая" }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
    }

    private func name(of message: Message) -> String {
        for case let row as FeedRowBubble in view.rows where row.message?.senderId == message.senderId { if let author = row.author { return author } }
        return view.line.title
    }
}

private struct Going: View {
    let text: String

    var body: some View {
        HStack(spacing: 10) {
            ProgressView().controlSize(.small)
            Text(text).onest(14).foregroundStyle(Tone.muted)
            Spacer()
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
    }
}

private struct SendButton: View {
    let symbol: String
    let label: String
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) { Image(systemName: symbol).font(.system(size: 19, weight: .medium)).foregroundStyle(.white).frame(width: 48, height: 48).background(Tone.button, in: .circle) }
            .buttonStyle(.plain).opacity(enabled ? 1 : 0.45).accessibilityLabel(label)
    }
}

/// Последний взгляд на фото перед отправкой, с подписью.
private struct PickedView: View {
    @Bindable var model: ChatModel
    @State private var caption = ""

    var body: some View {
        Card(title: model.picked.count == 1 ? "Отправить фото" : "Отправить фото: \(model.picked.count)") {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: model.picked.count == 1 ? 1 : 2), spacing: 6) {
                ForEach(Array(model.picked.enumerated()), id: \.offset) { _, shot in
                    if let image = UIImage(data: shot.data) { Image(uiImage: image).resizable().scaledToFit().clipShape(.rect(cornerRadius: 16)).frame(maxHeight: 360) }
                }
            }
            Field(label: "Подпись") { TextField("", text: $caption, axis: .vertical).lineLimit(1...4).onest(16) }
            MainButton(title: "Отправить") {
                let shots = model.picked
                model.picked = []
                model.ship(shots, caption: caption)
            }
        }
    }
}

/// Что можно сделать с сообщением.
private struct MessageMenu: View {
    let model: ChatModel
    let row: FeedRowBubble
    let type: String
    let satellite: SatelliteView?
    @State private var all = false
    @State private var sure = false
    @State private var height: CGFloat = 320
    @Environment(\.dismiss) private var close

    /// Порядок и набор — web/src/chat/reactions.ts.
    private static let reactions = ["👍", "❤️", "🔥", "😂", "😮", "😢", "🎉", "👎", "🙏", "👏", "🤝", "💪", "💯", "🚀", "✅", "👀", "😍", "🥰", "😎", "🤔", "🤯", "😱", "😡", "😴"]

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                if let message = row.message { sent(message) } else { queued }
            }
            .padding(.top, 20).padding(.bottom, 8)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize).background(Tone.surface).presentationDetents([.height(height + 12)]).presentationDragIndicator(.visible)
        .confirmationDialog("Удалить у всех?", isPresented: $sure, titleVisibility: .visible) {
            Button("Удалить", role: .destructive) { if let message = row.message { run { model.talk.delete(message: message) } } }
        } message: { Text(satellite == nil ? "Сообщение пропадёт и у собеседника. Вернуть его нельзя." : row.star.map { $0.replies > 0 } == true ? "Сообщение пропадёт у всех участников Звезды вместе с веткой. Вернуть его нельзя." : "Сообщение пропадёт у всех участников Звезды. Вернуть его нельзя.") }
    }

    @ViewBuilder private var queued: some View {
        if row.error != nil { Item(symbol: "paperplane", title: "Отправить ещё раз") { run { model.talk.retry(key: row.key) } } }
        if let text = row.text { Item(symbol: "doc.on.doc", title: "Скопировать текст") { run { UIPasteboard.general.string = text } } }
        Item(symbol: "trash", title: "Не отправлять", danger: true) { run { model.talk.discard(key: row.key) } }
    }

    @ViewBuilder private func sent(_ message: Message) -> some View {
        let readable = !(row.opened.content is ContentLocked), writable = type != "news" && satellite?.visit != true
        if readable && writable {
            let mine = Set(row.reactions.filter(\.mine).map(\.emoji))
            // Своя реакция из дальних рядов видна сразу: иначе её не снять, не зная, где она.
            let wide = all || Self.reactions.dropFirst(7).contains(where: mine.contains)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 8), spacing: 4) {
                ForEach(wide ? Self.reactions : Array(Self.reactions.prefix(7)), id: \.self) { emoji in
                    Button { run { model.talk.react(message: message, emoji: emoji) } } label: {
                        Text(emoji).font(.system(size: 26)).frame(width: 42, height: 42).background(mine.contains(emoji) ? Tone.selected : .clear, in: .circle)
                    }
                    .buttonStyle(.plain)
                }
                if !wide { Button("Все реакции", systemImage: "chevron.down") { all = true }.labelStyle(.iconOnly).foregroundStyle(Tone.muted).frame(width: 42, height: 42) }
            }
            .padding(.horizontal, 12).padding(.bottom, 8)
            // В ветке цитат нет: всё и так об одном.
            if satellite?.kind != .thread { Item(symbol: "arrowshape.turn.up.left", title: "Ответить") { run { model.reply(to: message) } } }
            if satellite != nil && satellite?.kind != .thread { Item(symbol: "bubble.left.and.bubble.right", title: row.star.map { $0.replies > 0 } == true ? "Открыть ветку" : "Ответить в ветке") { run { model.openBranch(message.id) } } }
        }
        if let text = row.text { Item(symbol: "doc.on.doc", title: "Скопировать текст") { run { UIPasteboard.general.string = text } } }
        if row.mine && satellite?.visit != true && row.opened.content is ContentText && type != "support" && row.star?.poll == nil { Item(symbol: "pencil", title: "Изменить") { run { model.edit(row) } } }
        if writable && satellite == nil { Item(symbol: "eye.slash", title: "Удалить у себя") { run { model.talk.hide(message: message) } } }
        if (row.mine || satellite?.moderator == true) && writable && type != "saved" {
            Divider().padding(.horizontal, 24).padding(.vertical, 6)
            Item(symbol: "trash", title: "Удалить у всех", danger: true) { sure = true }
        }
    }

    private func run(_ action: () -> Void) { action(); close() }

    private struct Item: View {
        let symbol: String
        let title: String
        var danger = false
        let action: () -> Void

        var body: some View {
            Button(action: action) {
                HStack(spacing: 18) {
                    Image(systemName: symbol).font(.system(size: 18)).foregroundStyle(danger ? Tone.danger : Tone.accentText).frame(width: 26)
                    Text(title).onest(16, 500).foregroundStyle(danger ? Tone.danger : Tone.text)
                    Spacer()
                }
                .padding(.horizontal, 24).frame(minHeight: 50).contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
    }
}
