"""Create ai_reading_plans table for Stage 4 AI Reading Plan Generator

Revision ID: 0009_ai_reading_plans
Revises: 0008_sync_user_book_pages
Create Date: 2026-12-29
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0009_ai_reading_plans"
down_revision: str | None = "0008_sync_user_book_pages"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "ai_reading_plans",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "language",
            sa.String(length=5),
            nullable=False,
            server_default=sa.text("'uz'"),
        ),
        sa.Column("profile_input", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("generated_plan", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("model_used", sa.String(length=64), nullable=False),
        sa.Column("applied_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        if_not_exists=True,
    )

    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_ai_plans_user_created "
        "ON ai_reading_plans (user_id, created_at DESC)"
    )
    op.execute("ALTER TABLE ai_reading_plans ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS ai_reading_plans CASCADE")
