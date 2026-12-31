"""Add auto-comment columns (comment_text, ig_comment_id, tg_comment_message_id) to reels_jobs

Revision ID: 0011_reels_auto_comments
Revises: 0010_ai_book_chat
Create Date: 2026-12-31
"""
from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0011_reels_auto_comments"
down_revision: str | None = "0010_ai_book_chat"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("ALTER TABLE reels_jobs ADD COLUMN IF NOT EXISTS comment_text TEXT NULL")
    op.execute("ALTER TABLE reels_jobs ADD COLUMN IF NOT EXISTS ig_comment_id TEXT NULL")
    op.execute("ALTER TABLE reels_jobs ADD COLUMN IF NOT EXISTS tg_comment_message_id TEXT NULL")


def downgrade() -> None:
    op.execute("ALTER TABLE reels_jobs DROP COLUMN IF EXISTS tg_comment_message_id")
    op.execute("ALTER TABLE reels_jobs DROP COLUMN IF EXISTS ig_comment_id")
    op.execute("ALTER TABLE reels_jobs DROP COLUMN IF EXISTS comment_text")
