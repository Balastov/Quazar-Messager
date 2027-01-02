import AVFoundation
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
