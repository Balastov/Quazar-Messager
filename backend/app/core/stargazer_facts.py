"""Точные данные Звезды для Звездочёта: посещения комнат, записи и итоги встреч, новые участники.

Каждый шаг плана (app/core/stargazer_plan.py) отдаёт два представления одного и того же:
facts — компактно для модели (время уже в часовом поясе спросившего), card — для интерфейса.
Видимость как в самом интерфейсе: только комнаты, чат которых человеку открыт; история посещений —
владельцу и админам (как раздел «История посещений»).
"""

import asyncio
import difflib
from dataclasses import dataclass, field
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import func, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import meeting_privacy, recording_tracks
from app.core.stargazer_plan import Step, normalize, utc_range
from app.models.meeting_recap import MeetingRecap, RoomMeetingRecap
from app.models.recording import RecordingParticipant, RecordingTracks, RoomRecording
from app.models.room_visit import RoomVisit
from app.models.star import Star, StarBooking, StarChannel, StarMember
from app.models.star_task import StarTask, StarTaskTime
from app.models.transcription import RecordingTranscript
from app.models.user import User

VISIT_ROLES = frozenset({"owner", "admin"})
MAX_TRANSCRIPT = 12000
MAX_ITEMS = 60


@dataclass
class Scope:
    star: Star
    member: StarMember
    tz: ZoneInfo
    # Каналы, которые человек видит: id -> название; rooms — только Планеты.
    channels: dict[str, str]
    rooms: dict[str, str]
    names: dict[str, str] = field(default_factory=dict)
    # Какие записи встреч человек видит (закрытые — только участники, app/core/meeting_privacy.py).
    recordings_where: object = field(default_factory=true)


@dataclass
class Finding:
    tool: str
    facts: dict
    card: dict | None = None
    # То же словами — для ответа без модели, если карточку знают не все выпущенные приложения.
    text: str = ""


def can_see_visits(member: StarMember) -> bool:
    return member.role in VISIT_ROLES


def local(moment: datetime | None, tz: ZoneInfo) -> str | None:
    if moment is None:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(tz).strftime("%d.%m.%Y %H:%M")


def iso(moment: datetime | None) -> str | None:
    if moment is None:
        return None
    return (moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)).isoformat()


def period_facts(step: Step) -> dict:
    return {"since": step.since.strftime("%d.%m.%Y") if step.since else None,
            "until": step.until.strftime("%d.%m.%Y") if step.until else None}


def period_card(step: Step) -> dict:
    return {"since": step.since.isoformat() if step.since else None,
            "until": step.until.isoformat() if step.until else None}


def similarity(query: str, title: str) -> float:
    q, t = normalize(query), normalize(title)
    if not q or not t:
        return 0.0
    if q == t:
        return 1.0
    score = difflib.SequenceMatcher(None, q, t).ratio()
    if q in t or t in q:
        score = max(score, 0.85)
    words_q, words_t = set(q.split()), set(t.split())
    if words_q and words_t:
        score = max(score, len(words_q & words_t) / len(words_q | words_t) + 0.1)
    return min(score, 0.99)


async def scope(db: AsyncSession, star: Star, member: StarMember, tz: ZoneInfo, hidden: set[str]) -> Scope:
    channels = (await db.execute(select(StarChannel.id, StarChannel.name, StarChannel.kind)
                                 .where(StarChannel.star_id == star.id))).all()
    visible = {cid: name for cid, name, _ in channels if cid not in hidden}
    rooms = {cid: name for cid, name, kind in channels if kind == "planet" and cid in visible}
    return Scope(star, member, tz, visible, rooms,
                 recordings_where=await meeting_privacy.recording_filter(db, star.id, member.user_id))


