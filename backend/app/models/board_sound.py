"""Общие звуки панели созвона (барабаны, гонг…): ведутся в «Чёрной дыре», есть в каждой Звезде."""

import uuid

from sqlalchemy import Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class BoardSound(Base):
    __tablename__ = "board_sounds"

    # У первых четырёх — короткие id (tada, rimshot, gong, fail): кнопки шлют «builtin:<id>».
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    # Подпись на кнопке.
    name: Mapped[str] = mapped_column(String(32), nullable=False)
    # Значок на кнопке.
    emoji: Mapped[str] = mapped_column(String(16), nullable=False)
    # Подсказка при наведении: что это за звук и когда он к месту.
    description: Mapped[str] = mapped_column(String(200), nullable=False, default="", server_default="")
    # /sounds/board/<id>.wav (стандартный файл сайта) или /media/stars/board/<uuid>.<ext> (загружен в «Чёрной дыре»).
    url: Mapped[str] = mapped_column(Text, nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
