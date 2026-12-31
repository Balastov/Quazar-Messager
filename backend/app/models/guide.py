"""«Путеводная» — Звезда учителя или врача: люди без участия в Звезде, их доступ к Комнатам и Очередь.

Ученик, мама, второй врач — StarPerson. Участником Звезды он не становится: сервер отвечает ему через
отдельный узкий вход (app/api/guide_person.py), где есть только его Комнаты. Правила — app/core/guide.py.
"""

import uuid
from datetime import datetime, timezone

from sqlalchemy import Boolean, DateTime, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def _now() -> datetime:
    return datetime.now(timezone.utc)


class StarPerson(Base):
    __tablename__ = "star_people"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True)
    # Как его назвал учитель; завели из Очереди — как человек представился.
    name: Mapped[str] = mapped_column(String(40), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)


class StarPersonDevice(Base):
    """Браузер, с которого открыли ссылку Звезды. Ссылка на всех одна, поэтому кто это, говорит учитель:
    пока он не решил, person_id пуст и человек ничего не видит."""

    __tablename__ = "star_person_devices"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True)
    person_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_people.id", ondelete="CASCADE"), nullable=True, index=True
    )
    # Ссылку открыл вошедший в Quazar: его узнаём и на других устройствах.
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    # sha256 ключа устройства: сам ключ знает только браузер.
    key_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    # Как человек представился и с чего пришёл («Chrome · Android») — учителю, чтобы отвязать нужное.
    guest_name: Mapped[str] = mapped_column(String(40), nullable=False)
    label: Mapped[str] = mapped_column(String(80), nullable=False, default="", server_default="")
    # «Не впускать»: до этого момента в Очередь не встать.
    refused_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Комната, на встречу в которой это устройство впустили (страница подключится сама); кончилась — пусто.
    meeting_channel_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)


class StarRoomAccess(Base):
    """Что человек видит в Комнате: окно [since, until]. Несколько строк — несколько окон."""

    __tablename__ = "star_room_access"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True)
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    person_id: Mapped[str] = mapped_column(
        ForeignKey("star_people.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # С какого момента; null — со всей историей.
    since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # До какого; null — ещё открыто.
    until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Только на одну встречу: закроется вместе с ней.
    once: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)


class StarQueueEntry(Base):
    """Очередь к учителю: одно место на устройство. Хранится в базе — переживает перезапуск сервера."""

    __tablename__ = "star_queue"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True)
    # Пусто — учитель ещё не решил, кто это и куда его.
    channel_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=True, index=True
    )
    device_id: Mapped[str] = mapped_column(
        ForeignKey("star_person_devices.id", ondelete="CASCADE"), nullable=False, unique=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)
    # Страница ожидания открыта: она напоминает о себе раз в несколько секунд.
    seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)
