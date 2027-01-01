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
        wide("login")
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
        type(phone: pad ? "9990000013" : "9990000012")
        shot("login-phone")
        app.buttons["Войти по звонку"].tap()
        XCTAssert(app.staticTexts["+7 (800) 123-45-67"].waitForExistence(timeout: 10))
        shot("login-call")
        XCTAssert(app.navigationBars["Чаты"].waitForExistence(timeout: 20))
        // Вход лежит в зашифрованном хранилище и переживает перезапуск.
        app.terminate()
        app.launch()
        XCTAssert(app.buttons["Настройки"].waitForExistence(timeout: 15), "после перезапуска вход потерялся")
        app.buttons["Настройки"].tap()
        XCTAssert(app.staticTexts[pad ? "Олег Рябов" : "Людмила Сомова"].waitForExistence(timeout: 5))
        sleep(1)
        shot("settings")
        app.buttons["Закрыть"].tap()
        signOutIfNeeded()
        app.terminate()
        app.launch()
        XCTAssert(app.textFields["phone"].waitForExistence(timeout: 15), "после выхода вход вернулся")
    }

    /// Двое переписываются по очереди на одном устройстве: ключи после выхода остаются.
    func testConversation() {
        let first = pad ? "9990000013" : "9990000012", second = pad ? "9990000015" : "9990000014"
        let firstName = pad ? "Олег Рябов" : "Людмила Сомова", secondName = pad ? "Павел Ершов" : "Маргарита Белова"
        app.launch()
        // Чтобы ей можно было написать, у неё уже должен быть ключ.
        enter(second)
        theme("Тёмная")
        app.buttons["Новый чат"].tap()
        app.buttons["notes"].tap()
        write("Ключ от квартиры, где **деньги** лежат")
        XCTAssert(app.staticTexts["Ключ от квартиры, где деньги лежат"].waitForExistence(timeout: 10))
        back()

        enter(first)
        app.searchFields.firstMatch.tap()
        app.searchFields.firstMatch.typeText(String(secondName.prefix(4)))
        let person = app.staticTexts[secondName].firstMatch
        XCTAssert(person.waitForExistence(timeout: 10), "человека не нашли")
        person.tap()
        write("Привет! Это первое сообщение с \(pad ? "iPad" : "iPhone").")
        write("План такой:\n- вход\n- переписка\n- звонки")
        write("Всё зашифровано, `сервер` видит только шум: https://quazar-msg.ru")
        XCTAssert(app.images["Отправлено"].firstMatch.waitForExistence(timeout: 15) || app.otherElements["Отправлено"].firstMatch.waitForExistence(timeout: 5), "сообщение не ушло")
        sleep(1)
        shot("chat")
        app.staticTexts["Привет! Это первое сообщение с \(pad ? "iPad" : "iPhone")."].press(forDuration: 0.8)
        XCTAssert(app.buttons["Ответить"].waitForExistence(timeout: 5))
        sleep(1)
        shot("menu")
        app.buttons["👍"].tap()
        XCTAssert(app.buttons["Реакция 👍, 1"].waitForExistence(timeout: 10))
        back()

        enter(second)
        let line = app.buttons["chat-\(firstName)"].firstMatch
        XCTAssert(line.waitForExistence(timeout: 15), "чат не появился")
        sleep(1)
        shot("list")
        line.tap()
        let hello = app.staticTexts["Привет! Это первое сообщение с \(pad ? "iPad" : "iPhone")."]
        XCTAssert(hello.waitForExistence(timeout: 15), "сообщение не расшифровалось")
        wide("chat")
        hello.press(forDuration: 0.8)
        app.buttons["Ответить"].tap()
        write("Вижу! И отвечаю с цитатой 🎉")
        XCTAssert(app.staticTexts["Вижу! И отвечаю с цитатой 🎉"].waitForExistence(timeout: 10))
        sleep(1)
        shot("reply")
        app.buttons["chat-head"].tap()
        XCTAssert(app.buttons["Отсканировать код собеседника"].waitForExistence(timeout: 5))
        sleep(1)
        shot("safety")
        app.buttons["Закрыть"].tap()
        back()
        theme("Светлая")
        line.tap()
        XCTAssert(hello.waitForExistence(timeout: 10))
        sleep(1)
        shot("chat-light")
        back()
        sleep(1)
        shot("list-light")
        theme("Тёмная")
    }

    private func theme(_ name: String) {
        app.buttons["Настройки"].tap()
        app.buttons[name].tap()
        app.buttons["Закрыть"].tap()
        XCTAssert(app.buttons["Настройки"].waitForExistence(timeout: 5))
    }

    /// Фото из «Фото» доходит до ленты. Снимки в симуляторе есть сразу.
    func testPhoto() {
        app.launch()
        enter(pad ? "9990000015" : "9990000014")
        app.buttons["Новый чат"].tap()
        app.buttons["notes"].tap()
        XCTAssert(app.buttons["Прикрепить"].waitForExistence(timeout: 10))
        app.buttons["Прикрепить"].tap()
        app.buttons["Фото или видео"].tap()
        let photo = app.scrollViews.images.matching(NSPredicate(format: "identifier == 'PXGGridLayout-Info'")).firstMatch
        XCTAssert(photo.waitForExistence(timeout: 20), "выбор фото не открылся")
        sleep(1)
        // Сетку «Фото» рисует другой процесс: система считает снимок недоступным для нажатия, поэтому жмём по месту.
        photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        for name in ["Добавить", "Готово", "Add", "Done"] where app.buttons[name].exists { app.buttons[name].firstMatch.tap(); break }
        let send = app.buttons["Отправить"]
        XCTAssert(send.waitForExistence(timeout: 20), "фото не подготовилось")
        sleep(1)
        shot("picked")
        send.tap()
        XCTAssert(app.buttons["Фото"].firstMatch.waitForExistence(timeout: 30), "фото не дошло до ленты")
        sleep(2)
        shot("photo")
        wide("photo")
        back()
    }

    /// Камеры в симуляторе нет: кружок там снимает нарисованную картинку (RoundCamera.pretend).
    func testRoundSearchSticker() {
        app.launch()
        if !app.buttons["Настройки"].waitForExistence(timeout: 15) { enter(pad ? "9990000015" : "9990000014") }
        app.buttons["Новый чат"].tap()
        app.buttons["notes"].tap()
        write("Иголка лежит в стоге сена")

        app.buttons["Прикрепить"].tap()
        app.buttons["Кружок"].tap()
        let record = app.buttons["Записать кружок"]
        XCTAssert(record.waitForExistence(timeout: 10))
        record.tap()
        sleep(3)
        shot("round")
        app.buttons["Отправить кружок"].tap()
        let round = app.buttons["Кружок"].firstMatch
        XCTAssert(round.waitForExistence(timeout: 30), "кружок не дошёл до ленты")
        sleep(1)
        round.tap()
        sleep(1)
        shot("round-plays")

        app.buttons["Поиск в чате"].tap()
        app.textFields["chat-search"].typeText("иголка")
        let hit = app.buttons["hit"].firstMatch
        XCTAssert(hit.waitForExistence(timeout: 10), "сообщение не нашлось")
        sleep(1)
        shot("search")
        hit.tap()
        XCTAssert(app.staticTexts["Иголка лежит в стоге сена"].firstMatch.waitForExistence(timeout: 10))

        app.buttons["Стикеры"].tap()
        let choice = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Стикер '")).firstMatch
        XCTAssert(choice.waitForExistence(timeout: 20), "стикеры не загрузились")
        sleep(2)
        shot("stickers")
        choice.tap()
        XCTAssert(app.descendants(matching: .any)["sticker"].firstMatch.waitForExistence(timeout: 20), "стикер не дошёл до ленты")
        sleep(3)
        shot("sticker")
        let before = XCUIScreen.main.screenshot().pngRepresentation
        usleep(400_000)
        XCTAssertNotEqual(before, XCUIScreen.main.screenshot().pngRepresentation, "стикер не двигается")
        wide("sticker")
    }

    /// Звезда «Экипаж «Вояджера»» из test_server.py: Спутники, опрос, ветка, поиск и люди в Комнатах.
    func testRouteThroughStars() async throws {
        app.launch()
        if !app.buttons["Настройки"].waitForExistence(timeout: 15) { enter(pad ? "9990000015" : "9990000014") }
        app.buttons["side-stars"].tap()
        let bridge = app.buttons["satellite-мостик"]
        XCTAssert(bridge.waitForExistence(timeout: 20), "Звезда не открылась")
        for who in ["mila", "oleg"] {
            _ = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:8000/test/rooms/joined/00000000-0000-4000-8000-00000000c0de/\(who)")!)
        }
        let room = app.buttons["room-Рубка"]
        XCTAssert(room.staticTexts["Людмила Сомова"].waitForExistence(timeout: 15) || room.label.contains("Людмила Сомова"), "не видно, кто в Комнате")
        sleep(1)
        shot("stars")
        wide("stars")

        room.tap()
        XCTAssert(app.buttons["Чат Комнаты"].waitForExistence(timeout: 10))
        sleep(1)
        shot("star-room")
        wide("star-room")
        app.buttons["Чат Комнаты"].tap()
        write("Я на месте")
        XCTAssert(app.staticTexts["Я на месте"].waitForExistence(timeout: 10), "чат Комнаты не открылся")
        backToStars()

        bridge.tap()
        let option = app.buttons.matching(identifier: "option").firstMatch
        XCTAssert(option.waitForExistence(timeout: 15), "опроса нет в ленте")
        option.tap()
        XCTAssert(app.staticTexts["3 голоса"].waitForExistence(timeout: 10), "голос не засчитан")
        XCTAssert(app.staticTexts["Людмила Сомова, \(pad ? "Павел Ершов" : "Маргарита Белова")"].exists || app.buttons["option"].firstMatch.label.contains("Людмила Сомова"), "не видно, кто за что")
        sleep(1)
        shot("satellite")
        wide("satellite")

        app.buttons["replies"].tap()
        XCTAssert(app.staticTexts["Кофе это не вернёт."].waitForExistence(timeout: 10), "ветка не открылась")
        write("Кофе уже на пути к Юпитеру")
        XCTAssert(app.staticTexts["3 ответа"].waitForExistence(timeout: 10), "ответ не дошёл до ветки")
        sleep(1)
        shot("thread")
        wide("thread")
        if !pad { leaveBranch(); backToStars() }

        app.buttons["satellite-бортовой журнал"].tap()
        XCTAssert(app.staticTexts["Здесь пишут только владелец и админы"].waitForExistence(timeout: 10))
        backToStars()

        // Нашли в ветке — открылась ветка.
        bridge.tap()
        XCTAssert(app.buttons["Поиск в чате"].waitForExistence(timeout: 10))
        app.buttons["Поиск в чате"].tap()
        app.textFields["chat-search"].typeText("юпитер")
        let hit = app.buttons["hit"].firstMatch
        XCTAssert(hit.waitForExistence(timeout: 15), "сервер не нашёл сообщение")
        sleep(1)
        shot("star-search")
        wide("star-search")
        hit.tap()
        XCTAssert(app.staticTexts["3 ответа"].waitForExistence(timeout: 10), "ветка из поиска не открылась")
        if !pad { leaveBranch(); backToStars() }

        theme("Светлая")
        sleep(1)
        shot("stars-light")
        wide("stars-light")
        theme("Тёмная")
        app.buttons["side-chats"].tap()
        XCTAssert(app.navigationBars["Чаты"].waitForExistence(timeout: 5))
    }

    private func backToStars() {
        if !pad { tapBack() }
        XCTAssert(app.buttons["satellite-мостик"].waitForExistence(timeout: 10), "не вернулись к Звезде")
        sleep(1)
    }

    /// Из ветки — в её Спутник, а не сразу к списку.
    private func leaveBranch() {
        tapBack()
        XCTAssert(app.buttons["replies"].waitForExistence(timeout: 10), "из ветки вернулись не в Спутник")
        sleep(1)
    }

    /// Кнопка в левом верхнем углу: в дереве экрана рядом бывают и кнопки списка, который под чатом.
    private func tapBack() {
        let corner = app.navigationBars.buttons.allElementsBoundByIndex.first { $0.isHittable && $0.frame.minX < 60 }
        XCTAssertNotNil(corner, "нет кнопки «Назад»")
        corner?.tap()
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
        XCTAssert(app.buttons["Настройки"].waitForExistence(timeout: 20))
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
        XCTAssert(app.buttons["Настройки"].waitForExistence(timeout: 30))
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

    /// Войти звонком, выйдя из прежнего аккаунта.
    private func enter(_ number: String) {
        signOutIfNeeded()
        type(phone: number)
        app.buttons["Войти по звонку"].tap()
        XCTAssert(app.buttons["Настройки"].waitForExistence(timeout: 60), "вход по звонку не закончился")
    }

    private func write(_ text: String) {
        let field = app.textViews["message"].exists ? app.textViews["message"] : app.textFields["message"]
        XCTAssert(field.waitForExistence(timeout: 15), "поле сообщения не открылось")
        field.tap()
        field.typeText(text)
        app.buttons["Отправить"].tap()
    }

    /// На iPhone — назад к списку; на iPad он и так рядом.
    private func back() {
        if !pad { app.navigationBars.buttons.element(boundBy: 0).tap() }
        XCTAssert(app.buttons["Настройки"].waitForExistence(timeout: 10))
    }

    private func signOutIfNeeded() {
        let phone = app.textFields["phone"], settings = app.buttons["Настройки"]
        XCTAssert(phone.waitForExistence(timeout: 10) || settings.waitForExistence(timeout: 5))
        guard settings.exists else { return }
        let leave = app.buttons["Выйти"].firstMatch, sure = app.alerts.buttons["Выйти"]
        settings.tap()
        // Сразу после страницы Яндекса первое нажатие может достаться ещё ей. Второе — только если настройки и правда
        // не открылись: на их месте там «Закрыть».
        if !leave.waitForExistence(timeout: 20), settings.isHittable { settings.tap() }
        XCTAssert(leave.waitForExistence(timeout: 20), "настройки не открылись")
        leave.tap()
        XCTAssert(sure.waitForExistence(timeout: 20), "нет вопроса о выходе")
        sure.tap()
        XCTAssert(phone.waitForExistence(timeout: 30), "после выхода нет экрана входа")
    }

    /// Тот же экран на iPad в альбомной ориентации; iPhone так не держат.
    private func wide(_ name: String) {
        guard pad else { return }
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(2)
        shot("\(name)-wide")
        XCUIDevice.shared.orientation = .portrait
        sleep(1)
    }

    private func shot(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = "\(pad ? "ipad" : "iphone")-\(name)"
        picture.lifetime = .keepAlways
        add(picture)
    }
}
