"""Обращения: ответы команды отмечены, чтобы их можно было исправить.

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-20
"""
from alembic import op
import sqlalchemy as sa

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None

# Сообщения о смене статуса — не ответы (app.core.support.set_status).
STATUS_NOTICE = r"^(Обращение №[0-9]+ (снова в очереди|— готово)|Взяли обращение №[0-9]+ в работу)"


def upgrade() -> None:
    bind = op.get_bind()
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    if "reply" not in {c["name"] for c in sa.inspect(bind).get_columns("support_messages")}:
        op.add_column(
            "support_messages",
            sa.Column("reply", sa.Boolean(), nullable=False, server_default=sa.false()),
        )
    if bind.dialect.name == "postgresql":
        op.execute(
            sa.text(
                "UPDATE support_messages SET reply = true FROM messages "
                "WHERE messages.id = support_messages.message_id AND support_messages.admin_id IS NOT NULL "
                "AND messages.payload !~ :notice"
            ).bindparams(notice=STATUS_NOTICE)
        )


def downgrade() -> None:
    op.drop_column("support_messages", "reply")
