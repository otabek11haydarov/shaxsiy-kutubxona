from __future__ import annotations

import enum
import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Integer, String, Text, desc, func, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class ReelJobStatus(str, enum.Enum):
    queued = "queued"
    rendering = "rendering"
    ready = "ready"
    publishing = "publishing"
    published = "published"
    failed = "failed"


class ReelJob(Base):
    __tablename__ = "reels_jobs"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued','rendering','ready','publishing','published','failed')",
            name="ck_reels_jobs_status",
        ),
        Index("idx_reels_jobs_created_at", desc("created_at")),
        Index("idx_reels_jobs_user_id", "user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
    )
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    book_title: Mapped[str] = mapped_column(String(255), nullable=False)
    author: Mapped[str] = mapped_column(String(255), nullable=False)
    quote: Mapped[str] = mapped_column(Text, nullable=False)
    caption: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(
        String(24),
        nullable=False,
        default=ReelJobStatus.queued.value,
        server_default=text("'queued'"),
    )
    video_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    ig_media_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    tg_message_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    tg_published_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    comment_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    ig_comment_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    tg_comment_message_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    hook_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    hook_duration_ms: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=2500,
        server_default=text("2500"),
    )
    thumb_offset_ms: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )
