"""Голос на Планетах: вход, показ экрана, модерация, вебхуки LiveKit."""

from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel

from app.api.doors import enters_freely, is_closed
from app.api.stars import _channel, _load_membership, _load_viewer, _target_member, assert_room_access
from app.core import doors, livekit, voice, pseudonyms
from app.core import floors as floors_svc
from app.core import stars as rules
from app.core.config import settings
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.stars import Perm
from app.models.user import User
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(prefix="/stars", tags=["voice"])
webhook_router = APIRouter(tags=["voice"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]


class PlanetJoinOut(BaseModel):
    url: str
    token: str
    room: str


class VoiceMute(BaseModel):
    muted: bool


class VoiceQuiet(BaseModel):
    mic_off: bool
    sound_off: bool


class VoiceHand(BaseModel):
    up: bool


def _unavailable(detail: str = "Голосовая связь на Планетах пока не настроена на сервере") -> HTTPException:
    return HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=detail)


async def _planet(db: AsyncSession, star_id: str, channel_id: str):
    channel = await _channel(db, star_id, channel_id)
    if channel.kind != "planet":
        raise HTTPException(status_code=400, detail="Голос есть только на Планетах")
    return channel


@router.post("/{star_id}/planets/{channel_id}/join", response_model=PlanetJoinOut)
async def join_planet(star_id: str, channel_id: str, current_user: CurrentUser, db: Db):
    # Посетителю по гостевой ссылке — тоже, но только в его Комнату (проверит assert_room_access).
    star, me = await _load_viewer(db, star_id, current_user.id)
    channel = await _planet(db, star_id, channel_id)
    await assert_room_access(db, star, me, channel)
    if not livekit.configured():
        raise _unavailable()
    visitor = me.role == floors_svc.VISITOR
    # Гостевая ссылка — уже приглашение: по ней входят без стука, как и гости без аккаунта.
    invited = channel_id in (await floors_svc.room_passes(db, star_id, [current_user.id])).get(current_user.id, {})

    room = voice.room_name(channel_id)
    capacity = channel.capacity or rules.DEFAULT_PLANET_CAPACITY
    try:
        # Жёсткий потолок держит сам LiveKit; вместимость Планеты проверяем здесь.
        await livekit.room_service.create_room(room, max_participants=rules.PLANET_MAX_CAPACITY)
        present = await livekit.room_service.list_participants(room)
    except livekit.LiveKitError as exc:
        raise _unavailable("Голосовой сервер сейчас недоступен. Попробуйте чуть позже.") from exc

    identities = {p.get("identity") for p in present}
    already_inside = current_user.id in identities
    if not already_inside and len(identities) >= capacity:
        raise HTTPException(
            status_code=409,
            detail=f"{'Комната' if star.kind == 'work' else 'Планета'} заполнена: {len(identities)} из {capacity}",
        )

    # Закрытая дверь: кто не входит свободно, тому нужен пропуск (позвали или впустили).
    occupied = bool(identities - {current_user.id})
    if is_closed(channel) and not already_inside and not invited and not enters_freely(star, me, channel, occupied):
        # Пропуск гасится, когда LiveKit подтвердит вход (вебхук): сорвалось подключение —
        # можно повторить, пока пропуск не истёк.
        if not doors.has_pass(current_user.id, channel_id):
            # 423 — клиент предложит постучаться.
            raise HTTPException(
                status_code=423,
                detail="Это личный кабинет — постучитесь, чтобы вас впустили"
                if channel.access == "personal"
                else "Сюда без стука входят только записавшиеся на сбор — постучитесь, организаторы впустят"
                if channel.access == "gathering"
                else "Комната по приглашениям — постучитесь, чтобы вас впустили",
            )

    timed_out = bool(me.timeout_until and me.timeout_until > datetime.now(timezone.utc))
    token = livekit.participant_token(
        room=room,
        identity=current_user.id,
        name=me.pseudonym or current_user.display_name,
        metadata={
            "star_id": star_id,
            "channel_id": channel_id,
            "avatar_url": current_user.avatar_url,
            **({"visitor": True} if visitor else {}),
        },
        # «Только слушать» или тайм-аут — без микрофона.
        sources=() if channel.listen_only or timed_out else (livekit.SOURCE_MICROPHONE,),
    )
    return PlanetJoinOut(url=settings.LIVEKIT_PUBLIC_URL, token=token, room=room)


def _came_by_link(channel_id: str, user_id: str) -> bool:
    """Гость без аккаунта или посетитель по гостевой ссылке: роли в Звезде у него нет."""
    return voice.is_guest(user_id) or any(p.user_id == user_id and p.visitor for p in voice.participants(channel_id))


