"""Закрытые встречи: запись и итоги видят только участники, владелец Звезды и администратор Квазара.

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-18
"""
from alembic import op
import sqlalchemy as sa

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    for table in ("room_recordings", "room_meeting_recaps"):
        if "hidden" not in {c["name"] for c in sa.inspect(bind).get_columns(table)}:
            op.add_column(table, sa.Column("hidden", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("room_meeting_recaps", "hidden")
    op.drop_column("room_recordings", "hidden")
