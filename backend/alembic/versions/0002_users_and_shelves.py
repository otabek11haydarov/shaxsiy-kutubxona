"""Stage 2 per-user tables: users, user_books, reading_logs, book_quotes + books FK

Revision ID: 0002_users_and_shelves
Revises: 0001_initial_books_catalog
Create Date: 2026-12-16
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0002_users_and_shelves"
down_revision: str | None = "0001_initial_books_catalog"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


user_role_enum = postgresql.ENUM("user", "admin", name="user_role_enum", create_type=False)
shelf_status_enum = postgresql.ENUM(
    "reading", "completed", "want_to_read", "reserve", name="shelf_status_enum", create_type=False
)
book_format_enum = postgresql.ENUM(
    "paper", "audio", "ebook", name="book_format_enum", create_type=False
)
reading_track_enum = postgresql.ENUM(
    "main", "parallel", name="reading_track_enum", create_type=False
)
quarter_enum = postgresql.ENUM("Q1", "Q2", "Q3", "Q4", name="quarter_enum", create_type=False)
reserve_category_enum = postgresql.ENUM(
    "year2", "paper_reread", "free_time", name="reserve_category_enum", create_type=False
)


def upgrade() -> None:
    # Idempotent ENUM type creation
    op.execute(
        """
        DO $$ BEGIN
            CREATE TYPE user_role_enum AS ENUM ('user', 'admin');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        """
    )
    op.execute(
        """
        DO $$ BEGIN
            CREATE TYPE shelf_status_enum AS ENUM ('reading', 'completed', 'want_to_read', 'reserve');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        """
    )
    op.execute(
        """
        DO $$ BEGIN
            CREATE TYPE book_format_enum AS ENUM ('paper', 'audio', 'ebook');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        """
    )
    op.execute(
        """
        DO $$ BEGIN
            CREATE TYPE reading_track_enum AS ENUM ('main', 'parallel');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        """
    )
    op.execute(
        """
        DO $$ BEGIN
            CREATE TYPE quarter_enum AS ENUM ('Q1', 'Q2', 'Q3', 'Q4');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        """
    )
    op.execute(
        """
        DO $$ BEGIN
            CREATE TYPE reserve_category_enum AS ENUM ('year2', 'paper_reread', 'free_time');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        """
    )

    # 1. users
    op.create_table(
        "users",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column("email", sa.String(length=255), nullable=False, unique=True),
        sa.Column("google_sub", sa.String(length=255), nullable=False, unique=True),
        sa.Column("full_name", sa.String(length=150), nullable=False),
        sa.Column("avatar_url", sa.Text(), nullable=True),
        sa.Column("is_verified", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("role", user_role_enum, nullable=False, server_default=sa.text("'user'")),
        sa.Column("daily_page_goal", sa.Integer(), nullable=False, server_default=sa.text("20")),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "last_login_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint("daily_page_goal > 0", name="ck_users_daily_page_goal_positive"),
    )

    # 2. user_books
    op.create_table(
        "user_books",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "book_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("books.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("status", shelf_status_enum, nullable=False),
        sa.Column(
            "format", book_format_enum, nullable=False, server_default=sa.text("'paper'")
        ),
        sa.Column(
            "track", reading_track_enum, nullable=True, server_default=sa.text("'main'")
        ),
        sa.Column("quarter", quarter_enum, nullable=True),
        sa.Column("reserve_category", reserve_category_enum, nullable=True),
        sa.Column("priority_order", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("total_pages", sa.Integer(), nullable=False),
        sa.Column("current_page", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("rating", sa.SmallInteger(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column(
            "reread_on_paper", sa.Boolean(), nullable=False, server_default=sa.text("false")
        ),
        sa.Column("started_at", sa.Date(), nullable=True),
        sa.Column("completed_at", sa.Date(), nullable=True),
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
        sa.UniqueConstraint("user_id", "book_id", name="uq_user_books_user_book"),
        sa.CheckConstraint("total_pages > 0", name="ck_user_books_total_pages_positive"),
        sa.CheckConstraint(
            "current_page >= 0 AND current_page <= total_pages",
            name="ck_user_books_current_page_bounds",
        ),
        sa.CheckConstraint("rating BETWEEN 1 AND 5", name="ck_user_books_rating_range"),
    )
    op.create_index(
        "idx_user_books_user_shelf",
        "user_books",
        ["user_id", "status", "quarter", "priority_order"],
    )

    # 3. reading_logs
    op.create_table(
        "reading_logs",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "user_book_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("user_books.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("log_date", sa.Date(), nullable=False),
        sa.Column("pages_read", sa.Integer(), nullable=False),
        sa.Column(
            "format", book_format_enum, nullable=False, server_default=sa.text("'paper'")
        ),
        sa.Column("duration_minutes", sa.Integer(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint("pages_read > 0", name="ck_reading_logs_pages_read_positive"),
    )
    op.create_index(
        "idx_reading_logs_user_date",
        "reading_logs",
        ["user_id", sa.text("log_date DESC")],
    )

    # 4. book_quotes
    op.create_table(
        "book_quotes",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "user_book_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("user_books.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("page_number", sa.Integer(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )

    # 5. Wire Stage 1 books.created_by_user_id -> users.id
    op.create_foreign_key(
        "fk_books_created_by_user_id_users",
        "books",
        "users",
        ["created_by_user_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint("fk_books_created_by_user_id_users", "books", type_="foreignkey")
    op.drop_table("book_quotes")
    op.drop_index("idx_reading_logs_user_date", table_name="reading_logs")
    op.drop_table("reading_logs")
    op.drop_index("idx_user_books_user_shelf", table_name="user_books")
    op.drop_table("user_books")
    op.drop_table("users")

    op.execute("DROP TYPE IF EXISTS reserve_category_enum;")
    op.execute("DROP TYPE IF EXISTS quarter_enum;")
    op.execute("DROP TYPE IF EXISTS reading_track_enum;")
    op.execute("DROP TYPE IF EXISTS book_format_enum;")
    op.execute("DROP TYPE IF EXISTS shelf_status_enum;")
    op.execute("DROP TYPE IF EXISTS user_role_enum;")
