import QuazarCore
import SwiftUI

/// Одно сообщение — и отправленное, и ещё стоящее в очереди. Меню открывает долгое нажатие (FeedTable).
struct Bubble: View {
    let row: FeedRowBubble
    let model: ChatModel

    private var mine: Bool { row.mine }
    private var quiet: Color { free ? Tone.muted : mine ? Tone.outgoingMuted : Tone.muted }
    private var ink: Color { mine && !free ? Tone.outgoingText : Tone.text }
    private var file: FileRef? { (row.opened.content as? ContentFile)?.ref }
    private var round: Bool { file?.video?.round == true && file?.video?.thumb != nil }
    /// Кружок и стикер висят прямо на фоне чата, без пузыря.
    private var free: Bool { round || row.opened.content is ContentSticker }
    /// Фото или видео без подписей над ним прижимается к краю пузыря.
    private var bare: Bool { (row.opened.content is ContentPhotos || file?.video?.thumb != nil) && row.author == nil && row.opened.forwardedFrom == nil && row.replyPreview == nil }

    var body: some View {
        let shape = UnevenRoundedRectangle(topLeadingRadius: 20, bottomLeadingRadius: mine || !row.tail ? 20 : 6, bottomTrailingRadius: mine && row.tail ? 6 : 20, topTrailingRadius: 20)
        HStack(spacing: 0) {
            if mine { Spacer(minLength: 52) }
            VStack(alignment: mine ? .trailing : .leading, spacing: 3) {
                Hug { inside }
                    .background { if !free { if mine { shape.fill(Tone.outgoing) } else { shape.fill(Tone.incoming) } } }
                    .clipShape(shape).overlay { if !free { shape.strokeBorder(Tone.line) } }
                    .onTapGesture { if row.error != nil { model.menu = row } }
                if let error = row.error {
                    Hint(text: "Не отправлено: \(error). Нажмите на сообщение, чтобы повторить или удалить", color: Tone.danger)
                }
                if !row.reactions.isEmpty { reactions }
                if let star = row.star, star.replies > 0 { RepliesChip(count: Int(star.replies), fresh: Int(star.fresh)) { model.openBranch(row.key) } }
            }
            .frame(maxWidth: 480, alignment: mine ? .trailing : .leading)
            if !mine { Spacer(minLength: 52) }
        }
        .padding(.horizontal, 12).padding(.top, row.joined ? 3 : 8)
        .background(model.flash == row.key ? Tone.accent.opacity(0.28) : .clear).animation(.easeInOut(duration: 0.4), value: model.flash)
        .accessibilityElement(children: .contain).accessibilityAction(named: "Действия с сообщением") { model.menu = row }
    }

