from __future__ import annotations

import re
import uuid
from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import asc, desc, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.v1.analytics import get_analytics_summary
from app.api.v1.books import _serialize_authors, _serialize_genres
from app.core.database import get_db
from app.core.normalize import normalize_text, slugify_uz
from app.core.security import get_current_user
from app.models.catalog import (
    Author,
    AuthorRole,
    Book,
    BookAuthor,
    BookDifficulty,
    BookGenre,
    CoverSource,
    Genre,
    VerificationStatus,
)
from app.models.user_shelf import (
    BookQuote,
    Quarter,
    ReadingLog,
    ShelfStatus,
    User,
    UserBook,
)
from app.schemas.user_shelf import (
    BookQuoteCreateRequest,
    BookQuoteRead,
    BulkImportRequest,
    BulkImportResponse,
    LogPagesRequest,
    LogPagesResponse,
    ReadingLogRead,
    ShelfCreateRequest,
    ShelfUpdateRequest,
    UserBookCatalogBrief,
    UserBookRead,
)

router = APIRouter(prefix="/shelves", tags=["shelves"])
quotes_router = APIRouter(prefix="/quotes", tags=["quotes"])


def _shelf_eager_options():
    return (
        selectinload(UserBook.book)
        .selectinload(Book.book_authors)
        .selectinload(BookAuthor.author),
        selectinload(UserBook.book)
        .selectinload(Book.book_genres)
        .selectinload(BookGenre.genre),
        selectinload(UserBook.quotes),
    )


def _clean_catalog_title(raw_title: str) -> str:
    return re.sub(r"\s*\(qayta mutolaa\)\s*$", "", raw_title, flags=re.IGNORECASE).strip()


def serialize_user_book(ub: UserBook) -> UserBookRead:
    sorted_quotes = sorted(ub.quotes, key=lambda q: q.created_at)
    return UserBookRead(
        id=ub.id,
        user_id=ub.user_id,
        book_id=ub.book_id,
        status=ub.status,
        format=ub.format,
        track=ub.track,
        quarter=ub.quarter,
        reserve_category=ub.reserve_category,
        priority_order=ub.priority_order,
        total_pages=ub.total_pages,
        current_page=ub.current_page,
        rating=ub.rating,
        notes=ub.notes,
        reread_on_paper=ub.reread_on_paper,
        started_at=ub.started_at,
        completed_at=ub.completed_at,
        created_at=ub.created_at,
        updated_at=ub.updated_at,
        book=UserBookCatalogBrief(
            id=ub.book.id,
            title=ub.book.title,
            authors=_serialize_authors(ub.book),
            genres=_serialize_genres(ub.book),
            default_pages=ub.book.default_pages,
            difficulty=ub.book.difficulty,
            cover_url=ub.book.cover_url,
            verification_status=ub.book.verification_status,
        ),
        quotes=[BookQuoteRead.model_validate(q) for q in sorted_quotes],
    )


async def compute_streak_and_today(
    db: AsyncSession,
    user_id: uuid.UUID,
    daily_goal: int,
    ref_date: date,
) -> tuple[int, int]:
    """
    Compute (today_pages, current_streak) from reading_logs grouped by log_date
    for the given user_id and reference date.
    """
    rows = (
        await db.execute(
            select(ReadingLog.log_date, func.sum(ReadingLog.pages_read))
            .where(ReadingLog.user_id == user_id)
            .group_by(ReadingLog.log_date)
        )
    ).all()
    pages_by_date: dict[date, int] = {row[0]: int(row[1] or 0) for row in rows}

    today_pages = pages_by_date.get(ref_date, 0)
    goal = max(1, daily_goal)
    cursor = ref_date if today_pages >= goal else ref_date - timedelta(days=1)

    streak = 0
    for _ in range(3650):
        if pages_by_date.get(cursor, 0) >= goal:
            streak += 1
            cursor -= timedelta(days=1)
        else:
            break

    return today_pages, streak


