"""Созвездие: Звёзды (серверы), их участники, каналы (Спутники и Планеты) и сообщения.

Сквозного шифрования здесь нет — как в Дискорде, сервер видит сообщения Спутников.
"""

import uuid
from datetime import datetime, timezone

from sqlalchemy import Boolean, JSON, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def _now() -> datetime:
    return datetime.now(timezone.utc)


class Star(Base):
    __tablename__ = "stars"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    # /media/avatars/stars/<id>.<ext>?v=… — ставят владелец и админы.
    avatar_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Фон Звезды для всех участников (/media/backgrounds/…) — ставят владелец и админы.
    background_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    # "gaming" | "work" | "guide" («Путеводная», app/core/guide.py) — задаётся при создании и не меняется.
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    # «Путеводная»: единственная ссылка для всех учеников (/visit/<код>).
    visit_code: Mapped[str | None] = mapped_column(String(32), nullable=True, unique=True)
    owner_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Настраиваемые права ролей: {"moderator": [...], "member": [...]}.
    role_permissions: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    # Правила: пока участник (ниже модератора) их не принял, писать в Спутники не может.
    rules_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Приветствие новичка в Спутнике welcome_channel_id; {name} — имя новичка.
    welcome_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    welcome_channel_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # Запрещённые слова: сообщения с ними не отправляются (кроме владельца и админов).
    banned_words: Mapped[list] = mapped_column(JSON, nullable=False, default=list, server_default="[]")
    # Звуковая панель на Планетах.
    soundboard: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    # Рабочее время: включают владелец и админы; work_hours — общий график по умолчанию
    # {"days": [1..7, пн=1], "start": "09:00", "end": "18:00", "tz": "Europe/Moscow"}.
    work_hours_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    work_hours: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarMember(Base):
    __tablename__ = "star_members"

    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    # "owner" | "admin" | "moderator" | "member"
    role: Mapped[str] = mapped_column(String(16), nullable=False, default="member")
    pseudonym: Mapped[str | None] = mapped_column(Text, nullable=True)
    pseudonym_version: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    # С какого момента считать непрочитанное, пока канал ни разу не открывали (app/core/star_unread.py).
    # Старым участникам — время появления колонки: история до неё непрочитанной не становится.
    unread_since: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now,
                                                   server_default=func.now())
    # То же для ответов в ветках (star_thread_reads): старым участникам — время появления колонки.
    threads_since: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now,
                                                    server_default=func.now())
    # Тайм-аут: до этого момента не пишет, не ставит реакции и молчит на Планетах.
    timeout_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    rules_accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class StarFloor(Base):
    """Этаж карты офиса (только для Звёзд «Работа»)."""

    __tablename__ = "star_floors"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(48), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Растёт при каждом сохранении плана — ловим одновременные правки двух людей.
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Доступ участников по умолчанию: "all" (всем) | "none" (никому). Исключения — StarFloorAccess.
    # Владелец, админы и те, кто редактирует карту, видят все этажи.
    access: Mapped[str] = mapped_column(String(8), nullable=False, default="all", server_default="all")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarFloorAccess(Base):
    """Исключение из доступа этажа по умолчанию для одного участника: allowed — пускать или нет."""

    __tablename__ = "star_floor_access"

    floor_id: Mapped[str] = mapped_column(
        ForeignKey("star_floors.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    allowed: Mapped[bool] = mapped_column(Boolean, nullable=False)


class StarChannel(Base):
    __tablename__ = "star_channels"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # "satellite" (текстовый) | "planet" (голосовой)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    name: Mapped[str] = mapped_column(String(48), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Только для Планет.
    capacity: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Тип комнаты: coworking | meeting | smoking | kitchen | custom | lobby (зал ожидания, системный)
    room_kind: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # Доступ к Планете: "open" (свободный вход) | "invite" (по приглашениям — стучаться) |
    # "personal" (личный кабинет, только в Звёздах «Работа»).
    access: Mapped[str] = mapped_column(String(16), nullable=False, default="open", server_default="open")
    # Хозяин личного кабинета: входит без стука, зовёт и впускает (вместе с админами и владельцем).
    cabinet_owner_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # «Скрывать, кто в комнате» (рабочие комнаты со стуком): остальные видят только, сколько человек
    # внутри. Всех видят владелец, админы, модераторы, хозяин кабинета и те, кто сам в комнате.
    hide_people: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # «Только слушать»: микрофоны на Планете не открываются вообще (сервер их и не пропустит).
    # Показ экрана остаётся.
    listen_only: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    # Медленный режим Спутника: не чаще одного сообщения в столько секунд (модераторам — без ограничений).
    slow_mode_sec: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # Канал объявлений: пишут только владелец и админы, можно просить «Ознакомлен(а)».
    announcement: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # Табличка на двери кабинета: dnd | welcome | away | custom, текст и до какого времени.
    door_sign_kind: Mapped[str | None] = mapped_column(String(16), nullable=True)
    door_sign_text: Mapped[str | None] = mapped_column(String(80), nullable=True)
    door_sign_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Временная Планета: создал любой участник, удаляется сама, когда опустеет.
    temporary: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # Планета сбора (access == "gathering"): без стука входят записавшиеся и организаторы,
    # впускают и зовут организаторы (автор сбора и назначенные им). Списки — на момент начала сбора.
    gathering_members: Mapped[list | None] = mapped_column(JSON, nullable=True)
    gathering_admins: Mapped[list | None] = mapped_column(JSON, nullable=True)
    # Этаж и положение на карте офиса в клетках сетки.
    floor_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_floors.id", ondelete="SET NULL"), nullable=True, index=True
    )
    map_x: Mapped[int | None] = mapped_column(Integer, nullable=True)
    map_y: Mapped[int | None] = mapped_column(Integer, nullable=True)
    map_w: Mapped[int | None] = mapped_column(Integer, nullable=True)
    map_h: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarMessage(Base):
    __tablename__ = "star_messages"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    sender_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # Написал человек без аккаунта из «Путеводной» (app/models/guide.py).
    person_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_people.id", ondelete="SET NULL"), nullable=True, index=True
    )
    text: Mapped[str] = mapped_column(Text, nullable=False)
    # text | system (приветствие) | poll | lfg — у poll и lfg ref_id указывает на опрос или сбор.
    kind: Mapped[str] = mapped_column(String(16), nullable=False, default="text", server_default="text")
    ref_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # Ответ в ветке: корневое сообщение. В ленте Спутника такие не показываются.
    thread_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_messages.id", ondelete="CASCADE"), nullable=True, index=True
    )
    # Объявление, по которому просят подтвердить «Ознакомлен(а)».
    ack_required: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # Ответ на сообщение того же Спутника; удалили исходное — ответ остаётся без цитаты.
    reply_to_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_messages.id", ondelete="SET NULL"), nullable=True
    )
    # Упомянутые (@имя) — id участников; mention_all — @все (только модераторы и выше).
    mentions: Mapped[list | None] = mapped_column(JSON, nullable=True)
    mention_all: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # Превью первой ссылки (собрал отправитель): url, title, description, site, image (data: URL).
    link_preview: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Сообщение от интеграции (kind == "bot"): имя и сервис запоминаем — вебхук могут удалить.
    webhook_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_webhooks.id", ondelete="SET NULL", use_alter=True), nullable=True
    )
    bot_name: Mapped[str | None] = mapped_column(String(48), nullable=True)
    # Написал AI-агент от имени отправителя (app/core/agents.py): как он назвался.
    agent_name: Mapped[str | None] = mapped_column(String(48), nullable=True)
    bot_kind: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # Сообщение бота Звезды (Bot API): кто его написал — править и удалять может только он.
    bot_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_bots.id", ondelete="SET NULL", use_alter=True), nullable=True
    )
    # Кнопки под сообщением бота: [{"id", "label", "style"}]; нажатие уходит боту.
    buttons: Mapped[list | None] = mapped_column(JSON, nullable=True)
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, index=True
    )


