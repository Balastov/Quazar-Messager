from sqlalchemy import ForeignKey, Integer, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class MeetingRecap(Base):
    __tablename__ = "meeting_recaps"

    recording_id: Mapped[str] = mapped_column(ForeignKey("room_recordings.id", ondelete="CASCADE"), primary_key=True)
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    decisions: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # Порядок задаётся редактором. task_id записывает только сервер после создания задачи.
    actions: Mapped[list[dict]] = mapped_column(JSON, nullable=False, default=list)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    published_version: Mapped[int | None] = mapped_column(Integer)
    published_channel_id: Mapped[str | None] = mapped_column(ForeignKey("star_channels.id", ondelete="SET NULL"))
    published_message_id: Mapped[str | None] = mapped_column(ForeignKey("star_messages.id", ondelete="SET NULL"))
