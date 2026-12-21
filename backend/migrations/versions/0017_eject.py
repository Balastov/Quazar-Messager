"""«Катапультирование»: когда аккаунт завершил все входы с удалением ключей на устройствах.

Revision ID: 0017
Revises: 0016
Create Date: 2026-12-21
"""
from alembic import op
import sqlalchemy as sa

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("users")}
    if "ejected_at" not in have:
        op.add_column("users", sa.Column("ejected_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "ejected_at")
