from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from app.models.catalog import BookDifficulty, VerificationStatus
from app.models.user_shelf import UserRole


class AdminBooksByStatus(BaseModel):
    verified: int = 0
    pending: int = 0
    rejected: int = 0


class AdminOverviewResponse(BaseModel):
    total_users: int
    active_sessions: int
    books_by_status: AdminBooksByStatus
    unresolved_errors_24h: int
    total_errors_24h: int


class AdminBookUpdateRequest(BaseModel):
    verification_status: VerificationStatus | None = None
    title: str | None = Field(default=None, min_length=1, max_length=255)
    author_names: list[str] | None = None
    genre_names: list[str] | None = None
    difficulty: BookDifficulty | None = None
    default_pages: int | None = Field(default=None, gt=0, le=20000)
    published_year: int | None = Field(default=None, ge=500, le=2100)
    language: str | None = Field(default=None, min_length=1, max_length=10)
    isbn_13: str | None = Field(default=None, max_length=13)
    description: str | None = None
    cover_url: str | None = None


class AdminUserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    full_name: str
    avatar_url: str | None = None
    role: UserRole
    is_active: bool
    daily_page_goal: int
    books_count: int = 0
    active_sessions_count: int = 0
    created_at: datetime
    last_login_at: datetime


class AdminUserUpdateRequest(BaseModel):
    role: UserRole | None = None
    is_active: bool | None = None


class AdminSessionRead(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID
    user_email: str
    user_full_name: str
    ip_address: str | None = None
    user_agent: str | None = None
    device_label: str | None = None
    created_at: datetime
    last_seen_at: datetime
    expires_at: datetime
    revoked_at: datetime | None = None
    is_current: bool = False


class AdminErrorLogRead(BaseModel):
    id: uuid.UUID
    request_id: str
    user_id: uuid.UUID | None = None
    user_email: str | None = None
    user_name: str | None = None
    method: str
    path: str
    query_params: str | None = None
    request_summary: dict[str, Any] | list[Any] | None = None
    status_code: int
    error_type: str
    message: str
    stack_trace: str | None = None
    ip_address: str | None = None
    user_agent: str | None = None
    duration_ms: int | None = None
    resolved: bool
    created_at: datetime


class AdminRequestLogRead(BaseModel):
    id: uuid.UUID
    request_id: str
    user_id: uuid.UUID | None = None
    user_email: str | None = None
    user_name: str | None = None
    method: str
    path: str
    query_params: str | None = None
    request_summary: dict[str, Any] | list[Any] | None = None
    status_code: int
    duration_ms: int
    ip_address: str | None = None
    user_agent: str | None = None
    created_at: datetime


class AdminErrorResolveRequest(BaseModel):
    resolved: bool = True


class AdminAuditLogRead(BaseModel):
    id: uuid.UUID
    admin_user_id: uuid.UUID | None = None
    admin_email: str | None = None
    admin_name: str | None = None
    action: str
    target_type: str
    target_id: str
    details: dict[str, Any] | None = None
    created_at: datetime
