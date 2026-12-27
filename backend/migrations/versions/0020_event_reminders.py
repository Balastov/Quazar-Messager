"""Свой набор напоминаний у брони, серии броней и сбора группы.

Revision ID: 0020
Revises: 0019
Create Date: 2026-12-26
"""
from alembic import op
import sqlalchemy as sa

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None

TIMED = ("star_bookings", "star_lfg")


def upgrade() -> None:
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    inspector = sa.inspect(op.get_bind())
    for table in (*TIMED, "star_booking_series"):
        columns = {c["name"] for c in inspector.get_columns(table)}
        if "remind" not in columns:
            op.add_column(table, sa.Column("remind", sa.JSON(), nullable=True))
        if table in TIMED and "remind_at" not in columns:
            op.add_column(table, sa.Column("remind_at", sa.DateTime(timezone=True), nullable=True))
            op.create_index(f"ix_{table}_remind_at", table, ["remind_at"])


def downgrade() -> None:
    for table in TIMED:
        op.drop_index(f"ix_{table}_remind_at", table_name=table)
        op.drop_column(table, "remind_at")
    for table in (*TIMED, "star_booking_series"):
        op.drop_column(table, "remind")
