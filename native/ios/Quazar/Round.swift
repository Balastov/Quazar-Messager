import AVFoundation
import QuazarCore
import SwiftUI

/// Квадратное видео со звуком: лишнее обрезается сразу при записи. Кадры и звук приходят из одной очереди.
final class SquareWriter: @unchecked Sendable {
    static let side = 480
    private let writer: AVAssetWriter
    private let picture: AVAssetWriterInput
    private let sound: AVAssetWriterInput
    private var first: CMTime?
    private(set) var seconds = 0.0

    init(_ url: URL) throws {
        writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        writer.shouldOptimizeForNetworkUse = true
        picture = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: Self.side, AVVideoHeightKey: Self.side, AVVideoScalingModeKey: AVVideoScalingModeResizeAspectFill,
            AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 1_200_000],
        ])
        sound = AVAssetWriterInput(mediaType: .audio, outputSettings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48_000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 64_000])
        for input in [picture, sound] { input.expectsMediaDataInRealTime = true; writer.add(input) }
        guard writer.startWriting() else { throw writer.error ?? CocoaError(.fileWriteUnknown) }
    }

    func show(_ frame: CMSampleBuffer) {
        let at = frame.presentationTimeStamp
        if first == nil { first = at; writer.startSession(atSourceTime: at) }
        if let first, picture.isReadyForMoreMediaData, picture.append(frame) { seconds = (at - first).seconds }
    }

    /// Звук раньше первого кадра не нужен.
    func hear(_ piece: CMSampleBuffer) { if let first, piece.presentationTimeStamp >= first, sound.isReadyForMoreMediaData { sound.append(piece) } }

    func finish() async -> Bool {
        guard first != nil else { writer.cancelWriting(); return false }
        picture.markAsFinished()
        sound.markAsFinished()
        await writer.finishWriting()
        return writer.status == .completed
    }
}

/// Камера и микрофон для кружка. Работает в своей очереди, с экраном говорит через onTime.
private final class RoundCamera: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
    let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "quazar.round")
    private let frames = AVCaptureVideoDataOutput()
    private let sound = AVCaptureAudioDataOutput()
    private var writer: SquareWriter?
    private var turn: AVCaptureDevice.RotationCoordinator?
    private let onTime: @Sendable (Double) -> Void

    init(onTime: @escaping @Sendable (Double) -> Void) { self.onTime = onTime }

    /// Включить эту камеру вместо прежней. false — занята или недоступна.
    func show(_ camera: AVCaptureDevice) async -> Bool {
        await withCheckedContinuation { back in
            queue.async { [self] in
                session.beginConfiguration()
                session.sessionPreset = .vga640x480
                session.inputs.forEach(session.removeInput)
                guard let eye = try? AVCaptureDeviceInput(device: camera), session.canAddInput(eye) else { session.commitConfiguration(); back.resume(returning: false); return }
                session.addInput(eye)
                if let mic = AVCaptureDevice.default(for: .audio).flatMap({ try? AVCaptureDeviceInput(device: $0) }), session.canAddInput(mic) { session.addInput(mic) }
                for output in [frames, sound] as [AVCaptureOutput] where !session.outputs.contains(output) && session.canAddOutput(output) { session.addOutput(output) }
                frames.setSampleBufferDelegate(self, queue: queue)
                sound.setSampleBufferDelegate(self, queue: queue)
                turn = AVCaptureDevice.RotationCoordinator(device: camera, previewLayer: nil)
                session.commitConfiguration()
                level()
                if !session.isRunning { session.startRunning() }
                back.resume(returning: session.isRunning)
            }
        }
    }

    /// Кадры пишем так, как держат устройство.
    private func level() {
        guard let turn, let link = frames.connection(with: .video), link.isVideoRotationAngleSupported(turn.videoRotationAngleForHorizonLevelCapture) else { return }
        link.videoRotationAngle = turn.videoRotationAngleForHorizonLevelCapture
    }

    func record(to url: URL) { queue.async { [self] in level(); writer = try? SquareWriter(url) } }

    /// Сколько секунд записано; nil — записи не вышло.
    func finish() async -> Double? {
        let done: SquareWriter? = await withCheckedContinuation { back in queue.async { [self] in back.resume(returning: writer); writer = nil } }
        guard let done, await done.finish() else { return nil }
        return done.seconds
    }

    func close() { queue.async { [self] in if session.isRunning { session.stopRunning() } } }

    func captureOutput(_ output: AVCaptureOutput, didOutput piece: CMSampleBuffer, from _: AVCaptureConnection) { if output === frames { show(piece) } else { writer?.hear(piece) } }

    private func show(_ frame: CMSampleBuffer) {
        guard let writer else { return }
        writer.show(frame)
        onTime(writer.seconds)
    }

    #if targetEnvironment(simulator)
    /// Камеры в симуляторе нет: рисуем кадры сами, чтобы проверить всё остальное.
    func pretend() { queue.async { [self] in draw(0) } }

    private func draw(_ n: Int) {
        if let frame = Self.frame(n) { show(frame) }
        guard n < 3000 else { return }
        queue.asyncAfter(deadline: .now() + 1.0 / 15) { [weak self] in self?.draw(n + 1) }
    }

    private static func frame(_ n: Int) -> CMSampleBuffer? {
        var pixels: CVPixelBuffer?
        CVPixelBufferCreate(nil, 640, 480, kCVPixelFormatType_32BGRA, [kCVPixelBufferIOSurfacePropertiesKey: [String: Any]()] as CFDictionary, &pixels)
        guard let pixels else { return nil }
        CVPixelBufferLockBaseAddress(pixels, [])
        if let page = CGContext(data: CVPixelBufferGetBaseAddress(pixels), width: 640, height: 480, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(pixels), space: CGColorSpaceCreateDeviceRGB(),
                                bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) {
            page.setFillColor(CGColor(red: 0.35, green: 0.1, blue: 0.6, alpha: 1))
            page.fill(CGRect(x: 0, y: 0, width: 640, height: 480))
            page.setFillColor(CGColor(red: 0.18, green: 0.9, blue: 0.6, alpha: 1))
            let angle = Double(n) / 10
            page.fillEllipse(in: CGRect(x: 280 + cos(angle) * 140, y: 200 + sin(angle) * 140, width: 80, height: 80))
        }
        CVPixelBufferUnlockBaseAddress(pixels, [])
        var time = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()), decodeTimeStamp: .invalid)
        var format: CMFormatDescription?
        CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: pixels, formatDescriptionOut: &format)
        var frame: CMSampleBuffer?
        if let format { CMSampleBufferCreateReadyWithImageBuffer(allocator: nil, imageBuffer: pixels, formatDescription: format, sampleTiming: &time, sampleBufferOut: &frame) }
        return frame
    }
    #endif
}

