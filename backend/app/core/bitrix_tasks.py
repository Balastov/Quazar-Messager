"""Export meeting actions as Bitrix24 tasks after the local task commits."""

import asyncio
import json
import logging
import re
from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import httpx
from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core import secret_box, work_hours
from app.core.config import settings
from app.core.link_preview import Blocked, _assert_public
from app.models.star import Star
from app.models.star_bitrix_tasks import StarBitrixTasks
from app.models.star_task import StarTask

log = logging.getLogger(__name__)
# Логи приложения уровня INFO в проде не выводятся (настроены только логгеры uvicorn), поэтому
# события очереди пишутся как WARNING: их видно в `logs backend | grep -i bitrix`. Без URL вебхука.
_event = log.warning
_CLOUD_HOST = re.compile(r"[a-z0-9][a-z0-9-]*\.bitrix24\.(?:ru|com|de|eu|by|kz|cn|in|es|fr|pl|it|tr|ua|com\.br|mx)")
_PROJECT = re.compile(r"/workgroups/group/([1-9][0-9]{0,8})(?:/.*)?")
_PROFILE = re.compile(r"/company/personal/user/([1-9][0-9]{0,8})/?")
_WEBHOOK = re.compile(r"/rest/[1-9][0-9]{0,8}/[a-zA-Z0-9_-]{8,200}/?")
_UNKNOWN = "Б24 не подтвердил создание. Проверьте проект в Б24."


def _parse_https(value: str, message: str):
    try:
        parts = urlsplit(value.strip())
        if (parts.scheme == "https" and parts.hostname and not (parts.username or parts.password)
                and parts.port in (None, 443) and not re.search(r"[\\\s]", value.strip())):
            return parts
    except ValueError:
        pass
    raise HTTPException(422, message)


def portal_origin(value: str) -> str:
    parts = _parse_https(value, "Введите HTTPS-адрес портала Б24")
    host = parts.hostname
    allowed = {item.strip().lower() for item in settings.BITRIX24_ALLOWED_HOSTS.split(",")}
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        raise HTTPException(422, "В поле портала нужен адрес без пути, например https://company.bitrix24.ru")
    if not (_CLOUD_HOST.fullmatch(host) or host in allowed):
        raise HTTPException(422, "Домен портала Б24 не поддерживается")
    return f"https://{host}"


def link_id(value: str, portal: str, *, project: bool) -> tuple[str, int]:
    message = "Укажите ссылку на проект портала Б24" if project else "Укажите ссылку на профиль ответственного в Б24"
    parts = _parse_https(value, message)
    pattern = _PROJECT if project else _PROFILE
    found = pattern.fullmatch(parts.path)
    if not found or f"https://{parts.hostname}" != portal:
        raise HTTPException(422, message)
    item_id = int(found[1])
    canonical = f"/workgroups/group/{item_id}/" if project else f"/company/personal/user/{item_id}/"
    return portal + canonical, item_id


def webhook_path(value: str, portal: str) -> str:
    message = "Укажите URL входящего вебхука того же портала Б24"
    parts = _parse_https(value, message)
    path = parts.path
    if f"https://{parts.hostname}" != portal or parts.query or parts.fragment or not _WEBHOOK.fullmatch(path):
        raise HTTPException(422, message)
    return path.rstrip("/") + "/"


# Задачи, поставленные в очередь по общим настройкам сервера (.env), а не по настройкам Звезды.
# Ревизии настроек Звезды начинаются с 1, поэтому 0 их не пересекает.
SERVER_REVISION = 0


@dataclass(frozen=True)
class ServerConfig:
    portal: str
    webhook: str
    project_id: int
    responsible_id: int


