from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.normalize import slugify_uz

VALID_GENRE_SLUGS: tuple[str, ...] = (
    "badiiy-adabiyot",
    "biznes-va-iqtisod",
    "boshqa",
    "data-va-sport",
    "diniy-marifiy",
    "diniy-tarixiy",
    "falsafa",
    "geopolitika",
    "ilmiy-fantastika",
    "jahon-adabiyoti",
    "ozbek-adabiyoti",
    "psixologik-triller",
    "shaxsiy-rivojlanish",
    "siyosat",
    "siyosat-va-media",
    "siyosiy-falsafa",
    "tarix",
    "tarix-va-siyosat",
)

_GENRE_SLUG_SET = frozenset(VALID_GENRE_SLUGS)


class AiPlannedBook(BaseModel):
    title: str
    author: str
    genre_slug: str = Field(
        default="boshqa",
        description=(
            "Catalog genre slug matching one of: " + ", ".join(VALID_GENRE_SLUGS)
        ),
    )
    estimated_pages: int
    difficulty: Literal["easy", "medium", "heavy"] = "medium"
    is_ai_addition: bool = False
    reason: str

    @field_validator("genre_slug", mode="before")
    @classmethod
    def normalize_genre_slug(cls, value: Any) -> str:
        raw = str(value or "").strip()
        slug = slugify_uz(raw)
        if slug in _GENRE_SLUG_SET:
            return slug
        return "boshqa"

    @field_validator("title", "author", mode="before")
    @classmethod
    def strip_short_text(cls, value: Any) -> str:
        cleaned = str(value or "").strip()
        if not cleaned:
            raise ValueError("Field cannot be empty")
        return cleaned[:255]

    @field_validator("reason", mode="before")
    @classmethod
    def strip_reason(cls, value: Any) -> str:
        cleaned = str(value or "").strip()
        if not cleaned:
            raise ValueError("reason cannot be empty")
        return cleaned[:500]

    @field_validator("estimated_pages")
    @classmethod
    def validate_estimated_pages(cls, value: int) -> int:
        if value < 1:
            raise ValueError("estimated_pages must be >= 1")
        return min(value, 10000)


class AiQuartersPlan(BaseModel):
    Q1: list[AiPlannedBook] = Field(default_factory=list)
    Q2: list[AiPlannedBook] = Field(default_factory=list)
    Q3: list[AiPlannedBook] = Field(default_factory=list)
    Q4: list[AiPlannedBook] = Field(default_factory=list)


class AiReservePlan(BaseModel):
    year2: list[AiPlannedBook] = Field(default_factory=list)
    paper_reread: list[AiPlannedBook] = Field(default_factory=list)
    free_time: list[AiPlannedBook] = Field(default_factory=list)


class AiGeneratedPlan(BaseModel):
    overview: str
    yearly_page_budget: int
    quarters: AiQuartersPlan
    reserve: AiReservePlan
    strategy_notes: list[str] = Field(default_factory=list)

    @field_validator("overview", mode="before")
    @classmethod
    def validate_overview(cls, value: Any) -> str:
        cleaned = str(value or "").strip()
        if not cleaned:
            raise ValueError("overview cannot be empty")
        return cleaned[:1200]

    @field_validator("yearly_page_budget")
    @classmethod
    def validate_yearly_page_budget(cls, value: int) -> int:
        if value < 1:
            raise ValueError("yearly_page_budget must be >= 1")
        return value

    @field_validator("strategy_notes", mode="before")
    @classmethod
    def validate_strategy_notes(cls, value: Any) -> list[str]:
        if not isinstance(value, list):
            return []
        out: list[str] = []
        for item in value:
            cleaned = str(item or "").strip()
            if cleaned:
                out.append(cleaned[:400])
            if len(out) >= 6:
                break
        return out


class AiPlanGenerateRequest(BaseModel):
    occupation: str = Field(..., min_length=1, max_length=300)
    interests: list[str] = Field(default_factory=list, max_length=30)
    daily_page_goal: int = Field(default=20, ge=5, le=500)
    book_languages: list[Literal["uz", "ru", "en"]] = Field(default_factory=lambda: ["uz"])
    extra_completed_books: list[str] = Field(default_factory=list, max_length=200)
    wishlist_books: list[str] = Field(default_factory=list, max_length=200)
    allow_ai_additions: bool = True
    language: Literal["uz", "en"] = "uz"

    @field_validator("occupation", mode="before")
    @classmethod
    def clean_occupation(cls, value: Any) -> str:
        return str(value or "").strip()

    @field_validator("interests", "extra_completed_books", "wishlist_books", mode="before")
    @classmethod
    def clean_string_list(cls, value: Any) -> list[str]:
        if not isinstance(value, list):
            return []
        cleaned: list[str] = []
        seen: set[str] = set()
        for item in value:
            s = str(item or "").strip()
            if s and s.lower() not in seen:
                seen.add(s.lower())
                cleaned.append(s[:255])
        return cleaned


class AiPlanQuotaResponse(BaseModel):
    daily_limit: int
    used_today: int
    remaining_today: int
    is_unlimited: bool


class AiPlanGenerateResponse(BaseModel):
    plan_id: uuid.UUID
    plan: AiGeneratedPlan
    model_used: str
    remaining_today: int
    is_unlimited: bool
    created_at: datetime


class AiPlanHistoryItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    language: str
    profile_input: dict[str, Any]
    plan: AiGeneratedPlan
    model_used: str
    applied_at: datetime | None = None
    created_at: datetime


class AiPlanApplyRequest(BaseModel):
    mode: Literal["merge", "replace_plan"] = "merge"
    excluded_titles: list[str] = Field(default_factory=list, max_length=300)


class AiPlanApplyResponse(BaseModel):
    applied_count: int
    skipped_count: int
    created_catalog_books: int
