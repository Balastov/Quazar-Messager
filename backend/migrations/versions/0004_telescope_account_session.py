"""Телескоп: «Запомнить меня» привязан к аккаунту Квазара, а не к устройству.

Зашифрованный вход OWUI хранится в telescope_accounts.remembered_session.
Старые входы из device_sessions.telescope_session переносятся при первом обращении.

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-13
"""
from alembic import op
import sqlalchemy as sa

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Тесты «прежнего старта» создают таблицы моделей через create_all до миграций.
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("telescope_accounts")}
    if "remembered_session" not in columns:
        op.add_column("telescope_accounts", sa.Column("remembered_session", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("telescope_accounts", "remembered_session")