    @ViewBuilder private var inside: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let author = row.author { Text(author).onest(13, 600).foregroundStyle(Tone.accentText).lineLimit(1).padding(.horizontal, 12).padding(.bottom, 2) }
            if let from = row.opened.forwardedFrom { Text("Переслано от \(from)").onest(13).foregroundStyle(quiet).padding(.horizontal, 12).padding(.bottom, 2) }
            if let preview = row.replyPreview {
                Button { if let id = row.message?.replyTo?.id { model.jump(to: id) } } label: {
                    Quoted(author: row.replyAuthor ?? "Сообщение", text: preview, ink: ink, accent: mine ? Tone.readTick : Tone.accentText)
                        .background(Tone.accentText.opacity(0.14), in: .rect(cornerRadius: 12))
                }
                .buttonStyle(.plain).padding(.horizontal, 9).padding(.bottom, 6)
            }
            if let star = row.star, let poll = star.poll, let message = row.message { PollCard(part: star, poll: poll, message: message, model: model, ink: ink, quiet: quiet).padding(.horizontal, 12) }
            else if let part = row.star?.gathering, let message = row.message { GatheringCard(part: part, message: message, model: model, ink: ink, quiet: quiet).padding(.horizontal, 12) } else { content }
            if let link = row.opened.link { LinkCard(link: link, ink: ink, quiet: quiet).padding(.horizontal, 12).padding(.top, 6) }
        }
        .padding(.top, bare ? 4 : 9)
        HStack(spacing: 4) {
            if row.message?.editedAt != nil { Text("изменено").onest(11).foregroundStyle(quiet) }
            Text(Dates.time(row.createdAt)).onest(11).foregroundStyle(quiet)
            if let mark = row.mark { StatusMark(mark: mark, quiet: quiet, read: Tone.readTick) }
        }
        .padding(.leading, 12).padding(.trailing, 10).padding(.top, 2).padding(.bottom, 6)
    }

    @ViewBuilder private var content: some View {
        switch row.opened.content {
        case is ContentText: MarkupText(blocks: row.blocks, ink: ink, quiet: quiet).padding(.horizontal, 12)
        case let album as ContentPhotos:
            Photos(images: album.images, model: model).padding(.horizontal, 4)
            caption
        case let voice as ContentVoice: VoiceRow(ref: voice.ref, model: model, ink: ink, quiet: quiet).padding(.horizontal, 12)
        case let file as ContentFile:
            if let video = file.ref.video, let thumb = video.thumb { VideoCover(ref: file.ref, video: video, thumb: thumb, model: model).padding(.horizontal, round ? 0 : 4) }
            else { FileRow(ref: file.ref, model: model, ink: ink, quiet: quiet).padding(.horizontal, 12) }
            caption
        case let sticker as ContentSticker:
            StickerView(sticker: sticker, stickers: model.desk.stickers)
        case is ContentLocked: Label { Text("Сообщение пока не читается на этом устройстве").onest(15) } icon: { Image(systemName: "lock") }.foregroundStyle(quiet).padding(.horizontal, 12)
        default:
            VStack(alignment: .leading, spacing: 2) {
                Text("Сообщение нового вида").onest(16, 500).foregroundStyle(ink)
                Text("Откроется на сайте quazar-msg.ru").onest(13).foregroundStyle(quiet)
            }
            .padding(.horizontal, 12)
        }
    }

    @ViewBuilder private var caption: some View {
        if !row.blocks.isEmpty { MarkupText(blocks: row.blocks, ink: ink, quiet: quiet).padding(.horizontal, 12).padding(.top, 6) }
    }

    private var reactions: some View {
        HStack(spacing: 4) {
            ForEach(row.reactions, id: \.emoji) { r in
                Button { if let message = row.message { model.talk.react(message: message, emoji: r.emoji) } } label: {
                    HStack(spacing: 4) {
                        Text(r.emoji).font(.system(size: 16))
                        if r.count > 1 { Text("\(r.count)").onest(13, 600).foregroundStyle(r.mine ? Tone.onSelected : Tone.text) }
                    }
                    .padding(.horizontal, 9).padding(.vertical, 5).background(r.mine ? Tone.selected : Tone.surfaceHigh, in: .capsule).overlay { Capsule().strokeBorder(r.mine ? Tone.accent : Tone.line) }
                }
                .buttonStyle(.plain).accessibilityLabel("Реакция \(r.emoji), \(r.count)").accessibilityHint(r.mine ? "Снять реакцию" : "Поставить такую же")
            }
        }
    }
}

/// Столбик не шире своего содержимого: сообщение слева, время под ним справа.
private struct Hug: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let sizes = subviews.map { $0.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil)) }
        return CGSize(width: sizes.map(\.width).max() ?? 0, height: sizes.map(\.height).reduce(0, +))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for (i, view) in subviews.enumerated() {
            let size = view.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil))
            view.place(at: CGPoint(x: i == 0 ? bounds.minX : bounds.maxX - size.width, y: y), proposal: ProposedViewSize(size))
            y += size.height
        }
    }
}

struct Quoted: View {
    let author: String
    let text: String
    let ink: Color
    let accent: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(author).onest(13, 600).foregroundStyle(accent).lineLimit(1)
            Text(text).onest(13).foregroundStyle(ink).lineLimit(1)
        }
        .padding(.horizontal, 10).padding(.vertical, 5)
    }
}

