"""Уведомления для телефонов без сервисов Google: ждут, пока телефон их заберёт.

Revision ID: 0024
Revises: 0023
Create Date: 2027-01-02
"""
from alembic import op
import sqlalchemy as sa

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    if sa.inspect(op.get_bind()).has_table("live_pushes"):
        return
    op.create_table(
        "live_pushes",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column("device_id", sa.String(36), sa.ForeignKey("fcm_devices.id", ondelete="CASCADE"), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_live_pushes_device_id", "live_pushes", ["device_id"])


def downgrade() -> None:
    op.drop_table("live_pushes")
