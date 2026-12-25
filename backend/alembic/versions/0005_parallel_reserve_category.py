"""Add 'parallel' value to PostgreSQL reserve_category_enum

Revision ID: 0005_parallel_reserve_category
Revises: 0004_request_logs
Create Date: 2026-12-25
"""
from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0005_parallel_reserve_category"
down_revision: str | None = "0004_request_logs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("ALTER TYPE reserve_category_enum ADD VALUE IF NOT EXISTS 'parallel'")


def downgrade() -> None:
    # PostgreSQL does not support dropping individual enum values in-place.
    pass
