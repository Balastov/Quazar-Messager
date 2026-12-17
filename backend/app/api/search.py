"""Поиск по сообщениям Спутников и чатов комнат. Личные чаты сервер прочитать не может — их ищет клиент.

Слово находится по смыслу (русская морфология PostgreSQL: «сметы» найдёт «смета», «отчётов» — «отчет»)
и по началу слова, а также как часть текста (ILIKE — «0%» в «100%_скидка»). Оба способа идут по индексам
(миграция 0009: GIN по to_tsvector('russian', text) и по триграммам pg_trgm).
"""
import re

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy import exists, func, literal_column, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.stars import _as_star, _load_membership, _messages_out
from app.core import room_chat, shares
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.star import StarChannel, StarFile, StarMessage
from app.models.user import User
from app.schemas.star import StarMessageOut

router = APIRouter(prefix="/stars", tags=["stars"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]


# Конфигурация полнотекстового поиска: та же, что в индексе ix_star_messages_text_fts.
FTS_CONFIG = "russian"
_TOKEN = re.compile(r"\w+")
# Константой в тексте запроса, а не параметром: иначе планировщик не узнаёт выражение индекса.
_CONFIG = literal_column(f"'{FTS_CONFIG}'::regconfig")


def _fts_query(word: str) -> str | None:
    """Слово запроса → to_tsquery: каждая часть слова по началу (сметы → смет:*). Только буквы и цифры."""
    parts = _TOKEN.findall(word.lower())
    return " & ".join(f"{part}:*" for part in parts) or None


def _like(word: str) -> str:
    escaped = word.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


@router.get("/{star_id}/search", response_model=list[StarMessageOut])
async def search_messages(
    star_id: str,
    current_user: CurrentUser,
    db: Db,
    q: str = Query(..., min_length=2, max_length=100),
    channel_id: str | None = None,
    before: datetime | None = None,
    limit: int = Query(30, ge=1, le=50),
):
    """Все слова запроса — в тексте сообщения или в названии его файла (без учёта регистра).
    Свежие первыми; ответы в ветках — тоже (у них есть thread_id)."""
    star, me = await _load_membership(db, star_id, current_user.id)
    query = (
        select(StarMessage, User)
        .outerjoin(User, User.id == StarMessage.sender_id)
        .join(StarChannel, StarChannel.id == StarMessage.channel_id)
        .where(
            # Свои Спутники и общие, подключённые к этой Звезде.
            or_(StarMessage.star_id == star_id, StarMessage.channel_id.in_(await shares.shared_channel_ids(db, star_id))),
            StarChannel.kind.in_(("satellite", "planet")),
            StarMessage.kind != "system",
        )
    )
    # Чаты комнат, куда человек не может войти, в поиск не попадают.
    hidden = await room_chat.hidden_rooms(db, star, me)
    if hidden:
        query = query.where(StarMessage.channel_id.not_in(hidden))
    vector = func.to_tsvector(_CONFIG, StarMessage.text)
    for word in q.split()[:8]:
        pattern = _like(word)
        has_file = exists().where(StarFile.message_id == StarMessage.id, StarFile.name.ilike(pattern, escape="\\"))
        found = [StarMessage.text.ilike(pattern, escape="\\"), has_file]
        if fts := _fts_query(word):
            tsquery = func.to_tsquery(_CONFIG, fts)
            # Слово из одних стоп-слов («и», «в») само ничего не сужает.
            found += [vector.op("@@")(tsquery), func.numnode(tsquery) == 0]
        query = query.where(or_(*found))
    if channel_id:
        query = query.where(StarMessage.channel_id == channel_id)
    if before:
        query = query.where(StarMessage.created_at < before)
    rows = await db.execute(query.order_by(StarMessage.created_at.desc()).limit(limit))
    return _as_star(await _messages_out(db, list(rows.tuples()), current_user.id, star_id=star_id), star_id)
