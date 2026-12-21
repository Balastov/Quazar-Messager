from sqlalchemy import JSON, Boolean, CheckConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class ServerSettings(Base):
    """Единые для всего экземпляра Quazar настройки."""

    __tablename__ = "server_settings"
    __table_args__ = (CheckConstraint("id = 1", name="server_settings_singleton"),)

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    recording_tracks_enabled: Mapped[bool] = mapped_column(Boolean)
    # AI-провайдеры (app/core/ai_providers.py): ключи и выбранные модели; ключи API — зашифрованы
    # (secret_box). NULL — в панели не сохраняли, берётся окружение (CLOUDFLARE_*).
    ai: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    stargazer: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Оплата Quazar Premium: {"qr_url": "/media/stars/premium/<id>.png" | None, "note": "…"}.
    premium_payment: Mapped[dict | None] = mapped_column(JSON, nullable=True)
