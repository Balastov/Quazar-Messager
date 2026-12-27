from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.models.star import _now


class RecapContent:
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    decisions: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # Порядок задаётся редактором. task_id записывает только сервер после создания задачи.
    actions: Mapped[list[dict]] = mapped_column(JSON, nullable=False, default=list)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    published_version: Mapped[int | None] = mapped_column(Integer)
    published_channel_id: Mapped[str | None] = mapped_column(ForeignKey("star_channels.id", ondelete="SET NULL"))
    published_message_id: Mapped[str | None] = mapped_column(ForeignKey("star_messages.id", ondelete="SET NULL"))


class MeetingRecap(RecapContent, Base):
    __tablename__ = "meeting_recaps"

    recording_id: Mapped[str] = mapped_column(ForeignKey("room_recordings.id", ondelete="CASCADE"), primary_key=True)


class RoomMeetingRecap(RecapContent, Base):
    __tablename__ = "room_meeting_recaps"
    __table_args__ = (Index("ix_room_recap_list", "room_id", "created_at", "id"),)

    room_id: Mapped[str] = mapped_column(ForeignKey("star_channels.id", ondelete="CASCADE"), primary_key=True)
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    booking_id: Mapped[str | None] = mapped_column(ForeignKey("star_bookings.id", ondelete="SET NULL"))
    starts_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    # Закрытые итоги: видят автор, организатор и участники брони, владелец Звезды и администратор Квазара.
    hidden: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")


class RecapDraft(Base):
    """Черновик итогов от AI по расшифровке записи. Не публикуется сам — человек проверяет и сохраняет."""
    __tablename__ = "recap_drafts"

    recording_id: Mapped[str] = mapped_column(ForeignKey("room_recordings.id", ondelete="CASCADE"), primary_key=True)
    # queued | running | ready | failed
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="queued", index=True)
    # speakers — расшифровка по участникам (с именами), mixed — прежняя общая по звуку.
    source: Mapped[str] = mapped_column(String(16), nullable=False)
    requested_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    content: Mapped[dict | None] = mapped_column(JSON)
    error: Mapped[str | None] = mapped_column(String(300))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now, nullable=False)

