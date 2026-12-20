"""In-memory active call registry + WebSocket call signaling handlers.

Protocol (extensible):
  client → server:
    call_invite  { call_id?, chat_id, callee_id, media: {audio, video} }
    call_accept  { call_id }
    call_reject  { call_id, reason? }
    call_hangup  { call_id, reason? }
    call_offer   { call_id, sdp }
    call_answer  { call_id, sdp }
    call_ice     { call_id, candidate }
    call_resume  { call_id, device_id? } — the device is back after a dropped connection
    call_media   { call_id, video, screen, screen_audio? } — camera / screen / source sound changed mid-call
  (call_invite / call_accept may carry device_id — a per-tab id that lets a device resume
  even before the server notices its old connection is dead)

  server → client (relay / control):
    call_invite | call_ringing | call_accept | call_reject | call_hangup
    call_offer | call_answer | call_ice | call_media
    call_unavailable | call_busy | call_error
    call_reconnecting | call_reconnected { call_id, user_id } — the peer lost / regained connection
    call_resumed | call_resume_failed { call_id } — reply to call_resume

  Multi-device: a call is bound to the caller's connection that sent the invite and the
  callee's connection that accepted it. Offer/answer/ICE go only to those connections, the
  callee's other devices get call_hangup { reason: "answered_elsewhere" }, and signaling or
  hangups from a participant's other devices are ignored.

  Reconnect: when the device an active call runs on disconnects, the call waits
  CALL_RECONNECT_GRACE_SEC for call_resume from a new connection before hanging up.

  Several backend copies (app/core/cluster.py): calls live in a shared table, a device is
  referenced by its connection id (hub.conn_id), changes go through the table's lock.
  Timers run in the copy that started them; if that copy dies, the cluster sweeper fires them.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import time
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.blocks import block_state
from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.core.push import send_app_push_to_user, send_push_to_user, user_has_push
from app.models.call import Call
from app.models.chat import Chat, ChatMember
from app.models.user import User
from app.core import cluster
from app.ws.hub import conn_id, manager


@dataclass
class ActiveCall:
    id: str
    chat_id: str
    caller_id: str
    callee_id: str
    media: str  # audio | video | audio_video
    status: str = "ringing"  # ringing | active
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    # Connection (hub.conn_id) the call runs on for each side (None — not bound yet: any device).
    caller_conn: str | None = None
    callee_conn: str | None = None
    caller_device: str | None = None
    callee_device: str | None = None
    # Unix time the ringing ends (timeout) — the sweeper's fallback if the copy with the timer dies.
    ring_until: float | None = None
    # user_id → Unix time the call hangs up unless the user comes back.
    reconnect_until: dict[str, float] = field(default_factory=dict)


# call_id → ActiveCall (shared by all backend copies)
_calls: cluster.Replicated[ActiveCall] = cluster.Replicated(
    "calls", dump=asdict, load=lambda d: ActiveCall(**d)
)
_active = _calls.local
# Timers of this copy: call_id → ring timeout, (call_id, user_id) → reconnect timeout.
_ring_tasks: dict[str, asyncio.Task] = {}
_reconnect_tasks: dict[tuple[str, str], asyncio.Task] = {}


def get_active_call(call_id: str) -> ActiveCall | None:
    return _calls.get(call_id)


def _call_of(user_id: str) -> ActiveCall | None:
    """At most one active/ringing call per user (MVP)."""
    for call in _calls.values():
        if user_id in (call.caller_id, call.callee_id):
            return call
    return None


def user_busy(user_id: str) -> bool:
    return _call_of(user_id) is not None


def _media_from_payload(data: dict) -> str:
    media = data.get("media") or {}
    if not isinstance(media, dict):
        media = {}
    audio = bool(media.get("audio", True))
    video = bool(media.get("video", False))
    if video and audio:
        return "audio_video"
    if video:
        return "video"
    return "audio"


def _cancel_local(call_id: str) -> None:
    """Stop this copy's timers of a call that is over."""
    try:
        current = asyncio.current_task()
    except RuntimeError:  # reset() outside a loop (tests)
        current = None
    task = _ring_tasks.pop(call_id, None)
    if task and task is not current and not task.done():
        task.cancel()
    for k in [k for k in _reconnect_tasks if k[0] == call_id]:
        task = _reconnect_tasks.pop(k)
        if task is not current and not task.done():
            task.cancel()


