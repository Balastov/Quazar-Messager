"""Телескоп: папки OWUI, созданные из Телескопа.

Такая папка показывается в списке Телескопа сразу, ещё до первого чата в ней.

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-13
"""
from alembic import op
import sqlalchemy as sa

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    if sa.inspect(op.get_bind()).has_table("telescope_folders"):
        return
    op.create_table(
        "telescope_folders",
        sa.Column("star_id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("owui_user_id", sa.String(length=128), nullable=False),
        sa.Column("folder_id", sa.String(length=128), nullable=False),
        sa.ForeignKeyConstraint(["star_id"], ["stars.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("star_id", "user_id", "owui_user_id", "folder_id"),
    )


def downgrade() -> None:
    op.drop_table("telescope_folders")
