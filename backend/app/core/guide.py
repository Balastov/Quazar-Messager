"""«Путеводная» — Звезда учителя или врача (Star.kind == "guide").

Одна Звезда — один учитель. У каждого ученика или семьи своя Комната, а сами ученики — не участники
Звезды, а StarPerson: ходят через app/api/guide_person.py и видят только свои Комнаты.

- Ссылка (Star.visit_code) одна на всю Звезду и сама ничего не открывает: по ней можно только постучаться.
  Незнакомое устройство называет имя и ждёт, учитель отмечает «Это Соня» или «Новый ученик» — дальше
  устройство (StarPersonDevice.person_id) или аккаунт узнаём. Ошибся — «Отвязать».

- Доступ (StarRoomAccess) — окно времени: со всей историей, с какого-то момента или на одну встречу.
  Постоянный доступ («свой» в этой Комнате) — открытое окно не на одну встречу.
- Очередь (StarQueueEntry). Сразу, без Очереди, свой входит только туда, где учитель, а кроме него —
  лишь свои. Учителя нет или внутри разовый гость — в Очередь. Так же и после обрыва связи.
- «По графику» — у Комнаты сейчас или скоро бронь, и на неё человек ещё не приходил. Остальные в
  Очереди отмечены: пришли не по графику. «Следующий» зовёт сначала тех, кто по графику.
- Встреча кончилась — все, кроме учителя, выходят, а доступ «на одну встречу» закрывается.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import and_, delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import voice
from app.models.guide import StarPerson, StarPersonDevice, StarQueueEntry, StarRoomAccess
from app.models.room_visit import RoomVisit
from app.models.star import Star, StarBooking, StarChannel, StarMember, StarMessage
from app.models.user import User
from app.ws.hub import manager

KIND = "guide"
# Имя участника LiveKit: guest-p<id устройства>. С гостевыми ссылками не спутать: там после «guest-» — UUID.
PREFIX = voice.GUEST_PREFIX + "p"
# За сколько до начала брони человек уже считается пришедшим по графику.
EARLY = timedelta(minutes=30)
# Страница ожидания молчит дольше — в Очереди её не показываем. Свёрнутую вкладку браузер будит раз в минуту.
SEEN_FOR = timedelta(seconds=90)
FORGET_AFTER = timedelta(minutes=30)
REFUSED_FOR = timedelta(minutes=1)


def now() -> datetime:
    return datetime.now(timezone.utc)


def new_code() -> str:
    """Короткий и без похожих знаков: ссылку печатают на визитке. Подобрать её — всего лишь постучаться."""
    return "".join(secrets.choice("abcdefghjkmnpqrstuvwxyz23456789") for _ in range(8))


def key_hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def identity(device_id: str) -> str:
    return PREFIX + device_id


def device_of(name: str | None) -> str | None:
    """id устройства из имени участника LiveKit; None — это не человек из «Путеводной»."""
    return name[len(PREFIX):] if name and name.startswith(PREFIX) else None


async def lock(db: AsyncSession, star_id: str) -> Star | None:
    """Очередь, доступ и встречи одной Звезды меняем по одному."""
    return (await db.execute(select(Star).where(Star.id == star_id).with_for_update())).scalar_one_or_none()


async def changed(db: AsyncSession, star_id: str) -> None:
    """Очередь, люди или встреча изменились — «Кабинет» учителя перечитает их."""
    ids = list((await db.execute(select(StarMember.user_id).where(StarMember.star_id == star_id))).scalars())
    await manager.broadcast_to_users(ids, {"type": "star_guide", "star_id": star_id})


# --- Доступ ------------------------------------------------------------------------------

PERMANENT = and_(StarRoomAccess.once.is_(False), StarRoomAccess.until.is_(None))


async def access(db: AsyncSession, person_id: str, channel_id: str) -> list[StarRoomAccess]:
    """Все окна человека в этой Комнате — пусто, если ни одно сейчас не открыто."""
    rows = list((await db.execute(select(StarRoomAccess).where(
        StarRoomAccess.person_id == person_id, StarRoomAccess.channel_id == channel_id,
    ))).scalars())
    return rows if any(r.until is None for r in rows) else []


async def is_own(db: AsyncSession, person_id: str, channel_id: str) -> bool:
    return (await db.execute(select(StarRoomAccess.id).where(
        PERMANENT, StarRoomAccess.person_id == person_id, StarRoomAccess.channel_id == channel_id,
    ).limit(1))).first() is not None


async def own_rooms(db: AsyncSession, person_id: str) -> list[StarChannel]:
    return list((await db.execute(
        select(StarChannel).where(StarChannel.id.in_(
            select(StarRoomAccess.channel_id).where(PERMANENT, StarRoomAccess.person_id == person_id)
        )).order_by(StarChannel.position, StarChannel.created_at)
    )).scalars())


async def own_people(db: AsyncSession, channel_id: str) -> list[StarPerson]:
    return list((await db.execute(
        select(StarPerson).where(StarPerson.id.in_(
            select(StarRoomAccess.person_id).where(PERMANENT, StarRoomAccess.channel_id == channel_id)
        )).order_by(StarPerson.created_at, StarPerson.id)
    )).scalars())


def in_windows(rows: list[StarRoomAccess], at: datetime | None) -> bool:
    """Было ли это при человеке. at=None (время неизвестно) — только тем, у кого вся история."""
    if at is None:
        return any(r.since is None for r in rows)
    return any((r.since is None or at >= r.since) and (r.until is None or at <= r.until) for r in rows)


def visible(channel_id: str, rows: list[StarRoomAccess], kinds: tuple[str, ...]):
    """Запрос сообщений Комнаты, которые человек видит (вместе с отправителем)."""
    windows = [
        and_(*[c for c in (
            StarMessage.created_at >= r.since if r.since else None,
            StarMessage.created_at <= r.until if r.until else None,
            StarMessage.id.is_not(None),
        ) if c is not None])
        for r in rows
    ]
    return (
        select(StarMessage, User).outerjoin(User, User.id == StarMessage.sender_id)
        .where(StarMessage.channel_id == channel_id, StarMessage.thread_id.is_(None),
               StarMessage.kind.in_(kinds), or_(*windows))
    )


async def grant(db: AsyncSession, star_id: str, channel_id: str, person_id: str, *,
                history: bool = False, once: bool = False) -> None:
    """Открыть Комнату: со всей историей или с этой минуты. Уже свой со всей историей им и остаётся."""
    since = None if history else now()
    current = (await db.execute(select(StarRoomAccess).where(
        PERMANENT, StarRoomAccess.person_id == person_id, StarRoomAccess.channel_id == channel_id,
    ))).scalars().first()
    if current:
        if history:
            current.since = None
        return
    # Встреча ещё идёт, а разового гостя отключило: впустить снова — это то же самое окно.
    visiting = (await db.execute(select(StarRoomAccess).where(
        StarRoomAccess.person_id == person_id, StarRoomAccess.channel_id == channel_id,
        StarRoomAccess.once.is_(True), StarRoomAccess.until.is_(None),
    ))).scalars().first()
    if visiting:
        visiting.once = once
        if history:
            visiting.since = None
        return
    db.add(StarRoomAccess(star_id=star_id, channel_id=channel_id, person_id=person_id, since=since, once=once))


# --- Кто в Комнате -----------------------------------------------------------------------


def teacher_inside(channel_id: str) -> bool:
    return any(not voice.is_guest(p.user_id) for p in voice.participants(channel_id))


def meeting_rooms(star_id: str) -> set[str]:
    """Комнаты Звезды, где сейчас кто-то есть."""
    return set(voice.star_presence(star_id))


def teacher_room(star_id: str) -> str | None:
    return next((c for c in meeting_rooms(star_id) if teacher_inside(c)), None)


async def only_own_inside(db: AsyncSession, channel_id: str) -> bool:
    guests = [p.user_id for p in voice.participants(channel_id) if voice.is_guest(p.user_id)]
    devices = [device_of(g) for g in guests]
    if None in devices:
        return False
    if not devices:
        return True
    people = set((await db.execute(
        select(StarPersonDevice.person_id).where(StarPersonDevice.id.in_(devices))
    )).scalars())
    own = {p.id for p in await own_people(db, channel_id)}
    return bool(people) and people <= own


async def enters_at_once(db: AsyncSession, person_id: str, channel_id: str) -> bool:
    return (teacher_inside(channel_id) and await is_own(db, person_id, channel_id)
            and await only_own_inside(db, channel_id))


# --- Очередь -----------------------------------------------------------------------------


async def room_for(db: AsyncSession, star_id: str, person_id: str, wanted: str | None = None) -> str | None:
    """Куда человек идёт: выбранная своя Комната, та, где встреча скоро, или первая."""
    ids = [c.id for c in await own_rooms(db, person_id)]
    if wanted in ids:
        return wanted
    booked = await bookings_now(db, star_id, now())
    planned = sorted((b.starts_at, c) for c, b in booked.items() if c in ids)
    if planned:
        return planned[0][1]
    if ids:
        return ids[0]
    # Был разовым гостем и пришёл снова: стучится туда же, но что там было — уже не видит.
    return (await db.execute(select(StarRoomAccess.channel_id).where(StarRoomAccess.person_id == person_id)
                             .order_by(StarRoomAccess.created_at.desc()).limit(1))).scalar_one_or_none()


@dataclass
class Waiting:
    entry: StarQueueEntry
    device: StarPersonDevice
    # Пусто — незнакомое устройство: кто это и в какую Комнату, решит учитель.
    person: StarPerson | None
    room: StarChannel | None
    # Свой в этой Комнате и на знакомом устройстве: учителю нечего решать, можно впускать.
    known: bool
    # schedule — по графику; returning — вернулся на идущую встречу; again — встреча у него уже была;
    # early — не по графику.
    reason: str
    booking: StarBooking | None

    @property
    def name(self) -> str:
        return self.person.name if self.person else self.device.guest_name


async def bookings_now(db: AsyncSession, star_id: str, at: datetime) -> dict[str, StarBooking]:
    """channel_id → бронь, которая идёт или скоро начнётся."""
    rows = (await db.execute(select(StarBooking).where(
        StarBooking.star_id == star_id, StarBooking.starts_at <= at + EARLY, StarBooking.ends_at > at,
    ).order_by(StarBooking.starts_at.desc()))).scalars()
    return {b.channel_id: b for b in rows}  # раньше начинается — та и осталась


async def _finished_visits(db: AsyncSession, person_ids: set[str], since: datetime) -> dict[tuple[str, str], datetime]:
    """(человек, Комната) → когда он последний раз туда входил, если уже вышел."""
    if not person_ids:
        return {}
    rows = await db.execute(select(RoomVisit.person_id, RoomVisit.channel_id, RoomVisit.joined_at).where(
        RoomVisit.person_id.in_(person_ids), RoomVisit.joined_at >= since, RoomVisit.left_at.is_not(None),
    ).order_by(RoomVisit.joined_at))
    return {(person_id, channel_id): joined for person_id, channel_id, joined in rows.all()}


async def queue(db: AsyncSession, star_id: str) -> list[Waiting]:
    """Кто ждёт — в том порядке, в каком пришли."""
    at = now()
    rows = (await db.execute(
        select(StarQueueEntry, StarPersonDevice, StarPerson, StarChannel)
        .join(StarPersonDevice, StarPersonDevice.id == StarQueueEntry.device_id)
        .outerjoin(StarPerson, StarPerson.id == StarPersonDevice.person_id)
        .outerjoin(StarChannel, StarChannel.id == StarQueueEntry.channel_id)
        .where(StarQueueEntry.star_id == star_id, StarQueueEntry.seen_at > at - SEEN_FOR)
        .order_by(StarQueueEntry.created_at, StarQueueEntry.id)
    )).all()
    if not rows:
        return []
    own = set((await db.execute(select(StarRoomAccess.person_id, StarRoomAccess.channel_id).where(
        PERMANENT, StarRoomAccess.star_id == star_id))).tuples().all())
    booked = await bookings_now(db, star_id, at)
    been = await _finished_visits(db, {p.id for _, _, p, _ in rows if p}, at - timedelta(hours=12))
    out = []
    for entry, device, person, room in rows:
        if not person or not room:
            out.append(Waiting(entry, device, person, None, False, "early", None))
            continue
        known = (person.id, room.id) in own
        booking = booked.get(room.id)
        visited = been.get((person.id, room.id))
        if known and booking and (visited is None or visited < booking.starts_at - EARLY):
            reason = "schedule"
        elif visited and teacher_inside(room.id):
            reason = "returning"
        else:
            reason = "again" if visited else "early"
        out.append(Waiting(entry, device, person, room, known, reason, booking))
    return out


def pick_next(waiting: list[Waiting], here: str | None) -> Waiting | None:
    """Кого зовёт «Следующий»: сначала по графику (чья бронь раньше), потом остальных своих."""
    ready = [w for w in waiting if w.known and w.room.id != here]
    planned = [w for w in ready if w.reason == "schedule"]
    return min(planned, key=lambda w: w.booking.starts_at) if planned else ready[0] if ready else None


async def admit(db: AsyncSession, entry: StarQueueEntry, device: StarPersonDevice) -> None:
    """Впустить: страница узнает об этом и подключится сама."""
    device.meeting_channel_id = entry.channel_id
    await db.delete(entry)


async def enter_room(db: AsyncSession, star_id: str, channel_id: str) -> None:
    """Учитель идёт в Комнату: прочие встречи кончаются, ждущие её свои — внутрь. Коммитит."""
    for other in meeting_rooms(star_id) - {channel_id}:
        await end_meeting(db, star_id, other)
    # Впущенные на другую встречу, но ещё не подключившиеся, — тоже закончили.
    left = list((await db.execute(select(StarPersonDevice.meeting_channel_id).where(
        StarPersonDevice.star_id == star_id, StarPersonDevice.meeting_channel_id.is_not(None),
        StarPersonDevice.meeting_channel_id != channel_id).distinct())).scalars())
    for other in left:
        await end_meeting(db, star_id, other)
    for w in await queue(db, star_id):
        if w.known and w.room.id == channel_id:
            await admit(db, w.entry, w.device)
    await db.commit()


async def close_once(db: AsyncSession, channel_id: str) -> None:
    await db.execute(update(StarRoomAccess).where(
        StarRoomAccess.channel_id == channel_id, StarRoomAccess.once.is_(True), StarRoomAccess.until.is_(None),
    ).values(until=now()))


async def end_meeting(db: AsyncSession, star_id: str, channel_id: str) -> None:
    """Встреча кончилась: разовый доступ закрыт, все, кроме учителя, вышли. Коммитит."""
    await close_once(db, channel_id)
    await db.execute(update(StarPersonDevice).where(StarPersonDevice.meeting_channel_id == channel_id)
                     .values(meeting_channel_id=None))
    await db.commit()
    for p in voice.participants(channel_id):
        if voice.is_guest(p.user_id):
            await voice.remove_from_planet(star_id, channel_id, p.user_id)


async def turn_out(db: AsyncSession, star_id: str, device_ids: list[str], channel_id: str | None = None) -> None:
    """Убрать устройства из Очереди и вывести из Комнат (channel_id — только из этой). Коммитит."""
    if not device_ids:
        return
    query = delete(StarQueueEntry).where(StarQueueEntry.device_id.in_(device_ids))
    leave = update(StarPersonDevice).where(StarPersonDevice.id.in_(device_ids))
    if channel_id:
        query = query.where(StarQueueEntry.channel_id == channel_id)
        leave = leave.where(StarPersonDevice.meeting_channel_id == channel_id)
    await db.execute(query)
    await db.execute(leave.values(meeting_channel_id=None))
    await db.commit()
    for device_id in device_ids:
        for room in voice.channels_with_user(star_id, identity(device_id)):
            if channel_id in (None, room):
                await voice.remove_from_planet(star_id, room, identity(device_id))


# --- Голос: вызывает app/core/voice.py ------------------------------------------------------


async def person_id_of(db: AsyncSession, participant: str) -> str | None:
    device_id = device_of(participant)
    if not device_id:
        return None
    return (await db.execute(
        select(StarPersonDevice.person_id).where(StarPersonDevice.id == device_id))).scalar_one_or_none()


async def may_stay(db: AsyncSession, channel_id: str, participant: str) -> bool:
    """Подключился к Комнате: его и правда впустили? Прежним токеном на чужую встречу не вернуться."""
    device = await db.get(StarPersonDevice, device_of(participant) or "")
    if not device or not device.person_id:
        return False
    if device.meeting_channel_id == channel_id:
        return True
    if not await enters_at_once(db, device.person_id, channel_id):
        return False
    device.meeting_channel_id = channel_id
    await db.commit()
    return True


async def on_joined(db: AsyncSession, star_id: str, channel_id: str, participant: str) -> None:
    star = await lock(db, star_id)
    if not star or star.kind != KIND:
        await db.rollback()
        return
    device_id = device_of(participant)
    if device_id:
        await db.execute(delete(StarQueueEntry).where(StarQueueEntry.device_id == device_id))
        await db.commit()
    elif not voice.is_guest(participant):
        # Учитель вошёл — хоть кнопкой «Следующий», хоть обычной «Войти в Комнату».
        await enter_room(db, star_id, channel_id)
    await changed(db, star_id)


async def on_left(db: AsyncSession, star_id: str, channel_id: str, participant: str | None) -> None:
    star = await db.get(Star, star_id)
    if not star or star.kind != KIND:
        return
    device_id = device_of(participant)
    if device_id:
        await db.execute(update(StarPersonDevice).where(
            StarPersonDevice.id == device_id, StarPersonDevice.meeting_channel_id == channel_id,
        ).values(meeting_channel_id=None))
    if not voice.participants(channel_id):
        # Никого не осталось — разовая встреча кончилась, даже если учитель не нажал «Закончить».
        await close_once(db, channel_id)
    await db.commit()
    await changed(db, star_id)


async def forget_strays(db: AsyncSession, star_id: str) -> None:
    """Кто остался без единой Комнаты, того в Звезде больше нет: его устройства забываем."""
    await db.execute(delete(StarPerson).where(
        StarPerson.star_id == star_id, StarPerson.id.not_in(select(StarRoomAccess.person_id))))
    await db.commit()
    await changed(db, star_id)


async def sweep(db: AsyncSession) -> int:
    """Планировщик: закрывшие страницу уходят из Очереди, чужие устройства забываются через сутки."""
    at = now()
    gone = await db.execute(delete(StarQueueEntry).where(StarQueueEntry.seen_at < at - FORGET_AFTER))
    waiting = select(StarQueueEntry.device_id)
    await db.execute(delete(StarPersonDevice).where(
        StarPersonDevice.person_id.is_(None), StarPersonDevice.created_at < at - timedelta(days=1),
        StarPersonDevice.id.not_in(waiting)))
    await db.commit()
    return gone.rowcount


async def person_of_account(db: AsyncSession, star_id: str, user_id: str) -> str | None:
    """Чей это аккаунт. С него приходят двое (семья) — не гадаем: решит учитель."""
    people = set((await db.execute(select(StarPersonDevice.person_id).where(
        StarPersonDevice.star_id == star_id, StarPersonDevice.user_id == user_id,
        StarPersonDevice.person_id.is_not(None)))).scalars())
    return people.pop() if len(people) == 1 else None


def same_key(device: StarPersonDevice, key: str) -> bool:
    return hmac.compare_digest(device.key_hash, key_hash(key))
