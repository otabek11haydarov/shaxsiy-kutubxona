from __future__ import annotations

import uuid
from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.catalog import BookDifficulty, VerificationStatus
from app.models.user_shelf import (
    BookFormat,
    Quarter,
    ReadingTrack,
    ReserveCategory,
    ShelfStatus,
    UserRole,
)
from app.schemas.catalog import BookAuthorBrief, BookGenreBrief


class GoogleAuthRequest(BaseModel):
    credential: str = Field(..., min_length=1)


class UserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    full_name: str
    avatar_url: str | None = None
    role: UserRole = UserRole.user
    is_active: bool = True
    daily_page_goal: int = 20


class UserUpdateRequest(BaseModel):
    daily_page_goal: int = Field(..., gt=0, le=1000)


class BookQuoteCreateRequest(BaseModel):
    content: str = Field(..., min_length=1, max_length=4000)
    page_number: int | None = Field(default=None, gt=0, le=50000)


class BookQuoteRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    user_book_id: uuid.UUID
    content: str
    page_number: int | None = None
    created_at: datetime
    already_exists: bool = False


class UserBookCatalogBrief(BaseModel):
    id: uuid.UUID
    title: str
    authors: list[BookAuthorBrief] = Field(default_factory=list)
    genres: list[BookGenreBrief] = Field(default_factory=list)
    default_pages: int | None = None
    difficulty: BookDifficulty = BookDifficulty.medium
    cover_url: str | None = None
    verification_status: VerificationStatus = VerificationStatus.pending


class UserBookRead(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID
    book_id: uuid.UUID
    status: ShelfStatus
    format: BookFormat
    track: ReadingTrack | None = ReadingTrack.main
    quarter: Quarter | None = None
    reserve_category: ReserveCategory | None = None
    priority_order: int = 0
    total_pages: int
    current_page: int
    rating: int | None = None
    notes: str | None = None
    reread_on_paper: bool = False
    started_at: date | None = None
    completed_at: date | None = None
    created_at: datetime
    updated_at: datetime
    book: UserBookCatalogBrief
    quotes: list[BookQuoteRead] = Field(default_factory=list)


class ShelfCreateRequest(BaseModel):
    book_id: uuid.UUID
    status: ShelfStatus = ShelfStatus.want_to_read
    format: BookFormat = BookFormat.paper
    track: ReadingTrack | None = ReadingTrack.main
    quarter: Quarter | None = None
    reserve_category: ReserveCategory | None = None
    priority_order: int = Field(default=0, ge=0)
    total_pages: int | None = Field(default=None, gt=0, le=50000)
    current_page: int = Field(default=0, ge=0, le=50000)
    rating: int | None = Field(default=None, ge=1, le=5)
    notes: str | None = None
    reread_on_paper: bool = False
    started_at: date | None = None
    completed_at: date | None = None
    quotes: list[str] = Field(default_factory=list)


class ShelfUpdateRequest(BaseModel):
    status: ShelfStatus | None = None
    format: BookFormat | None = None
    track: ReadingTrack | None = None
    quarter: Quarter | None = None
    reserve_category: ReserveCategory | None = None
    priority_order: int | None = Field(default=None, ge=0)
    total_pages: int | None = Field(default=None, gt=0, le=50000)
    current_page: int | None = Field(default=None, ge=0, le=50000)
    rating: int | None = Field(default=None, ge=1, le=5)
    notes: str | None = None
    reread_on_paper: bool | None = None
    started_at: date | None = None
    completed_at: date | None = None


class BulkImportItem(BaseModel):
    title: str = Field(..., min_length=1, max_length=255)
    author: str | None = None
    genre: str | None = None
    status: ShelfStatus = ShelfStatus.want_to_read
    format: BookFormat = BookFormat.paper
    track: ReadingTrack | None = ReadingTrack.main
    quarter: Quarter | None = None
    reserve_category: ReserveCategory | None = None
    priority_order: int = Field(default=0, ge=0)
    total_pages: int = Field(default=200, gt=0, le=50000)
    current_page: int = Field(default=0, ge=0, le=50000)
    rating: int | None = Field(default=None, ge=1, le=5)
    notes: str | None = None
    quotes: list[str] = Field(default_factory=list)
    reread_on_paper: bool = False
    started_at: date | None = None
    completed_at: date | None = None


class BulkImportRequest(BaseModel):
    items: list[BulkImportItem] = Field(..., min_length=1, max_length=500)
    prefer_catalog_pages: bool = False


class BulkImportResponse(BaseModel):
    imported_count: int
    skipped_count: int
    items: list[UserBookRead]


class ReadingLogRead(BaseModel):
    id: uuid.UUID
    user_book_id: uuid.UUID
    book_id: uuid.UUID
    book_title: str
    log_date: date
    pages_read: int
    format: BookFormat
    duration_minutes: int | None = None
    created_at: datetime


class LogPagesRequest(BaseModel):
    pages_read: int = Field(..., gt=0, le=5000)
    format: BookFormat | None = None
    log_date: date | None = None
    duration_minutes: int | None = Field(default=None, gt=0, le=1440)


class DailyReadingPoint(BaseModel):
    date: date
    pages: int
    goal_reached: bool


class GenreBreakdownItem(BaseModel):
    genre: str
    book_count: int
    completed_count: int
    total_pages: int
    share_percent: int


class QuarterlyProgressItem(BaseModel):
    quarter: Quarter
    book_count: int
    completed_books: int
    read_pages: int
    total_pages: int
    percent: int


class AnalyticsSummaryResponse(BaseModel):
    completed_count: int
    completed_by_format: dict[str, int]
    total_pages_read: int
    logged_pages_last_14_days: int
    today_pages: int
    daily_goal: int
    current_streak: int
    avg_pages_per_day: float
    yearly_plan_read_pages: int
    yearly_plan_total_pages: int
    yearly_plan_book_count: int
    yearly_plan_percent: float
    last_14_days: list[DailyReadingPoint]
    genre_breakdown: list[GenreBreakdownItem]
    quarterly_progress: list[QuarterlyProgressItem]


class LogPagesResponse(BaseModel):
    user_book_id: uuid.UUID
    current_page: int
    total_pages: int
    today_pages: int
    daily_goal: int
    goal_reached: bool
    current_streak: int
    user_book: UserBookRead
    log: ReadingLogRead
    summary: AnalyticsSummaryResponse | None = None
