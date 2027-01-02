import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response
from sqlalchemy import text

from app.core.avatars import avatars_dir
from app.core.backgrounds import backgrounds_dir
from app.core.star_assets import stars_media_dir
from app.core import ai_providers, attachments, cluster, bitrix_tasks, live, migrations, news, recap_drafts, recording_tracks, scheduler, support, telescope, voice
from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.models import Attachment, Call, PushSubscription, Star  # noqa: F401
from app.models.premium import PremiumGrant  # noqa: F401 — register the table in Base.metadata (Alembic)
from app.models.auth_event import AuthEvent  # noqa: F401 — журнал входов
from app.core.auth_log import RequestContext as AuthLogContext
from app.api.auth import router as auth_router
from app.api.star_unread import router as star_unread_router
from app.api.games import router as games_router
from app.api.agent_mcp import router as agent_mcp_router
from app.api.agents import api_router as agent_api_router, router as agents_router
from app.api.device_pairing import router as device_pairing_router
from app.api.login_codes import router as login_codes_router
from app.api.trusted_phones import router as trusted_phones_router
from app.api.passkeys import router as passkeys_router
from app.api.premium import router as premium_router
from app.api.connection_check import router as connection_check_router
from app.api.phone_verification import router as phone_verification_router
from app.api.phone_reminders import router as phone_reminders_router
from app.api.password_recovery import router as password_recovery_router, admin_router as password_recovery_admin_router
from app.api.account_deletion import router as account_deletion_router
from app.api.users import router as users_router
from app.api.tutorials import router as tutorials_router
from app.api.pinned import router as pinned_router
from app.api.chats import router as chats_router
from app.api.messages import router as messages_router
from app.api.later import reminders_router, scheduled_router
from app.api.star_later import router as star_scheduled_router
from app.api.moderation import router as moderation_router
from app.api.attachments import router as attachments_router
from app.api.transcription import router as transcription_router
from app.api.recording_transcription import router as recording_transcription_router
from app.api.recording_tracks import router as recording_tracks_router
from app.api.calls import router as calls_router
from app.api.push import router as push_router
from app.api.doors import router as doors_router
from app.api.office import router as office_router
from app.api.room_activities import router as room_activities_router
from app.api.star_community import router as star_community_router
from app.api.star_play import router as star_play_router
from app.api.star_work import me_router as star_work_me_router
from app.api.star_work import router as star_work_router
from app.api.star_tasks import router as star_tasks_router
from app.api.star_tasks import me_router as my_tasks_router
from app.api.star_bitrix_tasks import router as star_bitrix_tasks_router
from app.api.star_telescope import router as star_telescope_router
from app.api.star_files import router as star_files_router
from app.api.recordings import router as recordings_router
from app.api.meeting_recaps import router as meeting_recaps_router
from app.api.meeting_recaps import room_router as room_recaps_router
from app.api.notify import router as notify_router
from app.api.admin import router as admin_router
from app.api.pins import router as pins_router
from app.api.star_bookmarks import router as star_bookmarks_router
from app.api.star_notes import router as star_notes_router
from app.api.star_shares import invites_router as star_share_invites_router
from app.api.star_shares import router as star_shares_router
from app.api.bots import api_router as bot_api_router
from app.api.bots import router as bots_router
from app.api.workflows import router as workflows_router
from app.api.oauth import me_router as oauth_me_router
from app.api.oauth import router as oauth_router
from app.api.oauth_provider import router as oauth_provider_router
from app.api.search import router as search_router
from app.api.live import router as live_router
from app.api.link_preview import router as link_preview_router
from app.api.webhooks import hooks_router, router as webhooks_router
from app.api.guest_chat import router as guest_chat_router
from app.api.guide import router as guide_router
from app.api.guide_convert import router as guide_convert_router
from app.api.guide_person import router as guide_person_router
from app.api.guests import public_router as guest_public_router, router as guests_router
from app.api.stars import invites_router as star_invites_router
from app.api.stars import router as stars_router
from app.api.voice import router as voice_router
from app.api.voice import webhook_router as livekit_webhook_router
from app.api.stickers import FILES_PATH as STICKER_FILES_PATH
from app.api.stickers import StickerFiles
from app.api.stickers import router as stickers_router
from app.api.contacts import router as contacts_router
from app.api.inbox import router as inbox_router
from app.api.support import admin_router as support_admin_router
from app.api.support import router as support_router
from app.core.stickers import STICKERS_DIR
from app.ws.router import router as ws_router


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("X-Frame-Options", "DENY")
        if settings.CONTENT_SECURITY_POLICY:
            response.headers.setdefault(
                "Content-Security-Policy", settings.CONTENT_SECURITY_POLICY
            )
        return response


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Схема БД — миграциями Alembic (backend/migrations), до приёма запросов.
    await migrations.upgrade(engine)
    # Владельцы ресурса из окружения сервера.
    names = [n.strip().lower() for n in settings.SUPERUSER_BOOTSTRAP.split(",") if n.strip()]
    if names:
        async with engine.begin() as conn:
            await conn.execute(
                text("UPDATE users SET is_superuser = true WHERE lower(username) = ANY(:names)"),
                {"names": names},
            )
    async with AsyncSessionLocal() as db:
        await support.bot_user(db)
        await news.bot_user(db)
        # Какие AI-провайдеры выбраны в панели (иначе — CLOUDFLARE_* из окружения).
        await ai_providers.load(db)
        # Телескоп: учётки OWUI из настроек закрепляются за id пользователей (не за именами).
        try:
            await telescope.bind_accounts(db)
        except Exception:  # noqa: BLE001 — пилот не должен мешать старту мессенджера
            await db.rollback()
            logging.getLogger(__name__).exception("Телескоп: не удалось закрепить учётки OWUI")
    # Несколько копий backend: общее состояние и шина через Redis (без SHARED_STATE_URL — одна копия).
    await cluster.start()
    live.stop_with_server()
    app.state.background = []
    if cluster.runs_background():
        # Фоновые задачи — в одной копии (роль all или worker), иначе они бы шли дважды.
        background = {
            # Кто сейчас на Планетах — сверяем с LiveKit после запуска.
            "voice_resync": voice.resync(),
            # Неотправленные картинки и файлы удалённых чатов — раз в час.
            "attachments_sweep": attachments.sweep_forever(AsyncSessionLocal),
            # Отложенные сообщения, напоминания, исчезающие сообщения — раз в 5 секунд.
            "scheduler": scheduler.run_forever(AsyncSessionLocal),
            "recording_tracks": recording_tracks.run_forever(AsyncSessionLocal),
            "recap_drafts": recap_drafts.run_forever(AsyncSessionLocal),
            "bitrix_tasks": bitrix_tasks.run_forever(AsyncSessionLocal),
        }
        for name, job in background.items():
            task = asyncio.create_task(job, name=name)
            setattr(app.state, name, task)
            app.state.background.append(task)
    else:
        # Сверку с LiveKit делает фоновая копия; здесь реестр уже общий.
        voice.restored = True
    yield
    # Сначала задачи, которые пишут на диск и в базу: дожидаемся их отмены.
    for task in app.state.background:
        task.cancel()
    if app.state.background:
        await asyncio.wait(app.state.background, timeout=15)
    await recording_tracks.close_captures()
    await cluster.stop()


