"""Уровни уведомлений и @упоминания.

Уровни: all, mentions_only, replies, mentions (старое «упоминания и ответы»), none.
Для чата, Звезды и Спутника (Спутник → Звезда → по умолчанию).
muted_until — временная тишина. Непрочитанное считается всегда: уровень решает только, будет ли
всплывашка, звук и push. Тот же расчёт — web/src/notifications/levels.ts.
"""
from __future__ import annotations

import asyncio
import logging
import json
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import markup, work_hours
from app.core.push import send_push_to_user
from app.models.notify import NotifySetting
from app.models.star import Star, StarChannel, StarMember, StarMessage
from app.models.user import User
from app.models.chat import Chat
from app.models.message import Message
from app.ws.hub import manager

log = logging.getLogger(__name__)

LEVELS = ("all", "mentions_only", "replies", "mentions", "none")
CHAT_DEFAULT = "all"
# Старое значение mentions сохраняет смысл «упоминания и ответы», чтобы не менять личный выбор.
STAR_DEFAULT = "all"
# @все / @channel — всем участникам, @here / @тут — тем, кто сейчас в сети (оба пишут модераторы и выше).
ALL_WORDS = {"все", "all", "everyone", "channel", "канал"}
HERE_WORDS = {"here", "тут", "здесь"}
# Эти слова нельзя занять под имя группы.
RESERVED_WORDS = ALL_WORDS | HERE_WORDS

_MENTION = re.compile(r"(?<![\w@.])@([\w.]{2,64})")


@dataclass
class Mentions:
    # Упомянутые по имени и через группы.
    ids: set[str] = field(default_factory=set)
    everyone: bool = False
    here: bool = False


def find_mentions(text: str, usernames: dict[str, str], groups: dict[str, list[str]] | None = None) -> Mentions:
    """@имя → id участников, @группа → id всех в группе (без учёта регистра), @все и @here.

    usernames: имя в нижнем регистре → id; groups: имя группы в нижнем регистре → id участников.
    """
    found = Mentions()
    groups = groups or {}
    # «@имя» в коде — пример, а не упоминание.
    for raw in _MENTION.findall(markup.without_code(text)):
        for name in (raw, raw.rstrip(".")):
            key = name.lower()
            if key in ALL_WORDS:
                found.everyone = True
                break
            if key in HERE_WORDS:
                found.here = True
                break
            if key in usernames:
                found.ids.add(usernames[key])
                break
            if key in groups:
                found.ids.update(groups[key])
                break
    return found


def parse_mentions(text: str, usernames: dict[str, str]) -> tuple[set[str], bool]:
    """@имя → id участников и было ли @все (или @here) — без групп."""
    found = find_mentions(text, usernames)
    return found.ids, found.everyone or found.here


def chat_mention_text(payload: str) -> str:
    """Only the displayed body, never forwarding names, link metadata or attachment keys."""
    if payload.startswith("FWD1:"):
        try:
            value = json.loads(payload[5:])
            if isinstance(value.get("from"), str) and isinstance(value.get("body"), str) and value["body"] and not value["body"].startswith("FWD1:"):
                payload = value["body"]
        except (ValueError, TypeError, AttributeError): pass
    if payload.startswith("LNK1:"):
        try:
            value = json.loads(payload[5:]); preview = value.get("preview", {})
            if (isinstance(value.get("body"), str) and not value["body"].startswith("LNK1:") and isinstance(preview, dict)
                and isinstance(preview.get("title"), str) and preview["title"] and isinstance(preview.get("url"), str)
                and preview["url"].startswith(("http://", "https://"))): payload = value["body"]
        except (ValueError, TypeError, AttributeError): pass
    if payload.startswith("IMG2:"):
        # Альбом: упоминания — только в подписи.
        try:
            value = json.loads(payload[5:])
            return value["text"] if isinstance(value, dict) and isinstance(value.get("text"), str) else ""
        except ValueError:
            return ""
    if payload.startswith(("ENC1:", "ENC2:", "IMG1:", "FIL1:", "VOC1:", "STK1:", "TKT1:")): return ""
    return payload


async def group_mention_ids(db, chat_id: str, payload: str, sender_id: str | None) -> list[str]:
    from app.models.chat import ChatMember
    rows = (await db.execute(select(User.id, User.username).join(ChatMember, ChatMember.user_id == User.id)
        .where(ChatMember.chat_id == chat_id, User.id != sender_id))).all()
    found = find_mentions(chat_mention_text(payload), {name.lower(): uid for uid, name in rows})
    return sorted({uid for uid, _ in rows} if found.everyone or found.here else found.ids)


def _active(setting: NotifySetting | None, now: datetime) -> bool:
    return bool(setting and setting.muted_until and setting.muted_until > now)


def star_level(
    star_setting: NotifySetting | None, channel_setting: NotifySetting | None, now: datetime, *, room: bool = False
) -> str:
    """Итоговый уровень в Спутнике с учётом временной тишины ("none", пока она идёт).

    room — чат комнаты: без своей настройки «Все сообщения» Звезды там значат «Упоминания и ответы мне»."""
    if _active(star_setting, now) or _active(channel_setting, now):
        return "none"
    if channel_setting and channel_setting.level:
        return channel_setting.level
    level = star_setting.level if star_setting and star_setting.level else STAR_DEFAULT
    if room:
        from app.core import room_chat
        return room_chat.default_level(level)
    return level


def wants(level: str, mentioned: bool, replied: bool = False) -> bool:
    return level == "all" or (level == "mentions_only" and mentioned) or (level == "replies" and replied) or (level == "mentions" and (mentioned or replied))


