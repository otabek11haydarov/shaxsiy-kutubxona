from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import desc, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.config import get_settings
from app.core.database import get_db
from app.core.normalize import normalize_text
from app.core.security import get_current_user, is_admin_user
from app.models.ai_plan import AiReadingPlan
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
    BookFormat,
    Quarter,
    ReadingTrack,
    ReserveCategory,
    ShelfStatus,
    User,
    UserBook,
)
from app.schemas.ai_plan import (
    AiGeneratedPlan,
    AiPlanApplyRequest,
    AiPlanApplyResponse,
    AiPlanGenerateRequest,
    AiPlanGenerateResponse,
    AiPlanHistoryItem,
    AiPlanQuotaResponse,
    AiPlannedBook,
)
from app.services.ai_planner import (
    AiServiceUnavailableError,
    AiUpstreamOverloadedError,
    generate_reading_plan,
)
from app.services.cover_lookup import lookup_external_books
from app.services.storage import mirror_external_cover

router = APIRouter(prefix="/ai/reading-plan", tags=["ai-planner"])


async def _compute_user_quota(db: AsyncSession, current_user: User) -> AiPlanQuotaResponse:
    settings = get_settings()
    daily_limit = max(1, int(settings.ai_daily_limit_per_user))
    is_unlimited = is_admin_user(current_user)
    today_start_utc = datetime.now(timezone.utc).replace(
        hour=0, minute=0, second=0, microsecond=0
    )

    used_today = int(
        (
            await db.execute(
                select(func.count(AiReadingPlan.id)).where(
                    AiReadingPlan.user_id == current_user.id,
                    AiReadingPlan.created_at >= today_start_utc,
                )
            )
        ).scalar_one()
        or 0
    )
    remaining_today = daily_limit if is_unlimited else max(0, daily_limit - used_today)
    return AiPlanQuotaResponse(
        daily_limit=daily_limit,
        used_today=used_today,
        remaining_today=remaining_today,
        is_unlimited=is_unlimited,
    )