def reset() -> None:
    """For tests."""
    for call_id in list(_calls.keys()) + list(_ring_tasks):
        _cancel_local(call_id)
    _calls.clear_local()


def _peer_id(call: ActiveCall, user_id: str) -> str | None:
    if user_id == call.caller_id:
        return call.callee_id
    if user_id == call.callee_id:
        return call.caller_id
    return None


def _bound_conn(call: ActiveCall, user_id: str) -> str | None:
    if user_id == call.caller_id:
        return call.caller_conn
    if user_id == call.callee_id:
        return call.callee_conn
    return None


def _device_id(data: dict) -> str | None:
    device = data.get("device_id")
    return device if isinstance(device, str) and 0 < len(device) <= 64 else None


def _bound_device(call: ActiveCall, user_id: str) -> str | None:
    if user_id == call.caller_id:
        return call.caller_device
    if user_id == call.callee_id:
        return call.callee_device
    return None


def _from_other_device(call: ActiveCall, user_id: str, ws: Any) -> bool:
    """The event came from a participant's device that is not the one the call runs on."""
    bound = _bound_conn(call, user_id)
    return ws is not None and bound is not None and bound != conn_id(ws)


async def _send_to_call_device(call: ActiveCall, user_id: str, event: dict) -> None:
    bound = _bound_conn(call, user_id)
    if bound is None:
        await manager.send_to_user(user_id, event)
    else:
        # Whichever copy holds that connection delivers; a device that is reconnecting
        # renegotiates after call_resume.
        await manager.send_to_conn(user_id, bound, event)


def _bind(call: ActiveCall, user_id: str, cid: str | None) -> None:
    if user_id == call.caller_id:
        call.caller_conn = cid
    elif user_id == call.callee_id:
        call.callee_conn = cid


def ws_in_active_call(user_id: str, ws: Any) -> bool:
    """This connection carries an active call (heartbeat silence there means the device is gone)."""
    call = _call_of(user_id)
    return bool(call and call.status == "active" and _bound_conn(call, user_id) == conn_id(ws))


def _invite_payload(call: ActiveCall) -> dict:
    return {
        "type": "call_invite",
        "call_id": call.id,
        "chat_id": call.chat_id,
        "caller_id": call.caller_id,
        "callee_id": call.callee_id,
        "media": {
            "audio": call.media != "video",
            "video": call.media in ("video", "audio_video"),
        },
    }


async def _username(user_id: str) -> str:
    async with AsyncSessionLocal() as db:
        user = await db.get(User, user_id)
        return user.display_name if user else "Собеседник"


async def _assert_direct_member(db: AsyncSession, chat_id: str, user_id: str, peer_id: str) -> bool:
    chat = (
        await db.execute(select(Chat).where(Chat.id == chat_id, Chat.type == "direct"))
    ).scalar_one_or_none()
    if not chat:
        return False
    members = (
        await db.execute(select(ChatMember.user_id).where(ChatMember.chat_id == chat_id))
    ).scalars().all()
    member_set = set(members)
    return user_id in member_set and peer_id in member_set


async def _persist_create(call: ActiveCall) -> None:
    async with AsyncSessionLocal() as db:
        db.add(
            Call(
                id=call.id,
                chat_id=call.chat_id,
                caller_id=call.caller_id,
                callee_id=call.callee_id,
                media=call.media,
                status="ringing",
            )
        )
        await db.commit()


async def _persist_status(
    call_id: str,
    status: str,
    *,
    answered: bool = False,
    ended: bool = False,
) -> None:
    async with AsyncSessionLocal() as db:
        row = (await db.execute(select(Call).where(Call.id == call_id))).scalar_one_or_none()
        if not row:
            return
        row.status = status
        now = datetime.now(timezone.utc)
        if answered and row.answered_at is None:
            row.answered_at = now
        if ended:
            row.ended_at = now
            if row.answered_at:
                row.duration_sec = max(0, int((now - row.answered_at).total_seconds()))
        await db.commit()


async def _ring_timeout(call_id: str) -> None:
    try:
        await asyncio.sleep(max(10, int(settings.CALL_RING_TIMEOUT_SEC)))
    except asyncio.CancelledError:
        return
    await _expire_ring(call_id)


