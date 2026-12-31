"""Правила Созвездия: лимиты, роли и права. Чистые функции — без БД."""

from __future__ import annotations

import re
from enum import Enum

# --- Лимиты ---------------------------------------------------------------

MAX_STAR_MEMBERS = 50
GAMING_MAX_SATELLITES = 3
GAMING_MAX_PLANETS = 5
PLANET_MAX_CAPACITY = 25
MAX_MESSAGE_LENGTH = 4000

STAR_KINDS = ("gaming", "work", "guide")
CHANNEL_KINDS = ("satellite", "planet")

# Комнаты карты офиса и их вместимость по умолчанию.
ROOM_KINDS: dict[str, int] = {
    "coworking": 20,
    "meeting": 8,
    "smoking": 4,
    "kitchen": 6,
    "custom": 10,
}
DEFAULT_PLANET_CAPACITY = 10


def default_capacity(room_kind: str | None) -> int:
    return ROOM_KINDS.get(room_kind or "", DEFAULT_PLANET_CAPACITY)


def channel_limit(star_kind: str, channel_kind: str, owner=None) -> int | None:
    """Максимум каналов данного вида в Звезде; None — без ограничений.
    С Quazar Premium владельца — больше (app.core.premium.star_limits)."""
    if star_kind != "gaming":
        return None
    if owner is not None:
        from app.core import premium

        return premium.star_limits(owner)["gaming_satellites" if channel_kind == "satellite" else "gaming_planets"]
    return GAMING_MAX_SATELLITES if channel_kind == "satellite" else GAMING_MAX_PLANETS


# --- Роли -----------------------------------------------------------------

ROLES = ("member", "moderator", "admin", "owner")
_RANK = {role: i for i, role in enumerate(ROLES)}


def rank(role: str) -> int:
    return _RANK.get(role, -1)


def outranks(actor_role: str, target_role: str) -> bool:
    """Действовать можно только над теми, у кого роль ниже."""
    return rank(actor_role) > rank(target_role)


def can_stop_screen(actor_role: str, target_role: str) -> bool:
    """Чужой показ экрана останавливают модератор, админ и владелец — у тех, кто ниже рангом."""
    return rank(actor_role) >= rank("moderator") and outranks(actor_role, target_role)


# --- Права ----------------------------------------------------------------


class Perm(str, Enum):
    INVITE = "invite"
    DELETE_MESSAGES = "delete_messages"
    KICK = "kick"
    MANAGE_CHANNELS = "manage_channels"
    VOICE_MODERATE = "voice_moderate"
    EDIT_MAP = "edit_map"
    # Впускать в комнаты «По приглашениям» и входить в них без стука.
    ADMIT = "admit"


# Владелец настраивает права только для этих ролей; админ и владелец имеют все.
CONFIGURABLE_ROLES = ("moderator", "member")

# Что вообще можно выдать роли. Блокировка и управление ролями сюда не входят:
# блокировать могут только владелец и админ.
GRANTABLE: dict[str, frozenset[Perm]] = {
    "moderator": frozenset(Perm),
    "member": frozenset({Perm.INVITE}),
}

DEFAULT_ROLE_PERMISSIONS: dict[str, list[str]] = {
    "moderator": [
        Perm.INVITE.value,
        Perm.DELETE_MESSAGES.value,
        Perm.KICK.value,
        Perm.VOICE_MODERATE.value,
        Perm.ADMIT.value,
    ],
    "member": [Perm.INVITE.value],
}

# Права, которые существовали до того, как настройки начали запоминать список известных прав.
_LEGACY_KNOWN = frozenset(
    {"invite", "delete_messages", "kick", "manage_channels", "voice_moderate", "edit_map"}
)
KNOWN_KEY = "_known"


def normalize_role_permissions(raw: dict | None) -> dict[str, list[str]]:
    """Оставляет только допустимые права и только для настраиваемых ролей.

    Права, появившиеся после того, как владелец сохранил настройки, получают значение
    по умолчанию — иначе новое право молча оказалось бы выключено у старых Звёзд.
    """
    raw = raw or {}
    known = set(raw.get(KNOWN_KEY, _LEGACY_KNOWN)) if raw else set()
    result: dict[str, list[str]] = {}
    for role in CONFIGURABLE_ROLES:
        values = set(raw.get(role, DEFAULT_ROLE_PERMISSIONS[role]))
        values |= {p for p in DEFAULT_ROLE_PERMISSIONS[role] if p not in known}
        allowed = {p.value for p in GRANTABLE[role]}
        result[role] = sorted(v for v in values if v in allowed)
    return result


