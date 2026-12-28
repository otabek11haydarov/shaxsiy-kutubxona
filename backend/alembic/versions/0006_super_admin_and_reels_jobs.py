"""Add super_admin role, promote sole super admin, and create reels_jobs table

Revision ID: 0006_super_admin_and_reels_jobs
Revises: 0005_parallel_reserve_category
Create Date: 2026-12-28
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0006_super_admin_and_reels_jobs"
down_revision: str | None = "0005_parallel_reserve_category"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # PostgreSQL requires committing ALTER TYPE ADD VALUE before referencing the new enum label
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE user_role_enum ADD VALUE IF NOT EXISTS 'super_admin'")

    op.execute(
        """
        UPDATE users
        SET role = 'super_admin'
        WHERE lower(email) = 'nlidernomerr1@gmail.com'
        """
    )

    op.create_table(
        "reels_jobs",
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
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("book_title", sa.String(length=255), nullable=False),
        sa.Column("author", sa.String(length=255), nullable=False),
        sa.Column("quote", sa.Text(), nullable=False),
        sa.Column("caption", sa.Text(), nullable=True),
        sa.Column(
            "status",
            sa.String(length=24),
            nullable=False,
            server_default=sa.text("'queued'"),
        ),
        sa.Column("video_url", sa.Text(), nullable=True),
        sa.Column("ig_media_id", sa.String(length=100), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint(
            "status IN ('queued','rendering','ready','publishing','published','failed')",
            name="ck_reels_jobs_status",
        ),
        if_not_exists=True,
    )

    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_reels_jobs_created_at ON reels_jobs (created_at DESC)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_reels_jobs_user_id ON reels_jobs (user_id)"
    )
    op.execute("ALTER TABLE reels_jobs ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS reels_jobs CASCADE")
    # PostgreSQL does not support removing individual enum values from user_role_enum in-place.
