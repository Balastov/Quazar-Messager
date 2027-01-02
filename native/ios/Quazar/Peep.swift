import AVKit
import LiveKit
import LiveKitWebRTC
import SwiftUI

/// Чью картинку взять с собой в другое приложение.
enum Reel {
    case room(RoomTrack), call(LKRTCVideoTrack)

    fileprivate var id: ObjectIdentifier { switch self { case let .room(track): ObjectIdentifier(track); case let .call(track): ObjectIdentifier(track) } }
}

/// Картинка в картинке: ставится под видео разговора. Свернули Quazar — видео едет следом в маленьком окне, его рисует система.
/// Своя камера в фоне всё равно гаснет: иначе легко забыть, что она включена.
struct PeepSpot: UIViewRepresentable {
    let reel: Reel?

    func makeUIView(context: Context) -> UIView {
        let spot = UIView()
        spot.isUserInteractionEnabled = false
        context.coordinator.settle(in: spot)
        return spot
    }

    func updateUIView(_: UIView, context: Context) { context.coordinator.reel = reel }
    func makeCoordinator() -> Peep { Peep() }
    static func dismantleUIView(_: UIView, coordinator: Peep) { coordinator.leave() }
}

@MainActor
final class Peep: NSObject, @preconcurrency AVPictureInPictureControllerDelegate {
    private let stage = AVPictureInPictureVideoCallViewController()
    private let room = VideoView(), call = Projector()
    private var window: AVPictureInPictureController?
    private var open = false

    fileprivate var reel: Reel? {
        didSet {
            guard reel?.id != oldValue?.id else { return }
            window?.canStartPictureInPictureAutomaticallyFromInline = reel != nil
            if reel == nil { window?.stopPictureInPicture() }
            if open { play(oldValue) }
        }
    }

    fileprivate func settle(in spot: UIView) {
        guard AVPictureInPictureController.isPictureInPictureSupported() else { return }
        stage.view.backgroundColor = .black
        stage.preferredContentSize = CGSize(width: 9, height: 16)
        // Обычный способ рисовать (Metal) в фоне не работает.
        room.renderMode = .sampleBuffer
        room.layoutMode = .fit
        for film in [room, call] as [UIView] {
            film.frame = stage.view.bounds
            film.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            stage.view.addSubview(film)
        }
        call.onShape = { [weak self] in self?.shape($0) }
        let made = AVPictureInPictureController(contentSource: .init(activeVideoCallSourceView: spot, contentViewController: stage))
        made.delegate = self
        made.canStartPictureInPictureAutomaticallyFromInline = reel != nil
        window = made
    }

    fileprivate func leave() {
        window?.stopPictureInPicture()
        window = nil
        rest(reel)
    }

    /// Кадры нужны, только пока окно открыто.
    private func play(_ old: Reel?) {
        rest(old)
        switch reel {
        case let .room(track):
            room.isHidden = false
            room.track = track
            if let size = track.dimensions { shape(CGSize(width: CGFloat(size.width), height: CGFloat(size.height))) }
        case let .call(track):
            call.isHidden = false
            track.add(call)
        case nil: break
        }
    }

    private func rest(_ old: Reel?) {
        room.track = nil
        room.isHidden = true
        if case let .call(track) = old { track.remove(call) }
        call.isHidden = true
    }

    private func shape(_ size: CGSize) { if size.width > 0, size.height > 0 { stage.preferredContentSize = size } }

    func pictureInPictureControllerWillStartPictureInPicture(_: AVPictureInPictureController) { open = true; play(nil) }
    func pictureInPictureControllerDidStopPictureInPicture(_: AVPictureInPictureController) { open = false; rest(reel) }
    func pictureInPictureController(_: AVPictureInPictureController, failedToStartPictureInPictureWithError _: any Error) { open = false; rest(reel) }
    /// Экран разговора никуда не девался.
    func pictureInPictureController(_: AVPictureInPictureController, restoreUserInterfaceForPictureInPictureStopWithCompletionHandler done: @escaping (Bool) -> Void) { done(true) }
}

/// Видео личного звонка слоем, который система умеет показывать поверх других приложений.
private final class Projector: UIView, LKRTCVideoRenderer {
    private let film = AVSampleBufferDisplayLayer()
    private var turn = 0
    private var size = CGSize.zero
    var onShape: (CGSize) -> Void = { _ in }

    init() {
        super.init(frame: .zero)
        film.videoGravity = .resizeAspect
        layer.addSublayer(film)
    }

    @available(*, unavailable) required init?(coder _: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        film.setAffineTransform(.identity)
        film.bounds = CGRect(origin: .zero, size: turn % 180 == 0 ? bounds.size : CGSize(width: bounds.height, height: bounds.width))
        film.position = CGPoint(x: bounds.midX, y: bounds.midY)
        film.setAffineTransform(CGAffineTransform(rotationAngle: CGFloat(turn) * .pi / 180))
        CATransaction.commit()
    }

    nonisolated func setSize(_: CGSize) {}

    nonisolated func renderFrame(_ frame: LKRTCVideoFrame?) {
        guard let frame, let picture = Self.picture(frame.buffer), let ready = CMSampleBuffer.from(picture) else { return }
        let turn = frame.rotation.rawValue, wide = CGFloat(frame.width), high = CGFloat(frame.height)
        let size = turn % 180 == 0 ? CGSize(width: wide, height: high) : CGSize(width: high, height: wide)
        Task { @MainActor in show(ready, turn, size) }
    }

    private func show(_ frame: CMSampleBuffer, _ turn: Int, _ size: CGSize) {
        if film.status == .failed { film.flush() }
        film.enqueue(frame)
        if turn != self.turn { self.turn = turn; setNeedsLayout() }
        if size != self.size { self.size = size; onShape(size) }
    }

    /// Аппаратный декодер отдаёт готовый кадр, программный (VP8) — три отдельные плоскости.
    private nonisolated static func picture(_ buffer: any LKRTCVideoFrameBuffer) -> CVPixelBuffer? {
        if let ready = buffer as? LKRTCCVPixelBuffer { return ready.pixelBuffer }
        let planes = buffer.toI420()
        var made: CVPixelBuffer?
        CVPixelBufferCreate(kCFAllocatorDefault, Int(planes.width), Int(planes.height), kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, [kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]] as CFDictionary, &made)
        guard let made, CVPixelBufferLockBaseAddress(made, []) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(made, []) }
        LKRTCYUVHelper.i420(toNV12: planes.dataY, srcStrideY: planes.strideY, srcU: planes.dataU, srcStrideU: planes.strideU, srcV: planes.dataV, srcStrideV: planes.strideV,
                            dstY: CVPixelBufferGetBaseAddressOfPlane(made, 0), dstStrideY: Int32(CVPixelBufferGetBytesPerRowOfPlane(made, 0)),
                            dstUV: CVPixelBufferGetBaseAddressOfPlane(made, 1), dstStrideUV: Int32(CVPixelBufferGetBytesPerRowOfPlane(made, 1)), width: planes.width, height: planes.height)
        return made
    }
}
