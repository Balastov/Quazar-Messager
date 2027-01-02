import AVFoundation
import QuazarCore
import SwiftUI
import WebKit

// «Совместный просмотр», тот же, что на сайте (web/src/components/constellation/RoomVideo.tsx) и в Android (WatchScreen.kt).

struct CinemaScreen: View {
    let desk: CinemaDesk
    let now: CinemaNow
    let me: String
    let speaks: Bool?
    /// Звук Комнаты выключен, значит, и ролика тоже.
    let deaf: Bool
    let onMute: (Bool) -> Void
    let onProblem: (String) -> Void
    let onClose: () -> Void
    /// Что говорит о ролике плеер сайта.
    @State private var news: SiteNews?
    @State private var volume = 0.65
    @State private var sound = true
    @State private var draft = ""
    @State private var busy = false
    @State private var adding = false
    @State private var dragged: Double?
    @Environment(\.verticalSizeClass) private var height
    @Environment(\.openURL) private var open

    private var item: WatchItem? { now.watching.current }
    private var playing: Bool { now.watching.video?.playing == true }
    private var length: Double { news?.duration?.doubleValue ?? now.watching.video?.duration?.doubleValue ?? 0 }
    private var phone: Bool { UIDevice.current.userInterfaceIdiom == .phone }

    var body: some View {
        // Плеер всегда на одном месте в дереве: иначе поворот начинал бы ролик заново.
        GeometryReader { box in
            let size = box.size, lying = phone && height == .compact, wide = !lying && size.width >= 900
            let film = lying ? CGRect(x: 56, y: 0, width: max(size.width - 56, 0), height: size.height)
                : wide ? CGRect(x: 0, y: 60, width: size.width - 380, height: max(size.height - 60, 0)) : CGRect(x: 0, y: 60, width: size.width, height: min(size.width * 9 / 16, size.height * 0.5))
            ZStack(alignment: .topLeading) {
                picture.frame(width: film.width, height: film.height).background(.black).clipped()
                    .overlay(alignment: .top) { if lying, let trouble { Text(trouble).onest(14).foregroundStyle(Tone.eject).padding(12).background(.black.opacity(0.7)) } }
                    .offset(x: film.minX, y: film.minY)
                if lying { side.frame(width: 56, height: size.height) } else {
                    head.frame(width: size.width, height: 60)
                    ScrollView { queue.padding(.bottom, 24) }.scrollDismissesKeyboard(.interactively)
                        .frame(width: wide ? 380 : size.width, height: max(wide ? size.height - 60 : size.height - film.maxY, 0)).offset(x: wide ? film.maxX : 0, y: wide ? 60 : film.maxY)
                }
            }
        }
        .background((height == .compact && phone ? Color.black : Tone.background).ignoresSafeArea()).foregroundStyle(Tone.text)
        .onAppear { Turn.free(true) }.onDisappear { Turn.free(false) }
        .onChange(of: item?.id) { news = nil; dragged = nil }
    }

    // --- плеер ---

    @ViewBuilder private var picture: some View {
        if let item {
            Group {
                if let link = item.link { SitePlayer(desk: desk, link: link, now: now, volume: deaf || !sound ? 0 : 1) { hear($0, item) } }
                else { FilePlayer(desk: desk, item: item, watching: now.watching, volume: deaf ? 0 : volume) { if now.can { desk.ended(item: item) } } }
            }
            .id(item.id)
        } else { CinemaTrouble(text: now.watching.videos.isEmpty ? "Вставьте ссылку, и ролик появится у всех, кто здесь" : "Выберите ролик из очереди") }
    }

    private func hear(_ said: SiteNews, _ item: WatchItem) {
        switch said.type {
        case "status":
            if said.title != news?.title || said.duration != news?.duration { desk.describe(item: item, title: said.title, length: said.duration?.doubleValue ?? 0) }
            news = said
        case "ended": if now.can { desk.ended(item: item) }
        // Паузу и перемотку прямо в плеере сайта получают все, как и с наших кнопок.
        case "user" where now.can: if said.action == "seek" { desk.seek(at: said.position, length: length, done: told) } else { desk.play(on: said.action == "play", at: said.position, length: length, done: told) }
        default: break
        }
    }

    private func told(_ error: String?) { MainActor.assumeIsolated { if let error { onProblem(error) } } }

    private func run(_ work: (@escaping (String?) -> Void) -> Void) {
        guard !busy else { return }
        busy = true
        work { error in MainActor.assumeIsolated { busy = false; if let error { onProblem(error) } } }
    }

