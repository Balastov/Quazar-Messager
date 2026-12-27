from datetime import date, datetime

from sqlalchemy import CheckConstraint, Date, DateTime, ForeignKey, Index, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.models.star import _now


class StarTask(Base):
    __tablename__ = "star_tasks"
    __table_args__ = (
        CheckConstraint("status IN ('open', 'in_progress', 'done')", name="ck_star_task_status"),
        Index("ix_star_task_list", "star_id", "created_at", "id"),
        Index("ix_star_task_bitrix_queue", "bitrix_status", "created_at", "id",
              postgresql_where=text("bitrix_status IN ('queued', 'sending')")),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), nullable=False)
    channel_id: Mapped[str | None] = mapped_column(ForeignKey("star_channels.id", ondelete="SET NULL"), index=True)
    source_message_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_messages.id", ondelete="SET NULL"), index=True
    )
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    assignee_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="open")
    due_on: Mapped[date | None] = mapped_column(Date)
    # Оценка в часах; дни (по 8 часов) — только способ её показать и ввести.
    estimate_hours: Mapped[int | None] = mapped_column(Integer)
    remind_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    bitrix_status: Mapped[str | None] = mapped_column(String(16))
    bitrix_revision: Mapped[int | None] = mapped_column(Integer)
    bitrix_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    bitrix_url: Mapped[str | None] = mapped_column(String(512))
    bitrix_error: Mapped[str | None] = mapped_column(Text)


class StarTaskTime(Base):
    """Списанное на задачу время. Записи ушедших остаются: по ним строится отчёт."""

    __tablename__ = "star_task_time"
    __table_args__ = (
        CheckConstraint("minutes > 0", name="ck_star_task_time_minutes"),
        Index("ix_star_task_time_task", "task_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    task_id: Mapped[str] = mapped_column(ForeignKey("star_tasks.id", ondelete="CASCADE"), nullable=False)
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    comment: Mapped[str] = mapped_column(String(500), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
