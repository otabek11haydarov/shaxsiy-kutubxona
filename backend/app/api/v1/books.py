from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from fastapi.responses import JSONResponse
from sqlalchemy import and_, case, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.normalize import normalize_text, slugify_uz
from app.core.security import get_optional_current_user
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
from app.models.user_shelf import User
from app.schemas.catalog import (
    AuthorInput,
    BookAuthorBrief,
    BookCreateRequest,
    BookGenreBrief,
    BookRead,
    BookSearchMatch,
    BookSearchResponse,
    DuplicateConflictResponse,
    PaginatedBooksResponse,
)
from app.services.cover_lookup import lookup_external_books
from app.services.storage import (
    MAX_COVER_SIZE_BYTES,
    mirror_external_cover,
    upload_cover_bytes,
)

router = APIRouter(prefix="/books", tags=["books"])


def _serialize_authors(book: Book) -> list[BookAuthorBrief]:
    return [
        BookAuthorBrief(id=ba.author.id, name=ba.author.name, role=ba.role)
        for ba in book.book_authors
        if ba.author is not None
    ]


def _serialize_genres(book: Book) -> list[BookGenreBrief]:
    sorted_bg = sorted(book.book_genres, key=lambda bg: (not bg.is_primary, bg.genre.name_uz if bg.genre else ""))
    return [
        BookGenreBrief(
            slug=bg.genre.slug,
            name_uz=bg.genre.name_uz,
            name_en=bg.genre.name_en,
            is_primary=bg.is_primary,
        )
        for bg in sorted_bg
        if bg.genre is not None
    ]


def serialize_book_read(book: Book) -> BookRead:
    return BookRead(
        id=book.id,
        title=book.title,
        authors=_serialize_authors(book),
        genres=_serialize_genres(book),
        isbn_13=book.isbn_13,
        google_books_id=book.google_books_id,
        default_pages=book.default_pages,
        language=book.language,
        published_year=book.published_year,
        difficulty=book.difficulty,
        description=book.description,
        cover_url=book.cover_url,
        cover_source=book.cover_source,
        verification_status=book.verification_status,
        readers_count=book.readers_count,
        created_at=book.created_at,
        updated_at=book.updated_at,
    )


def serialize_book_match(book: Book, similarity: float) -> BookSearchMatch:
    return BookSearchMatch(
        id=book.id,
        title=book.title,
        authors=_serialize_authors(book),
        genres=_serialize_genres(book),
        default_pages=book.default_pages,
        difficulty=book.difficulty,
        cover_url=book.cover_url,
        verification_status=book.verification_status,
        readers_count=book.readers_count,
        similarity=round(float(similarity), 3),
    )


def _book_eager_options():
    return (
        selectinload(Book.book_authors).selectinload(BookAuthor.author),
        selectinload(Book.book_genres).selectinload(BookGenre.genre),
    )


