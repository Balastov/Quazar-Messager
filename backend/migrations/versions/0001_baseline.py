"""Базовая схема: всё, что раньше делали create_all и ALTER TABLE в lifespan (app/main.py, 3.0.0).

Ревизия работает на любой базе:
- пустая база — создаются все таблицы и индексы (снимок моделей на 3.0.0, дальше модели
  меняются только новыми ревизиями);
- база, созданная прежним стартом (прод), — существующие таблицы не трогаются, как и при
  create_all; создаются только недостающие, а затем выполняются прежние идемпотентные
  ALTER ... IF NOT EXISTS — те же, что выполнялись при каждом старте до перехода на Alembic.
  Поэтому stamp не нужен: `alembic upgrade head` на проде просто повторяет прежний старт
  один последний раз и записывает версию 0001.

Revision ID: 0001
Revises:
Create Date: 2026-12-13
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy import text
from sqlalchemy.dialects import postgresql

from app.core.legacy_avatars import migrate_legacy_avatar_urls_sync
from app.core.legacy_usernames import migrate_legacy_usernames_sync

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

# Таблицы, созданные этой ревизией: индексы создаём только им (create_all тоже не добавлял
# индексы в уже существующие таблицы — на проде это была бы долгая блокировка).
_created: set[str] = set()


def _create_table(name, *columns, **kw):
    if sa.inspect(op.get_bind()).has_table(name):
        return
    op.create_table(name, *columns, **kw)
    _created.add(name)


def _create_index(name, table, columns, **kw):
    if table in _created:
        op.create_index(name, table, columns, **kw)


def upgrade() -> None:
    _created.clear()
    _create_tables()
    _legacy_alters(op.get_bind())


def downgrade() -> None:
    raise NotImplementedError("Базовую схему не откатываем: это удалило бы все данные.")


def _create_tables() -> None:
    _create_table('agent_clients',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('name', sa.String(length=48), nullable=False),
    sa.Column('redirect_uris', sa.JSON(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('last_used_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('secret_hash', sa.String(length=64), nullable=True),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_agent_clients_last_used_at'), 'agent_clients', ['last_used_at'], unique=False)
    _create_table('auth_events',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=True),
    sa.Column('session_id', sa.String(length=36), nullable=True),
    sa.Column('event', sa.String(length=16), nullable=False),
    sa.Column('reason', sa.String(length=32), nullable=True),
    sa.Column('detail', sa.String(length=300), nullable=True),
    sa.Column('ip', sa.String(length=64), nullable=True),
    sa.Column('user_agent', sa.String(length=300), nullable=True),
    sa.Column('client', sa.String(length=32), nullable=True),
    sa.Column('path', sa.String(length=120), nullable=True),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_auth_events_at'), 'auth_events', ['at'], unique=False)
    _create_index('ix_auth_events_user_at', 'auth_events', ['user_id', 'at'], unique=False)
    _create_table('chats',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('type', sa.Enum('direct', 'group', 'saved', 'support', 'news', name='chat_type'), nullable=False),
    sa.Column('name', sa.String(length=128), nullable=True),
    sa.Column('background', sa.Text(), nullable=True),
    sa.Column('background_attachment_id', sa.String(length=36), nullable=True),
    sa.Column('ttl_seconds', sa.Integer(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.PrimaryKeyConstraint('id')
    )
    _create_table('device_pair_limits',
    sa.Column('key', sa.String(length=96), nullable=False),
    sa.Column('bucket', sa.DateTime(timezone=True), nullable=False),
    sa.Column('hits', sa.Integer(), nullable=False),
    sa.PrimaryKeyConstraint('key', 'bucket')
    )
    _create_table('server_settings',
    sa.Column('id', sa.Integer(), autoincrement=False, nullable=False),
    sa.Column('recording_tracks_enabled', sa.Boolean(), nullable=False),
    sa.Column('ai', sa.JSON(), nullable=True),
    sa.Column('stargazer', sa.JSON(), nullable=True),
    sa.CheckConstraint('id = 1', name='server_settings_singleton'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_table('transcription_usage',
    sa.Column('day', sa.Date(), nullable=False),
    sa.Column('bucket', sa.String(length=48), nullable=False),
    sa.Column('seconds', sa.Integer(), nullable=False),
    sa.Column('requests', sa.Integer(), nullable=False),
    sa.PrimaryKeyConstraint('day', 'bucket')
    )
    _create_table('users',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('username', sa.String(length=64), nullable=False),
    sa.Column('phone', sa.String(length=20), nullable=False),
    sa.Column('phone_verified_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('sessions_revoked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('phone_reminder_week_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('email', sa.String(length=254), nullable=True),
    sa.Column('first_name', sa.String(length=64), nullable=True),
    sa.Column('last_name', sa.String(length=64), nullable=True),
    sa.Column('phone_discoverable', sa.Boolean(), nullable=True),
    sa.Column('theme', sa.String(length=16), server_default='quazar', nullable=False),
    sa.Column('password_hash', sa.String(length=256), nullable=True),
    sa.Column('password_changed_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('avatar_url', sa.Text(), nullable=True),
    sa.Column('background_url', sa.Text(), nullable=True),
    sa.Column('public_key', sa.Text(), nullable=True),
    sa.Column('public_key_updated_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('key_backup', sa.Text(), nullable=True),
    sa.Column('last_seen_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('manual_status', sa.String(length=16), nullable=True),
    sa.Column('manual_status_until', sa.DateTime(timezone=True), nullable=True),
    sa.Column('work_schedule', sa.JSON(), nullable=True),
    sa.Column('custom_status', sa.JSON(), nullable=True),
    sa.Column('tutorials', sa.JSON(), nullable=True),
    sa.Column('pins', sa.JSON(), nullable=True),
    sa.Column('premium_kind', sa.String(length=16), nullable=True),
    sa.Column('premium_until', sa.DateTime(timezone=True), nullable=True),
    sa.Column('is_superuser', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('is_official', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('blocked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('blocked_reason', sa.String(length=200), nullable=True),
    sa.Column('is_active', sa.Boolean(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_users_phone'), 'users', ['phone'], unique=True)
    _create_index(op.f('ix_users_username'), 'users', ['username'], unique=True)
    _create_table('agent_codes',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('code_hash', sa.String(length=64), nullable=False),
    sa.Column('scopes', sa.JSON(), nullable=False),
    sa.Column('star_ids', sa.JSON(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('used_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('client_id', sa.String(length=36), nullable=True),
    sa.Column('redirect_uri', sa.String(length=512), nullable=True),
    sa.Column('code_challenge', sa.String(length=128), nullable=True),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('code_hash')
    )
    _create_index(op.f('ix_agent_codes_expires_at'), 'agent_codes', ['expires_at'], unique=False)
    _create_index(op.f('ix_agent_codes_user_id'), 'agent_codes', ['user_id'], unique=False)
    _create_table('agent_grants',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('name', sa.String(length=48), nullable=False),
    sa.Column('token_hash', sa.String(length=64), nullable=False),
    sa.Column('scopes', sa.JSON(), nullable=False),
    sa.Column('star_ids', sa.JSON(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('last_used_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('revoked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('client_id', sa.String(length=36), nullable=True),
    sa.Column('refresh_hash', sa.String(length=64), nullable=True),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_agent_grants_user_id'), 'agent_grants', ['user_id'], unique=False)
    _create_table('calls',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('chat_id', sa.String(length=36), nullable=False),
    sa.Column('caller_id', sa.String(length=36), nullable=True),
    sa.Column('callee_id', sa.String(length=36), nullable=True),
    sa.Column('media', sa.Enum('audio', 'video', 'audio_video', name='call_media'), nullable=False),
    sa.Column('status', sa.Enum('ringing', 'active', 'ended', 'missed', 'rejected', 'failed', 'busy', name='call_status'), nullable=False),
    sa.Column('started_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('answered_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('ended_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('duration_sec', sa.Integer(), nullable=True),
    sa.ForeignKeyConstraint(['callee_id'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['caller_id'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['chat_id'], ['chats.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_calls_chat_id'), 'calls', ['chat_id'], unique=False)
    _create_index(op.f('ix_calls_status'), 'calls', ['status'], unique=False)
    _create_table('chat_members',
    sa.Column('chat_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('role', sa.Enum('owner', 'admin', 'member', name='member_role'), nullable=False),
    sa.Column('joined_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('last_read_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['chat_id'], ['chats.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('chat_id', 'user_id')
    )
    _create_table('contact_syncs',
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('synced_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('total', sa.Integer(), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('user_id')
    )
    _create_table('device_sessions',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('token_hash', sa.String(length=64), nullable=False),
    sa.Column('token_jti', sa.String(length=64), nullable=True),
    sa.Column('name', sa.String(length=160), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('issued_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('last_seen_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('token_expires_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('revoked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('telescope_session', sa.Text(), nullable=True),
    sa.Column('e2e_public_key', sa.String(length=128), nullable=True),
    sa.Column('e2e_reported_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('token_hash')
    )
    _create_index(op.f('ix_device_sessions_expires_at'), 'device_sessions', ['expires_at'], unique=False)
    _create_index(op.f('ix_device_sessions_user_id'), 'device_sessions', ['user_id'], unique=False)
    _create_table('fcm_devices',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('token', sa.String(length=4096), nullable=False),
    sa.Column('app_version', sa.String(length=32), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('token', name='uq_fcm_token')
    )
    _create_index(op.f('ix_fcm_devices_user_id'), 'fcm_devices', ['user_id'], unique=False)
    _create_table('inbox_notifications',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('kind', sa.String(length=32), nullable=False),
    sa.Column('title', sa.String(length=200), nullable=False),
    sa.Column('body', sa.Text(), nullable=False),
    sa.Column('data', sa.JSON(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('read_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index('ix_inbox_user_created', 'inbox_notifications', ['user_id', 'created_at'], unique=False)
    _create_table('key_archives',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('for_key', sa.String(length=64), nullable=False),
    sa.Column('blob', sa.Text(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_key_archives_user_id'), 'key_archives', ['user_id'], unique=False)
    _create_table('login_codes',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('token_hash', sa.String(length=64), nullable=False),
    sa.Column('code_hash', sa.String(length=64), nullable=False),
    sa.Column('device_name', sa.String(length=160), nullable=False),
    sa.Column('ip_hash', sa.String(length=64), nullable=False),
    sa.Column('message_id', sa.String(length=36), nullable=True),
    sa.Column('state', sa.String(length=16), nullable=False),
    sa.Column('attempts', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('used_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('token_hash')
    )
    _create_index(op.f('ix_login_codes_created_at'), 'login_codes', ['created_at'], unique=False)
    _create_index(op.f('ix_login_codes_user_id'), 'login_codes', ['user_id'], unique=False)
    _create_table('messages',
    sa.Column('mention_user_ids', postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), nullable=True),
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('chat_id', sa.String(length=36), nullable=False),
    sa.Column('sender_id', sa.String(length=36), nullable=True),
    sa.Column('payload', sa.Text(), nullable=False),
    sa.Column('status', sa.Enum('sent', 'delivered', 'read', name='message_status'), nullable=False),
    sa.Column('reply_to_id', sa.String(length=36), nullable=True),
    sa.Column('edited_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['chat_id'], ['chats.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['reply_to_id'], ['messages.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['sender_id'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_messages_chat_id'), 'messages', ['chat_id'], unique=False)
    _create_index(op.f('ix_messages_created_at'), 'messages', ['created_at'], unique=False)
    _create_index(op.f('ix_messages_expires_at'), 'messages', ['expires_at'], unique=False)
    _create_table('news_inboxes',
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('chat_id', sa.String(length=36), nullable=False),
    sa.ForeignKeyConstraint(['chat_id'], ['chats.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('user_id'),
    sa.UniqueConstraint('chat_id')
    )
    _create_table('news_releases',
    sa.Column('version', sa.String(length=32), nullable=False),
    sa.Column('payload', sa.Text(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('status', sa.String(length=16), nullable=False),
    sa.Column('title', sa.Text(), nullable=True),
    sa.Column('changes', sa.JSON(), nullable=True),
    sa.Column('versions', sa.JSON(), nullable=True),
    sa.Column('revision', sa.Integer(), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('updated_by_id', sa.String(length=36), nullable=True),
    sa.Column('published_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('published_by_id', sa.String(length=36), nullable=True),
    sa.Column('merged_into', sa.String(length=32), nullable=True),
    sa.ForeignKeyConstraint(['published_by_id'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['updated_by_id'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('version')
    )
    _create_table('notify_settings',
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('scope', sa.String(length=8), nullable=False),
    sa.Column('target_id', sa.String(length=36), nullable=False),
    sa.Column('level', sa.String(length=24), nullable=True),
    sa.Column('muted_until', sa.DateTime(timezone=True), nullable=True),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('user_id', 'scope', 'target_id')
    )
    _create_table('oauth_access_tokens',
    sa.Column('token_hash', sa.String(length=64), nullable=False),
    sa.Column('code_hash', sa.String(length=64), nullable=False),
    sa.Column('client_id', sa.String(length=64), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('revoked_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('token_hash')
    )
    _create_index(op.f('ix_oauth_access_tokens_code_hash'), 'oauth_access_tokens', ['code_hash'], unique=False)
    _create_index(op.f('ix_oauth_access_tokens_expires_at'), 'oauth_access_tokens', ['expires_at'], unique=False)
    _create_index(op.f('ix_oauth_access_tokens_user_id'), 'oauth_access_tokens', ['user_id'], unique=False)
    _create_table('oauth_codes',
    sa.Column('code_hash', sa.String(length=64), nullable=False),
    sa.Column('client_id', sa.String(length=64), nullable=False),
    sa.Column('redirect_uri', sa.String(length=512), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('code_challenge', sa.String(length=128), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('used_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('code_hash')
    )
    _create_index(op.f('ix_oauth_codes_expires_at'), 'oauth_codes', ['expires_at'], unique=False)
    _create_index(op.f('ix_oauth_codes_user_id'), 'oauth_codes', ['user_id'], unique=False)
    _create_table('oauth_flows',
    sa.Column('state', sa.String(length=64), nullable=False),
    sa.Column('provider', sa.String(length=16), nullable=False),
    sa.Column('verifier', sa.String(length=128), nullable=False),
    sa.Column('mode', sa.String(length=8), nullable=False),
    sa.Column('client', sa.String(length=8), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=True),
    sa.Column('handoff', sa.String(length=64), nullable=True),
    sa.Column('client_challenge', sa.String(length=64), nullable=True),
    sa.Column('profile', sa.JSON(), nullable=True),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('state')
    )
    _create_index(op.f('ix_oauth_flows_handoff'), 'oauth_flows', ['handoff'], unique=True)
    _create_table('passkey_challenges',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('purpose', sa.String(length=16), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=True),
    sa.Column('challenge', sa.String(length=128), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_passkey_challenges_expires_at'), 'passkey_challenges', ['expires_at'], unique=False)
    _create_table('passkey_handoffs',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('code_hash', sa.String(length=64), nullable=False),
    sa.Column('challenge', sa.String(length=43), nullable=False),
    sa.Column('box_key', sa.String(length=44), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('sealed_seed', sa.Text(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('used_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('code_hash')
    )
    _create_index(op.f('ix_passkey_handoffs_expires_at'), 'passkey_handoffs', ['expires_at'], unique=False)
    _create_table('passkeys',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('credential_id', sa.String(length=1400), nullable=False),
    sa.Column('public_key', sa.Text(), nullable=False),
    sa.Column('sign_count', sa.Integer(), nullable=False),
    sa.Column('name', sa.String(length=160), nullable=False),
    sa.Column('transports', sa.String(length=160), nullable=False),
    sa.Column('backed_up', sa.Boolean(), nullable=False),
    sa.Column('key_backup', sa.Text(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('last_used_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('credential_id')
    )
    _create_index(op.f('ix_passkeys_user_id'), 'passkeys', ['user_id'], unique=False)
    _create_table('phone_verifications',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('token_hash', sa.String(length=64), nullable=False),
    sa.Column('phone', sa.String(length=20), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=True),
    sa.Column('purpose', sa.String(length=16), server_default='register', nullable=False),
    sa.Column('ip_hash', sa.String(length=64), nullable=False),
    sa.Column('method', sa.String(length=16), server_default='call', nullable=False),
    sa.Column('campaign_id', sa.String(length=32), nullable=False),
    sa.Column('call_id', sa.String(length=64), nullable=True),
    sa.Column('call_phone', sa.String(length=20), nullable=True),
    sa.Column('code_hash', sa.String(length=64), nullable=True),
    sa.Column('code_attempts', sa.Integer(), server_default='0', nullable=False),
    sa.Column('state', sa.String(length=16), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('checked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('verified_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('used_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('call_id')
    )
    _create_index(op.f('ix_phone_verifications_ip_hash'), 'phone_verifications', ['ip_hash'], unique=False)
    _create_index(op.f('ix_phone_verifications_phone'), 'phone_verifications', ['phone'], unique=False)
    _create_index(op.f('ix_phone_verifications_token_hash'), 'phone_verifications', ['token_hash'], unique=True)
    _create_table('premium_grants',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=True),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('starts_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('ends_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('phone_hash', sa.String(length=64), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('created_by_id', sa.String(length=36), nullable=True),
    sa.Column('revoked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('revoked_by_id', sa.String(length=36), nullable=True),
    sa.ForeignKeyConstraint(['created_by_id'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['revoked_by_id'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_premium_grants_user_id'), 'premium_grants', ['user_id'], unique=False)
    _create_index('ux_premium_trial_phone', 'premium_grants', ['phone_hash'], unique=True, postgresql_where=sa.text("kind = 'trial'"))
    _create_index('ux_premium_trial_user', 'premium_grants', ['user_id'], unique=True, postgresql_where=sa.text("kind = 'trial'"))
    _create_table('push_subscriptions',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('endpoint', sa.Text(), nullable=False),
    sa.Column('p256dh', sa.Text(), nullable=False),
    sa.Column('auth', sa.Text(), nullable=False),
    sa.Column('user_agent', sa.Text(), nullable=True),
    sa.Column('enabled', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('sound', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('recent_message_ids', sa.JSON(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('endpoint', name='uq_push_endpoint')
    )
    _create_index(op.f('ix_push_subscriptions_user_id'), 'push_subscriptions', ['user_id'], unique=False)
    _create_table('stars',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('name', sa.String(length=64), nullable=False),
    sa.Column('avatar_url', sa.Text(), nullable=True),
    sa.Column('background_url', sa.Text(), nullable=True),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('owner_id', sa.String(length=36), nullable=False),
    sa.Column('role_permissions', sa.JSON(), nullable=False),
    sa.Column('rules_text', sa.Text(), nullable=True),
    sa.Column('welcome_text', sa.Text(), nullable=True),
    sa.Column('welcome_channel_id', sa.String(length=36), nullable=True),
    sa.Column('banned_words', sa.JSON(), server_default='[]', nullable=False),
    sa.Column('soundboard', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('work_hours_enabled', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('work_hours', sa.JSON(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['owner_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_stars_owner_id'), 'stars', ['owner_id'], unique=False)
    _create_table('user_blocks',
    sa.Column('blocker_id', sa.String(length=36), nullable=False),
    sa.Column('blocked_id', sa.String(length=36), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['blocked_id'], ['users.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['blocker_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('blocker_id', 'blocked_id')
    )
    _create_index(op.f('ix_user_blocks_blocked_id'), 'user_blocks', ['blocked_id'], unique=False)
    _create_table('user_contacts',
    sa.Column('owner_id', sa.String(length=36), nullable=False),
    sa.Column('contact_id', sa.String(length=36), nullable=False),
    sa.Column('name', sa.String(length=128), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['contact_id'], ['users.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['owner_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('owner_id', 'contact_id')
    )
    _create_index(op.f('ix_user_contacts_owner_id'), 'user_contacts', ['owner_id'], unique=False)
    _create_table('user_identities',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('provider', sa.String(length=16), nullable=False),
    sa.Column('subject', sa.String(length=64), nullable=False),
    sa.Column('email', sa.String(length=254), nullable=True),
    sa.Column('login', sa.String(length=64), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('provider', 'subject')
    )
    _create_index(op.f('ix_user_identities_user_id'), 'user_identities', ['user_id'], unique=False)
    _create_table('user_reports',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('reporter_id', sa.String(length=36), nullable=True),
    sa.Column('target_id', sa.String(length=36), nullable=True),
    sa.Column('chat_id', sa.String(length=36), nullable=True),
    sa.Column('reason', sa.String(length=16), nullable=False),
    sa.Column('comment', sa.Text(), nullable=True),
    sa.Column('evidence', sa.JSON(), nullable=False),
    sa.Column('resolved_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('resolved_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['chat_id'], ['chats.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['reporter_id'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['resolved_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['target_id'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_user_reports_created_at'), 'user_reports', ['created_at'], unique=False)
    _create_index(op.f('ix_user_reports_reporter_id'), 'user_reports', ['reporter_id'], unique=False)
    _create_index(op.f('ix_user_reports_target_id'), 'user_reports', ['target_id'], unique=False)
    _create_table('attachments',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('chat_id', sa.String(length=36), nullable=False),
    sa.Column('uploader_id', sa.String(length=36), nullable=True),
    sa.Column('message_id', sa.String(length=36), nullable=True),
    sa.Column('size', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['chat_id'], ['chats.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['uploader_id'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_attachments_chat_id'), 'attachments', ['chat_id'], unique=False)
    _create_index(op.f('ix_attachments_created_at'), 'attachments', ['created_at'], unique=False)
    _create_index(op.f('ix_attachments_message_id'), 'attachments', ['message_id'], unique=False)
    _create_table('chat_pins',
    sa.Column('chat_id', sa.String(length=36), nullable=False),
    sa.Column('message_id', sa.String(length=36), nullable=False),
    sa.Column('pinned_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['chat_id'], ['chats.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['pinned_by'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('chat_id', 'message_id')
    )
    _create_table('connection_checks',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('session_id', sa.String(length=36), nullable=True),
    sa.Column('subscription_id', sa.String(length=36), nullable=True),
    sa.Column('transport', sa.String(length=16), nullable=False),
    sa.Column('state', sa.String(length=16), nullable=False),
    sa.Column('error_code', sa.String(length=40), nullable=True),
    sa.Column('secret_hash', sa.String(length=64), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['session_id'], ['device_sessions.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['subscription_id'], ['push_subscriptions.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_connection_checks_created_at'), 'connection_checks', ['created_at'], unique=False)
    _create_index(op.f('ix_connection_checks_expires_at'), 'connection_checks', ['expires_at'], unique=False)
    _create_index(op.f('ix_connection_checks_user_id'), 'connection_checks', ['user_id'], unique=False)
    _create_table('device_pairings',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('state', sa.String(length=16), nullable=False),
    sa.Column('code_hash', sa.String(length=64), nullable=True),
    sa.Column('invite_secret_hash', sa.String(length=64), nullable=True),
    sa.Column('receiver_secret_hash', sa.String(length=64), nullable=True),
    sa.Column('receiver_public_key', sa.String(length=44), nullable=True),
    sa.Column('approver_public_key', sa.String(length=44), nullable=True),
    sa.Column('user_id', sa.String(length=36), nullable=True),
    sa.Column('approver_session_id', sa.String(length=36), nullable=True),
    sa.Column('target_session_id', sa.String(length=36), nullable=True),
    sa.Column('account_public_key', sa.String(length=128), nullable=True),
    sa.Column('security_stamp', sa.String(length=64), nullable=False),
    sa.Column('device_name', sa.String(length=160), nullable=False),
    sa.Column('encrypted_keys', sa.JSON(), nullable=True),
    sa.Column('commitment', sa.String(length=64), nullable=True),
    sa.Column('approver_nonce', sa.String(length=44), nullable=True),
    sa.Column('receiver_nonce', sa.String(length=44), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('approved_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('consumed_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['approver_session_id'], ['device_sessions.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['target_session_id'], ['device_sessions.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('code_hash')
    )
    _create_index(op.f('ix_device_pairings_expires_at'), 'device_pairings', ['expires_at'], unique=False)
    _create_table('hidden_messages',
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('message_id', sa.String(length=36), nullable=False),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('user_id', 'message_id')
    )
    _create_table('message_reactions',
    sa.Column('message_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('payload', sa.Text(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('message_id', 'user_id')
    )
    _create_table('message_read_receipts',
    sa.Column('message_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('read_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('message_id', 'user_id')
    )
    _create_table('message_reminders',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('chat_id', sa.String(length=36), nullable=False),
    sa.Column('message_id', sa.String(length=36), nullable=False),
    sa.Column('remind_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['chat_id'], ['chats.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('user_id', 'message_id')
    )
    _create_index(op.f('ix_message_reminders_remind_at'), 'message_reminders', ['remind_at'], unique=False)
    _create_index(op.f('ix_message_reminders_user_id'), 'message_reminders', ['user_id'], unique=False)
    _create_table('message_revisions',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('message_id', sa.String(length=36), nullable=False),
    sa.Column('payload', sa.Text(), nullable=False),
    sa.Column('written_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_message_revisions_message_id'), 'message_revisions', ['message_id'], unique=False)
    _create_table('news_deliveries',
    sa.Column('version', sa.String(length=32), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('message_id', sa.String(length=36), nullable=True),
    sa.Column('published_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['version'], ['news_releases.version'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('version', 'user_id')
    )
    _create_index(op.f('ix_news_deliveries_published_at'), 'news_deliveries', ['published_at'], unique=False)
    _create_table('news_notices',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('key', sa.String(length=200), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('payload', sa.Text(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('message_id', sa.String(length=36), nullable=True),
    sa.Column('published_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('key')
    )
    _create_index(op.f('ix_news_notices_published_at'), 'news_notices', ['published_at'], unique=False)
    _create_index(op.f('ix_news_notices_user_id'), 'news_notices', ['user_id'], unique=False)
    _create_table('room_visits',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('channel_name', sa.String(length=100), nullable=False),
    sa.Column('identity', sa.String(length=80), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=True),
    sa.Column('guest_name', sa.String(length=80), nullable=True),
    sa.Column('visitor', sa.Boolean(), nullable=False),
    sa.Column('joined_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('left_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('end_reason', sa.String(length=24), nullable=True),
    sa.Column('end_detail', sa.String(length=40), nullable=True),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index('ix_room_visits_open', 'room_visits', ['channel_id', 'identity'], unique=False, postgresql_where=sa.text('left_at IS NULL'))
    _create_index('ix_room_visits_star_joined', 'room_visits', ['star_id', 'joined_at'], unique=False)
    _create_index('ix_room_visits_user_joined', 'room_visits', ['user_id', 'joined_at'], unique=False)
    _create_table('scheduled_messages',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('chat_id', sa.String(length=36), nullable=False),
    sa.Column('sender_id', sa.String(length=36), nullable=False),
    sa.Column('payload', sa.Text(), nullable=False),
    sa.Column('notification_mentions', sa.JSON(), nullable=True),
    sa.Column('reply_to_id', sa.String(length=36), nullable=True),
    sa.Column('send_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['chat_id'], ['chats.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['reply_to_id'], ['messages.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['sender_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_scheduled_messages_chat_id'), 'scheduled_messages', ['chat_id'], unique=False)
    _create_index(op.f('ix_scheduled_messages_send_at'), 'scheduled_messages', ['send_at'], unique=False)
    _create_index(op.f('ix_scheduled_messages_sender_id'), 'scheduled_messages', ['sender_id'], unique=False)
    _create_table('star_assets',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('name', sa.String(length=32), nullable=False),
    sa.Column('emoji', sa.String(length=16), nullable=True),
    sa.Column('url', sa.Text(), nullable=False),
    sa.Column('mime', sa.String(length=32), nullable=False),
    sa.Column('size', sa.Integer(), nullable=False),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_assets_star_id'), 'star_assets', ['star_id'], unique=False)
    _create_table('star_audit',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('actor_id', sa.String(length=36), nullable=True),
    sa.Column('action', sa.String(length=32), nullable=False),
    sa.Column('target_id', sa.String(length=36), nullable=True),
    sa.Column('details', sa.JSON(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['actor_id'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_audit_created_at'), 'star_audit', ['created_at'], unique=False)
    _create_index(op.f('ix_star_audit_star_id'), 'star_audit', ['star_id'], unique=False)
    _create_table('star_bans',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('banned_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['banned_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('star_id', 'user_id')
    )
    _create_index(op.f('ix_star_bans_star_id'), 'star_bans', ['star_id'], unique=False)
    _create_table('star_bitrix_tasks',
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('portal', sa.String(length=255), nullable=False),
    sa.Column('project_url', sa.String(length=512), nullable=False),
    sa.Column('responsible_url', sa.String(length=512), nullable=False),
    sa.Column('project_id', sa.Integer(), nullable=False),
    sa.Column('responsible_id', sa.Integer(), nullable=False),
    sa.Column('webhook', sa.Text(), nullable=True),
    sa.Column('enabled', sa.Boolean(), nullable=False),
    sa.Column('revision', sa.Integer(), nullable=False),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('star_id')
    )
    _create_table('star_bots',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('name', sa.String(length=48), nullable=False),
    sa.Column('token_hash', sa.String(length=64), nullable=False),
    sa.Column('signing_secret', sa.String(length=64), nullable=False),
    sa.Column('events_url', sa.String(length=2000), nullable=True),
    sa.Column('message_events', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('last_used_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_error', sa.String(length=200), nullable=True),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_bots_star_id'), 'star_bots', ['star_id'], unique=False)
    _create_table('star_floors',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('name', sa.String(length=48), nullable=False),
    sa.Column('position', sa.Integer(), nullable=False),
    sa.Column('version', sa.Integer(), nullable=False),
    sa.Column('access', sa.String(length=8), server_default='all', nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_floors_star_id'), 'star_floors', ['star_id'], unique=False)
    _create_table('star_invites',
    sa.Column('code', sa.String(length=32), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('max_uses', sa.Integer(), nullable=True),
    sa.Column('uses', sa.Integer(), nullable=False),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('code')
    )
    _create_index(op.f('ix_star_invites_star_id'), 'star_invites', ['star_id'], unique=False)
    _create_table('star_members',
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('role', sa.String(length=16), nullable=False),
    sa.Column('pseudonym', sa.Text(), nullable=True),
    sa.Column('pseudonym_version', sa.Integer(), server_default='0', nullable=False),
    sa.Column('joined_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('unread_since', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('threads_since', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('timeout_until', sa.DateTime(timezone=True), nullable=True),
    sa.Column('rules_accepted_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('star_id', 'user_id')
    )
    _create_index(op.f('ix_star_members_user_id'), 'star_members', ['user_id'], unique=False)
    _create_table('star_polls',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('question', sa.String(length=300), nullable=False),
    sa.Column('options', sa.JSON(), nullable=False),
    sa.Column('multiple', sa.Boolean(), nullable=False),
    sa.Column('anonymous', sa.Boolean(), nullable=False),
    sa.Column('closes_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('closed', sa.Boolean(), nullable=False),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_polls_star_id'), 'star_polls', ['star_id'], unique=False)
    _create_table('star_tags',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('name', sa.String(length=32), nullable=False),
    sa.Column('color', sa.String(length=7), nullable=False),
    sa.Column('self_assign', sa.Boolean(), nullable=False),
    sa.Column('handle', sa.String(length=32), nullable=True),
    sa.Column('position', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_tags_star_id'), 'star_tags', ['star_id'], unique=False)
    _create_table('support_tickets',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('number', sa.Integer(), sa.Identity(always=False), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('chat_id', sa.String(length=36), nullable=False),
    sa.Column('message_id', sa.String(length=36), nullable=True),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('text', sa.Text(), nullable=False),
    sa.Column('recovery_login', sa.String(length=128), nullable=True),
    sa.Column('password_reset_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('password_reset_by_id', sa.String(length=36), nullable=True),
    sa.Column('images', sa.JSON(), nullable=False),
    sa.Column('status', sa.String(length=16), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['chat_id'], ['chats.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['password_reset_by_id'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('number')
    )
    _create_index(op.f('ix_support_tickets_created_at'), 'support_tickets', ['created_at'], unique=False)
    _create_index(op.f('ix_support_tickets_status'), 'support_tickets', ['status'], unique=False)
    _create_index(op.f('ix_support_tickets_user_id'), 'support_tickets', ['user_id'], unique=False)
    _create_table('telescope_chats',
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('owui_user_id', sa.String(length=128), nullable=False),
    sa.Column('chat_id', sa.String(length=128), nullable=False),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('star_id', 'user_id', 'owui_user_id', 'chat_id')
    )
    _create_table('star_channels',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('name', sa.String(length=48), nullable=False),
    sa.Column('position', sa.Integer(), nullable=False),
    sa.Column('capacity', sa.Integer(), nullable=True),
    sa.Column('room_kind', sa.String(length=16), nullable=True),
    sa.Column('access', sa.String(length=16), server_default='open', nullable=False),
    sa.Column('cabinet_owner_id', sa.String(length=36), nullable=True),
    sa.Column('hide_people', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('listen_only', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('slow_mode_sec', sa.Integer(), server_default='0', nullable=False),
    sa.Column('announcement', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('door_sign_kind', sa.String(length=16), nullable=True),
    sa.Column('door_sign_text', sa.String(length=80), nullable=True),
    sa.Column('door_sign_until', sa.DateTime(timezone=True), nullable=True),
    sa.Column('temporary', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('gathering_members', sa.JSON(), nullable=True),
    sa.Column('gathering_admins', sa.JSON(), nullable=True),
    sa.Column('floor_id', sa.String(length=36), nullable=True),
    sa.Column('map_x', sa.Integer(), nullable=True),
    sa.Column('map_y', sa.Integer(), nullable=True),
    sa.Column('map_w', sa.Integer(), nullable=True),
    sa.Column('map_h', sa.Integer(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['cabinet_owner_id'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['floor_id'], ['star_floors.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_channels_floor_id'), 'star_channels', ['floor_id'], unique=False)
    _create_index(op.f('ix_star_channels_star_id'), 'star_channels', ['star_id'], unique=False)
    _create_table('star_floor_access',
    sa.Column('floor_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('allowed', sa.Boolean(), nullable=False),
    sa.ForeignKeyConstraint(['floor_id'], ['star_floors.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('floor_id', 'user_id')
    )
    _create_index(op.f('ix_star_floor_access_user_id'), 'star_floor_access', ['user_id'], unique=False)
    _create_table('star_member_tags',
    sa.Column('tag_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['tag_id'], ['star_tags.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('tag_id', 'user_id')
    )
    _create_index(op.f('ix_star_member_tags_star_id'), 'star_member_tags', ['star_id'], unique=False)
    _create_table('star_poll_votes',
    sa.Column('poll_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('option', sa.Integer(), nullable=False),
    sa.ForeignKeyConstraint(['poll_id'], ['star_polls.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('poll_id', 'user_id', 'option')
    )
    _create_table('support_messages',
    sa.Column('message_id', sa.String(length=36), nullable=False),
    sa.Column('ticket_id', sa.String(length=36), nullable=False),
    sa.Column('admin_id', sa.String(length=36), nullable=True),
    sa.ForeignKeyConstraint(['admin_id'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['ticket_id'], ['support_tickets.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('message_id')
    )
    _create_index(op.f('ix_support_messages_ticket_id'), 'support_messages', ['ticket_id'], unique=False)
    _create_table('room_activities',
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('revision', sa.Integer(), nullable=False),
    sa.Column('pointers_sharer_id', sa.String(length=36), nullable=True),
    sa.Column('pointer_sharers', sa.JSON(), server_default='[]', nullable=False),
    sa.Column('board', sa.JSON(), nullable=False),
    sa.Column('focus', sa.JSON(), nullable=False),
    sa.Column('video', sa.JSON(), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('channel_id')
    )
    _create_index(op.f('ix_room_activities_star_id'), 'room_activities', ['star_id'], unique=False)
    _create_table('star_booking_series',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('title', sa.String(length=100), nullable=False),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('attendees', sa.JSON(), nullable=False),
    sa.Column('rule', sa.JSON(), nullable=False),
    sa.Column('tz', sa.String(length=64), nullable=False),
    sa.Column('first_starts_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('duration_min', sa.Integer(), nullable=False),
    sa.Column('generated_until', sa.DateTime(timezone=True), nullable=False),
    sa.Column('finished', sa.Boolean(), nullable=False),
    sa.Column('record', sa.Boolean(), nullable=False),
    sa.Column('agenda', sa.Text(), server_default='', nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_booking_series_channel_id'), 'star_booking_series', ['channel_id'], unique=False)
    _create_index(op.f('ix_star_booking_series_generated_until'), 'star_booking_series', ['generated_until'], unique=False)
    _create_index(op.f('ix_star_booking_series_star_id'), 'star_booking_series', ['star_id'], unique=False)
    _create_table('star_channel_note_revisions',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('version', sa.Integer(), nullable=False),
    sa.Column('text', sa.Text(), nullable=False),
    sa.Column('author_id', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['author_id'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('channel_id', 'version')
    )
    _create_index(op.f('ix_star_channel_note_revisions_channel_id'), 'star_channel_note_revisions', ['channel_id'], unique=False)
    _create_table('star_channel_notes',
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('text', sa.Text(), nullable=False),
    sa.Column('version', sa.Integer(), nullable=False),
    sa.Column('updated_by', sa.String(length=36), nullable=True),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['updated_by'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('channel_id')
    )
    _create_index(op.f('ix_star_channel_notes_star_id'), 'star_channel_notes', ['star_id'], unique=False)
    _create_table('star_channel_reads',
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('read_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('user_id', 'channel_id')
    )
    _create_index(op.f('ix_star_channel_reads_channel_id'), 'star_channel_reads', ['channel_id'], unique=False)
    _create_table('star_channel_shares',
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('channel_id', 'star_id')
    )
    _create_index(op.f('ix_star_channel_shares_star_id'), 'star_channel_shares', ['star_id'], unique=False)
    _create_table('star_guest_links',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('code', sa.String(length=32), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('revoked', sa.Boolean(), nullable=False),
    sa.Column('uses', sa.Integer(), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_guest_links_channel_id'), 'star_guest_links', ['channel_id'], unique=False)
    _create_index(op.f('ix_star_guest_links_code'), 'star_guest_links', ['code'], unique=True)
    _create_index(op.f('ix_star_guest_links_star_id'), 'star_guest_links', ['star_id'], unique=False)
    _create_table('star_lfg',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('title', sa.String(length=100), nullable=False),
    sa.Column('slots', sa.Integer(), nullable=False),
    sa.Column('starts_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('status', sa.String(length=16), nullable=False),
    sa.Column('planet_id', sa.String(length=36), nullable=True),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('admin_ids', sa.JSON(), nullable=True),
    sa.Column('floor_id', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['floor_id'], ['star_floors.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_lfg_star_id'), 'star_lfg', ['star_id'], unique=False)
    _create_index(op.f('ix_star_lfg_starts_at'), 'star_lfg', ['starts_at'], unique=False)
    _create_table('star_messages',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('sender_id', sa.String(length=36), nullable=True),
    sa.Column('text', sa.Text(), nullable=False),
    sa.Column('kind', sa.String(length=16), server_default='text', nullable=False),
    sa.Column('ref_id', sa.String(length=36), nullable=True),
    sa.Column('thread_id', sa.String(length=36), nullable=True),
    sa.Column('ack_required', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('reply_to_id', sa.String(length=36), nullable=True),
    sa.Column('mentions', sa.JSON(), nullable=True),
    sa.Column('mention_all', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('link_preview', sa.JSON(), nullable=True),
    sa.Column('webhook_id', sa.String(length=36), nullable=True),
    sa.Column('bot_name', sa.String(length=48), nullable=True),
    sa.Column('agent_name', sa.String(length=48), nullable=True),
    sa.Column('bot_kind', sa.String(length=16), nullable=True),
    sa.Column('bot_id', sa.String(length=36), nullable=True),
    sa.Column('buttons', sa.JSON(), nullable=True),
    sa.Column('edited_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['reply_to_id'], ['star_messages.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['sender_id'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['thread_id'], ['star_messages.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_messages_channel_id'), 'star_messages', ['channel_id'], unique=False)
    _create_index(op.f('ix_star_messages_created_at'), 'star_messages', ['created_at'], unique=False)
    _create_index(op.f('ix_star_messages_star_id'), 'star_messages', ['star_id'], unique=False)
    _create_index(op.f('ix_star_messages_thread_id'), 'star_messages', ['thread_id'], unique=False)
    _create_table('star_share_invites',
    sa.Column('code', sa.String(length=24), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('code')
    )
    _create_index(op.f('ix_star_share_invites_channel_id'), 'star_share_invites', ['channel_id'], unique=False)
    _create_table('star_webhooks',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('name', sa.String(length=48), nullable=False),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('token', sa.String(length=64), nullable=False),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('last_used_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_error', sa.String(length=200), nullable=True),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_webhooks_channel_id'), 'star_webhooks', ['channel_id'], unique=False)
    _create_index(op.f('ix_star_webhooks_star_id'), 'star_webhooks', ['star_id'], unique=False)
    # Циклические ссылки star_messages → star_bots/star_webhooks (use_alter в моделях): отдельным шагом.
    if "star_messages" in _created:
        op.create_foreign_key("star_messages_webhook_id_fkey", "star_messages", "star_webhooks",
                              ["webhook_id"], ["id"], ondelete="SET NULL")
        op.create_foreign_key("star_messages_bot_id_fkey", "star_messages", "star_bots",
                              ["bot_id"], ["id"], ondelete="SET NULL")
    _create_table('star_workflows',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('name', sa.String(length=48), nullable=False),
    sa.Column('enabled', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('trigger', sa.String(length=16), nullable=False),
    sa.Column('schedule', sa.JSON(), nullable=True),
    sa.Column('form', sa.JSON(), nullable=True),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('text', sa.Text(), nullable=False),
    sa.Column('next_run_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_run_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_workflows_next_run_at'), 'star_workflows', ['next_run_at'], unique=False)
    _create_index(op.f('ix_star_workflows_star_id'), 'star_workflows', ['star_id'], unique=False)
    _create_table('room_recordings',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('started_by', sa.String(length=36), nullable=True),
    sa.Column('status', sa.String(length=16), nullable=False),
    sa.Column('label', sa.String(length=40), nullable=False),
    sa.Column('title', sa.String(length=200), server_default='', nullable=False),
    sa.Column('metadata_version', sa.Integer(), server_default='0', nullable=False),
    sa.Column('started_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('ended_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_chunk_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('video_file_id', sa.String(length=36), nullable=False),
    sa.Column('audio_file_id', sa.String(length=36), nullable=False),
    sa.Column('video_mime', sa.String(length=64), nullable=False),
    sa.Column('audio_mime', sa.String(length=64), nullable=False),
    sa.Column('video_bytes', sa.BigInteger(), nullable=False),
    sa.Column('audio_bytes', sa.BigInteger(), nullable=False),
    sa.Column('video_seq', sa.Integer(), nullable=False),
    sa.Column('audio_seq', sa.Integer(), nullable=False),
    sa.Column('stopped_by', sa.String(length=36), nullable=True),
    sa.Column('message_id', sa.String(length=36), nullable=True),
    sa.Column('booking_id', sa.String(length=36), nullable=True),
    sa.Column('paused_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('paused_seconds', sa.Integer(), server_default='0', nullable=False),
    sa.Column('files_deleted_by', sa.String(length=36), nullable=True),
    sa.Column('files_deleted_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['files_deleted_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['message_id'], ['star_messages.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['started_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['stopped_by'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_room_recordings_booking_id'), 'room_recordings', ['booking_id'], unique=False)
    _create_index(op.f('ix_room_recordings_channel_id'), 'room_recordings', ['channel_id'], unique=False)
    _create_index(op.f('ix_room_recordings_star_id'), 'room_recordings', ['star_id'], unique=False)
    _create_index(op.f('ix_room_recordings_started_at'), 'room_recordings', ['started_at'], unique=False)
    _create_index(op.f('ix_room_recordings_status'), 'room_recordings', ['status'], unique=False)
    _create_table('scheduled_star_messages',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('sender_id', sa.String(length=36), nullable=False),
    sa.Column('text', sa.Text(), nullable=False),
    sa.Column('reply_to_id', sa.String(length=36), nullable=True),
    sa.Column('ack_required', sa.Boolean(), nullable=False),
    sa.Column('link_preview', sa.JSON(), nullable=True),
    sa.Column('send_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['reply_to_id'], ['star_messages.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['sender_id'], ['users.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_scheduled_star_messages_channel_id'), 'scheduled_star_messages', ['channel_id'], unique=False)
    _create_index(op.f('ix_scheduled_star_messages_send_at'), 'scheduled_star_messages', ['send_at'], unique=False)
    _create_index(op.f('ix_scheduled_star_messages_sender_id'), 'scheduled_star_messages', ['sender_id'], unique=False)
    _create_index(op.f('ix_scheduled_star_messages_star_id'), 'scheduled_star_messages', ['star_id'], unique=False)
    _create_table('star_bookings',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('title', sa.String(length=100), nullable=False),
    sa.Column('starts_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('ends_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('attendees', sa.JSON(), nullable=False),
    sa.Column('series_id', sa.String(length=36), nullable=True),
    sa.Column('reminded', sa.Boolean(), nullable=False),
    sa.Column('started', sa.Boolean(), nullable=False),
    sa.Column('record', sa.Boolean(), nullable=False),
    sa.Column('record_stopped', sa.Boolean(), nullable=False),
    sa.Column('agenda', sa.Text(), server_default='', nullable=False),
    sa.Column('agenda_version', sa.Integer(), server_default='0', nullable=False),
    sa.Column('agenda_updated_by', sa.String(length=36), nullable=True),
    sa.Column('agenda_updated_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['agenda_updated_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['series_id'], ['star_booking_series.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_bookings_channel_id'), 'star_bookings', ['channel_id'], unique=False)
    _create_index(op.f('ix_star_bookings_series_id'), 'star_bookings', ['series_id'], unique=False)
    _create_index(op.f('ix_star_bookings_star_id'), 'star_bookings', ['star_id'], unique=False)
    _create_index(op.f('ix_star_bookings_starts_at'), 'star_bookings', ['starts_at'], unique=False)
    _create_table('star_files',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('message_id', sa.String(length=36), nullable=True),
    sa.Column('uploader_id', sa.String(length=36), nullable=True),
    sa.Column('name', sa.String(length=255), nullable=False),
    sa.Column('mime', sa.String(length=127), nullable=False),
    sa.Column('size', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('video', sa.JSON(), nullable=True),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['message_id'], ['star_messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['uploader_id'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_files_channel_id'), 'star_files', ['channel_id'], unique=False)
    _create_index(op.f('ix_star_files_created_at'), 'star_files', ['created_at'], unique=False)
    _create_index(op.f('ix_star_files_message_id'), 'star_files', ['message_id'], unique=False)
    _create_index(op.f('ix_star_files_star_id'), 'star_files', ['star_id'], unique=False)
    _create_table('star_lfg_members',
    sa.Column('lfg_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('joined_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['lfg_id'], ['star_lfg.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('lfg_id', 'user_id')
    )
    _create_table('star_message_acks',
    sa.Column('message_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['message_id'], ['star_messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('message_id', 'user_id')
    )
    _create_table('star_message_reactions',
    sa.Column('message_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('emoji', sa.String(length=16), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['message_id'], ['star_messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('message_id', 'user_id')
    )
    _create_table('star_message_revisions',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('message_id', sa.String(length=36), nullable=False),
    sa.Column('text', sa.Text(), nullable=False),
    sa.Column('written_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['message_id'], ['star_messages.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_message_revisions_message_id'), 'star_message_revisions', ['message_id'], unique=False)
    _create_table('star_pins',
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('message_id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('pinned_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['message_id'], ['star_messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['pinned_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('channel_id', 'message_id')
    )
    _create_index(op.f('ix_star_pins_star_id'), 'star_pins', ['star_id'], unique=False)
    _create_table('star_room_passes',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('link_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['link_id'], ['star_guest_links.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('link_id', 'user_id', name='uq_star_room_pass')
    )
    _create_index(op.f('ix_star_room_passes_channel_id'), 'star_room_passes', ['channel_id'], unique=False)
    _create_index(op.f('ix_star_room_passes_link_id'), 'star_room_passes', ['link_id'], unique=False)
    _create_index(op.f('ix_star_room_passes_star_id'), 'star_room_passes', ['star_id'], unique=False)
    _create_index(op.f('ix_star_room_passes_user_id'), 'star_room_passes', ['user_id'], unique=False)
    _create_table('star_tasks',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=True),
    sa.Column('source_message_id', sa.String(length=36), nullable=True),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('assignee_id', sa.String(length=36), nullable=True),
    sa.Column('title', sa.String(length=160), nullable=False),
    sa.Column('status', sa.String(length=16), nullable=False),
    sa.Column('due_on', sa.Date(), nullable=True),
    sa.Column('remind_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('bitrix_status', sa.String(length=16), nullable=True),
    sa.Column('bitrix_revision', sa.Integer(), nullable=True),
    sa.Column('bitrix_started_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('bitrix_url', sa.String(length=512), nullable=True),
    sa.Column('bitrix_error', sa.Text(), nullable=True),
    sa.CheckConstraint("status IN ('open', 'in_progress', 'done')", name='ck_star_task_status'),
    sa.ForeignKeyConstraint(['assignee_id'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['source_message_id'], ['star_messages.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index('ix_star_task_bitrix_queue', 'star_tasks', ['bitrix_status', 'created_at', 'id'], unique=False, postgresql_where=sa.text("bitrix_status IN ('queued', 'sending')"))
    _create_index('ix_star_task_list', 'star_tasks', ['star_id', 'created_at', 'id'], unique=False)
    _create_index(op.f('ix_star_tasks_assignee_id'), 'star_tasks', ['assignee_id'], unique=False)
    _create_index(op.f('ix_star_tasks_channel_id'), 'star_tasks', ['channel_id'], unique=False)
    _create_index(op.f('ix_star_tasks_remind_at'), 'star_tasks', ['remind_at'], unique=False)
    _create_index(op.f('ix_star_tasks_source_message_id'), 'star_tasks', ['source_message_id'], unique=False)
    _create_table('star_thread_reads',
    sa.Column('root_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('read_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['root_id'], ['star_messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('root_id', 'user_id')
    )
    _create_index(op.f('ix_star_thread_reads_user_id'), 'star_thread_reads', ['user_id'], unique=False)
    _create_table('star_thread_subscriptions',
    sa.Column('root_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.ForeignKeyConstraint(['root_id'], ['star_messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('root_id', 'user_id')
    )
    _create_index(op.f('ix_star_thread_subscriptions_user_id'), 'star_thread_subscriptions', ['user_id'], unique=False)
    _create_table('meeting_recaps',
    sa.Column('recording_id', sa.String(length=36), nullable=False),
    sa.Column('title', sa.String(length=120), nullable=False),
    sa.Column('decisions', sa.Text(), nullable=False),
    sa.Column('actions', sa.JSON(), nullable=False),
    sa.Column('version', sa.Integer(), nullable=False),
    sa.Column('published_version', sa.Integer(), nullable=True),
    sa.Column('published_channel_id', sa.String(length=36), nullable=True),
    sa.Column('published_message_id', sa.String(length=36), nullable=True),
    sa.ForeignKeyConstraint(['published_channel_id'], ['star_channels.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['published_message_id'], ['star_messages.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['recording_id'], ['room_recordings.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('recording_id')
    )
    _create_table('recap_drafts',
    sa.Column('recording_id', sa.String(length=36), nullable=False),
    sa.Column('status', sa.String(length=16), nullable=False),
    sa.Column('source', sa.String(length=16), nullable=False),
    sa.Column('requested_by', sa.String(length=36), nullable=True),
    sa.Column('content', sa.JSON(), nullable=True),
    sa.Column('error', sa.String(length=300), nullable=True),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['recording_id'], ['room_recordings.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['requested_by'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('recording_id')
    )
    _create_index(op.f('ix_recap_drafts_status'), 'recap_drafts', ['status'], unique=False)
    _create_table('recording_participants',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('recording_id', sa.String(length=36), nullable=False),
    sa.Column('identity', sa.String(length=100), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=True),
    sa.Column('name', sa.String(length=100), nullable=False),
    sa.ForeignKeyConstraint(['recording_id'], ['room_recordings.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('recording_id', 'identity')
    )
    _create_index(op.f('ix_recording_participants_recording_id'), 'recording_participants', ['recording_id'], unique=False)
    _create_table('recording_tracks',
    sa.Column('recording_id', sa.String(length=36), nullable=False),
    sa.Column('capture_status', sa.String(length=16), nullable=False),
    sa.Column('capture_error', sa.String(length=300), nullable=True),
    sa.Column('status', sa.String(length=16), nullable=False),
    sa.Column('requested_by', sa.String(length=36), nullable=True),
    sa.Column('error', sa.String(length=300), nullable=True),
    sa.ForeignKeyConstraint(['recording_id'], ['room_recordings.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['requested_by'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('recording_id')
    )
    _create_index(op.f('ix_recording_tracks_status'), 'recording_tracks', ['status'], unique=False)
    _create_table('recording_transcripts',
    sa.Column('recording_id', sa.String(length=36), nullable=False),
    sa.Column('requested_by', sa.String(length=36), nullable=True),
    sa.Column('status', sa.String(length=16), nullable=False),
    sa.Column('total_seconds', sa.Integer(), nullable=False),
    sa.Column('processed_seconds', sa.Integer(), nullable=False),
    sa.Column('text', sa.Text(), nullable=False),
    sa.Column('error', sa.String(length=300), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['recording_id'], ['room_recordings.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['requested_by'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('recording_id')
    )
    _create_index(op.f('ix_recording_transcripts_status'), 'recording_transcripts', ['status'], unique=False)
    _create_table('room_meeting_recaps',
    sa.Column('room_id', sa.String(length=36), nullable=False),
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('booking_id', sa.String(length=36), nullable=True),
    sa.Column('starts_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('ends_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('title', sa.String(length=120), nullable=False),
    sa.Column('decisions', sa.Text(), nullable=False),
    sa.Column('actions', sa.JSON(), nullable=False),
    sa.Column('version', sa.Integer(), nullable=False),
    sa.Column('published_version', sa.Integer(), nullable=True),
    sa.Column('published_channel_id', sa.String(length=36), nullable=True),
    sa.Column('published_message_id', sa.String(length=36), nullable=True),
    sa.ForeignKeyConstraint(['booking_id'], ['star_bookings.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['published_channel_id'], ['star_channels.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['published_message_id'], ['star_messages.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['room_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('room_id', 'id')
    )
    _create_index('ix_room_recap_list', 'room_meeting_recaps', ['room_id', 'created_at', 'id'], unique=False)
    _create_table('room_videos',
    sa.Column('file_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('duration', sa.Float(), nullable=True),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['file_id'], ['star_files.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('file_id')
    )
    _create_index(op.f('ix_room_videos_channel_id'), 'room_videos', ['channel_id'], unique=False)
    _create_table('star_bookmarks',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('star_id', sa.String(length=36), nullable=False),
    sa.Column('channel_id', sa.String(length=36), nullable=False),
    sa.Column('title', sa.String(length=80), nullable=False),
    sa.Column('url', sa.String(length=2000), nullable=True),
    sa.Column('file_id', sa.String(length=36), nullable=True),
    sa.Column('emoji', sa.String(length=16), nullable=True),
    sa.Column('position', sa.Integer(), nullable=False),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['star_channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['file_id'], ['star_files.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['star_id'], ['stars.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    _create_index(op.f('ix_star_bookmarks_channel_id'), 'star_bookmarks', ['channel_id'], unique=False)
    _create_index(op.f('ix_star_bookmarks_star_id'), 'star_bookmarks', ['star_id'], unique=False)
    _create_table('recording_track_chunks',
    sa.Column('recording_id', sa.String(length=36), nullable=False),
    sa.Column('file', sa.String(length=64), nullable=False),
    sa.Column('segments', sa.JSON(), nullable=False),
    sa.ForeignKeyConstraint(['recording_id'], ['recording_tracks.recording_id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('recording_id', 'file')
    )


def _legacy_alters(conn) -> None:
    """Прежние правки схемы из lifespan, без изменений. На пустой базе почти все — no-op."""
    conn.execute(text("ALTER TABLE device_sessions ADD COLUMN IF NOT EXISTS telescope_session TEXT"))
    conn.execute(
        text(
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS "
            "public_key_updated_at TIMESTAMP WITH TIME ZONE"
        )
    )
    conn.execute(
        text("ALTER TABLE users ADD COLUMN IF NOT EXISTS key_backup TEXT")
    )
    conn.execute(text("ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS agent_name VARCHAR(48)"))
    # ИИ-агенты как коннекторы MCP (OAuth): код с PKCE и refresh-токен у подключения.
    for table, column in (("agent_codes", "client_id VARCHAR(36)"), ("agent_codes", "redirect_uri VARCHAR(512)"),
                          ("agent_codes", "code_challenge VARCHAR(128)"), ("agent_grants", "client_id VARCHAR(36)"),
                          ("agent_grants", "refresh_hash VARCHAR(64)"), ("agent_clients", "secret_hash VARCHAR(64)")):
        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {column}"))
    # Автозапись по брони: уже созданные брони и серии — без записи (DEFAULT false), новые — как выбрали.
    for table, column in (("star_bookings", "record BOOLEAN NOT NULL DEFAULT false"),
                          ("star_bookings", "record_stopped BOOLEAN NOT NULL DEFAULT false"),
                          ("star_booking_series", "record BOOLEAN NOT NULL DEFAULT false"),
                          ("room_recordings", "booking_id VARCHAR(36)")):
        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {column}"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_room_recordings_booking_id ON room_recordings (booking_id)"))
    conn.execute(text("ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS title VARCHAR(200) NOT NULL DEFAULT ''"))
    conn.execute(text("ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS metadata_version INTEGER NOT NULL DEFAULT 0"))
    # Непрочитанное в Звёздах: старым участникам считаем с момента появления колонки (now() один на ALTER).
    conn.execute(
        text("ALTER TABLE star_members ADD COLUMN IF NOT EXISTS unread_since TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()")
    )
    # Новые ответы в ветках (таблица star_thread_reads — create_all выше): старым участникам — с этого момента.
    conn.execute(
        text("ALTER TABLE star_members ADD COLUMN IF NOT EXISTS threads_since TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()")
    )
    conn.execute(
        text(
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS "
            "last_seen_at TIMESTAMP WITH TIME ZONE"
        )
    )
    conn.execute(
        text("ALTER TABLE users ADD COLUMN IF NOT EXISTS manual_status VARCHAR(16)")
    )
    conn.execute(
        text(
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS "
            "manual_status_until TIMESTAMP WITH TIME ZONE"
        )
    )
    # Phone auth migration (email → phone)
    conn.execute(
        text("ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(20)")
    )
    # Legacy email column may still exist; relax NOT NULL if present
    conn.execute(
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
    conn.execute(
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
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(254)"))
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS first_name VARCHAR(64)"))
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS last_name VARCHAR(64)"))
    # Можно ли найти по номеру; NULL — ещё не выбрал (спросим при входе).
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_discoverable BOOLEAN"))
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS theme VARCHAR(16) NOT NULL DEFAULT 'quazar'"))
    # Старые ники не латиницей → латиница, прежний ник — в «Имя» (до индекса ниже).
    migrate_legacy_usernames_sync(conn)
    migrate_legacy_avatar_urls_sync(conn)
    # Никнейм и почта уникальны без учёта регистра. Если в старых данных уже есть
    # «Alex» и «alex», индекс не создастся — тогда занятость проверяет только код.
    conn.execute(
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
    conn.execute(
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
    conn.execute(text("ALTER TABLE stars ADD COLUMN IF NOT EXISTS avatar_url TEXT"))
    conn.execute(text("ALTER TABLE star_members ADD COLUMN IF NOT EXISTS pseudonym TEXT"))
    conn.execute(text("ALTER TABLE star_members ADD COLUMN IF NOT EXISTS pseudonym_version INTEGER NOT NULL DEFAULT 0"))
    # Видео в Спутниках: размеры, длительность, есть ли обложка.
    conn.execute(text("ALTER TABLE star_files ADD COLUMN IF NOT EXISTS video JSON"))
    # Фоны: личный, Звезды, чата.
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS background_url TEXT"))
    conn.execute(text("ALTER TABLE stars ADD COLUMN IF NOT EXISTS background_url TEXT"))
    conn.execute(text("ALTER TABLE chats ADD COLUMN IF NOT EXISTS background TEXT"))
    conn.execute(
        text("ALTER TABLE chats ADD COLUMN IF NOT EXISTS background_attachment_id VARCHAR(36)")
    )
    # Карта офиса: этаж комнаты (таблица star_floors создаётся create_all выше).
    conn.execute(
        text(
            "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS floor_id VARCHAR(36) "
            "REFERENCES star_floors(id) ON DELETE SET NULL"
        )
    )
    conn.execute(
        text(
            "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS access VARCHAR(16) "
            "NOT NULL DEFAULT 'open'"
        )
    )
    # Доступ к этажам: существующие этажи остаются открытыми всем.
    conn.execute(
        text("ALTER TABLE star_floors ADD COLUMN IF NOT EXISTS access VARCHAR(8) NOT NULL DEFAULT 'all'")
    )
    conn.execute(
        text(
            "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS listen_only BOOLEAN "
            "NOT NULL DEFAULT false"
        )
    )
    # «Скрывать, кто в комнате» для комнат со стуком.
    conn.execute(
        text("ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS hide_people BOOLEAN NOT NULL DEFAULT false")
    )
    conn.execute(
        text(
            "ALTER TABLE star_channels ADD COLUMN IF NOT EXISTS cabinet_owner_id VARCHAR(36) "
            "REFERENCES users(id) ON DELETE SET NULL"
        )
    )
    # Ответы и правки сообщений (таблицы реакций и «удалить у меня» — create_all выше).
    conn.execute(
        text(
            "ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id VARCHAR(36) "
            "REFERENCES messages(id) ON DELETE SET NULL"
        )
    )
    conn.execute(
        text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMP WITH TIME ZONE")
    )
    conn.execute(
        text(
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS reply_to_id VARCHAR(36) "
            "REFERENCES star_messages(id) ON DELETE SET NULL"
        )
    )
    conn.execute(
        text(
            "ALTER TABLE star_messages ADD COLUMN IF NOT EXISTS "
            "edited_at TIMESTAMP WITH TIME ZONE"
        )
    )
    # «Избранное», поддержка и новости — новые значения enum chat_type (в этой транзакции не используются).
    conn.execute(text("ALTER TYPE chat_type ADD VALUE IF NOT EXISTS 'saved'"))
    # Исчезающие сообщения (таблицы отложенных, напоминаний, блокировок — create_all выше).
    conn.execute(text("ALTER TABLE chats ADD COLUMN IF NOT EXISTS ttl_seconds INTEGER"))
    # Непрочитанные в группах. Уже состоящим считаем, что всё прочитано на момент миграции.
    conn.execute(
        text(
            "ALTER TABLE chat_members ADD COLUMN IF NOT EXISTS "
            "last_read_at TIMESTAMP WITH TIME ZONE DEFAULT now()"
        )
    )
    conn.execute(
        text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP WITH TIME ZONE")
    )
    conn.execute(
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
        conn.execute(text(ddl))
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMP WITH TIME ZONE"))
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMP WITH TIME ZONE"))
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS sessions_revoked_at TIMESTAMP WITH TIME ZONE"))
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_reminder_week_at TIMESTAMP WITH TIME ZONE"))
    conn.execute(text("ALTER TABLE scheduled_messages ADD COLUMN IF NOT EXISTS notification_mentions JSON"))
    conn.execute(text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS mention_user_ids JSONB"))
    conn.execute(text("ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT true"))
    conn.execute(text("ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS sound BOOLEAN NOT NULL DEFAULT true"))
    conn.execute(text("ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS recent_message_ids JSON"))
    conn.execute(text("ALTER TABLE notify_settings ALTER COLUMN level TYPE VARCHAR(24)"))
    conn.execute(text("ALTER TABLE phone_verifications ADD COLUMN IF NOT EXISTS purpose VARCHAR(16) NOT NULL DEFAULT 'register'"))
    conn.execute(text("UPDATE phone_verifications SET purpose = 'verify' WHERE purpose = 'register' AND user_id IS NOT NULL"))
    # Иностранные номера: код в Telegram вместо звонка.
    conn.execute(text("ALTER TABLE phone_verifications ADD COLUMN IF NOT EXISTS method VARCHAR(16) NOT NULL DEFAULT 'call'"))
    conn.execute(text("ALTER TABLE phone_verifications ADD COLUMN IF NOT EXISTS code_hash VARCHAR(64)"))
    conn.execute(text("ALTER TABLE phone_verifications ADD COLUMN IF NOT EXISTS code_attempts INTEGER NOT NULL DEFAULT 0"))
    # Однократный переход ранее подтверждённых аккаунтов на новые способы входа.
    conn.execute(text("UPDATE users SET sessions_revoked_at = NOW() WHERE phone_verified_at IS NOT NULL AND sessions_revoked_at IS NULL"))
    conn.execute(text("ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS recovery_login VARCHAR(128)"))
    conn.execute(text("ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS password_reset_at TIMESTAMP WITH TIME ZONE"))
    conn.execute(text("ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS password_reset_by_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL"))
    conn.execute(text("ALTER TABLE device_sessions ADD COLUMN IF NOT EXISTS e2e_public_key VARCHAR(128)"))
    # Срок сессии стал скользящим; срок самого токена храним отдельно, чтобы его можно было восстановить.
    conn.execute(text("ALTER TABLE device_sessions ADD COLUMN IF NOT EXISTS token_expires_at TIMESTAMP WITH TIME ZONE"))
    conn.execute(text("UPDATE device_sessions SET token_expires_at = expires_at WHERE token_expires_at IS NULL"))
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS premium_kind VARCHAR(16)"))
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS premium_until TIMESTAMP WITH TIME ZONE"))
    # Новости об обновлениях публикуются после одобрения; прежние уже разосланы.
    for column in ("status VARCHAR(16) NOT NULL DEFAULT 'published'", "title TEXT", "changes JSON", "versions JSON",
                   "revision INTEGER NOT NULL DEFAULT 0", "updated_at TIMESTAMP WITH TIME ZONE",
                   "updated_by_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL",
                   "published_at TIMESTAMP WITH TIME ZONE",
                   "published_by_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL", "merged_into VARCHAR(32)"):
        conn.execute(text(f"ALTER TABLE news_releases ADD COLUMN IF NOT EXISTS {column}"))
    conn.execute(text("ALTER TABLE device_sessions ADD COLUMN IF NOT EXISTS e2e_reported_at TIMESTAMP WITH TIME ZONE"))
    for column in ("commitment VARCHAR(64)", "approver_nonce VARCHAR(44)", "receiver_nonce VARCHAR(44)"):
        conn.execute(text(f"ALTER TABLE device_pairings ADD COLUMN IF NOT EXISTS {column}"))
    # Указатели у каждого показывающего экран свои (в рабочей Комнате показывают двое).
    conn.execute(text("ALTER TABLE room_activities ADD COLUMN IF NOT EXISTS pointer_sharers JSON NOT NULL DEFAULT '[]'"))
    conn.execute(text(
        "UPDATE room_activities SET pointer_sharers = json_build_array(pointers_sharer_id) "
        "WHERE pointers_sharer_id IS NOT NULL AND pointer_sharers::text = '[]'"
    ))
    # Запись встречи: кто её остановил (модератор может остановить чужую, 2.8.0).
    conn.execute(text(
        "ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS stopped_by VARCHAR(36) "
        "REFERENCES users(id) ON DELETE SET NULL"
    ))
    # Пауза записи встречи: с какого момента на паузе и сколько секунд простояла до этого.
    conn.execute(text("ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS paused_at TIMESTAMP WITH TIME ZONE"))
    conn.execute(text(
        "ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS paused_seconds INTEGER NOT NULL DEFAULT 0"
    ))
    # Файлы записи удалили вручную: кто и когда (сама запись и итоги остаются).
    conn.execute(text(
        "ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS files_deleted_by VARCHAR(36) "
        "REFERENCES users(id) ON DELETE SET NULL"
    ))
    conn.execute(text(
        "ALTER TABLE room_recordings ADD COLUMN IF NOT EXISTS files_deleted_at TIMESTAMP WITH TIME ZONE"
    ))
    # ИИ-провайдеры для расшифровки и итогов: выбор и зашифрованные ключи (Настройки сервера).
    conn.execute(text("ALTER TABLE server_settings ADD COLUMN IF NOT EXISTS ai JSON"))
    conn.execute(text("ALTER TABLE server_settings ADD COLUMN IF NOT EXISTS stargazer JSON"))
    for column in ("bitrix_status VARCHAR(16)", "bitrix_revision INTEGER", "bitrix_started_at TIMESTAMP WITH TIME ZONE",
                   "bitrix_url VARCHAR(512)", "bitrix_error TEXT"):
        conn.execute(text(f"ALTER TABLE star_tasks ADD COLUMN IF NOT EXISTS {column}"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_star_task_bitrix_queue ON star_tasks "
                      "(bitrix_status, created_at, id) WHERE bitrix_status IN ('queued', 'sending')"))
    conn.execute(text("ALTER TYPE chat_type ADD VALUE IF NOT EXISTS 'support'"))
    conn.execute(text("ALTER TYPE chat_type ADD VALUE IF NOT EXISTS 'news'"))
