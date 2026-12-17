"""Двери комнат «По приглашениям»: пропуска и стуки.

- Пропуск — разовое разрешение войти в комнату (после «Впустить» или «Позвать»), живёт пару минут.
- Стук — просьба впустить: ждёт ответа (pending) или человек отправлен в зал ожидания (waiting).

Общее для всех копий backend (app/core/cluster.py): читается из памяти, меняется через общую таблицу.
Сроки — по часам сервера (time.time), одинаковым у всех копий.
"""

from __future__ import annotations

import time
import uuid
from dataclasses import asdict, dataclass, field

from app.core import cluster

PASS_TTL_SEC = 120
INVITE_TTL_SEC = 300
KNOCK_TTL_SEC = 120
WAITING_TTL_SEC = 60 * 60


def _now() -> float:
    return time.time()


@dataclass
class Knock:
    star_id: str
    channel_id: str
    user_id: str
    id: str = field(default_factory=lambda: str(uuid.uuid4()))
    status: str = "pending"  # pending | waiting
    created_at: float = field(default_factory=_now)
    expires_at: float = field(default_factory=lambda: _now() + KNOCK_TTL_SEC)
    # Зал ожидания, куда отправили (status == "waiting").
    lobby_channel_id: str | None = None

    def out(self) -> dict:
        return {
            "id": self.id,
            "star_id": self.star_id,
            "channel_id": self.channel_id,
            "user_id": self.user_id,
            "status": self.status,
            "lobby_channel_id": self.lobby_channel_id,
        }


# "user_id|channel_id" -> срок действия пропуска
_passes: cluster.Replicated[float] = cluster.Replicated("door_passes", dump=float, load=float)
_knocks: cluster.Replicated[Knock] = cluster.Replicated("knocks", dump=asdict, load=lambda d: Knock(**d))


def _pass_key(user_id: str, channel_id: str) -> str:
    return f"{user_id}|{channel_id}"


def _live(knock_: Knock | None) -> Knock | None:
    return knock_ if knock_ is not None and knock_.expires_at > _now() else None


async def _expire() -> list[Knock]:
    """Убирает просроченное; возвращает стуки, оставшиеся без ответа (чтобы сообщить людям)."""
    now = _now()
    for k, until in _passes.items():
        if until <= now:
            async with _passes.edit(k) as box:
                if box.value is not None and box.value <= now:
                    box.value = None
                else:
                    box.keep()
    expired = []
    for knock_id, knock_ in _knocks.items():
        if knock_.expires_at <= now:
            async with _knocks.edit(knock_id) as box:
                if box.value is not None and box.value.expires_at <= now:
                    expired.append(box.value)
                    box.value = None
                else:
                    box.keep()
    return expired


async def grant_pass(user_id: str, channel_id: str, ttl: float = PASS_TTL_SEC) -> None:
    until = _now() + ttl
    async with _passes.edit(_pass_key(user_id, channel_id)) as box:
        box.value = max(until, box.value or 0)


def has_pass(user_id: str, channel_id: str) -> bool:
    return (_passes.get(_pass_key(user_id, channel_id)) or 0) > _now()


async def consume_pass(user_id: str, channel_id: str) -> bool:
    async with _passes.edit(_pass_key(user_id, channel_id)) as box:
        had = (box.value or 0) > _now()
        if box.value is None:
            box.keep()
        box.value = None
    return had


async def knock(star_id: str, channel_id: str, user_id: str) -> tuple[Knock, bool]:
    """Новый стук или уже существующий того же человека в ту же дверь. Второе — создан ли новый."""
    async with cluster.lock(f"knock:{channel_id}:{user_id}"):
        for existing in _knocks.values():
            if existing.channel_id == channel_id and existing.user_id == user_id and _live(existing):
                return existing, False
        created = Knock(star_id=star_id, channel_id=channel_id, user_id=user_id)
        await _knocks.put(created.id, created)
    return created, True


def get(knock_id: str) -> Knock | None:
    return _live(_knocks.get(knock_id))


async def remove(knock_id: str) -> Knock | None:
    """Убрать стук. None — его уже нет (ответил кто-то другой)."""
    async with _knocks.edit(knock_id) as box:
        gone = box.value
        if gone is None:
            box.keep()
        box.value = None
    return gone


async def send_to_waiting(knock_id: str, lobby_channel_id: str) -> Knock | None:
    async with _knocks.edit(knock_id) as box:
        knock_ = box.value
        if knock_ is None:
            box.keep()
            return None
        knock_.status = "waiting"
        knock_.lobby_channel_id = lobby_channel_id
        knock_.expires_at = _now() + WAITING_TTL_SEC
    return knock_


def star_knocks(star_id: str) -> list[Knock]:
    return sorted(
        (k for k in _knocks.values() if k.star_id == star_id and _live(k)), key=lambda k: k.created_at
    )


async def expire_now() -> list[Knock]:
    return await _expire()


async def left_lobby(star_id: str, lobby_channel_id: str, user_id: str) -> list[Knock]:
    """Человек ушёл из зала ожидания — его ожидание снимается."""
    gone = []
    for knock_ in _knocks.values():
        if (
            knock_.star_id == star_id
            and knock_.user_id == user_id
            and knock_.status == "waiting"
            and knock_.lobby_channel_id == lobby_channel_id
        ):
            removed = await remove(knock_.id)
            if removed is not None:
                gone.append(removed)
    return gone


async def forget_user(star_id: str, user_id: str) -> None:
    """Выгнали или заблокировали — его стуки в этой Звезде больше не действуют."""
    for knock_ in [k for k in _knocks.values() if k.star_id == star_id and k.user_id == user_id]:
        await remove(knock_.id)


@cluster.sweeper
async def _sweep() -> None:
    await _expire()


def reset() -> None:
    """Для тестов."""
    _passes.clear_local()
    _knocks.clear_local()
