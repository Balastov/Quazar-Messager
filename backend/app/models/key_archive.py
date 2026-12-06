import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class KeyArchive(Base):
    """Прежние ключи переписки аккаунта, запечатанные на его ключ (nacl.box «сам себе»).

    Кладёт устройство, у которого есть и текущий ключ, и прежние: тогда остальные устройства
    аккаунта открывают старые личные сообщения. Сервер содержимое прочитать не может.
    """
    __tablename__ = "key_archives"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    # Ключ аккаунта (base64), на который запечатано: открыть может только устройство с этим ключом.
    for_key: Mapped[str] = mapped_column(String(64), nullable=False)
    blob: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
