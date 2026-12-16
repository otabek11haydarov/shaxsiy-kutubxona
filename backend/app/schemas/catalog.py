from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.catalog import (
    AuthorRole,
    BookDifficulty,
    CoverSource,
    VerificationStatus,
)


class BookAuthorBrief(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    role: AuthorRole = AuthorRole.author


class BookGenreBrief(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    slug: str
    name_uz: str
    name_en: str | None = None
    is_primary: bool = False


class AuthorRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    normalized_name: str
    country: str | None = None
    bio: str | None = None
    created_at: datetime


class GenreRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    slug: str
    name_uz: str
    name_en: str
    parent_id: uuid.UUID | None = None
    children: list[GenreRead] = Field(default_factory=list)


class BookRead(BaseModel):
    id: uuid.UUID
    title: str
    authors: list[BookAuthorBrief] = Field(default_factory=list)
    genres: list[BookGenreBrief] = Field(default_factory=list)
    isbn_13: str | None = None
    google_books_id: str | None = None
    default_pages: int | None = None
    language: str = "uz"
    published_year: int | None = None
    difficulty: BookDifficulty = BookDifficulty.medium
    description: str | None = None
    cover_url: str | None = None
    cover_source: CoverSource = CoverSource.none
    verification_status: VerificationStatus = VerificationStatus.pending
    readers_count: int = 0
    created_at: datetime
    updated_at: datetime


class BookSearchMatch(BaseModel):
    id: uuid.UUID
    title: str
    authors: list[BookAuthorBrief] = Field(default_factory=list)
    genres: list[BookGenreBrief] = Field(default_factory=list)
    default_pages: int | None = None
    difficulty: BookDifficulty = BookDifficulty.medium
    cover_url: str | None = None
    verification_status: VerificationStatus = VerificationStatus.pending
    readers_count: int = 0
    similarity: float = 1.0


class ExternalBookCandidate(BaseModel):
    title: str
    authors: list[str] = Field(default_factory=list)
    isbn_13: str | None = None
    google_books_id: str | None = None
    pages: int | None = None
    published_year: int | None = None
    cover_url: str | None = None
    source: Literal["google_books", "open_library"]


class BookSearchResponse(BaseModel):
    local_matches: list[BookSearchMatch] = Field(default_factory=list)
    external_candidates: list[ExternalBookCandidate] = Field(default_factory=list)


class PaginatedBooksResponse(BaseModel):
    items: list[BookRead]
    total: int
    page: int
    page_size: int


class AuthorInput(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    role: AuthorRole = AuthorRole.author


class BookCreateRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=255)
    authors: list[AuthorInput] = Field(default_factory=list)
    author_names: list[str] = Field(default_factory=list)
    genre_slugs: list[str] = Field(default_factory=list)
    default_pages: int | None = Field(default=None, gt=0, le=20000)
    language: str = Field(default="uz", min_length=2, max_length=10)
    published_year: int | None = Field(default=None, ge=-3000, le=2100)
    difficulty: BookDifficulty = BookDifficulty.medium
    description: str | None = None
    isbn_13: str | None = Field(default=None, max_length=13)
    google_books_id: str | None = Field(default=None, max_length=64)
    external_source: Literal["google_books", "open_library"] | None = None
    external_cover_url: str | None = None
    force_create: bool = False


class DuplicateConflictResponse(BaseModel):
    message: str
    duplicates: list[BookSearchMatch]


class HealthResponse(BaseModel):
    status: str
    database: str
