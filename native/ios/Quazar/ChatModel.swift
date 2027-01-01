import AVFoundation
import PhotosUI
import QuazarCore
import SwiftUI
import UniformTypeIdentifiers

/// Что выбрано для отправки.
enum Outgoing {
    case photos([Shot], caption: String)
    case video(Data, name: String, meta: VideoMeta, cover: Shot?)
    case file(Data, name: String, mime: String)
    case voice(Data, seconds: Double, levels: [Int])

    var going: String { switch self { case .photos: "Отправляем фото…"; case let .video(_, _, meta, _): meta.round ? "Отправляем кружок…" : "Отправляем видео…"; case .file: "Отправляем файл…"; case .voice: "Отправляем голосовое…" } }
    var failed: String { switch self { case .photos: "Фото не отправлено"; case let .video(_, _, meta, _): meta.round ? "Кружок не отправлен" : "Видео не отправлено"; case .file: "Файл не отправлен"; case .voice: "Голосовое не отправлено" } }
}

/// Вложения уходят по порядку, пока человек пишет дальше; не вышло — остаток ждёт решения.
struct Upload {
    var what: [Outgoing]
    let replyTo: Message?
    var error: String?
}

/// Один чат: что на экране, что набрано и что уходит. Черновик живёт, пока открыто приложение.
@MainActor @Observable
final class ChatModel {
    let id: String
    unowned let desk: Desk
    private(set) var view: ChatView?
    var draft = ""
    private(set) var replyTo: Message?
    private(set) var editing: Message?
    /// Выбранные фото, ещё не отправленные.
    var picked: [Shot] = []
    var preparing = false
    private(set) var upload: Upload?
    /// Сообщение, у которого открыли меню.
    var menu: FeedRowBubble?
    /// Сообщение, к которому перешли: подсвечено.
    private(set) var flash: String?
    /// Куда перейти в ленте.
    var target: String?
    /// Файл, открытый на просмотр, и соседние с ним.
    var looking: URL?
    private(set) var album: [URL] = []
    private(set) var fetching: String?
    /// Что ищут в чате; nil — поиск закрыт.
    private(set) var query: String?
    private(set) var findings: Findings?
    private(set) var deepening = false
    /// Кружок, который сейчас играет в ленте.
    private(set) var round: RoundFilm?
    @ObservationIgnored private var draftBeforeEdit = ""
    @ObservationIgnored private var search: Watch?
    @ObservationIgnored private var watch: Watch?

    var talks: Talks { desk.talks }
    var pictures: Pictures { desk.pictures }
    var canAttach: Bool { !preparing && (upload == nil || upload?.error != nil) }

    init(id: String, desk: Desk) {
        self.id = id
        self.desk = desk
    }

    /// Чат перед глазами: его сообщения прочитаны.
    func appear() {
        if watch == nil {
            watch = talks.watchChat(chatId: id) { [weak self] now in MainActor.assumeIsolated { self?.show(now) } }
        }
        talks.enter(chatId: id)
    }

    func hide() { talks.leave(chatId: id) }

    func disappear() {
        hide()
        closeRound()
        find(nil)
        watch?.stop()
        watch = nil
    }

    private func show(_ now: ChatView?) {
        // Чата не стало: его удалили на другом устройстве.
        if now == nil { if desk.list.loaded, desk.open == id { desk.open = nil }; return }
        view = now
        // Сообщение из очереди ушло, пока меню открыто: «Не отправлять» уже неправда.
        if let open = menu, open.message == nil, now?.rows.contains(where: { $0.key == open.key }) == false { menu = nil }
    }

    // MARK: набор

    func typed() { if editing == nil, !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { talks.typing(chatId: id) } }

    func reply(to message: Message) { cancelEdit(); replyTo = message }

    func edit(_ row: FeedRowBubble) {
        guard let message = row.message, let text = row.text else { return }
        if editing == nil { draftBeforeEdit = draft }
        replyTo = nil
        editing = message
        draft = text
    }

    func cancelExtra() { if editing != nil { cancelEdit() } else { replyTo = nil } }