    /// Почему ролик не идёт и что с этим делать; nil — всё в порядке.
    private var trouble: String? {
        guard let news, let link = item?.link else { return nil }
        if let error = news.error { return "\(error)." }
        if news.silent { return "Плеер \(Self.site(link.provider) ?? "сайта") не отвечает. Возможно, этот сайт не открывается в вашей сети." }
        return news.tap ? "Плеер ждёт вашего нажатия: нажмите на само видео, и оно догонит остальных." : nil
    }

    private static func site(_ provider: String) -> String? { ["youtube": "YouTube", "rutube": "Rutube", "vk": "VK Видео", "vimeo": "Vimeo"][provider] }

    // --- кнопки ---

    private var head: some View {
        HStack(spacing: 0) {
            RoundButton(symbol: "chevron.left", label: "Закрыть просмотр", action: onClose)
            Text("Совместный просмотр").onest(20, 600).lineLimit(1).minimumScaleFactor(0.8).padding(.leading, 4).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 4)
            if phone { RoundButton(symbol: "rotate.right", label: "На весь экран") { Turn.over() } }
            microphone
        }
        .padding(.horizontal, 6)
    }

    /// На боку всё место — видео.
    private var side: some View {
        VStack(spacing: 0) {
            RoundButton(symbol: "chevron.left", label: "Закрыть просмотр", action: onClose)
            Spacer(minLength: 0)
            toggle(46)
            skip
            Spacer(minLength: 0)
            microphone
            RoundButton(symbol: "rotate.left", label: "Повернуть") { Turn.over() }
        }
    }

    @ViewBuilder private var microphone: some View {
        if let speaks { RoundButton(symbol: speaks ? "mic.fill" : "mic.slash.fill", label: speaks ? "Выключить микрофон" : "Включить микрофон", tint: speaks ? Tone.online : Tone.danger) { onMute(speaks) } }
    }

    private var skip: some View { RoundButton(symbol: "forward.end.fill", label: "Следующий ролик") { run(desk.next) }.disabled(!now.can || busy || item == nil) }

    private func toggle(_ size: CGFloat) -> some View {
        let works = now.can && item != nil
        return Button { run { desk.play(on: !playing, at: desk.position(watching: now.watching), length: length, done: $0) } } label: {
            Image(systemName: playing ? "pause.fill" : "play.fill").font(.system(size: 20)).foregroundStyle(.white).frame(width: size, height: size).background(Tone.button, in: .circle)
        }
        .buttonStyle(.plain).disabled(!works || busy).opacity(works ? 1 : 0.45).accessibilityLabel(playing ? "Пауза для всех" : "Смотреть вместе")
    }

    // --- управление и очередь ---

    private var queue: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let trouble {
                VStack(alignment: .leading, spacing: 4) {
                    Hint(text: trouble, color: Tone.danger)
                    if news?.tap != true, let url = item?.link.flatMap({ URL(string: $0.url) }) { Button("Открыть на сайте") { open(url) }.onest(15, 600).foregroundStyle(Tone.accentText).buttonStyle(.plain).frame(minHeight: 44) }
                }
            }
            if let item { controls(item) }
            if let video = now.watching.video {
                if now.leads { SwitchRow(title: "Управлять могут все", on: Binding(get: { video.shared }, set: { on in run { desk.share(on: on, done: $0) } })).disabled(busy) }
                else { Hint(text: (now.leader.map { "Ведущий: \($0). " } ?? "") + (video.shared ? "Управлять могут все." : "Пауза, перемотка и выбор ролика — у ведущего.")) }
            }
            HStack(alignment: .center, spacing: 8) {
                Field(label: "Ссылка на видео") {
                    TextField("YouTube, Rutube, VK Видео…", text: $draft).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL).submitLabel(.done).onSubmit(add).accessibilityIdentifier("watch-link")
                }
                if adding { ProgressView().frame(width: 46, height: 46) } else { RoundButton(symbol: "plus.circle.fill", label: "Добавить в очередь", tint: Tone.online, action: add).disabled(draft.trimmingCharacters(in: .whitespaces).isEmpty) }
            }
            if !now.watching.videos.isEmpty {
                Text("Очередь · \(now.watching.videos.count)").onest(14, 600).foregroundStyle(Tone.muted)
                VStack(spacing: 4) { ForEach(now.watching.videos, id: \.id) { queued($0) } }
            }
            Hint(text: "Подойдут YouTube, Rutube, VK Видео, Vimeo и прямые ссылки на MP4. Ролик идёт с самого сайта, места в Звезде не занимает. Загрузить свой файл можно на сайте Quazar.")
        }
        .padding(.horizontal, 16).padding(.top, 14)
    }

    private func controls(_ item: WatchItem) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(item.name).onest(17, 600).lineLimit(2)
            HStack(spacing: 10) {
                toggle(52)
                TimelineView(.periodic(from: .now, by: 0.5)) { _ in
                    let total = length, at = min(dragged ?? desk.position(watching: now.watching), total > 0 ? total : .infinity)
                    VStack(spacing: 0) {
                        Slider(value: Binding(get: { min(at, max(total, 1)) }, set: { dragged = $0 }), in: 0...max(total, 1)) { moving in
                            guard !moving, let to = dragged else { return }
                            run { desk.seek(at: to, length: length, done: $0) }
                            dragged = nil
                        }
                        .tint(Tone.accent).disabled(!now.can || total <= 0).accessibilityLabel("Перемотка для всех")
                        HStack { Text(Self.clock(at)); Spacer(); if total > 0 { Text(Self.clock(total)) } }.onest(13).monospacedDigit().foregroundStyle(Tone.muted)
                    }
                }
                skip
            }
            // Громкостью плееров сайтов iOS управлять не даёт: только включить или выключить, остальное — кнопками устройства.
            if item.link != nil { SwitchRow(title: "Звук ролика", hint: deaf ? "звук Комнаты выключен" : "только у вас", on: $sound).disabled(deaf) } else {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 0) { Text("Громкость").onest(15); Text(deaf ? "звук Комнаты выключен" : "только у вас").onest(13).foregroundStyle(Tone.muted) }
                    Slider(value: $volume, in: 0...1).tint(Tone.accent).disabled(deaf).accessibilityLabel("Громкость видео у вас")
                }
            }
        }
    }

    private func queued(_ one: WatchItem) -> some View {
        let current = one.id == item?.id, from = one.link.map { Self.site($0.provider) ?? "Файл по ссылке" } ?? "Файл Звезды"
        return HStack(spacing: 4) {
            Button { run { desk.select(item: one, done: $0) } } label: {
                HStack(spacing: 12) {
                    Image(systemName: current ? "play.fill" : "film").foregroundStyle(current ? Tone.online : Tone.muted).frame(width: 24)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(one.name).onest(15, current ? 600 : 400).foregroundStyle(Tone.text).lineLimit(2).multilineTextAlignment(.leading)
                        Text([current ? "Сейчас" : nil, from, one.duration.map { Self.clock($0.doubleValue) }].compactMap { $0 }.joined(separator: " · ")).onest(13).foregroundStyle(Tone.muted)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.leading, 12).frame(minHeight: 60).contentShape(.rect)
            }
            .buttonStyle(.plain).disabled(current || !now.can || busy)
            // Файл из Звезды удаляется насовсем — это оставляем сайту.
            if one.link != nil, now.can || one.addedBy == me { RoundButton(symbol: "xmark", label: "Убрать из очереди: \(one.name)", tint: Tone.muted) { run { desk.remove(item: one, done: $0) } }.disabled(busy) }
        }
        .background(current ? Tone.surfaceHigh : .clear, in: .rect(cornerRadius: 16))
    }

    private func add() {
        guard !adding, !draft.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        adding = true
        desk.add(url: draft) { error in MainActor.assumeIsolated { adding = false; if let error { onProblem(error) } else { draft = "" } } }
    }

    private static func clock(_ seconds: Double) -> String {
        guard seconds.isFinite else { return "0:00" }
        let s = max(0, Int(seconds)), tail = String(format: "%02d", s % 60)
        return s >= 3600 ? "\(s / 3600):\(String(format: "%02d", s / 60 % 60)):\(tail)" : "\(s / 60):\(tail)"
    }
}

