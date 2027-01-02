import QuazarCore
import SwiftUI

/// Какой список слева.
enum Side: String { case chats, calls, stars }

/// Что открыто из Звезды: Спутник, чат Комнаты, ветка в них или раздел.
struct Spot: Hashable {
    enum Kind { case talk, tasks, calendar, gazer, visit, pupil }
    let star: String
    let channel: String
    var root: String?
    var kind = Kind.talk

    static func calendar(_ star: String, _ room: String) -> Spot { Spot(star: star, channel: room, kind: .calendar) }
    static func gazer(_ star: String) -> Spot { Spot(star: star, channel: "", kind: .gazer) }
    static func tasks(_ star: String) -> Spot { Spot(star: star, channel: "", kind: .tasks) }
    /// Ссылка учителя; вместо Звезды — её код.
    static func visit(_ code: String) -> Spot { Spot(star: code, channel: "", kind: .visit) }
    /// Чат Комнаты ученика.
    static func pupil(_ code: String, _ room: String) -> Spot { Spot(star: code, channel: room, kind: .pupil) }
}

/// Нажатая ссылка-приглашение.
struct Invited: Identifiable { let link: String; var id: String { link } }

/// Что открыто поверх списка на узком экране.
enum Front: Hashable { case chat(String), spot(Spot) }

/// Переписка вошедшего: список чатов, открытый чат и то, что в чатах набрано, но не отправлено.
@MainActor @Observable
final class Desk {
    let core: AppCore
    let talks: Talks
    let pictures: Pictures
    let stickers: Stickers
    /// Комнаты и звонки.
    @ObservationIgnored private var made: Talking?
    /// Комнаты и звонки; появляется в init.
    var talking: Talking { made! }
    private(set) var list = ChatList(lines: [], loaded: false, connected: false, keys: KeyStatusChecking.shared)
    private(set) var stars = StarsView(list: nil, star: nil, connected: false, error: nil, folded: []) { didSet { teach() } }
    /// «Кабинет» открытой «Путеводной» или той, где идёт встреча.
    private(set) var guide: GuideNow?
    /// К каким учителям ходим сами.
    private(set) var teachers: [SavedVisit] = []
    /// Открытая ссылка учителя.
    private(set) var visit: Visit?
    /// О ком в Очереди решаем.
    var deciding: String?
    var side = Side.chats { didSet { focus(); teach() } }
    /// Открытый чат.
    var open: String? { didSet { focus() } }
    /// Открытый Спутник или чат Комнаты.
    var spot: Spot? { didSet { if spot != oldValue { branch = nil; attend() }; focus() } }
    /// Ветка поверх него.
    var branch: Spot? { didSet { focus() } }
    /// Что поверх списка на узком экране; nil — вернулись к списку.
    var front: Front? {
        get { side == .stars ? spot.map(Front.spot) : side == .chats ? open.map(Front.chat) : nil }
        set { if newValue == nil { leave() } }
    }
    /// Короткое сообщение о неудаче.
    var problem: String?
    /// Уведомления об открытой переписке убираем.
    @ObservationIgnored weak var notices: Notices?
    @ObservationIgnored private var chats: [String: ChatModel] = [:]
    /// Переписка перед глазами.
    @ObservationIgnored private var focused: ChatModel?
    @ObservationIgnored private nonisolated(unsafe) var watches: [Watch] = []

    init(core: AppCore, talks: Talks, studio: Studio) {
        self.core = core
        self.talks = talks
        pictures = Pictures(talks: talks)
        stickers = Stickers(talks: talks)
        made = Talking(desk: self, studio: studio)
        watches = [
            talks.watchList { [weak self] now in MainActor.assumeIsolated { self?.list = now } },
            talks.stars.watch { [weak self] now in MainActor.assumeIsolated { self?.stars = now } },
            talks.visits.watchSaved { [weak self] now in MainActor.assumeIsolated { self?.teachers = now } },
            talks.watchProblems { [weak self] text in MainActor.assumeIsolated { self?.problem = text } },
        ]
    }

    deinit { watches.forEach { $0.stop() }; taught?.watch.stop(); attended?.watch.stop() }

    func chat(_ id: String) -> ChatModel {
        if let known = chats[id] { return known }
        let fresh = ChatModel(id: id, talk: talks.talk(chatId: id), desk: self)
        chats[id] = fresh
        return fresh
    }

