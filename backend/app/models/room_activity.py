"""Общие активности голосовой комнаты. Доска и часы сохраняются после переподключения."""

import uuid
from datetime import datetime, timezone

from sqlalchemy import DateTime, Float, ForeignKey, Integer, JSON, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class RoomActivity(Base):
    __tablename__ = "room_activities"

    channel_id: Mapped[str] = mapped_column(ForeignKey("star_channels.id", ondelete="CASCADE"), primary_key=True)
    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Устарело: один показывающий с указателями. Пишем первого из pointer_sharers для старых клиентов.
    pointers_sharer_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # Кто из показывающих экран разрешил указатели на своём показе (в рабочей Комнате их двое).
    pointer_sharers: Mapped[list] = mapped_column(JSON, nullable=False, default=list, server_default="[]")
    board: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    focus: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    video: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)


class RoomVideo(Base):
    __tablename__ = "room_videos"

    file_id: Mapped[str] = mapped_column(ForeignKey("star_files.id", ondelete="CASCADE"), primary_key=True)
    channel_id: Mapped[str] = mapped_column(ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True)
    duration: Mapped[float | None] = mapped_column(Float, nullable=True)


class RoomVideoLink(Base):
    """Ролик с другого сайта в общей очереди: само видео в Quazar не хранится (app/core/video_links.py)."""

    __tablename__ = "room_video_links"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    channel_id: Mapped[str] = mapped_column(ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True)
    added_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    provider: Mapped[str] = mapped_column(String(16), nullable=False)
    ref: Mapped[str] = mapped_column(String(2048), nullable=False)
    url: Mapped[str] = mapped_column(String(2048), nullable=False)
    # Пусто — сайт серверу не ответил; название сообщит плеер первого, кто откроет ролик.
    title: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    duration: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
