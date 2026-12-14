"""История разговора со Звездочётом: у каждого человека в каждой Звезде своя, видна только ему."""
import uuid
from datetime import datetime

from sqlalchemy import JSON, DateTime, ForeignKey, Index, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.models.star import _now


class StargazerExchange(Base):
    __tablename__ = "stargazer_exchanges"
    __table_args__ = (Index("ix_stargazer_exchanges_owner", "star_id", "user_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), nullable=False)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    question: Mapped[str] = mapped_column(Text, nullable=False)
    answer: Mapped[str] = mapped_column(Text, nullable=False)
    # Как в ответе API: номера источников и карточки с данными на момент вопроса.
    sources: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    cards: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)