    func chat(_ spot: Spot) -> ChatModel {
        let id = key(spot)
        if let known = chats[id] { return known }
        let fresh = ChatModel(id: id, talk: spot.kind == .pupil ? talks.visits.talk(code: spot.star, channelId: spot.channel) : talks.stars.talk(starId: spot.star, channelId: spot.channel, root: spot.root), desk: self)
        chats[id] = fresh
        return fresh
    }

    private func key(_ spot: Spot) -> String { [spot.star, spot.channel, spot.root ?? ""].joined(separator: "/") }

    /// Переписки больше нет: её удалили или нас из неё убрали.
    func gone(_ model: ChatModel) {
        if !model.id.contains("/") {
            if list.loaded, open == model.id { open = nil }
            return
        }
        chats[model.id] = nil
        if branch.map(key) == model.id { branch = nil } else if spot.map(key) == model.id { spot = nil }
    }

    /// Какая переписка перед глазами, решаем здесь, а не по onAppear экрана: NavigationStack внутри
    /// NavigationSplitView зовёт его не каждый раз, и второй открытый Спутник оставался пустым.
    private func focus() {
        let now = side == .calls ? nil : side == .chats ? open.map { chat($0) } : (branch ?? spot).flatMap { $0.kind == .talk || $0.kind == .pupil ? chat($0) : nil }
        guard now !== focused else { return }
        focused?.disappear()
        focused = now
        now?.appear()
        read()
    }

    /// Переписка, на которую сейчас смотрят.
    var watched: Notices.Target? { focused == nil ? nil : side == .chats ? open.map { .chat($0) } : (branch ?? spot).flatMap { $0.kind == .pupil ? nil : .spot($0) } }
    private func read() { if let watched { notices?.seen(watched) } }

    @ObservationIgnored private nonisolated(unsafe) var taught: (id: String, watch: Watch)?

    /// За Очередью следим, только пока на неё смотрят.
    func teach() {
        let meeting = made?.room.flatMap { $0.teaches ? $0.stay.starId : nil }
        let want = meeting ?? (side == .stars ? stars.star.flatMap { $0.isGuide ? $0.id : nil } : nil)
        guard want != taught?.id else { return }
        taught?.watch.stop()
        taught = nil
        guide = nil
        guard let want else { return }
        taught = (want, talks.guide.watch(starId: want) { [weak self] now in MainActor.assumeIsolated { self?.guide = now } })
    }

    @ObservationIgnored private nonisolated(unsafe) var attended: (code: String, watch: Watch)?

    /// Ученику сервер новостей не шлёт: спрашиваем сами, пока открыта ссылка или её чат. Ушли — из Очереди выходим.
    private func attend() {
        let want = spot?.kind == .visit ? spot?.star : nil
        guard want != attended?.code else { return }
        if let old = attended { old.watch.stop(); talks.visits.away(code: old.code) }
        attended = nil
        visit = nil
        if let want { attended = (want, talks.visits.watch(code: want) { [weak self] now in MainActor.assumeIsolated { self?.visit = now; self?.talking.awake() } }) }
        talking.awake()
    }

    func go(visit code: String) { side = .stars; spot = .visit(code) }

    /// Приглашение в Звезду, по которому пришли.
    var invited: Invited?

    /// Приглашение и ссылку учителя открываем сами, остальное — система.
    var links: OpenURLAction { OpenURLAction { [weak self] url in self?.follow(url) == true ? .handled : .systemAction } }

    /// Наша ли это ссылка; если да — открываем.
    func follow(_ url: URL) -> Bool {
        let link = url.absoluteString
        if let code = talks.visits.own(link: link) {
            clear { self.go(visit: code) }
        } else if talks.stars.own(link: link) != nil {
            clear { self.side = .stars; self.invited = Invited(link: link) }
        } else { return false }
        return true
    }

    /// Поверх экрана может быть открыта карточка или разговор: сначала убираем их.
    private func clear(_ then: @escaping () -> Void) {
        talking.show(nil)
        let top = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow?.rootViewController }.first
        if let top, top.presentedViewController != nil { top.dismiss(animated: true, completion: then) } else { then() }
    }

    /// Приложение открыли или свернули.
    func wake() { focused?.appear(); read() }
    func sleep() { focused?.hide() }

    /// Вернулись к списку.
    func leave() { if side == .chats { open = nil } else if side == .stars { spot = nil } }

    func write(to user: User) { talks.openDirect(userId: user.id) { [weak self] id in MainActor.assumeIsolated { self?.open = id } } }
    func openNotes() { talks.openSaved { [weak self] id in MainActor.assumeIsolated { self?.open = id } } }
}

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
