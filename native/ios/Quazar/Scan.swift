import AVFoundation
import CoreImage.CIFilterBuiltins
import SwiftUI

/// QR-код для сверки. Чёрное на белом при любой теме: иначе часть камер код не прочитает.
struct QrCode: View {
    let text: String

    var body: some View {
        Group { if let image = Self.draw(text) { Image(decorative: image, scale: 1).interpolation(.none).resizable().scaledToFit() } }
            .padding(20).background(.white, in: .rect(cornerRadius: 16)).frame(maxWidth: 240)
            .accessibilityElement().accessibilityLabel("QR-код для сверки").accessibilityAddTraits(.isImage)
    }

    static func draw(_ text: String) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        // Каждый квадратик — 8 точек, чтобы код читался и с картинки.
        return filter.outputImage.map { $0.transformed(by: CGAffineTransform(scaleX: 8, y: 8)) }.flatMap { CIContext().createCGImage($0, from: $0.extent) }
    }
}

enum Lens {
    /// Можно ли снимать; первый раз спросит система.
    static func allowed() async -> Bool { await AVCaptureDevice.requestAccess(for: .video) }

    static func camera(front: Bool) -> AVCaptureDevice? { AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: front ? .front : .back) }
}

/// Картинка с камеры. Поворачивается вместе с устройством.
struct LensView: UIViewRepresentable {
    let session: AVCaptureSession
    /// Какая камера включена: сменилась — поворот считаем заново.
    let camera: AVCaptureDevice?

    final class Screen: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var picture: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
        private var turn: AVCaptureDevice.RotationCoordinator?
        private var watch: NSKeyValueObservation?
        private var camera: AVCaptureDevice?

        func follow(_ now: AVCaptureDevice?) {
            guard let now, now != camera else { return }
            camera = now
            let turn = AVCaptureDevice.RotationCoordinator(device: now, previewLayer: picture)
            self.turn = turn
            watch = turn.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) { [weak self] turn, _ in
                let angle = turn.videoRotationAngleForHorizonLevelPreview
                DispatchQueue.main.async { if let link = self?.picture.connection, link.isVideoRotationAngleSupported(angle) { link.videoRotationAngle = angle } }
            }
        }
    }

    func makeUIView(context: Context) -> Screen {
        let screen = Screen()
        screen.picture.videoGravity = .resizeAspectFill
        screen.picture.session = session
        return screen
    }

    func updateUIView(_ screen: Screen, context: Context) { screen.follow(camera) }
}

/// Ищет QR в кадре.
@MainActor @Observable
final class CodeScanner: NSObject, AVCaptureMetadataOutputObjectsDelegate {
    private(set) var camera: AVCaptureDevice?
    private(set) var problem: String?
    @ObservationIgnored let session = AVCaptureSession()
    @ObservationIgnored private let queue = DispatchQueue(label: "quazar.scan")
    @ObservationIgnored private var onText: ((String) -> Void)?

    func start(_ onText: @escaping (String) -> Void) {
        guard self.onText == nil else { return }
        self.onText = onText
        guard let found = Lens.camera(front: false) ?? Lens.camera(front: true) else { problem = "На этом устройстве нет камеры. Сверьте цифры"; return }
        let output = AVCaptureMetadataOutput()
        guard let input = try? AVCaptureDeviceInput(device: found), session.canAddInput(input), session.canAddOutput(output) else { problem = "Камера не включилась. Возможно, она занята другим приложением"; return }
        session.addInput(input)
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        camera = found
        let session = session
        queue.async { session.startRunning() }
    }

    func stop() {
        onText = nil
        let session = session
        queue.async { session.stopRunning() }
    }

    nonisolated func metadataOutput(_: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from _: AVCaptureConnection) {
        let texts = objects.compactMap { ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }
        MainActor.assumeIsolated { texts.forEach { onText?($0) } }
    }
}

/// Камера на весь экран: человек наводит её на код собеседника.
struct ScanView: View {
    let name: String
    /// Прочитанный текст; false — это не код для сверки, ищем дальше.
    let onText: (String) -> Bool
    @State private var scanner = CodeScanner()
    @State private var wrong = false
    @Environment(\.dismiss) private var close

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if scanner.problem == nil { LensView(session: scanner.session, camera: scanner.camera).ignoresSafeArea() }
            RoundedRectangle(cornerRadius: 28).strokeBorder(.white.opacity(scanner.problem == nil ? 0.9 : 0), lineWidth: 3).frame(width: 250, height: 250).accessibilityHidden(true)
            VStack {
                HStack {
                    Button("Закрыть", systemImage: "xmark") { close() }.labelStyle(.iconOnly).font(.system(size: 20)).foregroundStyle(.white).frame(width: 48, height: 48).background(.black.opacity(0.45), in: .circle)
                    Spacer()
                }
                Spacer()
                Text(scanner.problem ?? (wrong ? "Это другой QR-код. Нужен код из проверки шифрования" : "Наведите камеру на код, который показывает \(name)"))
                    .onest(16).foregroundStyle(.white).multilineTextAlignment(.center).padding(.horizontal, 18).padding(.vertical, 12).background(.black.opacity(0.55), in: .rect(cornerRadius: 18))
            }
            .padding(20)
        }
        .onAppear { scanner.start { if onText($0) { close() } else { wrong = true } } }
        .onDisappear { scanner.stop() }
    }
}