async def _expire_ring(call_id: str) -> None:
    async with _calls.edit(call_id) as box:
        call = box.value
        if not call or call.status != "ringing":
            box.keep()
            return
        box.value = None
    _cancel_local(call_id)
    await _persist_status(call_id, "missed", ended=True)
    event = {
        "type": "call_hangup",
        "call_id": call_id,
        "chat_id": call.chat_id,
        "ended_by": "system",
        "reason": "timeout",
    }
    await manager.send_to_user(call.caller_id, event)
    await manager.send_to_user(call.callee_id, event)
    await _ring_over(call)


def decline_token(call_id: str, callee_id: str) -> str:
    """Ключ «Отклонить» для экрана звонка на телефоне: работает без входа, только для этого звонка."""
    key = hashlib.sha256(f"quazar-call-decline:{settings.JWT_SECRET}".encode()).digest()
    return hmac.new(key, f"{call_id}:{callee_id}".encode(), hashlib.sha256).hexdigest()


async def _ring_over(call: ActiveCall) -> None:
    """Звонок больше не звонит (ответили, отклонили, сбросили, не дождались) — экран звонка на телефоне
    вызываемого гаснет. Только в приложение для Android: у браузера свой WebSocket."""
    try:
        await send_app_push_to_user(call.callee_id, {"type": "call_cancel", "call_id": call.id})
    except Exception:  # noqa: BLE001 — экран погаснет и сам, по сроку звонка
        logging.getLogger(__name__).warning("call cancel push failed", exc_info=True)


async def decline_from_push(call_id: str, token: str) -> bool:
    """«Отклонить» на экране звонка заблокированного телефона: без входа, по ключу из уведомления."""
    call = get_active_call(call_id)
    if not call or call.status != "ringing":
        return False
    if not hmac.compare_digest(token, decline_token(call_id, call.callee_id)):
        return False
    await _handle_reject({"call_id": call_id, "reason": "rejected"}, call.callee_id, None)
    return True


def _ring_seconds() -> int:
    return max(10, int(settings.CALL_RING_TIMEOUT_SEC))


def _schedule_timeout(call: ActiveCall) -> None:
    old = _ring_tasks.pop(call.id, None)
    if old and not old.done():
        old.cancel()
    _ring_tasks[call.id] = asyncio.create_task(_ring_timeout(call.id))


async def handle_call_event(data: dict, user_id: str, ws: Any = None) -> None:
    event_type = data.get("type")
    if event_type == "call_invite":
        await _handle_invite(data, user_id, ws)
    elif event_type == "call_accept":
        await _handle_accept(data, user_id, ws)
    elif event_type == "call_reject":
        await _handle_reject(data, user_id, ws)
    elif event_type == "call_hangup":
        await _handle_hangup(data, user_id, ws)
    elif event_type in ("call_offer", "call_answer", "call_ice", "call_media"):
        await _relay_signaling(data, user_id, ws)
    elif event_type == "call_resume":
        await _handle_resume(data, user_id, ws)
    else:
        await manager.send_to_user(
            user_id,
            {"type": "call_error", "error": "unknown_call_event", "detail": event_type},
        )


async def deliver_pending_invites(user_id: str) -> None:
    """Re-send ringing invite when callee reconnects (e.g. opened from push)."""
    call = _call_of(user_id)
    if not call or call.callee_id != user_id or call.status != "ringing":
        return
    await manager.send_to_user(user_id, _invite_payload(call))


