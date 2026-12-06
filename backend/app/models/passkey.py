import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class Passkey(Base):
    """Ключ доступа (WebAuthn): вход по Face ID, отпечатку или Windows Hello вместо звонка и пароля."""
    __tablename__ = "passkeys"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    # base64url без «=», как его отдаёт браузер (rawId).
    credential_id: Mapped[str] = mapped_column(String(1400), unique=True, nullable=False)
    public_key: Mapped[str] = mapped_column(Text, nullable=False)  # COSE, base64url
    sign_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    transports: Mapped[str] = mapped_column(String(160), nullable=False, default="")
    # Ключ синхронизируется между устройствами (iCloud, Google) — значит, переживёт потерю телефона.
    backed_up: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Ключ переписки аккаунта, зашифрованный секретом PRF этого ключа доступа. Сервер его не прочитает.
    key_backup: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class PasskeyHandoff(Base):
    """Вход в приложение для компьютера через браузер: одноразовый код + SHA-256 секрета приложения."""
    __tablename__ = "passkey_handoffs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    code_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    challenge: Mapped[str] = mapped_column(String(43), nullable=False)  # base64url SHA-256(verifier)
    box_key: Mapped[str] = mapped_column(String(44), nullable=False)  # временный X25519 приложения, base64
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    sealed_seed: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class PasskeyChallenge(Base):
    """Одноразовый вызов WebAuthn: живёт 5 минут, второй раз не принимается."""
    __tablename__ = "passkey_challenges"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    purpose: Mapped[str] = mapped_column(String(16), nullable=False)  # register / login / unlock
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    challenge: Mapped[str] = mapped_column(String(128), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
