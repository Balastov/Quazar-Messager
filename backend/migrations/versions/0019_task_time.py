"""Учёт времени в задачах: оценка и списанное время.

Revision ID: 0019
Revises: 0018
Create Date: 2026-12-26
"""
from alembic import op
import sqlalchemy as sa

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    inspector = sa.inspect(op.get_bind())
    if "estimate_hours" not in {column["name"] for column in inspector.get_columns("star_tasks")}:
        op.add_column("star_tasks", sa.Column("estimate_hours", sa.Integer, nullable=True))
    if not inspector.has_table("star_task_time"):
        op.create_table(
            "star_task_time",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("task_id", sa.String(36), sa.ForeignKey("star_tasks.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("minutes", sa.Integer, nullable=False),
            sa.Column("comment", sa.String(500), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.CheckConstraint("minutes > 0", name="ck_star_task_time_minutes"),
        )
        op.create_index("ix_star_task_time_task", "star_task_time", ["task_id", "created_at"])
        op.create_index("ix_star_task_time_user_id", "star_task_time", ["user_id"])


def downgrade() -> None:
    op.drop_table("star_task_time")
    op.drop_column("star_tasks", "estimate_hours")
