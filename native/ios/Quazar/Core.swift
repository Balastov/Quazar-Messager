import CryptoKit
import Foundation
import QuazarCore
import Security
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
    return AppCore(
        server: server,
        client: ClientInfo(name: "ios-native/\(version)", userAgent: "QuazarIOS/\(version) (\(kind); iOS \(device.systemVersion))"),
        crypto: AppleCrypto(aes: SystemAes()),
        storeDir: files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appending(path: "store").path(percentEncoded: false),
        cacheDir: files.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "blobs").path(percentEncoded: false),
        key: KeychainKey(),
        sound: SoundDesk(studio: studio)
    )
}

/// AES-256-GCM из CryptoKit. Из Kotlin она недоступна, остальную криптографию ядро берёт у системы само.
final class SystemAes: AesGcm {
    func seal(key: Data, iv: Data, plain: Data, bound: Data) -> Data? {
        guard let nonce = try? AES.GCM.Nonce(data: iv),
              let box = try? AES.GCM.seal(plain, using: SymmetricKey(data: key), nonce: nonce, authenticating: bound) else { return nil }
        return box.ciphertext + box.tag
    }

    func open(key: Data, iv: Data, sealed: Data, bound: Data) -> Data? {
        guard sealed.count >= 16, let nonce = try? AES.GCM.Nonce(data: iv),
              let box = try? AES.GCM.SealedBox(nonce: nonce, ciphertext: sealed.dropLast(16), tag: sealed.suffix(16)) else { return nil }
        return try? AES.GCM.open(box, using: SymmetricKey(data: key), authenticating: bound)
    }
}

/// Ключ файлов приложения: лежит в Keychain, в резервные копии и на другие устройства не уходит.
final class KeychainKey: StoreKey {
    private let lock = NSLock()
    private var ready: Data?
    private let place: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "ru.quazarmsg.store", kSecAttrAccount: "files"]

    func get() -> Data? {
        lock.withLock {
            if ready == nil { ready = load() }
            return ready
        }
    }

    private func load() -> Data? {
        var found: CFTypeRef?
        switch SecItemCopyMatching(place.merging([kSecReturnData: true]) { $1 } as CFDictionary, &found) {
        case errSecSuccess: return found as? Data
        case errSecItemNotFound: return create()
        // Остальные ошибки временные: новый ключ сделал бы прежние файлы нечитаемыми.
        default: return nil
        }
    }

    private func create() -> Data? {
        let fresh = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        // Доступен и в фоне после первой разблокировки: иначе уведомление не расшифровать.
        let item = place.merging([kSecValueData: fresh, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 }
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess ? fresh : nil
    }
}