async def _handle_invite(data: dict, caller_id: str, ws: Any = None) -> None:
    chat_id = data.get("chat_id")
    callee_id = data.get("callee_id")
    if not isinstance(chat_id, str) or not isinstance(callee_id, str):
        await manager.send_to_user(caller_id, {"type": "call_error", "error": "invalid_invite"})
        return
    if callee_id == caller_id:
        await manager.send_to_user(caller_id, {"type": "call_error", "error": "cannot_call_self"})
        return
    if user_busy(caller_id):
        await manager.send_to_user(caller_id, {"type": "call_error", "error": "already_in_call"})
        return

    call_id = data.get("call_id") if isinstance(data.get("call_id"), str) else str(uuid.uuid4())
    media = _media_from_payload(data)

    async with AsyncSessionLocal() as db:
        ok = await _assert_direct_member(db, chat_id, caller_id, callee_id)
        i_blocked, they_blocked = await block_state(db, caller_id, callee_id, "calls") if ok else (False, False)
    if not ok:
        await manager.send_to_user(caller_id, {"type": "call_error", "error": "not_allowed"})
        return
    if i_blocked:
        await manager.send_to_user(caller_id, {"type": "call_error", "error": "blocked"})
        return
    if they_blocked:
        # Заблокировавший звонка не видит; звонящему — как будто собеседник не в сети.
        await _persist_missed(call_id, chat_id, caller_id, callee_id, media)
        await manager.send_to_user(
            caller_id,
            {
                "type": "call_unavailable",
                "call_id": call_id,
                "chat_id": chat_id,
                "callee_id": callee_id,
                "reason": "offline",
            },
        )
        return

    online = await manager.is_connected(callee_id)
    has_push = await user_has_push(callee_id)
    busy = False
    # Проверка «занят» и запись звонка — под одной блокировкой: два звонка одному человеку
    # из разных копий backend не пройдут оба.
    async with cluster.lock("call-invite"):
        if user_busy(caller_id):
            await manager.send_to_user(caller_id, {"type": "call_error", "error": "already_in_call"})
            return
        if user_busy(callee_id):
            busy = True
        elif online or has_push:
            call = ActiveCall(
                id=call_id,
                chat_id=chat_id,
                caller_id=caller_id,
                callee_id=callee_id,
                media=media,
                caller_conn=conn_id(ws) if ws is not None else None,
                caller_device=_device_id(data),
                ring_until=time.time() + _ring_seconds(),
            )
            await _calls.put(call.id, call)
    if busy:
        await _persist_busy_record(call_id, chat_id, caller_id, callee_id, media)
        await manager.send_to_user(
            caller_id,
            {
                "type": "call_busy",
                "call_id": call_id,
                "chat_id": chat_id,
                "callee_id": callee_id,
            },
        )
        return
    if not online and not has_push:
        await _persist_missed(call_id, chat_id, caller_id, callee_id, media)
        await manager.send_to_user(
            caller_id,
            {
                "type": "call_unavailable",
                "call_id": call_id,
                "chat_id": chat_id,
                "callee_id": callee_id,
                "reason": "offline",
            },
        )
        return

    await _persist_create(call)
    _schedule_timeout(call)

    payload = _invite_payload(call)
    if online:
        await manager.send_to_user(callee_id, payload)

    caller_name = await _username(caller_id)
    await send_push_to_user(
        callee_id,
        {
            "type": "incoming_call",
            "call_id": call.id,
            "chat_id": chat_id,
            "caller_id": caller_id,
            "caller_name": caller_name,
            "media": payload["media"],
            # Приложение для Android: экран звонка гаснет сам к этому сроку и умеет «Отклонить» без входа.
            "ends_at_ms": int((call.ring_until or time.time() + _ring_seconds()) * 1000),
            "decline_token": decline_token(call.id, callee_id),
        },
    )

    await manager.send_to_user(
        caller_id,
        {
            "type": "call_ringing",
            "call_id": call.id,
            "chat_id": chat_id,
            "callee_id": callee_id,
            "media": payload["media"],
        },
    )


async def _persist_busy_record(
    call_id: str, chat_id: str, caller_id: str, callee_id: str, media: str
) -> None:
    async with AsyncSessionLocal() as db:
        db.add(
            Call(
                id=call_id,
                chat_id=chat_id,
                caller_id=caller_id,
                callee_id=callee_id,
                media=media,
                status="busy",
                ended_at=datetime.now(timezone.utc),
            )
        )
        await db.commit()


async def _persist_missed(
    call_id: str, chat_id: str, caller_id: str, callee_id: str, media: str
) -> None:
    async with AsyncSessionLocal() as db:
        db.add(
            Call(
                id=call_id,
                chat_id=chat_id,
                caller_id=caller_id,
                callee_id=callee_id,
                media=media,
                status="missed",
                ended_at=datetime.now(timezone.utc),
            )
        )
        await db.commit()


