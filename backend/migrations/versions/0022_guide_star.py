"""«Путеводная»: люди без участия в Звезде, доступ к Комнатам и Очередь.

Revision ID: 0022
Revises: 0021
Create Date: 2026-12-31
"""
from alembic import op
import sqlalchemy as sa

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None

TABLES = ("star_people", "star_person_devices", "star_room_access", "star_queue")


def _id() -> sa.Column:
    return sa.Column("id", sa.String(36), primary_key=True)


def _ref(name: str, target: str, *, unique: bool = False, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.String(36), sa.ForeignKey(target, ondelete="CASCADE"), nullable=nullable, unique=unique)


def _at(name: str, *, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def upgrade() -> None:
    # Тесты «прежнего старта» создают все таблицы моделей через create_all до миграций.
    inspector = sa.inspect(op.get_bind())
    if not inspector.has_table("star_people"):
        op.create_table(
            "star_people", _id(), _ref("star_id", "stars.id"),
            sa.Column("name", sa.String(40), nullable=False),
            _at("created_at"),
        )
        op.create_index("ix_star_people_star_id", "star_people", ["star_id"])
        op.create_table(
            "star_person_devices", _id(), _ref("star_id", "stars.id"),
            _ref("person_id", "star_people.id", nullable=True),
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("key_hash", sa.String(64), nullable=False, unique=True),
            sa.Column("guest_name", sa.String(40), nullable=False),
            sa.Column("label", sa.String(80), nullable=False, server_default=""),
            _at("refused_until", nullable=True),
            sa.Column("meeting_channel_id", sa.String(36), nullable=True),
            _at("created_at"),
        )
        for column in ("star_id", "person_id", "user_id", "meeting_channel_id"):
            op.create_index(f"ix_star_person_devices_{column}", "star_person_devices", [column])
        op.create_table(
            "star_room_access", _id(), _ref("star_id", "stars.id"), _ref("channel_id", "star_channels.id"),
            _ref("person_id", "star_people.id"), _at("since", nullable=True), _at("until", nullable=True),
            sa.Column("once", sa.Boolean(), nullable=False, server_default="false"), _at("created_at"),
        )
        for column in ("star_id", "channel_id", "person_id"):
            op.create_index(f"ix_star_room_access_{column}", "star_room_access", [column])
        op.create_table(
            "star_queue", _id(), _ref("star_id", "stars.id"), _ref("channel_id", "star_channels.id", nullable=True),
            _ref("device_id", "star_person_devices.id", unique=True),
            _at("created_at"), _at("seen_at"),
        )
        for column in ("star_id", "channel_id"):
            op.create_index(f"ix_star_queue_{column}", "star_queue", [column])
    if "visit_code" not in {c["name"] for c in inspector.get_columns("stars")}:
        op.add_column("stars", sa.Column("visit_code", sa.String(32), nullable=True))
        op.create_unique_constraint("stars_visit_code_key", "stars", ["visit_code"])
    for table in ("star_messages", "room_visits"):
        if "person_id" not in {c["name"] for c in inspector.get_columns(table)}:
            op.add_column(table, sa.Column("person_id", sa.String(36), nullable=True))
            op.create_foreign_key(f"fk_{table}_person_id", table, "star_people", ["person_id"], ["id"], ondelete="SET NULL")
            op.create_index(f"ix_{table}_person_id", table, ["person_id"])
    # Подписка «Бизнес»: выдачи — рядом с Premium, текущее состояние — в users.
    if "plan" not in {c["name"] for c in inspector.get_columns("premium_grants")}:
        op.add_column("premium_grants", sa.Column("plan", sa.String(16), nullable=False, server_default="premium"))
    if "business_kind" not in {c["name"] for c in inspector.get_columns("users")}:
        op.add_column("users", sa.Column("business_kind", sa.String(16), nullable=True))
        op.add_column("users", _at("business_until", nullable=True))


def downgrade() -> None:
    op.drop_column("users", "business_until")
    op.drop_column("users", "business_kind")
    # Прежняя версия приняла бы их за Premium.
    op.execute("DELETE FROM premium_grants WHERE plan <> 'premium'")
    op.drop_column("premium_grants", "plan")
    for table in ("room_visits", "star_messages"):
        op.drop_index(f"ix_{table}_person_id", table_name=table)
        op.drop_constraint(f"fk_{table}_person_id", table, type_="foreignkey")
        op.drop_column(table, "person_id")
    op.drop_column("stars", "visit_code")
    for table in reversed(TABLES):
        op.drop_table(table)
