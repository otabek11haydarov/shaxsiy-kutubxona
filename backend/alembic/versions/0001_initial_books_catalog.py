"""Initial Stage 1 global book catalog schema (5 tables + pg_trgm GIN indexes)

Revision ID: 0001_initial_books_catalog
Revises:
Create Date: 2026-12-16
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0001_initial_books_catalog"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


book_difficulty_enum = postgresql.ENUM(
    "easy", "medium", "heavy", name="book_difficulty_enum", create_type=False
)
cover_source_enum = postgresql.ENUM(
    "google_books", "open_library", "user_upload", "none", name="cover_source_enum", create_type=False
)
verification_status_enum = postgresql.ENUM(
    "verified", "pending", "rejected", name="verification_status_enum", create_type=False
)
author_role_enum = postgresql.ENUM(
    "author", "co_author", "translator", name="author_role_enum", create_type=False
)


def upgrade() -> None:
    # Required PostgreSQL extensions
    op.execute("CREATE EXTENSION IF NOT EXISTS pgcrypto;")
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm;")

    # Idempotent ENUM type creation
    op.execute(
        """
        DO $$ BEGIN
            CREATE TYPE book_difficulty_enum AS ENUM ('easy', 'medium', 'heavy');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        """
    )
    op.execute(
        """
        DO $$ BEGIN
            CREATE TYPE cover_source_enum AS ENUM ('google_books', 'open_library', 'user_upload', 'none');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        """
    )
    op.execute(
        """
        DO $$ BEGIN
            CREATE TYPE verification_status_enum AS ENUM ('verified', 'pending', 'rejected');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        """
    )
    op.execute(
        """
        DO $$ BEGIN
            CREATE TYPE author_role_enum AS ENUM ('author', 'co_author', 'translator');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        """
    )

    # 1. authors
    op.create_table(
        "authors",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("normalized_name", sa.String(length=255), nullable=False, unique=True),
        sa.Column("country", sa.String(length=100), nullable=True),
        sa.Column("bio", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )
    op.create_index(
        "ix_authors_normalized_name_trgm",
        "authors",
        ["normalized_name"],
        postgresql_using="gin",
        postgresql_ops={"normalized_name": "gin_trgm_ops"},
    )

    # 2. genres (hierarchical self-referencing)
    op.create_table(
        "genres",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column("slug", sa.String(length=100), nullable=False, unique=True),
        sa.Column("name_uz", sa.String(length=120), nullable=False),
        sa.Column("name_en", sa.String(length=120), nullable=False),
        sa.Column(
            "parent_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("genres.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )

    # 3. books
    op.create_table(
        "books",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column("title", sa.String(length=255), nullable=False),
        sa.Column("normalized_title", sa.String(length=255), nullable=False),
        sa.Column("isbn_13", sa.String(length=13), nullable=True, unique=True),
        sa.Column("google_books_id", sa.String(length=64), nullable=True, unique=True),
        sa.Column("default_pages", sa.Integer(), nullable=True),
        sa.Column(
            "language", sa.String(length=10), nullable=False, server_default=sa.text("'uz'")
        ),
        sa.Column("published_year", sa.SmallInteger(), nullable=True),
        sa.Column(
            "difficulty",
            book_difficulty_enum,
            nullable=False,
            server_default=sa.text("'medium'"),
        ),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("cover_url", sa.Text(), nullable=True),
        sa.Column(
            "cover_source",
            cover_source_enum,
            nullable=False,
            server_default=sa.text("'none'"),
        ),
        sa.Column(
            "verification_status",
            verification_status_enum,
            nullable=False,
            server_default=sa.text("'pending'"),
        ),
        sa.Column("readers_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("created_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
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
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("default_pages > 0", name="ck_books_default_pages_positive"),
    )
    op.create_index(
        "ix_books_normalized_title_trgm",
        "books",
        ["normalized_title"],
        postgresql_using="gin",
        postgresql_ops={"normalized_title": "gin_trgm_ops"},
    )
    op.create_index("ix_books_deleted_at", "books", ["deleted_at"])

    # 4. book_authors (M:N join with role)
    op.create_table(
        "book_authors",
        sa.Column(
            "book_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("books.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "author_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("authors.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "role",
            author_role_enum,
            primary_key=True,
            server_default=sa.text("'author'"),
        ),
    )

    # 5. book_genres (M:N join with is_primary)
    op.create_table(
        "book_genres",
        sa.Column(
            "book_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("books.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "genre_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("genres.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "is_primary", sa.Boolean(), nullable=False, server_default=sa.text("false")
        ),
    )


def downgrade() -> None:
    op.drop_table("book_genres")
    op.drop_table("book_authors")
    op.drop_index("ix_books_deleted_at", table_name="books")
    op.drop_index("ix_books_normalized_title_trgm", table_name="books")
    op.drop_table("books")
    op.drop_table("genres")
    op.drop_index("ix_authors_normalized_name_trgm", table_name="authors")
    op.drop_table("authors")

    op.execute("DROP TYPE IF EXISTS author_role_enum;")
    op.execute("DROP TYPE IF EXISTS verification_status_enum;")
    op.execute("DROP TYPE IF EXISTS cover_source_enum;")
    op.execute("DROP TYPE IF EXISTS book_difficulty_enum;")
