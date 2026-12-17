"""Кто в сети: «в сети», «отошёл(ла)» или «был(а) …».

- online — хотя бы одно устройство активно (с ним работают прямо сейчас);
- away — соединения есть, но все неактивны: на ПК давно не трогали мышь и клавиатуру,
  на телефоне приложение свёрнуто или экран погас. Активность определяет клиент и
  сообщает серверу (?state=… при подключении и событие activity);
- offline — соединений нет. Пропало последнее — ждём OFFLINE_GRACE_SEC (перезагрузка
  страницы, короткий обрыв сети), потом объявляем и запоминаем время для «был(а) …».

Ручной статус («на встрече», «не беспокоить», с таймером) хранится в users и показывается
поверх online/away/offline; истёкший клиенты не показывают сами (until в событии).
Свой статус (значок, текст, «до») — отдельно от ручного и ни на что не влияет: только подпись.
Игра («Играет в Dota 2») — от приложения для компьютера (событие game): живёт, пока открыто
соединение, которое её прислало; при «Не беспокоить» не показывается. См. core/games.py.

Статус человека видят те, с кем у него общий чат или Звезда, и те, у кого он в контактах.
При каждом подключении человек получает сводку по всем, чей статус он видит (и свой).
Несколько копий backend (app/core/cluster.py): соединения всех копий — в реестре
ConnectionManager.connections(), объявленное о человеке — в общей таблице _people
(одна запись на человека в сети: статус, «отошёл с», ручной и свой статус, показанная игра).
Решение «объявить» принимается под блокировкой записи — две копии не разошлют одно и то же дважды.
"""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timezone

from fastapi import WebSocket
from sqlalchemy import select, union, update

from app.core import cluster, games
from app.core.database import AsyncSessionLocal
from app.models.chat import ChatMember
from app.models.contact import UserContact
from app.models.star import StarMember
from app.models.user import User
from app.ws.hub import manager

logger = logging.getLogger(__name__)

OFFLINE_GRACE_SEC = 8.0
ONLINE, AWAY, OFFLINE = "online", "away", "offline"
MANUAL_KINDS = ("meeting", "dnd")

# Подменяется в тестах, чтобы работать с тестовой схемой БД.
session_factory = AsyncSessionLocal

