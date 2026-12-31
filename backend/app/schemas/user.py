from datetime import datetime
from typing import Literal, get_args

from pydantic import BaseModel, Field, ValidationInfo, field_validator, model_validator

from app.core.phone import normalize_phone
from app.core.profile import normalize_email, normalize_person_name, normalize_username


NAME_LABELS = {"first_name": "Имя", "last_name": "Фамилия"}


class UserRegister(BaseModel):
    # Обязательны подтверждённый телефон и никнейм; почту и имя клиент предлагает указать
    # сразу после регистрации, но их можно прислать и здесь.
    username: str
    phone: str
    password: str | None = None
    # Обязательный выбор без значения по умолчанию: можно ли найти по номеру.
    phone_discoverable: bool
    email: str | None = None
    first_name: str | None = None
    last_name: str | None = None
    phone_verification_token: str | None = Field(default=None, max_length=128)

    @field_validator("username")
    @classmethod
    def username_valid(cls, v: str) -> str:
        return normalize_username(v)

    @field_validator("phone")
    @classmethod
    def phone_valid(cls, v: str) -> str:
        return normalize_phone(v)

    @field_validator("password")
    @classmethod
    def password_valid(cls, v: str | None) -> None:
        if v is not None:
            raise ValueError("Новые аккаунты создаются без пароля: подтвердите телефон звонком")
        return v

    @field_validator("email")
    @classmethod
    def email_valid(cls, v: str | None) -> str | None:
        return normalize_email(v)

    @field_validator("first_name", "last_name")
    @classmethod
    def name_valid(cls, v: str | None, info: ValidationInfo) -> str | None:
        return normalize_person_name(v, NAME_LABELS[info.field_name])


class UserLogin(BaseModel):
    phone: str
    password: str

    @field_validator("phone")
    @classmethod
    def phone_valid(cls, v: str) -> str:
        return normalize_phone(v)


# Темы оформления по веткам. Тёмные: «Квазар» (базовая), «Тёмная материя», «Туманность», «Марс»,
# «Чёрная дыра (OLED)». Светлые: «Пульсар», «Венера», «Ледяная комета», «Солнечный ветер», «Аврора». Новую тему добавить в свою ветку и в web/src/styles/themes.ts.
DarkTheme = Literal["quazar", "dark_matter", "nebula", "mars", "black_hole"]
LightTheme = Literal["pulsar", "venus", "ice_comet", "solar_wind", "aurora"]
Theme = Literal[DarkTheme, LightTheme]
# light/dark — всегда эта ветка; system — как оформление системы на устройстве.
ThemeMode = Literal["light", "dark", "system"]
LIGHT_THEMES: frozenset[str] = frozenset(get_args(LightTheme))
DARK_THEMES: frozenset[str] = frozenset(get_args(DarkTheme))


def theme_branch(theme: str) -> str:
    return "light" if theme in LIGHT_THEMES else "dark"


class UpdateProfile(BaseModel):
    """Правка профиля: не присланное поле не меняется; пустая строка почты или имени — убрать."""

    username: str | None = None
    email: str | None = None
    first_name: str | None = None
    last_name: str | None = None
    phone_discoverable: bool | None = None
    theme: Theme | None = None
    theme_mode: ThemeMode | None = None
    theme_light: LightTheme | None = None
    theme_dark: DarkTheme | None = None

    @field_validator("username")
    @classmethod
    def username_valid(cls, v: str | None) -> str | None:
        # Цензуру проверяет update_me: суперпользователей она не ограничивает.
        return None if v is None else normalize_username(v, censor=False)

    @field_validator("email")
    @classmethod
    def email_valid(cls, v: str | None) -> str | None:
        return normalize_email(v)

    @field_validator("first_name", "last_name")
    @classmethod
    def name_valid(cls, v: str | None, info: ValidationInfo) -> str | None:
        # Цензуру проверяет PATCH /users/me: суперпользователей она не ограничивает.
        return normalize_person_name(v, NAME_LABELS[info.field_name], censor=False)


class UsernameCheckOut(BaseModel):
    available: bool
    # Почему нельзя: правило никнейма или «занят».
    reason: str | None = None


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class UserOut(BaseModel):
    """Пользователь глазами других: почту не показываем, номер — только если по нему можно найти."""

    id: str
    username: str
    phone: str | None = Field(default=None, validation_alias="visible_phone")
    first_name: str | None = None
    last_name: str | None = None
    display_name: str
    avatar_url: str | None
    created_at: datetime
    # Официальный аккаунт Квазара — зелёный значок рядом с именем.
    is_official: bool = False
    # Quazar Premium — зелёная звезда-контур рядом с именем, видна всем.
    is_premium: bool = False

    model_config = {"from_attributes": True}


class PremiumOut(BaseModel):
    active: bool
    # trial — пробный, purchase — купленный, gift — выдан, superuser — у владельцев ресурса.
    kind: str | None = None
    # Бессрочный.
    forever: bool = False
    until: datetime | None = None


class MeOut(UserOut):
    phone: str
    premium: PremiumOut | None = Field(default=None, validation_alias="premium_state")
    # Подписка «Бизнес»: с ней создают «Путеводные».
    business: PremiumOut | None = Field(default=None, validation_alias="business_state")
    phone_verified_at: datetime | None = None
    password_login_allowed: bool = False
    email: str | None = None
    # Нет пароля (аккаунт через Яндекс) — важные действия подтверждаются через Яндекс.
    has_password: bool = True
    # None — ещё не выбирал: клиент покажет окно с выбором.
    phone_discoverable: bool | None = None
    theme: Theme = "quazar"
    theme_mode: ThemeMode = "system"
    theme_light: LightTheme | None = None
    theme_dark: DarkTheme | None = None

    @model_validator(mode="after")
    def premium_themes(self) -> "MeOut":
        """Без Quazar Premium темы Premium показываются как тема ветки по умолчанию («Квазар» или
        «Пульсар»). Сам выбор хранится в users и вернётся, когда Premium появится снова."""
        from app.core.premium import DEFAULT_THEME, FREE_THEMES

        if self.premium is None or self.premium.active:
            return self
        if self.theme not in FREE_THEMES:
            self.theme = DEFAULT_THEME[theme_branch(self.theme)]
        if self.theme_light and self.theme_light not in FREE_THEMES:
            self.theme_light = DEFAULT_THEME["light"]
        if self.theme_dark and self.theme_dark not in FREE_THEMES:
            self.theme_dark = DEFAULT_THEME["dark"]
        return self
