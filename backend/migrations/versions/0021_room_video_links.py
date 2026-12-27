"""Ссылки в очереди «Совместного просмотра».

Revision ID: 0021
Revises: 0020
Create Date: 2026-12-27
"""
from alembic import op
import sqlalchemy as sa

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    if sa.inspect(op.get_bind()).has_table("room_video_links"):
        return
    op.create_table(
        "room_video_links",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("channel_id", sa.String(36), sa.ForeignKey("star_channels.id", ondelete="CASCADE"), nullable=False),
        sa.Column("added_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("provider", sa.String(16), nullable=False),
        sa.Column("ref", sa.String(2048), nullable=False),
        sa.Column("url", sa.String(2048), nullable=False),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("duration", sa.Float(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_room_video_links_channel_id", "room_video_links", ["channel_id"])


def downgrade() -> None:
    op.drop_index("ix_room_video_links_channel_id", table_name="room_video_links")
    op.drop_table("room_video_links")
