import QuazarCore
import SwiftUI

/// Картинки переписки и лица людей. Память держит показанное, на диске лежит только зашифрованное.
@MainActor
final class Pictures {
    enum Picture { case ready(UIImage), gone, failed }

    private let talks: Talks
    private let cache = NSCache<NSString, UIImage>()

    init(talks: Talks) {
        self.talks = talks
        cache.totalCostLimit = 96 * 1024 * 1024
    }

    func cached(_ key: String) -> UIImage? { cache.object(forKey: key as NSString) }

    func avatar(_ path: String) async -> UIImage? {
        if let known = cached(path) { return known }
        let data: Data? = await withCheckedContinuation { back in talks.avatar(path: path) { back.resume(returning: $0) } }
        return await show(data, as: path, side: 256)
    }

    func photo(_ chatId: String, _ ref: ImageRef) async -> Picture {
        if let known = cached(ref.id) { return .ready(known) }
        let loaded = await attachment(chatId, ref.id, ref.key)
        if loaded.error != nil { return .failed }
        return await show(loaded.data, as: ref.id, side: 1200).map { .ready($0) } ?? .gone
    }

    func attachment(_ chatId: String, _ id: String, _ key: String) async -> Loaded {
        await withCheckedContinuation { back in talks.attachment(chatId: chatId, id: id, key: key) { back.resume(returning: $0) } }
    }

    private func show(_ data: Data?, as key: String, side: CGFloat) async -> UIImage? {
        guard let data, let image = await Task.detached(priority: .userInitiated, operation: { Shrink.image(data, side: side) }).value else { return nil }
        cache.setObject(image, forKey: key as NSString, cost: Int(image.size.width * image.size.height * 4))
        return image
    }
}

/// Уменьшение картинок: целиком большое фото в память не разворачивается.
enum Shrink {
    static func image(_ data: Data, side: CGFloat) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: side,
        ] as CFDictionary).map { UIImage(cgImage: $0) }
    }

    /// Фото для отправки: до 2048 точек, JPEG. Место съёмки и модель телефона в нём не остаются.
    static func shot(_ data: Data) -> Shot? { image(data, side: 2048).flatMap(shot) }

    static func shot(_ image: UIImage) -> Shot? {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        // Прозрачное станет белым, а не чёрным.
        format.opaque = true
        let size = image.size
        let data = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.85) { page in
            UIColor.white.setFill()
            page.fill(CGRect(origin: .zero, size: size))
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        return Shot(data: data, width: Int32(size.width), height: Int32(size.height))
    }
}