async def _handle_accept(data: dict, user_id: str, ws: Any = None) -> None:
    call_id = data.get("call_id")
    if not isinstance(call_id, str):
        return
    async with _calls.edit(call_id) as box:
        call = box.value
        if not call or call.callee_id != user_id or call.status != "ringing":
            box.keep()
            call = None
        else:
            call.status = "active"
            call.ring_until = None
            call.callee_conn = conn_id(ws) if ws is not None else None
            call.callee_device = _device_id(data)
    if call is None:
        await manager.send_to_user(
            user_id, {"type": "call_error", "error": "invalid_accept", "call_id": call_id}
        )
        return

    task = _ring_tasks.pop(call_id, None)
    if task and not task.done():
        task.cancel()
    await _persist_status(call_id, "active", answered=True)
    event = {
        "type": "call_accept",
        "call_id": call_id,
        "chat_id": call.chat_id,
        "accepted_by": user_id,
    }
    await manager.send_to_user(call.caller_id, event)
    if ws is None:
        await manager.send_to_user(call.callee_id, event)
        return
    await manager.send(ws, event)
    # The callee's other devices stop ringing and stay out of the call.
    elsewhere = {
        "type": "call_hangup",
        "call_id": call_id,
        "chat_id": call.chat_id,
        "ended_by": user_id,
        "reason": "answered_elsewhere",
    }
    await manager.send_to_user(call.callee_id, elsewhere, exclude_conn=conn_id(ws))
    await _ring_over(call)


async def _handle_reject(data: dict, user_id: str, ws: Any = None) -> None:
    call_id = data.get("call_id")
    if not isinstance(call_id, str):
        return
    async with _calls.edit(call_id) as box:
        call = box.value
        if not call or call.callee_id != user_id or _from_other_device(call, user_id, ws):
            box.keep()
            return
        box.value = None
    _cancel_local(call_id)
    reason = data.get("reason") if isinstance(data.get("reason"), str) else "rejected"
    await _persist_status(call_id, "rejected", ended=True)
    event = {
        "type": "call_reject",
        "call_id": call_id,
        "chat_id": call.chat_id,
        "rejected_by": user_id,
        "reason": reason,
    }
    await manager.send_to_user(call.caller_id, event)
    await manager.send_to_user(call.callee_id, event)
    await _ring_over(call)


async def _handle_hangup(data: dict, user_id: str, ws: Any = None) -> None:
    call_id = data.get("call_id")
    if not isinstance(call_id, str):
        return
    async with _calls.edit(call_id) as box:
        call = box.value
        if not call or user_id not in (call.caller_id, call.callee_id) or _from_other_device(call, user_id, ws):
            box.keep()
            return
        box.value = None
    _cancel_local(call_id)

    was_ringing = call.status == "ringing"
    final_status = "missed" if was_ringing and user_id == call.caller_id else "ended"
    if was_ringing and user_id == call.callee_id:
        final_status = "rejected"
    await _persist_status(call_id, final_status, ended=True)

    event = {
        "type": "call_hangup",
        "call_id": call_id,
        "chat_id": call.chat_id,
        "ended_by": user_id,
        "reason": data.get("reason") if isinstance(data.get("reason"), str) else "hangup",
    }
    await manager.send_to_user(call.caller_id, event)
    await manager.send_to_user(call.callee_id, event)
    if was_ringing:
        await _ring_over(call)


async def _relay_signaling(data: dict, user_id: str, ws: Any = None) -> None:
    call_id = data.get("call_id")
    if not isinstance(call_id, str):
        return
    call = get_active_call(call_id)
    if not call or _from_other_device(call, user_id, ws):
        return
    peer = _peer_id(call, user_id)
    if not peer:
        return

    event_type = data.get("type")
    if event_type in ("call_offer", "call_answer"):
        sdp = data.get("sdp")
        if not isinstance(sdp, dict):
            return
        await _send_to_call_device(
            call,
            peer,
            {"type": event_type, "call_id": call_id, "sdp": sdp, "from_user_id": user_id},
        )
    elif event_type == "call_media":
        await _send_to_call_device(
            call,
            peer,
            {
                "type": "call_media",
                "call_id": call_id,
                "video": data.get("video") is True,
                "screen": data.get("screen") is True,
                "screen_audio": data.get("screen") is True and data.get("screen_audio") is True,
                "from_user_id": user_id,
            },
        )
    elif event_type == "call_ice":
        candidate = data.get("candidate")
        await _send_to_call_device(
            call,
            peer,
            {
                "type": "call_ice",
                "call_id": call_id,
                "candidate": candidate,
                "from_user_id": user_id,
            },
        )


def _reconnect_grace() -> float:
    return max(1, int(settings.CALL_RECONNECT_GRACE_SEC))


async def _reconnect_timeout(call_id: str, user_id: str) -> None:
    try:
        await asyncio.sleep(_reconnect_grace())
    except asyncio.CancelledError:
        return
    _reconnect_tasks.pop((call_id, user_id), None)
    await _reconnect_expired(call_id, user_id)


