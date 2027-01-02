import Foundation
import QuazarCore
import UIKit

/// Собирает ядро: сервер, имя приложения, папки и ключ хранилища.
@MainActor
func makeCore(_ studio: Studio) -> AppCore {
    let info = Bundle.main.infoDictionary ?? [:]
    let version = info["CFBundleShortVersionString"] as? String ?? "0"
    var server = info["QuazarServer"] as? String ?? "https://quazar-msg.ru"
    #if DEBUG
    // Проверки ходят на свой сервер.
    server = ProcessInfo.processInfo.environment["QUAZAR_SERVER"] ?? server
    #endif
    let device = UIDevice.current
    let kind = device.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
    let files = FileManager.default
    Vault.server = server
    return AppCore(
        server: server,
        client: ClientInfo(name: "ios-native/\(version)", userAgent: "QuazarIOS/\(version) (\(kind); iOS \(device.systemVersion))"),
        crypto: AppleCrypto(aes: SystemAes()),
        storeDir: Vault.open(),
        cacheDir: files.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "blobs").path(percentEncoded: false),
        key: KeychainKey(creates: true),
        sound: SoundDesk(studio: studio)
    )
}
