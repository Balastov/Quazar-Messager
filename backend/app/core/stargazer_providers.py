"""Stargazer's independent provider settings and API routing."""

import asyncio
import logging
from dataclasses import dataclass
from pathlib import Path

import httpx
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import ai_providers, secret_box
from app.core.config import settings
from app.models.server_settings import ServerSettings


log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Provider:
    name: str
    url: str
    token_limit_field: str


PROVIDERS = {
    "brovibe": Provider("BroVibe", "https://app.brovibe.ru/v1/chat/completions", "max_completion_tokens"),
    "openai": Provider("OpenAI", "https://api.openai.com/v1/chat/completions", "max_completion_tokens"),
    "openrouter": Provider("OpenRouter", "https://openrouter.ai/api/v1/chat/completions", "max_tokens"),
    "deepseek": Provider("DeepSeek", "https://api.deepseek.com/chat/completions", "max_tokens"),
}
# Рассуждающие модели тратят на раздумья и время, и токены ответа (deepseek-v4.1-flash: 9 с на одно слово).
ANSWER_TOKENS, ANSWER_TIMEOUT = 4000, 60
PLAN_TOKENS, PLAN_TIMEOUT = 2000, 24
RETRY_DELAY = 1.5
BROVIBE_KEY_PATH = Path("/run/quazar-secrets/brovibe-api-key")


class TemporaryProviderError(HTTPException):
    """Only these failures allow forwarding the same prompt to a configured backup (or one retry without it)."""

    no_answer = False  # провайдер так и не ответил: обрыв или вышло время


async def load(db: AsyncSession, *, lock: bool = False) -> dict | None:
    statement = select(ServerSettings.stargazer).where(ServerSettings.id == 1)
    return await db.scalar(statement.with_for_update() if lock else statement)


def brovibe_key() -> str:
    try:
        return BROVIBE_KEY_PATH.read_text(encoding="utf-8").strip()
    except (OSError, UnicodeError):
        return ""


def legacy_settings() -> dict:
    return {
        "primary": settings.STARGAZER_PROVIDER or None,
        "backup": None,
        "providers": {
            "brovibe": {"model": settings.STARGAZER_BROVIBE_MODEL},
            "openai": {"model": settings.STARGAZER_OPENAI_MODEL},
        },
    }


def credentials(provider_id: str, stored: dict | None) -> tuple[str, str]:
    if stored is None:
        if provider_id == "brovibe":
            return settings.STARGAZER_BROVIBE_MODEL, brovibe_key()
        if provider_id == "openai":
            return settings.STARGAZER_OPENAI_MODEL, settings.STARGAZER_OPENAI_API_KEY
        return "", ""
    provider = stored["providers"].get(provider_id) or {}
    return provider.get("model", ""), secret_box.open_sealed(provider.get("api_key")) or ""


async def complete(provider_id: str, stored: dict | None, messages: list[dict],
                   max_tokens: int = ANSWER_TOKENS, timeout: float = ANSWER_TIMEOUT) -> str:
    if provider_id == "cloudflare" and stored is None:
        legacy = ai_providers.chat()
        if legacy:
            return await legacy.complete(messages[0]["content"], messages[1]["content"],
                                         timeout=timeout, max_tokens=max_tokens)

    provider = PROVIDERS.get(provider_id)
    model, key = credentials(provider_id, stored)
    if not provider or not model or not key:
        raise HTTPException(503, "Нужны модель и ключ провайдера Звездочёта")

    body = {"model": model, provider.token_limit_field: max_tokens, "messages": messages}
    if provider_id == "openai":
        body["store"] = False
    if provider_id == "openrouter":
        body["provider"] = {"data_collection": "deny"}
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            response = await client.post(provider.url, headers={"Authorization": f"Bearer {key}"}, json=body)
    except httpx.TransportError as failure:
        log.warning("Звездочёт: %s (%s) — %s", provider.name, model, type(failure).__name__)
        error = TemporaryProviderError(502, f"Провайдер Звездочёта не ответил вовремя ({provider.name})")
        error.no_answer = True
        raise error from None
    code = f"{provider.name}, код {response.status_code}"
    if not response.is_success:
        # Причину провайдер пишет в ответе; ключ, если он его повторил, в журнал не пускаем.
        reason = " ".join(response.text.replace(key, "***").split())[:300]
        log.warning("Звездочёт: %s (%s) — %s", code, model, reason)
    if response.status_code == 429:
        raise TemporaryProviderError(429, f"Лимит провайдера Звездочёта исчерпан ({code})")
    if response.status_code in {408, 500, 502, 503, 504}:
        raise TemporaryProviderError(502, f"Провайдер Звездочёта временно недоступен ({code})")
    if not response.is_success:
        raise HTTPException(502, f"Провайдер отклонил запрос ({code}). Проверьте ключ и модель")
    finish = usage = None
    try:
        data = response.json()
        usage, choice = data.get("usage"), data["choices"][0]
        finish = choice.get("finish_reason")
        answer = choice["message"]["content"]
        if isinstance(answer, str) and answer.strip():
            return answer
    except (ValueError, TypeError, KeyError, IndexError, AttributeError):
        pass
    # finish_reason=length при пустом тексте: рассуждения съели весь лимит токенов. Сам ответ в журнал не пишем.
    log.warning("Звездочёт: %s (%s) — пустой ответ, finish_reason=%s, usage=%s", code, model, finish, usage)
    raise TemporaryProviderError(502, f"Провайдер Звездочёта вернул пустой ответ ({code}, {finish or 'без причины'})")


async def routed_completion(stored: dict | None, messages: list[dict],
                            max_tokens: int = ANSWER_TOKENS, timeout: float = ANSWER_TIMEOUT) -> str:
    configuration = legacy_settings() if stored is None else stored
    primary = configuration.get("primary")
    if not primary:
        raise HTTPException(503, "Выберите основного провайдера Звездочёта в настройках сервера")
    try:
        return await complete(primary, stored, messages, max_tokens, timeout)
    except TemporaryProviderError as failure:
        backup = configuration.get("backup")
        if backup:
            return await complete(backup, stored, messages, max_tokens, timeout)
        # Лимит сразу не пройдёт, а после обрыва по времени второй раз ждать столько же незачем.
        if failure.status_code == 429 or failure.no_answer:
            raise
    await asyncio.sleep(RETRY_DELAY)
    return await complete(primary, stored, messages, max_tokens, timeout)