async def _reconnect_expired(call_id: str, user_id: str) -> None:
    call = get_active_call(call_id)
    if not call or user_id not in call.reconnect_until:
        return  # came back in time (call_resume) or the call is over
    # From the bound device: ws=None passes the "other device" check.
    await _handle_hangup({"call_id": call_id, "reason": "disconnect"}, user_id, None)


async def _handle_resume(data: dict, user_id: str, ws: Any = None) -> None:
    call_id = data.get("call_id")
    if not isinstance(call_id, str):
        return
    failed = {"type": "call_resume_failed", "call_id": call_id}
    me = conn_id(ws) if ws is not None else None
    outcome = "failed"
    stale = None
    bound = None
    async with _calls.edit(call_id) as box:
        call = box.value
        if not call or user_id not in (call.caller_id, call.callee_id) or ws is None:
            box.keep()
        else:
            bound = _bound_conn(call, user_id)
            if bound is not None and bound != me and await manager.has_conn(user_id, bound):
                device = _device_id(data)
                if device is None or device != _bound_device(call, user_id):
                    box.keep()  # The call is alive on another device of this user.
                else:
                    stale = bound  # same device, its old connection just has not timed out yet
                    outcome = "resumed"
            else:
                outcome = "resumed"
            if outcome == "resumed":
                _bind(call, user_id, me)
                call.reconnect_until.pop(user_id, None)
    if outcome == "failed":
        if ws is not None:
            await manager.send(ws, failed)
        return

    if stale is not None:
        await manager.close_user(user_id, 1000, conn=stale)
    task = _reconnect_tasks.pop((call_id, user_id), None)
    if task is not None:
        task.cancel()
    await manager.send(ws, {"type": "call_resumed", "call_id": call_id})
    if bound != me:
        # The peer renegotiates the media path towards the new connection.
        peer = _peer_id(call, user_id)
        if peer:
            await _send_to_call_device(
                call, peer, {"type": "call_reconnected", "call_id": call_id, "user_id": user_id}
            )


async def on_user_offline(user_id: str, ws: Any = None, *, lost: bool = False) -> None:
    """When the device an active call runs on disconnects, give it CALL_RECONNECT_GRACE_SEC to
    come back (call_resume) before hanging up; keep ringing so push can wake the callee.
    Closing another device of the same user does not touch the call."""
    call = _call_of(user_id)
    if not call or call.status == "ringing":
        return
    bound = _bound_conn(call, user_id)
    if lost:
        pass  # the connection the call runs on is gone with its backend copy
    elif bound is not None and ws is not None:
        if bound != conn_id(ws):
            return
    elif await manager.is_connected(user_id):
        return
    async with _calls.edit(call.id) as box:
        fresh = box.value
        if not fresh or fresh.status == "ringing" or user_id in fresh.reconnect_until:
            box.keep()
            return
        fresh.reconnect_until[user_id] = time.time() + _reconnect_grace()
        call = fresh
    _reconnect_tasks[(call.id, user_id)] = asyncio.create_task(_reconnect_timeout(call.id, user_id))
    peer = _peer_id(call, user_id)
    if peer:
        await _send_to_call_device(
            call, peer, {"type": "call_reconnecting", "call_id": call.id, "user_id": user_id}
        )


@cluster.sweeper
async def _sweep() -> None:
    """Timers of a copy that died: ringing past its time, devices that never came back."""
    now = time.time()
    for call in _calls.values():
        if call.status == "ringing" and call.ring_until and now > call.ring_until + 3 and call.id not in _ring_tasks:
            await _expire_ring(call.id)
            continue
        for uid, until in list(call.reconnect_until.items()):
            if now > until + 3 and (call.id, uid) not in _reconnect_tasks:
                await _reconnect_expired(call.id, uid)
                break
        else:
            if call.status != "active":
                continue
            # The copy holding a participant's connection stopped: treat it as a dropped device.
            for uid in (call.caller_id, call.callee_id):
                bound = _bound_conn(call, uid)
                if uid not in call.reconnect_until and bound and not await manager.has_conn(uid, bound):
                    await on_user_offline(uid, None, lost=True)


async def list_history_for_user(db: AsyncSession, user_id: str, limit: int = 50) -> list[Call]:
    result = await db.execute(
        select(Call)
        .where(or_(Call.caller_id == user_id, Call.callee_id == user_id))
        .order_by(Call.started_at.desc())
        .limit(limit)
    )
    return list(result.scalars().all())
