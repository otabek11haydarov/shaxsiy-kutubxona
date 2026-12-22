from __future__ import annotations

from collections.abc import Sequence
from datetime import date, timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.security import get_current_user
from app.models.catalog import Book, BookGenre
from app.models.user_shelf import (
    BookFormat,
    Quarter,
    ReadingLog,
    ShelfStatus,
    User,
    UserBook,
)
from app.schemas.user_shelf import (
    AnalyticsSummaryResponse,
    DailyReadingPoint,
    GenreBreakdownItem,
    QuarterlyProgressItem,
)

router = APIRouter(prefix="/analytics", tags=["analytics"])


def compute_streak_from_map(
    pages_by_date: dict[date, int],
    daily_goal: int,
    ref_today: date,
) -> tuple[int, int]:
    today_pages = pages_by_date.get(ref_today, 0)
    goal = max(1, daily_goal)
    cursor = ref_today if today_pages >= goal else ref_today - timedelta(days=1)

    streak = 0
    for _ in range(3650):
        if pages_by_date.get(cursor, 0) >= goal:
            streak += 1
            cursor -= timedelta(days=1)
        else:
            break
    return today_pages, streak


def build_analytics_summary(
    user_books: Sequence[UserBook],
    pages_by_date: dict[date, int],
    daily_goal: int,
    ref_today: date,
) -> AnalyticsSummaryResponse:
    """Pure computation shared by /api/v1/analytics/summary and /api/v1/bootstrap."""
    completed_books = [ub for ub in user_books if ub.status == ShelfStatus.completed]
    reading_books = [ub for ub in user_books if ub.status == ShelfStatus.reading]

    completed_by_format = {
        BookFormat.paper.value: sum(1 for b in completed_books if b.format == BookFormat.paper),
        BookFormat.audio.value: sum(1 for b in completed_books if b.format == BookFormat.audio),
        BookFormat.ebook.value: sum(1 for b in completed_books if b.format == BookFormat.ebook),
    }

    total_pages_read = sum(b.total_pages for b in completed_books) + sum(
        b.current_page for b in reading_books
    )

    today_pages, current_streak = compute_streak_from_map(pages_by_date, daily_goal, ref_today)

    last_14_days: list[DailyReadingPoint] = []
    logged_pages_last_14_days = 0
    for offset in range(13, -1, -1):
        day = ref_today - timedelta(days=offset)
        pages = pages_by_date.get(day, 0)
        logged_pages_last_14_days += pages
        last_14_days.append(
            DailyReadingPoint(
                date=day,
                pages=pages,
                goal_reached=pages >= daily_goal,
            )
        )

    avg_pages_per_day = round(logged_pages_last_14_days / 14.0, 1)

    # Genre breakdown across user's shelf
    genre_stats: dict[str, dict[str, int]] = {}
    for ub in user_books:
        primary_genre = "Boshqa"
        if ub.book and ub.book.book_genres:
            sorted_bg = sorted(
                ub.book.book_genres,
                key=lambda bg: (not bg.is_primary, bg.genre.name_uz if bg.genre else ""),
            )
            if sorted_bg and sorted_bg[0].genre:
                primary_genre = sorted_bg[0].genre.name_uz

        bucket = genre_stats.setdefault(
            primary_genre, {"book_count": 0, "completed_count": 0, "total_pages": 0}
        )
        bucket["book_count"] += 1
        if ub.status == ShelfStatus.completed:
            bucket["completed_count"] += 1
        bucket["total_pages"] += ub.total_pages

    total_books_denom = max(1, len(user_books))
    genre_breakdown = [
        GenreBreakdownItem(
            genre=genre_name,
            book_count=info["book_count"],
            completed_count=info["completed_count"],
            total_pages=info["total_pages"],
            share_percent=round((info["book_count"] / total_books_denom) * 100),
        )
        for genre_name, info in sorted(
            genre_stats.items(),
            key=lambda kv: (-kv[1]["book_count"], kv[0]),
        )
    ]

    # Quarterly progress (Q1-Q4)
    quarterly_progress: list[QuarterlyProgressItem] = []

    for q in (Quarter.Q1, Quarter.Q2, Quarter.Q3, Quarter.Q4):
        q_books = [ub for ub in user_books if ub.quarter == q]
        q_total_pages = sum(b.total_pages for b in q_books)
        q_read_pages = sum(
            b.total_pages if b.status == ShelfStatus.completed else b.current_page
            for b in q_books
        )
        q_done = sum(1 for b in q_books if b.status == ShelfStatus.completed)
        q_pct = round((q_read_pages / q_total_pages) * 100) if q_total_pages > 0 else 0

        quarterly_progress.append(
            QuarterlyProgressItem(
                quarter=q,
                book_count=len(q_books),
                completed_books=q_done,
                read_pages=q_read_pages,
                total_pages=q_total_pages,
                percent=q_pct,
            )
        )

    # Yearly plan includes all Q1-Q4 books plus any active reading book (even if quarter is unset)
    yearly_books = [
        ub
        for ub in user_books
        if ub.quarter is not None or ub.status == ShelfStatus.reading
    ]
    yearly_plan_book_count = len(yearly_books)
    yearly_plan_total_pages = sum(b.total_pages for b in yearly_books)
    yearly_plan_read_pages = sum(
        b.total_pages if b.status == ShelfStatus.completed else b.current_page
        for b in yearly_books
    )

    yearly_plan_percent = (
        round((yearly_plan_read_pages / yearly_plan_total_pages) * 100, 1)
        if yearly_plan_total_pages > 0
        else 0.0
    )

    return AnalyticsSummaryResponse(
        completed_count=len(completed_books),
        completed_by_format=completed_by_format,
        total_pages_read=total_pages_read,
        logged_pages_last_14_days=logged_pages_last_14_days,
        today_pages=today_pages,
        daily_goal=daily_goal,
        current_streak=current_streak,
        avg_pages_per_day=avg_pages_per_day,
        yearly_plan_read_pages=yearly_plan_read_pages,
        yearly_plan_total_pages=yearly_plan_total_pages,
        yearly_plan_book_count=yearly_plan_book_count,
        yearly_plan_percent=yearly_plan_percent,
        last_14_days=last_14_days,
        genre_breakdown=genre_breakdown,
        quarterly_progress=quarterly_progress,
    )


@router.get("/summary", response_model=AnalyticsSummaryResponse)
async def get_analytics_summary(
    today: date | None = Query(
        default=None,
        description="Foydalanuvchining mahalliy sanasi (YYYY-MM-DD)",
    ),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> AnalyticsSummaryResponse:
    ref_today = today or date.today()

    user_books = (
        await db.execute(
            select(UserBook)
            .options(
                selectinload(UserBook.book)
                .selectinload(Book.book_genres)
                .selectinload(BookGenre.genre)
            )
            .where(UserBook.user_id == current_user.id)
        )
    ).scalars().all()

    log_rows = (
        await db.execute(
            select(ReadingLog.log_date, func.sum(ReadingLog.pages_read))
            .where(ReadingLog.user_id == current_user.id)
            .group_by(ReadingLog.log_date)
        )
    ).all()
    pages_by_date: dict[date, int] = {r[0]: int(r[1] or 0) for r in log_rows}

    return build_analytics_summary(
        user_books=user_books,
        pages_by_date=pages_by_date,
        daily_goal=current_user.daily_page_goal,
        ref_today=ref_today,
    )