def server_config() -> ServerConfig | None:
    """Общие правила для всех рабочих Звёзд: BITRIX24_TASKS_* в .env. None — если не настроено или с ошибкой."""
    url = settings.BITRIX24_TASKS_WEBHOOK.strip()
    if not url or settings.BITRIX24_TASKS_PROJECT_ID <= 0 or settings.BITRIX24_TASKS_RESPONSIBLE_ID <= 0:
        return None
    try:
        parts = _parse_https(url, "")
        portal = portal_origin(f"https://{parts.hostname}")
        webhook = webhook_path(url, portal)
    except HTTPException:
        log.error("BITRIX24_TASKS_WEBHOOK is not an incoming webhook URL of a Bitrix24 portal")
        return None
    return ServerConfig(portal, webhook, settings.BITRIX24_TASKS_PROJECT_ID, settings.BITRIX24_TASKS_RESPONSIBLE_ID)


def tags() -> tuple[str, ...]:
    return tuple(dict.fromkeys(tag.strip()[:255] for tag in settings.BITRIX24_TASKS_TAGS.split(",") if tag.strip()))


async def enqueue(db: AsyncSession, task: StarTask) -> None:
    """Поставить задачу из поручения в очередь Б24. Настройки Звезды важнее общих настроек сервера."""
    integration = await db.get(StarBitrixTasks, task.star_id)
    if integration and integration.enabled:
        task.bitrix_status = "queued"
        task.bitrix_revision = integration.revision
        _event("Bitrix24 task %s queued (star settings, star %s)", task.id, task.star_id)
    elif server_config() and await db.scalar(select(Star.kind).where(Star.id == task.star_id)) == "work":
        task.bitrix_status = "queued"
        task.bitrix_revision = SERVER_REVISION
        _event("Bitrix24 task %s queued (server settings, star %s)", task.id, task.star_id)


@dataclass(frozen=True)
class Delivery:
    portal: str
    webhook: str
    project_id: int
    responsible_id: int
    title: str
    task_id: str
    deadline: str | None
    tags: tuple[str, ...] = ()


class DeliveryError(Exception):
    """A message safe to display. Never interpolate a request URL or upstream response."""


async def send(delivery: Delivery, transport: httpx.AsyncBaseTransport | None = None) -> str:
    fields = {
        "TITLE": delivery.title, "GROUP_ID": delivery.project_id, "RESPONSIBLE_ID": delivery.responsible_id,
        "XML_ID": f"quazar:{delivery.task_id}",
    }
    if delivery.deadline:
        fields["DEADLINE"] = delivery.deadline
    if delivery.tags:
        fields["TAGS"] = list(delivery.tags)
    try:
        portal = portal_origin(delivery.portal)
        async with asyncio.timeout(15):
            await _assert_public(urlsplit(portal).hostname)
            # The webhook secret is in the request path. Use the transport directly to avoid HTTPX URL logging.
            request = httpx.Request("POST", portal + delivery.webhook + "tasks.task.add",
                                    json={"fields": fields}, extensions={
                                        "timeout": {"connect": 5, "read": 8, "write": 5, "pool": 5},
                                    })
            async with (transport or httpx.AsyncHTTPTransport(trust_env=False)) as connection:
                response = await connection.handle_async_request(request)
                response.request = request
                try:
                    if response.status_code in (401, 403):
                        raise DeliveryError("Б24 отклонил вебхук. Проверьте ключ и права на задачи.")
                    if not response.is_success:
                        raise DeliveryError(_UNKNOWN if response.status_code >= 500 else "Б24 отклонил запрос.")
                    body = bytearray()
                    async for chunk in response.aiter_bytes():
                        body.extend(chunk)
                        if len(body) > 256 * 1024:
                            raise DeliveryError(_UNKNOWN)
                finally:
                    await response.aclose()
        payload = json.loads(body)
        if isinstance(payload, dict) and payload.get("error"):
            raise DeliveryError("Б24 не создал задачу. Проверьте проект, ответственного и обязательные поля портала.")
        external_id = str(payload["result"]["task"]["id"])
        if not re.fullmatch(r"[1-9][0-9]{0,18}", external_id):
            raise DeliveryError(_UNKNOWN)
        return f"{portal}/company/personal/user/{delivery.responsible_id}/tasks/task/view/{external_id}/"
    except (HTTPException, Blocked):
        raise DeliveryError("Портал Б24 недоступен или его адрес изменился.") from None
    except (httpx.HTTPError, TimeoutError, ValueError, KeyError, TypeError):
        raise DeliveryError(_UNKNOWN) from None