async def _moderation_target(db: AsyncSession, star_id: str, channel_id: str, user: User, target_id: str):
    star, me = await _load_membership(db, star_id, user.id)
    await _planet(db, star_id, channel_id)
    if _came_by_link(channel_id, target_id):
        # Гостя (и посетителя по ссылке) выключает и выводит модератор или главный в комнате.
        allowed = rules.has_perm(me.role, Perm.VOICE_MODERATE, star.role_permissions) or voice.host(channel_id) == user.id
    else:
        target = await _target_member(db, star_id, target_id)
        allowed = rules.has_perm(me.role, Perm.VOICE_MODERATE, star.role_permissions) and rules.outranks(
            me.role, target.role
        )
    if not allowed:
        raise HTTPException(status_code=403, detail="Недостаточно прав")
    if not any(p.user_id == target_id for p in voice.participants(channel_id)):
        raise HTTPException(status_code=404, detail="Участника нет на Планете")
    if not livekit.configured():
        raise _unavailable()


@router.put("/{star_id}/planets/{channel_id}/voice/quiet", status_code=status.HTTP_204_NO_CONTENT)
async def share_quiet(star_id: str, channel_id: str, body: VoiceQuiet, current_user: CurrentUser, db: Db):
    """Мой микрофон и звук собеседников выключены или включены — чтобы это видели в списках участников."""
    await _load_viewer(db, star_id, current_user.id)
    await _planet(db, star_id, channel_id)
    await voice.set_quiet(star_id, channel_id, current_user.id, body.mic_off, body.sound_off)


@router.put("/{star_id}/planets/{channel_id}/voice/hand", status_code=status.HTTP_204_NO_CONTENT)
async def raise_hand(star_id: str, channel_id: str, body: VoiceHand, current_user: CurrentUser, db: Db):
    """Поднять или опустить свою руку: её видят и слышат все в комнате."""
    await _load_viewer(db, star_id, current_user.id)
    await _planet(db, star_id, channel_id)
    await voice.set_hand(star_id, channel_id, current_user.id, body.up)


@router.post(
    "/{star_id}/planets/{channel_id}/voice/{user_id}/mute", status_code=status.HTTP_204_NO_CONTENT
)
async def mute_participant(
    star_id: str, channel_id: str, user_id: str, body: VoiceMute, current_user: CurrentUser, db: Db
):
    await _moderation_target(db, star_id, channel_id, current_user, user_id)
    try:
        await voice.set_server_muted(star_id, channel_id, user_id, body.muted)
    except livekit.LiveKitError as exc:
        raise _unavailable("Голосовой сервер сейчас недоступен.") from exc


@router.post(
    "/{star_id}/planets/{channel_id}/voice/{user_id}/remove", status_code=status.HTTP_204_NO_CONTENT
)
async def remove_participant(
    star_id: str, channel_id: str, user_id: str, current_user: CurrentUser, db: Db
):
    await _moderation_target(db, star_id, channel_id, current_user, user_id)
    await voice.remove_from_planet(star_id, channel_id, user_id)


async def screen_busy_detail(db: AsyncSession, star_id: str, channel_id: str, user_ids: list[str]) -> str:
    """Почему показать экран нельзя: кто его сейчас показывает."""
    guests = {p.user_id: p.guest_name for p in voice.participants(channel_id) if p.guest_name}
    names = []
    for user_id in user_ids:
        name = guests.get(user_id) or await pseudonyms.name_in_star(db, star_id, await db.get(User, user_id))
        names.append(name or "другой участник")
    if len(names) == 1:
        return f"Сейчас экран показывает {names[0]}"
    return f"Сейчас экраны показывают {' и '.join(names)} — одновременно можно не больше двух"


@router.post("/{star_id}/planets/{channel_id}/screen", status_code=status.HTTP_204_NO_CONTENT)
async def start_screen(star_id: str, channel_id: str, current_user: CurrentUser, db: Db):
    """Занять слот показа экрана: на Планете показывает один человек, в рабочей Комнате — двое."""
    # Посетитель по гостевой ссылке показывает экран в своей Комнате, как и участники.
    star, _ = await _load_viewer(db, star_id, current_user.id)
    await _planet(db, star_id, channel_id)
    if not livekit.configured():
        raise _unavailable()
    try:
        started = await voice.start_screen(star_id, channel_id, current_user.id, voice.screen_limit(star.kind))
    except voice.ScreenBusy as busy:
        detail = await screen_busy_detail(db, star_id, channel_id, busy.user_ids)
        raise HTTPException(status_code=409, detail=detail) from None
    except livekit.LiveKitError as exc:
        raise _unavailable("Голосовой сервер сейчас недоступен.") from exc
    if not started:
        raise HTTPException(
            status_code=409,
            detail="Сначала войдите в Комнату" if star.kind == "work" else "Сначала отправьтесь на Планету",
        )


