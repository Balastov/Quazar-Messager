# Ключи доступа (passkeys)

Вход по Face ID, отпечатку или Windows Hello вместо звонка, кода и пароля. Решение владельца
от 2026-12-06: «никаких паролей» для новых аккаунтов (этап Б после этапа А — см. CHANGELOG).

## Что видит человек

- **Добавить.** «Настройки → Безопасность → Вход по Face ID и отпечатку → Добавить ключ доступа».
  Сразу после входа звонком, кодом или по QR (первые 14 минут) в чатах появляется предложение
  «Входить без звонков и кодов?» — один раз на аккаунт и браузер (`localStorage quazar-passkey-offer:<id>`).
- **Войти.** На странице входа — «Войти по Face ID или отпечатку». Браузер сам предлагает сохранённые
  ключи Quazar (discoverable credentials).
- **Переписка.** Если браузер умеет расширение PRF, ключ доступа хранит и ключ переписки. Тогда на
  новом устройстве старые личные сообщения открываются сразу, без второго устройства и пароля.
  Если вошли иначе, в окне «Откройте переписку» есть «Открыть переписку» по Face ID.
- После смены ключей шифрования копии в ключах доступа стираются; в списке появляется
  «Сохранить переписку» (ещё одно касание).

## Где работает

- **Сайт и PWA** в браузерах (Chrome, Edge, Safari, Firefox — вход; PRF — в Chrome/Edge и Safari 18+,
  в зависимости от менеджера ключей).
- **Android-приложение** (APK 2.21.0+): WebView не умеет WebAuthn, поэтому нативный плагин Capacitor
  `QuazarPasskeys` (`android/native/.../PasskeyPlugin.java`, androidx.credentials 1.5.0). Сайт
  передаёт ему запрос WebAuthn в JSON, ответ приходит тоже JSON; секрет PRF сайт вынимает из
  `clientExtensionResults` и отправляет серверу пустой объект, как в браузере. Origin такого ответа —
  `android:apk-key-hash:<base64url SHA-256 сертификата подписи>`; сервер принимает его из
  `PASSKEY_ANDROID_CERT_SHA256` (по умолчанию — релизный сертификат). Google Password Manager пускает
  приложение к ключам quazar-msg.ru, только если в `/.well-known/assetlinks.json` есть
  `delegate_permission/common.get_login_creds` — без деплоя сайта кнопка в APK ответит «нет ключей».
  Коды ошибок плагина: `cancelled` (закрыли окно), `none` (на телефоне нет ключа Quazar), `bad`.
- **Quazar Next** (нативное приложение, `ru.quazarmsg.app.next`, Android 9+): Credential Manager напрямую
  (`native/android/.../SystemPasskeys.kt`), логика — в общем ядре (`native/core/.../chat/Passkeys.kt`,
  `crypto/PasskeyBackup.kt`). Подпись та же, что у прежнего APK, поэтому серверу ничего менять не надо; в
  `assetlinks.json` у приложения своя запись, и ключи заработают только после выкладки сайта с ней.
  Кто вошёл давно, подтверждает добавление звонком; без подтверждённого номера — новым входом.
- **Приложение для компьютера** — вход через системный браузер (renderer на `quazar-app://`, WebAuthn
  там невозможен), см. ниже. Добавить ключ в самом приложении нельзя — на телефоне или на сайте.
- **iOS-приложение** — пока нет: нужен Apple Team ID для `webcredentials:quazar-msg.ru` в entitlements
  и файла `/.well-known/apple-app-site-association`. Тогда WebAuthn в WKWebView заработает сам
  (снять запрет `inIosApp` в `passkeysSupported`).

## Вход в приложение для компьютера

Как PKCE во входе через Яндекс (`web/src/auth/desktopPasskey.ts`):

1. Приложение создаёт секрет `verifier` и временную пару X25519, хранит их 30 минут в localStorage
   и открывает в браузере `https://quazar-msg.ru/passkey-desktop?challenge=b64u(SHA-256(verifier))&box=<b64u ключ>`
   (`desktop/src/policy.cjs` пропускает только такой адрес).
