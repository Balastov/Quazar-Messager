# Нативный Quazar

- `core/` — общее ядро: шифрование, вход, чаты, живое соединение, очередь отправки. Kotlin Multiplatform,
  код в `commonMain` не зависит от Android: на нём же будут стоять приложения для iPhone, iPad и Mac.
- `android/` — приложение на Jetpack Compose. Ставится рядом с нынешним Quazar как «Quazar Next»
  (`ru.quazarmsg.app.next`), пока не заменит его. Android 8 и новее.
- `tools/` — сервер для проверок и прогон на эмуляторе.

## Сборка

Нужны JDK 17+ и Android SDK (`ANDROID_HOME`).

```
./gradlew :android:assembleDebug          # с сервером quazar-msg.ru
QUAZAR_SERVER=http://10.0.2.2:8000 ./gradlew :android:assembleDebug   # со своим сервером
```

APK для раздачи собирает `.github/workflows/native.yml` (файл `quazar-next-apk` в сборке). Подпись та же,
что у нынешнего приложения; номер сборки растёт, поэтому новая ставится поверх прежней.

## Проверки

```
./gradlew :core:jvmTest :android:testDebugUnitTest    # снимки экранов — android/build/screens
```

Сценарии на настоящем сервере (PostgreSQL с базой `quazar_native`, она стирается, и Redis):

```
export DATABASE_URL=postgresql+asyncpg://… REDIS_URL=redis://127.0.0.1:6379/0
QUAZAR_TEST_SERVER=http://127.0.0.1:8000 bash tools/with_server.sh ./gradlew :core:jvmTest
QUAZAR_SERVER=http://127.0.0.1:8000 bash tools/with_server.sh ./gradlew :android:testDebugUnitTest --tests '*JourneyLocal*'
```

`Journey` — один сценарий для компьютера и эмулятора: вход, поиск, переписка со вторым человеком, выход.

## Раздача

Сборка из main после всех проверок заменяет `Quazar-Next.apk` в выпуске `quazar-next` на GitHub (`native.yml`).
Адрес постоянный; сайт на Android даёт выбрать между ним и обычным приложением.
Само приложение пока не обновляется: новую сборку скачивают по той же ссылке.

## Вход

По звонку, кодом из Quazar на другом устройстве, через Битрикс24 и Яндекс ID. Пароля в приложении нет намеренно.
Битрикс24 и Яндекс открываются вкладкой браузера и возвращают в приложение по `quazar://auth/…` (`OAuth.kt`);
кнопки видны, только если вход включён на сервере. На проверочном сервере Яндекс подставной и сразу впускает Алису.

Шифрование сверено с сайтом побайтно: эталоны делает `web/scripts/native-core-vectors.ts`.
Менять форматы можно только вместе с сайтом.

## Что где хранится на телефоне

Вход, ключи переписки, последние сообщения и очередь отправки — в файлах, зашифрованных ключом устройства.
Сам он завёрнут ключом Android Keystore, который не покидает телефон (`DeviceStore`). Вложения в кэше лежат зашифрованными, как на сервере. В копию
Google ничего не попадает. Отчёт об ошибке человек отправляет сам; текста ошибок и переписки в нём нет.
