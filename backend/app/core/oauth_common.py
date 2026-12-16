"""Общее для внешних входов (Яндекс ID, Битрикс24): профиль человека и ошибка провайдера."""

from __future__ import annotations

from dataclasses import dataclass


class ProviderError(Exception):
    """Провайдер не ответил или ответил не так, как ждали — показать «не получилось войти».

    code — что передать клиенту в #error=… (по умолчанию — имя провайдера: «не ответил»)."""

    code: str | None = None


@dataclass
class Profile:
    id: str
    login: str | None
    email: str | None
    first_name: str | None
    last_name: str | None
    phone: str | None
    avatar_id: str | None
    # Номер подтверждён провайдером кодом (Яндекс ID): оставили его — звонок не нужен.
    phone_confirmed: bool = False
