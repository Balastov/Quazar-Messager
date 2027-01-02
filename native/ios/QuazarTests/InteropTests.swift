import AVFoundation
import QuazarCore
import XCTest
@testable import Quazar

/// Ядро на iPhone выдаёт те же байты, что сайт. Эталон — web/scripts/native-core-vectors.ts, тот же, что у InteropTest в ядре.
final class InteropTests: XCTestCase {
    private let crypto = AppleCrypto(aes: SystemAes())
    private lazy var v: [String: Any] = {
        let file = Bundle(for: Self.self).url(forResource: "web-vectors", withExtension: "json")!
        return try! JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
    }()
    private func part(_ name: String) -> [String: String] { (v[name] as! [String: Any]).compactMapValues { $0 as? String } }
    private func list(_ name: String) -> [[String: String]] { v[name] as! [[String: String]] }
    private func bytes(_ base64: String) -> KotlinByteArray { PlatformCryptoKt.fromBase64(base64)! }
    private func key(_ name: String) -> AccountKey { AccountKey(seed: bytes(part(name)["seed"]!)) }

    func testBoxes() {
        for c in list("boxes") {
            XCTAssertEqual(Nacl.shared.publicKey(secretKey: bytes(c["secret"]!)).toBase64(), c["publicKey"])
            let boxed = Nacl.shared.box(message: bytes(c["message"]!), nonce: bytes(c["nonce"]!), theirPublicKey: bytes(c["theirPublic"]!), mySecretKey: bytes(c["secret"]!))
            XCTAssertEqual(boxed.toBase64(), c["boxed"])
        }
    }

    func testMessages() {
        let alice = key("alice"), bob = key("bob")
        for c in list("messages") {
            XCTAssertEqual(Envelope.companion.decrypt(payload: c["enc2"]!, secretKeys: [bob.seed]), c["text"])
            XCTAssertEqual(Envelope.companion.decrypt(payload: c["enc1"]!, secretKeys: [bob.seed]), c["text"])
            XCTAssertNil(Envelope.companion.decrypt(payload: c["enc2"]!, secretKeys: [key("old").seed]))
            let mine = Envelope(platform: crypto).encrypt(plaintext: c["text"]!, recipientPublicKey: bob.publicKeyBytes, senderPublicKey: alice.publicKeyBytes)
            XCTAssertEqual(Envelope.companion.decrypt(payload: mine, secretKeys: [alice.seed]), c["text"])
        }
    }

    /// Наш QR читается, и в нём тот же код, что у собеседника.
    func testSafetyQr() throws {
        let alice = key("alice").publicKey, bob = key("bob").publicKey
        let code = try XCTUnwrap(SafetyCode.companion.of(mine: alice, theirs: bob, platform: crypto))
        let drawn = try XCTUnwrap(QrCode.draw(code.qr)), side = CGFloat(drawn.width) + 80
        // Белое поле вокруг кода рисует экран.
        let page = UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { page in
            UIColor.white.setFill()
            page.fill(CGRect(x: 0, y: 0, width: side, height: side))
            UIImage(cgImage: drawn).draw(at: CGPoint(x: 40, y: 40))
        }
        let reader = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: nil)
        let text = try XCTUnwrap((reader?.features(in: CIImage(cgImage: page.cgImage!)).first as? CIQRCodeFeature)?.messageString)
        XCTAssertEqual(SafetyCode.companion.parse(text: text)?.digits, SafetyCode.companion.of(mine: bob, theirs: alice, platform: crypto)?.digits)
        XCTAssertNil(SafetyCode.companion.parse(text: "https://quazar-msg.ru"))
    }

    /// Случайность, PBKDF2 и AES-GCM берём у системы: проверяем и их.
    func testArchiveAndCopies() throws {
        XCTAssertEqual(KeyArchive(platform: crypto).open(blob: v["archive"] as! String, userId: "alice-id", key: key("alice"))?.map(\.publicKey), [key("old").publicKey])
        let copy = part("backup")
        XCTAssertEqual(KeyBackup(platform: crypto).open(backup: copy["blob"]!, password: copy["password"]!).publicKey, key("alice").publicKey)
        let site = part("passkey"), backup = PasskeyBackup(platform: crypto), prf = bytes(site["prf"]!)
        XCTAssertEqual(backup.salt().toBase64(), site["salt"])
        XCTAssertEqual(backup.open(blob: site["blob"]!, prf: prf, userId: site["userId"]!)?.publicKey, key("alice").publicKey)
        XCTAssertNil(backup.open(blob: site["blob"]!, prf: prf, userId: "bob-id"))
        XCTAssertEqual(backup.open(blob: backup.seal(key: key("bob"), prf: prf, userId: "bob-id"), prf: prf, userId: "bob-id")?.publicKey, key("bob").publicKey)
        XCTAssertEqual(SafetyCode.companion.of(mine: key("alice").publicKey, theirs: key("bob").publicKey, platform: crypto)?.description, v["fingerprint"] as? String)
    }

    func testStoreKeepsSecretsSealed() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString).path(percentEncoded: false)
        let store = DeviceStore(dir: dir, crypto: crypto, key: KeychainKey(creates: true))
        let secret = bytes(Data("секрет".utf8).base64EncodedString())
        try await store.write(name: "keys/alice", value: secret)
        try await store.write(name: "keys/bob", value: secret)
        // Новое хранилище с тем же ключом из Keychain, как после перезапуска.
        let again = DeviceStore(dir: dir, crypto: crypto, key: KeychainKey(creates: true))
        let read = try await again.read(name: "keys/alice")
        XCTAssertEqual(read?.toBase64(), secret.toBase64())
        let files = try FileManager.default.contentsOfDirectory(atPath: dir)
        XCTAssertEqual(files.count, 2)
        for file in files { XCTAssertNil(try Data(contentsOf: URL(filePath: "\(dir)/\(file)")).range(of: Data("секрет".utf8))) }
        // Подменить один файл другим нельзя.
        try Data(contentsOf: URL(filePath: "\(dir)/\(files[0])")).write(to: URL(filePath: "\(dir)/\(files[1])"))
        var refused = 0
        for name in ["keys/alice", "keys/bob"] { do { _ = try await again.read(name: name) } catch { refused += 1 } }
        XCTAssertEqual(refused, 1)
        try await again.deleteAll(prefix: "keys/")
        let gone = try await again.read(name: "keys/alice")
        XCTAssertNil(gone)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir).count, 0)
    }

    /// Голосовое, записанное сайтом в Chrome (Opus в WebM), iPhone играет после перекладки в CAF.
    func testVoiceFromTheSite() throws {
        let webm = try Data(contentsOf: Bundle(for: Self.self).url(forResource: "voice", withExtension: "webm")!)
        let caf = try XCTUnwrap(Opus.shared.toCaf(file: bytes(webm.base64EncodedString())))
        let sound = try AVAudioPlayer(data: Data(base64Encoded: caf.toBase64())!)
        XCTAssertEqual(sound.duration, 1.5, accuracy: 0.3)
        XCTAssert(sound.prepareToPlay())
        // Внутри именно гудок, а не тишина.
        let file = FileManager.default.temporaryDirectory.appending(path: "voice.caf")
        try Data(base64Encoded: caf.toBase64())!.write(to: file)
        let audio = try AVAudioFile(forReading: file)
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: 48_000))
        try audio.read(into: buffer)
        let loudest = (0..<Int(buffer.frameLength)).map { abs(buffer.floatChannelData![0][$0]) }.max() ?? 0
        XCTAssertGreaterThan(loudest, 0.2)
    }
}
