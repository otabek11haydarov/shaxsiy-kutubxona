from __future__ import annotations

import enum
import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class BookDifficulty(str, enum.Enum):
    easy = "easy"
    medium = "medium"
    heavy = "heavy"


class CoverSource(str, enum.Enum):
    google_books = "google_books"
    open_library = "open_library"
    user_upload = "user_upload"
    none = "none"


class VerificationStatus(str, enum.Enum):
    verified = "verified"
    pending = "pending"
    rejected = "rejected"


class AuthorRole(str, enum.Enum):
    author = "author"
    co_author = "co_author"
    translator = "translator"


class Book(Base):
    __tablename__ = "books"
    __table_args__ = (
        CheckConstraint("default_pages > 0", name="ck_books_default_pages_positive"),
        Index(
            "ix_books_normalized_title_trgm",
            "normalized_title",
            postgresql_using="gin",
            postgresql_ops={"normalized_title": "gin_trgm_ops"},
        ),
        Index("ix_books_deleted_at", "deleted_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    normalized_title: Mapped[str] = mapped_column(String(255), nullable=False)
    isbn_13: Mapped[str | None] = mapped_column(String(13), unique=True, nullable=True)
    google_books_id: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True)
    default_pages: Mapped[int | None] = mapped_column(Integer, nullable=True)
    language: Mapped[str] = mapped_column(
        String(10), nullable=False, default="uz", server_default=text("'uz'")
    )
    published_year: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    difficulty: Mapped[BookDifficulty] = mapped_column(
        Enum(BookDifficulty, name="book_difficulty_enum", create_type=False),
        nullable=False,
        default=BookDifficulty.medium,
        server_default=text("'medium'"),
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    cover_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    cover_source: Mapped[CoverSource] = mapped_column(
        Enum(CoverSource, name="cover_source_enum", create_type=False),
        nullable=False,
        default=CoverSource.none,
        server_default=text("'none'"),
    )
    verification_status: Mapped[VerificationStatus] = mapped_column(
        Enum(VerificationStatus, name="verification_status_enum", create_type=False),
        nullable=False,
        default=VerificationStatus.pending,
        server_default=text("'pending'"),
    )
    readers_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    book_authors: Mapped[list[BookAuthor]] = relationship(
        back_populates="book",
        cascade="all, delete-orphan",
        lazy="selectin",
    )
    book_genres: Mapped[list[BookGenre]] = relationship(
        back_populates="book",
        cascade="all, delete-orphan",
        lazy="selectin",
    )


class Author(Base):
    __tablename__ = "authors"
    __table_args__ = (
        Index(
            "ix_authors_normalized_name_trgm",
            "normalized_name",
            postgresql_using="gin",
            postgresql_ops={"normalized_name": "gin_trgm_ops"},
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    normalized_name: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    country: Mapped[str | None] = mapped_column(String(100), nullable=True)
    bio: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    book_authors: Mapped[list[BookAuthor]] = relationship(
        back_populates="author",
        cascade="all, delete-orphan",
    )


class Genre(Base):
    __tablename__ = "genres"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
    )
    slug: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    name_uz: Mapped[str] = mapped_column(String(120), nullable=False)
    name_en: Mapped[str] = mapped_column(String(120), nullable=False)
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("genres.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    parent: Mapped[Genre | None] = relationship(
        "Genre", remote_side=[id], back_populates="children"
    )
    children: Mapped[list[Genre]] = relationship("Genre", back_populates="parent")
    book_genres: Mapped[list[BookGenre]] = relationship(
        back_populates="genre",
        cascade="all, delete-orphan",
    )


class BookAuthor(Base):
    __tablename__ = "book_authors"

    book_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("books.id", ondelete="CASCADE"),
        primary_key=True,
    )
    author_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("authors.id", ondelete="CASCADE"),
        primary_key=True,
    )
    role: Mapped[AuthorRole] = mapped_column(
        Enum(AuthorRole, name="author_role_enum", create_type=False),
        primary_key=True,
        default=AuthorRole.author,
        server_default=text("'author'"),
    )

    book: Mapped[Book] = relationship(back_populates="book_authors")
    author: Mapped[Author] = relationship(back_populates="book_authors", lazy="selectin")


class BookGenre(Base):
    __tablename__ = "book_genres"

    book_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("books.id", ondelete="CASCADE"),
        primary_key=True,
    )
    genre_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("genres.id", ondelete="CASCADE"),
        primary_key=True,
    )
    is_primary: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    book: Mapped[Book] = relationship(back_populates="book_genres")
    genre: Mapped[Genre] = relationship(back_populates="book_genres", lazy="selectin")
