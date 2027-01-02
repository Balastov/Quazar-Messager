import CryptoKit
import Foundation
import QuazarCore
import Security

/// Общее хранилище приложения и расширения, которое расшифровывает уведомления: вход и ключи лежат в папке их группы.
enum Vault {
    static let group = "group.ru.quazarmsg.app"
    private static var files: FileManager { .default }
    /// nil — сборка без права на группу: обходимся своей папкой, уведомления останутся без текста.
    private static let shared = files.containerURL(forSecurityApplicationGroupIdentifier: group)
    static var keychain: String? { shared == nil ? nil : group }
    private static var own: URL { files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appending(path: "store") }
    static var store: URL { shared?.appending(path: "store") ?? own }

    /// Для приложения. Первая сборка хранила всё у себя: переносим, чтобы не входить заново.
    static func open() -> String {
        if shared != nil, files.fileExists(atPath: own.path(percentEncoded: false)), !files.fileExists(atPath: store.path(percentEncoded: false)) { try? files.moveItem(at: own, to: store) }
        return store.path(percentEncoded: false)
    }

    /// Сервер, на который ходит приложение: у проверок он свой.
    static var server: String {
        get { UserDefaults(suiteName: group)?.string(forKey: "server") ?? Bundle.main.infoDictionary?["QuazarServer"] as? String ?? "https://quazar-msg.ru" }
        set { if shared != nil { UserDefaults(suiteName: group)?.set(newValue, forKey: "server") } }
    }

    /// Достаёт из общего хранилища текст для уведомления.
    static func reader() -> NoticeReader {
        NoticeReader(server: server, client: client("notices"), crypto: AppleCrypto(aes: SystemAes()), storeDir: store.path(percentEncoded: false), key: KeychainKey(creates: false))
    }

    /// Отправляет из «Поделиться».
    static func courier() -> ShareCore {
        ShareCore(server: server, client: client("share"), crypto: AppleCrypto(aes: SystemAes()), storeDir: store.path(percentEncoded: false), key: KeychainKey(creates: false))
    }

    private static func client(_ part: String) -> ClientInfo {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        return ClientInfo(name: "ios-native/\(version)", userAgent: "QuazarIOS/\(version) (\(part))")
    }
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
    private let creates: Bool
    private let lock = NSLock()
    private var ready: Data?

    /// Расширение ключ только читает: свой сделал бы общие файлы нечитаемыми.
    init(creates: Bool) { self.creates = creates }

    func get() -> Data? {
        lock.withLock {
            if ready == nil { ready = load() }
            return ready
        }
    }

    private func place(_ group: String?) -> [CFString: Any] {
        var place: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "ru.quazarmsg.store", kSecAttrAccount: "files"]
        if let group { place[kSecAttrAccessGroup] = group }
        return place
    }

    private func load() -> Data? {
        var (found, status) = find(Vault.keychain)
        // Первая сборка держала ключ только у приложения.
        if status == errSecItemNotFound, creates, Vault.keychain != nil {
            (found, status) = find(nil)
            if let found { return add(found) }
        }
        switch status {
        case errSecSuccess: return found
        case errSecItemNotFound: return creates ? add(SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }) : nil
        // Остальные ошибки временные: новый ключ сделал бы прежние файлы нечитаемыми.
        default: return nil
        }
    }

    private func find(_ group: String?) -> (Data?, OSStatus) {
        var found: CFTypeRef?
        let status = SecItemCopyMatching(place(group).merging([kSecReturnData: true]) { $1 } as CFDictionary, &found)
        return (found as? Data, status)
    }

    private func add(_ key: Data) -> Data? {
        // Доступен и в фоне после первой разблокировки: иначе уведомление не расшифровать.
        let item = place(Vault.keychain).merging([kSecValueData: key, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 }
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess ? key : nil
    }
}
