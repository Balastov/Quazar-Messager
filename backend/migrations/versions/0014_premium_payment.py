"""Quazar Premium: QR-код и подсказка для оплаты (задаются в «Чёрной дыре»).

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-20
"""
from alembic import op
import sqlalchemy as sa

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    if "premium_payment" not in {c["name"] for c in sa.inspect(bind).get_columns("server_settings")}:
        op.add_column("server_settings", sa.Column("premium_payment", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("server_settings", "premium_payment")
