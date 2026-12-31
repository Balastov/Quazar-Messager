"""Посещения комнат (Планет): кто, когда вошёл и вышел и чем закончился визит. Хранятся ROOM_VISITS_DAYS дней."""
import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, String, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class RoomVisit(Base):
    __tablename__ = "room_visits"
    __table_args__ = (
        Index("ix_room_visits_user_joined", "user_id", "joined_at"),
        Index("ix_room_visits_star_joined", "star_id", "joined_at"),
        # Открытые визиты ищем при каждом входе и выходе.
        Index("ix_room_visits_open", "channel_id", "identity", postgresql_where=text("left_at IS NULL")),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), nullable=False)
    # Без внешнего ключа: комнату удалили — история посещений остаётся (с названием на тот момент).
    channel_id: Mapped[str] = mapped_column(String(36), nullable=False)
    channel_name: Mapped[str] = mapped_column(String(100), nullable=False, default="")
    # identity в LiveKit: id пользователя или guest-… у гостя по ссылке.
    identity: Mapped[str] = mapped_column(String(80), nullable=False)
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    # Человек из «Путеводной» (app/models/guide.py).
    person_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_people.id", ondelete="SET NULL"), nullable=True, index=True
    )
    guest_name: Mapped[str | None] = mapped_column(String(80), nullable=True)
    # Вошёл по гостевой ссылке под своим аккаунтом, не будучи участником Звезды.
    visitor: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    left_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Чем закончился визит — коды в app/core/room_visits.py; detail — причина от LiveKit как есть.
    end_reason: Mapped[str | None] = mapped_column(String(24), nullable=True)
    end_detail: Mapped[str | None] = mapped_column(String(40), nullable=True)