    private func cancelEdit() {
        guard editing != nil else { return }
        editing = nil
        draft = draftBeforeEdit
        draftBeforeEdit = ""
    }

    func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        if let message = editing {
            talks.edit(message: message, text: text)
            cancelEdit()
            return
        }
        talks.send(chatId: id, text: text, replyTo: replyTo)
        draft = ""
        replyTo = nil
    }

    // MARK: лента

    func jump(to key: String) { target = key }

    func arrived(_ key: String) {
        flash = key
        Task { try? await Task.sleep(for: .seconds(1.2)); if flash == key { flash = nil } }
    }

    // MARK: поиск

    /// nil — закрыть поиск.
    func find(_ text: String?) {
        guard text != query else { return }
        query = text
        search?.stop()
        search = nil
        guard let text else { findings = nil; return }
        search = talks.watchSearch(chatId: id, query: text) { [weak self] now in MainActor.assumeIsolated { if let self, self.query != nil { self.findings = now } } }
    }

    /// Искать дальше в прошлом.
    func deeper() {
        guard !deepening else { return }
        deepening = true
        talks.deeper(chatId: id) { [weak self] error in
            MainActor.assumeIsolated {
                self?.deepening = false
                if let error { self?.desk.problem = error }
            }
        }
    }

    // MARK: отправка вложений

    func send(_ sticker: ContentSticker) {
        talks.sendSticker(chatId: id, pack: sticker.pack, id: sticker.id, replyTo: replyTo)
        replyTo = nil
    }

    func ship(_ what: [Outgoing]) {
        guard !what.isEmpty else { return }
        upload = Upload(what: what, replyTo: replyTo)
        replyTo = nil
        next()
    }

    func retryUpload() { upload?.error = nil; next() }
    func dropUpload() { upload = nil }

    private func next() {
        guard let now = upload, let first = now.what.first else { upload = nil; return }
        let done: (String?) -> Void = { [weak self] error in
            MainActor.assumeIsolated {
                guard let self, self.upload != nil else { return }
                if let error { self.upload?.error = error; return }
                self.upload?.what.removeFirst()
                self.next()
            }
        }
        switch first {
        case let .photos(shots, caption): talks.sendPhotos(chatId: id, shots: shots, caption: caption, replyTo: now.replyTo, done: done)
        case let .video(data, name, meta, cover): talks.sendFile(chatId: id, data: data, name: name, mime: "video/mp4", video: meta, cover: cover, replyTo: now.replyTo, done: done)
        case let .file(data, name, mime): talks.sendFile(chatId: id, data: data, name: name, mime: mime, video: nil, cover: nil, replyTo: now.replyTo, done: done)
        case let .voice(data, seconds, levels): talks.sendVoice(chatId: id, data: data, seconds: seconds, levels: levels.map { KotlinInt(int: Int32($0)) }, replyTo: now.replyTo, done: done)
        }
    }

    /// Фото уйдут одним альбомом после последнего взгляда, видео — сразу, каждое своим сообщением.
    func take(_ items: [PhotosPickerItem]) async {
        guard !items.isEmpty else { return }
        preparing = true
        defer { preparing = false }
        var shots: [Shot] = [], videos: [Outgoing] = []
        for item in items {
            if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }) {
                if let film = try? await item.loadTransferable(type: Film.self), let ready = await film.pack() { videos.append(ready) } else { desk.problem = "Не получилось прочитать видео" }
            } else if let data = try? await item.loadTransferable(type: Data.self), let shot = await Task.detached(operation: { Shrink.shot(data) }).value { shots.append(shot) }
            else { desk.problem = "Не получилось прочитать фото" }
        }
        picked = shots
        if !videos.isEmpty { ship(videos) }
    }

    func take(file: Result<URL, any Error>) {
        guard case let .success(url) = file else { return }
        preparing = true
        Task {
            defer { preparing = false }
            let data: Data? = await Task.detached {
                let allowed = url.startAccessingSecurityScopedResource()
                defer { if allowed { url.stopAccessingSecurityScopedResource() } }
                return try? Data(contentsOf: url)
            }.value
            guard let data else { desk.problem = "Не получилось прочитать файл"; return }
            ship([.file(data, name: url.lastPathComponent, mime: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream")])
        }
    }

    // MARK: просмотр вложений

    /// Расшифрованное лежит в папке временных файлов, только пока открыто.
    func look(_ files: [(id: String, key: String, name: String)], at index: Int) {
        guard fetching == nil else { return }
        fetching = files[index].id
        Task {
            defer { fetching = nil }
            var urls: [URL] = []
            var chosen: URL?
            for (i, file) in files.enumerated() {
                let (url, problem) = await unpack(file, into: "look")
                guard let url else { if i == index { desk.problem = problem; return }; continue }
                urls.append(url)
                if i == index { chosen = url }
            }
            album = urls
            looking = chosen
        }
    }

    private func unpack(_ file: (id: String, key: String, name: String), into folder: String) async -> (URL?, String?) {
        let loaded = await pictures.attachment(id, file.id, file.key)
        guard let data = loaded.data else { return (nil, loaded.error ?? "Файл больше не хранится") }
        let url = FileManager.default.temporaryDirectory.appending(path: "\(folder)/\(file.id)/\(file.name)")
        let written = await Task.detached {
            (try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)) != nil
                && (try? data.write(to: url, options: [.atomic, .completeFileProtection])) != nil
        }.value
        return written ? (url, nil) : (nil, "Не хватает места, чтобы открыть файл")
    }

    /// Кружок играет в ленте; ещё одно нажатие — пауза.
    func play(_ ref: FileRef) {
        if let round, round.id == ref.id { round.toggle(); return }
        guard fetching == nil else { return }
        closeRound()
        Player.shared.stop()
        fetching = ref.id
        Task {
            defer { fetching = nil }
            let (url, problem) = await unpack((ref.id, ref.key, ref.name), into: "round")
            guard let url else { desk.problem = problem; return }
            // Пока кружок загружался, чат закрыли.
            guard watch != nil else { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()); return }
            round = RoundFilm(id: ref.id, file: url) { [weak self] in self?.closeRound() }
        }
    }

    func closeRound() { round?.close(); round = nil }

    static func forgetLooked() { try? FileManager.default.removeItem(at: FileManager.default.temporaryDirectory.appending(path: "look")) }
}