async def star_push_targets(
    db: AsyncSession, star: Star, channel: StarChannel, message: StarMessage, also_mentioned: Iterable[str] = ()
) -> list[str]:
    """Кому слать push о сообщении Спутника: уровень позволяет, нет открытого приложения,
    не «не беспокоить» и не нерабочее время.

    В общем Спутнике — участникам всех подключённых Звёзд: уровень, «тишина» и рабочее время —
    по Звезде, через которую человек в нём состоит (Звезда-хозяин первой)."""
    from app.core import shares

    now = datetime.now(timezone.utc)
    star_ids = await shares.audience_star_ids(db, channel.id, channel.star_id)
    stars = {s.id: s for s in (await db.execute(select(Star).where(Star.id.in_(star_ids)))).scalars()}
    stars.setdefault(star.id, star)
    star_of: dict[str, str] = {}
    for uid, sid in (
        await db.execute(select(StarMember.user_id, StarMember.star_id).where(StarMember.star_id.in_(star_ids)))
    ).all():
        if uid == message.sender_id:
            continue
        # Состоит в нескольких — считаем по Звезде, что раньше в списке (хозяин первым).
        if uid not in star_of or star_ids.index(sid) < star_ids.index(star_of[uid]):
            star_of[uid] = sid
    member_ids = list(star_of)
    room = channel.kind == "planet"
    # В «Путеводной» Комната — это переписка с учеником: о ней сообщаем, как о Спутнике.
    quiet_room = room and star.kind != "guide"
    if room:
        # Чат комнаты — только тем, кто может в неё войти.
        from app.core import room_chat
        readers = await room_chat.audience(db, star, channel)
        member_ids = [uid for uid in member_ids if uid in readers]
    if not member_ids:
        return []
    rows = (
        await db.execute(
            select(NotifySetting).where(
                NotifySetting.user_id.in_(member_ids),
                ((NotifySetting.scope == "star") & (NotifySetting.target_id.in_(star_ids)))
                | ((NotifySetting.scope == "channel") & (NotifySetting.target_id == channel.id)),
            )
        )
    ).scalars().all()
    by_user: dict[str, dict[str, NotifySetting]] = {}
    for s in rows:
        if s.scope == "star" and s.target_id != star_of.get(s.user_id):
            continue
        by_user.setdefault(s.user_id, {})[s.scope] = s
    mentioned = set(message.mentions or [])
    replied = set(also_mentioned)
    wanted = []
    for uid in member_ids:
        level = star_level(by_user.get(uid, {}).get("star"), by_user.get(uid, {}).get("channel"), now, room=quiet_room)
        if wants(level, message.mention_all or uid in mentioned, uid in replied):
            wanted.append(uid)
    # WebSocket может оставаться подключённым в свёрнутой/замороженной PWA.
    # Доставку и устранение дублей решает service worker каждого устройства.
    if not wanted:
        return []
    statuses = (
        await db.execute(select(User.id, User.manual_status, User.manual_status_until).where(User.id.in_(wanted)))
    ).all()
    dnd = {uid for uid, kind, until in statuses if kind == "dnd" and (until is None or until > now)}
    resting: set[str] = set()
    for sid in star_ids:
        group = [uid for uid in wanted if star_of[uid] == sid]
        if group and sid in stars:
            resting |= await work_hours.resting(db, stars[sid], group, now)
    return [uid for uid in wanted if uid not in dnd and uid not in resting]


async def _push_all(user_ids: list[str], payload: dict) -> None:
    # Даём работающей странице короткое время подтвердить обработку сообщения.
    # Свёрнутая/закрытая PWA ничего не подтвердит и получит независимый Web Push.
    await asyncio.sleep(1)
    async def send(uid):
        try:
            await send_push_to_user(uid, payload)
        except Exception:  # noqa: BLE001 — один сбой не должен остановить остальных
            log.warning("star push to %s failed", uid)
    await asyncio.gather(*(send(uid) for uid in user_ids))


async def chat_push_targets(db, chat: Chat, message: Message, recipients: list[str], notification_mentions=(), reply_to=None):
    """Те же личные настройки, что в клиенте. Шифротекст не разбираем и не отправляем в push."""
    ids = [uid for uid in recipients if uid != message.sender_id]
    if chat.type == "saved" or not ids:
        return []
    now = datetime.now(timezone.utc)
    members = list((await db.execute(select(User).where(User.id.in_(ids)))).scalars())
    settings_by_user = {s.user_id: s for s in (await db.execute(select(NotifySetting).where(
        NotifySetting.user_id.in_(ids), NotifySetting.scope == "chat", NotifySetting.target_id == chat.id))).scalars()}
    mentioned = set(notification_mentions or ()) & set(ids)
    if not message.payload.startswith(("ENC1:", "ENC2:")):
        found = find_mentions(chat_mention_text(message.payload), {user.username.lower(): user.id for user in members})
        mentioned |= found.ids
        if found.everyone or found.here:
            mentioned.update(ids)
    result = []
    for user in members:
        setting = settings_by_user.get(user.id)
        if _active(setting, now) or (user.manual_status == "dnd" and (user.manual_status_until is None or user.manual_status_until > now)):
            continue
        level = setting.level if setting and setting.level else CHAT_DEFAULT
        if wants(level, user.id in mentioned, bool(reply_to and reply_to.sender_id == user.id)):
            result.append(user.id)
    return result


def push_later(user_ids: list[str], payload: dict) -> None:
    """Отправить push в фоне — ответ на отправку сообщения не ждёт сервисов push."""
    if user_ids:
        asyncio.get_running_loop().create_task(_push_all(user_ids, payload))