@router.get("/search", response_model=BookSearchResponse)
async def search_books(
    q: str = Query(default="", description="Kitob nomi yoki muallif bo'yicha qidiruv"),
    limit: int = Query(default=10, ge=1, le=50),
    include_external: bool = Query(default=True),
    db: AsyncSession = Depends(get_db),
) -> BookSearchResponse:
    norm_q = normalize_text(q)

    if not norm_q:
        stmt = (
            select(Book)
            .options(*_book_eager_options())
            .where(Book.deleted_at.is_(None))
            .order_by(desc(Book.readers_count), Book.title.asc())
            .limit(limit)
        )
        rows = (await db.execute(stmt)).scalars().all()
        return BookSearchResponse(
            local_matches=[serialize_book_match(b, 1.0) for b in rows],
            external_candidates=[],
        )

    author_sim_subq = (
        select(func.coalesce(func.max(func.similarity(Author.normalized_name, norm_q)), 0.0))
        .select_from(BookAuthor)
        .join(Author, Author.id == BookAuthor.author_id)
        .where(BookAuthor.book_id == Book.id)
        .correlate(Book)
        .scalar_subquery()
    )

    author_like_exists = (
        select(1)
        .select_from(BookAuthor)
        .join(Author, Author.id == BookAuthor.author_id)
        .where(
            and_(
                BookAuthor.book_id == Book.id,
                Author.normalized_name.ilike(f"%{norm_q}%"),
            )
        )
        .correlate(Book)
        .exists()
    )

    title_sim = func.similarity(Book.normalized_title, norm_q)
    substr_boost = case(
        (Book.normalized_title.ilike(f"%{norm_q}%"), 0.72),
        (author_like_exists, 0.65),
        else_=0.0,
    )
    score_expr = func.greatest(title_sim, author_sim_subq, substr_boost).label("sim_score")

    stmt = (
        select(Book, score_expr)
        .options(*_book_eager_options())
        .where(
            Book.deleted_at.is_(None),
            or_(
                title_sim > 0.25,
                author_sim_subq > 0.25,
                Book.normalized_title.ilike(f"%{norm_q}%"),
                author_like_exists,
            ),
        )
        .order_by(desc(score_expr), desc(Book.readers_count), Book.title.asc())
        .limit(limit)
    )

    result = await db.execute(stmt)
    local_matches = [
        serialize_book_match(book, float(score or 0.0)) for book, score in result.all()
    ]

    external_candidates = []
    if include_external and len(local_matches) < 3:
        external_candidates = await lookup_external_books(q, limit=5)

    return BookSearchResponse(
        local_matches=local_matches,
        external_candidates=external_candidates,
    )


