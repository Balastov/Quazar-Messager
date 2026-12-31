import uuid
from datetime import datetime, timezone

from sqlalchemy import Boolean, DateTime, ForeignKey, JSON, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base
from app.core.profile import display_name


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    # Никнейм латиницей (app/core/profile.py); уникален без учёта регистра — индекс в main.py.
    username: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    phone: Mapped[str] = mapped_column(String(20), unique=True, nullable=False, index=True)
    phone_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    sessions_revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # «Катапультирование»: все входы завершены, а устройства с прежними входами стирают ключи переписки.
    ejected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    phone_reminder_week_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Необязательные: почта (в нижнем регистре, уникальна) и имя для отображения на любом языке.
    email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    first_name: Mapped[str | None] = mapped_column(String(64), nullable=True)
    last_name: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Можно ли найти по номеру (поиск, телефонная книга) и видеть номер. None — ещё не выбрал:
    # клиент спросит при входе, а пока номер скрыт.
    phone_discoverable: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # Тема оформления (одна на аккаунт). Темы делятся на две ветки — светлую и тёмную;
    # theme_mode: light, dark или system (как в системе). В каждой ветке запоминается последняя
    # тема (None — ещё не выбирали: клиент возьмёт случайную и сохранит). theme — последняя
    # показанная тема: её же читают клиенты до появления веток.
    theme: Mapped[str] = mapped_column(String(16), nullable=False, default="quazar", server_default="quazar")
    theme_mode: Mapped[str] = mapped_column(String(8), nullable=False, default="system", server_default="system")
    theme_light: Mapped[str | None] = mapped_column(String(16), nullable=True)
    theme_dark: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # Нет (None) — аккаунт создан через внешний вход (Яндекс) и пароля пока не задали.
    password_hash: Mapped[str | None] = mapped_column(String(256), nullable=True)
    password_changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    avatar_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Личный фон приложения (/media/backgrounds/…); видит только сам пользователь.
    background_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    public_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    public_key_updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    key_backup: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Когда закрылось последнее соединение (для «был(а) в сети …»).
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Ручной статус: "meeting" (на встрече) | "dnd" (не беспокоить); until — до какого момента
    # (None — пока не снимут).
    manual_status: Mapped[str | None] = mapped_column(String(16), nullable=True)
    manual_status_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Свой рабочий график {"days", "start", "end", "tz"} — поверх общего графика Звезды.
    work_schedule: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Свой статус: {"icon": имя значка, "text": до 80 символов, "until": ISO | None}.
    custom_status: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Обучение: {"main": {"state": "done" | "dismissed", "at": ISO}} — что пройдено или отложено.
    tutorials: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Закреплённые: {"chats": [chat_id, …], "contacts": [user_id, …]}, сверху — закреплённый последним.
    pins: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Владелец ресурса: «Чёрная дыра», власть в любой Звезде, без лимитов. Никому, кроме таких же,
    # не показывается: в ответах API о других людях этого поля нет.
    # Quazar Premium сейчас: trial / purchase / gift и до какого момента (null при виде — бессрочный).
    # Пересчитывается из premium_grants при каждой выдаче или снятии; истечение — по premium_until.
    premium_kind: Mapped[str | None] = mapped_column(String(16), nullable=True)
    premium_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    is_superuser: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # Подписка «Бизнес» сейчас — так же, как Premium: вид и до какого момента (null при виде — бессрочная).
    business_kind: Mapped[str | None] = mapped_column(String(16), nullable=True)
    business_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Официальный аккаунт Квазара (Quazar_Admin_bot): зелёный значок, в поиске его нет,
    # написать ему можно только через «Обратную связь».
    is_official: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # Заблокирован на всём ресурсе: не войти, сессии закрыты.
    blocked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    blocked_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )

    memberships: Mapped[list["ChatMember"]] = relationship("ChatMember", back_populates="user")  # noqa: F821

    @property
    def has_password(self) -> bool:
        return bool(self.password_hash)

    @property
    def password_login_allowed(self) -> bool:
        return bool(self.password_hash) and self.phone_verified_at is None

    @property
    def visible_phone(self) -> str | None:
        """Номер глазами других: только если разрешили находить по нему."""
        return self.phone if self.phone_discoverable else None

    @property
    def display_name(self) -> str:
        return display_name(self.first_name, self.last_name, self.username)

    @property
    def premium_active(self) -> bool:
        """Quazar Premium действует сейчас; у суперпользователей — всегда (бессрочно)."""
        if self.is_superuser:
            return True
        if not self.premium_kind:
            return False
        return self.premium_until is None or self.premium_until > datetime.now(timezone.utc)

    @property
    def is_premium(self) -> bool:
        return self.premium_active and not self.is_official

    @property
    def premium_state(self) -> dict:
        from app.core.premium import state

        current = state(self)
        return {"active": current.active, "kind": current.kind, "forever": current.forever, "until": current.until}

    @property
    def business_state(self) -> dict:
        from app.core.premium import business

        current = business(self)
        return {"active": current.active, "kind": current.kind, "forever": current.forever, "until": current.until}


class UserIdentity(Base):
    """Внешний вход, привязанный к аккаунту: provider («yandex») и id человека у провайдера."""

    __tablename__ = "user_identities"
    __table_args__ = (UniqueConstraint("provider", "subject"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    provider: Mapped[str] = mapped_column(String(16), nullable=False)
    subject: Mapped[str] = mapped_column(String(64), nullable=False)
    # Почта и логин у провайдера — только для подписи в настройках («Яндекс: anna@yandex.ru»).
    email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    login: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )


class OAuthFlow(Base):
    """Один вход через внешнего провайдера: от редиректа до выдачи сессии (минуты).

    state — в адресе к провайдеру; verifier — PKCE. После ответа провайдера появляется
    одноразовый handoff-код: по нему клиент забирает сессию или данные для регистрации."""

    __tablename__ = "oauth_flows"

    state: Mapped[str] = mapped_column(String(64), primary_key=True)
    provider: Mapped[str] = mapped_column(String(16), nullable=False)
    verifier: Mapped[str] = mapped_column(String(128), nullable=False)
    # login — войти или зарегистрироваться; link — привязать к уже вошедшему user_id.
    mode: Mapped[str] = mapped_column(String(8), nullable=False)
    # web | mobile — куда вернуть человека.
    client: Mapped[str] = mapped_column(String(8), nullable=False, default="web")
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    handoff: Mapped[str | None] = mapped_column(String(64), nullable=True, unique=True, index=True)
    # Мобильное приложение: sha256(секрет приложения) в base64url. Вернувшийся по quazar://
    # код меняют на сессию только с этим секретом — перехватившее ссылку приложение его не знает.
    client_challenge: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Профиль у провайдера (для регистрации) — до завершения.
    profile: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
