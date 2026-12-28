"""Add tg_message_id and tg_published_at columns to reels_jobs

Revision ID: 0007_telegram_reels_columns
Revises: 0006_super_admin_and_reels_jobs
Create Date: 2026-12-28
"""
from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0007_telegram_reels_columns"
down_revision: str | None = "0006_super_admin_and_reels_jobs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("ALTER TABLE reels_jobs ADD COLUMN IF NOT EXISTS tg_message_id TEXT NULL")
    op.execute("ALTER TABLE reels_jobs ADD COLUMN IF NOT EXISTS tg_published_at TIMESTAMPTZ NULL")


def downgrade() -> None:
    op.execute("ALTER TABLE reels_jobs DROP COLUMN IF EXISTS tg_published_at")
    op.execute("ALTER TABLE reels_jobs DROP COLUMN IF EXISTS tg_message_id")