// MARK: текст

struct MarkupText: View {
    let blocks: [any TextBlock]
    let ink: Color
    let quiet: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 6) { ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in part(block) } }.tint(ink == Tone.outgoingText ? ink : Tone.accentText)
    }

    private func part(_ block: any TextBlock) -> AnyView {
        switch block {
        case let p as TextBlockParagraph: AnyView(line(p.spans))
        case let code as TextBlockCode:
            AnyView(Text(code.text).font(.system(size: 14, design: .monospaced)).foregroundStyle(ink).padding(8).background(ink.opacity(0.1), in: .rect(cornerRadius: 8)))
        case let quote as TextBlockQuote:
            AnyView(VStack(alignment: .leading, spacing: 4) { ForEach(Array(quote.blocks.enumerated()), id: \.offset) { _, b in part(b) } }
                .padding(.leading, 11).overlay(alignment: .leading) { Rectangle().fill(quiet).frame(width: 3) })
        case let list as TextBlockItems:
            AnyView(VStack(alignment: .leading, spacing: 2) {
                ForEach(Array(list.items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(item.marker).onest(16).foregroundStyle(quiet)
                        line(item.spans)
                    }
                    .padding(.leading, CGFloat(item.depth) * 14)
                }
            })
        default: AnyView(EmptyView())
        }
    }

    private func line(_ spans: [TextSpan]) -> some View {
        var out = AttributedString()
        for span in spans {
            var piece = AttributedString(span.text)
            let code = span.marks.contains(.code)
            piece.font = code ? .system(size: 15, design: .monospaced) : Onest.scaled(16, span.marks.contains(.bold) ? 700 : 400, slanted: span.marks.contains(.italic))
            if code { piece.backgroundColor = ink.opacity(0.1) }
            if span.marks.contains(.strike) { piece.strikethroughStyle = .single }
            if span.marks.contains(.link) {
                piece.underlineStyle = .single
                piece.link = URL(string: span.text.lowercased().hasPrefix("http") ? span.text : "https://\(span.text)")
            }
            out += piece
        }
        return Text(out).foregroundStyle(ink).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
    }
}

private struct LinkCard: View {
    let link: LinkPreview
    let ink: Color
    let quiet: Color
    @Environment(\.openURL) private var open

    var body: some View {
        Button { if let url = URL(string: link.url) { open(url) } } label: {
            VStack(alignment: .leading, spacing: 1) {
                if !link.site.isEmpty { Text(link.site).onest(12).foregroundStyle(quiet).lineLimit(1) }
                Text(link.title).onest(14, 600).foregroundStyle(ink).lineLimit(2)
                if !link.description_.isEmpty { Text(link.description_).onest(13).foregroundStyle(quiet).lineLimit(3) }
            }
            .multilineTextAlignment(.leading).padding(.leading, 11).padding(.vertical, 2).overlay(alignment: .leading) { Capsule().fill(quiet).frame(width: 3) }
        }
        .buttonStyle(.plain).accessibilityAddTraits(.isLink)
    }
}

// MARK: вложения

private struct Photos: View {
    let images: [ImageRef]
    let model: ChatModel

    var body: some View {
        if images.count == 1 {
            let size = Self.fit(images[0])
            Photo(ref: images[0], model: model) { open(0) }.frame(width: size.width, height: size.height)
        } else {
            let rows = stride(from: 0, to: images.count, by: 2).map { Array($0..<min($0 + 2, images.count)) }
            VStack(spacing: 3) {
                ForEach(rows, id: \.self) { row in
                    HStack(spacing: 3) { ForEach(row, id: \.self) { i in Photo(ref: images[i], model: model) { open(i) }.frame(width: row.count == 1 ? 281 : 139, height: 139) } }
                }
            }
        }
    }

    private func open(_ index: Int) {
        model.look(images.enumerated().map { ($1.id, $1.key, "Фото \($0 + 1).\($1.mime == "image/png" ? "png" : $1.mime == "image/gif" ? "gif" : $1.mime == "image/webp" ? "webp" : "jpg")") }, at: index)
    }

