"""Настройки шлюза из переменных окружения (docs/B24-SSO.md)."""

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="SSO_", extra="ignore")

    # Публичный адрес шлюза без слэша на конце: он же issuer в токенах.
    ISSUER: str = "https://quazar-msg.ru/sso"
    # Портал Б24 и локальное приложение шлюза (своё, не то, через которое входит Квазар).
    BITRIX24_PORTAL: str = ""
    BITRIX24_CLIENT_ID: str = ""
    BITRIX24_CLIENT_SECRET: str = ""
    # Open WebUI — единственный клиент на этом этапе. Адреса возврата — через запятую, точное совпадение.
    OWUI_CLIENT_ID: str = ""
    OWUI_CLIENT_SECRET: str = ""
    OWUI_REDIRECT_URIS: str = ""
    # Коды и токены (живут минуты). Пусто — в памяти процесса (только для тестов и одной копии).
    REDIS_URL: str = ""
    # Ключ подписи id_token (RSA, PEM). Нет файла — создаётся при первом запуске.
    SIGNING_KEY_FILE: str = "/data/signing-key.pem"


settings = Settings()
