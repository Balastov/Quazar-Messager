"""Телескоп: учётки OWUI закрепляются за id пользователя Квазара, а не за именем;
штрафы за неверный пароль OWUI.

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


def _missing(name: str) -> bool:
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    return not sa.inspect(op.get_bind()).has_table(name)


def upgrade() -> None:
    if _missing("telescope_accounts"):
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
    if _missing("telescope_signin_locks"):
        op.create_table(
            "telescope_signin_locks",
            sa.Column("user_id", sa.String(length=36), nullable=False),
            sa.Column("failures", sa.Integer(), nullable=False),
            sa.Column("last_failed_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
            sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("user_id"),
        )


def downgrade() -> None:
    op.drop_table("telescope_signin_locks")
    op.drop_table("telescope_accounts")
