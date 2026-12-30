from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator


class AiChatQuotaResponse(BaseModel):
    daily_limit: int
    used_today: int
    remaining_today: int
    is_unlimited: bool


class AiChatBookBrief(BaseModel):
    id: uuid.UUID
    title: str
    author: str
    cover_url: str | None = None
    shelf_status: str | None = None
    current_page: int | None = None
    total_pages: int | None = None


class AiChatSessionCreateRequest(BaseModel):
    book_id: uuid.UUID | None = None
    title: str | None = Field(default=None, max_length=200)
    language: Literal["uz", "en"] = "uz"

    @field_validator("title")
    @classmethod
    def clean_title(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned[:200] if cleaned else None


class AiChatSessionResponse(BaseModel):
    id: uuid.UUID
    book_id: uuid.UUID | None = None
    title: str
    language: str
    book: AiChatBookBrief | None = None
    created_at: datetime
    updated_at: datetime


class AiChatMessageResponse(BaseModel):
    id: uuid.UUID
    session_id: uuid.UUID
    role: Literal["user", "assistant"]
    content: str
    model_used: str | None = None
    created_at: datetime


class AiChatSendMessageRequest(BaseModel):
    content: str = Field(..., min_length=1, max_length=4000)
    language: Literal["uz", "en"] = "uz"

    @field_validator("content")
    @classmethod
    def clean_content(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Xabar matni bo'sh bo'lishi mumkin emas.")
        return cleaned
