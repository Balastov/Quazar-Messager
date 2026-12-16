"""Напоминания о сообщениях Спутников и чатов комнат («Напомнить…» на любом сообщении).

Revision ID: 0008
Revises: 0007
Create Date: 2026-12-16
"""
from alembic import op
import sqlalchemy as sa

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    if sa.inspect(op.get_bind()).has_table("star_message_reminders"):
        return
    op.create_table(
        "star_message_reminders",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("star_id", sa.String(length=36), nullable=False),
        sa.Column("channel_id", sa.String(length=36), nullable=False),
        sa.Column("message_id", sa.String(length=36), nullable=False),
        sa.Column("remind_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["star_id"], ["stars.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["channel_id"], ["star_channels.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["message_id"], ["star_messages.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "message_id"),
    )
    op.create_index("ix_star_message_reminders_user_id", "star_message_reminders", ["user_id"])
    op.create_index("ix_star_message_reminders_remind_at", "star_message_reminders", ["remind_at"])


def downgrade() -> None:
    op.drop_index("ix_star_message_reminders_remind_at", table_name="star_message_reminders")
    op.drop_index("ix_star_message_reminders_user_id", table_name="star_message_reminders")
    op.drop_table("star_message_reminders")
