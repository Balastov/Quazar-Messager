import Foundation
import LiveKit

/// Снимает экран, пока человек не закончит показ, и передаёт картинку приложению. В Комнату её отдаёт уже оно (Screening).
final class ScreenHandler: LKSampleHandler, @unchecked Sendable {
    override func connectionDidClose(error: Error?) {
        guard error != nil else { return super.connectionDidClose(error: nil) }
        finishBroadcastWithError(NSError(domain: "ru.quazarmsg.app", code: 1, userInfo: [NSLocalizedDescriptionKey: "Показ экрана закончился. Начать новый можно в Комнате Quazar."]))
    }
}
