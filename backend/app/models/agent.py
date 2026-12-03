"""ИИ-агенты: одноразовый код из промпта и выданный по нему ключ (app/core/agents.py);
приложения-коннекторы MCP (ChatGPT, Claude), подключающиеся по OAuth (app/core/agent_oauth.py)."""
import uuid
from datetime import datetime

from sqlalchemy import JSON, DateTime, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


def _uuid() -> str:
    return str(uuid.uuid4())


class AgentCode(Base):
    """Код из промпта: живёт 10 минут, меняется на ключ один раз. В базе только хэш."""

    __tablename__ = "agent_codes"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    code_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    scopes: Mapped[list] = mapped_column(JSON, nullable=False)
    star_ids: Mapped[list] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Код OAuth для коннектора (не из промпта): кому он выдан, куда вернуть и PKCE.
    client_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    redirect_uri: Mapped[str | None] = mapped_column(String(512), nullable=True)
    code_challenge: Mapped[str | None] = mapped_column(String(128), nullable=True)


class AgentClient(Base):
    """Приложение-коннектор, зарегистрировавшееся само (OAuth Dynamic Client Registration): ChatGPT, Claude…

    Регистрация ничего не разрешает: доступ даёт только человек на странице «Разрешить»."""

    __tablename__ = "agent_clients"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(48), nullable=False)
    redirect_uris: Mapped[list] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    # Приложение с секретом (Claude.ai регистрируется как client_secret_post): sha256 секрета; None — публичное.
    secret_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)


class AgentGrant(Base):
    """Подключённый агент: действует от имени человека, только в выбранных Звёздах и с выбранными правами."""

    __tablename__ = "agent_grants"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    # Как агент назвался при подключении («Claude», «ChatGPT»…): так подписаны его действия.
    name: Mapped[str] = mapped_column(String(48), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    scopes: Mapped[list] = mapped_column(JSON, nullable=False)
    star_ids: Mapped[list] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Живёт AGENT_IDLE_DAYS без обращений; каждое обращение продлевает.
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Подключён как коннектор (OAuth): приложение и хэш refresh-токена; у подключённых по промпту — пусто.
    client_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    refresh_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
