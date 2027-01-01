from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env")

    DATABASE_URL: str = "postgresql+asyncpg://quazar:quazar@localhost:5432/quazar"
    REDIS_URL: str = "redis://localhost:6379"
    # Пул соединений с базой одной копии backend (app/core/database.py).
    DB_POOL_SIZE: int = 10
    DB_MAX_OVERFLOW: int = 10
    # Подождать свободное соединение с базой при всплеске, прежде чем отдать ошибку.
    DB_POOL_TIMEOUT_SEC: float = 30
    # Соединений с Redis на копию (шина, реестр соединений, блокировки); сверх — ждут очереди.
    REDIS_MAX_CONNECTIONS: int = 200
    # Как часто открытый сокет перепроверяет сессию в базе (закрытие при выходе — сразу, по шине).
    WS_RECHECK_SEC: float = 30
    # Сколько сокетов одной копии проходят вход (проверка сессии, сводка «кто в сети») одновременно.
    WS_CONNECT_CONCURRENCY: int = 8
    # Больше ждущих входа — сразу отказ (1013), приложение повторит с паузой.
    WS_CONNECT_QUEUE: int = 100
    # Общее состояние нескольких копий backend (app/core/cluster.py): адрес Redis, например
    # redis://redis:6379/0. Пусто — одна копия, всё в памяти процесса (разработка и тесты).
    SHARED_STATE_URL: str = ""
    # Роль копии: all — всё сразу (одна копия); api — только запросы и соединения;
    # worker — только фоновые задачи (расписание, расшифровка, задачи Б24, сверка голоса).
    QUAZAR_ROLE: str = "all"
    # Как часто копия отмечается живой и убирает общее; через сколько молчащая копия считается упавшей.
    CLUSTER_BEAT_SEC: float = 5.0
    CLUSTER_ALIVE_TTL_SEC: int = 15

    JWT_SECRET: str = "change-me-in-production"
    JWT_ALGORITHM: str = "HS256"
    JWT_ACCESS_EXPIRE_MINUTES: int = 60 * 24 * 7  # 7 дней — успеть зарегистрировать токен без записи сессии
    # Сессия устройства живёт, пока им пользуются: каждый заход сдвигает срок на столько дней вперёд.
    SESSION_IDLE_DAYS: int = 60
    # Журнал входов и выходов (auth_events): сколько дней хранить. Больше срока сессии — чтобы разобрать
    # «выкинуло» даже у того, кто не заходил почти все 60 дней.
    AUTH_LOG_DAYS: int = 90
    # История посещений комнат («Чёрная дыра», «Посещения комнат» рабочей Звезды).
    ROOM_VISITS_DAYS: int = 90

    # Comma-separated origins. Use "*" only for local/dev.
    CORS_ORIGINS: str = "*"

    # Optional CSP for API responses (empty = do not set).
    CONTENT_SECURITY_POLICY: str = ""

    # Local avatar/media storage (served at /media).
    MEDIA_ROOT: str = "media"
    # Картинки в чатах не загружаются, если на диске останется меньше этого.
    MEDIA_MIN_FREE_MB: int = 2048
    # Файл-метка в корне MEDIA_ROOT (пусто — не проверять). Без неё файлы не принимаются:
    # значит, диск с медиа не подключён.
    MEDIA_MARKER: str = ""
    TELESCOPE_STAR_ID: str = ""
    TELESCOPE_CONFIG_PATH: str = ""
    # Звездочёт открыт всем участникам этой рабочей Звезды (кроме посетителей), если выбран провайдер.
    STARGAZER_STAR_ID: str = ""
    STARGAZER_PROVIDER: str = ""
    STARGAZER_OPENAI_API_KEY: str = ""
    STARGAZER_OPENAI_MODEL: str = ""
    STARGAZER_BROVIBE_MODEL: str = ""
    # Дополнительные доверенные домены коробочных порталов Б24 через запятую.
    BITRIX24_ALLOWED_HOSTS: str = ""
    # Задачи в Б24 из поручений по итогам встречи для всех рабочих Звёзд (docs/BITRIX24-TASKS.md).
    # Пусто — выгрузка только по настройкам Звезды в «Интеграциях». Вебхук — полный URL входящего
    # вебхука с правом «Задачи» (https://company.bitrix24.ru/rest/1/xxxx/), это секрет.
    BITRIX24_TASKS_WEBHOOK: str = ""
    BITRIX24_TASKS_PROJECT_ID: int = 867
    BITRIX24_TASKS_RESPONSIBLE_ID: int = 5287
    # Теги задачи через запятую (и для настроек Звезды тоже).
    BITRIX24_TASKS_TAGS: str = "Quazar,Поручение"
    # Сколько дней хранить картинки из чатов (0 — бессрочно). Сообщение остаётся, файл удаляется.
    ATTACHMENT_TTL_DAYS: int = 30
    # Сколько места под файлы Спутников у одной Звезды (МБ). Файлы хранятся, пока живо сообщение.
    STAR_FILES_QUOTA_MB: int = 5120
    # Ники владельцев ресурса через запятую: при старте получают роль (если ещё нет).
    # Задаётся только в окружении сервера (.env.prod), в коде имён нет.
    SUPERUSER_BOOTSTRAP: str = ""

    # Расшифровка голосовых по запросу; секрет остаётся в backend.
    CLOUDFLARE_ACCOUNT_ID: str = ""
    CLOUDFLARE_API_TOKEN: str = ""
    CLOUDFLARE_ASR_MODEL: str = "@cf/openai/whisper-large-v3-turbo"
    TRANSCRIPTION_USER_MINUTES_PER_DAY: int = 100
    TRANSCRIPTION_TOTAL_MINUTES_PER_DAY: int = 180
    # Черновики итогов встреч по расшифровке (Cloudflare Workers AI, тот же аккаунт, что и ASR).
    CLOUDFLARE_RECAP_MODEL: str = "@cf/openai/gpt-oss-120b"
    RECAP_DRAFTS_PER_DAY: int = 40
    RECORDING_TRACKS_ENABLED: bool = False
    RECORDING_TRACKS_BIN: str = "quazar-track-recorder"
    RECORDING_TRACKS_TOOLS: str = "/opt/quazar-track-recorder"
    RECORDING_TRACKS_MODELS: str = "/run/quazar-secrets/recording-models"

    # WebRTC ICE — comma-separated URLs. TURN strongly recommended for production mobile.
    WEBRTC_STUN_URLS: str = "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302"
    WEBRTC_TURN_URLS: str = ""
    WEBRTC_TURN_USERNAME: str = ""
    WEBRTC_TURN_CREDENTIAL: str = ""

    # Web Push (VAPID). Generate: npx web-push generate-vapid-keys
    VAPID_PUBLIC_KEY: str = ""
    VAPID_PRIVATE_KEY: str = ""
    VAPID_SUBJECT: str = "mailto:admin@quazar-msg.ru"
    # Уведомления приложения для Android (Firebase Cloud Messaging): путь к JSON-ключу сервисного
    # аккаунта проекта Firebase. Нет файла — уведомления в приложение не отправляются.
    FIREBASE_SERVICE_ACCOUNT_FILE: str = ""
    # Уведомления и звонки приложения для iPhone и iPad (Apple Push Notification service): путь к файлу
    # {"key": содержимое .p8, "key_id": номер ключа, "team_id": номер команды}. Нет файла — не отправляем.
    APNS_KEY_FILE: str = ""
    APNS_TOPIC: str = "ru.quazarmsg.app"

    # Ringing timeout before call becomes missed (seconds)
    CALL_RING_TIMEOUT_SEC: int = 45
    # A participant whose connection dropped mid-call has this long to come back.
    CALL_RECONNECT_GRACE_SEC: int = 10
    # Clients that send heartbeats are treated as gone after this much silence mid-call.
    CALL_HEARTBEAT_TIMEOUT_SEC: int = 6

    # LiveKit — медиасервер голосовых Планет. Пусто = голос на Планетах выключен.
    # Вход через Яндекс ID (oauth.yandex.ru). Пусто — кнопки нет. Адрес возврата у Яндекса:
    # {PUBLIC_URL}/api/auth/yandex/callback.
    YANDEX_CLIENT_ID: str = ""
    YANDEX_CLIENT_SECRET: str = ""
    # Вход через облачный Битрикс24 компании (локальное приложение портала, docs/BITRIX24-LOGIN.md).
    # Пусто — кнопки нет. Портал без https:// (company.bitrix24.ru); путь обработчика приложения —
    # {PUBLIC_URL}/api/auth/bitrix24/callback.
    BITRIX24_PORTAL: str = ""
    BITRIX24_CLIENT_ID: str = ""
    BITRIX24_CLIENT_SECRET: str = ""
    # Публичный адрес сайта — для адресов возврата после внешнего входа.
    PUBLIC_URL: str = "https://quazar-msg.ru"
    # Ключи доступа (WebAuthn). Пусто — домен и origin берутся из PUBLIC_URL. Дополнительные origin —
    # через запятую (например, https://www.quazar-msg.ru).
    PASSKEY_RP_ID: str = ""
    PASSKEY_EXTRA_ORIGINS: str = ""
    # Приложение для Android шлёт ответы от имени подписи APK (origin android:apk-key-hash:…).
    # SHA-256 сертификата подписи, hex, через запятую; по умолчанию — релизный (android/signing-certificate.sha256).
    PASSKEY_ANDROID_CERT_SHA256: str = "a72dfcb0dbf5e73859b95ab50690f9ad53760bbb7db47b5911b179afd6d7c704"

    # Квазар как провайдер входа для Padma (docs/PADMA-SSO.md). Пусто — все /oauth/* отвечают 404.
    # Адреса возврата — через запятую, сравниваются точным совпадением строки.
    PADMA_OAUTH_CLIENT_ID: str = ""
    PADMA_OAUTH_CLIENT_SECRET: str = ""
    PADMA_OAUTH_REDIRECT_URIS: str = ""

    # Подтверждение телефона входящим звонком. Ключ хранится только на сервере.
    ZVONOK_API_KEY: str = ""
    ZVONOK_CAMPAIGN_ID: str = ""
    ZVONOK_DAILY_LIMIT: int = 500
    # Номера не на +7 подтверждаются кодом в Telegram (Telegram Gateway). Без токена
    # такие номера не могут ни зарегистрироваться, ни подтвердиться.
    TELEGRAM_GATEWAY_TOKEN: str = ""
    # Необязательно: верифицированный канал, от имени которого приходит код.
    TELEGRAM_GATEWAY_SENDER: str = ""
    TELEGRAM_GATEWAY_DAILY_LIMIT: int = 300
    # Включать только за nginx, который перезаписывает X-Real-IP; API закрыт от прямого доступа.
    TRUST_PROXY_REAL_IP: bool = False

    # LIVEKIT_URL — адрес для бэкенда внутри docker-сети, LIVEKIT_PUBLIC_URL — для браузеров.
    LIVEKIT_URL: str = ""
    LIVEKIT_PUBLIC_URL: str = ""
    LIVEKIT_API_KEY: str = ""
    LIVEKIT_API_SECRET: str = ""

    @property
    def cors_origins_list(self) -> list[str]:
        raw = self.CORS_ORIGINS.strip()
        if raw == "*":
            return ["*"]
        return [origin.strip() for origin in raw.split(",") if origin.strip()]

    @property
    def webrtc_stun_urls_list(self) -> list[str]:
        return [u.strip() for u in self.WEBRTC_STUN_URLS.split(",") if u.strip()]

    @property
    def webrtc_turn_urls_list(self) -> list[str]:
        return [u.strip() for u in self.WEBRTC_TURN_URLS.split(",") if u.strip()]


settings = Settings()