private struct CinemaTrouble: View {
    let text: String
    var button: String?
    var action: () -> Void = {}

    var body: some View {
        VStack(spacing: 4) {
            Text(text).onest(15).foregroundStyle(.white).multilineTextAlignment(.center)
            if let button { Button(button, action: action).onest(15, 600).foregroundStyle(Color(hex: 0xC4A1FF)).buttonStyle(.plain).frame(minHeight: 44) }
        }
        .padding(.horizontal, 24).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// --- ролик со стороннего сайта ---

/// Играет страница Quazar /watch.html, та же, что на сайте: она держит общую позицию сама, а чинить её можно без новой сборки.
/// Чужих сайтов приложение не открывает: их плееры внутри этой страницы.
private struct SitePlayer: View {
    let desk: CinemaDesk
    let link: WatchLink
    let now: CinemaNow
    let volume: Double
    let onNews: (SiteNews) -> Void
    @State private var broken: String?
    @State private var attempt = 0

    var body: some View {
        if let broken { CinemaTrouble(text: broken, button: "Открыть снова") { self.broken = nil; attempt += 1 } }
        else { SitePage(desk: desk, link: link, now: now, volume: volume, onNews: onNews) { broken = $0 }.id(attempt).accessibilityLabel("Видео") }
    }
}

private struct SitePage: UIViewRepresentable {
    let desk: CinemaDesk
    let link: WatchLink
    let now: CinemaNow
    let volume: Double
    let onNews: (SiteNews) -> Void
    let onBroken: (String) -> Void
    @Environment(\.scenePhase) private var phase

    func makeCoordinator() -> Page { Page() }
    func makeUIView(context: Context) -> WKWebView { context.coordinator.make(link) }

    func updateUIView(_: WKWebView, context: Context) {
        let page = context.coordinator
        page.onNews = onNews
        page.onBroken = onBroken
        page.order = { [desk, now, volume] in desk.order(watching: now.watching, can: now.can, volume: volume, at: Int64(Date.now.timeIntervalSince1970 * 1000)) }
        page.seen(phase == .active)
        page.tell(unless: "\(now.watching.video.map { "\($0)" } ?? "") \(now.watching.ahead) \(now.can) \(volume)")
    }

    static func dismantleUIView(_: WKWebView, coordinator: Page) { coordinator.close() }
}

@MainActor
private final class Page: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    var onNews: (SiteNews) -> Void = { _ in }
    var onBroken: (String) -> Void = { _ in }
    var order: () -> String = { "" }
    private var web: WKWebView?
    private var host = ""
    /// Страница загрузилась и слушает.
    private var met = false
    private var told = ""
    private var awake = true
    private var waking: Task<Void, Never>?
    private var patience: Task<Void, Never>?

    func make(_ link: WatchLink) -> WKWebView {
        let plan = WKWebViewConfiguration()
        plan.allowsInlineMediaPlayback = true
        // Ролик начинается у всех сразу, без нажатия на каждом устройстве.
        plan.mediaTypesRequiringUserActionForPlayback = []
        // Страница общая с Android и отвечает в QuazarWatch. Плеерам чужих сайтов внутри неё это имя не видно, а их сообщения отсеем при приёме.
        plan.userContentController.addUserScript(WKUserScript(source: "window.QuazarWatch = { postMessage: (text) => window.webkit.messageHandlers.watch.postMessage(text) };", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        plan.userContentController.add(Weak(self), name: "watch")
        let view = WKWebView(frame: .zero, configuration: plan)
        view.isOpaque = false
        view.backgroundColor = .black
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.navigationDelegate = self
        view.uiDelegate = self
        web = view
        let safe = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
        guard let url = URL(string: "\(Vault.server)/watch.html#\(link.provider)/\(link.ref.addingPercentEncoding(withAllowedCharacters: safe) ?? "")") else { return view }
        host = url.host() ?? ""
        view.load(URLRequest(url: url))
        patience = Task { [weak self] in
            try? await Task.sleep(for: .seconds(20))
            if let self, !Task.isCancelled, !met { onBroken("Плеер не открылся. Проверьте связь") }
        }
        return view
    }

    /// В фоне видео останавливает iOS, а не человек: остальным это не команда. Вернулись — догоняем, а запоздалую паузу пропускаем.
    func seen(_ on: Bool) {
        waking?.cancel()
        waking = nil
        if !on { awake = false; return }
        guard !awake else { return }
        say()
        waking = Task { [weak self] in try? await Task.sleep(for: .seconds(1)); if !Task.isCancelled { self?.awake = true } }
    }

    func tell(unless key: String) { if key != told { told = key; say() } }
    private func say() { if met { web?.evaluateJavaScript("window.quazarWatch && window.quazarWatch(\(order()))", completionHandler: nil) } }

    func close() {
        patience?.cancel()
        waking?.cancel()
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "watch")
        web?.stopLoading()
        web?.loadHTMLString("", baseURL: nil)
        web = nil
    }

    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
        guard web != nil, message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == host, let news = SiteNews.companion.read(text: message.body as? String) else { return }
        if news.type == "hello" { met = true; say() } else if awake || news.type != "user" { onNews(news) }
    }

    // «Смотреть на YouTube» и прочие ссылки из плеера — в браузер, а не вместо него.

    func webView(_: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        if let frame = action.targetFrame, !frame.isMainFrame { return decisionHandler(.allow) }
        let url = action.request.url
        if action.targetFrame != nil, url?.host() == host || url?.scheme == "about" { return decisionHandler(.allow) }
        if action.navigationType == .linkActivated { outside(url) }
        decisionHandler(.cancel)
    }

    func webView(_: WKWebView, createWebViewWith _: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures _: WKWindowFeatures) -> WKWebView? { outside(action.request.url); return nil }
    private func outside(_ url: URL?) { if let url, url.scheme == "https" { UIApplication.shared.open(url) } }

    func webView(_: WKWebView, decidePolicyFor answer: WKNavigationResponse, decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        let lost = answer.isForMainFrame && ((answer.response as? HTTPURLResponse)?.statusCode ?? 200) >= 400
        decisionHandler(lost ? .cancel : .allow)
        if lost { onBroken("Плеер не открылся. Попробуйте позже") }
    }

    func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError _: any Error) { if web != nil, !met { onBroken("Плеер не открылся. Проверьте связь") } }
    func webViewWebContentProcessDidTerminate(_: WKWebView) { if web != nil { onBroken("Плеер закрылся: устройству не хватило памяти") } }

