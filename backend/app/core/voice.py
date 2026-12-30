"""Кто сейчас на какой Планете.

Источник правды — LiveKit: его вебхуки (participant_joined / participant_left / room_finished)
обновляют реестр, а при старте бэкенда реестр сверяется с LiveKit.
Реестр общий для копий backend (app/core/cluster.py): читается из памяти без await, а меняется
только через _planets.edit() — под блокировкой Планеты, с рассылкой правки другим копиям.

Показ экрана: на игровой Планете его ведёт не больше одного человека, в Комнате рабочей Звезды —
до двух одновременно. Токен разрешает публиковать только микрофон; право на экран бэкенд выдаёт
через UpdateParticipant тому, кто занял слот, и отзывает, когда показ закончен (сам, модератором
или ушёл с Планеты).

Время активности: Планета «идёт» с входа первого человека в пустую комнату до выхода последнего.
Начало пишем и в метаданные комнаты LiveKit — после перезапуска бэкенда счётчик не сбрасывается.

Главный в комнате: первый вошедший в пустую Планету. Ушёл — главным становится тот, кто
внутри дольше всех; главный может передать звание другому присутствующему. Права главного
действуют в комнатах «По приглашениям» (впускать, звать) — см. app/api/doors.py.
"""

from __future__ import annotations

import json
import logging
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone

from sqlalchemy import select

from app.core import cluster, doors, floors, livekit, room_visits
from app.core import stars as roles
from app.core.database import AsyncSessionLocal
from app.models.star import Star, StarChannel, StarMember
from app.ws.hub import manager

logger = logging.getLogger(__name__)

ROOM_PREFIX = "planet-"
# Гости по ссылке (без аккаунта): identity = guest-<id ссылки>-<случайное>.
GUEST_PREFIX = "guest-"


def is_guest(identity: str | None) -> bool:
    return bool(identity) and identity.startswith(GUEST_PREFIX)

# Подменяется в тестах, чтобы работать с тестовой схемой БД.
session_factory = AsyncSessionLocal


def room_name(channel_id: str) -> str:
    return ROOM_PREFIX + channel_id


def channel_from_room(name: str | None) -> str | None:
    if not name or not name.startswith(ROOM_PREFIX):
        return None
    return name[len(ROOM_PREFIX) :] or None


@dataclass
class VoiceParticipant:
    user_id: str
    joined_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc))
    # Модератор выключил микрофон (участник не может включить его сам).
    server_muted: bool = False
    # Занял слот показа экрана на этой Планете.
    screen_sharing: bool = False
    # sid опубликованного трека экрана (из вебхука): по нему узнаём, что показ закончился.
    screen_track_sid: str | None = None
    # Занял место камеры (их в комнате не больше MAX_CAMERAS); по умолчанию камера выключена.
    camera: bool = False
    camera_track_sid: str | None = None
    # Модератор выключил камеру: включить её снова человек не может, пока не разрешат.
    camera_blocked: bool = False
    # Ведёт запись встречи (app/core/recordings.py): все в комнате видят «Идёт запись».
    recording: bool = False
    # С какого момента идёт запись: все видят, сколько она уже длится.
    recording_since: datetime | None = None
    # Запись на паузе с этого момента; сколько миллисекунд она стояла на паузе раньше (время записи без пауз).
    recording_paused_at: datetime | None = None
    recording_paused_ms: int = 0
    # Имя гостя по ссылке (у участников Звезды имя берут из списка участников).
    guest_name: str | None = None
    # Имя в Звезде и фото из токена: по ним посетителя по ссылке видят участники, а он — их.
    name: str | None = None
    avatar_url: str | None = None
    # Открыл гостевую ссылку под своим аккаунтом, не будучи участником Звезды.
    visitor: bool = False

    def out(self) -> dict:
        return {
            "user_id": self.user_id,
            "joined_at": self.joined_at.isoformat(),
            "server_muted": self.server_muted,
            "screen_sharing": self.screen_sharing,
            "camera": self.camera,
            "camera_blocked": self.camera_blocked,
            "recording": self.recording,
            "recording_since": self.recording_since.isoformat() if self.recording_since else None,
            "recording_paused_at": self.recording_paused_at.isoformat() if self.recording_paused_at else None,
            "recording_paused_ms": self.recording_paused_ms,
            "guest_name": self.guest_name,
            "name": self.name,
            "avatar_url": self.avatar_url,
            "visitor": self.visitor,
        }

    def publish_sources(self, listen_only: bool = False) -> list[str]:
        sources = [] if self.server_muted or listen_only else [livekit.SOURCE_MICROPHONE]
        if self.screen_sharing:
            sources += [livekit.SOURCE_SCREEN_SHARE, livekit.SOURCE_SCREEN_SHARE_AUDIO]
        # Камера — как голос: в «Только слушать» её нет.
        if self.camera and not self.camera_blocked and not listen_only:
            sources.append(livekit.SOURCE_CAMERA)
        return sources