/// Запись кружка: до минуты. Файл живёт только до отправки.
@MainActor @Observable
final class RoundRecorder {
    enum Stage { case waking, ready, recording, done }
    static let limit = 60.0
    private(set) var stage = Stage.waking
    private(set) var seconds = 0.0
    private(set) var problem: String?
    private(set) var camera: AVCaptureDevice?
    @ObservationIgnored private var front = true
    @ObservationIgnored private let file = FileManager.default.temporaryDirectory.appending(path: "round-\(UUID().uuidString).mp4")
    @ObservationIgnored private var eye: RoundCamera!

    var session: AVCaptureSession { eye.session }
    var canFlip: Bool { stage == .ready && Lens.camera(front: true) != nil && Lens.camera(front: false) != nil }

    init() {
        eye = RoundCamera { [weak self] now in Task { @MainActor in self?.passed(now) } }
    }

    func wake() async {
        stage = .waking
        #if targetEnvironment(simulator)
        eye.pretend()
        stage = .ready
        #else
        guard await Lens.allowed(), await AVAudioApplication.requestRecordPermission() else { problem = "Без камеры и микрофона кружок не записать. Разрешить их можно в Настройках"; return }
        guard let found = Lens.camera(front: front) ?? Lens.camera(front: !front) else { problem = "На этом устройстве нет камеры"; return }
        guard await eye.show(found) else { problem = "Камера не включилась. Возможно, она занята другим приложением"; return }
        camera = found
        problem = nil
        stage = .ready
        #endif
    }

    /// Только до записи: посреди неё камеру не меняем.
    func flip() async { if stage == .ready { front.toggle(); await wake() } }

    func start() {
        guard stage == .ready else { return }
        problem = nil
        seconds = 0
        stage = .recording
        eye.record(to: file)
    }

    private func passed(_ now: Double) {
        guard stage == .recording else { return }
        seconds = now
        if now >= Self.limit { Task { await stop() } }
    }

    /// Остановились сами, вышла минута или приложение свернули: записанное ждёт решения.
    func stop() async {
        guard stage == .recording else { return }
        stage = .done
        if let length = await eye.finish(), length >= 0.5 { seconds = length; return }
        try? FileManager.default.removeItem(at: file)
        seconds = 0
        problem = "Слишком коротко. Попробуйте ещё раз"
        stage = .ready
    }

    /// Готовый кружок; nil — записи нет, причина уже на экране.
    func take() async -> Outgoing? {
        await stop()
        guard stage == .done else { return nil }
        if let ready = await Film.read(file, name: "Кружок.mp4", round: true) { return ready }
        problem = "Кружок не записался. Попробуйте ещё раз"
        stage = .ready
        return nil
    }

    func close() {
        let eye = eye!, file = file
        eye.close()
        Task { _ = await eye.finish(); try? FileManager.default.removeItem(at: file) }
    }
}

/// Запись кружка на весь экран.
struct RoundView: View {
    let onSend: (Outgoing) -> Void
    @State private var recorder = RoundRecorder()
    @State private var sending = false
    @Environment(\.dismiss) private var close
    @Environment(\.scenePhase) private var phase

