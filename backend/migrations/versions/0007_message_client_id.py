"""Метка отправки у сообщения: повтор из очереди офлайн-режима не создаёт дубль.

Revision ID: 0007
Revises: 0006
Create Date: 2026-12-15
"""
from alembic import op
import sqlalchemy as sa

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    if "client_id" not in {column["name"] for column in inspector.get_columns("messages")}:
        op.add_column("messages", sa.Column("client_id", sa.String(length=64), nullable=True))
    if "ux_messages_sender_client_id" not in {index["name"] for index in inspector.get_indexes("messages")}:
        op.create_index(
            "ux_messages_sender_client_id", "messages", ["sender_id", "client_id"], unique=True,
            postgresql_where=sa.text("client_id IS NOT NULL"),
        )


def downgrade() -> None:
    op.drop_index("ux_messages_sender_client_id", table_name="messages")
    op.drop_column("messages", "client_id")
