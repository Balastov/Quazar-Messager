# Шлюз входа Б24 → OIDC (вход в Open WebUI через Битрикс24)

Open WebUI (OWUI) входит «через Битрикс24» без аккаунта в Quazar. OWUI умеет входить только через
OIDC, а у Битрикс24 OIDC нет, поэтому между ними стоит небольшой сервис `sso/` — шлюз. Он
отправляет человека на портал Б24 (логин и пароль Б24), берёт профиль из `user.current` и отдаёт
OWUI стандартный id_token.

Шлюз не заводит учётных записей и ничего не хранит о людях: в Redis лежат только коды и токены на
минуты (SHA-256 от них). Это не Quazar: вход в OWUI не создаёт аккаунт Quazar и не зависит от того,
работает ли backend Quazar.

## Один и тот же человек в OWUI и Quazar

`sub` в токенах шлюза — **ID сотрудника в Б24**. Тот же ID хранит Quazar в привязке входа через Б24
(`user_identities`, `provider = bitrix24`, docs/BITRIX24-LOGIN.md). По нему OWUI и Quazar понимают,
что это один человек; почта и ФИО для этого не нужны.

## Кого пускаем

Те же правила, что у входа в Quazar: только **активные сотрудники своего портала** (у экстранета
нет отдела, чужой портал не принимается). Ещё нужна **почта в профиле Б24** — без неё OWUI не
заведёт пользователя; человек увидит «В профиле Битрикс24 нет почты».

## Как устроено

```
OWUI ──/authorize──▶ шлюз ──▶ портал Б24 (логин/пароль) ──▶ шлюз /bitrix24/callback
     ◀──code──────── шлюз
OWUI ──/token──────▶ шлюз: id_token (RS256) + access_token
OWUI ──/userinfo───▶ шлюз
```

- Адреса: `https://quazar-msg.ru/sso/…` (host nginx → контейнер `sso`, 127.0.0.1:8010).
  Описание для OWUI: `https://quazar-msg.ru/sso/.well-known/openid-configuration`.
- Код входа одноразовый, 120 секунд. Повторный обмен кода отзывает выданный по нему токен.
- id_token живёт 5 минут, access_token — 10 минут. PKCE (S256) поддерживается, если клиент его шлёт.
- Ключ подписи создаётся при первом запуске в томе `sso_data` (`/data/signing-key.pem`).
  Потеря ключа не страшна: OWUI берёт открытый ключ заново при входе.
- `/introspect` (RFC 7662) — для следующего шага, Телескопа без пароля OWUI (token exchange).

Код: `sso/app/main.py` (OIDC), `sso/app/bitrix24.py` (Б24), тесты — `sso/tests/`
(`cd sso && python -m unittest discover -s tests`).

## Включить

### 1. Локальное приложение в Битрикс24

Отдельное от того, через которое входит Quazar: у него свой адрес возврата.

На портале (права администратора): **Разработчикам → Другое → Локальное приложение**.
- Тип: **Серверное**, отметить **«Использует только API»**.
- **Путь вашего обработчика**: `https://quazar-msg.ru/sso/bitrix24/callback`.
  Если портал просит «Путь для первоначальной установки» — тот же адрес.
- **Права доступа**: «Пользователи» (`user`) — нужен `user.current` с отделами.
- Сохранить, скопировать **Код приложения** (`local.…`) и **Ключ приложения**.

### 2. Секрет для OWUI

На сервере: `openssl rand -hex 32` — это секрет клиента OWUI (один и тот же в шлюзе и в OWUI).

### 3. Настройки шлюза

В `/opt/quazar/.env.prod`:
```
SSO_BITRIX24_PORTAL=company.bitrix24.ru
SSO_BITRIX24_CLIENT_ID=local.xxxxxxxx.xxxxxxxx
SSO_BITRIX24_CLIENT_SECRET=…
SSO_OWUI_CLIENT_ID=owui
SSO_OWUI_CLIENT_SECRET=<из шага 2>
SSO_OWUI_REDIRECT_URIS=https://<адрес OWUI>/oauth/oidc/callback
```
Несколько OWUI (тестовый и рабочий) — адреса возврата через запятую.

Шлюз поднимается обычным деплоем (контейнер `sso`, маршрут `/sso/` в host nginx добавляет
`remote-deploy.sh`). Чтобы применить новые настройки без деплоя:
`docker compose -f docker-compose.prod.yml --env-file .env.prod up -d sso`.

Проверить: `curl https://quazar-msg.ru/sso/.well-known/openid-configuration` — JSON с
`"issuer": "https://quazar-msg.ru/sso"`.

### 4. Open WebUI

Переменные окружения OWUI ([документация](https://docs.openwebui.com/features/authentication-access/auth/sso.md)):
```
WEBUI_URL=https://<адрес OWUI>
ENABLE_OAUTH_SIGNUP=true
OAUTH_PROVIDER_NAME=Битрикс24
OPENID_PROVIDER_URL=https://quazar-msg.ru/sso/.well-known/openid-configuration
OAUTH_CLIENT_ID=owui
OAUTH_CLIENT_SECRET=<из шага 2>
OAUTH_SCOPES=openid email profile
# Только на время переезда: прежние учётки OWUI с той же почтой получают вход через Б24.
OAUTH_MERGE_ACCOUNTS_BY_EMAIL=true
```
Перезапустить OWUI. На странице входа появится «Продолжить с Битрикс24».

Часть настроек OWUI после первого запуска хранится в его базе: если значение из окружения не
применилось, поменяйте его в панели администратора OWUI.

**Склейка по почте.** С `OAUTH_MERGE_ACCOUNTS_BY_EMAIL=true` вход через Б24 привязывается к любой
учётке OWUI с той же почтой, включая администратора. Перед включением сверьте почты администраторов
OWUI с их почтами в Б24. Когда все прежние пользователи хоть раз вошли через Б24, верните `false`.
Учётку администратора с паролем оставьте как запасной вход на случай, если шлюз или Б24 недоступны.

Новые пользователи OWUI по умолчанию получают роль `pending` — их одобряет администратор OWUI
(или поменяйте роль по умолчанию в панели администратора).

## Дальше

- Телескоп без пароля OWUI: Quazar получает токен шлюза на ID Б24 и меняет его на сессию OWUI
  (`ENABLE_OAUTH_TOKEN_EXCHANGE`, OWUI не ниже 0.11.1).
- Отключение: уволенный в Б24 больше не войдёт через шлюз сразу; уже открытые сессии OWUI закроет
  сверка с Б24 и back-channel logout.