    private var started: Bool { recorder.stage == .recording || recorder.stage == .done }
    private var hint: String {
        if let problem = recorder.problem { return problem }
        switch recorder.stage { case .recording: return "Идёт запись"; case .done: return "Готово, можно отправлять"; default: return "Кружок длится до минуты" }
    }

    var body: some View {
        VStack {
            Spacer()
            ZStack {
                Circle().fill(Color(hex: 0x1B1826))
                LensView(session: recorder.session, camera: recorder.camera).clipShape(.circle)
                if recorder.stage == .waking && recorder.problem == nil { ProgressView().controlSize(.large).tint(.white) }
            }
            .padding(10).overlay { Ring(share: recorder.seconds / RoundRecorder.limit) }.aspectRatio(1, contentMode: .fit).frame(maxWidth: 380)
            Spacer()
            VStack(spacing: 4) {
                if started { Text(ContentCompanion.shared.duration(seconds: recorder.seconds)).onest(22).monospacedDigit().foregroundStyle(.white) }
                Text(hint).onest(15).foregroundStyle(.white.opacity(0.75)).multilineTextAlignment(.center)
            }
            Spacer()
            HStack {
                side(started ? "trash" : "xmark", started ? "Удалить кружок" : "Закрыть") { close() }
                Spacer()
                main
                Spacer()
                if recorder.canFlip { side("arrow.triangle.2.circlepath.camera", "Другая камера") { Task { await recorder.flip() } } } else { Color.clear.frame(width: 48, height: 48) }
            }
            .frame(maxWidth: 380)
        }
        .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity).background(.black).interactiveDismissDisabled()
        .task { Player.shared.stop(); await recorder.wake() }
        .onDisappear { recorder.close() }
        .onChange(of: phase) { _, now in if now == .background { Task { await recorder.stop() } } }
    }

    private func side(_ symbol: String, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button(label, systemImage: symbol, action: action).labelStyle(.iconOnly).font(.system(size: 22)).foregroundStyle(.white).frame(width: 48, height: 48)
    }

    @ViewBuilder private var main: some View {
        if started {
            Button {
                guard !sending else { return }
                sending = true
                Task {
                    defer { sending = false }
                    if let ready = await recorder.take() { onSend(ready); close() }
                }
            } label: {
                Group { if sending { ProgressView().tint(.white) } else { Image(systemName: "paperplane.fill").font(.system(size: 28)) } }
                    .foregroundStyle(.white).frame(width: 76, height: 76).background(Tone.button, in: .circle)
            }
            .buttonStyle(.plain).accessibilityLabel("Отправить кружок")
        } else {
            Button { recorder.start() } label: { Circle().fill(Tone.danger).frame(width: 40, height: 40).frame(width: 76, height: 76).background(.white, in: .circle) }
                .buttonStyle(.plain).disabled(recorder.stage != .ready).opacity(recorder.stage == .ready ? 1 : 0.4).accessibilityLabel("Записать кружок")
        }
    }
}

/// Сколько уже прошло, по краю кружка.
struct Ring: View {
    let share: Double

    var body: some View { Circle().inset(by: 2).trim(from: 0, to: min(max(share, 0), 1)).stroke(Tone.accent, style: StrokeStyle(lineWidth: 4, lineCap: .round)).rotationEffect(.degrees(-90)) }
}

/// Кружок, который играет прямо в ленте.
@MainActor @Observable
final class RoundFilm {
    let id: String
    private(set) var progress = 0.0
    private(set) var paused = false
    @ObservationIgnored let player: AVPlayer
    @ObservationIgnored private let file: URL
    @ObservationIgnored private var clock: Any?
    @ObservationIgnored private var end: (any NSObjectProtocol)?

    init(id: String, file: URL, onEnd: @escaping @MainActor () -> Void) {
        self.id = id
        self.file = file
        player = AVPlayer(url: file)
        clock = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 20), queue: .main) { [weak self] now in
            MainActor.assumeIsolated { if let self, let length = self.player.currentItem?.duration.seconds, length > 0 { self.progress = now.seconds / length } }
        }
        end = NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: player.currentItem, queue: .main) { _ in MainActor.assumeIsolated { onEnd() } }
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        try? AVAudioSession.sharedInstance().setActive(true)
        player.play()
    }

    func toggle() {
        paused.toggle()
        if paused { player.pause() } else { player.play() }
    }

    func close() {
        player.pause()
        if let clock { player.removeTimeObserver(clock) }
        if let end { NotificationCenter.default.removeObserver(end) }
        clock = nil
        end = nil
        try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

struct FilmView: UIViewRepresentable {
    let player: AVPlayer

    final class Screen: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var picture: AVPlayerLayer { layer as! AVPlayerLayer }
    }

    func makeUIView(context: Context) -> Screen { let screen = Screen(); screen.isUserInteractionEnabled = false; screen.picture.videoGravity = .resizeAspectFill; return screen }
    func updateUIView(_ screen: Screen, context: Context) { screen.picture.player = player }
}
