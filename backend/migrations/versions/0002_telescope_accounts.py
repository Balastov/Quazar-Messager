"""Телескоп: учётки OWUI закрепляются за id пользователя Квазара, а не за именем.

Сами привязки заполняются при старте backend из настроек пилота (app.core.telescope.bind_accounts):
нынешние имена из telescope.json один раз превращаются в id пользователей.

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-13
"""
from alembic import op
import sqlalchemy as sa

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "telescope_accounts",
        sa.Column("star_id", sa.String(length=36), nullable=False),
        sa.Column("owui_email", sa.String(length=254), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.ForeignKeyConstraint(["star_id"], ["stars.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("star_id", "owui_email"),
        sa.UniqueConstraint("star_id", "user_id"),
    )


def downgrade() -> None:
    op.drop_table("telescope_accounts")
