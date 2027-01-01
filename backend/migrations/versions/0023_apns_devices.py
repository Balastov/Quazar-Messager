"""Адреса iPhone и iPad для уведомлений и звонков (Apple Push Notification service).

Revision ID: 0023
Revises: 0022
Create Date: 2027-01-02
"""
from alembic import op
import sqlalchemy as sa

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    if sa.inspect(op.get_bind()).has_table("apns_devices"):
        return
    op.create_table(
        "apns_devices",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("token", sa.String(200), nullable=False),
        sa.Column("voip_token", sa.String(200), nullable=True),
        sa.Column("sandbox", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("app_version", sa.String(32), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("token", name="uq_apns_token"),
    )
    op.create_index("ix_apns_devices_user_id", "apns_devices", ["user_id"])
    op.create_index("ix_apns_devices_voip_token", "apns_devices", ["voip_token"])


def downgrade() -> None:
    op.drop_table("apns_devices")