@router.get("", response_model=PaginatedBooksResponse)
async def list_books(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    genre_slug: str | None = Query(default=None),
    author_id: uuid.UUID | None = Query(default=None),
    difficulty: BookDifficulty | None = Query(default=None),
    verification_status: VerificationStatus | None = Query(default=None),
    q: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
) -> PaginatedBooksResponse:
    filters = [Book.deleted_at.is_(None)]

    if difficulty is not None:
        filters.append(Book.difficulty == difficulty)
    if verification_status is not None:
        filters.append(Book.verification_status == verification_status)

    if genre_slug:
        # Match either the exact genre slug or any child genre under that parent slug
        parent_genre_id_subq = (
            select(Genre.id).where(Genre.slug == genre_slug).scalar_subquery()
        )
        matching_genre_ids = select(Genre.id).where(
            or_(Genre.slug == genre_slug, Genre.parent_id == parent_genre_id_subq)
        )
        filters.append(
            select(1)
            .select_from(BookGenre)
            .where(
                and_(
                    BookGenre.book_id == Book.id,
                    BookGenre.genre_id.in_(matching_genre_ids),
                )
            )
            .correlate(Book)
            .exists()
        )

    if author_id is not None:
        filters.append(
            select(1)
            .select_from(BookAuthor)
            .where(and_(BookAuthor.book_id == Book.id, BookAuthor.author_id == author_id))
            .correlate(Book)
            .exists()
        )

    if q and normalize_text(q):
        norm_q = normalize_text(q)
        author_match = (
            select(1)
            .select_from(BookAuthor)
            .join(Author, Author.id == BookAuthor.author_id)
            .where(
                and_(
                    BookAuthor.book_id == Book.id,
                    or_(
                        func.similarity(Author.normalized_name, norm_q) > 0.25,
                        Author.normalized_name.ilike(f"%{norm_q}%"),
                    ),
                )
            )
            .correlate(Book)
            .exists()
        )
        filters.append(
            or_(
                func.similarity(Book.normalized_title, norm_q) > 0.25,
                Book.normalized_title.ilike(f"%{norm_q}%"),
                author_match,
            )
        )

    count_stmt = select(func.count(Book.id)).where(*filters)
    total = int((await db.execute(count_stmt)).scalar_one() or 0)

    items_stmt = (
        select(Book)
        .options(*_book_eager_options())
        .where(*filters)
        .order_by(desc(Book.readers_count), desc(Book.created_at), Book.title.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    books = (await db.execute(items_stmt)).scalars().all()

    return PaginatedBooksResponse(
        items=[serialize_book_read(b) for b in books],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/{book_id}", response_model=BookRead)
async def get_book(
    book_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
) -> BookRead:
    stmt = (
        select(Book)
        .options(*_book_eager_options())
        .where(Book.id == book_id, Book.deleted_at.is_(None))
    )
    book = (await db.execute(stmt)).scalar_one_or_none()
    if book is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Kitob topilmadi.")
    return serialize_book_read(book)


@router.post(
    "",
    response_model=BookRead,
    status_code=status.HTTP_201_CREATED,
    responses={409: {"model": DuplicateConflictResponse}},
)
async def create_book(
    payload: BookCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User | None = Depends(get_optional_current_user),
):
    cleaned_title = payload.title.strip()
    norm_title = normalize_text(cleaned_title)
    if not norm_title:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Kitob nomi bo'sh bo'lishi mumkin emas.",
        )

    # Combine structured authors + convenience author_names
    author_inputs: list[AuthorInput] = list(payload.authors)
    for idx, raw_name in enumerate(payload.author_names):
        cleaned = raw_name.strip()
        if cleaned:
            author_inputs.append(
                AuthorInput(
                    name=cleaned,
                    role=AuthorRole.author if idx == 0 and not author_inputs else AuthorRole.co_author,
                )
            )

    primary_author_norm = normalize_text(author_inputs[0].name) if author_inputs else ""

    # Duplicate check via ISBN-13, Google Books ID, and pg_trgm similarity >= 0.80
    if not payload.force_create:
        dup_conditions = [func.similarity(Book.normalized_title, norm_title) >= 0.80]
        if payload.isbn_13:
            dup_conditions.append(Book.isbn_13 == payload.isbn_13.strip())
        if payload.google_books_id:
            dup_conditions.append(Book.google_books_id == payload.google_books_id.strip())

        sim_col = func.similarity(Book.normalized_title, norm_title).label("title_sim")
        dup_stmt = (
            select(Book, sim_col)
            .options(*_book_eager_options())
            .where(Book.deleted_at.is_(None), or_(*dup_conditions))
            .order_by(desc(sim_col))
            .limit(5)
        )
        raw_dups = (await db.execute(dup_stmt)).all()

        matched_dups: list[BookSearchMatch] = []
        for candidate, title_sim in raw_dups:
            exact_id_match = bool(
                (payload.isbn_13 and candidate.isbn_13 == payload.isbn_13.strip())
                or (payload.google_books_id and candidate.google_books_id == payload.google_books_id.strip())
            )
            if exact_id_match:
                matched_dups.append(serialize_book_match(candidate, 1.0))
                continue

            if primary_author_norm and candidate.book_authors:
                # Confirm either very high title match (>= 0.92) or overlapping author tokens
                cand_authors = [normalize_text(ba.author.name) for ba in candidate.book_authors if ba.author]
                author_overlap = any(
                    primary_author_norm in ca or ca in primary_author_norm
                    for ca in cand_authors
                    if ca
                )
                if author_overlap or float(title_sim or 0.0) >= 0.92:
                    matched_dups.append(serialize_book_match(candidate, float(title_sim or 0.8)))
            else:
                matched_dups.append(serialize_book_match(candidate, float(title_sim or 0.8)))

        if matched_dups:
            conflict = DuplicateConflictResponse(
                message="Balki mana bu kitobni nazarda tutgandirsiz?",
                duplicates=matched_dups,
            )
            return JSONResponse(
                status_code=status.HTTP_409_CONFLICT,
                content=conflict.model_dump(mode="json"),
            )

    # Verification status rule
    is_verified_external = bool(
        payload.google_books_id or payload.external_source in ("google_books", "open_library")
    )
    verification_status = (
        VerificationStatus.verified if is_verified_external else VerificationStatus.pending
    )

    book_id = uuid.uuid4()
    cover_url: str | None = None
    cover_source = CoverSource.none

    # Mirror external cover into Supabase Storage (never hotlink fragile third-party URLs)
    if payload.external_cover_url:
        preferred = (
            CoverSource(payload.external_source) if payload.external_source else None
        )
        mirrored = await mirror_external_cover(
            str(book_id), payload.external_cover_url, preferred_source=preferred
        )
        if mirrored:
            cover_url, cover_source = mirrored

    new_book = Book(
        id=book_id,
        title=cleaned_title,
        normalized_title=norm_title,
        isbn_13=payload.isbn_13.strip() if payload.isbn_13 else None,
        google_books_id=payload.google_books_id.strip() if payload.google_books_id else None,
        default_pages=payload.default_pages,
        language=payload.language.strip() or "uz",
        published_year=payload.published_year,
        difficulty=payload.difficulty,
        description=payload.description.strip() if payload.description else None,
        cover_url=cover_url,
        cover_source=cover_source,
        verification_status=verification_status,
        readers_count=0,
        created_by_user_id=current_user.id if current_user else None,
    )
    db.add(new_book)
    await db.flush()

    # Upsert authors & link book_authors
    seen_author_links: set[tuple[uuid.UUID, AuthorRole]] = set()
    for author_in in author_inputs:
        norm_author = normalize_text(author_in.name)
        if not norm_author:
            continue
        author_obj = (
            await db.execute(select(Author).where(Author.normalized_name == norm_author))
        ).scalar_one_or_none()
        if author_obj is None:
            author_obj = Author(name=author_in.name.strip(), normalized_name=norm_author)
            db.add(author_obj)
            await db.flush()

        key = (author_obj.id, author_in.role)
        if key not in seen_author_links:
            seen_author_links.add(key)
            db.add(BookAuthor(book_id=new_book.id, author_id=author_obj.id, role=author_in.role))

    # Resolve/link genres
    seen_genre_ids: set[uuid.UUID] = set()
    for idx, raw_genre in enumerate(payload.genre_slugs):
        slug = slugify_uz(raw_genre)
        genre_obj = (
            await db.execute(select(Genre).where(Genre.slug == slug))
        ).scalar_one_or_none()
        if genre_obj is None:
            # Create missing genre gracefully using the submitted label
            genre_obj = Genre(slug=slug, name_uz=raw_genre.strip(), name_en=raw_genre.strip())
            db.add(genre_obj)
            await db.flush()

        if genre_obj.id not in seen_genre_ids:
            seen_genre_ids.add(genre_obj.id)
            db.add(
                BookGenre(
                    book_id=new_book.id,
                    genre_id=genre_obj.id,
                    is_primary=(idx == 0),
                )
            )

    await db.commit()

    refreshed = (
        await db.execute(
            select(Book).options(*_book_eager_options()).where(Book.id == new_book.id)
        )
    ).scalar_one()
    return serialize_book_read(refreshed)


@router.post("/{book_id}/cover", response_model=BookRead)
async def upload_book_cover(
    book_id: uuid.UUID,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
) -> BookRead:
    stmt = (
        select(Book)
        .options(*_book_eager_options())
        .where(Book.id == book_id, Book.deleted_at.is_(None))
    )
    book = (await db.execute(stmt)).scalar_one_or_none()
    if book is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Kitob topilmadi.")

    raw = await file.read(MAX_COVER_SIZE_BYTES + 1)
    if len(raw) > MAX_COVER_SIZE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Rasm hajmi 5 MB dan oshmasligi kerak.",
        )

    try:
        public_url = await upload_cover_bytes(str(book.id), raw, content_type=file.content_type)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc

    book.cover_url = public_url
    book.cover_source = CoverSource.user_upload
    await db.commit()
    await db.refresh(book)

    refreshed = (
        await db.execute(
            select(Book).options(*_book_eager_options()).where(Book.id == book.id)
        )
    ).scalar_one()
    return serialize_book_read(refreshed)
