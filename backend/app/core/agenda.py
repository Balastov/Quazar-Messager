"""Повестка встречи: текст с разметкой, списками и чек-листами в брони комнаты.

Чек-лист — пункт списка с «[ ]» или «[x]»: «- [ ] Бюджет», «1. [x] Итоги прошлой недели»
(так же внутри цитаты «> - [ ] …»). Клиент рисует их галочками (web/src/chat/markdown.ts, tasks).

Кто правит повестку целиком: автор брони, модераторы, админы и владелец Звезды, а во время
встречи — ещё и главный в комнате. Отмечать пункты во время встречи может и любой участник
Звезды, кто сейчас в комнате. «Во время встречи» — от MEETING_EARLY до начала и до
MEETING_LATE после конца: встречи начинают чуть раньше и затягивают.
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta

from app.core import floors as floors_svc
from app.core import stars as rules
from app.core import voice
from app.models.star import StarBooking, StarMember

MAX_AGENDA = 10_000
MEETING_EARLY = timedelta(minutes=15)
MEETING_LATE = timedelta(minutes=30)

# Префикс (цитата, отступ, маркер списка), отметка и текст пункта.
TASK_RE = re.compile(r"^((?:> ?)*[ \t]*(?:[-*•]|\d{1,4}[.)]) +)\[([ xX])\](.*)$")


def clean(text: str) -> str:
    """Переводы строк — «\\n», пустые строки по краям убраны."""
    return text.replace("\r\n", "\n").replace("\r", "\n").strip("\n")


def meeting_now(booking: StarBooking, now: datetime) -> bool:
    return booking.starts_at - MEETING_EARLY <= now <= booking.ends_at + MEETING_LATE


def can_edit(me: StarMember, booking: StarBooking, now: datetime) -> bool:
    """Править повестку целиком."""
    if me.role == floors_svc.VISITOR:
        return False
    if booking.created_by == me.user_id or rules.is_staff(me.role):
        return True
    return meeting_now(booking, now) and voice.host(booking.channel_id) == me.user_id


def can_check(me: StarMember, booking: StarBooking, now: datetime) -> bool:
    """Отмечать пункты чек-листа."""
    if can_edit(me, booking, now):
        return True
    if me.role == floors_svc.VISITOR or not meeting_now(booking, now):
        return False
    return any(p.user_id == me.user_id for p in voice.participants(booking.channel_id))


def _item(line: str) -> str | None:
    m = TASK_RE.match(line)
    return m.group(3).strip() if m else None


def toggle(text: str, line: int, item: str, checked: bool) -> str | None:
    """Отметить пункт: строка line, если там этот пункт; иначе — единственный пункт с таким текстом
    (повестку могли поправить, и строки сдвинулись). Не нашли однозначно — None."""
    lines = text.split("\n")
    item = item.strip()
    target = line if 0 <= line < len(lines) and _item(lines[line]) == item else None
    if target is None:
        found = [i for i, value in enumerate(lines) if _item(value) == item]
        if len(found) != 1:
            return None
        target = found[0]
    m = TASK_RE.match(lines[target])
    assert m
    lines[target] = f"{m.group(1)}[{'x' if checked else ' '}]{m.group(3)}"
    return "\n".join(lines)
