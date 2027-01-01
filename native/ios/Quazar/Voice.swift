import AVFoundation
import QuazarCore
import SwiftUI

/// Голосовые: играет всегда одно, в каком бы чате оно ни было.
@MainActor @Observable
final class Player: NSObject, AVAudioPlayerDelegate {
    static let shared = Player()
    private(set) var playing: String?
    private(set) var loading: String?
    /// Сколько прослушано, 0…1.
    private(set) var progress = 0.0
    @ObservationIgnored private var sound: AVAudioPlayer?
    @ObservationIgnored private var clock: Timer?

    func toggle(_ ref: VoiceRef, in model: ChatModel) {
        if playing == ref.id, let sound {
            if sound.isPlaying { sound.pause(); paused = true } else { sound.play(); paused = false }
            return
        }
        stop()
        model.closeRound()
        loading = ref.id
        Task {
            let loaded: Loaded = await withCheckedContinuation { back in model.talks.voice(chatId: model.id, ref: ref) { back.resume(returning: $0) } }
            guard loading == ref.id else { return }
            loading = nil
            guard let data = loaded.data else { model.desk.problem = loaded.error ?? "Голосовое больше не хранится"; return }
            do {
                try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
                try AVAudioSession.sharedInstance().setActive(true)
                let sound = try AVAudioPlayer(data: data)
                sound.delegate = self
                sound.play()
                self.sound = sound
                playing = ref.id
                paused = false
                clock = .scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
                    MainActor.assumeIsolated { if let self, let sound = self.sound, sound.duration > 0 { self.progress = sound.currentTime / sound.duration } }
                }
            } catch { model.desk.problem = "Это голосовое здесь не проигрывается" }
        }
    }

    private(set) var paused = false

    func stop() {
        clock?.invalidate()
        sound?.stop()
        sound = nil
        playing = nil
        loading = nil
        progress = 0
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    nonisolated func audioPlayerDidFinishPlaying(_: AVAudioPlayer, successfully _: Bool) { Task { @MainActor in stop() } }
}

struct VoiceRow: View {
    let ref: VoiceRef
    let model: ChatModel
    let ink: Color
    let quiet: Color

    var body: some View {
        let player = Player.shared
        let current = player.playing == ref.id, on = current && !player.paused
        HStack(spacing: 10) {
            Button { player.toggle(ref, in: model) } label: {
                Group { if player.loading == ref.id { ProgressView().tint(ink) } else { Image(systemName: on ? "pause.fill" : "play.fill").font(.system(size: 18)) } }
                    .foregroundStyle(ink).frame(width: 44, height: 44).background(ink.opacity(0.14), in: .circle).contentShape(.circle)
            }
            .buttonStyle(.plain).accessibilityLabel(on ? "Пауза" : "Слушать голосовое")
            VStack(alignment: .leading, spacing: 4) {
                let bars = ref.wave.isEmpty ? Array(repeating: KotlinDouble(double: 0), count: 48) : ref.wave
                HStack(alignment: .center, spacing: 2) {
                    ForEach(Array(bars.enumerated()), id: \.offset) { i, v in
                        Capsule().fill(current && Double(i) / Double(bars.count) < player.progress ? ink : quiet.opacity(0.55)).frame(width: 2, height: 3 + 19 * v.doubleValue / 31)
                    }
                }
                .frame(height: 22).accessibilityHidden(true)
                Text(ContentCompanion.shared.duration(seconds: current ? ref.dur * player.progress : ref.dur)).onest(12).monospacedDigit().foregroundStyle(quiet)
            }
        }
    }
}

/// Запись голосового: AAC в mp4 понимают и сайт, и Android.
@MainActor @Observable
final class Recorder: NSObject {
    enum State { case idle, recording, paused }
    private(set) var state = State.idle
    private(set) var seconds = 0.0
    private(set) var levels: [Int] = []
    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var clock: Timer?
    @ObservationIgnored private let file = FileManager.default.temporaryDirectory.appending(path: "voice.m4a")

    /// nil — пишем; иначе почему нет.
    func start() async -> String? {
        guard await AVAudioApplication.requestRecordPermission() else { return "Без микрофона голосовое не записать. Разрешить его можно в Настройках" }
        Player.shared.stop()
        do {
            try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            try AVAudioSession.sharedInstance().setActive(true)
            let fresh = try AVAudioRecorder(url: file, settings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48_000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 48_000])
            fresh.isMeteringEnabled = true
            guard fresh.record() else { return "Микрофон занят другим приложением" }
            recorder = fresh
        } catch { return "Микрофон занят другим приложением" }
        levels = []
        seconds = 0
        state = .recording
        clock = .scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.measure() } }
        return nil
    }

    private func measure() {
        guard state == .recording, let recorder else { return }
        recorder.updateMeters()
        seconds = recorder.currentTime
        // −50 дБ и тише — тишина.
        levels.append(Int(max(0, recorder.averagePower(forChannel: 0) + 50) * 20))
    }

    /// Чат закрыли или приложение свернули: запись ждёт решения.
    func pause() {
        guard state == .recording else { return }
        recorder?.pause()
        state = .paused
    }

    /// Готовое голосовое; nil — слишком короткое.
    func finish() -> Outgoing? {
        let length = seconds, heard = levels
        recorder?.stop()
        let data = try? Data(contentsOf: file)
        drop()
        guard let data, length >= 0.5 else { return nil }
        return .voice(data, seconds: length, levels: heard)
    }

    func drop() {
        clock?.invalidate()
        recorder?.stop()
        recorder?.deleteRecording()
        recorder = nil
        state = .idle
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
