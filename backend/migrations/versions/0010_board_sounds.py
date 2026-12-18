"""Звуки панели созвона ведутся в «Чёрной дыре»: значок, подпись, описание и файл каждого.

Новая таблица сразу получает четыре прежних встроенных звука с теми же id (кнопки шлют «builtin:<id>»).

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-18
"""
from alembic import op
import sqlalchemy as sa

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None

# Копия набора на день миграции: справочник в коде может меняться, миграция — нет.
SOUNDS = (
    ("tada", "Тадам", "🎉", "Победа, готово, всех поздравляем"),
    ("rimshot", "Ба-дум-тсс", "🥁", "После шутки"),
    ("gong", "Гонг", "🔔", "Начинаем или время вышло"),
    ("fail", "Провал", "📉", "Что-то пошло не так"),
)


def upgrade() -> None:
    bind = op.get_bind()
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    if not sa.inspect(bind).has_table("board_sounds"):
        op.create_table(
            "board_sounds",
            sa.Column("id", sa.String(length=36), nullable=False),
            sa.Column("name", sa.String(length=32), nullable=False),
            sa.Column("emoji", sa.String(length=16), nullable=False),
            sa.Column("description", sa.String(length=200), server_default="", nullable=False),
            sa.Column("url", sa.Text(), nullable=False),
            sa.Column("position", sa.Integer(), server_default="0", nullable=False),
            sa.PrimaryKeyConstraint("id"),
        )
    table = sa.table(
        "board_sounds",
        sa.column("id", sa.String), sa.column("name", sa.String), sa.column("emoji", sa.String),
        sa.column("description", sa.String), sa.column("url", sa.Text), sa.column("position", sa.Integer),
    )
    # Наполняем только пустую таблицу: повторный прогон ничего не задвоит.
    if bind.execute(sa.select(sa.func.count()).select_from(table)).scalar() == 0:
        op.bulk_insert(table, [
            {"id": key, "name": name, "emoji": emoji, "description": description,
             "url": f"/sounds/board/{key}.wav", "position": index}
            for index, (key, name, emoji, description) in enumerate(SOUNDS)
        ])


def downgrade() -> None:
    op.drop_table("board_sounds")