# Объявленное о тех, кто в сети: user_id → {"status", "away_since", "manual", "custom", "game"}.
# Нет записи — «не в сети». Общая для копий backend.
_people: cluster.Replicated[dict] = cluster.Replicated("presence", dump=lambda e: e, load=lambda d: d)
# Отложенное «не в сети» (ждём, не вернётся ли человек) — в той копии, где пропало соединение.
_going_offline: dict[str, asyncio.Task] = {}
# Рассылка об игре — не чаще раза в GAME_EVERY_SEC на человека; более частое — одной отложенной.
_game_sent_at: dict[str, float] = {}
_game_later: dict[str, asyncio.Task] = {}
GAME_EVERY_SEC = 5.0


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def _dt(value: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if value else None
    except (TypeError, ValueError):
        return None


def _manual_of(entry: dict | None) -> tuple[str, datetime | None] | None:
    raw = (entry or {}).get("manual")
    return (raw[0], _dt(raw[1])) if raw else None


def _manual_out(kind: str | None, until: datetime | None) -> dict | None:
    if kind not in MANUAL_KINDS or (until and until <= datetime.now(timezone.utc)):
        return None
    return {"kind": kind, "until": until.isoformat() if until else None}


def _custom_out(raw: dict | None) -> dict | None:
    """Свой статус, если он ещё действует."""
    if not isinstance(raw, dict) or not (raw.get("icon") or raw.get("text")):
        return None
    until = raw.get("until")
    if until:
        try:
            if datetime.fromisoformat(until) <= datetime.now(timezone.utc):
                return None
        except (TypeError, ValueError):
            return None
    return {"icon": raw.get("icon"), "text": raw.get("text") or "", "until": until}


def _dnd(entry: dict | None) -> bool:
    manual = _manual_of(entry)
    return bool(manual and (_manual_out(*manual) or {}).get("kind") == "dnd")


def game_of(user_id: str) -> dict | None:
    """Во что играет (последнее объявленное); при «Не беспокоить» — ничего."""
    entry = _people.get(user_id)
    return None if _dnd(entry) else (entry or {}).get("game")


def _game_from(conns: list[dict], entry: dict | None) -> dict | None:
    """Последняя начатая игра среди соединений человека; при «Не беспокоить» — ничего."""
    if _dnd(entry):
        return None
    found = [c["game"] for c in conns if isinstance(c.get("game"), dict)]
    return max(found, key=lambda g: g["since"]) if found else None


def status_of(user_id: str) -> str:
    entry = _people.get(user_id)
    return (entry or {}).get("status") or OFFLINE


def is_online(user_id: str) -> bool:
    """Есть хоть одно соединение (в сети или отошёл)."""
    return status_of(user_id) != OFFLINE


def _co_members(user_id: str):
    my_chats = select(ChatMember.chat_id).where(ChatMember.user_id == user_id)
    my_stars = select(StarMember.star_id).where(StarMember.user_id == user_id)
    return (
        select(ChatMember.user_id.label("uid")).where(ChatMember.chat_id.in_(my_chats)),
        select(StarMember.user_id.label("uid")).where(StarMember.star_id.in_(my_stars)),
    )


async def audience(user_id: str) -> list[str]:
    """Кому показывать статус user_id."""
    async with session_factory() as db:
        rows = await db.execute(
            union(
                *_co_members(user_id),
                select(UserContact.owner_id.label("uid")).where(UserContact.contact_id == user_id),
            )
        )
        return [uid for (uid,) in rows if uid != user_id]


async def online_audience(user_id: str) -> list[str]:
    """Кому из видящих статус user_id его слать сейчас. Несколькими копиями — только тем, кто
    в сети (у остальных сводка придёт при подключении): в большой Звезде это в разы меньше на шине,
    и копия под нагрузкой не отстаёт от неё. Одной копией адресаты не в сети и так ничего не стоят."""
    targets = await audience(user_id)
    if not cluster.enabled():
        return targets
    return [uid for uid in targets if uid in _people]


async def visible_to(user_id: str) -> list[dict]:
    """Статусы всех, кого видит user_id (сводка при подключении)."""
    async with session_factory() as db:
        peers = union(
            *_co_members(user_id),
            select(UserContact.contact_id.label("uid")).where(UserContact.owner_id == user_id),
        ).subquery()
        rows = await db.execute(
            select(User.id, User.last_seen_at, User.manual_status, User.manual_status_until, User.custom_status).where(
                # Себя — тоже: так все устройства знают ваш ручной статус.
                (User.id.in_(select(peers.c.uid))) | (User.id == user_id)
            )
        )
        return [
            _status_event(uid, last_seen, _manual_out(kind, until), _custom_out(custom))
            for uid, last_seen, kind, until, custom in rows
        ]


def _status_event(
    user_id: str, last_seen: datetime | None, manual: dict | None = None, custom: dict | None = None,
    entry: dict | None = None,
) -> dict:
    entry = _people.get(user_id) if entry is None else entry
    status = (entry or {}).get("status") or OFFLINE
    away_since = _dt(entry.get("away_since")) if entry and status == AWAY else None
    if manual is None and _manual_of(entry):
        manual = _manual_out(*_manual_of(entry))
    if custom is None and entry and entry.get("custom"):
        custom = _custom_out(entry["custom"])
    game = (None if _dnd(entry) else entry.get("game")) if entry and status != OFFLINE else None
    return {
        "user_id": user_id,
        "status": status,
        # Для старых клиентов: «в сети» — есть соединение.
        "online": status != OFFLINE,
        "away_since": away_since.isoformat() if away_since else None,
        "last_seen": last_seen.isoformat() if status == OFFLINE and last_seen else None,
        "manual": manual,
        "custom": custom,
        "game": game,
    }


def _status_from(conns: list[dict]) -> str:
    return ONLINE if any(c.get("active", True) for c in conns) else AWAY


async def _announce(user_id: str, event: dict) -> None:
    try:
        await manager.broadcast_to_users(await online_audience(user_id), {"type": "presence", **event})
    except Exception as exc:  # noqa: BLE001 — статус не должен ронять соединение
        logger.warning("presence broadcast for %s failed: %s", user_id, exc)


_UNSET = object()


async def _refresh(user_id: str, manual=_UNSET, custom=_UNSET) -> None:
    """Пересчитать online/away по всем соединениям (всех копий) и разослать, если изменилось.
    manual/custom — свежие из базы (при подключении): запоминаются в записи человека."""
    announce = False
    async with _people.edit(user_id) as box:
        conns = await manager.connections(user_id)
        if not conns:
            box.keep()  # «не в сети» объявляет отложенная проверка
            return
        entry = dict(box.value or {})
        before = dict(entry)
        if manual is not _UNSET:
            entry["manual"] = [manual[0], _iso(manual[1])] if manual else None
        if custom is not _UNSET:
            entry["custom"] = custom or None
        status = _status_from(conns)
        if entry.get("status") != status:
            entry["status"] = status
            entry["away_since"] = _iso(datetime.now(timezone.utc)) if status == AWAY else None
            entry["game"] = _game_from(conns, entry)
            announce = True
        if entry == before:
            box.keep()
        else:
            box.value = entry
    if announce:
        await _announce(user_id, _status_event(user_id, None))


async def _load_manual(user_id: str) -> tuple[tuple[str, datetime | None] | None, dict | None]:
    async with session_factory() as db:
        row = (
            await db.execute(
                select(User.manual_status, User.manual_status_until, User.custom_status).where(User.id == user_id)
            )
        ).first()
    manual = (row[0], row[1]) if row and row[0] else None
    custom = row[2] if row and row[2] else None
    return manual, custom


async def _remember(user_id: str, field_name: str, value) -> None:
    """Запомнить ручной/свой статус в записи человека в сети (не в сети — записи нет)."""
    if user_id not in _people and not cluster.enabled():
        return
    async with _people.edit(user_id) as box:
        if box.value is None:
            box.keep()
            return
        box.value = {**box.value, field_name: value}


async def set_manual(user_id: str, kind: str | None, until: datetime | None) -> dict | None:
    """«На встрече» / «Не беспокоить» до until (или пока не снимут); kind=None — снять."""
    async with session_factory() as db:
        await db.execute(
            update(User)
            .where(User.id == user_id)
            .values(manual_status=kind, manual_status_until=until if kind else None)
        )
        await db.commit()
    await _remember(user_id, "manual", [kind, _iso(until)] if kind else None)
    manual = _manual_out(kind, until)
    event = {"type": "presence", **_status_event(user_id, None, manual)}
    if event["status"] == OFFLINE:
        async with session_factory() as db:
            last_seen = (
                await db.execute(select(User.last_seen_at).where(User.id == user_id))
            ).scalar_one_or_none()
        event["last_seen"] = last_seen.isoformat() if last_seen else None
    try:
        await manager.broadcast_to_users([*await online_audience(user_id), user_id], event)
    except Exception as exc:  # noqa: BLE001
        logger.warning("manual status broadcast for %s failed: %s", user_id, exc)
    return manual


async def set_custom(user_id: str, value: dict | None) -> dict | None:
    """Свой статус {icon, text, until} или None — снять. Разослать всем, кто видит человека."""
    async with session_factory() as db:
        await db.execute(update(User).where(User.id == user_id).values(custom_status=value))
        await db.commit()
        last_seen = (await db.execute(select(User.last_seen_at).where(User.id == user_id))).scalar_one_or_none()
    await _remember(user_id, "custom", value or None)
    event = {"type": "presence", **_status_event(user_id, last_seen, custom=_custom_out(value))}
    try:
        await manager.broadcast_to_users([*await online_audience(user_id), user_id], event)
    except Exception as exc:  # noqa: BLE001
        logger.warning("custom status broadcast for %s failed: %s", user_id, exc)
    return _custom_out(value)


async def do_not_disturb(user_id: str) -> bool:
    """Включено ли «Не беспокоить» (для push-уведомлений). Не смогли узнать — считаем, что нет."""
    try:
        async with session_factory() as db:
            row = (
                await db.execute(
                    select(User.manual_status, User.manual_status_until).where(User.id == user_id)
                )
            ).first()
    except Exception as exc:  # noqa: BLE001 — уведомление важнее
        logger.warning("dnd check for %s failed: %s", user_id, exc)
        return False
    manual = _manual_out(*row) if row else None
    return bool(manual and manual["kind"] == "dnd")


async def on_connect(user_id: str, websocket: WebSocket, active: bool = True, manual=_UNSET, custom=_UNSET) -> None:
    """manual/custom — ручной и свой статус, если их уже прочитали из базы (при входе по сокету)."""
    websocket._quazar_active = active
    await manager.register(websocket, user_id)
    if manual is _UNSET or custom is _UNSET:
        try:
            manual, custom = await _load_manual(user_id)
        except Exception as exc:  # noqa: BLE001
            logger.warning("manual status for %s failed: %s", user_id, exc)
            manual = custom = _UNSET
    pending = _going_offline.pop(user_id, None)
    if pending:
        pending.cancel()  # вернулся вовремя — для остальных он и не уходил
    await _refresh(user_id, manual, custom)
    try:
        await manager.send(websocket, {"type": "presence_snapshot", "users": await visible_to(user_id)})
    except Exception as exc:  # noqa: BLE001
        logger.warning("presence snapshot for %s failed: %s", user_id, exc)


async def on_activity(user_id: str, websocket: WebSocket, active: bool) -> None:
    """Клиент сообщил: с ним работают (active) или нет (idle)."""
    if getattr(websocket, "_quazar_active", None) == active:
        return
    websocket._quazar_active = active
    await manager.register(websocket, user_id)
    if is_online(user_id):
        await _refresh(user_id)


async def on_game(user_id: str, websocket: WebSocket, name: object, since: object = None) -> None:
    """Приложение для компьютера: начал играть (name) или закончил (name пустое)."""
    previous = getattr(websocket, "_quazar_game", None)
    if name:
        clean = games.clean_name(name)
        if not clean:
            return  # не строка или нецензурное — не принимаем, прежнее остаётся
        if previous and previous["name"] == clean:
            return
        websocket._quazar_game = {"name": clean, "since": games.clean_since(since)}
    elif previous is None:
        return
    else:
        websocket._quazar_game = None
    await manager.register(websocket, user_id)
    await _announce_game(user_id)


async def _announce_game(user_id: str) -> None:
    """Игра человека изменилась — разослать (и его устройствам), если он в сети."""
    if user_id in _game_later:
        return  # отложенная рассылка уже ждёт и возьмёт последнее состояние
    wait = _game_sent_at.get(user_id, -GAME_EVERY_SEC) + GAME_EVERY_SEC - time.monotonic()
    if wait > 0:
        _game_later[user_id] = asyncio.create_task(_announce_game_later(user_id, wait))
        return
    if not is_online(user_id):
        return
    changed = False
    async with _people.edit(user_id) as box:
        entry = box.value
        conns = await manager.connections(user_id)
        game = _game_from(conns, entry)
        if entry is None or not conns or entry.get("game") == game:
            box.keep()
        else:
            box.value = {**entry, "game": game}
            changed = True
    if not changed:
        return
    _game_sent_at[user_id] = time.monotonic()
    event = {"type": "presence", **_status_event(user_id, None)}
    try:
        await manager.broadcast_to_users([*await online_audience(user_id), user_id], event)
    except Exception as exc:  # noqa: BLE001
        logger.warning("game broadcast for %s failed: %s", user_id, exc)


async def _announce_game_later(user_id: str, wait: float) -> None:
    try:
        await asyncio.sleep(wait)
    except asyncio.CancelledError:
        return
    _game_later.pop(user_id, None)
    await _announce_game(user_id)


async def on_disconnect(user_id: str, websocket: WebSocket | None = None) -> None:
    if websocket is not None:
        try:
            websocket._quazar_game = None
        except Exception:  # noqa: BLE001
            pass
    if await manager.connections(user_id):
        # Ушло, например, активное устройство, а свёрнутый телефон остался — «отошёл».
        await _refresh(user_id)
        await _announce_game(user_id)
        return
    if user_id in _going_offline:
        return
    _going_offline[user_id] = asyncio.create_task(_go_offline_later(user_id))


async def _go_offline_later(user_id: str) -> None:
    try:
        await asyncio.sleep(OFFLINE_GRACE_SEC)
    except asyncio.CancelledError:
        return
    _going_offline.pop(user_id, None)
    gone = None
    async with _people.edit(user_id) as box:
        # Вернулся — в эту или другую копию backend.
        if await manager.connections(user_id) or box.value is None:
            box.keep()
        else:
            gone = box.value
            box.value = None
    if gone is None:
        return
    now = datetime.now(timezone.utc)
    try:
        async with session_factory() as db:
            await db.execute(update(User).where(User.id == user_id).values(last_seen_at=now))
            await db.commit()
    except Exception as exc:  # noqa: BLE001
        logger.warning("last_seen for %s failed: %s", user_id, exc)
    # Ручной и свой статус остаются в событии — их видно и у тех, кто не в сети.
    offline = {**gone, "status": OFFLINE}
    await _announce(user_id, _status_event(user_id, now, entry=offline))
    _game_sent_at.pop(user_id, None)


@cluster.sweeper
async def _sweep() -> None:
    """Копия backend остановилась вместе с соединениями — её люди не дождутся отложенного «не в сети»."""
    for user_id in _people.keys():
        if user_id in _going_offline:
            continue
        if not await manager.connections(user_id):
            _going_offline[user_id] = asyncio.create_task(_go_offline_later(user_id))


def reset() -> None:
    """Для тестов."""
    for task in [*_going_offline.values(), *_game_later.values()]:
        task.cancel()
    _going_offline.clear()
    _game_later.clear()
    _game_sent_at.clear()
    _people.clear_local()
