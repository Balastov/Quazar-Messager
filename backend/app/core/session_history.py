"""«Сеансы» человека для «Чёрной дыры»: каждый вход от начала до конца и почему он закончился.

Собирается из записей сессий (device_sessions) и журнала входов (auth_events): запись сессии
удаляется через день после истечения, журнал хранится AUTH_LOG_DAYS — так видны и давно
закончившиеся входы. Причина конца — первое подходящее:
- вышел сам (logout в журнале) или вход завершили (revoked / revoked_at);
- сменили пароль или завершили все входы после выдачи токена (отсечка пользователя);
- не заходили SESSION_IDLE_DAYS дней (истёк);
- «потерян браузером»: сервер вход не завершал, а то же устройство позже вошло заново и старым
  входом больше не пользовалось — время конца = последний заход; что сообщил браузер о пропаже
  (событие «Хранилище» нового входа) — в пометках;
- иначе «Действует».
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import auth_log
from app.core.config import settings
from app.core.device_sessions import cutoff, device_name
from app.models.auth_event import AuthEvent
from app.models.device import DeviceSession
from app.models.user import User


@dataclass
class Note:
    at: datetime | None
    text: str


@dataclass
class Session:
    id: str
    device: str
    started_at: datetime | None
    last_seen_at: datetime | None
    method: str | None = None
    client: str | None = None
    ip: str | None = None
    user_agent: str | None = None
    # active / ended / lost
    state: str = "active"
    ended_at: datetime | None = None
    # logout / revoked / cutoff / expired / lost
    end_kind: str | None = None
    end_label: str = "Действует"
    notes: list[Note] = field(default_factory=list)


def _utc(value: datetime | None) -> datetime | None:
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


async def history(db: AsyncSession, user: User, now: datetime | None = None) -> list[Session]:
    now = now or datetime.now(timezone.utc)
    rows = {r.id: r for r in (await db.execute(select(DeviceSession).where(DeviceSession.user_id == user.id))).scalars()}
    events = list((await db.execute(
        select(AuthEvent).where(AuthEvent.user_id == user.id, AuthEvent.session_id.is_not(None)).order_by(AuthEvent.at)
    )).scalars())
    by_session: dict[str, list[AuthEvent]] = {}
    for e in events:
        by_session.setdefault(e.session_id, []).append(e)

    sessions: dict[str, Session] = {}
    for sid in set(rows) | {sid for sid, items in by_session.items() if any(e.event == "login" for e in items)}:
        row, items = rows.get(sid), by_session.get(sid, [])
        login = next((e for e in items if e.event == "login"), None)
        seen = [_utc(e.at) for e in items if e.event in ("login", "storage")]
        s = Session(
            id=sid,
            device=row.name if row else (device_name(login.user_agent or "") if login else "—"),
            started_at=_utc(row.created_at) if row else _utc(login.at if login else None),
            last_seen_at=_utc(row.last_seen_at) if row else max(seen, default=None),
        )
        if login:
            s.method, s.client, s.ip, s.user_agent = auth_log.label("login", login.reason), login.client, login.ip, login.user_agent
        _ending(s, row, items, user, now)
        sessions[sid] = s

    _lost(sessions, by_session)
    for s in sessions.values():
        for e in by_session.get(s.id, []):
            if e.event == "storage" and e.reason == "restored":
                s.notes.append(Note(_utc(e.at), "Браузер стёр вход — восстановлен из запасной копии"
                                    + (f" ({e.detail})" if e.detail else "")))
        rejected = [e for e in by_session.get(s.id, []) if e.event == "rejected"]
        if rejected:
            last = rejected[-1]
            # Подпись причины без отсылки «см. запись выше» — она для ленты журнала.
            reason = auth_log.label("rejected", last.reason).split(" (")[0]
            s.notes.append(Note(_utc(last.at), f"Устройство ещё предъявляло этот вход ({len(rejected)} раз, здесь — последний): "
                                               f"сервер отказал — {reason}"))
    return sorted(sessions.values(), key=lambda s: s.started_at or now, reverse=True)


def _ending(s: Session, row: DeviceSession | None, items: list[AuthEvent], user: User, now: datetime) -> None:
    def end(kind: str, at: datetime | None, label: str) -> None:
        s.state, s.end_kind, s.ended_at, s.end_label = "ended", kind, _utc(at), label

    logout = next((e for e in items if e.event == "logout"), None)
    revoked = next((e for e in items if e.event == "revoked"), None)
    if logout:
        return end("logout", logout.at, "Вышел: " + auth_log.label("logout", logout.reason))
    if revoked:
        return end("revoked", revoked.at, "Завершён: " + auth_log.label("revoked", revoked.reason))
    if row and row.revoked_at:
        return end("revoked", row.revoked_at, "Завершён")
    edge = _utc(cutoff(user))
    issued = _utc(row.issued_at) if row else s.started_at
    # Когда вход истёк бы сам (у удалённой записи — по последнему известному заходу): что случилось раньше, то и конец.
    lapse = _utc(row.expires_at) if row else (s.last_seen_at or s.started_at or now) + timedelta(days=settings.SESSION_IDLE_DAYS)
    if edge and issued and issued < edge < lapse:
        reason, _ = auth_log.cutoff_reason(user)
        return end("cutoff", edge, auth_log.label("rejected", reason))
    if row and _utc(row.expires_at) <= now:
        return end("expired", row.expires_at, f"Истёк: не заходили {settings.SESSION_IDLE_DAYS} дней")
    if not row:
        return end("expired", None, "Запись сессии удалена после истечения")


def _lost(sessions: dict[str, Session], by_session: dict[str, list[AuthEvent]]) -> None:
    """Действующий вход, которым перестали пользоваться, когда то же устройство вошло заново."""
    for s in sessions.values():
        if s.state != "active" or not s.last_seen_at:
            continue
        newer = sorted(
            (o for o in sessions.values() if o.id != s.id and o.device == s.device and o.started_at and o.started_at > s.last_seen_at),
            key=lambda o: o.started_at,
        )
        if not newer:
            continue
        nxt = newer[0]
        s.state, s.end_kind, s.ended_at = "lost", "lost", s.last_seen_at
        # Устройства узнаём по названию («Chrome · Windows»): два одинаковых компьютера неотличимы — поэтому «вероятно».
        s.end_label = "Вероятно, потерян браузером: сервер вход не завершал, такое же устройство потом вошло заново"
        s.notes.append(Note(nxt.started_at, f"Новый вход на таком же устройстве: {nxt.method or 'способ неизвестен'}, "
                                            f"вход {nxt.id[:8]}"))
        report = next((e for e in by_session.get(nxt.id, []) if e.event == "storage"), None)
        if report:
            s.notes.append(Note(_utc(report.at), f"Браузер сообщил при новом входе: {auth_log.label('storage', report.reason)}"
                                                 + (f" — {report.detail}" if report.detail else "")))