@router.get("/quota", response_model=AiPlanQuotaResponse)
async def get_ai_plan_quota(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> AiPlanQuotaResponse:
    return await _compute_user_quota(db, current_user)


@router.post("/generate", response_model=AiPlanGenerateResponse)
async def generate_ai_reading_plan_endpoint(
    payload: AiPlanGenerateRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> AiPlanGenerateResponse:
    quota = await _compute_user_quota(db, current_user)
    if not quota.is_unlimited and quota.used_today >= quota.daily_limit:
        detail = (
            f"Kunlik AI reja yaratish limiti tugadi ({quota.daily_limit}/{quota.daily_limit}). Ertaga qayta urinib ko'ring."
            if payload.language == "uz"
            else f"Daily AI reading plan limit reached ({quota.daily_limit}/{quota.daily_limit}). Please try again tomorrow."
        )
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=detail,
        )

    # Enrich prompt with user's existing completed and currently reading books
    shelf_rows = (
        await db.execute(
            select(UserBook.status, Book.title)
            .join(Book, Book.id == UserBook.book_id)
            .where(
                UserBook.user_id == current_user.id,
                UserBook.status.in_([ShelfStatus.completed, ShelfStatus.reading]),
            )
        )
    ).all()
    existing_completed = [title for st, title in shelf_rows if st == ShelfStatus.completed]
    existing_reading = [title for st, title in shelf_rows if st == ShelfStatus.reading]

    genre_slugs = list(
        (await db.execute(select(Genre.slug).order_by(Genre.slug))).scalars().all()
    )

    # Load permanent global verified catalog books so Gemini prefers existing catalog titles/pages/covers
    excluded_norm_set = {
        normalize_text(t)
        for t in (*existing_completed, *existing_reading, *payload.extra_completed_books)
        if normalize_text(t)
    }
    catalog_rows = (
        await db.execute(
            select(Book)
            .options(
                selectinload(Book.book_authors).selectinload(BookAuthor.author),
                selectinload(Book.book_genres).selectinload(BookGenre.genre),
            )
            .where(
                Book.deleted_at.is_(None),
                Book.verification_status == VerificationStatus.verified,
            )
            .order_by(desc(Book.readers_count), Book.title.asc())
            .limit(200)
        )
    ).scalars().all()

    verified_catalog: list[dict[str, object]] = []
    for cb in catalog_rows:
        if cb.normalized_title in excluded_norm_set:
            continue
        primary_author = next(
            (ba.author.name for ba in cb.book_authors if ba.author is not None),
            "Noma'lum muallif",
        )
        sorted_genres = sorted(
            [bg for bg in cb.book_genres if bg.genre is not None],
            key=lambda bg: (not bg.is_primary, bg.genre.slug),
        )
        primary_slug = sorted_genres[0].genre.slug if sorted_genres else "boshqa"
        verified_catalog.append(
            {
                "title": cb.title,
                "author": primary_author,
                "genre_slug": primary_slug,
                "pages": cb.default_pages or 250,
                "difficulty": cb.difficulty.value,
            }
        )

    try:
        generated_plan, model_used = await generate_reading_plan(
            payload,
            existing_completed=existing_completed,
            existing_reading=existing_reading,
            available_genre_slugs=genre_slugs,
            verified_catalog=verified_catalog,
        )
    except AiServiceUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    except AiUpstreamOverloadedError as exc:
        detail = (
            "Google AI serverlarida hozir yuqori yuklama kuzatilmoqda. Urinishingiz sarflanmadi — iltimos, 10–15 soniyadan so'ng qayta urinib ko'ring."
            if payload.language == "uz"
            else "Google AI servers are experiencing temporary high demand. Your daily quota was not used — please try again in 10–15 seconds."
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=detail,
        ) from exc
    except asyncio.TimeoutError as exc:
        detail = (
            "AI reja yaratish vaqti tugadi (45 soniya). Iltimos, qayta urinib ko'ring."
            if payload.language == "uz"
            else "AI reading plan generation timed out (45s). Please try again."
        )
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=detail,
        ) from exc
    except Exception as exc:
        detail = (
            f"AI reja yaratishda xatolik yuz berdi: {str(exc)[:300]}"
            if payload.language == "uz"
            else f"Failed to generate AI reading plan: {str(exc)[:300]}"
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=detail,
        ) from exc

    plan_row = AiReadingPlan(
        user_id=current_user.id,
        language=payload.language,
        profile_input=payload.model_dump(mode="json"),
        generated_plan=generated_plan.model_dump(mode="json"),
        model_used=model_used,
    )
    db.add(plan_row)
    await db.commit()
    await db.refresh(plan_row)

    new_remaining = (
        quota.daily_limit
        if quota.is_unlimited
        else max(0, quota.daily_limit - (quota.used_today + 1))
    )

    return AiPlanGenerateResponse(
        plan_id=plan_row.id,
        plan=generated_plan,
        model_used=plan_row.model_used,
        remaining_today=new_remaining,
        is_unlimited=quota.is_unlimited,
        created_at=plan_row.created_at,
    )


@router.get("/history", response_model=list[AiPlanHistoryItem])
async def list_ai_plan_history(
    limit: int = Query(default=10, ge=1, le=50),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[AiPlanHistoryItem]:
    rows = (
        await db.execute(
            select(AiReadingPlan)
            .where(AiReadingPlan.user_id == current_user.id)
            .order_by(desc(AiReadingPlan.created_at))
            .limit(limit)
        )
    ).scalars().all()

    items: list[AiPlanHistoryItem] = []
    for row in rows:
        try:
            validated_plan = AiGeneratedPlan.model_validate(row.generated_plan)
        except Exception:
            continue
        items.append(
            AiPlanHistoryItem(
                id=row.id,
                language=row.language,
                profile_input=row.profile_input,
                plan=validated_plan,
                model_used=row.model_used,
                applied_at=row.applied_at,
                created_at=row.created_at,
            )
        )
    return items


async def _find_or_create_catalog_book(
    db: AsyncSession,
    *,
    planned: AiPlannedBook,
    current_user: User,
    genres_by_slug: dict[str, Genre],
    preferred_lang: str,
) -> tuple[Book, bool]:
    """
    Match global `books` via exact normalized_title or pg_trgm similarity >= 0.85.
    If not found, create a new global book + author + genre (attempting external cover lookup + mirror).
    Returns (book, was_created).
    """
    norm_title = normalize_text(planned.title)

    # 1. Exact normalized title match first
    matched = (
        await db.execute(
            select(Book)
            .where(Book.deleted_at.is_(None), Book.normalized_title == norm_title)
            .order_by(desc(Book.readers_count))
            .limit(1)
        )
    ).scalar_one_or_none()

    # 2. Fuzzy pg_trgm similarity >= 0.85 fallback
    if matched is None and norm_title:
        sim_expr = func.similarity(Book.normalized_title, norm_title)
        matched = (
            await db.execute(
                select(Book)
                .where(Book.deleted_at.is_(None), sim_expr >= 0.85)
                .order_by(desc(sim_expr), desc(Book.readers_count))
                .limit(1)
            )
        ).scalar_one_or_none()

    if matched is not None:
        return matched, False

    new_book_id = uuid.uuid4()
    cover_url: str | None = None
    cover_source = CoverSource.none
    google_books_id: str | None = None
    published_year: int | None = None

    try:
        candidates = await asyncio.wait_for(
            lookup_external_books(f"{planned.title} {planned.author}", limit=2),
            timeout=6.0,
        )
        best = next((c for c in candidates if c.cover_url), candidates[0] if candidates else None)
        if best is not None:
            google_books_id = best.google_books_id
            published_year = best.published_year
            if best.cover_url:
                mirrored = await mirror_external_cover(str(new_book_id), best.cover_url)
                if mirrored:
                    cover_url, cover_source = mirrored
    except Exception:
        cover_url = None
        cover_source = CoverSource.none

    difficulty_enum = BookDifficulty(planned.difficulty)
    book = Book(
        id=new_book_id,
        title=planned.title[:255],
        normalized_title=norm_title[:255] or planned.title.lower()[:255],
        google_books_id=google_books_id,
        default_pages=planned.estimated_pages,
        language=preferred_lang[:10],
        published_year=published_year,
        difficulty=difficulty_enum,
        description=planned.reason,
        cover_url=cover_url,
        cover_source=cover_source,
        verification_status=VerificationStatus.pending,
        readers_count=0,
        created_by_user_id=current_user.id,
    )
    db.add(book)
    await db.flush()

    # Attach author(s)
    seen_authors: set[uuid.UUID] = set()
    for idx, raw_author in enumerate(planned.author.split(",")):
        clean_author = raw_author.strip()
        norm_author = normalize_text(clean_author)
        if not norm_author:
            continue
        author_obj = (
            await db.execute(select(Author).where(Author.normalized_name == norm_author))
        ).scalar_one_or_none()
        if author_obj is None:
            author_obj = Author(name=clean_author[:255], normalized_name=norm_author[:255])
            db.add(author_obj)
            await db.flush()
        if author_obj.id not in seen_authors:
            seen_authors.add(author_obj.id)
            db.add(
                BookAuthor(
                    book_id=book.id,
                    author_id=author_obj.id,
                    role=AuthorRole.author if idx == 0 else AuthorRole.co_author,
                )
            )

    # Attach primary genre
    genre_obj = genres_by_slug.get(planned.genre_slug) or genres_by_slug.get("boshqa")
    if genre_obj is not None:
        db.add(BookGenre(book_id=book.id, genre_id=genre_obj.id, is_primary=True))

    await db.flush()
    return book, True


@router.post("/{plan_id}/apply", response_model=AiPlanApplyResponse)
async def apply_ai_reading_plan(
    plan_id: uuid.UUID,
    payload: AiPlanApplyRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> AiPlanApplyResponse:
    plan_row = (
        await db.execute(
            select(AiReadingPlan).where(
                AiReadingPlan.id == plan_id,
                AiReadingPlan.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if plan_row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="AI mutolaa rejasi topilmadi.",
        )

    plan = AiGeneratedPlan.model_validate(plan_row.generated_plan)
    excluded_norms = {
        normalize_text(t) for t in payload.excluded_titles if normalize_text(t)
    }

    # In replace_plan mode, remove ONLY unstarted want_to_read rows (current_page == 0).
    # NEVER delete or touch completed or reading books!
    if payload.mode == "replace_plan":
        removable_rows = (
            await db.execute(
                select(UserBook).where(
                    UserBook.user_id == current_user.id,
                    UserBook.status == ShelfStatus.want_to_read,
                    UserBook.current_page == 0,
                )
            )
        ).scalars().all()
        for ub in removable_rows:
            book_id = ub.book_id
            await db.delete(ub)
            await db.execute(
                update(Book)
                .where(Book.id == book_id)
                .values(readers_count=func.greatest(0, Book.readers_count - 1))
            )
        await db.flush()

    # Load remaining user shelf items so we protect completed/reading and avoid UNIQUE conflicts
    existing_shelf_rows = (
        await db.execute(
            select(UserBook)
            .options(selectinload(UserBook.book))
            .where(UserBook.user_id == current_user.id)
        )
    ).scalars().all()

    existing_by_book_id: dict[uuid.UUID, UserBook] = {
        ub.book_id: ub for ub in existing_shelf_rows
    }
    protected_title_norms: set[str] = {
        ub.book.normalized_title
        for ub in existing_shelf_rows
        if ub.book is not None
        and ub.status in (ShelfStatus.completed, ShelfStatus.reading)
    }

    all_genres = (await db.execute(select(Genre))).scalars().all()
    genres_by_slug: dict[str, Genre] = {g.slug: g for g in all_genres}

    profile_langs = plan_row.profile_input.get("book_languages")
    preferred_lang = (
        str(profile_langs[0])
        if isinstance(profile_langs, list) and profile_langs
        else (plan_row.language or "uz")
    )

    # Flatten planned books into ordered target operations
    targets: list[tuple[AiPlannedBook, ShelfStatus, Quarter | None, ReserveCategory | None, int]] = []
    for q_key, q_enum in (
        ("Q1", Quarter.Q1),
        ("Q2", Quarter.Q2),
        ("Q3", Quarter.Q3),
        ("Q4", Quarter.Q4),
    ):
        q_books: list[AiPlannedBook] = getattr(plan.quarters, q_key)
        for idx, item in enumerate(q_books):
            targets.append((item, ShelfStatus.want_to_read, q_enum, None, idx + 1))

    for r_key, r_enum in (
        ("year2", ReserveCategory.year2),
        ("paper_reread", ReserveCategory.paper_reread),
        ("free_time", ReserveCategory.free_time),
    ):
        r_books: list[AiPlannedBook] = getattr(plan.reserve, r_key)
        for idx, item in enumerate(r_books):
            targets.append((item, ShelfStatus.reserve, None, r_enum, idx + 1))

    applied_count = 0
    skipped_count = 0
    created_catalog_books = 0
    processed_book_ids: set[uuid.UUID] = set()

    for planned, target_status, target_quarter, target_reserve, priority_order in targets:
        norm_title = normalize_text(planned.title)
        if not norm_title or norm_title in excluded_norms:
            skipped_count += 1
            continue

        # Never touch completed or currently reading books
        if norm_title in protected_title_norms and target_reserve != ReserveCategory.paper_reread:
            skipped_count += 1
            continue

        book, was_created = await _find_or_create_catalog_book(
            db,
            planned=planned,
            current_user=current_user,
            genres_by_slug=genres_by_slug,
            preferred_lang=preferred_lang,
        )
        if was_created:
            created_catalog_books += 1

        if book.id in processed_book_ids:
            skipped_count += 1
            continue
        processed_book_ids.add(book.id)

        existing_ub = existing_by_book_id.get(book.id)
        if existing_ub is not None:
            if existing_ub.status in (ShelfStatus.completed, ShelfStatus.reading):
                # Never overwrite completed or reading books
                skipped_count += 1
                continue
            existing_ub.status = target_status
            existing_ub.quarter = target_quarter
            existing_ub.reserve_category = target_reserve
            existing_ub.priority_order = priority_order
            if target_status == ShelfStatus.want_to_read:
                existing_ub.track = ReadingTrack.main
            if target_reserve == ReserveCategory.paper_reread:
                existing_ub.reread_on_paper = True
            if not existing_ub.notes and planned.reason:
                existing_ub.notes = planned.reason
            applied_count += 1
            continue

        new_ub = UserBook(
            user_id=current_user.id,
            book_id=book.id,
            status=target_status,
            format=BookFormat.paper,
            track=ReadingTrack.main if target_status == ShelfStatus.want_to_read else None,
            quarter=target_quarter,
            reserve_category=target_reserve,
            priority_order=priority_order,
            total_pages=book.default_pages or planned.estimated_pages,
            current_page=0,
            notes=planned.reason,
            reread_on_paper=(target_reserve == ReserveCategory.paper_reread),
        )
        db.add(new_ub)
        await db.execute(
            update(Book)
            .where(Book.id == book.id)
            .values(readers_count=Book.readers_count + 1)
        )
        existing_by_book_id[book.id] = new_ub
        applied_count += 1

    plan_row.applied_at = datetime.now(timezone.utc)
    await db.commit()

    return AiPlanApplyResponse(
        applied_count=applied_count,
        skipped_count=skipped_count,
        created_catalog_books=created_catalog_books,
    )