app = FastAPI(title="Quazar API", version="0.1.0", lifespan=lifespan)


@app.get("/healthz", include_in_schema=False)
async def healthz() -> dict:
    """Копия готова принимать запросы (для проверки при выкладке по очереди)."""
    return {"ok": True, "role": cluster.role()}

_cors_origins = settings.cors_origins_list
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=_cors_origins != ["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(SecurityHeadersMiddleware)
# Снаружи всех: IP, браузер и приложение запроса — для журнала входов (HTTP и WebSocket).
app.add_middleware(AuthLogContext)

app.include_router(auth_router)
app.include_router(passkeys_router)
app.include_router(device_pairing_router)
app.include_router(login_codes_router)
app.include_router(trusted_phones_router)
app.include_router(premium_router)
app.include_router(connection_check_router)
app.include_router(phone_verification_router)
app.include_router(phone_reminders_router)
app.include_router(password_recovery_router)
app.include_router(password_recovery_admin_router)
app.include_router(oauth_router)
app.include_router(oauth_provider_router)
app.include_router(oauth_me_router)
app.include_router(moderation_router)
app.include_router(star_work_me_router)
app.include_router(notify_router)
app.include_router(support_admin_router)
app.include_router(admin_router)
app.include_router(support_router)
app.include_router(tutorials_router)
app.include_router(pinned_router)
app.include_router(users_router)
app.include_router(account_deletion_router)
app.include_router(chats_router)
app.include_router(messages_router)
app.include_router(scheduled_router)
app.include_router(star_scheduled_router)
app.include_router(reminders_router)
app.include_router(attachments_router)
app.include_router(transcription_router)
app.include_router(recording_transcription_router)
app.include_router(recording_tracks_router)
app.include_router(calls_router)
app.include_router(push_router)
app.include_router(live_router)
app.include_router(star_unread_router)
app.include_router(agents_router)
app.include_router(agent_api_router)
app.include_router(agent_mcp_router)
app.include_router(games_router)
app.include_router(stars_router)
app.include_router(star_community_router)
app.include_router(star_play_router)
app.include_router(star_work_router)
app.include_router(star_tasks_router)
app.include_router(star_bitrix_tasks_router)
app.include_router(star_telescope_router)
app.include_router(my_tasks_router)
app.include_router(star_files_router)
# /recap должен открываться раньше маршрута загрузки /recordings/{rec_id}/{kind}.
app.include_router(meeting_recaps_router)
app.include_router(room_recaps_router)
app.include_router(recordings_router)
app.include_router(pins_router)
app.include_router(star_bookmarks_router)
app.include_router(star_notes_router)
app.include_router(star_shares_router)
app.include_router(star_share_invites_router)
app.include_router(bots_router)
app.include_router(bot_api_router)
app.include_router(workflows_router)
app.include_router(search_router)
app.include_router(link_preview_router)
app.include_router(webhooks_router)
app.include_router(hooks_router)
app.include_router(guests_router)
app.include_router(guest_chat_router)
app.include_router(guest_public_router)
app.include_router(guide_router)
app.include_router(guide_convert_router)
app.include_router(guide_person_router)
app.include_router(star_invites_router)
app.include_router(voice_router)
app.include_router(office_router)
app.include_router(room_activities_router)
app.include_router(doors_router)
app.include_router(livekit_webhook_router)
app.include_router(stickers_router)
app.include_router(contacts_router)
app.include_router(inbox_router)
app.include_router(ws_router)

# Публично — только аватары и фоны (приложения и Звёзд). Картинки и фоны чатов (MEDIA_ROOT/attachments) отдаёт API участникам.
app.mount("/media/avatars", StaticFiles(directory=str(avatars_dir())), name="media")
app.mount(
    "/media/backgrounds", StaticFiles(directory=str(backgrounds_dir())), name="backgrounds"
)
# Стикеры, эмодзи и звуки Звёзд — публичные, как аватары.
app.mount("/media/stars", StaticFiles(directory=str(stars_media_dir())), name="star-assets")
app.mount(
    STICKER_FILES_PATH,
    StickerFiles(directory=str(STICKERS_DIR), check_dir=False),
    name="sticker-files",
)
