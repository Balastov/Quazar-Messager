"""Запись встречи в комнате рабочей Звезды (видео: звук + показ экрана; отдельно — звуковая дорожка).

Пишет браузер того, кто включил запись, и шлёт файлы кусками; сервер дописывает их в файлы Звезды
(MEDIA_ROOT/star_files/<id>) и после остановки кладёт сообщение «Запись встречи» в чат комнаты.
"""

import uuid
from datetime import datetime, timezone

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Integer, JSON, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def _now() -> datetime:
    return datetime.now(timezone.utc)


class RoomRecording(Base):
    __tablename__ = "room_recordings"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True)
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    started_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    # recording — идёт; finished — готова (сообщение в чате); expired — файлы удалены (через 90 дней или вручную).
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="recording", index=True)
    # Подпись для имён файлов в местном времени включившего («21.11 14:00»).
    label: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    title: Mapped[str] = mapped_column(String(200), nullable=False, default="", server_default="")
    metadata_version: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_chunk_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Файлы — id будущих StarFile (сами строки появляются при завершении).
    video_file_id: Mapped[str] = mapped_column(String(36), nullable=False, default=_uuid)
    audio_file_id: Mapped[str] = mapped_column(String(36), nullable=False, default=_uuid)
    video_mime: Mapped[str] = mapped_column(String(64), nullable=False, default="video/webm")
    audio_mime: Mapped[str] = mapped_column(String(64), nullable=False, default="audio/webm")
    video_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    audio_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    # Номер следующего ожидаемого куска: куски идут по порядку, повтор уже принятого — не ошибка.
    video_seq: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    audio_seq: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Кто нажал «Остановить» (включивший или модератор); пусто — завершилась сама.
    stopped_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    message_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_messages.id", ondelete="SET NULL"), nullable=True
    )
    # Включилась сама по брони «Записывать встречу» (app/core/auto_record.py); пусто — вручную.
    booking_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # Запись на паузе с этого момента (пусто — пишется); сколько секунд стояла на паузе раньше.
    paused_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    paused_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # Видео, звук и расшифровки удалили вручную («Удалить» на записи): кто и когда. Статус тогда — expired,
    # как после 90 дней; сообщение «Запись встречи» и итоги остаются.
    files_deleted_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    files_deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Закрытая встреча: запись, расшифровки и итоги видят только участники записи, включивший её,
    # владелец Звезды и администратор Квазара (app/core/meeting_privacy.py). Остальным — «Закрытая встреча».
    hidden: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")


class RecordingParticipant(Base):
    __tablename__ = "recording_participants"
    __table_args__ = (UniqueConstraint("recording_id", "identity"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    recording_id: Mapped[str] = mapped_column(
        ForeignKey("room_recordings.id", ondelete="CASCADE"), nullable=False, index=True
    )
    identity: Mapped[str] = mapped_column(String(100), nullable=False)
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    name: Mapped[str] = mapped_column(String(100), nullable=False)


class RecordingTracks(Base):
    __tablename__ = "recording_tracks"

    recording_id: Mapped[str] = mapped_column(ForeignKey("room_recordings.id", ondelete="CASCADE"), primary_key=True)
    capture_status: Mapped[str] = mapped_column(String(16), default="capturing", nullable=False)
    capture_error: Mapped[str | None] = mapped_column(String(300))
    status: Mapped[str] = mapped_column(String(16), default="idle", nullable=False, index=True)
    requested_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    error: Mapped[str | None] = mapped_column(String(300))


class RecordingTrackChunk(Base):
    """Результат оплаченного WAV. Пустой список тоже считается обработанным."""
    __tablename__ = "recording_track_chunks"

    recording_id: Mapped[str] = mapped_column(
        ForeignKey("recording_tracks.recording_id", ondelete="CASCADE"), primary_key=True
    )
    file: Mapped[str] = mapped_column(String(64), primary_key=True)
    segments: Mapped[list[dict]] = mapped_column(JSON, nullable=False)
