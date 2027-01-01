import XCTest

/// Вход на настоящем сервере (native/tools/test_server.py): звонок там всегда считается состоявшимся.
@MainActor
final class JourneyTests: XCTestCase {
    private let app = XCUIApplication()
    private var pad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    override func setUp() async throws {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(ru)", "-AppleLocale", "ru_RU"]
        app.launchEnvironment["QUAZAR_SERVER"] = "http://127.0.0.1:8000"
        XCUIDevice.shared.orientation = .portrait
    }

    func testSignIn() {
        app.launch()
        signOutIfNeeded()
        XCTAssert(app.buttons["Яндекс ID"].waitForExistence(timeout: 20), "сервер не ответил, какие входы включены")
        shot("login")
        if pad {
            XCUIDevice.shared.orientation = .landscapeLeft
            sleep(2)
            shot("login-wide")
            XCUIDevice.shared.orientation = .portrait
            sleep(1)
        }
        let phone = app.textFields["phone"]
        phone.tap()
        phone.typeText("89990000001")
        XCTAssertEqual(phone.value as? String, "+7 (999) 000-00-01", "«8» в начале — код страны")
        phone.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 5) + "12345")
        XCTAssertEqual(phone.value as? String, "+7 (999) 001-23-45", "стирание проходит сквозь дефисы")
    }

    func testCallThenRestartThenSignOut() {
        app.launch()
        signOutIfNeeded()
        type(phone: pad ? "9990000010" : "9990000009")
        shot("login-phone")
        app.buttons["Войти по звонку"].tap()
        XCTAssert(app.staticTexts["+7 (800) 123-45-67"].waitForExistence(timeout: 10))
        shot("login-call")
        let name = app.staticTexts[pad ? "Кирилл Дубов" : "Ирина Лапина"]
        XCTAssert(name.waitForExistence(timeout: 20))
        shot("home")
        // Вход лежит в зашифрованном хранилище и переживает перезапуск.
        app.terminate()
        app.launch()
        XCTAssert(name.waitForExistence(timeout: 15), "после перезапуска вход потерялся")
        signOutIfNeeded()
        app.terminate()
        app.launch()
        XCTAssert(app.textFields["phone"].waitForExistence(timeout: 15), "после выхода вход вернулся")
    }

    func testCodeScreen() async throws {
        let person = pad ? "9990000004" : "9990000003"
        // Код приходит туда, где человек уже вошёл: пусть у него будет такое устройство.
        try await signInElsewhere("+7" + person)
        app.launch()
        signOutIfNeeded()
        type(phone: person)
        app.buttons["Получить код в Quazar"].tap()
        let code = app.textFields["code"]
        XCTAssert(code.waitForExistence(timeout: 10))
        code.typeText("00000")
        XCTAssert(app.buttons["Войти"].waitForExistence(timeout: 10))
        sleep(2)
        shot("login-code")
        app.buttons["Другой номер или способ"].tap()
        XCTAssert(app.textFields["phone"].waitForExistence(timeout: 5))
    }

    func testSignup() {
        app.launch()
        signOutIfNeeded()
        app.buttons["Создать аккаунт"].tap()
        let tail = String(format: "%07d", Int.random(in: 1_000_000..<10_000_000))
        type(phone: "911" + tail)
        shot("signup-phone")
        app.buttons["Подтвердить звонком"].tap()
        let nickname = app.textFields["nickname"]
        XCTAssert(nickname.waitForExistence(timeout: 20))
        nickname.tap()
        nickname.typeText("new_\(tail)")
        XCTAssert(app.staticTexts["Никнейм свободен"].waitForExistence(timeout: 10))
        app.textFields["first-name"].tap()
        app.textFields["first-name"].typeText("Лев\n")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Нет'")).firstMatch.tap()
        shot("signup-profile")
        app.buttons["Создать аккаунт"].tap()
        XCTAssert(app.staticTexts["Лев"].waitForExistence(timeout: 20))
        signOutIfNeeded()
    }

    /// Страница входа открывается поверх приложения и возвращает в него. Яндекс на проверочном сервере подставной.
    func testYandex() {
        app.launch()
        signOutIfNeeded()
        XCTAssert(app.buttons["Яндекс ID"].waitForExistence(timeout: 20))
        app.buttons["Яндекс ID"].tap()
        let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let agree = system.alerts.buttons.element(boundBy: 1)
        XCTAssert(agree.waitForExistence(timeout: 10), "система не спросила разрешения открыть страницу входа")
        agree.tap()
        XCTAssert(app.staticTexts["Алиса Волкова"].waitForExistence(timeout: 30))
        signOutIfNeeded()
    }

    private func signInElsewhere(_ phone: String) async throws {
        let api = URL(string: "http://127.0.0.1:8000/api")!
        var login = URLRequest(url: api.appending(path: "auth/login"))
        login.httpMethod = "POST"
        login.setValue("application/json", forHTTPHeaderField: "Content-Type")
        login.httpBody = try JSONSerialization.data(withJSONObject: ["phone": phone, "password": "quazar-test-1"])
        let answer = try await URLSession.shared.data(for: login).0
        let token = try XCTUnwrap((JSONSerialization.jsonObject(with: answer) as? [String: Any])?["access_token"] as? String)
        var me = URLRequest(url: api.appending(path: "users/me"))
        me.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        _ = try await URLSession.shared.data(for: me)
    }

    private func type(phone number: String) {
        let phone = app.textFields["phone"]
        XCTAssert(phone.waitForExistence(timeout: 10))
        phone.tap()
        phone.typeText(number)
    }

    private func signOutIfNeeded() {
        let phone = app.textFields["phone"], leave = app.buttons["Выйти"]
        XCTAssert(phone.waitForExistence(timeout: 10) || leave.waitForExistence(timeout: 1))
        guard leave.exists else { return }
        let sure = app.alerts.buttons["Выйти"]
        leave.tap()
        // Сразу после страницы Яндекса первое нажатие может достаться ещё ей.
        if !sure.waitForExistence(timeout: 5) { leave.tap() }
        XCTAssert(sure.waitForExistence(timeout: 5))
        sure.tap()
        XCTAssert(phone.waitForExistence(timeout: 15))
    }

    private func shot(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = "\(pad ? "ipad" : "iphone")-\(name)"
        picture.lifetime = .keepAlways
        add(picture)
    }
}