async def _claim(db: AsyncSession) -> tuple[str, str, Delivery | None] | None:
    task = await db.scalar(select(StarTask).where(StarTask.bitrix_status == "queued")
                           .order_by(StarTask.created_at, StarTask.id).limit(1).with_for_update(skip_locked=True))
    if task is None:
        return None
    task_id, star_id = task.id, task.star_id
    if task.bitrix_revision == SERVER_REVISION:
        integration = server_config()
        webhook = integration.webhook if integration else None
    else:
        integration = await db.get(StarBitrixTasks, task.star_id)
        if integration and (not integration.enabled or task.bitrix_revision != integration.revision):
            integration = None
        webhook = secret_box.open_sealed(integration.webhook) if integration else None
    if integration is None:
        task.bitrix_status = None
        await db.commit()
        _event("Bitrix24 task %s skipped: Bitrix24 settings were turned off or changed", task_id)
        return task_id, star_id, None
    if not webhook:
        task.bitrix_status = "failed"
        task.bitrix_error = "Сохраните входящий вебхук Б24 заново."
        await db.commit()
        _event("Bitrix24 task %s failed: webhook cannot be read", task_id)
        return task_id, star_id, None
    deadline = None
    if task.due_on:
        work_schedule = await db.scalar(select(Star.work_hours).where(Star.id == star_id))
        tz = ZoneInfo((work_schedule or work_hours.DEFAULT_SCHEDULE)["tz"])
        deadline = datetime.combine(task.due_on, time(23, 59, 59), tz).isoformat()
    delivery = Delivery(integration.portal, webhook, integration.project_id, integration.responsible_id,
                        task.title, task_id, deadline, tags())
    task.bitrix_status = "sending"
    task.bitrix_started_at = datetime.now(timezone.utc)
    await db.commit()
    return task_id, star_id, delivery


async def run_once(sessions: async_sessionmaker[AsyncSession]) -> bool:
    from app.api.stars import _broadcast

    async with sessions() as db:
        # A worker may have died after sending the POST. Keep the outcome visible and avoid a second POST.
        stale = set(await db.scalars(update(StarTask).where(
            StarTask.bitrix_status == "sending",
            StarTask.bitrix_started_at < datetime.now(timezone.utc) - timedelta(minutes=2),
        ).values(bitrix_status="failed", bitrix_error=_UNKNOWN).returning(StarTask.star_id)))
        if stale:
            await db.commit()
            _event("Bitrix24 tasks without an answer for 2 minutes marked failed (stars: %s)", ", ".join(stale))
            for star_id in stale:
                await _broadcast(db, star_id, {"type": "star_tasks_changed"})
        claim = await _claim(db)
    if claim is None:
        return False
    task_id, star_id, delivery = claim
    async with sessions() as db:
        if delivery:
            try:
                url = await send(delivery)
                values = {"bitrix_status": "sent", "bitrix_url": url}
                _event("Bitrix24 task %s sent: %s", task_id, url)
            except DeliveryError as exc:
                values = {"bitrix_status": "failed", "bitrix_error": str(exc)}
                _event("Bitrix24 task %s failed: %s", task_id, exc)
            await db.execute(update(StarTask).where(
                StarTask.id == task_id, StarTask.bitrix_status == "sending"
            ).values(**values))
            await db.commit()
        await _broadcast(db, star_id, {"type": "star_tasks_changed"})
    return True


async def run_forever(sessions: async_sessionmaker[AsyncSession]) -> None:
    while True:
        try:
            if await run_once(sessions):
                continue
        except Exception as exc:
            log.error("Bitrix24 queue failed: %s", type(exc).__name__)
        await asyncio.sleep(4)
