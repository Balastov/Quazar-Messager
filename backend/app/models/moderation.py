"""Блокировки и жалобы на пользователей."""

import uuid
from datetime import datetime, timezone

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, String, Text, false
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


def _now() -> datetime:
    return datetime.now(timezone.utc)


# Что именно заблокировано (app/core/blocks.py). «Полная» ставит все и не даёт их снимать по одному.
BLOCK_SCOPES = ("calls", "dm", "satellites", "rooms")


class UserBlock(Base):
    """blocker больше не получает от blocked то, что отмечено флагами.

    calls — личные звонки; dm — личные сообщения, реакции и «печатает…» в личном чате;
    satellites — сообщения и упоминания в Спутниках; rooms — голос, экран и чат в Планетах/Комнатах.
    full — полная блокировка: все флаги стоят, по одному их не снять.
    """

    __tablename__ = "user_blocks"

    blocker_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    blocked_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    full: Mapped[bool] = mapped_column("full_block", Boolean, nullable=False, default=True, server_default=false())
    calls: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=false())
    dm: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=false())
    satellites: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=false())
    rooms: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=false())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class UserReport(Base):
    """Жалоба. Переписка зашифрована, поэтому сообщения прикладывает сам пожаловавшийся."""

    __tablename__ = "user_reports"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    reporter_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    target_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    chat_id: Mapped[str | None] = mapped_column(
        ForeignKey("chats.id", ondelete="SET NULL"), nullable=True
    )
    # spam | abuse | fraud | other
    reason: Mapped[str] = mapped_column(String(16), nullable=False)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    # [{"sender": "them" | "me", "at": iso, "text": "…"}] — расшифрованные клиентом.
    evidence: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    # Разобрана в «Чёрной дыре»: когда и кем.
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    resolved_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)
