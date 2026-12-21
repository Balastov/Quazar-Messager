import uuid
from datetime import datetime, timezone

from sqlalchemy import DateTime, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class TrustedPhone(Base):
    """Доверенный номер: через него можно вернуть доступ к аккаунту user_id.

    Связь односторонняя: номер доверенный для этого аккаунта, но не наоборот.
    Номер может принадлежать другому аккаунту Quazar или не быть в Quazar вовсе."""
    __tablename__ = "trusted_phones"
    __table_args__ = (UniqueConstraint("user_id", "phone", name="uq_trusted_phones_user_phone"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    phone: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    # Как подтверждён: bot — код от Quazar_Admin_bot владельцу номера, call — звонок с номера, telegram — код в Telegram.
    method: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class TrustedPhoneCode(Base):
    """Код от Quazar_Admin_bot владельцу доверенного номера (когда номер есть в Quazar).

    purpose=add — подтвердить новый доверенный номер, login — вход в аккаунт user_id через этот номер.
    Код подходит только к попытке, которая его запросила: токен попытки знает лишь устройство, где его ввели."""
    __tablename__ = "trusted_phone_codes"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    recipient_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    phone: Mapped[str] = mapped_column(String(20), nullable=False)
    purpose: Mapped[str] = mapped_column(String(16), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    code_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    device_name: Mapped[str] = mapped_column(String(160), nullable=False)
    ip_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    message_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")  # pending / used / locked / replaced / failed
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
