"""Доверенные номера для восстановления доступа и коды от Quazar_Admin_bot их владельцам.

Revision ID: 0018
Revises: 0017
Create Date: 2026-12-21
"""
from alembic import op
import sqlalchemy as sa

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    inspector = sa.inspect(op.get_bind())
    if not inspector.has_table("trusted_phones"):
        op.create_table(
            "trusted_phones",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("phone", sa.String(20), nullable=False),
            sa.Column("method", sa.String(16), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
            sa.UniqueConstraint("user_id", "phone", name="uq_trusted_phones_user_phone"),
        )
        op.create_index("ix_trusted_phones_user_id", "trusted_phones", ["user_id"])
        op.create_index("ix_trusted_phones_phone", "trusted_phones", ["phone"])
    if not inspector.has_table("trusted_phone_codes"):
        op.create_table(
            "trusted_phone_codes",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("recipient_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("phone", sa.String(20), nullable=False),
            sa.Column("purpose", sa.String(16), nullable=False),
            sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
            sa.Column("code_hash", sa.String(64), nullable=False),
            sa.Column("device_name", sa.String(160), nullable=False),
            sa.Column("ip_hash", sa.String(64), nullable=False),
            sa.Column("message_id", sa.String(36), nullable=True),
            sa.Column("state", sa.String(16), nullable=False),
            sa.Column("attempts", sa.Integer, nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        )
        op.create_index("ix_trusted_phone_codes_user_id", "trusted_phone_codes", ["user_id"])
        op.create_index("ix_trusted_phone_codes_created_at", "trusted_phone_codes", ["created_at"])


def downgrade() -> None:
    op.drop_table("trusted_phone_codes")
    op.drop_table("trusted_phones")