async def names(db: AsyncSession, sc: Scope, user_ids: set[str]) -> dict[str, str]:
    """Имена как в Звезде: псевдоним, иначе имя профиля. Кэшируются на время одного вопроса."""
    missing = {uid for uid in user_ids if uid and uid not in sc.names}
    if missing:
        rows = await db.execute(select(User, StarMember.pseudonym).outerjoin(
            StarMember, (StarMember.user_id == User.id) & (StarMember.star_id == sc.star.id)
        ).where(User.id.in_(missing)))
        for user, pseudonym in rows:
            sc.names[user.id] = pseudonym or user.display_name
    return {uid: sc.names.get(uid, "Удалённый пользователь") for uid in user_ids if uid}


def room_ids(sc: Scope, room: str | None) -> list[str] | None:
    """id комнат с этим названием; None — комната не названа (все видимые)."""
    if not room:
        return None
    target = normalize(room)
    exact = [cid for cid, name in sc.rooms.items() if normalize(name) == target]
    if exact:
        return exact
    return [cid for cid, name in sc.rooms.items() if target in normalize(name) or normalize(name) in target]


# --- посещения ---

async def room_visits(db: AsyncSession, sc: Scope, step: Step) -> Finding:
    if not can_see_visits(sc.member):
        text = "История посещений комнат видна только владельцу и админам Звезды."
        return Finding(step.tool, {"denied": text}, {"type": "notice", "text": text})
    start, end = utc_range(step, sc.tz)
    query = select(RoomVisit).where(RoomVisit.star_id == sc.star.id)
    ids = room_ids(sc, step.room)
    if ids is not None:
        if not ids:
            text = f"Комнату «{step.room}» не нашёл среди доступных вам."
            return Finding(step.tool, {"room": step.room, "not_found": text}, {"type": "notice", "text": text})
        query = query.where(RoomVisit.channel_id.in_(ids))
    if end:
        query = query.where(RoomVisit.joined_at < end)
    if start:
        query = query.where(or_(RoomVisit.left_at.is_(None), RoomVisit.left_at >= start))
    visits = (await db.scalars(query.order_by(RoomVisit.joined_at).limit(2000))).all()
    # Комнаты, которые сейчас закрыты от спросившего, не показываем; удалённые админ видит, как в истории.
    known = {cid for cid in (await db.scalars(select(StarChannel.id).where(StarChannel.star_id == sc.star.id)))}
    visits = [v for v in visits if v.channel_id in sc.channels or v.channel_id not in known]
    people_names = await names(db, sc, {v.user_id for v in visits if v.user_id})
    now = datetime.now(timezone.utc)
    people: dict[str, dict] = {}
    for visit in visits:
        # Гостю по ссылке пометку «(гость)» ставят уже при входе (app/api/guests.py).
        guest = (visit.guest_name or "Гость").removesuffix(" (гость)")
        name = people_names.get(visit.user_id) if visit.user_id else f"{guest} (гость)"
        if step.person and normalize(step.person) not in normalize(name or ""):
            continue
        key = visit.user_id or f"guest:{visit.guest_name}"
        left = visit.left_at or now
        lo, hi = max(visit.joined_at, start) if start else visit.joined_at, min(left, end) if end else left
        person = people.setdefault(key, {"name": name, "guest": not visit.user_id, "visits": 0, "minutes": 0,
                                         "first_at": visit.joined_at, "last_at": visit.left_at, "now": False,
                                         "rooms": []})
        person["visits"] += 1
        person["minutes"] += max(0, int((hi - lo).total_seconds() // 60))
        person["first_at"] = min(person["first_at"], visit.joined_at)
        room_name = sc.channels.get(visit.channel_id, visit.channel_name)
        if room_name not in person["rooms"]:
            person["rooms"].append(room_name)
        if visit.left_at is None:
            person["now"] = True
        elif person["last_at"] is None or visit.left_at > person["last_at"]:
            person["last_at"] = visit.left_at
    ordered = sorted(people.values(), key=lambda p: p["first_at"])[:MAX_ITEMS]
    room_title = ", ".join(sc.rooms[cid] for cid in ids) if ids else "Все комнаты"
    facts = {"room": room_title, **period_facts(step), "people_count": len(people),
             "visits_count": sum(p["visits"] for p in people.values()),
             "people": [{"name": p["name"], "visits": p["visits"], "minutes": p["minutes"],
                         "first_in": local(p["first_at"], sc.tz),
                         "last_out": "ещё в комнате" if p["now"] else local(p["last_at"], sc.tz),
                         **({"rooms": p["rooms"]} if ids is None else {})} for p in ordered]}
    card = {"type": "visits", "room": room_title, **period_card(step), "people": [
        {"name": p["name"], "guest": p["guest"], "visits": p["visits"], "minutes": p["minutes"],
         "first_at": iso(p["first_at"]), "last_at": iso(p["last_at"]), "now": p["now"],
         "rooms": p["rooms"] if ids is None else []} for p in ordered]}
    return Finding(step.tool, facts, card)


# --- записи встреч ---

def _minutes(rec: RoomRecording) -> int | None:
    if not rec.ended_at:
        return None
    return max(0, int(((rec.ended_at - rec.started_at).total_seconds() - (rec.paused_seconds or 0)) // 60))


def _recording_title(rec: RoomRecording, booking_title: str | None) -> str:
    return rec.title or booking_title or (f"Запись {rec.label}" if rec.label else "Запись встречи")


def _recordings_query(sc: Scope):
    return select(RoomRecording, StarBooking.title).outerjoin(
        StarBooking, StarBooking.id == RoomRecording.booking_id
    ).where(RoomRecording.star_id == sc.star.id, RoomRecording.channel_id.in_(list(sc.rooms)),
            RoomRecording.status.in_(("finished", "expired")), RoomRecording.message_id.is_not(None),
            sc.recordings_where)


async def _recording_extras(db: AsyncSession, ids: list[str]) -> tuple[dict, set, set]:
    if not ids:
        return {}, set(), set()
    people: dict[str, list[RecordingParticipant]] = {}
    for person in await db.scalars(select(RecordingParticipant).where(RecordingParticipant.recording_id.in_(ids))
                                   .order_by(RecordingParticipant.name)):
        people.setdefault(person.recording_id, []).append(person)
    recaps = set(await db.scalars(select(MeetingRecap.recording_id).where(MeetingRecap.recording_id.in_(ids))))
    texts = set(await db.scalars(select(RecordingTranscript.recording_id).where(
        RecordingTranscript.recording_id.in_(ids), RecordingTranscript.status == "ready")))
    texts |= set(await db.scalars(select(RecordingTracks.recording_id).where(
        RecordingTracks.recording_id.in_(ids), RecordingTracks.status == "ready")))
    return people, recaps, texts


async def recordings(db: AsyncSession, sc: Scope, step: Step) -> Finding:
    start, end = utc_range(step, sc.tz)
    query = _recordings_query(sc)
    ids = room_ids(sc, step.room)
    if ids is not None:
        query = query.where(RoomRecording.channel_id.in_(ids or [""]))
    if start:
        query = query.where(RoomRecording.started_at >= start)
    if end:
        query = query.where(RoomRecording.started_at < end)
    rows = (await db.execute(query.order_by(RoomRecording.started_at.desc()).limit(MAX_ITEMS + 1))).all()
    more = len(rows) > MAX_ITEMS
    rows = rows[:MAX_ITEMS]
    people, recaps, texts = await _recording_extras(db, [rec.id for rec, _ in rows])
    items = [{
        "id": rec.id, "title": _recording_title(rec, booking), "room": sc.rooms[rec.channel_id],
        "channel_id": rec.channel_id, "message_id": rec.message_id, "started_at": iso(rec.started_at),
        "minutes": _minutes(rec), "participants": [p.name for p in people.get(rec.id, [])],
        "recap": rec.id in recaps, "transcript": rec.id in texts, "files_deleted": rec.status == "expired",
    } for rec, booking in rows]
    facts = {**period_facts(step), "room": ", ".join(sc.rooms[c] for c in ids) if ids else None,
             "count": len(items), "more_than_shown": more, "recordings": [
                 {"title": i["title"], "room": i["room"], "started": local(datetime.fromisoformat(i["started_at"]), sc.tz),
                  "minutes": i["minutes"], "participants": i["participants"], "has_recap": i["recap"],
                  "has_transcript": i["transcript"], "files_deleted": i["files_deleted"]} for i in items]}
    return Finding(step.tool, facts, {"type": "recordings", **period_card(step), "more": more, "items": items})


# --- одна встреча ---

async def _transcript(db: AsyncSession, recording_id: str) -> str:
    text = await db.scalar(select(RecordingTranscript.text).where(
        RecordingTranscript.recording_id == recording_id, RecordingTranscript.status == "ready"))
    tracks = await db.scalar(select(RecordingTracks.status).where(RecordingTracks.recording_id == recording_id))
    if tracks == "ready":
        try:
            # Расшифровка по участникам — с именами, она полезнее общей.
            text = await asyncio.to_thread(recording_tracks.read_transcript, recording_id) or text
        except (OSError, ValueError):
            pass
    return text or ""


def _recap_out(recap: MeetingRecap | RoomMeetingRecap, people: dict[str, str]) -> dict:
    return {"title": recap.title, "decisions": recap.decisions, "actions": [
        {"title": str(action.get("title", "")), "assignee": people.get(action.get("assignee_id") or ""),
         "due_on": action.get("due_on")} for action in recap.actions]}


async def meeting(db: AsyncSession, sc: Scope, step: Step) -> Finding:
    start, end = utc_range(step, sc.tz)
    candidates: list[tuple[float, str, object]] = []
    query = select(RoomRecording, StarBooking.title, MeetingRecap.title).outerjoin(
        StarBooking, StarBooking.id == RoomRecording.booking_id
    ).outerjoin(MeetingRecap, MeetingRecap.recording_id == RoomRecording.id).where(
        RoomRecording.star_id == sc.star.id, RoomRecording.channel_id.in_(list(sc.rooms)),
        RoomRecording.status.in_(("finished", "expired")), RoomRecording.message_id.is_not(None),
        sc.recordings_where)
    ids = room_ids(sc, step.room)
    if ids is not None:
        query = query.where(RoomRecording.channel_id.in_(ids or [""]))
    if start:
        query = query.where(RoomRecording.started_at >= start)
    if end:
        query = query.where(RoomRecording.started_at < end)
    # Без названия — самая свежая встреча: оценка растёт со временем начала.
    latest = not step.title
    for rec, booking, recap_title in await db.execute(query.order_by(RoomRecording.started_at.desc()).limit(3000)):
        titles = (_recording_title(rec, booking), booking or "", recap_title or "")
        score = rec.started_at.timestamp() if latest else max(similarity(step.title, t) for t in titles)
        candidates.append((score, "recording", (rec, booking)))
    room_recaps = select(RoomMeetingRecap).where(RoomMeetingRecap.room_id.in_(ids if ids is not None else list(sc.rooms)))
    room_recap_rows = (await db.scalars(room_recaps.order_by(RoomMeetingRecap.created_at.desc()).limit(2000))).all()
    allowed = await meeting_privacy.visible_room_recaps(db, sc.star.id, list(room_recap_rows), sc.member.user_id)
    for recap in room_recap_rows:
        if (recap.room_id, recap.id) not in allowed:
            continue
        moment = recap.starts_at or recap.created_at
        if (start and moment < start) or (end and moment >= end):
            continue
        score = moment.timestamp() if latest else similarity(step.title, recap.title)
        candidates.append((score, "room_recap", recap))
    candidates = sorted((c for c in candidates if latest or c[0] >= 0.55), key=lambda c: -c[0])
    if not candidates:
        text = (f"Встречу «{step.title}» не нашёл в доступных вам комнатах." if step.title
                else "Записанных встреч с итогами в доступных вам комнатах не нашёл.")
        return Finding(step.tool, {"title": step.title, "not_found": text}, {"type": "notice", "text": text})

    score, kind, found = candidates[0]
    others = [] if latest else [
        (_recording_title(*c[2]) if c[1] == "recording" else c[2].title) for c in candidates[1:4]]
    if kind == "recording":
        rec, booking = found
        participants = [p.name for p in await db.scalars(select(RecordingParticipant).where(
            RecordingParticipant.recording_id == rec.id).order_by(RecordingParticipant.name))]
        recap = await db.get(MeetingRecap, rec.id)
        people = await names(db, sc, {a.get("assignee_id") for a in (recap.actions if recap else [])} - {None})
        transcript = await _transcript(db, rec.id)
        card = {"type": "meeting", "title": _recording_title(rec, booking), "room": sc.rooms[rec.channel_id],
                "channel_id": rec.channel_id, "message_id": rec.message_id, "recording_id": rec.id,
                "room_recap_id": None, "started_at": iso(rec.started_at), "minutes": _minutes(rec),
                "participants": participants, "recap": _recap_out(recap, people) if recap else None,
                "transcript": bool(transcript), "others": others}
    else:
        recap = found
        booking = await db.get(StarBooking, recap.booking_id) if recap.booking_id else None
        attendees = list(dict.fromkeys(([booking.created_by] if booking and booking.created_by else [])
                                       + (booking.attendees if booking else [])))
        people = await names(db, sc, set(attendees) | {a.get("assignee_id") for a in recap.actions} - {None})
        transcript = ""
        card = {"type": "meeting", "title": recap.title, "room": sc.rooms[recap.room_id],
                "channel_id": recap.room_id, "message_id": None, "recording_id": None, "room_recap_id": recap.id,
                "started_at": iso(recap.starts_at or recap.created_at),
                "minutes": int((recap.ends_at - recap.starts_at).total_seconds() // 60)
                if recap.starts_at and recap.ends_at else None,
                "participants": [people[uid] for uid in attendees if uid in people],
                "participants_source": "booking", "recap": _recap_out(recap, people), "transcript": False,
                "others": others}
    facts = {"title": card["title"], "room": card["room"], "matched": "последняя встреча" if latest else "по названию",
             "started": local(datetime.fromisoformat(card["started_at"]), sc.tz), "minutes": card["minutes"],
             "participants": card["participants"],
             "participants_note": "приглашённые в брони" if card.get("participants_source") else "были на записи",
             "recap": card["recap"], "other_similar_meetings": others,
             "transcript": transcript[:MAX_TRANSCRIPT] or None,
             "transcript_cut": len(transcript) > MAX_TRANSCRIPT}
    return Finding(step.tool, facts, card)


# --- участники Звезды ---

async def members_joined(db: AsyncSession, sc: Scope, step: Step) -> Finding:
    start, end = utc_range(step, sc.tz)
    query = select(StarMember).where(StarMember.star_id == sc.star.id, StarMember.role != "visitor")
    if start:
        query = query.where(StarMember.joined_at >= start)
    if end:
        query = query.where(StarMember.joined_at < end)
    members = (await db.scalars(query.order_by(StarMember.joined_at.desc()))).all()
    people = await names(db, sc, {m.user_id for m in members[:MAX_ITEMS]})
    items = [{"name": people[m.user_id], "joined_at": iso(m.joined_at), "role": m.role} for m in members[:MAX_ITEMS]]
    total = await db.scalar(select(func.count()).select_from(StarMember).where(
        StarMember.star_id == sc.star.id, StarMember.role != "visitor"))
    facts = {**period_facts(step), "joined_count": len(members), "members_now": total or 0,
             "note": "Считаются те, кто состоит в Звезде сейчас; вышедшие не учитываются.",
             "joined": [{"name": i["name"], "joined": local(datetime.fromisoformat(i["joined_at"]), sc.tz)}
                        for i in items]}
    card = {"type": "members", **period_card(step), "count": len(members), "total": total or 0, "items": items}
    return Finding(step.tool, facts, card)


# --- списанное время ---

def spell_minutes(minutes: int) -> str:
    hours, rest = divmod(minutes, 60)
    return " ".join([*([f"{hours} ч"] if hours else []), *([f"{rest} мин"] if rest or not hours else [])])


def _task_time_text(total: int, tasks: list[dict], people: list[dict]) -> str:
    if not tasks:
        return "Время на задачи не списывали."
    lines = [f"Всего списано {spell_minutes(total)}.", "",
             *(f"- {task['title']}: {spell_minutes(task['minutes'])}" for task in tasks[:10])]
    if len(tasks) > 10:
        lines.append(f"- и ещё задач: {len(tasks) - 10}")
    who = ", ".join(f"{person['name']} ({spell_minutes(person['minutes'])})" for person in people[:10])
    return "\n".join([*lines, "", f"Списывали: {who}{' и другие' if len(people) > 10 else ''}."])


async def task_time(db: AsyncSession, sc: Scope, step: Step) -> Finding:
    """Задачи и списанное на них время видны всем участникам Звезды, как в разделе «Задачи»."""
    start, end = utc_range(step, sc.tz)
    query = select(StarTaskTime, StarTask).join(StarTask, StarTask.id == StarTaskTime.task_id).where(
        StarTask.star_id == sc.star.id)
    if start:
        query = query.where(StarTaskTime.created_at >= start)
    if end:
        query = query.where(StarTaskTime.created_at < end)
    rows = (await db.execute(query.order_by(StarTaskTime.created_at.desc(), StarTaskTime.id))).all()
    if step.title:
        scores = {task.id: similarity(step.title, task.title) for _, task in rows}
        best = max(scores.values(), default=0)
        # Точное название важнее похожих; иначе берём все похожие.
        rows = [(entry, task) for entry, task in rows if scores[task.id] >= (1 if best == 1 else 0.55)]
    people_names = await names(db, sc, {entry.user_id for entry, _ in rows if entry.user_id})
    mine = normalize(step.person or "") in {"я", "мной", "мною"}
    tasks: dict[str, dict] = {}
    people: dict[str, dict] = {}
    entries: list[dict] = []
    total = count = 0
    for entry, task in rows:
        name = people_names[entry.user_id] if entry.user_id else "Удалённый пользователь"
        if mine and entry.user_id != sc.member.user_id:
            continue
        if step.person and not mine and normalize(step.person) not in normalize(name):
            continue
        total += entry.minutes
        count += 1
        tasks.setdefault(task.id, {"title": task.title, "minutes": 0, "status": task.status,
                                   "estimate_hours": task.estimate_hours})["minutes"] += entry.minutes
        people.setdefault(entry.user_id or "", {"name": name, "minutes": 0})["minutes"] += entry.minutes
        if len(entries) < 30:
            entries.append({"task": task.title, "name": name, "minutes": entry.minutes,
                            "logged": local(entry.created_at, sc.tz), "comment": entry.comment})
    by_task = sorted(tasks.values(), key=lambda t: -t["minutes"])
    by_person = sorted(people.values(), key=lambda p: -p["minutes"])
    facts = {**period_facts(step), "task": step.title, "person": step.person, "total_minutes": total,
             "entries_count": count, "tasks_count": len(by_task), "tasks": by_task[:MAX_ITEMS],
             "people": by_person[:MAX_ITEMS], "latest_entries": entries,
             "note": "Период — по дате, когда время списали. Задачи без списаний сюда не входят."}
    card = {"type": "task_time", **period_card(step), "minutes": total, "count": len(by_task),
            "more": len(by_task) > MAX_ITEMS, "items": by_task[:MAX_ITEMS], "people": by_person[:MAX_ITEMS]}
    return Finding(step.tool, facts, card, _task_time_text(total, by_task, by_person))


EXECUTORS = {"room_visits": room_visits, "recordings": recordings, "meeting": meeting,
             "members_joined": members_joined, "task_time": task_time}
