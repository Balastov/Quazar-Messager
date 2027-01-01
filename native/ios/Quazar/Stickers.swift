import Lottie
import QuazarCore
import SwiftUI

/// Наборы стикеров и разобранные анимации. Каталог приходит с сервера, файлы остаются в кэше ядра.
@MainActor @Observable
final class Stickers {
    private(set) var packs: [StickerPack] = []
    @ObservationIgnored private let talks: Talks
    @ObservationIgnored private let cache = NSCache<NSString, LottieAnimation>()
    @ObservationIgnored private nonisolated(unsafe) var watch: Watch?

    init(talks: Talks) {
        self.talks = talks
        cache.countLimit = 120
        watch = talks.watchStickers { [weak self] now in MainActor.assumeIsolated { self?.packs = now } }
    }

    deinit { watch?.stop() }

    /// Обновить каталог; текст — почему не вышло.
    func refresh() async -> String? { await withCheckedContinuation { back in talks.loadStickers { back.resume(returning: $0) } } }

    func cached(_ sticker: ContentSticker) -> LottieAnimation? { cache.object(forKey: key(sticker)) }

    func load(_ sticker: ContentSticker) async -> LottieAnimation? {
        if let known = cached(sticker) { return known }
        let data: Data? = await withCheckedContinuation { back in talks.sticker(pack: sticker.pack, id: sticker.id) { back.resume(returning: $0) } }
        guard let data, let drawing = await Task.detached(priority: .userInitiated, operation: { try? LottieAnimation.from(data: data) }).value else { return nil }
        cache.setObject(drawing, forKey: key(sticker))
        return drawing
    }

    private func key(_ sticker: ContentSticker) -> NSString { "\(sticker.pack)/\(sticker.id)" as NSString }
}

/// Стикер в чате: играет, пока виден.
struct StickerView: View {
    let sticker: ContentSticker
    let stickers: Stickers
    @State private var attempt = 0

    var body: some View {
        StickerDrawing(sticker: sticker, emoji: sticker.emoji, stickers: stickers, playing: true, emojiSize: 88, attempt: attempt)
            .frame(width: 160, height: 160).contentShape(.rect).onTapGesture { attempt += 1 }
            .accessibilityElement().accessibilityLabel(sticker.preview()).accessibilityIdentifier("sticker")
    }
}

/// Пока рисунка нет (или он не загрузился), на его месте обычный эмодзи.
private struct StickerDrawing: View {
    let sticker: ContentSticker
    let emoji: String?
    let stickers: Stickers
    let playing: Bool
    let emojiSize: CGFloat
    var attempt = 0
    @State private var drawing: LottieAnimation?
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        ZStack {
            if let drawing = drawing ?? stickers.cached(sticker) {
                // На первом кадре многие лица ещё без выражения: стоячий стикер показываем с середины.
                LottieView(animation: drawing).playbackMode(playing && !still ? .playing(.fromProgress(0, toProgress: 1, loopMode: .loop)) : .paused(at: .progress(0.5)))
                    .backgroundBehavior(.pauseAndRestore).resizable().scaledToFit()
            } else if let emoji { Text(emoji).font(.system(size: emojiSize)) }
            else { Text("Стикер").onest(15).foregroundStyle(Tone.muted) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity).allowsHitTesting(false)
        .task(id: "\(sticker.pack)/\(sticker.id) \(attempt)") { drawing = await stickers.load(sticker) }
    }
}

struct StickerPanel: View {
    let stickers: Stickers
    let onPick: (ContentSticker) -> Void
    @State private var problem: String?
    @State private var attempt = 0

    var body: some View {
        ScrollView {
            if stickers.packs.isEmpty {
                VStack(spacing: 8) {
                    if let problem { Hint(text: problem, center: true); LinkButton(title: "Повторить") { attempt += 1 } } else { ProgressView().controlSize(.large) }
                }
                .frame(maxWidth: .infinity, minHeight: 240).padding(24)
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 72), spacing: 0)], spacing: 0) {
                ForEach(stickers.packs, id: \.id) { pack in
                    Section {
                        ForEach(pack.stickers, id: \.id) { info in
                            let sticker = ContentSticker(pack: pack.id, id: info.id)
                            Button { onPick(sticker) } label: {
                                StickerDrawing(sticker: sticker, emoji: info.emoji.isEmpty ? nil : info.emoji, stickers: stickers, playing: false, emojiSize: 34)
                                    .padding(8).aspectRatio(1, contentMode: .fit).contentShape(.rect)
                            }
                            .buttonStyle(.plain).accessibilityLabel(info.emoji.isEmpty ? "Стикер" : "Стикер \(info.emoji)")
                        }
                    } header: { Title(pack: pack) }
                }
            }
            .padding(.horizontal, 12).padding(.top, 20).padding(.bottom, 12)
        }
        .background(Tone.surface)
        .task(id: attempt) { problem = nil; problem = await stickers.refresh() }
    }

    /// Автора и лицензию показываем рядом со стикерами: этого требует CC BY.
    private struct Title: View {
        let pack: StickerPack

        var body: some View {
            VStack(alignment: .leading, spacing: 2) {
                Text(pack.title).onest(17, 600).foregroundStyle(Tone.text)
                HStack(spacing: 4) {
                    Text([pack.author, pack.license].contains("") ? pack.author : "\(pack.author) ·").onest(13).foregroundStyle(Tone.muted)
                    if pack.licenseUrl.hasPrefix("https://"), let url = URL(string: pack.licenseUrl) { Link(pack.license, destination: url).onest(13).tint(Tone.accentText) }
                    else { Text(pack.license).onest(13).foregroundStyle(Tone.muted) }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 6).padding(.vertical, 8)
        }
    }
}