# Сколько человек одновременно показывают экран: рабочая Комната — двое, игровая Планета — один.
MAX_SCREENS = 2


def screen_limit(star_kind: str) -> int:
    return 1 if star_kind == "gaming" else MAX_SCREENS


# Сколько камер одновременно в одной комнате: каждая уходит всем остальным (до 25 человек),
# а сервер один — сетка 3×3.
MAX_CAMERAS = 9


class CameraBusy(Exception):
    """Все места камер в комнате заняты."""


class CameraBlocked(Exception):
    """Камеру выключил модератор, либо комната в режиме «Только слушать»."""


class ScreenBusy(Exception):
    """Все слоты показа экрана на этой Планете заняты."""

    def __init__(self, user_ids: list[str]):
        super().__init__(*user_ids)
        self.user_ids = user_ids


@dataclass
class Planet:
    star_id: str
    # «Только слушать»: микрофоны запрещены всем.
    listen_only: bool = False
    participants: dict[str, VoiceParticipant] = field(default_factory=dict)
    host_id: str | None = None
    # Когда в пустую Планету вошёл первый человек.
    active_since: datetime = field(default_factory=lambda: datetime.now(timezone.utc))
    # Кто сам выключил микрофон и кто — звук собеседников: об этом говорят их приложения (set_quiet).
    # Хранится у Планеты, а не у участника: при выкладке по очереди прежняя копия backend не прочла бы
    # участника с незнакомым полем.
    mic_off: set[str] = field(default_factory=set)
    sound_off: set[str] = field(default_factory=set)
    # Кто поднял руку (set_hand). Хранится здесь по той же причине.
    hands: set[str] = field(default_factory=set)


_DATES = ("joined_at", "recording_since", "recording_paused_at")


def _dump_planet(planet: Planet) -> dict:
    return {
        "star_id": planet.star_id,
        "listen_only": planet.listen_only,
        "host_id": planet.host_id,
        "active_since": planet.active_since.isoformat(),
        "mic_off": sorted(planet.mic_off),
        "sound_off": sorted(planet.sound_off),
        "hands": sorted(planet.hands),
        "participants": {
            uid: {k: (v.isoformat() if k in _DATES and v else v) for k, v in asdict(p).items()}
            for uid, p in planet.participants.items()
        },
    }


def _load_planet(data: dict) -> Planet:
    people = {}
    for uid, raw in (data.get("participants") or {}).items():
        raw = {k: (datetime.fromisoformat(v) if k in _DATES and v else v) for k, v in raw.items()}
        people[uid] = VoiceParticipant(**raw)
    return Planet(
        star_id=data["star_id"],
        listen_only=bool(data.get("listen_only")),
        participants=people,
        host_id=data.get("host_id"),
        active_since=datetime.fromisoformat(data["active_since"]),
        mic_off=set(data.get("mic_off") or ()),
        sound_off=set(data.get("sound_off") or ()),
        hands=set(data.get("hands") or ()),
    )


# channel_id -> Planet (общее для копий backend)
_planets: cluster.Replicated[Planet] = cluster.Replicated("planets", dump=_dump_planet, load=_load_planet)
# Реестр сверен с LiveKit после запуска: до этого сверять с ним историю посещений нельзя.
restored = False


def present() -> dict[tuple[str, str], tuple[str, VoiceParticipant]]:
    """Все, кто сейчас в комнатах: {(channel_id, identity): (star_id, участник)}."""
    return {
        (channel_id, identity): (planet.star_id, person)
        for channel_id, planet in _planets.items()
        for identity, person in planet.participants.items()
    }


async def _visit_opened(star_id: str, channel_id: str, identity: str) -> None:
    person = _participant(channel_id, identity)
    async with session_factory() as db:
        await room_visits.opened(
            db, star_id=star_id, channel_id=channel_id, identity=identity,
            user_id=None if is_guest(identity) else identity,
            guest_name=person.guest_name if person else None, visitor=bool(person and person.visitor),
            at=person.joined_at if person else None,
        )


async def _visit_closed(channel_id: str, identity: str | None, reason: str, detail: str | None = None) -> None:
    async with session_factory() as db:
        await room_visits.closed(db, channel_id, identity, reason, detail)


def participants(channel_id: str) -> list[VoiceParticipant]:
    planet = _planets.get(channel_id)
    if not planet:
        return []
    return sorted(planet.participants.values(), key=lambda p: p.joined_at)


def host(channel_id: str) -> str | None:
    planet = _planets.get(channel_id)
    return planet.host_id if planet else None


def presence(channel_id: str) -> list[dict]:
    planet = _planets.get(channel_id)
    if not planet:
        return []
    return [
        {
            **p.out(),
            "is_host": p.user_id == planet.host_id,
            "mic_off": p.user_id in planet.mic_off,
            "sound_off": p.user_id in planet.sound_off,
            "hand": p.user_id in planet.hands,
        }
        for p in participants(channel_id)
    ]


