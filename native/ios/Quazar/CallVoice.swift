import AVFoundation
import LiveKitWebRTC
import QuazarCore
import SwiftUI

/// Голос и видео личного звонка. Порядок дорожек общий с сайтом (web/src/calls/peer.ts): голос, видео — камера или экран, — и звук экрана.
/// Все три есть с самого начала, поэтому камера включается без нового договора. Показ своего экрана пока не умеем.
final class CallVoice: NSObject, CallSound, LKRTCPeerConnectionDelegate, @unchecked Sendable {
    private static let factory = LKRTCPeerConnectionFactory(encoderFactory: LKRTCDefaultVideoEncoderFactory(), decoderFactory: LKRTCDefaultVideoDecoderFactory())

    private let signals: CallSignals
    /// Звонком распоряжаются с разных потоков, а порядок важен.
    private let queue = DispatchQueue(label: "call")
    private var link: LKRTCPeerConnection?
    private let voice: LKRTCAudioTrack
    private let source = CallVoice.factory.videoSource()
    private let mine: LKRTCVideoTrack
    private let lens: LKRTCCameraVideoCapturer
    private var picture: LKRTCRtpSender?
    private var filming = false
    private var front = true
    private var started = false
    private var meter: DispatchSourceTimer?
    let film = CallFilms()

    init(servers: [QuazarCore.IceServer], signals: CallSignals) {
        self.signals = signals
        voice = Self.factory.audioTrack(with: Self.factory.audioSource(with: nil), trackId: "voice")
        mine = Self.factory.videoTrack(with: source, trackId: "camera")
        lens = LKRTCCameraVideoCapturer(delegate: source)
        super.init()
        let plan = LKRTCConfiguration()
        plan.iceServers = servers.map { LKRTCIceServer(urlStrings: $0.urls, username: $0.username, credential: $0.credential) }
        plan.sdpSemantics = .unifiedPlan
        // Телефон перешёл с Wi-Fi на мобильную сеть: новый путь ищем сразу, не дожидаясь обрыва.
        plan.continualGatheringPolicy = .gatherContinually
        link = Self.factory.peerConnection(with: plan, constraints: Self.wishes(), delegate: self)
        let own = mine
        Task { @MainActor [film] in film.mine = own }
        measure()
    }

    private static func wishes(_ mandatory: [String: String]? = nil) -> LKRTCMediaConstraints { LKRTCMediaConstraints(mandatoryConstraints: mandatory, optionalConstraints: nil) }

    // --- договор ---

    func offer(restart: Bool, done: @escaping (String?, String?) -> Void) {
        queue.async { [self] in
            guard let link else { return done(nil, Self.gone) }
            if !started {
                started = true
                let both = LKRTCRtpTransceiverInit(), receive = LKRTCRtpTransceiverInit()
                both.direction = .sendRecv
                receive.direction = .recvOnly
                link.addTransceiver(of: .audio, init: both)?.sender.track = voice
                if let video = link.addTransceiver(of: .video, init: both) { show(video) }
                link.addTransceiver(of: .audio, init: receive)
            }
            link.offer(for: Self.wishes(restart ? ["IceRestart": "true"] : nil)) { [self] made, error in settle(link, made, error, done) }
        }
    }

    func answer(offer: String, done: @escaping (String?, String?) -> Void) {
        queue.async { [self] in
            guard let link else { return done(nil, Self.gone) }
            link.setRemoteDescription(LKRTCSessionDescription(type: .offer, sdp: offer)) { [self] error in
                if let error { return done(nil, error.localizedDescription) }
                queue.async { [self] in
                    // Первая звуковая — голос, вторая — звук чужого экрана.
                    let all = link.transceivers, first = all.first { $0.mediaType == .audio }, video = all.first { $0.mediaType == .video }
                    for one in all { one.setDirection(one === first || one === video ? .sendRecv : one.mediaType == .audio ? .recvOnly : .inactive, error: nil) }
                    first?.sender.track = voice
                    if let video { show(video) }
                    link.answer(for: Self.wishes()) { [self] made, error in settle(link, made, error, done) }
                }
            }
        }
    }

    private func settle(_ link: LKRTCPeerConnection, _ made: LKRTCSessionDescription?, _ error: Error?, _ done: @escaping (String?, String?) -> Void) {
        guard let made else { return done(nil, error?.localizedDescription ?? Self.gone) }
        link.setLocalDescription(made) { error in if let error { done(nil, error.localizedDescription) } else { done(made.sdp, nil) } }
    }

    func accept(answer: String, done: @escaping (String?) -> Void) {
        queue.async { [self] in
            guard let link else { return done(Self.gone) }
            link.setRemoteDescription(LKRTCSessionDescription(type: .answer, sdp: answer)) { done($0?.localizedDescription) }
        }
    }

    func candidate(candidate: QuazarCore.IceCandidate) {
        queue.async { [self] in link?.add(LKRTCIceCandidate(sdp: candidate.candidate, sdpMLineIndex: candidate.sdpMLineIndex?.int32Value ?? 0, sdpMid: candidate.sdpMid)) { _ in } }
    }

    private func show(_ video: LKRTCRtpTransceiver) {
        picture = video.sender
        if filming { video.sender.track = mine }
        let theirs = video.receiver.track as? LKRTCVideoTrack
        Task { @MainActor [film] in film.theirs = theirs }
    }

    // --- микрофон и камера ---

    func mute(on: Bool) { queue.async { [self] in voice.isEnabled = !on } }

    func camera(on: Bool) {
        queue.async { [self] in
            guard on != filming else { return }
            filming = on
            if on { shoot() } else { lens.stopCapture() }
            picture?.track = on ? mine : nil
        }
    }