@router.get("", response_model=list[UserBookRead])
async def list_user_shelves(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[UserBookRead]:
    stmt = (
        select(UserBook)
        .options(*_shelf_eager_options())
        .where(UserBook.user_id == current_user.id)
        .order_by(asc(UserBook.priority_order), desc(UserBook.created_at))
    )
    items = (await db.execute(stmt)).scalars().all()
    return [serialize_user_book(item) for item in items]


@router.get("/logs", response_model=list[ReadingLogRead])
async def list_user_reading_logs(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[ReadingLogRead]:
    stmt = (
        select(ReadingLog, UserBook.book_id, Book.title)
        .join(UserBook, UserBook.id == ReadingLog.user_book_id)
        .join(Book, Book.id == UserBook.book_id)
        .where(ReadingLog.user_id == current_user.id)
        .order_by(asc(ReadingLog.log_date), asc(ReadingLog.created_at))
    )
    rows = (await db.execute(stmt)).all()
    return [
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
        for log, book_id, book_title in rows
    ]


@router.post("", response_model=UserBookRead, status_code=status.HTTP_201_CREATED)
async def add_to_shelf(
    payload: ShelfCreateRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> UserBookRead:
    book = (
        await db.execute(
            select(Book).where(Book.id == payload.book_id, Book.deleted_at.is_(None))
        )
    ).scalar_one_or_none()
    if book is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Katalogda bunday kitob topilmadi.",
        )

    existing = (
        await db.execute(
            select(UserBook.id).where(
                UserBook.user_id == current_user.id,
                UserBook.book_id == payload.book_id,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Bu kitob allaqachon shaxsiy javoningizda mavjud.",
        )

    today = date.today()
    total_pages = payload.total_pages or book.default_pages or 200
    if payload.status == ShelfStatus.completed:
        current_page = total_pages
    else:
        current_page = max(0, min(total_pages, payload.current_page))

    started_at = payload.started_at
    completed_at = payload.completed_at
    effective_quarter = payload.quarter
    if payload.status == ShelfStatus.reading:
        if started_at is None:
            started_at = today
        if effective_quarter is None:
            effective_quarter = Quarter.Q1
    if payload.status == ShelfStatus.completed and completed_at is None:
        completed_at = today

    user_book = UserBook(
        user_id=current_user.id,
        book_id=book.id,
        status=payload.status,
        format=payload.format,
        track=payload.track,
        quarter=effective_quarter,
        reserve_category=payload.reserve_category,
        priority_order=payload.priority_order,
        total_pages=total_pages,
        current_page=current_page,
        rating=payload.rating,
        notes=payload.notes.strip() if payload.notes else None,
        reread_on_paper=payload.reread_on_paper,
        started_at=started_at,
        completed_at=completed_at,
    )
    db.add(user_book)
    await db.flush()

    for raw_quote in payload.quotes:
        cleaned_quote = raw_quote.strip()
        if cleaned_quote:
            db.add(BookQuote(user_book_id=user_book.id, content=cleaned_quote))

    await db.execute(
        update(Book)
        .where(Book.id == book.id)
        .values(readers_count=Book.readers_count + 1)
    )
    await db.commit()

    refreshed = (
        await db.execute(
            select(UserBook)
            .options(*_shelf_eager_options())
            .where(UserBook.id == user_book.id, UserBook.user_id == current_user.id)
        )
    ).scalar_one()
    return serialize_user_book(refreshed)


@router.post("/bulk-import", response_model=BulkImportResponse, status_code=status.HTTP_201_CREATED)
async def bulk_import_shelves(
    payload: BulkImportRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> BulkImportResponse:
    # Load existing global books keyed by normalized_title
    all_books = (
        await db.execute(select(Book).where(Book.deleted_at.is_(None)))
    ).scalars().all()
    book_by_norm: dict[str, Book] = {b.normalized_title: b for b in all_books}

    # Load user's existing shelf book_ids to avoid duplicates cleanly
    existing_book_ids: set[uuid.UUID] = set(
        (
            await db.execute(
                select(UserBook.book_id).where(UserBook.user_id == current_user.id)
            )
        )
        .scalars()
        .all()
    )

    author_cache: dict[str, Author] = {}
    genre_cache: dict[str, Genre] = {}
    created_user_book_ids: list[uuid.UUID] = []
    skipped_count = 0
    today = date.today()

    sorted_items = sorted(
        payload.items,
        key=lambda it: 1 if _clean_catalog_title(it.title) != it.title.strip() else 0,
    )

    for item in sorted_items:
        norm_raw = normalize_text(item.title)
        clean_title = _clean_catalog_title(item.title)
        norm_clean = normalize_text(clean_title)
        if not norm_clean:
            skipped_count += 1
            continue

        book = book_by_norm.get(norm_raw) or book_by_norm.get(norm_clean)
        if book is None:
            # Create missing global catalog entry gracefully for custom imports
            book = Book(
                id=uuid.uuid4(),
                title=clean_title or item.title.strip(),
                normalized_title=norm_clean,
                default_pages=item.total_pages,
                language="uz",
                difficulty=BookDifficulty.medium,
                description=item.notes.strip() if item.notes else None,
                cover_url=None,
                cover_source=CoverSource.none,
                verification_status=VerificationStatus.pending,
                readers_count=0,
                created_by_user_id=current_user.id,
            )
            db.add(book)
            await db.flush()
            book_by_norm[norm_clean] = book

            if item.author:
                for idx, raw_author in enumerate(item.author.split(",")):
                    author_name = raw_author.strip()
                    norm_author = normalize_text(author_name)
                    if not norm_author:
                        continue
                    author_obj = author_cache.get(norm_author)
                    if author_obj is None:
                        author_obj = (
                            await db.execute(
                                select(Author).where(Author.normalized_name == norm_author)
                            )
                        ).scalar_one_or_none()
                        if author_obj is None:
                            author_obj = Author(name=author_name, normalized_name=norm_author)
                            db.add(author_obj)
                            await db.flush()
                        author_cache[norm_author] = author_obj
                    role = AuthorRole.author if idx == 0 else AuthorRole.co_author
                    db.add(BookAuthor(book_id=book.id, author_id=author_obj.id, role=role))

            if item.genre:
                slug = slugify_uz(item.genre)
                genre_obj = genre_cache.get(slug)
                if genre_obj is None:
                    genre_obj = (
                        await db.execute(select(Genre).where(Genre.slug == slug))
                    ).scalar_one_or_none()
                    if genre_obj is None:
                        genre_obj = Genre(
                            slug=slug,
                            name_uz=item.genre.strip(),
                            name_en=item.genre.strip(),
                        )
                        db.add(genre_obj)
                        await db.flush()
                    genre_cache[slug] = genre_obj
                db.add(BookGenre(book_id=book.id, genre_id=genre_obj.id, is_primary=True))

        if book.id in existing_book_ids:
            skipped_count += 1
            continue

        resolved_pages = (
            book.default_pages
            if payload.prefer_catalog_pages and book.default_pages and book.default_pages > 0
            else item.total_pages
        )
        total_pages = max(1, resolved_pages)
        current_page = (
            total_pages
            if item.status == ShelfStatus.completed
            else max(0, min(total_pages, item.current_page))
        )
        started_at = item.started_at
        completed_at = item.completed_at
        effective_quarter = item.quarter
        if item.status == ShelfStatus.reading:
            if started_at is None:
                started_at = today
            if effective_quarter is None:
                effective_quarter = Quarter.Q1
        if item.status == ShelfStatus.completed and completed_at is None:
            completed_at = today

        ub = UserBook(
            user_id=current_user.id,
            book_id=book.id,
            status=item.status,
            format=item.format,
            track=item.track,
            quarter=effective_quarter,
            reserve_category=item.reserve_category,
            priority_order=item.priority_order,
            total_pages=total_pages,
            current_page=current_page,
            rating=item.rating,
            notes=item.notes.strip() if item.notes else None,
            reread_on_paper=item.reread_on_paper,
            started_at=started_at,
            completed_at=completed_at,
        )
        db.add(ub)
        await db.flush()

        for raw_quote in item.quotes:
            cleaned_q = raw_quote.strip()
            if cleaned_q:
                db.add(BookQuote(user_book_id=ub.id, content=cleaned_q))

        await db.execute(
            update(Book)
            .where(Book.id == book.id)
            .values(readers_count=Book.readers_count + 1)
        )
        existing_book_ids.add(book.id)
        created_user_book_ids.append(ub.id)

    await db.commit()

    imported_items: list[UserBookRead] = []
    if created_user_book_ids:
        rows = (
            await db.execute(
                select(UserBook)
                .options(*_shelf_eager_options())
                .where(
                    UserBook.user_id == current_user.id,
                    UserBook.id.in_(created_user_book_ids),
                )
                .order_by(asc(UserBook.priority_order), desc(UserBook.created_at))
            )
        ).scalars().all()
        imported_items = [serialize_user_book(r) for r in rows]

    return BulkImportResponse(
        imported_count=len(created_user_book_ids),
        skipped_count=skipped_count,
        items=imported_items,
    )


@router.patch("/{user_book_id}", response_model=UserBookRead)
async def update_shelf_book(
    user_book_id: uuid.UUID,
    payload: ShelfUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> UserBookRead:
    user_book = (
        await db.execute(
            select(UserBook)
            .options(*_shelf_eager_options())
            .where(UserBook.id == user_book_id, UserBook.user_id == current_user.id)
        )
    ).scalar_one_or_none()
    if user_book is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Javoningizda bunday kitob topilmadi.",
        )

    fields_set = payload.model_fields_set
    previous_status = user_book.status

    if "status" in fields_set and payload.status is not None:
        user_book.status = payload.status
    if "format" in fields_set and payload.format is not None:
        user_book.format = payload.format
    if "track" in fields_set:
        user_book.track = payload.track
    if "quarter" in fields_set:
        user_book.quarter = payload.quarter
    if "reserve_category" in fields_set:
        user_book.reserve_category = payload.reserve_category
    if "priority_order" in fields_set and payload.priority_order is not None:
        user_book.priority_order = payload.priority_order
    if "total_pages" in fields_set and payload.total_pages is not None:
        user_book.total_pages = payload.total_pages
    if "current_page" in fields_set and payload.current_page is not None:
        user_book.current_page = payload.current_page
    if "rating" in fields_set:
        user_book.rating = payload.rating
    if "notes" in fields_set:
        user_book.notes = payload.notes.strip() if payload.notes else None
    if "reread_on_paper" in fields_set and payload.reread_on_paper is not None:
        user_book.reread_on_paper = payload.reread_on_paper
    if "started_at" in fields_set:
        user_book.started_at = payload.started_at
    if "completed_at" in fields_set:
        user_book.completed_at = payload.completed_at

    today = date.today()
    if user_book.status == ShelfStatus.reading:
        if user_book.started_at is None and "started_at" not in fields_set:
            user_book.started_at = today
        if user_book.quarter is None and "quarter" not in fields_set:
            user_book.quarter = Quarter.Q1
        if previous_status == ShelfStatus.completed and "completed_at" not in fields_set:
            user_book.completed_at = None
    elif user_book.status == ShelfStatus.completed:
        if user_book.completed_at is None and "completed_at" not in fields_set:
            user_book.completed_at = today
        if "current_page" not in fields_set:
            user_book.current_page = user_book.total_pages

    # Always satisfy PostgreSQL CHECK (current_page >= 0 AND current_page <= total_pages)
    user_book.current_page = max(0, min(user_book.total_pages, user_book.current_page))

    await db.commit()

    refreshed = (
        await db.execute(
            select(UserBook)
            .options(*_shelf_eager_options())
            .where(UserBook.id == user_book.id, UserBook.user_id == current_user.id)
        )
    ).scalar_one()
    return serialize_user_book(refreshed)


@router.delete("/{user_book_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_shelf_book(
    user_book_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    user_book = (
        await db.execute(
            select(UserBook).where(
                UserBook.id == user_book_id,
                UserBook.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if user_book is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Javoningizda bunday kitob topilmadi.",
        )

    book_id = user_book.book_id
    await db.delete(user_book)
    await db.execute(
        update(Book)
        .where(Book.id == book_id)
        .values(readers_count=func.greatest(0, Book.readers_count - 1))
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{user_book_id}/log-pages", response_model=LogPagesResponse)
async def log_pages(
    user_book_id: uuid.UUID,
    payload: LogPagesRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> LogPagesResponse:
    user_book = (
        await db.execute(
            select(UserBook)
            .options(*_shelf_eager_options())
            .where(UserBook.id == user_book_id, UserBook.user_id == current_user.id)
        )
    ).scalar_one_or_none()
    if user_book is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Javoningizda bunday kitob topilmadi.",
        )

    effective_date = payload.log_date or date.today()
    effective_format = payload.format or user_book.format

    log_entry = ReadingLog(
        user_id=current_user.id,
        user_book_id=user_book.id,
        log_date=effective_date,
        pages_read=payload.pages_read,
        format=effective_format,
        duration_minutes=payload.duration_minutes,
    )
    db.add(log_entry)

    update_values: dict[str, object] = {
        "current_page": func.least(
            UserBook.total_pages, UserBook.current_page + payload.pages_read
        )
    }
    if user_book.started_at is None:
        update_values["started_at"] = effective_date

    await db.execute(
        update(UserBook)
        .where(UserBook.id == user_book.id, UserBook.user_id == current_user.id)
        .values(**update_values)
    )
    await db.flush()

    today_pages, current_streak = await compute_streak_and_today(
        db=db,
        user_id=current_user.id,
        daily_goal=current_user.daily_page_goal,
        ref_date=effective_date,
    )
    await db.commit()

    refreshed = (
        await db.execute(
            select(UserBook)
            .options(*_shelf_eager_options())
            .where(UserBook.id == user_book.id, UserBook.user_id == current_user.id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()

    summary = await get_analytics_summary(
        today=effective_date,
        current_user=current_user,
        db=db,
    )

    return LogPagesResponse(
        user_book_id=refreshed.id,
        current_page=refreshed.current_page,
        total_pages=refreshed.total_pages,
        today_pages=today_pages,
        daily_goal=current_user.daily_page_goal,
        goal_reached=today_pages >= current_user.daily_page_goal,
        current_streak=current_streak,
        user_book=serialize_user_book(refreshed),
        log=ReadingLogRead(
            id=log_entry.id,
            user_book_id=log_entry.user_book_id,
            book_id=refreshed.book_id,
            book_title=refreshed.book.title,
            log_date=log_entry.log_date,
            pages_read=log_entry.pages_read,
            format=log_entry.format,
            duration_minutes=log_entry.duration_minutes,
            created_at=log_entry.created_at,
        ),
        summary=summary,
    )


_QUOTE_APOSTROPHE_RE = re.compile(r"[‘’ʼ`´ʻ]")


def _normalize_quote_for_dedup(raw: str) -> str:
    s = _QUOTE_APOSTROPHE_RE.sub("'", (raw or "").strip())
    for left, right in (("«", "»"), ("“", "”"), ('"', '"'), ("'", "'")):
        if len(s) >= 2 and s.startswith(left) and s.endswith(right):
            s = s[1:-1].strip()
    return " ".join(s.split()).casefold()


@router.post(
    "/{user_book_id}/quotes",
    response_model=BookQuoteRead,
    status_code=status.HTTP_201_CREATED,
)
async def add_quote(
    user_book_id: uuid.UUID,
    payload: BookQuoteCreateRequest,
    response: Response,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> BookQuoteRead:
    user_book = (
        await db.execute(
            select(UserBook.id).where(
                UserBook.id == user_book_id,
                UserBook.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if user_book is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Javoningizda bunday kitob topilmadi.",
        )

    cleaned = payload.content.strip()
    if not cleaned:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Iqtibos matni bo'sh bo'lishi mumkin emas.",
        )

    target_norm = _normalize_quote_for_dedup(cleaned)
    existing_quotes = (
        await db.execute(
            select(BookQuote)
            .where(BookQuote.user_book_id == user_book_id)
            .order_by(asc(BookQuote.created_at))
        )
    ).scalars().all()
    for existing in existing_quotes:
        if _normalize_quote_for_dedup(existing.content) == target_norm:
            response.status_code = status.HTTP_200_OK
            return BookQuoteRead(
                id=existing.id,
                user_book_id=existing.user_book_id,
                content=existing.content,
                page_number=existing.page_number,
                created_at=existing.created_at,
                already_exists=True,
            )

    quote = BookQuote(
        user_book_id=user_book_id,
        content=cleaned,
        page_number=payload.page_number,
    )
    db.add(quote)
    await db.commit()
    await db.refresh(quote)
    response.status_code = status.HTTP_201_CREATED
    return BookQuoteRead(
        id=quote.id,
        user_book_id=quote.user_book_id,
        content=quote.content,
        page_number=quote.page_number,
        created_at=quote.created_at,
        already_exists=False,
    )


@quotes_router.delete("/{quote_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_quote(
    quote_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    quote = (
        await db.execute(
            select(BookQuote)
            .join(UserBook, UserBook.id == BookQuote.user_book_id)
            .where(BookQuote.id == quote_id, UserBook.user_id == current_user.id)
        )
    ).scalar_one_or_none()
    if quote is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Iqtibos topilmadi.",
        )

    await db.delete(quote)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
