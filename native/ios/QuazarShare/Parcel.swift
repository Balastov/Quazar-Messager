import QuazarCore
import SwiftUI
import UniformTypeIdentifiers

/// Что прислали, кому отправить и как идут дела.
@MainActor @Observable
final class Parcel {
    /// Системе расширение не должно стоить больше 120 МБ памяти, а файл на время шифрования лежит в ней в нескольких копиях.
    nonisolated static let limit = 20 * 1024 * 1024

    private(set) var talks: Talks?
    private(set) var pictures: Pictures?
    private(set) var lines: [ChatLine] = []
    /// Почему отправить отсюда нельзя.
    private(set) var dead: String?
    private(set) var reading = true
    private(set) var sending = false
    private(set) var problem: String?
    private(set) var files: [Outgoing] = []
    var text = ""
    private let close: (Bool) -> Void
    private let core = Vault.courier()
    @ObservationIgnored private var watch: Watch?

    init(items: [NSExtensionItem], close: @escaping (Bool) -> Void) {
        self.close = close
        core.open { [weak self] talks, error in MainActor.assumeIsolated { self?.open(talks, error) } }
        Task { await read(items) }
    }

    /// «3 фото, 1 видео»
    var about: String {
        var photos = 0, videos = 0, names: [String] = []
        for one in files {
            switch one {
            case let .photos(shots, _): photos += shots.count
            case .video: videos += 1
            case let .file(_, name, _): names.append(name)
            case .voice: break
            }
        }
        return [photos > 0 ? "\(photos) фото" : nil, videos > 0 ? "\(videos) видео" : nil, names.count > 2 ? "файлов: \(names.count)" : names.isEmpty ? nil : names.joined(separator: ", ")].compactMap { $0 }.joined(separator: ", ")
    }

    var ready: Bool { !reading && !sending && (!files.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) }

    /// Писать в новости и удалившему аккаунт нельзя.
    func found(_ query: String) -> [ChatLine] {
        let all = lines.filter { $0.type != "news" && ($0.type != "direct" || $0.person != nil) }
        return query.trimmingCharacters(in: .whitespaces).isEmpty ? all : all.filter { $0.matches(query: query) }
    }

    func cancel() { close(false) }

    private func open(_ talks: Talks?, _ error: String?) {
        guard let talks else { dead = error ?? "Не получилось открыть чаты"; return }
        pictures = Pictures(talks: talks)
        watch = talks.watchList { [weak self] now in MainActor.assumeIsolated { self?.lines = now.lines } }
        self.talks = talks
    }

    // MARK: отправка

    func send(to chat: String) {
        guard ready, let talks else { return }
        sending = true
        problem = nil
        next(chat, talks)
    }

    /// Ушедшее убираем: после сбоя повторим только остаток.
    private func next(_ chat: String, _ talks: Talks) {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = files.first else {
            if words.isEmpty { return close(true) }
            return talks.deliver(chatId: chat, text: words) { [weak self] error in MainActor.assumeIsolated { self?.over(chat, talks, error) { $0.text = "" } } }
        }
        switch first {
        case let .photos(shots, _):
            // Подпись уходит вместе с фото, у остальных — отдельным сообщением.
            talks.sendPhotos(chatId: chat, shots: shots, caption: words, replyTo: nil) { [weak self] error in MainActor.assumeIsolated { self?.over(chat, talks, error) { $0.text = ""; $0.files.removeFirst() } } }
        case let .video(data, name, meta, cover):
            talks.sendFile(chatId: chat, data: data, name: name, mime: "video/mp4", video: meta, cover: cover, replyTo: nil) { [weak self] error in MainActor.assumeIsolated { self?.over(chat, talks, error) { $0.files.removeFirst() } } }
        case let .file(data, name, mime):
            talks.sendFile(chatId: chat, data: data, name: name, mime: mime, video: nil, cover: nil, replyTo: nil) { [weak self] error in MainActor.assumeIsolated { self?.over(chat, talks, error) { $0.files.removeFirst() } } }
        case .voice: files.removeFirst(); next(chat, talks)
        }
    }

    private func over(_ chat: String, _ talks: Talks, _ error: String?, _ sent: (Parcel) -> Void) {
        if let error { sending = false; problem = error; return }
        sent(self)
        next(chat, talks)
    }

    // MARK: что прислали

    private func read(_ items: [NSExtensionItem]) async {
        var shots: [Shot] = [], rest: [Outgoing] = [], words: [String] = [], big = false, lost = false
        for item in items {
            for one in item.attachments ?? [] {
                if one.hasItemConformingToTypeIdentifier(UTType.movie.identifier) {
                    guard let url = await copy(one, .movie), case let .video(data, name, meta, cover)? = await Film(url: url).pack() else { lost = true; continue }
                    if data.count > Self.limit { big = true } else { rest.append(.video(data, name: name, meta: meta, cover: cover)) }
                } else if one.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                    if let data = await bytes(one, .image), let shot = await Task.detached(operation: { Shrink.shot(data) }).value { shots.append(shot) } else { lost = true }
                } else if one.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) || !one.hasItemConformingToTypeIdentifier(UTType.url.identifier) && !one.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    guard let url = await copy(one, .data) else { lost = true; continue }
                    defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
                    let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
                    if size > Self.limit { big = true; continue }
                    guard let data = try? Data(contentsOf: url) else { lost = true; continue }
                    rest.append(.file(data, name: url.lastPathComponent, mime: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"))
                } else if one.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    if let link: URL = await object(one) { words.append(link.absoluteString) }
                } else if let some: String = await object(one) { words.append(some) }
            }
            // Заголовок страницы из Safari; текст, который уже взяли, не повторяем.
            if let title = item.attributedContentText?.string.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty, !words.contains(where: { $0.contains(title) }) { words.insert(title, at: 0) }
        }
        files = stride(from: 0, to: shots.count, by: 6).map { .photos(Array(shots[$0..<min($0 + 6, shots.count)]), caption: "") } + rest
        text = words.joined(separator: "\n")
        problem = big ? "Файлы больше 20 МБ отсюда не отправить. Откройте нужный чат в Quazar и прикрепите их там." : lost ? "Часть файлов прочитать не получилось." : nil
        reading = false
    }

    private nonisolated func bytes(_ from: NSItemProvider, _ type: UTType) async -> Data? {
        await withCheckedContinuation { back in _ = from.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, _ in back.resume(returning: data) } }
    }

    /// Файл система отдаёт только на время вызова: забираем себе. Имя — то, под которым он у человека.
    private nonisolated func copy(_ from: NSItemProvider, _ type: UTType) async -> URL? {
        await withCheckedContinuation { back in
            _ = from.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                guard let url else { return back.resume(returning: nil) }
                let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
                let mine = folder.appending(path: url.lastPathComponent)
                let done = (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)) != nil && (try? FileManager.default.copyItem(at: url, to: mine)) != nil
                back.resume(returning: done ? mine : nil)
            }
        }
    }

    private nonisolated func object<T: _ObjectiveCBridgeable>(_ from: NSItemProvider) async -> T? where T._ObjectiveCType: NSItemProviderReading {
        await withCheckedContinuation { back in _ = from.loadObject(ofClass: T.self) { found, _ in back.resume(returning: found) } }
    }
}