class ScheduledStarMessage(Base):
    """Личная очередь отправителя: в назначенное время превращается в сообщение Спутника."""

    __tablename__ = "scheduled_star_messages"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    sender_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    text: Mapped[str] = mapped_column(Text, nullable=False)
    reply_to_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_messages.id", ondelete="SET NULL"), nullable=True
    )
    ack_required: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    link_preview: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    send_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarMessageReminder(Base):
    """«Напомни мне об этом сообщении» в Спутнике или чате комнаты: одно на человека и сообщение.

    star_id — Звезда, из которой поставили (для общего Спутника — своя, а не хозяйская).
    """

    __tablename__ = "star_message_reminders"
    __table_args__ = (UniqueConstraint("user_id", "message_id"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    star_id: Mapped[str] = mapped_column(ForeignKey("stars.id", ondelete="CASCADE"), nullable=False)
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False
    )
    message_id: Mapped[str] = mapped_column(
        ForeignKey("star_messages.id", ondelete="CASCADE"), nullable=False
    )
    remind_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarThreadSubscription(Base):
    __tablename__ = "star_thread_subscriptions"

    root_id: Mapped[str] = mapped_column(ForeignKey("star_messages.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)


class StarThreadRead(Base):
    """До какого момента человек прочитал ветку — одна отметка на всех устройствах.

    Пока ветку не открывали, новые считаются с StarMember.threads_since."""

    __tablename__ = "star_thread_reads"

    root_id: Mapped[str] = mapped_column(ForeignKey("star_messages.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    read_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class StarMessageReaction(Base):
    """Реакция на сообщение Спутника — одна на человека."""

    __tablename__ = "star_message_reactions"

    message_id: Mapped[str] = mapped_column(
        ForeignKey("star_messages.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    emoji: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarInvite(Base):
    __tablename__ = "star_invites"

    code: Mapped[str] = mapped_column(String(32), primary_key=True)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    max_uses: Mapped[int | None] = mapped_column(Integer, nullable=True)
    uses: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class StarBan(Base):
    __tablename__ = "star_bans"
    __table_args__ = (UniqueConstraint("star_id", "user_id"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    banned_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarTag(Base):
    """Своя роль с цветом. Права не даёт — это подпись: цвет имени, отметка в списке участников.
    self_assign — участник может выбрать её себе сам («Танк», «Хил», «Новичок»).
    С handle роль становится группой: «@backend» упоминает всех, у кого она есть."""

    __tablename__ = "star_tags"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(32), nullable=False)
    color: Mapped[str] = mapped_column(String(7), nullable=False)
    self_assign: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Имя для упоминания группы: «@backend» зовёт всех, у кого роль. Уникально в Звезде без учёта регистра.
    handle: Mapped[str | None] = mapped_column(String(32), nullable=True)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarMemberTag(Base):
    __tablename__ = "star_member_tags"

    tag_id: Mapped[str] = mapped_column(
        ForeignKey("star_tags.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )


class StarAudit(Base):
    """Журнал действий: кто кого выгнал, заглушил, кому поменял роль, что настроил."""

    __tablename__ = "star_audit"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    actor_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    action: Mapped[str] = mapped_column(String(32), nullable=False)
    target_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    details: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)


class StarPoll(Base):
    __tablename__ = "star_polls"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    question: Mapped[str] = mapped_column(String(300), nullable=False)
    options: Mapped[list] = mapped_column(JSON, nullable=False)
    multiple: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    anonymous: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    closes_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    closed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarPollVote(Base):
    __tablename__ = "star_poll_votes"

    poll_id: Mapped[str] = mapped_column(
        ForeignKey("star_polls.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    option: Mapped[int] = mapped_column(Integer, primary_key=True)


class StarLfg(Base):
    """Сбор группы: «Ищу пати: Dota, 5 мест, 21:00». В начале — временная Планета для всех записавшихся."""

    __tablename__ = "star_lfg"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False
    )
    title: Mapped[str] = mapped_column(String(100), nullable=False)
    slots: Mapped[int] = mapped_column(Integer, nullable=False)
    starts_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    # open | started | cancelled
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="open")
    planet_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # Назначенные автором организаторы (у автора права остаются); пусто — организатор только автор.
    admin_ids: Mapped[list | None] = mapped_column(JSON, nullable=True)
    # Этаж рабочей Звезды, на котором появится комната сбора (и из чьих участников организаторы).
    floor_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_floors.id", ondelete="SET NULL"), nullable=True
    )
    # Когда напоминать, минуты до начала (app/core/event_reminders.py); null — как обычно.
    remind: Mapped[list | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    # Ближайшее напоминание из своего набора; null — больше не будет.
    remind_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarLfgMember(Base):
    __tablename__ = "star_lfg_members"

    lfg_id: Mapped[str] = mapped_column(
        ForeignKey("star_lfg.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarAsset(Base):
    """Стикер, эмодзи или звук Звезды. Файл — /media/stars/<star_id>/<id>.<ext>, публичный по ссылке."""

    __tablename__ = "star_assets"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # sticker | emoji | sound
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    # Для эмодзи — код в тексте: :name:. Для звука — подпись на кнопке.
    name: Mapped[str] = mapped_column(String(32), nullable=False)
    # Значок на кнопке звука.
    emoji: Mapped[str | None] = mapped_column(String(16), nullable=True)
    url: Mapped[str] = mapped_column(Text, nullable=False)
    mime: Mapped[str] = mapped_column(String(32), nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarMessageAck(Base):
    """«Ознакомлен(а)» под объявлением."""

    __tablename__ = "star_message_acks"

    message_id: Mapped[str] = mapped_column(
        ForeignKey("star_messages.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarBookingSeries(Base):
    """Повторяющаяся бронь: правило повтора (app/core/recurrence.py) и общие тема и участники.

    Сами встречи — обычные StarBooking с series_id: их создают на BOOK_AHEAD вперёд, а планировщик
    дописывает следующие по мере того, как подходят их дни (generated_until — до какого момента
    встречи уже разобраны: созданы или пропущены, потому что комната была занята)."""

    __tablename__ = "star_booking_series"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    title: Mapped[str] = mapped_column(String(100), nullable=False)
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    attendees: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    rule: Mapped[dict] = mapped_column(JSON, nullable=False)
    tz: Mapped[str] = mapped_column(String(64), nullable=False)
    first_starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    duration_min: Mapped[int] = mapped_column(Integer, nullable=False)
    generated_until: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    # Больше встреч не будет: правило кончилось или серию отменили «с этой и дальше».
    finished: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # «Записывать встречу» — у новых встреч серии (app/core/auto_record.py).
    record: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Когда напоминать, минуты до начала (app/core/event_reminders.py); null — как обычно.
    remind: Mapped[list | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    # Повестка, с которой начинается каждая новая встреча серии (дальше у каждой — своя).
    agenda: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarBooking(Base):
    """Бронь комнаты (Планеты рабочей Звезды) на время: напоминание и статус «на встрече»."""

    __tablename__ = "star_bookings"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    title: Mapped[str] = mapped_column(String(100), nullable=False)
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    attendees: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    # Встреча повторяющейся серии (null — разовая бронь).
    series_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_booking_series.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # Когда напоминать, минуты до начала (app/core/event_reminders.py); null — как обычно.
    remind: Mapped[list | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    # Ближайшее напоминание из своего набора; null — больше не будет.
    remind_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    # Уже напомнили (за 10 минут, если своего набора нет) и уже поставили «на встрече» в начале.
    reminded: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    started: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # «Записывать встречу»: запись включается сама (app/core/auto_record.py). Брони до этой
    # настройки — без записи; новые — с записью, если не сняли галочку.
    record: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Запись этой встречи кто-то остановил — сама она больше не включится.
    record_stopped: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Повестка: текст с разметкой и чек-листами «- [ ]» / «- [x]» (app/core/agenda.py). version растёт
    # с каждой правкой: полную правку сохраняют от версии, с которой начали, — чужое не затрётся молча.
    agenda: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    agenda_version: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    agenda_updated_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    agenda_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarFile(Base):
    """Файл в Спутнике. Лежит открыто в MEDIA_ROOT/star_files/<id> (в Звёздах нет E2E),
    отдаётся только участникам через API. Пока message_id пуст — загружен, но не отправлен."""

    __tablename__ = "star_files"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    message_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_messages.id", ondelete="CASCADE"), nullable=True, index=True
    )
    uploader_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    mime: Mapped[str] = mapped_column(String(127), nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)
    # Видео: {"w", "h", "dur", "thumb": bool} — со слов загрузившего (браузер достаёт их при отправке);
    # обложка — JPEG рядом с файлом (star_files.thumb_path).
    video: Mapped[dict | None] = mapped_column(JSON, nullable=True)


class StarWebhook(Base):
    """Входящий вебхук: POST /hooks/<id>/<token> пишет сообщение в Спутник от имени интеграции."""

    __tablename__ = "star_webhooks"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(48), nullable=False)
    # auto | github | gitlab | jira | grafana | alertmanager | generic
    kind: Mapped[str] = mapped_column(String(16), nullable=False, default="auto")
    token: Mapped[str] = mapped_column(String(64), nullable=False)
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Последняя ошибка разбора (чтобы в настройках было видно, почему сообщений нет).
    last_error: Mapped[str | None] = mapped_column(String(200), nullable=True)


class StarGuestLink(Base):
    """Гостевая ссылка в одну комнату рабочей Звезды (/guest/<code>), без регистрации."""

    __tablename__ = "star_guest_links"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    code: Mapped[str] = mapped_column(String(32), nullable=False, unique=True, index=True)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Сколько раз по ней зашли.
    uses: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class StarRoomPass(Base):
    """Гостевую ссылку открыл человек с аккаунтом: пока ссылка действует, Комната видна ему в приложении.

    Участнику без доступа к этажу — этаж с одной этой Комнатой; тому, кто не в Звезде, — сама
    Звезда с этой Комнатой (участником он не становится). Срок и отзыв — у ссылки.
    """

    __tablename__ = "star_room_passes"
    __table_args__ = (UniqueConstraint("link_id", "user_id", name="uq_star_room_pass"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    link_id: Mapped[str] = mapped_column(
        ForeignKey("star_guest_links.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarBookmark(Base):
    """Закладка Спутника — полоса под шапкой: ссылка (url) или файл этой Звезды (file_id).

    Удалили файл (вместе с сообщением) — закладка пропадает вместе с ним."""

    __tablename__ = "star_bookmarks"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    title: Mapped[str] = mapped_column(String(80), nullable=False)
    url: Mapped[str | None] = mapped_column(String(2000), nullable=True)
    file_id: Mapped[str | None] = mapped_column(
        ForeignKey("star_files.id", ondelete="CASCADE"), nullable=True
    )
    emoji: Mapped[str | None] = mapped_column(String(16), nullable=True)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarChannelNote(Base):
    """Заметки Спутника — одна вики-страница в markdown (регламенты, онбординг, база знаний).

    version растёт с каждой правкой; сохраняют, указав версию, от которой правили, — так
    одновременная правка двух людей не затирает чужой текст молча."""

    __tablename__ = "star_channel_notes"

    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), primary_key=True
    )
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    text: Mapped[str] = mapped_column(Text, nullable=False, default="")
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class StarChannelNoteRevision(Base):
    """Версия заметок после правки: текст целиком, кто и когда. Хранятся последние NOTE_REVISIONS."""

    __tablename__ = "star_channel_note_revisions"
    __table_args__ = (UniqueConstraint("channel_id", "version"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    author_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarChannelRead(Base):
    """До какого момента человек прочитал Спутник или чат комнаты — одна отметка на всех устройствах."""

    __tablename__ = "star_channel_reads"

    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    read_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class StarChannelShare(Base):
    """Общий Спутник: канал Звезды-хозяина (channel.star_id) подключён к другой Звезде (star_id).

    Участники гостевой Звезды читают и пишут в него, как в свой; настройки канала, закрепы
    и модерация чужих сообщений — у Звезды-хозяина."""

    __tablename__ = "star_channel_shares"

    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), primary_key=True
    )
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class StarShareInvite(Base):
    """Одноразовый код, по которому админ другой Звезды подключает общий Спутник."""

    __tablename__ = "star_share_invites"

    code: Mapped[str] = mapped_column(String(24), primary_key=True)
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class StarMessageRevision(Base):
    """Прежний текст исправленного сообщения Спутника и когда его написали."""

    __tablename__ = "star_message_revisions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    message_id: Mapped[str] = mapped_column(
        ForeignKey("star_messages.id", ondelete="CASCADE"), nullable=False, index=True
    )
    text: Mapped[str] = mapped_column(Text, nullable=False)
    written_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)



class StarBot(Base):
    """Бот Звезды: пишет в её Спутники через Bot API (токен) и получает события на events_url.

    Токен — «qzb.<id>.<secret>», хранится только sha256 от secret. События подписаны HMAC-SHA256
    с signing_secret (заголовок X-Quazar-Signature)."""

    __tablename__ = "star_bots"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(48), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    signing_secret: Mapped[str] = mapped_column(String(64), nullable=False)
    # Куда слать события (новые сообщения, нажатия кнопок); пусто — бот только пишет.
    events_url: Mapped[str | None] = mapped_column(String(2000), nullable=True)
    # Слать ли боту все новые сообщения его Спутников (нажатия кнопок — всегда).
    message_events: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(String(200), nullable=True)


class StarWorkflow(Base):
    """Сценарий Звезды: триггер → сообщение в Спутник от имени сценария.

    trigger: member_joined (новый участник) | schedule (дни недели и время, schedule JSON) |
    form (участник заполняет поля form JSON, в Спутник уходит карточка). text — шаблон с
    подстановками {user}, {name}, {star}, {date} и {<id поля>}."""

    __tablename__ = "star_workflows"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    star_id: Mapped[str] = mapped_column(
        ForeignKey("stars.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(48), nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    trigger: Mapped[str] = mapped_column(String(16), nullable=False)
    schedule: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    form: Mapped[list | None] = mapped_column(JSON, nullable=True)
    channel_id: Mapped[str] = mapped_column(
        ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False
    )
    text: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # Расписание: когда сработать в следующий раз (UTC).
    next_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
