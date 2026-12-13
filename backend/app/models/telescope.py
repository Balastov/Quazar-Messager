from sqlalchemy import ForeignKey, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class TelescopeChat(Base):
    __tablename__ = "telescope_chats"

    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    owui_user_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    chat_id: Mapped[str] = mapped_column(String(128), primary_key=True)


class TelescopeAccount(Base):
    """Учётка OWUI закреплена за id пользователя Квазара: смена имени её не переносит."""

    __tablename__ = "telescope_accounts"
    __table_args__ = (UniqueConstraint("star_id", "user_id"),)

    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), primary_key=True)
    # Почта OWUI в нижнем регистре (casefold), как в настройках пилота.
    owui_email: Mapped[str] = mapped_column(String(254), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