def star_presence(star_id: str) -> dict[str, list[dict]]:
    return {
        channel_id: presence(channel_id)
        for channel_id, planet in _planets.items()
        if planet.star_id == star_id and planet.participants
    }


# «Скрывать, кто в комнате»: тем, кому людей не показываем, вместо них — обезличенные места.
HIDDEN_PREFIX = "hidden-"
_CLOSED_DOORS = ("invite", "personal", "gathering")


def hides_people(channel: StarChannel, star_kind: str) -> bool:
    """Настройка действует только в рабочих комнатах со стуком (не в зале ожидания)."""
    return (
        bool(channel.hide_people)
        and star_kind == "work"
        and channel.kind == "planet"
        and channel.room_kind != "lobby"
        and channel.access in _CLOSED_DOORS
    )


def sees_people(channel: StarChannel, role: str | None, user_id: str) -> bool:
    """Кто видит людей в скрытой комнате: владелец, админы, модераторы, хозяин кабинета и те, кто внутри."""
    planet = _planets.get(channel.id)
    return (
        roles.is_staff(role or "")
        or user_id == channel.cabinet_owner_id
        or bool(planet and user_id in planet.participants)
    )


def masked_presence(channel_id: str) -> list[dict]:
    """Сколько человек в комнате — без имён, фото, ролей и того, кто что делает."""
    since = active_since(channel_id) or datetime.now(timezone.utc)
    return [
        {
            "user_id": f"{HIDDEN_PREFIX}{n}", "joined_at": since.isoformat(), "server_muted": False,
            "screen_sharing": False, "camera": False, "camera_blocked": False, "recording": False,
            "recording_since": None, "guest_name": None, "name": None, "avatar_url": None,
            "visitor": False, "is_host": False, "mic_off": False, "sound_off": False, "hand": False,
            "hidden": True,
        }
        for n in range(1, len(participants(channel_id)) + 1)
    ]


def presence_for(channel: StarChannel, star_kind: str, role: str | None, user_id: str) -> list[dict]:
    if hides_people(channel, star_kind) and not sees_people(channel, role, user_id):
        return masked_presence(channel.id)
    return presence(channel.id)


def active_since(channel_id: str) -> datetime | None:
    planet = _planets.get(channel_id)
    return planet.active_since if planet else None


def star_active_since(star_id: str) -> dict[str, str]:
    """channel_id -> когда на Планете появился первый из тех, кто там сейчас (без перерыва)."""
    return {
        channel_id: planet.active_since.isoformat()
        for channel_id, planet in _planets.items()
        if planet.star_id == star_id and planet.participants
    }


def channels_with_user(star_id: str, user_id: str) -> list[str]:
    return [
        channel_id
        for channel_id, planet in _planets.items()
        if planet.star_id == star_id and user_id in planet.participants
    ]


async def broadcast(star_id: str, channel_id: str) -> None:
    async with session_factory() as db:
        member_roles: dict[str, str] = dict(
            (await db.execute(select(StarMember.user_id, StarMember.role).where(StarMember.star_id == star_id))).all()
        )
        member_ids = list(member_roles)
        # Кто сидит в комнате закрытого этажа, видят только те, у кого к нему есть доступ
        # (и посетители по гостевой ссылке в эту комнату).
        audience = await floors.room_audience(db, channel_id)
        if audience is not None:
            member_ids = list(audience)
        channel = await db.get(StarChannel, channel_id)
        star = await db.get(Star, star_id)

    def event(people: list[dict]) -> dict:
        return {
            "type": "star_voice",
            "star_id": star_id,
            "channel_id": channel_id,
            "participants": people,
            "active_since": since.isoformat() if (since := active_since(channel_id)) else None,
        }

    if channel and star and hides_people(channel, star.kind):
        seeing = [uid for uid in member_ids if sees_people(channel, member_roles.get(uid), uid)]
        others = [uid for uid in member_ids if uid not in set(seeing)]
        await manager.broadcast_to_users(seeing, event(presence(channel_id)))
        if others:
            await manager.broadcast_to_users(others, event(masked_presence(channel_id)))
        return
    await manager.broadcast_to_users(member_ids, event(presence(channel_id)))


