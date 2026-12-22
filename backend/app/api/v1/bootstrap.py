from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import asc, desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.analytics import build_analytics_summary
from app.api.v1.shelves import _shelf_eager_options, serialize_user_book
from app.core.database import get_db
from app.core.security import get_current_user
from app.models.catalog import Book
from app.models.user_shelf import ReadingLog, User, UserBook
from app.schemas.user_shelf import (
    AnalyticsSummaryResponse,
    ReadingLogRead,
    UserBookRead,
    UserRead,
)

router = APIRouter(tags=["bootstrap"])


class BootstrapResponse(BaseModel):
    user: UserRead
    shelves: list[UserBookRead]
    logs: list[ReadingLogRead]
    summary: AnalyticsSummaryResponse


@router.get("/bootstrap", response_model=BootstrapResponse)
async def get_bootstrap(
    today: date | None = Query(
        default=None,
        description="Foydalanuvchining mahalliy sanasi (YYYY-MM-DD)",
    ),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> BootstrapResponse:
    """
    Single startup payload replacing the 4-request waterfall
    (/auth/me -> /shelves, /shelves/logs, /analytics/summary) using one DB session.
    """
    ref_today = today or date.today()

    # 1. Load user's shelves with eager-loaded book, authors, genres, and quotes
    user_books = (
        await db.execute(
            select(UserBook)
            .options(*_shelf_eager_options())
            .where(UserBook.user_id == current_user.id)
            .order_by(asc(UserBook.priority_order), desc(UserBook.created_at))
        )
    ).scalars().all()

    # 2. Load user's reading logs once (used for both logs list and analytics summary)
    log_rows = (
        await db.execute(
            select(ReadingLog, UserBook.book_id, Book.title)
            .join(UserBook, UserBook.id == ReadingLog.user_book_id)
            .join(Book, Book.id == UserBook.book_id)
            .where(ReadingLog.user_id == current_user.id)
            .order_by(asc(ReadingLog.log_date), asc(ReadingLog.created_at))
        )
    ).all()

    pages_by_date: dict[date, int] = {}
    logs_out: list[ReadingLogRead] = []
    for log, book_id, book_title in log_rows:
        pages_by_date[log.log_date] = pages_by_date.get(log.log_date, 0) + log.pages_read
        logs_out.append(
            ReadingLogRead(
                id=log.id,
                user_book_id=log.user_book_id,
                book_id=book_id,
                book_title=book_title,
                log_date=log.log_date,
                pages_read=log.pages_read,
                format=log.format,
                duration_minutes=log.duration_minutes,
                created_at=log.created_at,
            )
        )

    summary = build_analytics_summary(
        user_books=user_books,
        pages_by_date=pages_by_date,
        daily_goal=current_user.daily_page_goal,
        ref_today=ref_today,
    )

    return BootstrapResponse(
        user=UserRead.model_validate(current_user),
        shelves=[serialize_user_book(ub) for ub in user_books],
        logs=logs_out,
        summary=summary,
    )