    func flip() { queue.async { [self] in front.toggle(); if filming { shoot() } } }

    private func shoot() {
        let all = LKRTCCameraVideoCapturer.captureDevices()
        guard let camera = all.first(where: { $0.position == (front ? .front : .back) }) ?? all.first,
              // Ближайший к 1280 × 720.
              let format = LKRTCCameraVideoCapturer.supportedFormats(for: camera).min(by: { Self.far($0) < Self.far($1) })
        else { filming = false; return signals.blind(message: "Камеры на этом устройстве нет") }
        let rate = min(30, format.videoSupportedFrameRateRanges.map(\.maxFrameRate).max() ?? 30), mirror = camera.position == .front
        Task { @MainActor [film] in film.mirror = mirror }
        lens.startCapture(with: camera, format: format, fps: Int(rate)) { [self] error in
            if error != nil { signals.blind(message: "Камера не включилась. Возможно, она занята другим приложением") }
        }
    }

    private static func far(_ format: AVCaptureDevice.Format) -> Int { let size = CMVideoFormatDescriptionGetDimensions(format.formatDescription); return abs(Int(size.width) - 1280) + abs(Int(size.height) - 720) }

    func close() {
        queue.async { [self] in
            meter?.cancel()
            meter = nil
            if filming { lens.stopCapture() }
            filming = false
            picture = nil
            link?.close()
            link = nil
            Task { @MainActor [film] in film.mine = nil; film.theirs = nil }
        }
    }

    // --- громкость ---

    private func measure() {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 0.5, repeating: 0.15)
        timer.setEventHandler { [weak self] in
            guard let self, self.started || self.link?.remoteDescription != nil else { return }
            link?.statistics { [weak self] report in
                func level(_ type: String) -> Float {
                    let all = report.statistics.values.filter { $0.type == type && $0.values["kind"] as? String == "audio" }
                    // Обычная речь — около 0,1 от предела; растягиваем, чтобы её было видно.
                    return min(1, 3 * (all.compactMap { ($0.values["audioLevel"] as? NSNumber)?.floatValue }.max() ?? 0))
                }
                self?.signals.heard(peer: level("inbound-rtp"), mine: level("media-source"))
            }
        }
        timer.resume()
        meter = timer
    }

    // --- связь ---

    func peerConnection(_: LKRTCPeerConnection, didGenerate found: LKRTCIceCandidate) { signals.candidate(candidate: found.sdp, mid: found.sdpMid, line: found.sdpMLineIndex) }

    func peerConnection(_: LKRTCPeerConnection, didChange state: LKRTCPeerConnectionState) {
        switch state {
        case .connected: signals.connected()
        case .disconnected: signals.lost()
        case .failed: signals.failed()
        default: break
        }
    }

    func peerConnection(_: LKRTCPeerConnection, didChange _: LKRTCSignalingState) {}
    func peerConnection(_: LKRTCPeerConnection, didAdd _: LKRTCMediaStream) {}
    func peerConnection(_: LKRTCPeerConnection, didRemove _: LKRTCMediaStream) {}
    func peerConnectionShouldNegotiate(_: LKRTCPeerConnection) {}
    func peerConnection(_: LKRTCPeerConnection, didChange _: LKRTCIceConnectionState) {}
    func peerConnection(_: LKRTCPeerConnection, didChange _: LKRTCIceGatheringState) {}
    func peerConnection(_: LKRTCPeerConnection, didRemove _: [LKRTCIceCandidate]) {}
    func peerConnection(_: LKRTCPeerConnection, didOpen _: LKRTCDataChannel) {}

    private static let gone = "Звонок не начался. Перезапустите Quazar"
}

@MainActor @Observable
final class CallFilms {
    fileprivate(set) var mine: LKRTCVideoTrack?
    fileprivate(set) var theirs: LKRTCVideoTrack?
    /// Передняя камера: себя показываем как в зеркале.
    fileprivate(set) var mirror = true
    nonisolated init() {}
}

struct CallFilm: UIViewRepresentable {
    let track: LKRTCVideoTrack
    let fit: Fit
    var mirror = false

    final class Box: UIView, LKRTCVideoViewDelegate {
        private let screen = LKRTCMTLVideoView(frame: .zero)
        private var size = CGSize.zero
        var fit = Fit.fill { didSet { setNeedsLayout() } }
        var track: LKRTCVideoTrack? {
            didSet {
                guard track !== oldValue else { return }
                oldValue?.remove(screen)
                track?.add(screen)
            }
        }

        init() {
            super.init(frame: .zero)
            clipsToBounds = true
            isUserInteractionEnabled = false
            screen.delegate = self
            addSubview(screen)
        }

        @available(*, unavailable) required init?(coder _: NSCoder) { fatalError() }

        override func layoutSubviews() {
            super.layoutSubviews()
            screen.bounds = CGRect(origin: .zero, size: bounds.size)
            screen.center = CGPoint(x: bounds.midX, y: bounds.midY)
            screen.videoContentMode = fit.fills(size, in: bounds.size) ? .scaleAspectFill : .scaleAspectFit
        }

        func mirror(_ on: Bool) { screen.transform = on ? CGAffineTransform(scaleX: -1, y: 1) : .identity }
        nonisolated func videoView(_: LKRTCVideoRenderer, didChangeVideoSize size: CGSize) { Task { @MainActor in self.size = size; setNeedsLayout() } }
    }

    func makeUIView(context _: Context) -> Box { Box() }
    func updateUIView(_ box: Box, context _: Context) { box.track = track; box.fit = fit; box.mirror(mirror) }
    static func dismantleUIView(_ box: Box, coordinator _: ()) { box.track = nil }
}
