from sqlalchemy import Boolean, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class StarBitrixTasks(Base):
    __tablename__ = "star_bitrix_tasks"

    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), primary_key=True)
    portal: Mapped[str] = mapped_column(String(255), nullable=False)
    project_url: Mapped[str] = mapped_column(String(512), nullable=False)
    responsible_url: Mapped[str] = mapped_column(String(512), nullable=False)
    project_id: Mapped[int] = mapped_column(Integer, nullable=False)
    responsible_id: Mapped[int] = mapped_column(Integer, nullable=False)
    webhook: Mapped[str | None] = mapped_column(Text)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False)
