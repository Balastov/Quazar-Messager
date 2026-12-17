"""Поиск по сообщениям Звёзд: русская морфология и части слов по индексам (app/api/search.py).

- ix_star_messages_text_fts — GIN по to_tsvector('russian', text): «сметы» находит «смета»;
- ix_star_messages_text_trgm — GIN по триграммам (pg_trgm): ILIKE '%часть%' без просмотра всей таблицы.

Индексы только в миграции (в моделях выражения и классы операторов не описать): tests/test_migrations.py
их учитывает.

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-17
"""
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_star_messages_text_fts "
        "ON star_messages USING gin (to_tsvector('russian'::regconfig, text))"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_star_messages_text_trgm "
        "ON star_messages USING gin (text gin_trgm_ops)"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_star_messages_text_trgm")
    op.execute("DROP INDEX IF EXISTS ix_star_messages_text_fts")
