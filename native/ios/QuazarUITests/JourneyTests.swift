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
        // Сбой в testLock оставляет замок включённым: без этого следующие проверки упрутся в код-пароль.
        app.launchEnvironment["QUAZAR_LOCK"] = "1"
        XCUIDevice.shared.orientation = .portrait
    }

    /// Не прошло — оставляем, что было на экране.
    override func tearDown() async throws {
        guard testRun.map({ $0.totalFailureCount > 0 }) == true else { return }
        shot("failed-\(name.filter(\.isLetter))")
        print(app.debugDescription)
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
        XCTAssert(becomes(phone, "+7 (999) 000-00-01"), "«8» в начале — код страны: \(phone.value ?? "")")
        phone.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 5) + "12345")
        XCTAssert(becomes(phone, "+7 (999) 001-23-45"), "стирание проходит сквозь дефисы: \(phone.value ?? "")")
    }

    /// Последняя цифра появляется в поле на миг позже, чем закончился набор.
    private func becomes(_ field: XCUIElement, _ value: String) -> Bool {
        XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", value), object: field)], timeout: 5) == .completed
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
        XCTAssert(tap(line, until: hello), "чат не открылся")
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

    /// Задачи рабочей Звезды, своя Звезда с опросом и вступление по ссылке.
    func testRouteThroughTasks() {
        app.launch()
        if !app.buttons["Настройки"].waitForExistence(timeout: 15) { enter(pad ? "9990000015" : "9990000014") }
        app.buttons["side-stars"].tap()
        let tasks = app.buttons["tasks"]
        if !tasks.waitForExistence(timeout: 20) { shot("no-tasks"); XCTFail("нет раздела «Задачи»") }
        tasks.tap()
        let add = app.buttons["Новая задача"].firstMatch
        XCTAssert(add.waitForExistence(timeout: 10), "нельзя завести задачу")
        add.tap()
        let title = "Починить гравитацию"
        fill("title", title)
        fill("Дни", "1")
        sleep(1)
        shot("task-form")
        press("Создать задачу")
        let row = app.buttons["task-\(title)"]
        XCTAssert(row.waitForExistence(timeout: 15), "задачи нет в списке")
        sleep(1)
        shot("tasks")
        row.tap()
        press("В работе")
        fill("Часов", "2")
        fill("comment", "Проверили гироскопы")
        press("Списать")
        XCTAssert(app.staticTexts["Списано 2 ч"].waitForExistence(timeout: 15), "время не списалось")
        XCTAssert(app.buttons["В работе"].isSelected, "статус не сохранился")
        sleep(1)
        shot("task")
        wide("task")
        tapBack()
        XCTAssert(row.waitForExistence(timeout: 10))
        if !pad { tapBack() }

        // Своя Звезда: Спутник, опрос, ссылка.
        switchStar("Создать Звезду")
        fill("name", "Клуб «Перигей»\n")
        press("Игры", starts: true)
        sleep(1)
        shot("new-star")
        press("Создать Звезду")
        let invite = app.buttons["Пригласить людей"]
        XCTAssert(invite.waitForExistence(timeout: 20), "новая Звезда не открылась")
        invite.tap()
        press("7 дней")
        press("Создать ссылку")
        XCTAssert(app.buttons["Отозвать"].firstMatch.waitForExistence(timeout: 10), "ссылки нет")
        sleep(1)
        shot("invite")
        app.buttons["Закрыть"].tap()
        app.buttons["Новый Спутник"].tap()
        fill("name", "стратегия")
        press("Создать")
        let attach = app.buttons["Прикрепить"].firstMatch
        XCTAssert(attach.waitForExistence(timeout: 15), "новый Спутник не открылся")
        attach.tap()
        press("Опрос")
        fill("question", "Во что играем в субботу?")
        fill("option-1", "Шахматы")
        fill("option-2", "Го")
        sleep(1)
        shot("new-poll")
        press("Опубликовать")
        XCTAssert(app.buttons["option"].firstMatch.waitForExistence(timeout: 15), "опроса нет в ленте")
        if !pad { tapBack() }

        switchStar("Вступить по ссылке")
        fill("link", "https://quazar-msg.ru/invite/baikal-dock")
        press("Проверить")
        XCTAssert(app.buttons["Вступить"].waitForExistence(timeout: 10), "приглашение не прочиталось")
        sleep(1)
        shot("join")
        press("Вступить")
        XCTAssert(app.buttons["satellite-зал ожидания"].waitForExistence(timeout: 20), "не вступили")
        // Следующим проверкам нужна прежняя Звезда.
        app.buttons["star"].tap()
        press("Экипаж", starts: true)
        XCTAssert(tasks.waitForExistence(timeout: 20))
        app.buttons["side-chats"].tap()
    }

    /// Календарь броней и сбор группы.
    func testRouteThroughCalendar() {
        app.launch()
        if !app.buttons["Настройки"].waitForExistence(timeout: 15) { enter(pad ? "9990000015" : "9990000014") }
        app.buttons["side-stars"].tap()
        let calendar = app.buttons["Календарь броней: Рубка"]
        XCTAssert(calendar.waitForExistence(timeout: 20), "у Комнаты нет календаря")
        calendar.tap()
        XCTAssert(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Сверка курса")).firstMatch.waitForExistence(timeout: 15), "брони не загрузились")
        sleep(1)
        shot("calendar")
        wide("calendar")
        app.buttons["День"].tap()
        sleep(1)
        shot("calendar-day")
        app.buttons["Месяц"].tap()
        sleep(1)
        shot("calendar-month")
        app.buttons["Неделя"].tap()
        app.buttons["Позже"].tap()
        press("Забронировать")
        fill("title", "Обед на орбите")
        sleep(1)
        shot("booking-form")
        press("Забронировать")
        let mine = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Обед на орбите")).firstMatch
        XCTAssert(mine.waitForExistence(timeout: 15), "брони нет в календаре")
        sleep(1)
        mine.tap()
        press("Когда напомнить")
        press("За сутки")
        sleep(1)
        shot("remind")
        press("Сохранить")
        sleep(1)
        mine.tap()
        XCTAssert(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "За сутки")).firstMatch.waitForExistence(timeout: 10), "напоминание не сохранилось")
        press("Отменить бронь")
        sleep(1)
        press("Отменить бронь")
        XCTAssert(mine.waitForNonExistence(timeout: 15), "бронь не отменилась")
        if !pad { tapBack() }

        app.buttons["satellite-камбуз"].tap()
        XCTAssert(app.buttons["Записаться"].waitForExistence(timeout: 15), "сбора нет в ленте")
        app.buttons["Записаться"].tap()
        XCTAssert(app.buttons["Выйти из сбора"].waitForExistence(timeout: 10), "не записались")
        sleep(1)
        shot("gathering")
        backToStars()
        app.buttons["side-chats"].tap()
    }

    /// Вписать в поле по его метке; если клавиатура его закрыла — докрутить.
    private func fill(_ id: String, _ text: String) {
        let field = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@ AND elementType IN %@", id, [XCUIElement.ElementType.textField.rawValue, XCUIElement.ElementType.textView.rawValue])).firstMatch
        XCTAssert(field.waitForExistence(timeout: 10), "нет поля \(id)")
        for _ in 0..<4 where !field.isHittable { app.swipeUp(velocity: .slow) }
        field.tap()
        field.typeText(text)
    }

    /// Нажать верхнюю кнопку с такой подписью. Клавиатуру сначала убираем: она закрывает низ листа.
    private func press(_ label: String, starts: Bool = false) {
        let found = app.buttons.matching(NSPredicate(format: starts ? "label BEGINSWITH %@" : "label == %@", label))
        XCTAssert(found.firstMatch.waitForExistence(timeout: 10), "нет кнопки «\(label)»")
        for _ in 0..<5 {
            if let button = found.allElementsBoundByIndex.last(where: { $0.isHittable && $0.isEnabled }) { button.tap(); return }
            app.swipeUp(velocity: .slow)
        }
        XCTFail("кнопка «\(label)» не нажимается")
    }

    /// Пока уезжает прежний экран, система нажатия не принимает, а на занятом Mac он уезжает долго: нажимаем ещё раз, как сделал бы человек.
    private func tap(_ button: XCUIElement, until goal: XCUIElement) -> Bool {
        for _ in 0..<3 {
            if button.isHittable { button.tap() }
            if goal.waitForExistence(timeout: 10) { return true }
            print("нажатие пропало: \(button)")
        }
        return false
    }

    /// Докрутить список, чтобы строка вышла из-под нижнего меню.
    private func uncover(_ row: XCUIElement) -> XCUIElement {
        let menu = app.buttons["side-chats"].frame.minY
        func point(_ y: CGFloat) -> XCUICoordinate { app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 120, dy: y)) }
        for _ in 0..<5 where !row.exists || row.frame.maxY > menu { point(menu - 60).press(forDuration: 0.05, thenDragTo: point(menu - 300)) }
        return row
    }

    private func switchStar(_ action: String) {
        let picker = app.buttons["star"]
        XCTAssert(picker.waitForExistence(timeout: 10), "нет списка Звёзд")
        picker.tap()
        press(action)
        sleep(1)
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
        let all = app.navigationBars.buttons.allElementsBoundByIndex
        // На iPad слева ещё и список со своими кнопками.
        let corner = (pad ? all.first { $0.identifier == "BackButton" && $0.isHittable } : nil) ?? all.first { $0.isHittable && $0.frame.minX < 60 }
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

        // Этот же аккаунт и удаляем.
        app.buttons["Настройки"].tap()
        press("Удалить аккаунт", starts: false)
        XCTAssert(app.buttons["Продолжить"].waitForExistence(timeout: 15), "не видно, что пропадёт")
        sleep(1)
        shot("delete-account")
        app.buttons["Продолжить"].tap()
        let sure = app.buttons["Удалить насовсем"]
        XCTAssert(sure.waitForExistence(timeout: 30), "подтверждение звонком не закончилось")
        sleep(1)
        shot("delete-sure")
        sure.tap()
        XCTAssert(app.textFields["phone"].waitForExistence(timeout: 30), "после удаления нет экрана входа")
        type(phone: "911" + tail)
        app.buttons["Войти по звонку"].tap()
        XCTAssert(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'создайте аккаунт'")).firstMatch.waitForExistence(timeout: 15), "удалённый аккаунт ещё жив")
    }

    /// Спросить Звездочёта и перейти к сообщению, на которое он сослался.
    func testRouteToGazer() {
        app.launch()
        if !app.buttons["Настройки"].waitForExistence(timeout: 15) { enter(pad ? "9990000015" : "9990000014") }
        app.buttons["side-stars"].tap()
        let gazer = app.descendants(matching: .any)["gazer"].firstMatch
        XCTAssert(gazer.waitForExistence(timeout: 20), "нет Звездочёта")
        gazer.tap()
        let field = app.textFields["gazer-question"].exists ? app.textFields["gazer-question"] : app.textViews["gazer-question"]
        XCTAssert(field.waitForExistence(timeout: 15), "Звездочёт не открылся")
        sleep(1)
        shot("gazer-empty")
        field.tap()
        field.typeText("Кто выключил гравитацию?")
        app.buttons["Спросить"].tap()
        XCTAssert(app.buttons["Ответить иначе"].waitForExistence(timeout: 30), "ответа нет")
        sleep(1)
        shot("gazer")
        wide("gazer")
        let source = app.buttons.matching(NSPredicate(format: "label CONTAINS 'мостик'")).firstMatch
        XCTAssert(source.waitForExistence(timeout: 10), "нет источника")
        source.tap()
        XCTAssert(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'гравитацию? Мой кофе'")).firstMatch.waitForExistence(timeout: 20), "не показал сообщение")
    }

    /// «Путеводная» глазами учителя: Очередь, вход к ученику, решение о незнакомце, новый ученик и ссылка.
    func testRouteToGuide() {
        app.launch()
        enter("9990000016")
        app.buttons["side-stars"].tap()
        XCTAssert(app.buttons["Впустить: Соня"].waitForExistence(timeout: 30), "в Очереди нет Сони")
        sleep(1)
        shot("guide")
        wide("guide")

        uncover(app.buttons["pupil-Марк"]).tap()
        XCTAssert(app.buttons["Комната и устройства"].waitForExistence(timeout: 10), "комната ученика не открылась")
        sleep(1)
        shot("guide-pupil")
        app.buttons["Закрыть"].firstMatch.tap()

        app.buttons["Впустить: Соня"].tap()
        allow()
        XCTAssert(app.staticTexts["room-state"].waitForExistence(timeout: 20), "экран встречи не открылся")
        XCTAssert(app.buttons["Решить: Ирина"].waitForExistence(timeout: 15), "в Комнате не видно, кто ещё ждёт")
        sleep(2)
        shot("guide-meeting")
        wide("guide-meeting")
        app.buttons["Доска"].tap()
        XCTAssert(app.buttons["Рисовать"].waitForExistence(timeout: 30), "учителю нельзя рисовать")
        XCTAssert(app.buttons["Очистить доску"].exists, "учитель не может очистить доску")
        sleep(1)
        shot("guide-board")
        app.buttons["Закрыть доску"].tap()
        press("Решить: Ирина")
        let newcomer = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Новый ученик'")).firstMatch
        XCTAssert(newcomer.waitForExistence(timeout: 10), "нечего решать")
        sleep(1)
        shot("guide-decide")
        newcomer.tap()
        XCTAssert(app.buttons["Решить: Ирина"].waitForNonExistence(timeout: 15), "Ирина всё ещё ждёт")
        let out = app.buttons["Закончить встречу"]
        XCTAssert(out.waitForExistence(timeout: 20))
        out.tap()
        XCTAssert(app.buttons["pupil-Ирина"].waitForExistence(timeout: 20), "нет Комнаты нового ученика")

        uncover(app.buttons["Ссылка для учеников"]).tap()
        XCTAssert(app.buttons["Отправить"].waitForExistence(timeout: 10), "нет ссылки")
        sleep(1)
        shot("guide-link")
        app.buttons["Закрыть"].firstMatch.tap()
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

    /// Комната: войти, поднять руку, свернуть и выйти. Потом звонит человек с сайта, роль которого играет сама проверка.
    func testRouteThroughRooms() async throws {
        app.launch()
        if !app.buttons["Настройки"].waitForExistence(timeout: 15) { enter(pad ? "9990000015" : "9990000014") }
        app.buttons["side-stars"].tap()
        XCTAssert(app.buttons["satellite-мостик"].waitForExistence(timeout: 20), "Звезда не открылась")
        for who in ["mila", "oleg"] {
            _ = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:8000/test/rooms/joined/00000000-0000-4000-8000-00000000c0de/\(who)")!)
        }
        XCTAssert(tap(app.buttons["room-Рубка"], until: app.buttons["Войти в Комнату"]), "Комната не открылась")
        // Карточка ещё выезжает: нажатие в этот миг попадает мимо кнопки и закрывает её.
        sleep(1)
        press("Войти в Комнату")
        let state = app.staticTexts["room-state"]
        XCTAssert(allow(until: state), "экран Комнаты не открылся")
        let inside = NSPredicate(format: "label BEGINSWITH 'Комната'")
        let result = await XCTWaiter().fulfillment(of: [XCTNSPredicateExpectation(predicate: inside, object: state)], timeout: 30)
        XCTAssertEqual(result, .completed, "не соединились с Комнатой: \(state.label)")
        XCTAssert(app.buttons["soul-Людмила Сомова"].waitForExistence(timeout: 15), "не видно, кто рядом")
        sleep(2)
        shot("talk")
        wide("talk")

        app.buttons["soul-Людмила Сомова"].tap()
        XCTAssert(app.buttons["Не слышать"].waitForExistence(timeout: 10), "нет громкости человека")
        sleep(1)
        shot("talk-person")
        app.buttons["Закрыть"].firstMatch.tap()

        let hand = app.buttons["Поднять руку"]
        XCTAssert(hand.waitForExistence(timeout: 10), "нет кнопки руки")
        hand.tap()
        XCTAssert(app.buttons["Опустить руку"].waitForExistence(timeout: 10), "рука не поднялась")
        // О нашем приходе сервер узнаёт от LiveKit; здесь говорим ему сами.
        _ = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:8000/test/rooms/joined/00000000-0000-4000-8000-00000000c0de/\(pad ? "pavel" : "rita")")!)
        let watch = app.buttons["Смотреть вместе"]
        XCTAssert(watch.waitForExistence(timeout: 40), "нет кнопки «Совместного просмотра»")
        watch.tap()
        let link = app.textFields["watch-link"]
        XCTAssert(link.waitForExistence(timeout: 10), "«Совместный просмотр» не открылся")
        link.tap()
        link.typeText("https://example.com/film.mp4\n")
        XCTAssert(app.staticTexts["Очередь · 1"].waitForExistence(timeout: 15), "ролик не попал в очередь")
        sleep(1)
        shot("cinema")
        wide("cinema")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Убрать из очереди'")).firstMatch.tap()
        XCTAssert(app.staticTexts["Очередь · 1"].waitForNonExistence(timeout: 15), "ролик не убрался")
        app.buttons["Закрыть просмотр"].tap()

        app.buttons["Свернуть"].tap()
        XCTAssert(app.buttons["capsule"].waitForExistence(timeout: 10), "нет полоски свёрнутой Комнаты")
        sleep(1)
        shot("talk-capsule")
        app.buttons["capsule"].tap()
        XCTAssert(app.buttons["Выйти из Комнаты"].waitForExistence(timeout: 10))
        app.buttons["Выйти из Комнаты"].tap()
        XCTAssert(app.buttons["room-Рубка"].waitForExistence(timeout: 15), "из Комнаты не вышли")
        _ = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:8000/test/rooms/left/00000000-0000-4000-8000-00000000c0de/\(pad ? "pavel" : "rita")")!)

        let caller = try await Caller(phone: "+79990000010")
        try await caller.ring(pad ? "pavel" : "rita")
        XCTAssert(app.buttons["Принять"].waitForExistence(timeout: 15), "входящий звонок не показался")
        // Чат с ним новый: имя приходит мигом позже самого звонка.
        XCTAssert(app.staticTexts["Кирилл Дубов"].waitForExistence(timeout: 5), "не видно, кто звонит")
        sleep(1)
        shot("call-incoming")
        wide("call-incoming")
        app.buttons["Принять"].tap()
        XCTAssert(allow(until: app.buttons["Завершить звонок"]), "звонок не принялся")
        sleep(1)
        shot("call")
        wide("call")
        app.buttons["Завершить звонок"].tap()
        XCTAssert(app.buttons["Перезвонить"].waitForExistence(timeout: 10), "нет итога звонка")
        shot("call-ended")
        app.buttons["Закрыть"].firstMatch.tap()
        XCTAssert(app.buttons["side-calls"].waitForExistence(timeout: 10))
        app.buttons["side-calls"].tap()
        XCTAssert(app.buttons["Позвонить: Кирилл Дубов"].waitForExistence(timeout: 15), "звонка нет в журнале")
        sleep(1)
        shot("calls")
        wide("calls")
        app.buttons["side-chats"].tap()
        caller.leave()
    }

    /// «Путеводная» глазами ученика: ссылка, Очередь, встреча, доска, чат. За учителя отвечает сама проверка.
    func testRouteThroughRoomsOfTeacher() async throws {
        app.launch()
        if !app.buttons["Настройки"].waitForExistence(timeout: 15) { enter(pad ? "9990000015" : "9990000014") }
        app.buttons["side-stars"].tap()
        XCTAssert(app.buttons["satellite-мостик"].waitForExistence(timeout: 20), "Звезда не открылась")
        switchStar("Вступить по ссылке")
        fill("link", "http://127.0.0.1:8000/visit/risuem-s-ninoy")
        press("Проверить")
        let ask = app.buttons["Попроситься к учителю"]
        XCTAssert(ask.waitForExistence(timeout: 20), "ссылка учителя не открылась")
        press(pad ? "Я Павел" : "Я Маргарита")
        sleep(1)
        shot("visit-name")
        press("Попроситься к учителю")
        XCTAssert(app.staticTexts["waiting"].waitForExistence(timeout: 20), "не встали в Очередь")
        sleep(1)
        shot("visit-queue")
        wide("visit-queue")

        let teacher = try await Caller(phone: "+79990000018")
        let room = try await teacher.welcome()
        let state = app.staticTexts["room-state"]
        XCTAssert(allow(until: state), "учитель впустил, а Комната не открылась")
        let board = app.buttons["Доска"].firstMatch
        XCTAssert(board.waitForExistence(timeout: 10), "нет доски")
        let inside = NSPredicate(format: "label BEGINSWITH 'Комната'")
        let result = await XCTWaiter().fulfillment(of: [XCTNSPredicateExpectation(predicate: inside, object: state)], timeout: 30)
        XCTAssertEqual(result, .completed, "не соединились с Комнатой: \(state.label)")
        sleep(1)
        shot("visit-room")

        // Под Комнатой — экран ссылки, и на нём своя «Доска».
        press("Доска")
        XCTAssert(app.buttons["Рисовать"].waitForExistence(timeout: 30), "рисовать нельзя")
        let slate = app.descendants(matching: .any)["slate"]
        func stroke(_ from: CGVector, _ to: CGVector) { slate.coordinate(withNormalizedOffset: from).press(forDuration: 0.05, thenDragTo: slate.coordinate(withNormalizedOffset: to)) }
        // Доска — полосой посередине: на iPhone сверху и снизу от неё пусто.
        stroke(CGVector(dx: 0.1, dy: 0.45), CGVector(dx: 0.3, dy: 0.55))
        app.buttons["Розовый"].tap()
        stroke(CGVector(dx: 0.3, dy: 0.45), CGVector(dx: 0.1, dy: 0.55))
        func shows(_ text: String) -> Bool { XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS %@", text), object: slate)], timeout: 15) == .completed }
        XCTAssert(shows("Линий: 2"), "линии не нарисовались: \(slate.value ?? "")")
        try await teacher.pin("Домашнее задание: нарисовать кота", room: room)
        XCTAssert(shows("заметок: 1"), "заметка учителя не появилась")
        app.buttons["Добавить заметку"].tap()
        fill("note", "Кот будет рыжий")
        press("Добавить на доску")
        XCTAssert(shows("заметок: 2"), "своя заметка не появилась")
        sleep(1)
        shot("board")
        wide("board")
        if !pad {
            app.buttons["Повернуть доску"].tap()
            sleep(2)
            shot("board-lying")
            app.buttons["Повернуть доску"].tap()
            sleep(2)
        }
        app.buttons["Отменить мою линию"].tap()
        XCTAssert(shows("Линий: 1"), "линия не отменилась")
        app.buttons["Закрыть доску"].tap()
        let out = app.buttons["Выйти из Комнаты"]
        XCTAssert(out.waitForExistence(timeout: 10))
        out.tap()

        press("Чат и файлы")
        write("Спасибо за урок!")
        XCTAssert(app.staticTexts["Спасибо за урок!"].waitForExistence(timeout: 15), "сообщение не ушло")
        sleep(1)
        shot("visit-chat")
        wide("visit-chat")
        tapBack()
        XCTAssert(app.buttons["Войти"].waitForExistence(timeout: 15), "из чата не вернулись")
        shot("visit")
        if !pad { tapBack() }
        app.buttons["star"].tap()
        XCTAssert(app.buttons["teacher-Нина Аистова"].waitForExistence(timeout: 10), "учителя не запомнили")
        sleep(1)
        shot("visit-teachers")
        app.buttons["Закрыть"].firstMatch.tap()
    }

    /// Приглашение в Звезду нажали в другом приложении, а Quazar ещё не открыт.
    func testLinkOfSite() async throws {
        app.launch()
        if !app.buttons["Настройки"].waitForExistence(timeout: 15) { enter(pad ? "9990000015" : "9990000014") }
        app.terminate()
        app.launchEnvironment["QUAZAR_LINK"] = "http://127.0.0.1:8000/invite/\(try await Caller(phone: "+79990000007").invite())"
        app.launch()
        XCTAssert(app.staticTexts["Квазар Офис"].waitForExistence(timeout: 30), "приглашение по ссылке не открылось")
        XCTAssert(app.buttons["Вступить"].exists)
        sleep(1)
        shot("link-invite")
        app.buttons["Закрыть"].firstMatch.tap()
    }

    /// Замок: ушли и вернулись — переписка закрыта. Лица в симуляторе нет, и проверка с `QUAZAR_LOCK` всегда узнаёт.
    func testLock() {
        app.launchEnvironment["QUAZAR_LOCK"] = "1"
        app.launch()
        if !app.buttons["Настройки"].waitForExistence(timeout: 15) { enter(pad ? "9990000015" : "9990000014") }
        app.buttons["Настройки"].tap()
        let lock = app.switches["lock"]
        XCTAssert(lock.waitForExistence(timeout: 10), "настройки замка нет")
        for _ in 0..<5 where !lock.isHittable { app.swipeUp(velocity: .slow) }
        lock.switches.firstMatch.exists ? lock.switches.firstMatch.tap() : lock.tap()
        XCTAssert(app.staticTexts["Закрывать"].waitForExistence(timeout: 10), "замок не включился")
        sleep(1)
        shot("lock-setting")
        app.terminate()
        // Теперь открыть замок нечем: остаётся закрытая дверь.
        app.launchEnvironment["QUAZAR_LOCK"] = "0"
        app.launch()
        XCTAssert(app.buttons["Открыть"].waitForExistence(timeout: 20), "замок не закрылся")
        sleep(1)
        shot("lock")
        app.terminate()
        app.launchEnvironment["QUAZAR_LOCK"] = "1"
        app.launch()
        XCTAssert(app.buttons["Настройки"].waitForExistence(timeout: 20), "замок не открылся")
        XCTAssert(app.buttons["Открыть"].waitForNonExistence(timeout: 10))
        signOutIfNeeded()
    }

    /// «Поделиться»: расширение само отправляет в чат. Делимся ссылкой-приглашением, в системном листе выбираем Quazar.
    func testShare() {
        app.launch()
        enter(pad ? "9990000013" : "9990000012")
        app.buttons["Новый чат"].tap()
        app.buttons["notes"].tap()
        write("Записная книжка открыта")
        back()
        app.buttons["side-stars"].tap()
        XCTAssert(app.buttons["satellite-мостик"].waitForExistence(timeout: 20), "Звезда не открылась")
        app.buttons["Участники"].tap()
        press("Пригласить", starts: true)
        press("Создать ссылку")
        let share = app.buttons["share"].firstMatch
        XCTAssert(share.waitForExistence(timeout: 10), "ссылки нет")
        share.tap()
        let quazar = app.cells.matching(NSPredicate(format: "label == 'Quazar'")).firstMatch
        XCTAssert(quazar.waitForExistence(timeout: 20), "в листе «Поделиться» нет Quazar")
        quazar.tap()
        let notes = app.buttons["target-Записная книжка"]
        XCTAssert(notes.waitForExistence(timeout: 30), "расширение не показало чаты")
        notes.tap()
        sleep(1)
        shot("share")
        app.buttons["deliver"].tap()
        XCTAssert(notes.waitForNonExistence(timeout: 20), "не отправилось")
        app.buttons["Закрыть"].firstMatch.tap()
        app.buttons["side-chats"].tap()
        let chat = app.buttons["chat-Записная книжка"]
        XCTAssert(chat.waitForExistence(timeout: 10))
        chat.tap()
        XCTAssert(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '/invite/'")).firstMatch.waitForExistence(timeout: 15), "ссылка не дошла до чата")
        back()
    }

    /// Сообщение приходит, когда приложение свёрнуто: в уведомлении только имя, текста сервер не кладёт.
    /// Расширение, которое дописывает текст, simctl push не запускает, поэтому его работу после нажатия повторяет приложение.
    func testNotice() async throws {
        app.launchEnvironment["QUAZAR_NOTICES"] = "1"
        app.launch()
        enter(pad ? "9990000013" : "9990000012")
        allow()
        app.buttons["Настройки"].tap()
        app.buttons["Проверить уведомления"].tap()
        // Уведомление шлёт simctl, и на занятом Mac ответ приходил позже 20 секунд.
        XCTAssert(app.staticTexts["Отправили. Уведомление придёт через несколько секунд"].waitForExistence(timeout: 60), "сервер не отправил уведомление")
        let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let trial = notice(system, "проверка уведомлений")
        XCTAssert(trial.waitForExistence(timeout: 20), "уведомление не показалось")
        sleep(6)
        app.buttons["Закрыть"].tap()
        XCUIDevice.shared.press(.home)
        let text = "Встречаемся у \(pad ? "второго" : "первого") шлюза"
        try await Caller(phone: "+79990000010").say(text, to: pad ? "oleg" : "mila")
        let card = notice(system, "Новое сообщение")
        XCTAssert(card.waitForExistence(timeout: 30), "уведомление о сообщении не показалось")
        shot("notice")
        card.tap()
        XCTAssert(notice(system, text).waitForExistence(timeout: 20), "текст для уведомления не расшифрован")
        XCTAssert(app.staticTexts[text].waitForExistence(timeout: 20), "нажатие не открыло переписку")
        sleep(6)  // Уведомление закрывает кнопку «Назад».
        back()
        // Дальше уведомления других проверок мешали бы нажатиям.
        signOutIfNeeded()
    }

    private func notice(_ system: XCUIApplication, _ text: String) -> XCUIElement {
        system.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND identifier BEGINSWITH 'NotificationShortLookView'", text)).firstMatch
    }

    /// Система спрашивает о микрофоне один раз: если спросила — разрешаем.
    private func allow() {
        let sure = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons.element(boundBy: 1)
        if sure.waitForExistence(timeout: 5) { sure.tap() }
    }

    /// Когда спросит система, на занятом Mac не угадать: разрешаем, пока не откроется то, чего ждём.
    private func allow(until goal: XCUIElement) -> Bool {
        let sure = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons.element(boundBy: 1)
        for _ in 0..<15 {
            if sure.exists { sure.tap() }
            if goal.waitForExistence(timeout: 3) { return true }
            let toast = app.staticTexts["toast"].firstMatch
            if toast.exists { print("приложение говорит: \(toast.label)") }
        }
        return false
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
        // На занятом Mac поле открывается для ввода не сразу, а иногда и нажатие пропадает.
        for _ in 0..<3 {
            phone.tap()
            let focused = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hasKeyboardFocus == true"), object: phone)
            if XCTWaiter().wait(for: [focused], timeout: 10) == .completed { break }
        }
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
        leave.tap()  // Само докручивает до кнопки, но нажатие во время прокрутки может пропасть.
        XCTAssert(sure.waitForExistence(timeout: 10) || tap(leave, until: sure), "нет вопроса о выходе")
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

/// Человек с сайта: входит паролем и звонит, как это делает браузер. Самого голоса у него нет.
private final class Caller {
    private static let api = URL(string: "http://127.0.0.1:8000/api")!
    private let token: String
    private let socket: URLSessionWebSocketTask

    init(phone: String) async throws {
        let answer = try await Self.ask("auth/login", body: ["phone": phone, "password": "quazar-test-1"], token: nil) as? [String: Any]
        token = try XCTUnwrap(answer?["access_token"] as? String)
        socket = URLSession.shared.webSocketTask(with: URL(string: "ws://127.0.0.1:8000/ws?token=\(token)")!)
        socket.resume()
    }

    private func chat(with name: String) async throws -> (chat: String, person: String) {
        let found = try await Self.ask("users/search?q=\(name)", body: nil, token: token) as? [[String: Any]]
        let id = try XCTUnwrap(found?.first { $0["username"] as? String == name }?["id"] as? String, "не нашли \(name)")
        let chat = try await Self.ask("chats/direct", body: ["user_id": id], token: token) as? [String: Any]
        return (try XCTUnwrap(chat?["id"] as? String), id)
    }

    /// Без шифрования: ключей у проверки нет, а приложение открывает и такие.
    func say(_ text: String, to name: String) async throws {
        let chat = try await chat(with: name).chat
        let sent = try await Self.ask("chats/\(chat)/messages", body: ["payload": text], token: token) as? [String: Any]
        XCTAssertNotNil(sent?["id"], "сервер не принял сообщение: \(sent ?? [:])")
    }

    func ring(_ name: String) async throws {
        let (chat, id) = try await chat(with: name)
        let invite: [String: Any] = ["type": "call_invite", "chat_id": chat, "callee_id": id, "media": ["audio": true, "video": false]]
        try await socket.send(.string(String(decoding: JSONSerialization.data(withJSONObject: invite), as: UTF8.self)))
    }

    /// Учитель «Путеводной»: завести Комнату тому, кто ждёт, и впустить его. Отвечает номером Комнаты.
    func welcome() async throws -> String {
        let star = try await star()
        let guide = try await Self.ask("stars/\(star)/guide", body: nil, token: token) as? [String: Any]
        let entry = try XCTUnwrap((guide?["queue"] as? [[String: Any]])?.first?["id"] as? String, "в Очереди никого")
        let after = try await Self.ask("stars/\(star)/guide/queue/\(entry)/decide", body: ["choice": "pupil"], token: token) as? [String: Any]
        let room = try XCTUnwrap((after?["rooms"] as? [[String: Any]])?.first?["channel_id"] as? String, "Комнаты нет: \(after ?? [:])")
        _ = try await Self.ask("stars/\(star)/guide/enter", body: ["channel_id": room], token: token)
        return room
    }

    /// Учитель вошёл в Комнату и приколол заметку на доску.
    func pin(_ text: String, room: String) async throws {
        let star = try await star()
        _ = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:8000/test/rooms/joined/\(room)/nina")!)
        let note: [String: Any] = ["kind": "note", "color": "amber", "x": 620, "y": 120, "text": text]
        let made = try await Self.ask("stars/\(star)/planets/\(room)/activities/board/\(UUID().uuidString.lowercased())", body: note, token: token, method: "PUT") as? [String: Any]
        XCTAssertNotNil(made?["revision"], "сервер не принял заметку: \(made ?? [:])")
    }

    func invite() async throws -> String {
        let star = try await star(guide: false)
        let made = try await Self.ask("stars/\(star)/invites", body: [:], token: token) as? [String: Any]
        return try XCTUnwrap(made?["code"] as? String, "приглашение не создалось")
    }

    private func star(guide: Bool = true) async throws -> String {
        let stars = try await Self.ask("stars?guide=\(guide)", body: nil, token: token) as? [[String: Any]]
        return try XCTUnwrap(stars?.first?["id"] as? String, "нет Звезды")
    }

    func leave() { socket.cancel(with: .goingAway, reason: nil) }

    private static func ask(_ path: String, body: [String: Any]?, token: String?, method: String = "POST") async throws -> Any {
        var request = URLRequest(url: URL(string: "\(api.absoluteString)/\(path)")!)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body { request.httpMethod = method; request.httpBody = try JSONSerialization.data(withJSONObject: body) }
        return try await JSONSerialization.jsonObject(with: URLSession.shared.data(for: request).0)
    }
}