def _metadata(raw) -> dict:
    if isinstance(raw, dict):
        return raw
    try:
        value = json.loads(raw or "{}")
    except (TypeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _add_to(
    planet: Planet | None, star_id: str, user_id: str, listen_only: bool = False, name: str | None = None, metadata=None
) -> Planet:
    planet = planet or Planet(star_id=star_id, listen_only=listen_only)
    participant = planet.participants.setdefault(user_id, VoiceParticipant(user_id=user_id))
    if is_guest(user_id):
        participant.guest_name = (name or "Гость")[:60]
        return planet
    meta = _metadata(metadata)
    participant.name = (name or "")[:80] or None
    avatar = meta.get("avatar_url")
    participant.avatar_url = avatar if isinstance(avatar, str) else None
    participant.visitor = meta.get("visitor") is True
    # Главным может быть только участник Звезды — не гость и не посетитель по ссылке.
    if not participant.visitor and planet.host_id not in planet.participants:
        planet.host_id = user_id
    return planet


def _remove_from(planet: Planet, user_id: str) -> bool:
    if user_id not in planet.participants:
        return False
    del planet.participants[user_id]
    planet.mic_off.discard(user_id)
    planet.sound_off.discard(user_id)
    planet.hands.discard(user_id)
    if planet.participants and planet.host_id == user_id:
        members = sorted(
            (p for p in planet.participants.values() if not is_guest(p.user_id) and not p.visitor),
            key=lambda p: p.joined_at,
        )
        planet.host_id = members[0].user_id if members else None
    return True


def _add(
    star_id: str, channel_id: str, user_id: str, listen_only: bool = False, name: str | None = None, metadata=None
) -> None:
    """Только в памяти этой копии (тесты); бэкенд меняет реестр через _join."""
    _planets.local[channel_id] = _add_to(_planets.get(channel_id), star_id, user_id, listen_only, name, metadata)


def _remove(channel_id: str, user_id: str) -> bool:
    """Только в памяти этой копии (тесты); бэкенд меняет реестр через _leave."""
    planet = _planets.get(channel_id)
    if not planet or not _remove_from(planet, user_id):
        return False
    if not planet.participants:
        _planets.local.pop(channel_id, None)
    return True


async def _join(
    star_id: str, channel_id: str, user_id: str, listen_only: bool = False, name: str | None = None, metadata=None
) -> bool:
    """Вошёл в комнату. True — комната была пустой (с него началась активность)."""
    async with _planets.edit(channel_id) as box:
        started = box.value is None or not box.value.participants
        box.value = _add_to(box.value, star_id, user_id, listen_only, name, metadata)
    return started


async def _leave(channel_id: str, user_id: str) -> bool:
    async with _planets.edit(channel_id) as box:
        planet = box.value
        if not planet or not _remove_from(planet, user_id):
            box.keep()
            return False
        if not planet.participants:
            box.value = None
    return True


async def set_host(star_id: str, channel_id: str, user_id: str) -> bool:
    """Передать звание главного другому присутствующему (не гостю)."""
    async with _planets.edit(channel_id) as box:
        planet = box.value
        if not planet or user_id not in planet.participants or is_guest(user_id) or planet.participants[user_id].visitor:
            box.keep()
            return False
        planet.host_id = user_id
    await broadcast(star_id, channel_id)
    return True


async def _let_in(channel_id: str, identity: str) -> bool:
    """Человека из «Путеводной» впускает учитель: подключился без этого (старым токеном) — выводим."""
    from app.core import guide

    if not guide.device_of(identity):
        return True
    async with session_factory() as db:
        if await guide.may_stay(db, channel_id, identity):
            return True
    if livekit.configured():
        try:
            await livekit.room_service.remove_participant(room_name(channel_id), identity)
        except livekit.LiveKitError as exc:
            logger.warning("turn out %s from %s failed: %s", identity, channel_id, exc)
    return False


async def _after_join(star_id: str, channel_id: str, identity: str) -> None:
    from app.core import guide

    try:
        async with session_factory() as db:
            await guide.on_joined(db, star_id, channel_id, identity)
    except Exception:  # noqa: BLE001 — Очередь не должна ломать голос
        logger.exception("guide: join of %s to %s failed", identity, channel_id)


async def _after_leave(star_id: str, channel_id: str, user_id: str | None) -> None:
    """Зал ожидания, стуки и новый главный (импорт здесь: иначе цикл модулей)."""
    from app.api.doors import on_participant_left
    from app.core import guide, recordings

    async with session_factory() as db:
        await on_participant_left(db, star_id, channel_id, user_id)
        await guide.on_left(db, star_id, channel_id, user_id)
        # Включивший запись вышел — запись завершается тем, что успело прийти.
        await recordings.on_participant_left(db, channel_id, user_id)


async def _publish_departure(star_id: str, channel_id: str, user_id: str) -> None:
    participant = _participant(channel_id, user_id)
    recording = bool(participant and participant.recording)
    planet = _planets.get(channel_id)
    hand = bool(planet and user_id in planet.hands)
    if not await _leave(channel_id, user_id):
        return
    if hand:
        await _remember_start(channel_id)  # вернётся — у гостей рука уже опущена
    if recording:
        # У остальных индикатор исчезнет только после остановки захвата.
        await _after_leave(star_id, channel_id, user_id)
    await broadcast(star_id, channel_id)
    if not recording:
        await _after_leave(star_id, channel_id, user_id)


def _participant(channel_id: str, user_id: str) -> VoiceParticipant | None:
    planet = _planets.get(channel_id)
    return planet.participants.get(user_id) if planet else None


def screen_sharers(channel_id: str) -> list[VoiceParticipant]:
    """Кто сейчас показывает экран — в порядке входа в комнату."""
    return [p for p in participants(channel_id) if p.screen_sharing]


def is_screen_sharer(channel_id: str, user_id: str | None) -> bool:
    return any(p.user_id == user_id for p in screen_sharers(channel_id))


async def set_recording(star_id: str, channel_id: str, user_id: str, on: bool) -> bool:
    """«Идёт запись» у этого человека в комнате. False — его нет внутри или ничего не поменялось."""
    missing = False
    async with _planets.edit(channel_id) as box:
        participant = box.value.participants.get(user_id) if box.value else None
        if not participant or participant.recording == on:
            box.keep()
            missing = not participant
            changed = False
        else:
            participant.recording = on
            participant.recording_since = datetime.now(timezone.utc) if on else None
            participant.recording_paused_at, participant.recording_paused_ms = None, 0
            changed = True
    if not changed:
        if missing and not on:
            await _remember_start(channel_id)  # включивший уже вышел — снять отметку у гостей
        return False
    await broadcast(star_id, channel_id)
    await _remember_start(channel_id)
    return True


async def set_recording_pause(star_id: str, channel_id: str, user_id: str, since: datetime | None,
                              paused_at: datetime | None, paused_ms: int) -> None:
    """Запись этого человека на паузе (paused_at) или снова пишется: все в комнате видят «Запись на паузе»,
    а время записи не идёт. since — начало записи (после перезапуска бэкенда — из базы)."""
    async with _planets.edit(channel_id) as box:
        participant = box.value.participants.get(user_id) if box.value else None
        if not participant or not participant.recording:
            box.keep()
            return
        before = (participant.recording_since, participant.recording_paused_at, participant.recording_paused_ms)
        if since is not None:
            participant.recording_since = since
        participant.recording_paused_at, participant.recording_paused_ms = paused_at, paused_ms
        if (participant.recording_since, paused_at, paused_ms) == before:
            box.keep()
            return
    await broadcast(star_id, channel_id)
    await _remember_start(channel_id)


def cameras(channel_id: str) -> list[VoiceParticipant]:
    """У кого сейчас включена камера."""
    return [p for p in participants(channel_id) if p.camera]


async def _apply_permissions(channel_id: str, participant: VoiceParticipant) -> None:
    planet = _planets.get(channel_id)
    await livekit.room_service.update_publish_sources(
        room_name(channel_id),
        participant.user_id,
        participant.publish_sources(listen_only=bool(planet and planet.listen_only)),
    )


async def set_listen_only(star_id: str, channel_id: str, listen_only: bool) -> None:
    """Режим Планеты поменяли — права на микрофон у всех, кто внутри, меняются сразу."""
    async with _planets.edit(channel_id) as box:
        planet = box.value
        if not planet:
            box.keep()
            return
        planet.listen_only = listen_only
        had_cameras = any(p.camera for p in planet.participants.values())
        if listen_only:
            for participant in planet.participants.values():
                # Камеры гаснут вместе с микрофонами; место освобождаем.
                participant.camera = False
                participant.camera_track_sid = None
        people = list(planet.participants.values())
    for participant in people:
        try:
            await _apply_permissions(channel_id, participant)
        except livekit.LiveKitError as exc:
            logger.warning("listen-only %s on %s failed: %s", participant.user_id, channel_id, exc)
    if listen_only and had_cameras:
        await broadcast(star_id, channel_id)


async def set_server_muted(star_id: str, channel_id: str, user_id: str, muted: bool) -> bool:
    """Модератор выключил или вернул микрофон. Показ экрана это не трогает."""
    async with _planets.edit(channel_id) as box:
        participant = box.value.participants.get(user_id) if box.value else None
        if not participant:
            box.keep()
            return False
        previous = participant.server_muted
        participant.server_muted = muted
        try:
            await _apply_permissions(channel_id, participant)
        except livekit.LiveKitError:
            participant.server_muted = previous
            raise
    await broadcast(star_id, channel_id)
    return True


async def set_quiet(star_id: str, channel_id: str, user_id: str, mic_off: bool, sound_off: bool) -> bool:
    """Человек сам выключил или включил микрофон и звук собеседников. LiveKit вебхуков об этом не шлёт,
    поэтому сообщает приложение. False — его нет в комнате или ничего не поменялось."""
    async with _planets.edit(channel_id) as box:
        planet = box.value
        if (
            not planet
            or user_id not in planet.participants
            or (user_id in planet.mic_off, user_id in planet.sound_off) == (mic_off, sound_off)
        ):
            box.keep()
            return False
        for people, on in ((planet.mic_off, mic_off), (planet.sound_off, sound_off)):
            if on:
                people.add(user_id)
            else:
                people.discard(user_id)
    await broadcast(star_id, channel_id)
    return True


async def set_hand(star_id: str, channel_id: str, user_id: str, up: bool) -> bool:
    """Поднять или опустить руку. False — человека нет в комнате или ничего не поменялось."""
    async with _planets.edit(channel_id) as box:
        planet = box.value
        if not planet or user_id not in planet.participants or (user_id in planet.hands) == up:
            box.keep()
            return False
        if up:
            planet.hands.add(user_id)
        else:
            planet.hands.discard(user_id)
    await broadcast(star_id, channel_id)
    await _remember_start(channel_id)  # руки видят и гости
    return True


async def start_screen(star_id: str, channel_id: str, user_id: str, limit: int = 1) -> bool:
    """Занять слот показа экрана. False — участника нет на Планете; ScreenBusy — слоты заняты."""
    async with _planets.edit(channel_id) as box:
        participant = box.value.participants.get(user_id) if box.value else None
        if not participant:
            box.keep()
            return False
        if participant.screen_sharing:
            box.keep()
            return True
        current = screen_sharers(channel_id)
        if len(current) >= limit:
            raise ScreenBusy([p.user_id for p in current])
        # Слот занят под блокировкой Планеты: два одновременных запроса не пройдут оба.
        participant.screen_sharing = True
        participant.screen_track_sid = None
        try:
            await _apply_permissions(channel_id, participant)
        except livekit.LiveKitError:
            participant.screen_sharing = False
            raise
    await broadcast(star_id, channel_id)
    return True


async def stop_screen(star_id: str, channel_id: str, user_id: str) -> bool:
    """Закончить показ: отзываем право — LiveKit сам снимает трек экрана у всех."""
    async with _planets.edit(channel_id) as box:
        participant = box.value.participants.get(user_id) if box.value else None
        if not participant or not participant.screen_sharing:
            box.keep()
            return False
        participant.screen_sharing = False
        participant.screen_track_sid = None
        try:
            await _apply_permissions(channel_id, participant)
        except livekit.LiveKitError as exc:
            # Клиенты всё равно показывают только того, у кого есть слот; ушедший трек
            # освободится вместе с участником.
            logger.warning("revoke screen of %s on %s failed: %s", user_id, channel_id, exc)
    await broadcast(star_id, channel_id)
    return True


async def start_camera(star_id: str, channel_id: str, user_id: str) -> bool:
    """Занять место камеры. False — человека нет в комнате; CameraBusy — мест нет."""
    async with _planets.edit(channel_id) as box:
        planet = box.value
        participant = planet.participants.get(user_id) if planet else None
        if not participant:
            box.keep()
            return False
        if participant.camera_blocked or planet.listen_only:
            raise CameraBlocked()
        if participant.camera:
            box.keep()
            return True
        if len(cameras(channel_id)) >= MAX_CAMERAS:
            raise CameraBusy()
        # Место занято под блокировкой Планеты: два одновременных запроса не пройдут оба.
        participant.camera = True
        participant.camera_track_sid = None
        try:
            await _apply_permissions(channel_id, participant)
        except livekit.LiveKitError:
            participant.camera = False
            raise
    await broadcast(star_id, channel_id)
    return True


async def stop_camera(star_id: str, channel_id: str, user_id: str) -> bool:
    """Выключить камеру: отзываем право — LiveKit сам снимает трек у всех."""
    async with _planets.edit(channel_id) as box:
        participant = box.value.participants.get(user_id) if box.value else None
        if not participant or not participant.camera:
            box.keep()
            return False
        participant.camera = False
        participant.camera_track_sid = None
        try:
            await _apply_permissions(channel_id, participant)
        except livekit.LiveKitError as exc:
            logger.warning("revoke camera of %s on %s failed: %s", user_id, channel_id, exc)
    await broadcast(star_id, channel_id)
    return True


async def set_camera_blocked(star_id: str, channel_id: str, user_id: str, blocked: bool) -> bool:
    """Модератор выключил камеру и не даёт включить её снова — или разрешил."""
    async with _planets.edit(channel_id) as box:
        participant = box.value.participants.get(user_id) if box.value else None
        if not participant:
            box.keep()
            return False
        previous = (participant.camera_blocked, participant.camera, participant.camera_track_sid)
        participant.camera_blocked = blocked
        if blocked:
            participant.camera = False
            participant.camera_track_sid = None
        try:
            await _apply_permissions(channel_id, participant)
        except livekit.LiveKitError:
            participant.camera_blocked, participant.camera, participant.camera_track_sid = previous
            raise
    await broadcast(star_id, channel_id)
    return True


async def _track_sid(channel_id: str, identity: str, attr: str, flag: str, kind: str, sid) -> bool:
    """Запомнить sid опубликованного трека; True — трек снят с публикации (нужно освободить место)."""
    async with _planets.edit(channel_id) as box:
        participant = box.value.participants.get(identity) if box.value else None
        if not participant or not getattr(participant, flag):
            box.keep()
            return False
        if kind == "track_published":
            setattr(participant, attr, sid)
            return False
        box.keep()
        return bool(sid) and sid == getattr(participant, attr)


async def _on_track(kind: str, channel_id: str, identity: str, track: dict) -> None:
    source = livekit.track_source(track.get("source"))
    planet = _planets.get(channel_id)
    if not planet:
        return
    sid = track.get("sid")
    if source == livekit.SOURCE_CAMERA:
        if await _track_sid(channel_id, identity, "camera_track_sid", "camera", kind, sid):
            # Камеру сняли с публикации, а клиент не успел сказать бэкенду (закрыли вкладку и т.п.).
            await stop_camera(planet.star_id, channel_id, identity)
    elif source == livekit.SOURCE_SCREEN_SHARE:
        if await _track_sid(channel_id, identity, "screen_track_sid", "screen_sharing", kind, sid):
            # Нажали «Остановить показ» в браузере, а клиент не успел сказать бэкенду.
            await stop_screen(planet.star_id, channel_id, identity)


async def _planet_info(channel_id: str) -> tuple[str, bool] | None:
    """Звезда Планеты и режим «Только слушать»."""
    async with session_factory() as db:
        row = (
            await db.execute(
                select(StarChannel.star_id, StarChannel.listen_only).where(
                    StarChannel.id == channel_id, StarChannel.kind == "planet"
                )
            )
        ).first()
    return (row[0], bool(row[1])) if row else None


async def handle_webhook(event: dict) -> None:
    kind = event.get("event")
    channel_id = channel_from_room((event.get("room") or {}).get("name"))
    if not channel_id:
        return

    if kind == "room_finished":
        async with _planets.edit(channel_id) as box:
            planet = box.value
            if planet is None:
                box.keep()
            box.value = None
        # Комната опустела, а чей-то выход так и не пришёл.
        await _visit_closed(channel_id, None, "lost")
        if planet:
            await broadcast(planet.star_id, channel_id)
            await _after_leave(planet.star_id, channel_id, None)
        return

    identity = (event.get("participant") or {}).get("identity")
    if not identity or identity.startswith(livekit.TRACK_RECORDER_PREFIX):
        return

    if kind in ("track_published", "track_unpublished"):
        await _on_track(kind, channel_id, identity, event.get("track") or {})
    elif kind == "participant_joined":
        planet = _planets.get(channel_id)
        info = (planet.star_id, planet.listen_only) if planet else await _planet_info(channel_id)
        if not info:
            return
        star_id, listen_only = info
        participant = event.get("participant") or {}
        if not await _let_in(channel_id, identity):
            return
        started = await _join(star_id, channel_id, identity, listen_only, participant.get("name"), participant.get("metadata"))
        await doors.consume_pass(identity, channel_id)
        joined = _participant(channel_id, identity)
        if listen_only and joined:
            # Токен выдали до того, как Планету сделали «Только слушать», — забираем микрофон.
            try:
                await _apply_permissions(channel_id, joined)
            except livekit.LiveKitError as exc:
                logger.warning("listen-only %s on %s failed: %s", identity, channel_id, exc)
        await _visit_opened(star_id, channel_id, identity)
        await broadcast(star_id, channel_id)
        if started:
            await _remember_start(channel_id)
        await _after_join(star_id, channel_id, identity)
    elif kind in ("participant_left", "participant_connection_aborted"):
        reason, detail = room_visits.departure(kind, livekit.field(event.get("participant") or {}, "disconnect_reason"))
        if detail == room_visits.DUPLICATE:
            # Тот же человек подключился заново (вкладка, переподключение) — он по-прежнему в комнате.
            return
        planet = _planets.get(channel_id)
        await _visit_closed(channel_id, identity, reason, detail)
        if planet:
            await _publish_departure(planet.star_id, channel_id, identity)


async def _remember_start(channel_id: str) -> None:
    """Метаданные комнаты в LiveKit: с какого времени она активна (переживает перезапуск бэкенда)
    идёт ли запись и кто поднял руку — это видят и гости по ссылке, у которых нет присутствия Звезды."""
    planet = _planets.get(channel_id)
    if not planet:
        return
    meta: dict = {"active_since": planet.active_since.isoformat()}
    recorder = next((p for p in planet.participants.values() if p.recording), None)
    if recorder:
        # Гости видят, кто записывает (по identity находят имя участника) и сколько идёт запись.
        meta["recording"] = True
        meta["recording_by"] = recorder.user_id
        if recorder.recording_since:
            meta["recording_since"] = recorder.recording_since.isoformat()
        if recorder.recording_paused_at:
            meta["recording_paused"] = True
            meta["recording_paused_at"] = recorder.recording_paused_at.isoformat()
        if recorder.recording_paused_ms:
            meta["recording_paused_ms"] = recorder.recording_paused_ms
    if planet.hands:
        meta["hands"] = sorted(planet.hands)
    try:
        await livekit.room_service.update_room_metadata(room_name(channel_id), json.dumps(meta))
    except livekit.LiveKitError as exc:
        logger.warning("room metadata of %s failed: %s", channel_id, exc)


def _from_epoch(value) -> datetime | None:
    try:
        seconds = int(value)
    except (TypeError, ValueError):
        return None
    return datetime.fromtimestamp(seconds, timezone.utc) if seconds > 0 else None


def _restored_start(room: dict, planet: Planet) -> datetime:
    """Начало активности из метаданных комнаты; нет их — когда вошёл самый ранний из присутствующих."""
    try:
        since = datetime.fromisoformat(json.loads(room.get("metadata") or "{}")["active_since"])
        if since.tzinfo is not None:
            return since
    except (ValueError, KeyError, TypeError):
        pass
    return min((p.joined_at for p in planet.participants.values()), default=planet.active_since)


async def remove_from_planet(star_id: str, channel_id: str, user_id: str) -> None:
    """Вывести участника с Планеты (модерация)."""
    await _visit_closed(channel_id, user_id, "removed")
    if livekit.configured():
        try:
            await livekit.room_service.remove_participant(room_name(channel_id), user_id)
        except livekit.LiveKitError as exc:
            logger.warning("remove %s from %s failed: %s", user_id, channel_id, exc)
    await _publish_departure(star_id, channel_id, user_id)


async def evict_user(star_id: str, user_id: str) -> None:
    """Выгнали или заблокировали — убираем со всех Планет этой Звезды."""
    for channel_id in channels_with_user(star_id, user_id):
        await remove_from_planet(star_id, channel_id, user_id)


async def close_planet(star_id: str, channel_id: str) -> None:
    """Планету удалили — закрываем комнату для всех."""
    async with _planets.edit(channel_id) as box:
        had_people = box.value is not None
        if not had_people:
            box.keep()
        box.value = None
    await _visit_closed(channel_id, None, "room_closed")
    if livekit.configured():
        try:
            await livekit.room_service.delete_room(room_name(channel_id))
        except livekit.LiveKitError as exc:
            logger.warning("close planet %s failed: %s", channel_id, exc)
    if had_people:
        await broadcast(star_id, channel_id)


async def resync() -> None:
    """Сверить реестр с LiveKit: после перезапуска (одной копией) или запуска фоновой копии.
    Кто есть в LiveKit, а у нас нет, — добавляем; кого в LiveKit нет — убираем. Наши отметки
    (главный, запись, выключенный модератором микрофон) у оставшихся сохраняются."""
    global restored
    if not livekit.configured():
        restored = True
        return
    try:
        seen: set[str] = set()
        for room in await livekit.room_service.list_rooms():
            channel_id = channel_from_room(room.get("name"))
            if not channel_id:
                continue
            info = await _planet_info(channel_id)
            if not info:
                continue
            star_id, listen_only = info
            people = [
                p for p in await livekit.room_service.list_participants(room["name"])
                if p.get("identity") and not p["identity"].startswith(livekit.TRACK_RECORDER_PREFIX)
            ]
            async with _planets.edit(channel_id) as box:
                planet = box.value
                known = set(planet.participants) if planet else set()
                for gone in known - {p["identity"] for p in people}:
                    _remove_from(planet, gone)
                for p in people:
                    identity = p["identity"]
                    if identity in known:
                        continue
                    planet = _add_to(planet, star_id, identity, listen_only, p.get("name"), p.get("metadata"))
                    person = planet.participants[identity]
                    joined = _from_epoch(livekit.field(p, "joined_at"))
                    if joined:
                        person.joined_at = joined
                    tracks = p.get("tracks") or []
                    screen = next((tr for tr in tracks if livekit.track_source(tr.get("source")) == livekit.SOURCE_SCREEN_SHARE), None)
                    if screen and sum(x.screen_sharing for x in planet.participants.values()) < MAX_SCREENS:
                        person.screen_sharing = True
                        person.screen_track_sid = screen.get("sid")
                    camera = next((tr for tr in tracks if livekit.track_source(tr.get("source")) == livekit.SOURCE_CAMERA), None)
                    if camera and sum(x.camera for x in planet.participants.values()) < MAX_CAMERAS:
                        person.camera = True
                        person.camera_track_sid = camera.get("sid")
                if planet is None or not planet.participants:
                    box.value = None
                else:
                    if not known:
                        planet.active_since = _restored_start(room, planet)
                    box.value = planet
                    seen.add(channel_id)
        for channel_id in [c for c in _planets.keys() if c not in seen]:
            await _planets.delete(channel_id)  # комнаты уже нет в LiveKit
        logger.info("voice presence restored: %d planets", len(_planets))
        # Кто вышел, пока бэкенд не работал, — визит закрываем; кто вошёл — открываем.
        async with session_factory() as db:
            await room_visits.reconcile(db, present(), "server_restart")
        restored = True
    except Exception as exc:  # noqa: BLE001
        logger.warning("voice resync failed: %s", exc)


def reset() -> None:
    """Для тестов."""
    global restored
    _planets.clear_local()
    restored = False
