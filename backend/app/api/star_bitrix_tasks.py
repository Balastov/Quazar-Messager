from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field, SecretStr, StrictBool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.stars import _load_membership
from app.core import bitrix_tasks, secret_box
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.star import Star
from app.models.star_bitrix_tasks import StarBitrixTasks
from app.models.user import User

router = APIRouter(prefix="/stars/{star_id}/integrations/bitrix-tasks", tags=["star-integrations"])
CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]


class SettingsIn(BaseModel):
    portal: str = Field(min_length=1, max_length=255)
    project_url: str = Field(min_length=1, max_length=512)
    responsible_url: str = Field(min_length=1, max_length=512)
    webhook: SecretStr | None = None
    enabled: StrictBool
    revision: int = Field(ge=0)


class SettingsOut(BaseModel):
    portal: str
    project_url: str
    responsible_url: str
    webhook_saved: bool
    enabled: bool
    revision: int


async def _check_access(db: AsyncSession, star_id: str, user: User) -> None:
    star, member = await _load_membership(db, star_id, user.id)
    if star.kind != "work" or member.role not in ("owner", "admin"):
        raise HTTPException(403, "Интеграцию Б24 настраивает владелец или администратор рабочей Звезды")


def _out(config: StarBitrixTasks) -> SettingsOut:
    return SettingsOut(portal=config.portal, project_url=config.project_url, responsible_url=config.responsible_url,
                       enabled=config.enabled, revision=config.revision,
                       webhook_saved=bool(secret_box.open_sealed(config.webhook)))


@router.get("", response_model=SettingsOut | None)
async def get_settings(star_id: str, current_user: CurrentUser, db: Db, response: Response):
    await _check_access(db, star_id, current_user)
    response.headers["Cache-Control"] = "no-store"
    config = await db.get(StarBitrixTasks, star_id)
    return _out(config) if config else None


@router.put("", response_model=SettingsOut)
async def save_settings(star_id: str, body: SettingsIn, current_user: CurrentUser, db: Db, response: Response):
    await _check_access(db, star_id, current_user)
    portal = bitrix_tasks.portal_origin(body.portal)
    project, project_id = bitrix_tasks.link_id(body.project_url, portal, project=True)
    responsible, responsible_id = bitrix_tasks.link_id(body.responsible_url, portal, project=False)
    await db.scalar(select(Star.id).where(Star.id == star_id).with_for_update())
    config = await db.get(StarBitrixTasks, star_id)
    if body.revision != (config.revision if config else 0):
        raise HTTPException(409, "Настройки уже изменились. Откройте раздел заново.")
    webhook = secret_box.open_sealed(config.webhook) if config and config.portal == portal else None
    if body.webhook and body.webhook.get_secret_value().strip():
        value = body.webhook.get_secret_value()
        if len(value) > 512:
            raise HTTPException(422, "URL вебхука слишком длинный")
        webhook = bitrix_tasks.webhook_path(value, portal)
    if body.enabled and not webhook:
        raise HTTPException(422, "Для включения отправки сохраните входящий вебхук Б24")
    values = dict(portal=portal, project_url=project, responsible_url=responsible, project_id=project_id,
                  responsible_id=responsible_id, enabled=body.enabled)
    if config and all(getattr(config, key) == value for key, value in values.items()) and webhook == secret_box.open_sealed(config.webhook):
        response.headers["Cache-Control"] = "no-store"
        return _out(config)
    values.update(webhook=secret_box.seal(webhook) if webhook else None, revision=body.revision + 1)
    if config:
        for key, value in values.items():
            setattr(config, key, value)
    else:
        config = StarBitrixTasks(star_id=star_id, **values)
        db.add(config)
    result = _out(config)
    await db.commit()
    response.headers["Cache-Control"] = "no-store"
    return result
