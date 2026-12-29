"""Выгрузка обращений из «Чёрной дыры» в файл Excel: одно обращение — одна строка.

Вложения в файл не попадают, только их названия: ссылки и ключи к ним наружу не отдаём.
"""

from __future__ import annotations

import io
import json
from dataclasses import dataclass, field
from datetime import datetime, tzinfo

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font
from openpyxl.utils import get_column_letter

from app.core import support

MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
# Больше знаков Excel в одной ячейке не хранит.
CELL_MAX = 32767
CUT = "\n… переписка обрезана: в ячейку Excel больше не помещается"

COLUMNS = (
    ("№", 7), ("Тип", 14), ("Статус", 24), ("Создано", 17), ("Обновлено", 17), ("Автор", 24),
    ("Ник", 20), ("Обращение", 70), ("Картинок", 10), ("Переписка", 90),
)


@dataclass
class Line:
    """Реплика переписки."""

    who: str
    at: datetime
    payload: str


@dataclass
class Row:
    number: int
    kind: str
    status: str
    created_at: datetime
    updated_at: datetime
    author: str
    username: str
    text: str
    images: int
    lines: list[Line] = field(default_factory=list)


def message_text(payload: str) -> str:
    """Сообщение словами: вместо вложения — что это было, без ссылок и ключей."""
    album = support.album_ref(payload)
    if album:
        images, text = album
        label = "[картинка]" if len(images) == 1 else f"[картинки: {len(images)}]"
        return f"{label} {text}".strip()
    if payload.startswith("FILE1:"):
        try:
            name = json.loads(payload[len("FILE1:"):])["name"]
        except (ValueError, KeyError, TypeError):
            name = None
        return f"[файл: {name}]" if isinstance(name, str) and name else "[файл]"
    for prefix, label in (
        ("VOC1:", "[голосовое сообщение]"),
        ("STK1:", "[стикер]"),
        (support.TICKET_PREFIX, "[карточка обращения]"),
        (support.IMAGE_PREFIX, "[картинка]"),
        (support.ALBUM_PREFIX, "[картинки]"),
    ):
        if payload.startswith(prefix):
            return label
    return payload


def _clean(text: str) -> str:
    text = ILLEGAL_CHARACTERS_RE.sub("", text)
    return text if len(text) <= CELL_MAX else text[: CELL_MAX - len(CUT)] + CUT


def workbook(rows: list[Row], tz: tzinfo) -> bytes:
    book = Workbook(write_only=True)
    sheet = book.create_sheet("Обращения")
    sheet.freeze_panes = "A2"
    for index, (_, width) in enumerate(COLUMNS, start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(COLUMNS))}{len(rows) + 1}"

    top = Alignment(vertical="top", wrap_text=True)

    def cell(value, *, head: bool = False):
        out = WriteOnlyCell(sheet)
        if isinstance(value, datetime):
            # Excel не хранит часовой пояс — пишем местное время того, кто выгружает.
            out.value = value.astimezone(tz).replace(tzinfo=None, microsecond=0)
            out.number_format = "DD.MM.YYYY HH:MM"
        elif isinstance(value, str):
            out.value = _clean(value)
            # Текст людей — всегда текст: «=…» в обращении не должно стать формулой.
            out.data_type = "s"
        else:
            out.value = value
        out.alignment = top
        if head:
            out.font = Font(bold=True)
        return out

    sheet.append([cell(title, head=True) for title, _ in COLUMNS])
    for row in rows:
        talk = "\n".join(
            f"[{line.at.astimezone(tz):%d.%m.%Y %H:%M}] {line.who}: {message_text(line.payload)}" for line in row.lines
        )
        sheet.append([
            cell(value)
            for value in (
                row.number, support.KINDS.get(row.kind, row.kind), support.STATUSES.get(row.status, row.status),
                row.created_at, row.updated_at, row.author, row.username, message_text(row.text), row.images, talk,
            )
        ])
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()