@router.delete("/{star_id}/planets/{channel_id}/screen", status_code=status.HTTP_204_NO_CONTENT)
async def stop_my_screen(star_id: str, channel_id: str, current_user: CurrentUser, db: Db):
    await _load_viewer(db, star_id, current_user.id)
    await voice.stop_screen(star_id, channel_id, current_user.id)


@router.post(
    "/{star_id}/planets/{channel_id}/voice/{user_id}/screen/stop",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def stop_screen_of(
    star_id: str, channel_id: str, user_id: str, current_user: CurrentUser, db: Db
):
    """Модератор, админ или владелец останавливает чужой показ экрана, у гостя по ссылке — ещё и главный в комнате."""
    if _came_by_link(channel_id, user_id):
        await _moderation_target(db, star_id, channel_id, current_user, user_id)
        await voice.stop_screen(star_id, channel_id, user_id)
        return
    _, me = await _load_membership(db, star_id, current_user.id)
    await _planet(db, star_id, channel_id)
    target = await _target_member(db, star_id, user_id)
    if not rules.can_stop_screen(me.role, target.role):
        raise HTTPException(status_code=403, detail="Недостаточно прав")
    await voice.stop_screen(star_id, channel_id, user_id)


class CameraBlock(BaseModel):
    blocked: bool


@router.post("/{star_id}/planets/{channel_id}/camera", status_code=status.HTTP_204_NO_CONTENT)
async def start_camera(star_id: str, channel_id: str, current_user: CurrentUser, db: Db):
    """Занять место камеры: включают все, кто может говорить, одновременно — до 9 человек."""
    # Посетитель по гостевой ссылке говорит в своей комнате — и камеру включает там же.
    star, me = await _load_viewer(db, star_id, current_user.id)
    await _planet(db, star_id, channel_id)
    if not livekit.configured():
        raise _unavailable()
    if me.timeout_until and me.timeout_until > datetime.now(timezone.utc):
        raise HTTPException(status_code=403, detail="Вы в тайм-ауте — камера и микрофон недоступны")
    try:
        started = await voice.start_camera(star_id, channel_id, current_user.id)
    except voice.CameraBusy:
        raise HTTPException(
            status_code=409,
            detail=f"Камер уже {voice.MAX_CAMERAS} — подождите, пока кто-то выключит свою",
        ) from None
    except voice.CameraBlocked:
        raise HTTPException(status_code=403, detail="Камеру здесь сейчас включить нельзя") from None
    except livekit.LiveKitError as exc:
        raise _unavailable("Голосовой сервер сейчас недоступен.") from exc
    if not started:
        raise HTTPException(
            status_code=409,
            detail="Сначала войдите в Комнату" if star.kind == "work" else "Сначала отправьтесь на Планету",
        )


@router.delete("/{star_id}/planets/{channel_id}/camera", status_code=status.HTTP_204_NO_CONTENT)
async def stop_my_camera(star_id: str, channel_id: str, current_user: CurrentUser, db: Db):
    await _load_viewer(db, star_id, current_user.id)
    await voice.stop_camera(star_id, channel_id, current_user.id)


@router.post(
    "/{star_id}/planets/{channel_id}/voice/{user_id}/camera", status_code=status.HTTP_204_NO_CONTENT
)
async def block_camera(
    star_id: str, channel_id: str, user_id: str, body: CameraBlock, current_user: CurrentUser, db: Db
):
    """Модератор выключает чужую камеру (и не даёт включить снова) — или снова разрешает. Как с микрофоном."""
    await _moderation_target(db, star_id, channel_id, current_user, user_id)
    try:
        await voice.set_camera_blocked(star_id, channel_id, user_id, body.blocked)
    except livekit.LiveKitError as exc:
        raise _unavailable("Голосовой сервер сейчас недоступен.") from exc


@webhook_router.post("/livekit/webhook", include_in_schema=False)
async def livekit_webhook(request: Request):
    if not livekit.configured():
        raise HTTPException(status_code=404)
    body = await request.body()
    try:
        event = livekit.verify_webhook(body, request.headers.get("Authorization"))
    except livekit.WebhookError as exc:
        raise HTTPException(status_code=401, detail="Invalid webhook signature") from exc
    await voice.handle_webhook(event)
    return {"ok": True}