/// Видео из «Фото»: копия, которую можно пережать. Сайт и Android понимают mp4 с H.264.
struct Film: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { received in
            let copy = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).\(received.file.pathExtension)")
            try FileManager.default.copyItem(at: received.file, to: copy)
            return Film(url: copy)
        }
    }

    func pack() async -> Outgoing? {
        let out = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).mp4")
        defer { for file in [url, out] { try? FileManager.default.removeItem(at: file) } }
        guard let export = AVAssetExportSession(asset: AVURLAsset(url: url), presetName: AVAssetExportPreset1280x720) else { return nil }
        export.outputURL = out
        export.outputFileType = .mp4
        export.shouldOptimizeForNetworkUse = true
        // Место съёмки собеседнику не уходит.
        export.metadataItemFilter = .forSharing()
        await export.export()
        return export.status == .completed ? await Self.read(out, name: "Видео.mp4", round: false) : nil
    }

    /// Готовый mp4 с размерами, длительностью и обложкой.
    static func read(_ file: URL, name: String, round: Bool) async -> Outgoing? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        let asset = AVURLAsset(url: file)
        guard let track = try? await asset.loadTracks(withMediaType: .video).first, let (natural, turn) = try? await track.load(.naturalSize, .preferredTransform) else { return nil }
        let size = natural.applying(turn)
        let length = (try? await asset.load(.duration).seconds) ?? 0
        let frames = AVAssetImageGenerator(asset: asset)
        frames.appliesPreferredTrackTransform = true
        frames.maximumSize = CGSize(width: 900, height: 900)
        let cover = (try? await frames.image(at: .zero).image).flatMap { Shrink.shot(UIImage(cgImage: $0)) }
        let meta = VideoMeta(w: abs(size.width), h: abs(size.height), dur: length, thumb: nil, round: round)
        return .video(data, name: name, meta: meta, cover: cover)
    }
}
