import Combine
import LiveKit
import QuazarCore
import SwiftUI

/// Показ своего экрана в Комнате. Снимает его расширение QuazarScreen: оно видит и другие приложения, а картинку передаёт нам.
/// Начинают и заканчивают показ в системном окне, поэтому узнаём о нём от системы, а место у сервера занимаем уже после.
@MainActor @Observable
final class Screening {
    enum Phase { case idle, starting, live }

    /// Сборка без расширения показывать не умеет.
    static let works = Bundle.main.builtInPlugInsURL.map { FileManager.default.fileExists(atPath: $0.appending(path: "QuazarScreen.appex").path(percentEncoded: false)) } ?? false

    private(set) var phase = Phase.idle
    @ObservationIgnored private weak var talking: Talking?
    @ObservationIgnored private var follow: AnyCancellable?
    @ObservationIgnored private var guardian: Task<Void, Never>?
    private let tell: (String) -> Void

    init(talking: Talking, tell: @escaping (String) -> Void) {
        self.talking = talking
        self.tell = tell
        guard Self.works else { return }
        // Сами: сначала нужно место у сервера.
        BroadcastManager.shared.shouldPublishTrack = false
        follow = BroadcastManager.shared.isBroadcastingPublisher.removeDuplicates().receive(on: DispatchQueue.main).sink { [weak self] on in
            MainActor.assumeIsolated { if on { self?.begin() } else { self?.end() } }
        }
    }

    func toggle() { if phase == .idle { BroadcastManager.shared.requestActivation() } else { stop() } }

    /// Система закончит показ и скажет об этом сама.
    func stop() { if phase != .idle { BroadcastManager.shared.requestStop() } }

    private func begin() {
        guard phase == .idle else { return }
        phase = .starting
        guard let talking, talking.room?.stay.phase == .inside else { return fail("Экран показывают в Комнате. Сначала войдите в неё") }
        talking.rooms.screen(on: true) { [weak self] why in
            MainActor.assumeIsolated {
                guard let self else { return }
                if let why { return self.fail(why) }
                Task { await self.publish() }
            }
        }
    }

    private func publish() async {
        guard phase == .starting, let studio = talking?.studio else { return }
        if let why = await studio.share() { return fail(why) }
        // Пока отдавали, показ уже закончили.
        guard phase == .starting else { await studio.unshare(); return }
        phase = .live
        guardian = Task { [weak self] in
            var gone = 0
            while !Task.isCancelled, gone < 3 {
                try? await Task.sleep(for: .seconds(1))
                guard let self, let talking = self.talking else { return }
                gone = talking.room?.stay.phase == .inside && !talking.studio.sharing ? gone + 1 : 0
            }
            if !Task.isCancelled { self?.fail("Показ экрана остановлен") }
        }
    }

    private func fail(_ why: String) { tell(why); BroadcastManager.shared.requestStop(); end() }

    private func end() {
        guard phase != .idle else { return }
        phase = .idle
        guardian?.cancel()
        guardian = nil
        guard let talking else { return }
        Task { await talking.studio.unshare() }
        if talking.room != nil { talking.rooms.screen(on: false) { _ in } }
    }
}
