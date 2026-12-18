"""Темы делятся на светлую и тёмную ветки: режим (светлая / тёмная / как в системе)
и последняя тема в каждой ветке.

Новые пользователи получают «как в системе». У прежних ничего не меняется на глаз: режим — ветка
их нынешней темы, и эта тема запоминается в своей ветке; другая ветка пустая (случайная тема
выберется, когда понадобится).

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-18
"""
from alembic import op
import sqlalchemy as sa

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None

# Копия на день миграции: справочник тем в коде может меняться, миграция — нет.
LIGHT = ("pulsar",)


def upgrade() -> None:
    bind = op.get_bind()
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    existing = {c["name"] for c in sa.inspect(bind).get_columns("users")}
    if "theme_mode" in existing:
        return
    op.add_column("users", sa.Column("theme_mode", sa.String(8), nullable=False, server_default="system"))
    op.add_column("users", sa.Column("theme_light", sa.String(16), nullable=True))
    op.add_column("users", sa.Column("theme_dark", sa.String(16), nullable=True))
    for sql in (
        "UPDATE users SET theme_mode = 'light', theme_light = theme WHERE theme IN :light",
        "UPDATE users SET theme_mode = 'dark', theme_dark = theme WHERE theme NOT IN :light",
    ):
        op.execute(sa.text(sql).bindparams(sa.bindparam("light", value=list(LIGHT), expanding=True)))


def downgrade() -> None:
    op.drop_column("users", "theme_dark")
    op.drop_column("users", "theme_light")
    op.drop_column("users", "theme_mode")