2. Браузер: «Подтвердить вход» → Face ID → `POST /auth/passkeys/desktop/approve` (обычная проверка
   WebAuthn + challenge + box_key) → одноразовый код (запись `passkey_handoffs`, 5 минут, хранится
   SHA-256 кода). Если ключ доступа хранит переписку, браузер открывает PKB1 секретом PRF и
   запечатывает ключ переписки nacl.box на ключ приложения: `POST /desktop/seed` (один раз).
   Затем ссылка `quazar-desktop://auth/passkey#code=…`.
3. Приложение: `policy.authReturn` → `#passkey=<code>` → страница `/auth/passkey` →
   `POST /desktop/exchange {code, verifier}` — сервер сверяет SHA-256(verifier) с challenge и отдаёт
   токен (`amr=passkey`) и запечатанный ключ. Код одноразовый, без verifier бесполезен; ключ переписки
   по дороге не видят ни сервер, ни ссылка.

## Сервер

- Таблицы `passkeys` (credential_id, COSE-ключ, sign_count, backed_up, key_backup) и
  `passkey_challenges` (одноразовые вызовы на 5 минут; просроченные чистятся при создании новых).
- Библиотека `webauthn` (py_webauthn 3.x). RP ID и origin — из `PUBLIC_URL`; переопределение:
  `PASSKEY_RP_ID`, `PASSKEY_EXTRA_ORIGINS` (через запятую).
- `POST /auth/passkeys/register/options` → `POST /auth/passkeys/register` — только для вошедшего.
  Ключ доступа — постоянный вход, поэтому одной сессии мало: нужна сессия моложе 15 минут **или**
  подтверждение звонком / Яндекс ID / паролем (`AccountProof`), иначе 403.
- `POST /auth/passkeys/login/options` → `POST /auth/passkeys/login` — без входа; возвращает токен
  (`amr=passkey` в журнале входов), `user_id` и `key_backup` этого ключа. Заблокированным и
  официальным аккаунтам — 403. Ограничение частоты по IP.
- `GET /auth/passkeys`, `PUT /auth/passkeys/{id}/key-backup`, `DELETE /auth/passkeys/{id}`.
- Смена ключа аккаунта (`_set_public_key_and_notify`) обнуляет `key_backup` у всех ключей доступа.
- Требуется user verification (биометрия/PIN) и resident key.

## Копия ключа переписки (PKB1)

`PKB1:` + base64(iv[12] + AES-GCM(seed)). Ключ AES — HKDF-SHA256 от секрета PRF (соль PRF одна:
SHA-256("quazar-e2e-backup-v1"), секрет всё равно свой у каждого ключа доступа), AAD — id аккаунта.
Секрет PRF не покидает браузер: ответы WebAuthn сериализуются вручную, `clientExtensionResults`
уходит пустым (`web/src/auth/passkeys.ts`). Сервер хранит только шифротекст и открыть его не может.
Новый ключ ставится, только если его публичная часть совпадает с ключом аккаунта на сервере
(`installAccountSeed`).

## Проверки

- `backend/tests/test_passkeys.py` — программный аутентификатор (P-256, CBOR как у браузера):
  добавление, вход, повтор вызова, чужой origin, удаление, блокировка, чужие ключи, смена ключа.
- `backend/tests/test_passkeys.py::DesktopPasskeyTest` — approve → seed → exchange, чужой verifier,
  повтор, просрочка; вход Android-приложения с origin `android:apk-key-hash:`.
- `web/src/auth/__tests__/passkeys.test.ts` — шифрование копии, PRF не уходит на сервер (и через
  нативный плагин Android); `desktopPasskey.test.ts` — путь приложение → браузер → приложение.
- `desktop/test/policy.test.cjs` — какие адреса `/passkey-desktop` и возвраты пропускаются.
- `native/core/.../LiveServerTest.passkeys` и сценарий `Journey` — Quazar Next на настоящем сервере с
  программным отпечатком (`SoftPasskeys`); формат PKB1 сверяется с сайтом в `InteropTest`.
- Живая проверка: headless Chrome + CDP `WebAuthn.addVirtualAuthenticator` с `hasPrf: true`, сервер с
  `PUBLIC_URL=http://localhost:3000`, сайт через `vite preview --host localhost`. Виртуальный
  аутентификатор живёт, пока открыта сессия CDP, — все шаги в одном скрипте.
