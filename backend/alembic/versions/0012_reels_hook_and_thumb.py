"""Add hook_text, hook_duration_ms, and thumb_offset_ms columns to reels_jobs

Revision ID: 0012_reels_hook_and_thumb
Revises: 0011_reels_auto_comments
Create Date: 2027-01-01
"""
from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0012_reels_hook_and_thumb"
down_revision: str | None = "0011_reels_auto_comments"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("ALTER TABLE reels_jobs ADD COLUMN IF NOT EXISTS hook_text TEXT NULL")
    op.execute(
        "ALTER TABLE reels_jobs ADD COLUMN IF NOT EXISTS hook_duration_ms INTEGER NOT NULL DEFAULT 2500"
    )
    op.execute(
        "ALTER TABLE reels_jobs ADD COLUMN IF NOT EXISTS thumb_offset_ms INTEGER NOT NULL DEFAULT 0"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE reels_jobs DROP COLUMN IF EXISTS thumb_offset_ms")
    op.execute("ALTER TABLE reels_jobs DROP COLUMN IF EXISTS hook_duration_ms")
    op.execute("ALTER TABLE reels_jobs DROP COLUMN IF EXISTS hook_text")
