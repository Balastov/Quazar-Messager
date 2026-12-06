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

Сайт и PWA в браузерах (Chrome, Edge, Safari, Firefox — вход; PRF — в Chrome/Edge и Safari 18+,
в зависимости от менеджера ключей). Кнопок нет в приложении для компьютера (renderer не на
quazar-msg.ru) и в обёртках Android/iOS: WebView без нативной поддержки WebAuthn. Для них нужен
отдельный этап (Credential Manager на Android, associated domains на iOS) — это новая сборка APK/IPA.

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
- `web/src/auth/__tests__/passkeys.test.ts` — шифрование копии, PRF не уходит на сервер.
- Живая проверка: headless Chrome + CDP `WebAuthn.addVirtualAuthenticator` с `hasPrf: true`, сервер с
  `PUBLIC_URL=http://localhost:3000`, сайт через `vite preview --host localhost`. Виртуальный
  аутентификатор живёт, пока открыта сессия CDP, — все шаги в одном скрипте.
