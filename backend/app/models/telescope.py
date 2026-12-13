from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class TelescopeChat(Base):
    __tablename__ = "telescope_chats"

    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    owui_user_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    chat_id: Mapped[str] = mapped_column(String(128), primary_key=True)


class TelescopeFolder(Base):
    """Папка OWUI, созданная из Телескопа: видна в списке, даже пока в ней нет подключённых чатов."""

    __tablename__ = "telescope_folders"

    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    owui_user_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    folder_id: Mapped[str] = mapped_column(String(128), primary_key=True)


class TelescopeAccount(Base):
    """Учётка OWUI закреплена за id пользователя Квазара: смена имени её не переносит."""

    __tablename__ = "telescope_accounts"
    __table_args__ = (UniqueConstraint("star_id", "user_id"),)

    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), primary_key=True)
    # Почта OWUI в нижнем регистре (casefold), как в настройках пилота.
    owui_email: Mapped[str] = mapped_column(String(254), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    # «Запомнить меня»: зашифрованный вход OWUI, общий для всех устройств этого аккаунта Квазара.
    remembered_session: Mapped[str | None] = mapped_column(Text, nullable=True)


class TelescopeSignInLock(Base):
    """Неверные пароли OWUI подряд: после трёх — нарастающее ожидание (10 мин, 30 мин, 3 ч)."""

    __tablename__ = "telescope_signin_locks"

    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    failures: Mapped[int] = mapped_column(Integer, nullable=False)
    last_failed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class TelescopeWaitPhrase(Base):
    """Справочник фраз, которые Телескоп показывает, пока ИИ готовит ответ («Чёрная дыра»)."""

    __tablename__ = "telescope_wait_phrases"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    text: Mapped[str] = mapped_column(String(300), nullable=False)