    /// Место под фото известно заранее: лента не прыгает, когда оно загрузится.
    static func fit(_ ref: ImageRef) -> CGSize {
        let k = min(281 / ref.w, 360 / ref.h, 1)
        return CGSize(width: max(ref.w * k, 120), height: max(ref.h * k, 90))
    }
}

private struct Photo: View {
    let ref: ImageRef
    let model: ChatModel
    var hint = "Фото"
    let action: () -> Void
    @State private var picture: Pictures.Picture?
    @State private var attempt = 0

    var body: some View {
        Button { if case .failed = picture { attempt += 1 } else { action() } } label: {
            Color.gray.opacity(0.25).overlay {
                switch picture {
                case let .ready(image): Image(uiImage: image).resizable().scaledToFill()
                case .gone: Hint(text: "\(hint) больше не хранится", center: true).padding(8)
                case .failed: Hint(text: "Не загрузилось. Нажмите, чтобы повторить", center: true).padding(8)
                case nil: ProgressView()
                }
                if model.fetching == ref.id { ProgressView().controlSize(.large).tint(.white) }
            }
            .clipShape(.rect(cornerRadius: 16)).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityLabel(hint)
        .task(id: "\(ref.id) \(attempt)") {
            if let known = model.pictures.cached(ref.id) { picture = .ready(known); return }
            picture = nil
            picture = await model.pictures.photo(model.id, ref)
        }
    }
}

private struct VideoCover: View {
    let ref: FileRef
    let video: VideoMeta
    let thumb: ImageRef
    let model: ChatModel

    var body: some View {
        let size = video.round ? CGSize(width: 220, height: 220) : Photos.fit(thumb)
        let film = model.round?.id == ref.id ? model.round : nil
        Photo(ref: thumb, model: model, hint: video.round ? "Кружок" : "Видео") { if video.round { model.play(ref) } else { model.look([(ref.id, ref.key, ref.name)], at: 0) } }
            .overlay { if let film { FilmView(player: film.player).allowsHitTesting(false) } }
            .frame(width: size.width, height: size.height).clipShape(.rect(cornerRadius: video.round ? 110 : 16))
            .overlay {
                if film == nil || film?.paused == true {
                    Group { if model.fetching == ref.id { ProgressView().tint(.white) } else { Image(systemName: "play.fill").font(.system(size: 20)).foregroundStyle(.white) } }
                        .frame(width: 52, height: 52).background(.black.opacity(0.45), in: .circle).allowsHitTesting(false)
                }
                if let film { Ring(share: film.progress).allowsHitTesting(false) }
            }
            .overlay(alignment: video.round ? .bottom : .bottomLeading) {
                if video.dur > 0 {
                    Text(ContentCompanion.shared.duration(seconds: video.dur)).onest(12).foregroundStyle(.white).padding(.horizontal, 8).padding(.vertical, 3).background(.black.opacity(0.45), in: .capsule).padding(8).allowsHitTesting(false)
                }
            }
    }
}

private struct FileRow: View {
    let ref: FileRef
    let model: ChatModel
    let ink: Color
    let quiet: Color

    var body: some View {
        Button { model.look([(ref.id, ref.key, ref.name)], at: 0) } label: {
            HStack(spacing: 10) {
                Group { if model.fetching == ref.id { ProgressView().tint(ink) } else { Image(systemName: ref.isVideo ? "film" : "doc").font(.system(size: 18)) } }
                    .foregroundStyle(ink).frame(width: 42, height: 42).background(ink.opacity(0.14), in: .circle)
                VStack(alignment: .leading, spacing: 2) {
                    Text(ref.name).onest(15, 500).foregroundStyle(ink).lineLimit(2).multilineTextAlignment(.leading)
                    Text(Int64(ref.size).formatted(.byteCount(style: .file).locale(Locale(identifier: "ru_RU")))).onest(13).foregroundStyle(quiet)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityHint("Открыть файл")
    }
}
