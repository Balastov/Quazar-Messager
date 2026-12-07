from sqlalchemy import Boolean, CheckConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class ServerSettings(Base):
    """Единые для всего экземпляра Quazar настройки."""

    __tablename__ = "server_settings"
    __table_args__ = (CheckConstraint("id = 1", name="server_settings_singleton"),)

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    recording_tracks_enabled: Mapped[bool] = mapped_column(Boolean)
