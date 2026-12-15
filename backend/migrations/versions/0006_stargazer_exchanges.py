"""Звездочёт: история разговора на сервере — у аккаунта, на всех устройствах.

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-14
"""
from alembic import op
import sqlalchemy as sa

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    if sa.inspect(op.get_bind()).has_table("stargazer_exchanges"):
        return
    op.create_table(
        "stargazer_exchanges",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("star_id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("question", sa.Text(), nullable=False),
        sa.Column("answer", sa.Text(), nullable=False),
        sa.Column("sources", sa.JSON(), nullable=False),
        sa.Column("cards", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["star_id"], ["stars.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_stargazer_exchanges_owner", "stargazer_exchanges", ["star_id", "user_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_stargazer_exchanges_owner", table_name="stargazer_exchanges")
    op.drop_table("stargazer_exchanges")