def stored_role_permissions(perms: dict | None) -> dict:
    """Для сохранения в БД: явно выбранные права ролей + список всех прав, известных сейчас.

    perms — права ролей, как их выбрал владелец (или None — значения по умолчанию).
    Всё, чего нет в выбранном списке, считается сознательно выключенным.
    """
    explicit = {**(perms or DEFAULT_ROLE_PERMISSIONS), KNOWN_KEY: [p.value for p in Perm]}
    return {**normalize_role_permissions(explicit), KNOWN_KEY: explicit[KNOWN_KEY]}


def has_perm(role: str, perm: Perm, role_permissions: dict | None) -> bool:
    if role in ("owner", "admin"):
        return True
    if role not in CONFIGURABLE_ROLES:
        return False
    return perm.value in normalize_role_permissions(role_permissions)[role]


def effective_permissions(role: str, role_permissions: dict | None) -> list[str]:
    return [p.value for p in Perm if has_perm(role, p, role_permissions)]


def can_kick(actor_role: str, target_role: str, role_permissions: dict | None) -> bool:
    return has_perm(actor_role, Perm.KICK, role_permissions) and outranks(actor_role, target_role)


def can_ban(actor_role: str, target_role: str) -> bool:
    return actor_role in ("owner", "admin") and outranks(actor_role, target_role)


def can_set_role(actor_role: str, target_role: str, new_role: str) -> bool:
    """Модераторов назначают владелец и админы, админов — только владелец.
    Роль владельца передаётся отдельно (передача Звезды)."""
    if new_role not in ("member", "moderator", "admin") or new_role == target_role:
        return False
    if not outranks(actor_role, target_role):
        return False
    if "admin" in (new_role, target_role):
        return actor_role == "owner"
    return actor_role in ("owner", "admin")


def can_delete_message(
    actor_id: str,
    actor_role: str,
    sender_id: str | None,
    sender_role: str | None,
    role_permissions: dict | None,
) -> bool:
    if sender_id is not None and sender_id == actor_id:
        return True
    if not has_perm(actor_role, Perm.DELETE_MESSAGES, role_permissions):
        return False
    # Автор уже не в Звезде — его сообщения может убрать любой с правом удаления.
    return sender_role is None or outranks(actor_role, sender_role)


# --- Игровые Звёзды: модерация и сообщество ----------------------------------

# Тайм-аут: 5 минут, час, сутки, неделя.
TIMEOUT_MINUTES = (5, 60, 1440, 10080)
# Медленный режим Спутника, секунды между сообщениями одного человека.
SLOW_MODE_SECONDS = (0, 10, 30, 60, 300)
MAX_TEMP_PLANETS = 10
MAX_TAGS = 20
MAX_BANNED_WORDS = 200
MAX_RULES_LENGTH = 4000


def is_staff(role: str) -> bool:
    """Модератор и выше: без медленного режима и без обязательного согласия с правилами."""
    return rank(role) >= rank("moderator")


def bypasses_word_filter(role: str) -> bool:
    return role in ("owner", "admin")


def can_timeout(actor_role: str, target_role: str, role_permissions: dict | None) -> bool:
    """Тайм-аут дают те, кто может выгонять, — тем, кто ниже рангом."""
    return can_kick(actor_role, target_role, role_permissions)


def normalize_word(word: str) -> str:
    return " ".join(word.lower().replace("ё", "е").split())


def find_banned_word(text: str, words: list[str] | None) -> str | None:
    """Первое запрещённое слово, которое встречается в тексте целиком (не частью другого слова)."""
    haystack = normalize_word(text)
    for word in words or []:
        w = normalize_word(word)
        if w and re.search(rf"(?<!\w){re.escape(w)}(?!\w)", haystack):
            return word
    return None
