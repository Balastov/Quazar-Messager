"""AI-провайдеры: распознавание речи и языковая модель — что выбрано, с какими ключами, и сами вызовы.

Два интерфейса, у каждого провайдера — свой адаптер:
- SpeechProvider.recognize(звук) — звук → текст; с timed=True ещё и фразы с таймкодами (для расшифровки
  по участникам). Им пользуются расшифровка встреч и голосовых сообщений.
- ChatProvider.complete(инструкция, текст) — языковой модели дают инструкцию и текст, она возвращает
  ответ текстом. Сейчас это черновик итогов встречи: инструкция «составь итоги: решения, поручения» +
  расшифровка → JSON, который recap_drafts разбирает в черновик.

Выбор и ключи — «Чёрная дыра → Настройки сервера» (server_settings.ai; ключи зашифрованы secret_box,
наружу уходит только «…a1b2»). Пока там ничего не сохраняли — переменные окружения CLOUDFLARE_*, как
раньше. Модели и адреса — только из списков ниже: ни URL, ни модель не приходят от клиента как есть.
Бэкенд — один процесс: сохранённое держим в памяти (load при старте и после сохранения).
"""

from __future__ import annotations

import asyncio
import base64
import json
import re
import shutil
import subprocess
import time
from dataclasses import dataclass
from typing import Protocol

import httpx
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import cluster, secret_box
from app.core.config import settings
from app.models.server_settings import ServerSettings

PROVIDERS = {"cloudflare": "Cloudflare Workers AI"}
# Провайдер → модель → подпись для людей.
SPEECH_MODELS: dict[str, dict[str, str]] = {
    "cloudflare": {"@cf/openai/whisper-large-v3-turbo": "Whisper large v3 turbo"},
}
CHAT_MODELS: dict[str, dict[str, str]] = {
    "cloudflare": {"@cf/openai/gpt-oss-120b": "gpt-oss-120b"},
}
CLOUDFLARE_ACCOUNT = re.compile(r"[a-fA-F0-9]{32}")
CLOUDFLARE_TOKEN = re.compile(r"[A-Za-z0-9_\-]{20,200}")

# JSON из server_settings.ai; None — в панели ещё не сохраняли, берём окружение.
_stored: dict | None = None


class SpeechProvider(Protocol):
    provider: str
    model: str

    async def recognize(self, audio: bytes, *, timed: bool, prompt: str | None = None,
                        transport: httpx.AsyncBaseTransport | None = None) -> dict:
        """{"text": str, "segments": [{"start", "end", "text"}]}; при timed сегменты обязательны.
        prompt — образец текста перед звуком (Whisper initial_prompt): стиль, пунктуация."""


class ChatProvider(Protocol):
    provider: str
    model: str

    async def complete(self, system: str, user: str, *, max_tokens: int = 6000, temperature: float = 0.2,
                       timeout: float = 180, transport: httpx.AsyncBaseTransport | None = None) -> str:
        """Ответ модели текстом."""


@dataclass(frozen=True)
class Choice:
    provider: str
    model: str


@dataclass(frozen=True)
class CloudflareKeys:
    account_id: str
    api_token: str


# --- Что выбрано ------------------------------------------------------------------------------

async def load(db: AsyncSession) -> None:
    """Прочитать сохранённое в панели (при старте и после сохранения)."""
    global _stored
    _stored = await db.scalar(select(ServerSettings.ai).where(ServerSettings.id == 1))


def stored() -> dict | None:
    return _stored


def set_stored(value: dict | None) -> None:
    global _stored
    _stored = value


async def saved(value: dict | None) -> None:
    """Сохранили в панели: запомнить здесь и попросить другие копии backend перечитать."""
    set_stored(value)
    await cluster.publish("ai_providers")


@cluster.on("ai_providers")
async def _reload(_data: dict) -> None:
    from app.core.database import AsyncSessionLocal

    async with AsyncSessionLocal() as db:
        await load(db)


def source() -> str:
    """server — настроено в панели; env — переменные окружения сервера."""
    return "server" if _stored is not None else "env"


def cloudflare_account() -> str:
    if _stored is not None:
        return str((_stored.get("cloudflare") or {}).get("account_id") or "")
    return settings.CLOUDFLARE_ACCOUNT_ID.strip()


def cloudflare_token() -> str | None:
    """Ключ API Cloudflare; None — нет или не расшифровывается (сменили JWT_SECRET)."""
    if _stored is not None:
        return secret_box.open_sealed((_stored.get("cloudflare") or {}).get("api_token"))
    return settings.CLOUDFLARE_API_TOKEN.strip() or None


def cloudflare_token_unreadable() -> bool:
    sealed = (_stored.get("cloudflare") or {}).get("api_token") if _stored is not None else None
    return bool(sealed) and secret_box.open_sealed(sealed) is None


def cloudflare_keys() -> CloudflareKeys | None:
    account, token = cloudflare_account(), cloudflare_token()
    if not CLOUDFLARE_ACCOUNT.fullmatch(account) or not token:
        return None
    return CloudflareKeys(account, token)


def _choice(kind: str, env_model: str) -> Choice:
    if _stored is not None:
        value = _stored.get(kind) or {}
        return Choice(str(value.get("provider") or ""), str(value.get("model") or ""))
    return Choice("cloudflare", env_model)


def speech_choice() -> Choice:
    return _choice("speech", settings.CLOUDFLARE_ASR_MODEL)


def chat_choice() -> Choice:
    return _choice("chat", settings.CLOUDFLARE_RECAP_MODEL)


def speech() -> SpeechProvider | None:
    """Распознавание речи; None — не настроено (нет ключа или модель не из списка)."""
    choice = speech_choice()
    if choice.provider == "cloudflare" and choice.model in SPEECH_MODELS["cloudflare"]:
        keys = cloudflare_keys()
        return CloudflareSpeech(keys, choice.model) if keys else None
    return None


