"""Блокировка по частям: звонки, личные сообщения, Спутники, Планеты/Комнаты, полная.

Прежняя блокировка закрывала личные сообщения и звонки — такой она и остаётся.

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-20
"""
from alembic import op
import sqlalchemy as sa

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

COLUMNS = ("full_block", "calls", "dm", "satellites", "rooms")


def upgrade() -> None:
    bind = op.get_bind()
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    have = {c["name"] for c in sa.inspect(bind).get_columns("user_blocks")}
    added = [name for name in COLUMNS if name not in have]
    for name in added:
        op.add_column("user_blocks", sa.Column(name, sa.Boolean(), nullable=False, server_default=sa.false()))
    if "calls" in added and "dm" in added:
        op.execute(sa.text("UPDATE user_blocks SET calls = true, dm = true"))


def downgrade() -> None:
    for name in COLUMNS:
        op.drop_column("user_blocks", name)