    /// Браузер держит получателя сообщений крепко, и без посредника плеер не закрылся бы никогда.
    private final class Weak: NSObject, WKScriptMessageHandler {
        private weak var page: Page?
        init(_ page: Page) { self.page = page }
        func userContentController(_ all: WKUserContentController, didReceive message: WKScriptMessage) { page?.userContentController(all, didReceive: message) }
    }
}

// --- ролик, загруженный в Звезду ---

/// Скачиваем целиком и держим на общей позиции.
private struct FilePlayer: View {
    let desk: CinemaDesk
    let item: WatchItem
    let watching: Watching
    let volume: Double
    let onEnded: () -> Void
    @State private var player: AVPlayer?
    @State private var file: URL?
    @State private var error: String?
    @Environment(\.scenePhase) private var phase

    var body: some View {
        Group {
            if let error { CinemaTrouble(text: error) } else if let player { FilmLayer(player: player).accessibilityLabel("Видео") } else { ProgressView().controlSize(.large).tint(.white) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task { await load() }
        .task(id: Key(ready: player != nil, video: watching.video, seen: phase != .background)) { await follow() }
        .onChange(of: volume) { player?.volume = Float(volume) }
        .onDisappear { player?.pause(); player = nil; if let file { try? FileManager.default.removeItem(at: file) } }
    }

    private struct Key: Equatable { let ready: Bool, video: WatchState?, seen: Bool }

    private func load() async {
        // WebM и Ogg iOS сама не играет.
        guard item.mime.isEmpty || ["video/mp4", "video/quicktime", "video/x-m4v"].contains(item.mime) else { error = "Такой формат iOS не играет, нужен MP4. Этот ролик можно посмотреть на компьютере"; return }
        let (data, why): (Data?, String?) = await withCheckedContinuation { back in desk.file(item: item) { back.resume(returning: ($0, $1)) } }
        guard !Task.isCancelled else { return }
        let place = FileManager.default.temporaryDirectory.appending(path: "watch-\(UUID().uuidString).mp4")
        guard let data, (try? data.write(to: place)) != nil else { error = why ?? "Ролик не загрузился"; return }
        file = place
        let made = AVPlayer(url: place)
        made.volume = Float(volume)
        made.actionAtItemEnd = .pause
        player = made
    }

    private func follow() async {
        guard let player else { return }
        guard phase != .background else { return player.pause() }
        while !Task.isCancelled {
            if player.currentItem?.status == .failed { error = "Ролик не открывается. Лучше всего подходит MP4 с H.264"; return }
            if player.currentItem?.status == .readyToPlay {
                let target = desk.position(watching: watching), playing = watching.video?.playing == true, total = player.currentItem?.duration.seconds ?? 0
                if total.isFinite, total > 0, target >= total { player.pause(); if playing { onEnded() }; return }
                if abs(target - player.currentTime().seconds) > (playing ? 1.5 : 0.3) { await player.seek(to: CMTime(seconds: target, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) }
                if playing != (player.rate > 0) { if playing { player.play() } else { player.pause() } }
            }
            try? await Task.sleep(for: .seconds(1))
        }
    }
}

private struct FilmLayer: UIViewRepresentable {
    let player: AVPlayer

    final class Box: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
    }

    func makeUIView(context _: Context) -> Box { Box() }
    func updateUIView(_ box: Box, context _: Context) { (box.layer as? AVPlayerLayer)?.player = player }
    static func dismantleUIView(_ box: Box, coordinator _: ()) { (box.layer as? AVPlayerLayer)?.player = nil }
}