def chat() -> ChatProvider | None:
    """Языковая модель для итогов встреч; None — не настроена."""
    choice = chat_choice()
    if choice.provider == "cloudflare" and choice.model in CHAT_MODELS["cloudflare"]:
        keys = cloudflare_keys()
        return CloudflareChat(keys, choice.model) if keys else None
    return None


def provider_name(provider: str) -> str:
    return PROVIDERS.get(provider, provider)


# --- Cloudflare Workers AI --------------------------------------------------------------------

def _cloudflare_url(keys: CloudflareKeys, model: str) -> str:
    return f"https://api.cloudflare.com/client/v4/accounts/{keys.account_id}/ai/run/{model}"


@dataclass(frozen=True)
class CloudflareSpeech:
    keys: CloudflareKeys
    model: str
    provider: str = "cloudflare"

    async def recognize(self, audio: bytes, *, timed: bool, prompt: str | None = None,
                        transport: httpx.AsyncBaseTransport | None = None) -> dict:
        try:
            body = {"audio": base64.b64encode(audio).decode("ascii"), "language": "ru",
                    "task": "transcribe", "vad_filter": not timed}
            if timed:
                body["condition_on_previous_text"] = False
            if prompt:
                body["initial_prompt"] = prompt
            async with httpx.AsyncClient(timeout=45, transport=transport) as client:
                response = await client.post(_cloudflare_url(self.keys, self.model), json=body,
                                             headers={"Authorization": f"Bearer {self.keys.api_token}"})
            if response.status_code == 429:
                raise HTTPException(429, "Лимит Cloudflare исчерпан. Попробуйте позже")
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, dict) or payload.get("success") is not True:
                raise ValueError("unsuccessful")
            result = payload.get("result")
            if not isinstance(result, dict) or not isinstance(result.get("text"), str):
                raise ValueError("invalid result")
            return result
        except (httpx.HTTPError, ValueError):
            raise HTTPException(502, "Cloudflare не смог расшифровать запись. Попробуйте позже") from None


def cloudflare_reply_text(payload: object) -> str:
    """Текст ответа из разных форматов Workers AI: response / chat completions / responses API."""
    result = payload.get("result") if isinstance(payload, dict) else None
    if isinstance(result, dict):
        response = result.get("response")
        if isinstance(response, dict):
            return json.dumps(response, ensure_ascii=False)
        if isinstance(response, str) and response.strip():
            return response
        choices = result.get("choices")
        if isinstance(choices, list) and choices:
            message = choices[0].get("message") if isinstance(choices[0], dict) else None
            if isinstance(message, dict) and isinstance(message.get("content"), str):
                return message["content"]
        output = result.get("output")
        if isinstance(output, list):
            parts = [part.get("text", "") for item in output if isinstance(item, dict) and item.get("type") == "message"
                     for part in item.get("content", []) if isinstance(part, dict) and part.get("type") == "output_text"]
            if any(parts):
                return "".join(parts)
    raise ValueError("no text")


@dataclass(frozen=True)
class CloudflareChat:
    keys: CloudflareKeys
    model: str
    provider: str = "cloudflare"

    async def complete(self, system: str, user: str, *, max_tokens: int = 6000, temperature: float = 0.2,
                       timeout: float = 180, transport: httpx.AsyncBaseTransport | None = None) -> str:
        body = {"messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
                "max_tokens": max_tokens, "temperature": temperature}
        try:
            async with httpx.AsyncClient(timeout=timeout, transport=transport) as client:
                response = await client.post(_cloudflare_url(self.keys, self.model), json=body,
                                             headers={"Authorization": f"Bearer {self.keys.api_token}"})
            if response.status_code == 429:
                raise HTTPException(429, "Лимит Cloudflare исчерпан. Попробуйте позже")
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, dict) or payload.get("success") is False:
                raise ValueError("unsuccessful")
            return cloudflare_reply_text(payload)
        except (httpx.HTTPError, ValueError):
            raise HTTPException(502, "Языковая модель не ответила. Попробуйте позже") from None


# --- Проверка из панели -----------------------------------------------------------------------

def _silence_flac() -> bytes:
    """Секунда тишины в том же формате, что уходит на расшифровку (FLAC, 16 кГц, моно)."""
    if not shutil.which("ffmpeg"):
        raise HTTPException(503, "На сервере нет ffmpeg — без него расшифровка не работает")
    done = subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "1",
         "-c:a", "flac", "-f", "flac", "pipe:1"],
        check=True, capture_output=True, timeout=10,
    )
    return done.stdout


async def check_speech(transport: httpx.AsyncBaseTransport | None = None) -> float:
    """Распознать секунду тишины выбранным провайдером; сколько секунд это заняло."""
    provider = speech()
    if provider is None:
        raise HTTPException(409, "Распознавание речи не настроено: нужен ключ и модель")
    audio = await asyncio.to_thread(_silence_flac)
    started = time.monotonic()
    await provider.recognize(audio, timed=False, transport=transport)
    return round(time.monotonic() - started, 1)


async def check_chat(transport: httpx.AsyncBaseTransport | None = None) -> tuple[float, str]:
    """Короткий вопрос выбранной модели; (секунды, начало ответа)."""
    provider = chat()
    if provider is None:
        raise HTTPException(409, "Языковая модель не настроена: нужен ключ и модель")
    started = time.monotonic()
    reply = await provider.complete("Отвечай одним словом, по-русски.", "Напиши слово «готово».",
                                    max_tokens=400, temperature=0, timeout=60, transport=transport)
    return round(time.monotonic() - started, 1), reply.strip()[:60]
