from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class ReelGenerateResponse(BaseModel):
    job_id: uuid.UUID
    status: str


class ReelUploadResponse(BaseModel):
    job_id: uuid.UUID
    status: str
    video_url: str


class ReelJobRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    job_id: uuid.UUID
    user_id: uuid.UUID | None = None
    book_title: str
    author: str
    quote: str
    caption: str | None = None
    status: str
    video_url: str | None = None
    ig_media_id: str | None = None
    tg_message_id: str | None = None
    tg_published_at: datetime | None = None
    hook_text: str | None = None
    hook_duration_ms: int = 2500
    thumb_offset_ms: int = 0
    error_message: str | None = None
    created_at: datetime
    updated_at: datetime


class ReelPublishRequest(BaseModel):
    caption: str | None = Field(default=None, max_length=2200)
    quote: str | None = Field(default=None, max_length=1500)
    book_title: str | None = Field(default=None, max_length=255)
    author: str | None = Field(default=None, max_length=255)
    thumb_offset_ms: int | None = Field(default=None)


class ReelPublishResponse(BaseModel):
    status: str
    ig_media_id: str


class ReelTelegramPublishResponse(BaseModel):
    status: str
    tg_message_id: str
