import asyncio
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
from app.core import ai_providers, attachments, bitrix_tasks, news, recap_drafts, recording_tracks, recording_transcription, scheduler, support, voice
from app.core.config import settings
from app.core.database import AsyncSessionLocal, Base, engine
from app.core.legacy_usernames import migrate_legacy_usernames
from app.core.legacy_avatars import migrate_legacy_avatar_urls
from app.models import Attachment, Call, PushSubscription, Star  # noqa: F401
from app.models.premium import PremiumGrant  # noqa: F401 — register the table for create_all
from app.models.auth_event import AuthEvent  # noqa: F401 — журнал входов
from app.core.auth_log import RequestContext as AuthLogContext
from app.api.auth import router as auth_router
from app.api.star_unread import router as star_unread_router
from app.api.games import router as games_router
from app.api.agent_mcp import router as agent_mcp_router
from app.api.agents import api_router as agent_api_router, router as agents_router
from app.api.device_pairing import router as device_pairing_router
from app.api.login_codes import router as login_codes_router
from app.api.passkeys import router as passkeys_router
from app.api.premium import router as premium_router
from app.api.connection_check import router as connection_check_router
from app.api.phone_verification import router as phone_verification_router
from app.api.phone_reminders import router as phone_reminders_router
from app.api.password_recovery import router as password_recovery_router, admin_router as password_recovery_admin_router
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
from app.api.link_preview import router as link_preview_router
from app.api.webhooks import hooks_router, router as webhooks_router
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
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(text("ALTER TABLE device_sessions ADD COLUMN IF NOT EXISTS telescope_session TEXT"))
        await conn.execute(
            text(
                "ALTER TABLE users ADD COLUMN IF NOT EXISTS "
                "public_key_updated_at TIMESTAMP WITH TIME ZONE"
            )
        )
        await conn.execute(
            text("ALTER TABLE users ADD COLUMN IF NOT EXISTS key_backup TEXT")
        )
        await conn.execute(text("ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS agent_name VARCHAR(48)"))
        # ИИ-агенты как коннекторы MCP (OAuth): код с PKCE и refresh-токен у подключения.
        for table, column in (("agent_codes", "client_id VARCHAR(36)"), ("agent_codes", "redirect_uri VARCHAR(512)"),
                              ("agent_codes", "code_challenge VARCHAR(128)"), ("agent_grants", "client_id VARCHAR(36)"),
                              ("agent_grants", "refresh_hash VARCHAR(64)"), ("agent_clients", "secret_hash VARCHAR(64)")):
            await conn.execute(text(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {column}"))
        # Автозапись по брони: уже созданные брони и серии — без записи (DEFAULT false), новые — как выбрали.
        for table, column in (("star_bookings", "record BOOLEAN NOT NULL DEFAULT false"),
                              ("star_bookings", "record_stopped BOOLEAN NOT NULL DEFAULT false"),
                              ("star_booking_series", "record BOOLEAN NOT NULL DEFAULT false"),
                              ("room_recordings", "booking_id VARCHAR(36)")):
            await conn.execute(text(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {column}"))
        await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_room_recordings_booking_id ON room_recordings (booking_id)"))
        await conn.execute(text("ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS title VARCHAR(200) NOT NULL DEFAULT ''"))
        await conn.execute(text("ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS metadata_version INTEGER NOT NULL DEFAULT 0"))
        # Непрочитанное в Звёздах: старым участникам считаем с момента появления колонки (now() один на ALTER).
        await conn.execute(
            text("ALTER TABLE star_members ADD COLUMN IF NOT EXISTS unread_since TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()")
        )
        # Новые ответы в ветках (таблица star_thread_reads — create_all выше): старым участникам — с этого момента.
        await conn.execute(
            text("ALTER TABLE star_members ADD COLUMN IF NOT EXISTS threads_since TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()")
        )
        await conn.execute(
            text(
                "ALTER TABLE users ADD COLUMN IF NOT EXISTS "
                "last_seen_at TIMESTAMP WITH TIME ZONE"
            )
        )
        await conn.execute(
            text("ALTER TABLE users ADD COLUMN IF NOT EXISTS manual_status VARCHAR(16)")
        )
        await conn.execute(
            text(
                "ALTER TABLE users ADD COLUMN IF NOT EXISTS "
                "manual_status_until TIMESTAMP WITH TIME ZONE"
            )
        )
        # Phone auth migration (email → phone)
        await conn.execute(
            text("ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(20)")
        )
        # Legacy email column may still exist; relax NOT NULL if present
        await conn.execute(
            text(
                """
                DO $$
                BEGIN
                  IF EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_name = 'users' AND column_name = 'email'
                  ) THEN
                    ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
                  END IF;
                END $$;
                """
            )
        )
        await conn.execute(
            text(
                """
                DO $$
                BEGIN
                  IF NOT EXISTS (
                    SELECT 1 FROM pg_constraint WHERE conname = 'users_phone_key'
                  ) AND NOT EXISTS (
                    SELECT 1 FROM pg_indexes WHERE indexname = 'ix_users_phone'
                  ) THEN
                    CREATE UNIQUE INDEX IF NOT EXISTS ix_users_phone ON users (phone)
                    WHERE phone IS NOT NULL;
                  END IF;
                END $$;
                """
            )
        )
        # Профиль: почта (колонка могла остаться от входа по почте), имя и фамилия.
        await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(254)"))
        await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS first_name VARCHAR(64)"))
        await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS last_name VARCHAR(64)"))
        # Можно ли найти по номеру; NULL — ещё не выбрал (спросим при входе).
        await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_discoverable BOOLEAN"))
        await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS theme VARCHAR(16) NOT NULL DEFAULT 'quazar'"))
        # Старые ники не латиницей → латиница, прежний ник — в «Имя» (до индекса ниже).
        await migrate_legacy_usernames(conn)
        await migrate_legacy_avatar_urls(conn)
        # Никнейм и почта уникальны без учёта регистра. Если в старых данных уже есть
        # «Alex» и «alex», индекс не создастся — тогда занятость проверяет только код.
        await conn.execute(
            text(
                """
                DO $$
                BEGIN
                  CREATE UNIQUE INDEX IF NOT EXISTS ux_users_username_lower ON users (lower(username));
                EXCEPTION WHEN unique_violation THEN
                  RAISE WARNING 'users: duplicate usernames differing only by case';
                END $$;
                """
            )
        )
        await conn.execute(
            text(
                """
                DO $$
                BEGIN
                  CREATE UNIQUE INDEX IF NOT EXISTS ux_users_email_lower ON users (lower(email))
                  WHERE email IS NOT NULL;
                EXCEPTION WHEN unique_violation THEN
                  RAISE WARNING 'users: duplicate emails differing only by case';
                END $$;
                """
            )
        )
        await conn.execute(text("ALTER TABLE stars ADD COLUMN IF NOT EXISTS avatar_url TEXT"))
        await conn.execute(text("ALTER TABLE star_members ADD COLUMN IF NOT EXISTS pseudonym TEXT"))
        await conn.execute(text("ALTER TABLE star_members ADD COLUMN IF NOT EXISTS pseudonym_version INTEGER NOT NULL DEFAULT 0"))
        # Видео в Спутниках: размеры, длительность, есть ли обложка.
        await conn.execute(text("ALTER TABLE star_files ADD COLUMN IF NOT EXISTS video JSON"))
        # Фоны: личный, Звезды, чата.
        await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS background_url TEXT"))
        await conn.execute(text("ALTER TABLE stars ADD COLUMN IF NOT EXISTS background_url TEXT"))
        await conn.execute(text("ALTER TABLE chats ADD COLUMN IF NOT EXISTS background TEXT"))
        await conn.execute(
            text("ALTER TABLE chats ADD COLUMN IF NOT EXISTS background_attachment_id VARCHAR(36)")
        )
        # Карта офиса: этаж комнаты (таблица star_floors создаётся create_all выше).
        await conn.execute(
            text(
                "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS floor_id VARCHAR(36) "
                "REFERENCES star_floors(id) ON DELETE SET NULL"
            )
        )
        await conn.execute(
            text(
                "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS access VARCHAR(16) "
                "NOT NULL DEFAULT 'open'"
            )
        )
        # Доступ к этажам: существующие этажи остаются открытыми всем.
        await conn.execute(
            text("ALTER TABLE star_floors ADD COLUMN IF NOT EXISTS access VARCHAR(8) NOT NULL DEFAULT 'all'")
        )
        await conn.execute(
            text(
                "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS listen_only BOOLEAN "
                "NOT NULL DEFAULT false"
            )
        )
        # «Скрывать, кто в комнате» для комнат со стуком.
        await conn.execute(
            text("ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS hide_people BOOLEAN NOT NULL DEFAULT false")
        )
        await conn.execute(
            text(
                "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS cabinet_owner_id VARCHAR(36) "
                "REFERENCES users(id) ON DELETE SET NULL"
            )
        )
        # Ответы и правки сообщений (таблицы реакций и «удалить у меня» — create_all выше).
        await conn.execute(
            text(
                "ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id VARCHAR(36) "
                "REFERENCES messages(id) ON DELETE SET NULL"
            )
        )
        await conn.execute(
            text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMP WITH TIME ZONE")
        )
        await conn.execute(
            text(
                "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS reply_to_id VARCHAR(36) "
                "REFERENCES star_messages(id) ON DELETE SET NULL"
            )
        )
        await conn.execute(
            text(
                "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS "
                "edited_at TIMESTAMP WITH TIME ZONE"
            )
        )
    # «Избранное» — новый тип чата. create_all существующий enum не меняет; новое значение
    # нельзя использовать в той же транзакции, где его добавили, — поэтому отдельная транзакция.
    async with engine.begin() as conn:
        await conn.execute(text("ALTER TYPE chat_type ADD VALUE IF NOT EXISTS 'saved'"))
        # Исчезающие сообщения (таблицы отложенных, напоминаний, блокировок — create_all выше).
        await conn.execute(text("ALTER TABLE chats ADD COLUMN IF NOT EXISTS ttl_seconds INTEGER"))
        # Непрочитанные в группах. Уже состоящим считаем, что всё прочитано на момент миграции.
        await conn.execute(
            text(
                "ALTER TABLE chat_members ADD COLUMN IF NOT EXISTS "
                "last_read_at TIMESTAMP WITH TIME ZONE DEFAULT now()"
            )
        )
        await conn.execute(
            text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP WITH TIME ZONE")
        )
        await conn.execute(
            text("CREATE INDEX IF NOT EXISTS ix_messages_expires_at ON messages (expires_at)")
        )
        # Игровые Звёзды: правила и приветствие, фильтр слов, звуковая панель, тайм-ауты,
        # медленный режим, временные Планеты, опросы и сборы (таблицы — create_all выше).
        for ddl in (
            "ALTER TABLE stars ADD COLUMN IF NOT EXISTS rules_text TEXT",
            "ALTER TABLE stars ADD COLUMN IF NOT EXISTS welcome_text TEXT",
            "ALTER TABLE stars ADD COLUMN IF NOT EXISTS welcome_channel_id VARCHAR(36)",
            "ALTER TABLE stars ADD COLUMN IF NOT EXISTS banned_words JSON NOT NULL DEFAULT '[]'",
            "ALTER TABLE stars ADD COLUMN IF NOT EXISTS soundboard BOOLEAN NOT NULL DEFAULT true",
            "ALTER TABLE star_members ADD COLUMN IF NOT EXISTS timeout_until TIMESTAMP WITH TIME ZONE",
            "ALTER TABLE star_members ADD COLUMN IF NOT EXISTS rules_accepted_at TIMESTAMP WITH TIME ZONE",
            "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS slow_mode_sec INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS temporary BOOLEAN NOT NULL DEFAULT false",
            "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS gathering_members JSON",
            "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS gathering_admins JSON",
            "ALTER TABLE star_lfg ADD COLUMN IF NOT EXISTS admin_ids JSON",
            "ALTER TABLE star_lfg ADD COLUMN IF NOT EXISTS floor_id VARCHAR(36) "
            "REFERENCES star_floors(id) ON DELETE SET NULL",
            "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS created_by VARCHAR(36) "
            "REFERENCES users(id) ON DELETE SET NULL",
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS kind VARCHAR(16) NOT NULL DEFAULT 'text'",
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS ref_id VARCHAR(36)",
            # Рабочие Звёзды: ветки, объявления, рабочее время, табличка на двери.
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS thread_id VARCHAR(36) "
            "REFERENCES star_messages(id) ON DELETE CASCADE",
            "CREATE INDEX IF NOT EXISTS ix_star_messages_thread_id ON star_messages (thread_id)",
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS ack_required BOOLEAN NOT NULL DEFAULT false",
            "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS announcement BOOLEAN NOT NULL DEFAULT false",
            "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS door_sign_kind VARCHAR(16)",
            "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS door_sign_text VARCHAR(80)",
            "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS door_sign_until TIMESTAMP WITH TIME ZONE",
            "ALTER TABLE stars ADD COLUMN IF NOT EXISTS work_hours_enabled BOOLEAN NOT NULL DEFAULT false",
            "ALTER TABLE stars ADD COLUMN IF NOT EXISTS work_hours JSON",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS work_schedule JSON",
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS mentions JSON",
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS mention_all BOOLEAN NOT NULL DEFAULT false",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS custom_status JSON",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS tutorials JSON",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS pins JSON",
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS link_preview JSON",
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS webhook_id VARCHAR(36) REFERENCES star_webhooks(id) ON DELETE SET NULL",
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS bot_name VARCHAR(48)",
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS bot_kind VARCHAR(16)",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_superuser BOOLEAN NOT NULL DEFAULT false",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS blocked_at TIMESTAMP WITH TIME ZONE",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS blocked_reason VARCHAR(200)",
            "ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMP WITH TIME ZONE",
            "ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS resolved_by VARCHAR(36) "
            "REFERENCES users(id) ON DELETE SET NULL",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_official BOOLEAN NOT NULL DEFAULT false",
            "ALTER TABLE star_tags ADD COLUMN IF NOT EXISTS handle VARCHAR(32)",
            "ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL",
            "ALTER TABLE oauth_flows ADD COLUMN IF NOT EXISTS client_challenge VARCHAR(64)",
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS bot_id VARCHAR(36) REFERENCES star_bots(id) ON DELETE SET NULL",
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS buttons JSON",
            # Повторяющиеся брони (таблица star_booking_series — create_all выше).
            "ALTER TABLE star_bookings ADD COLUMN IF NOT EXISTS series_id VARCHAR(36) "
            "REFERENCES star_booking_series(id) ON DELETE SET NULL",
            "CREATE INDEX IF NOT EXISTS ix_star_bookings_series_id ON star_bookings (series_id)",
            # Повестка встречи (app/core/agenda.py).
            "ALTER TABLE star_bookings ADD COLUMN IF NOT EXISTS agenda TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE star_bookings ADD COLUMN IF NOT EXISTS agenda_version INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE star_bookings ADD COLUMN IF NOT EXISTS agenda_updated_by VARCHAR(36) "
            "REFERENCES users(id) ON DELETE SET NULL",
            "ALTER TABLE star_bookings ADD COLUMN IF NOT EXISTS agenda_updated_at TIMESTAMP WITH TIME ZONE",
            "ALTER TABLE star_booking_series ADD COLUMN IF NOT EXISTS agenda TEXT NOT NULL DEFAULT ''",
        ):
            await conn.execute(text(ddl))
        await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMP WITH TIME ZONE"))
        await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMP WITH TIME ZONE"))
        await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS sessions_revoked_at TIMESTAMP WITH TIME ZONE"))
        await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_reminder_week_at TIMESTAMP WITH TIME ZONE"))
        await conn.execute(text("ALTER TABLE scheduled_messages ADD COLUMN IF NOT EXISTS notification_mentions JSON"))
        await conn.execute(text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS mention_user_ids JSONB"))
        await conn.execute(text("ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT true"))
        await conn.execute(text("ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS sound BOOLEAN NOT NULL DEFAULT true"))
        await conn.execute(text("ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS recent_message_ids JSON"))
        await conn.execute(text("ALTER TABLE notify_settings ALTER COLUMN level TYPE VARCHAR(24)"))
        await conn.execute(text("ALTER TABLE phone_verifications ADD COLUMN IF NOT EXISTS purpose VARCHAR(16) NOT NULL DEFAULT 'register'"))
        await conn.execute(text("UPDATE phone_verifications SET purpose = 'verify' WHERE purpose = 'register' AND user_id IS NOT NULL"))
        # Иностранные номера: код в Telegram вместо звонка.
        await conn.execute(text("ALTER TABLE phone_verifications ADD COLUMN IF NOT EXISTS method VARCHAR(16) NOT NULL DEFAULT 'call'"))
        await conn.execute(text("ALTER TABLE phone_verifications ADD COLUMN IF NOT EXISTS code_hash VARCHAR(64)"))
        await conn.execute(text("ALTER TABLE phone_verifications ADD COLUMN IF NOT EXISTS code_attempts INTEGER NOT NULL DEFAULT 0"))
        # Однократный переход ранее подтверждённых аккаунтов на новые способы входа.
        await conn.execute(text("UPDATE users SET sessions_revoked_at = NOW() WHERE phone_verified_at IS NOT NULL AND sessions_revoked_at IS NULL"))
        await conn.execute(text("ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS recovery_login VARCHAR(128)"))
        await conn.execute(text("ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS password_reset_at TIMESTAMP WITH TIME ZONE"))
        await conn.execute(text("ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS password_reset_by_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL"))
        await conn.execute(text("ALTER TABLE device_sessions ADD COLUMN IF NOT EXISTS e2e_public_key VARCHAR(128)"))
        # Срок сессии стал скользящим; срок самого токена храним отдельно, чтобы его можно было восстановить.
        await conn.execute(text("ALTER TABLE device_sessions ADD COLUMN IF NOT EXISTS token_expires_at TIMESTAMP WITH TIME ZONE"))
        await conn.execute(text("UPDATE device_sessions SET token_expires_at = expires_at WHERE token_expires_at IS NULL"))
        await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS premium_kind VARCHAR(16)"))
        await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS premium_until TIMESTAMP WITH TIME ZONE"))
        # Новости об обновлениях публикуются после одобрения; прежние уже разосланы.
        for column in ("status VARCHAR(16) NOT NULL DEFAULT 'published'", "title TEXT", "changes JSON", "versions JSON",
                       "revision INTEGER NOT NULL DEFAULT 0", "updated_at TIMESTAMP WITH TIME ZONE",
                       "updated_by_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL",
                       "published_at TIMESTAMP WITH TIME ZONE",
                       "published_by_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL", "merged_into VARCHAR(32)"):
            await conn.execute(text(f"ALTER TABLE news_releases ADD COLUMN IF NOT EXISTS {column}"))
        await conn.execute(text("ALTER TABLE device_sessions ADD COLUMN IF NOT EXISTS e2e_reported_at TIMESTAMP WITH TIME ZONE"))
        for column in ("commitment VARCHAR(64)", "approver_nonce VARCHAR(44)", "receiver_nonce VARCHAR(44)"):
            await conn.execute(text(f"ALTER TABLE device_pairings ADD COLUMN IF NOT EXISTS {column}"))
        # Указатели у каждого показывающего экран свои (в рабочей Комнате показывают двое).
        await conn.execute(text("ALTER TABLE room_activities ADD COLUMN IF NOT EXISTS pointer_sharers JSON NOT NULL DEFAULT '[]'"))
        await conn.execute(text(
            "UPDATE room_activities SET pointer_sharers = json_build_array(pointers_sharer_id) "
            "WHERE pointers_sharer_id IS NOT NULL AND pointer_sharers::text = '[]'"
        ))
        # Запись встречи: кто её остановил (модератор может остановить чужую, 2.8.0).
        await conn.execute(text(
            "ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS stopped_by VARCHAR(36) "
            "REFERENCES users(id) ON DELETE SET NULL"
        ))
        # Пауза записи встречи: с какого момента на паузе и сколько секунд простояла до этого.
        await conn.execute(text("ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS paused_at TIMESTAMP WITH TIME ZONE"))
        await conn.execute(text(
            "ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS paused_seconds INTEGER NOT NULL DEFAULT 0"
        ))
        # Файлы записи удалили вручную: кто и когда (сама запись и итоги остаются).
        await conn.execute(text(
            "ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS files_deleted_by VARCHAR(36) "
            "REFERENCES users(id) ON DELETE SET NULL"
        ))
        await conn.execute(text(
            "ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS files_deleted_at TIMESTAMP WITH TIME ZONE"
        ))
        # ИИ-провайдеры для расшифровки и итогов: выбор и зашифрованные ключи (Настройки сервера).
        await conn.execute(text("ALTER TABLE server_settings ADD COLUMN IF NOT EXISTS ai JSON"))
        await conn.execute(text("ALTER TABLE server_settings ADD COLUMN IF NOT EXISTS stargazer JSON"))
        for column in ("bitrix_status VARCHAR(16)", "bitrix_revision INTEGER", "bitrix_started_at TIMESTAMP WITH TIME ZONE",
                       "bitrix_url VARCHAR(512)", "bitrix_error TEXT"):
            await conn.execute(text(f"ALTER TABLE star_tasks ADD COLUMN IF NOT EXISTS {column}"))
        await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_star_task_bitrix_queue ON star_tasks "
                                "(bitrix_status, created_at, id) WHERE bitrix_status IN ('queued', 'sending')"))
        # Владельцы ресурса из окружения сервера.
        names = [n.strip().lower() for n in settings.SUPERUSER_BOOTSTRAP.split(",") if n.strip()]
        if names:
            await conn.execute(
                text("UPDATE users SET is_superuser = true WHERE lower(username) = ANY(:names)"),
                {"names": names},
            )
    # Обратная связь: чат с Quazar_Admin_bot — новый тип чата (отдельная транзакция, как у saved).
    async with engine.begin() as conn:
        await conn.execute(text("ALTER TYPE chat_type ADD VALUE IF NOT EXISTS 'support'"))
        await conn.execute(text("ALTER TYPE chat_type ADD VALUE IF NOT EXISTS 'news'"))
    async with AsyncSessionLocal() as db:
        await support.bot_user(db)
        await news.bot_user(db)
        # Какие ИИ-провайдеры выбраны в панели (иначе — CLOUDFLARE_* из окружения).
        await ai_providers.load(db)
    # Кто сейчас на Планетах — восстанавливаем из LiveKit после перезапуска (в фоне).
    app.state.voice_resync = asyncio.create_task(voice.resync())
    # Неотправленные картинки и файлы удалённых чатов — раз в час.
    app.state.attachments_sweep = asyncio.create_task(
        attachments.sweep_forever(AsyncSessionLocal)
    )
    # Отложенные сообщения, напоминания, исчезающие сообщения — раз в 5 секунд.
    app.state.scheduler = asyncio.create_task(scheduler.run_forever(AsyncSessionLocal))
    app.state.recording_transcription = asyncio.create_task(recording_transcription.run_forever(AsyncSessionLocal))
    app.state.recording_tracks = asyncio.create_task(recording_tracks.run_forever(AsyncSessionLocal))
    app.state.recap_drafts = asyncio.create_task(recap_drafts.run_forever(AsyncSessionLocal))
    app.state.bitrix_tasks = asyncio.create_task(bitrix_tasks.run_forever(AsyncSessionLocal))
    yield
    app.state.bitrix_tasks.cancel()
    app.state.recap_drafts.cancel()
    app.state.recording_tracks.cancel()
    try:
        await app.state.recording_tracks
    except asyncio.CancelledError:
        pass
    await recording_tracks.close_captures()
    app.state.recording_transcription.cancel()
    try:
        await app.state.recording_transcription
    except asyncio.CancelledError:
        pass
    app.state.attachments_sweep.cancel()
    app.state.scheduler.cancel()


app = FastAPI(title="Quazar API", version="0.1.0", lifespan=lifespan)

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
app.include_router(guest_public_router)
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
