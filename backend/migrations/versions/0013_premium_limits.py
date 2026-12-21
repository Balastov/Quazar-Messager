"""Quazar Premium: свой срок хранения вложения (файлы с Premium отправителя хранятся дольше).

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-20
"""
from alembic import op
import sqlalchemy as sa

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    if "keep_days" not in {c["name"] for c in sa.inspect(bind).get_columns("attachments")}:
        op.add_column("attachments", sa.Column("keep_days", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("attachments", "keep_days")
