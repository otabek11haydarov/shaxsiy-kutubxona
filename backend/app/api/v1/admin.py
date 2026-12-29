from __future__ import annotations

import csv
import io
import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from fastapi import (
    APIRouter,
    Body,
    Depends,
    File,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.responses import StreamingResponse
from sqlalchemy import and_, case, delete, desc, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.books import _book_eager_options, serialize_book_read
from app.core.config import get_settings
from app.core.database import get_db
from app.core.normalize import normalize_text, slugify_uz
from app.core.security import require_admin
from app.models.catalog import (
    Author,
    AuthorRole,
    Book,
    BookAuthor,
    BookGenre,
    CoverSource,
    Genre,
    VerificationStatus,
)
from app.services.storage import (
    MAX_COVER_SIZE_BYTES,
    mirror_external_cover,
    upload_cover_bytes,
)
from app.models.observability import AdminAuditLog, ErrorLog, RequestLog, UserSession
from app.models.user_shelf import ShelfStatus, User, UserBook, UserRole
from app.schemas.admin import (
    AdminAuditLogRead,
    AdminBooksByStatus,
    AdminBookUpdateRequest,
    AdminErrorLogRead,
    AdminErrorResolveRequest,
    AdminOverviewResponse,
    AdminRequestLogRead,
    AdminSessionRead,
    AdminUserRead,
    AdminUserUpdateRequest,
)
from app.schemas.catalog import BookRead, PaginatedBooksResponse

router = APIRouter(
    prefix="/admin",
    tags=["admin"],
    dependencies=[Depends(require_admin)],
)

_SENSITIVE_DETAIL_KEYS = {"password", "token", "cookie", "jwt", "secret", "credential", "authorization"}


def _sanitize_audit_details(details: dict[str, Any] | None) -> dict[str, Any] | None:
    if not details:
        return None
    cleaned: dict[str, Any] = {}
    for k, v in details.items():
        if any(bad in str(k).lower() for bad in _SENSITIVE_DETAIL_KEYS):
            cleaned[k] = "[REDACTED]"
        else:
            cleaned[k] = v
    return cleaned


def _record_audit(
    db: AsyncSession,
    *,
    admin_user_id: uuid.UUID,
    action: str,
    target_type: str,
    target_id: str,
    details: dict[str, Any] | None = None,
) -> None:
    db.add(
        AdminAuditLog(
            admin_user_id=admin_user_id,
            action=action[:80],
            target_type=target_type[:40],
            target_id=target_id[:64],
            details=_sanitize_audit_details(details),
        )
    )


@router.get("/overview", response_model=AdminOverviewResponse)
async def admin_overview(db: AsyncSession = Depends(get_db)) -> AdminOverviewResponse:
    now = datetime.now(timezone.utc)
    since_24h = now - timedelta(hours=24)

    total_users = int((await db.execute(select(func.count(User.id)))).scalar_one() or 0)
    active_sessions = int(
        (
            await db.execute(
                select(func.count(UserSession.id)).where(
                    UserSession.revoked_at.is_(None),
                    UserSession.expires_at > now,
                )
            )
        ).scalar_one()
        or 0
    )

    book_status_rows = (
        await db.execute(
            select(Book.verification_status, func.count(Book.id))
            .where(Book.deleted_at.is_(None))
            .group_by(Book.verification_status)
        )
    ).all()
    counts_map = {row[0]: int(row[1] or 0) for row in book_status_rows}

    total_errors_24h = int(
        (
            await db.execute(
                select(func.count(ErrorLog.id)).where(ErrorLog.created_at >= since_24h)
            )
        ).scalar_one()
        or 0
    )
    unresolved_errors_24h = int(
        (
            await db.execute(
                select(func.count(ErrorLog.id)).where(
                    ErrorLog.created_at >= since_24h,
                    ErrorLog.resolved.is_(False),
                )
            )
        ).scalar_one()
        or 0
    )

    return AdminOverviewResponse(
        total_users=total_users,
        active_sessions=active_sessions,
        books_by_status=AdminBooksByStatus(
            verified=counts_map.get(VerificationStatus.verified, 0),
            pending=counts_map.get(VerificationStatus.pending, 0),
            rejected=counts_map.get(VerificationStatus.rejected, 0),
        ),
        unresolved_errors_24h=unresolved_errors_24h,
        total_errors_24h=total_errors_24h,
    )


@router.get("/books", response_model=PaginatedBooksResponse)
async def admin_list_books(
    status_filter: VerificationStatus | None = Query(default=None, alias="status"),
    q: str | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
) -> PaginatedBooksResponse:
    filters = [Book.deleted_at.is_(None)]
    if status_filter is not None:
        filters.append(Book.verification_status == status_filter)

    if q and normalize_text(q):
        norm_q = normalize_text(q)
        author_exists = (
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
        filters.append(or_(Book.normalized_title.ilike(f"%{norm_q}%"), author_exists))

    total = int((await db.execute(select(func.count(Book.id)).where(*filters))).scalar_one() or 0)

    # Show pending books first when listing all statuses so moderation queue is immediately actionable
    status_order = case(
        (Book.verification_status == VerificationStatus.pending, 0),
        (Book.verification_status == VerificationStatus.verified, 1),
        else_=2,
    )
    rows = (
        await db.execute(
            select(Book)
            .options(*_book_eager_options())
            .where(*filters)
            .order_by(status_order, desc(Book.created_at), Book.title.asc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).scalars().all()

    return PaginatedBooksResponse(
        items=[serialize_book_read(b) for b in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.patch("/books/{book_id}", response_model=BookRead)
async def admin_update_book(
    book_id: uuid.UUID,
    payload: AdminBookUpdateRequest,
    admin_user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> BookRead:
    book = (
        await db.execute(
            select(Book)
            .options(*_book_eager_options())
            .where(Book.id == book_id, Book.deleted_at.is_(None))
        )
    ).scalar_one_or_none()
    if book is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Kitob topilmadi.")

    fields_set = payload.model_fields_set
    changes: dict[str, Any] = {}

    if "verification_status" in fields_set and payload.verification_status is not None:
        changes["verification_status"] = {
            "from": book.verification_status.value,
            "to": payload.verification_status.value,
        }
        book.verification_status = payload.verification_status
    if "title" in fields_set and payload.title is not None:
        cleaned = payload.title.strip()
        if not cleaned:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Kitob nomi bo'sh bo'lishi mumkin emas.",
            )
        changes["title"] = {"from": book.title, "to": cleaned}
        book.title = cleaned
        book.normalized_title = normalize_text(cleaned)
    if "difficulty" in fields_set and payload.difficulty is not None:
        changes["difficulty"] = {"from": book.difficulty.value, "to": payload.difficulty.value}
        book.difficulty = payload.difficulty
    if "default_pages" in fields_set:
        old_pages = book.default_pages
        book.default_pages = payload.default_pages
        synced_user_books = 0
        if payload.default_pages is not None and payload.default_pages > 0:
            sync_res = await db.execute(
                update(UserBook)
                .where(UserBook.book_id == book.id)
                .values(
                    total_pages=payload.default_pages,
                    current_page=case(
                        (UserBook.status == ShelfStatus.completed, payload.default_pages),
                        else_=func.least(UserBook.current_page, payload.default_pages),
                    ),
                    updated_at=datetime.now(timezone.utc),
                )
            )
            synced_user_books = int(sync_res.rowcount or 0)
        changes["default_pages"] = {
            "from": old_pages,
            "to": payload.default_pages,
            "synced_user_books": synced_user_books,
        }
    if "published_year" in fields_set:
        changes["published_year"] = {"from": book.published_year, "to": payload.published_year}
        book.published_year = payload.published_year
    if "language" in fields_set and payload.language is not None:
        cleaned_lang = payload.language.strip().lower()[:10]
        if cleaned_lang:
            changes["language"] = {"from": book.language, "to": cleaned_lang}
            book.language = cleaned_lang
    if "isbn_13" in fields_set:
        cleaned_isbn = (
            payload.isbn_13.replace("-", "").replace(" ", "").strip()
            if payload.isbn_13
            else None
        )
        if cleaned_isbn:
            if len(cleaned_isbn) > 13:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="ISBN-13 13 ta belgidan oshmasligi kerak.",
                )
            dup_isbn = (
                await db.execute(
                    select(Book.id).where(Book.isbn_13 == cleaned_isbn, Book.id != book.id)
                )
            ).scalar_one_or_none()
            if dup_isbn is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Ushbu ISBN-13 boshqa kitobga biriktirilgan.",
                )
        else:
            cleaned_isbn = None
        changes["isbn_13"] = {"from": book.isbn_13, "to": cleaned_isbn}
        book.isbn_13 = cleaned_isbn
    if "description" in fields_set:
        new_desc = payload.description.strip() if payload.description else None
        changes["description"] = {"updated": True}
        book.description = new_desc
    if "cover_url" in fields_set:
        new_cover = payload.cover_url.strip() if payload.cover_url else None
        if not new_cover:
            changes["cover_url"] = {"from": book.cover_url, "to": None}
            book.cover_url = None
            book.cover_source = CoverSource.none
        else:
            settings = get_settings()
            is_own_bucket = bool(
                settings.supabase_storage_bucket
                and f"/{settings.supabase_storage_bucket}/" in new_cover
            )
            final_cover = new_cover
            final_source = book.cover_source if is_own_bucket else CoverSource.user_upload
            if not is_own_bucket and new_cover.startswith(("http://", "https://")):
                mirrored = await mirror_external_cover(str(book.id), new_cover)
                if mirrored:
                    final_cover, final_source = mirrored
            changes["cover_url"] = {"from": book.cover_url, "to": final_cover}
            book.cover_url = final_cover
            book.cover_source = final_source

    if "author_names" in fields_set and payload.author_names is not None:
        old_authors = [ba.author.name for ba in book.book_authors if ba.author is not None]
        cleaned_authors = [a.strip() for a in payload.author_names if a and a.strip()]
        book.book_authors.clear()
        await db.flush()

        seen_author_links: set[tuple[uuid.UUID, AuthorRole]] = set()
        for idx, raw_author in enumerate(cleaned_authors):
            norm_author = normalize_text(raw_author)
            if not norm_author:
                continue
            author_obj = (
                await db.execute(select(Author).where(Author.normalized_name == norm_author))
            ).scalar_one_or_none()
            if author_obj is None:
                author_obj = Author(name=raw_author[:255], normalized_name=norm_author[:255])
                db.add(author_obj)
                await db.flush()
            elif author_obj.name != raw_author:
                author_obj.name = raw_author[:255]

            role = AuthorRole.author if idx == 0 else AuthorRole.co_author
            key = (author_obj.id, role)
            if key not in seen_author_links:
                seen_author_links.add(key)
                book.book_authors.append(
                    BookAuthor(book_id=book.id, author_id=author_obj.id, role=role)
                )
        changes["authors"] = {"from": old_authors, "to": cleaned_authors}

    if "genre_names" in fields_set and payload.genre_names is not None:
        old_genres = [bg.genre.name_uz for bg in book.book_genres if bg.genre is not None]
        cleaned_genres = [g.strip() for g in payload.genre_names if g and g.strip()]
        book.book_genres.clear()
        await db.flush()

        seen_genre_ids: set[uuid.UUID] = set()
        for idx, raw_genre in enumerate(cleaned_genres):
            slug = slugify_uz(raw_genre)
            if not slug:
                continue
            genre_obj = (
                await db.execute(select(Genre).where(Genre.slug == slug))
            ).scalar_one_or_none()
            if genre_obj is None:
                genre_obj = Genre(
                    slug=slug[:100],
                    name_uz=raw_genre[:120],
                    name_en=raw_genre[:120],
                )
                db.add(genre_obj)
                await db.flush()
            if genre_obj.id not in seen_genre_ids:
                seen_genre_ids.add(genre_obj.id)
                book.book_genres.append(
                    BookGenre(
                        book_id=book.id,
                        genre_id=genre_obj.id,
                        is_primary=(idx == 0),
                    )
                )
        changes["genres"] = {"from": old_genres, "to": cleaned_genres}

    _record_audit(
        db,
        admin_user_id=admin_user.id,
        action="update_book",
        target_type="book",
        target_id=str(book.id),
        details=changes or {"note": "no_op"},
    )
    await db.commit()
    db.expire(book)

    refreshed = (
        await db.execute(
            select(Book)
            .options(*_book_eager_options())
            .where(Book.id == book_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    return serialize_book_read(refreshed)


@router.post("/books/{book_id}/cover", response_model=BookRead)
async def admin_upload_book_cover(
    book_id: uuid.UUID,
    file: UploadFile = File(...),
    admin_user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> BookRead:
    book = (
        await db.execute(
            select(Book)
            .options(*_book_eager_options())
            .where(Book.id == book_id, Book.deleted_at.is_(None))
        )
    ).scalar_one_or_none()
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

    old_cover = book.cover_url
    book.cover_url = public_url
    book.cover_source = CoverSource.user_upload
    _record_audit(
        db,
        admin_user_id=admin_user.id,
        action="upload_book_cover",
        target_type="book",
        target_id=str(book.id),
        details={"from": old_cover, "to": public_url},
    )
    await db.commit()
    db.expire(book)

    refreshed = (
        await db.execute(
            select(Book)
            .options(*_book_eager_options())
            .where(Book.id == book_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    return serialize_book_read(refreshed)


@router.delete("/books/{book_id}", status_code=status.HTTP_204_NO_CONTENT)
async def admin_soft_delete_book(
    book_id: uuid.UUID,
    admin_user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> Response:
    book = (
        await db.execute(select(Book).where(Book.id == book_id, Book.deleted_at.is_(None)))
    ).scalar_one_or_none()
    if book is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Kitob topilmadi.")

    book.deleted_at = datetime.now(timezone.utc)
    _record_audit(
        db,
        admin_user_id=admin_user.id,
        action="soft_delete_book",
        target_type="book",
        target_id=str(book.id),
        details={"title": book.title},
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/users", response_model=list[AdminUserRead])
async def admin_list_users(
    q: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
) -> list[AdminUserRead]:
    now = datetime.now(timezone.utc)

    books_count_subq = (
        select(func.count(UserBook.id))
        .where(UserBook.user_id == User.id)
        .correlate(User)
        .scalar_subquery()
    )
    active_sessions_subq = (
        select(func.count(UserSession.id))
        .where(
            UserSession.user_id == User.id,
            UserSession.revoked_at.is_(None),
            UserSession.expires_at > now,
        )
        .correlate(User)
        .scalar_subquery()
    )

    stmt = select(User, books_count_subq, active_sessions_subq).order_by(desc(User.created_at))
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        stmt = stmt.where(or_(User.email.ilike(pattern), User.full_name.ilike(pattern)))

    rows = (await db.execute(stmt)).all()
    return [
        AdminUserRead(
            id=u.id,
            email=u.email,
            full_name=u.full_name,
            avatar_url=u.avatar_url,
            role=u.role,
            is_active=u.is_active,
            daily_page_goal=u.daily_page_goal,
            books_count=int(b_cnt or 0),
            active_sessions_count=int(s_cnt or 0),
            created_at=u.created_at,
            last_login_at=u.last_login_at,
        )
        for u, b_cnt, s_cnt in rows
    ]


@router.patch("/users/{user_id}", response_model=AdminUserRead)
async def admin_update_user(
    user_id: uuid.UUID,
    payload: AdminUserUpdateRequest,
    admin_user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> AdminUserRead:
    target = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Foydalanuvchi topilmadi.")

    fields_set = payload.model_fields_set
    if target.id == admin_user.id:
        if ("is_active" in fields_set and payload.is_active is False) or (
            "role" in fields_set and payload.role is not None and payload.role != admin_user.role
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Administrator o'z hisobini bloklashi yoki admin huquqidan mahrum qilishi mumkin emas.",
            )

    if admin_user.role != UserRole.super_admin and (
        target.role == UserRole.super_admin
        or ("role" in fields_set and payload.role == UserRole.super_admin)
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Super Admin hisobini yoki rolini faqat Super Admin o'zgartira oladi.",
        )

    now = datetime.now(timezone.utc)
    changes: dict[str, Any] = {}
    if "role" in fields_set and payload.role is not None and payload.role != target.role:
        changes["role"] = {"from": target.role.value, "to": payload.role.value}
        target.role = payload.role
    if "is_active" in fields_set and payload.is_active is not None and payload.is_active != target.is_active:
        changes["is_active"] = {"from": target.is_active, "to": payload.is_active}
        target.is_active = payload.is_active
        if not payload.is_active:
            # Immediately revoke all active sessions when an account is deactivated
            await db.execute(
                update(UserSession)
                .where(UserSession.user_id == target.id, UserSession.revoked_at.is_(None))
                .values(revoked_at=now)
            )

    _record_audit(
        db,
        admin_user_id=admin_user.id,
        action="update_user",
        target_type="user",
        target_id=str(target.id),
        details=changes or {"email": target.email},
    )
    await db.commit()
    await db.refresh(target)

    books_count = int(
        (
            await db.execute(select(func.count(UserBook.id)).where(UserBook.user_id == target.id))
        ).scalar_one()
        or 0
    )
    active_sessions_count = int(
        (
            await db.execute(
                select(func.count(UserSession.id)).where(
                    UserSession.user_id == target.id,
                    UserSession.revoked_at.is_(None),
                    UserSession.expires_at > now,
                )
            )
        ).scalar_one()
        or 0
    )

    return AdminUserRead(
        id=target.id,
        email=target.email,
        full_name=target.full_name,
        avatar_url=target.avatar_url,
        role=target.role,
        is_active=target.is_active,
        daily_page_goal=target.daily_page_goal,
        books_count=books_count,
        active_sessions_count=active_sessions_count,
        created_at=target.created_at,
        last_login_at=target.last_login_at,
    )


@router.get("/sessions", response_model=list[AdminSessionRead])
async def admin_list_sessions(
    request: Request,
    active_only: bool = Query(default=True),
    db: AsyncSession = Depends(get_db),
) -> list[AdminSessionRead]:
    now = datetime.now(timezone.utc)
    current_jti = getattr(request.state, "session_jti", None)

    stmt = (
        select(UserSession, User.email, User.full_name)
        .join(User, User.id == UserSession.user_id)
        .order_by(desc(UserSession.last_seen_at))
        .limit(200)
    )
    if active_only:
        stmt = stmt.where(UserSession.revoked_at.is_(None), UserSession.expires_at > now)

    rows = (await db.execute(stmt)).all()
    return [
        AdminSessionRead(
            id=sess.id,
            user_id=sess.user_id,
            user_email=email,
            user_full_name=full_name,
            ip_address=sess.ip_address,
            user_agent=sess.user_agent,
            device_label=sess.device_label,
            created_at=sess.created_at,
            last_seen_at=sess.last_seen_at,
            expires_at=sess.expires_at,
            revoked_at=sess.revoked_at,
            is_current=bool(current_jti and sess.jti == current_jti),
        )
        for sess, email, full_name in rows
    ]


@router.post("/sessions/{session_id}/revoke", response_model=AdminSessionRead)
async def admin_revoke_session(
    session_id: uuid.UUID,
    request: Request,
    admin_user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> AdminSessionRead:
    row = (
        await db.execute(
            select(UserSession, User.email, User.full_name)
            .join(User, User.id == UserSession.user_id)
            .where(UserSession.id == session_id)
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sessiya topilmadi.")

    sess, email, full_name = row
    if sess.revoked_at is None:
        sess.revoked_at = datetime.now(timezone.utc)

    _record_audit(
        db,
        admin_user_id=admin_user.id,
        action="revoke_session",
        target_type="session",
        target_id=str(sess.id),
        details={"user_email": email, "device_label": sess.device_label},
    )
    await db.commit()
    await db.refresh(sess)

    current_jti = getattr(request.state, "session_jti", None)
    return AdminSessionRead(
        id=sess.id,
        user_id=sess.user_id,
        user_email=email,
        user_full_name=full_name,
        ip_address=sess.ip_address,
        user_agent=sess.user_agent,
        device_label=sess.device_label,
        created_at=sess.created_at,
        last_seen_at=sess.last_seen_at,
        expires_at=sess.expires_at,
        revoked_at=sess.revoked_at,
        is_current=bool(current_jti and sess.jti == current_jti),
    )


@router.get("/errors", response_model=list[AdminErrorLogRead])
async def admin_list_errors(
    status_code: int | None = Query(default=None, ge=400, le=599),
    resolved: bool | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
) -> list[AdminErrorLogRead]:
    stmt = (
        select(ErrorLog, User.email, User.full_name)
        .outerjoin(User, User.id == ErrorLog.user_id)
        .order_by(desc(ErrorLog.created_at))
        .limit(limit)
    )
    if status_code is not None:
        stmt = stmt.where(ErrorLog.status_code == status_code)
    if resolved is not None:
        stmt = stmt.where(ErrorLog.resolved.is_(resolved))

    rows = (await db.execute(stmt)).all()
    return [
        AdminErrorLogRead(
            id=err.id,
            request_id=err.request_id,
            user_id=err.user_id,
            user_email=email,
            user_name=full_name,
            method=err.method,
            path=err.path,
            query_params=err.query_params,
            request_summary=err.request_summary,
            status_code=err.status_code,
            error_type=err.error_type,
            message=err.message,
            stack_trace=err.stack_trace,
            ip_address=err.ip_address,
            user_agent=err.user_agent,
            duration_ms=err.duration_ms,
            resolved=err.resolved,
            created_at=err.created_at,
        )
        for err, email, full_name in rows
    ]


@router.get("/errors/export")
async def admin_export_errors_csv(
    status_code: int | None = Query(default=None, ge=400, le=599),
    resolved: bool | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    stmt = select(ErrorLog).order_by(desc(ErrorLog.created_at)).limit(10000)
    if status_code is not None:
        stmt = stmt.where(ErrorLog.status_code == status_code)
    if resolved is not None:
        stmt = stmt.where(ErrorLog.resolved.is_(resolved))

    rows = (await db.execute(stmt)).scalars().all()

    def csv_generator():
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(
            [
                "id",
                "created_at",
                "request_id",
                "status_code",
                "method",
                "path",
                "error_type",
                "message",
                "duration_ms",
                "resolved",
                "user_id",
                "ip_address",
                "user_agent",
            ]
        )
        yield buf.getvalue()
        buf.seek(0)
        buf.truncate(0)

        for err in rows:
            writer.writerow(
                [
                    str(err.id),
                    err.created_at.isoformat() if err.created_at else "",
                    err.request_id,
                    err.status_code,
                    err.method,
                    err.path,
                    err.error_type,
                    err.message,
                    err.duration_ms if err.duration_ms is not None else "",
                    str(err.resolved).lower(),
                    str(err.user_id) if err.user_id else "",
                    err.ip_address or "",
                    err.user_agent or "",
                ]
            )
            yield buf.getvalue()
            buf.seek(0)
            buf.truncate(0)

    return StreamingResponse(
        csv_generator(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="error_logs.csv"'},
    )


@router.patch("/errors/{error_id}/resolve", response_model=AdminErrorLogRead)
async def admin_resolve_error(
    error_id: uuid.UUID,
    payload: AdminErrorResolveRequest = Body(default_factory=AdminErrorResolveRequest),
    admin_user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> AdminErrorLogRead:
    row = (
        await db.execute(
            select(ErrorLog, User.email, User.full_name)
            .outerjoin(User, User.id == ErrorLog.user_id)
            .where(ErrorLog.id == error_id)
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Xatolik qaydi topilmadi.")

    err, email, full_name = row
    err.resolved = payload.resolved
    _record_audit(
        db,
        admin_user_id=admin_user.id,
        action="resolve_error",
        target_type="error_log",
        target_id=str(err.id),
        details={"resolved": err.resolved, "path": err.path, "status_code": err.status_code},
    )
    await db.commit()
    await db.refresh(err)

    return AdminErrorLogRead(
        id=err.id,
        request_id=err.request_id,
        user_id=err.user_id,
        user_email=email,
        user_name=full_name,
        method=err.method,
        path=err.path,
        query_params=err.query_params,
        request_summary=err.request_summary,
        status_code=err.status_code,
        error_type=err.error_type,
        message=err.message,
        stack_trace=err.stack_trace,
        ip_address=err.ip_address,
        user_agent=err.user_agent,
        duration_ms=err.duration_ms,
        resolved=err.resolved,
        created_at=err.created_at,
    )


def _apply_request_log_filters(
    stmt,
    *,
    user_email: str | None,
    method: str | None,
    status_group: Literal["2xx", "4xx", "5xx"] | None,
    path: str | None,
):
    if user_email and user_email.strip():
        cleaned = user_email.strip()
        if cleaned.lower() in {"anon", "anonim", "anonymous"}:
            stmt = stmt.where(RequestLog.user_id.is_(None))
        else:
            pattern = f"%{cleaned}%"
            stmt = stmt.where(
                or_(RequestLog.user_email.ilike(pattern), RequestLog.user_name.ilike(pattern))
            )
    if method and method.strip():
        stmt = stmt.where(RequestLog.method == method.strip().upper())
    if status_group == "2xx":
        stmt = stmt.where(RequestLog.status_code >= 200, RequestLog.status_code < 300)
    elif status_group == "4xx":
        stmt = stmt.where(RequestLog.status_code >= 400, RequestLog.status_code < 500)
    elif status_group == "5xx":
        stmt = stmt.where(RequestLog.status_code >= 500, RequestLog.status_code < 600)
    if path and path.strip():
        stmt = stmt.where(RequestLog.path.ilike(f"%{path.strip()}%"))
    return stmt


@router.get("/requests", response_model=list[AdminRequestLogRead])
async def admin_list_requests(
    user_email: str | None = Query(default=None),
    method: str | None = Query(default=None),
    status_group: Literal["2xx", "4xx", "5xx"] | None = Query(default=None),
    path: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
) -> list[AdminRequestLogRead]:
    stmt = select(RequestLog).order_by(desc(RequestLog.created_at)).limit(limit)
    stmt = _apply_request_log_filters(
        stmt,
        user_email=user_email,
        method=method,
        status_group=status_group,
        path=path,
    )
    rows = (await db.execute(stmt)).scalars().all()
    return [
        AdminRequestLogRead(
            id=r.id,
            request_id=r.request_id,
            user_id=r.user_id,
            user_email=r.user_email,
            user_name=r.user_name,
            method=r.method,
            path=r.path,
            query_params=r.query_params,
            request_summary=r.request_summary,
            status_code=r.status_code,
            duration_ms=r.duration_ms,
            ip_address=r.ip_address,
            user_agent=r.user_agent,
            created_at=r.created_at,
        )
        for r in rows
    ]


@router.get("/requests/export")
async def admin_export_requests_csv(
    user_email: str | None = Query(default=None),
    method: str | None = Query(default=None),
    status_group: Literal["2xx", "4xx", "5xx"] | None = Query(default=None),
    path: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    stmt = select(RequestLog).order_by(desc(RequestLog.created_at)).limit(10000)
    stmt = _apply_request_log_filters(
        stmt,
        user_email=user_email,
        method=method,
        status_group=status_group,
        path=path,
    )
    rows = (await db.execute(stmt)).scalars().all()

    def csv_generator():
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(
            [
                "id",
                "created_at",
                "request_id",
                "user_id",
                "user_name",
                "user_email",
                "method",
                "path",
                "query_params",
                "request_summary",
                "status_code",
                "duration_ms",
                "ip_address",
                "user_agent",
            ]
        )
        yield buf.getvalue()
        buf.seek(0)
        buf.truncate(0)

        for r in rows:
            summary_str = (
                json.dumps(r.request_summary, ensure_ascii=False)
                if r.request_summary is not None
                else ""
            )
            writer.writerow(
                [
                    str(r.id),
                    r.created_at.isoformat() if r.created_at else "",
                    r.request_id,
                    str(r.user_id) if r.user_id else "",
                    r.user_name or "",
                    r.user_email or "",
                    r.method,
                    r.path,
                    r.query_params or "",
                    summary_str,
                    r.status_code,
                    r.duration_ms,
                    r.ip_address or "",
                    r.user_agent or "",
                ]
            )
            yield buf.getvalue()
            buf.seek(0)
            buf.truncate(0)

    return StreamingResponse(
        csv_generator(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="request_logs.csv"'},
    )


@router.get("/audit-logs", response_model=list[AdminAuditLogRead])
async def admin_list_audit_logs(
    limit: int = Query(default=50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
) -> list[AdminAuditLogRead]:
    rows = (
        await db.execute(
            select(AdminAuditLog, User.email, User.full_name)
            .outerjoin(User, User.id == AdminAuditLog.admin_user_id)
            .order_by(desc(AdminAuditLog.created_at))
            .limit(limit)
        )
    ).all()

    return [
        AdminAuditLogRead(
            id=log.id,
            admin_user_id=log.admin_user_id,
            admin_email=email,
            admin_name=name,
            action=log.action,
            target_type=log.target_type,
            target_id=log.target_id,
            details=log.details,
            created_at=log.created_at,
        )
        for log, email, name in rows
    ]
