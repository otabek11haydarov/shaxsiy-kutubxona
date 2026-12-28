from __future__ import annotations

import enum
import uuid
from datetime import date, datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    desc,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base
from app.models.catalog import Book


class UserRole(str, enum.Enum):
    user = "user"
    admin = "admin"
    super_admin = "super_admin"


class ShelfStatus(str, enum.Enum):
    reading = "reading"
    completed = "completed"
    want_to_read = "want_to_read"
    reserve = "reserve"


class BookFormat(str, enum.Enum):
    paper = "paper"
    audio = "audio"
    ebook = "ebook"


class ReadingTrack(str, enum.Enum):
    main = "main"
    parallel = "parallel"


class Quarter(str, enum.Enum):
    Q1 = "Q1"
    Q2 = "Q2"
    Q3 = "Q3"
    Q4 = "Q4"


class ReserveCategory(str, enum.Enum):
    year2 = "year2"
    paper_reread = "paper_reread"
    free_time = "free_time"
    parallel = "parallel"


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint("daily_page_goal > 0", name="ck_users_daily_page_goal_positive"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
    )
    email: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    google_sub: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    full_name: Mapped[str] = mapped_column(String(150), nullable=False)
    avatar_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_verified: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    role: Mapped[UserRole] = mapped_column(
        Enum(UserRole, name="user_role_enum", create_type=False),
        nullable=False,
        default=UserRole.user,
        server_default=text("'user'"),
    )
    daily_page_goal: Mapped[int] = mapped_column(
        Integer, nullable=False, default=20, server_default=text("20")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    last_login_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    user_books: Mapped[list[UserBook]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
    reading_logs: Mapped[list[ReadingLog]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )


class UserBook(Base):
    __tablename__ = "user_books"
    __table_args__ = (
        UniqueConstraint("user_id", "book_id", name="uq_user_books_user_book"),
        CheckConstraint("total_pages > 0", name="ck_user_books_total_pages_positive"),
        CheckConstraint(
            "current_page >= 0 AND current_page <= total_pages",
            name="ck_user_books_current_page_bounds",
        ),
        CheckConstraint("rating BETWEEN 1 AND 5", name="ck_user_books_rating_range"),
        Index(
            "idx_user_books_user_shelf",
            "user_id",
            "status",
            "quarter",
            "priority_order",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    book_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("books.id", ondelete="CASCADE"),
        nullable=False,
    )
    status: Mapped[ShelfStatus] = mapped_column(
        Enum(ShelfStatus, name="shelf_status_enum", create_type=False),
        nullable=False,
    )
    format: Mapped[BookFormat] = mapped_column(
        Enum(BookFormat, name="book_format_enum", create_type=False),
        nullable=False,
        default=BookFormat.paper,
        server_default=text("'paper'"),
    )
    track: Mapped[ReadingTrack | None] = mapped_column(
        Enum(ReadingTrack, name="reading_track_enum", create_type=False),
        nullable=True,
        default=ReadingTrack.main,
        server_default=text("'main'"),
    )
    quarter: Mapped[Quarter | None] = mapped_column(
        Enum(Quarter, name="quarter_enum", create_type=False),
        nullable=True,
    )
    reserve_category: Mapped[ReserveCategory | None] = mapped_column(
        Enum(ReserveCategory, name="reserve_category_enum", create_type=False),
        nullable=True,
    )
    priority_order: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    total_pages: Mapped[int] = mapped_column(Integer, nullable=False)
    current_page: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    rating: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    reread_on_paper: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    started_at: Mapped[date | None] = mapped_column(Date, nullable=True)
    completed_at: Mapped[date | None] = mapped_column(Date, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    user: Mapped[User] = relationship(back_populates="user_books")
    book: Mapped[Book] = relationship(lazy="selectin")
    quotes: Mapped[list[BookQuote]] = relationship(
        back_populates="user_book",
        cascade="all, delete-orphan",
        order_by="BookQuote.created_at.asc()",
        lazy="selectin",
    )
    reading_logs: Mapped[list[ReadingLog]] = relationship(
        back_populates="user_book",
        cascade="all, delete-orphan",
    )


class ReadingLog(Base):
    __tablename__ = "reading_logs"
    __table_args__ = (
        CheckConstraint("pages_read > 0", name="ck_reading_logs_pages_read_positive"),
        Index("idx_reading_logs_user_date", "user_id", desc("log_date")),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_book_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("user_books.id", ondelete="CASCADE"),
        nullable=False,
    )
    log_date: Mapped[date] = mapped_column(Date, nullable=False)
    pages_read: Mapped[int] = mapped_column(Integer, nullable=False)
    format: Mapped[BookFormat] = mapped_column(
        Enum(BookFormat, name="book_format_enum", create_type=False),
        nullable=False,
        default=BookFormat.paper,
        server_default=text("'paper'"),
    )
    duration_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    user: Mapped[User] = relationship(back_populates="reading_logs")
    user_book: Mapped[UserBook] = relationship(back_populates="reading_logs")


class BookQuote(Base):
    __tablename__ = "book_quotes"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
    )
    user_book_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("user_books.id", ondelete="CASCADE"),
        nullable=False,
    )
    content: Mapped[str] = mapped_column(Text, nullable=False)
    page_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    user_book: Mapped[UserBook] = relationship(back_populates="quotes")
