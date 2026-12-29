"""Sync existing user_books.total_pages with updated catalog books.default_pages

Revision ID: 0008_sync_user_book_pages
Revises: 0007_telegram_reels_columns
Create Date: 2026-12-29
"""
from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0008_sync_user_book_pages"
down_revision: str | None = "0007_telegram_reels_columns"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        UPDATE user_books ub
        SET
            total_pages = b.default_pages,
            current_page = CASE
                WHEN ub.status = 'completed' THEN b.default_pages
                ELSE LEAST(ub.current_page, b.default_pages)
            END,
            updated_at = NOW()
        FROM books b
        WHERE ub.book_id = b.id
          AND b.default_pages IS NOT NULL
          AND b.default_pages > 0
          AND ub.total_pages <> b.default_pages
        """
    )


def downgrade() -> None:
    # Data backfill is non-reversible
    pass
