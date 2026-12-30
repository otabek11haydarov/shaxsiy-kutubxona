from __future__ import annotations

import json
import uuid
from collections.abc import AsyncGenerator
from datetime import datetime, timezone
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.config import get_settings
from app.core.database import get_db, get_session_factory
from app.core.security import get_current_user, is_admin_user
from app.models.ai_chat import AiChatMessage, AiChatSession, ChatMessageRole
from app.models.catalog import Book, BookAuthor, BookGenre
from app.models.user_shelf import ShelfStatus, User, UserBook
from app.schemas.ai_chat import (
    AiChatBookBrief,
    AiChatMessageResponse,
    AiChatQuotaResponse,
    AiChatSendMessageRequest,
    AiChatSessionCreateRequest,
    AiChatSessionResponse,
)
from app.services.ai_chat import (
    build_chat_system_prompt,
    build_gemini_history_contents,
)
from app.services.gemini_client import (
    DEFAULT_GEMINI_MODEL,
    AiUpstreamOverloadedError,
    scrub_api_key,
    stream_chat_with_fallback,
)

router = APIRouter(prefix="/ai/chat", tags=["ai-chat"])

_DEFAULT_GENERAL_TITLES = {"Kutubxona bo'yicha suhbat", "General Library Chat"}


def _default_general_title(language: Literal["uz", "en"]) -> str:
    return "General Library Chat" if language == "en" else "Kutubxona bo'yicha suhbat"


def _primary_author_name(book: Book) -> str:
    names = [
        ba.author.name
        for ba in getattr(book, "book_authors", []) or []
        if getattr(ba, "author", None) is not None and ba.author.name
    ]
    return ", ".join(dict.fromkeys(names)) or "Noma'lum muallif"


def _serialize_session(
    session: AiChatSession,
    user_books_by_book_id: dict[uuid.UUID, UserBook],
) -> AiChatSessionResponse:
    book_brief: AiChatBookBrief | None = None
    if session.book is not None:
        ub = user_books_by_book_id.get(session.book.id)
        book_brief = AiChatBookBrief(
            id=session.book.id,
            title=session.book.title,
            author=_primary_author_name(session.book),
            cover_url=session.book.cover_url,
            shelf_status=ub.status.value if ub is not None else None,
            current_page=ub.current_page if ub is not None else None,
            total_pages=ub.total_pages if ub is not None else session.book.default_pages,
        )
    return AiChatSessionResponse(
        id=session.id,
        book_id=session.book_id,
        title=session.title,
        language=session.language,
        book=book_brief,
        created_at=session.created_at,
        updated_at=session.updated_at,
    )


async def _compute_chat_quota(db: AsyncSession, current_user: User) -> AiChatQuotaResponse:
    settings = get_settings()
    daily_limit = max(1, int(settings.ai_chat_daily_limit_per_user))
    is_unlimited = is_admin_user(current_user)
    today_start_utc = datetime.now(timezone.utc).replace(
        hour=0, minute=0, second=0, microsecond=0
    )

    used_today = int(
        (
            await db.execute(
                select(func.count(AiChatMessage.id))
                .join(AiChatSession, AiChatSession.id == AiChatMessage.session_id)
                .where(
                    AiChatSession.user_id == current_user.id,
                    AiChatMessage.role == ChatMessageRole.user,
                    AiChatMessage.created_at >= today_start_utc,
                )
            )
        ).scalar_one()
        or 0
    )
    remaining_today = daily_limit if is_unlimited else max(0, daily_limit - used_today)
    return AiChatQuotaResponse(
        daily_limit=daily_limit,
        used_today=used_today,
        remaining_today=remaining_today,
        is_unlimited=is_unlimited,
    )


async def _load_library_summary(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    language: Literal["uz", "en"],
) -> dict[str, Any]:
    rows = (
        await db.execute(
            select(UserBook)
            .options(
                selectinload(UserBook.book)
                .selectinload(Book.book_authors)
                .selectinload(BookAuthor.author),
                selectinload(UserBook.book)
                .selectinload(Book.book_genres)
                .selectinload(BookGenre.genre),
                selectinload(UserBook.quotes),
            )
            .where(UserBook.user_id == user_id)
            .order_by(desc(UserBook.updated_at))
            .limit(120)
        )
    ).scalars().all()

    reading: list[dict[str, Any]] = []
    completed: list[dict[str, Any]] = []
    want_to_read: list[dict[str, Any]] = []
    quotes: list[dict[str, str]] = []

    for ub in rows:
        if ub.book is None:
            continue
        author = _primary_author_name(ub.book)
        sorted_genres = sorted(
            [bg for bg in ub.book.book_genres if bg.genre is not None],
            key=lambda bg: (not bg.is_primary, bg.genre.slug),
        )
        genre_label = (
            (
                sorted_genres[0].genre.name_en
                if language == "en" and sorted_genres[0].genre.name_en
                else sorted_genres[0].genre.name_uz
            )
            if sorted_genres
            else ("General" if language == "en" else "Umumiy")
        )
        item = {
            "title": ub.book.title,
            "author": author,
            "genre": genre_label,
            "current_page": ub.current_page,
            "total_pages": ub.total_pages,
            "rating": ub.rating,
            "quarter": ub.quarter.value if ub.quarter else None,
            "notes": (ub.notes or "").strip(),
        }
        if ub.status == ShelfStatus.reading:
            reading.append(item)
        elif ub.status == ShelfStatus.completed:
            completed.append(item)
        elif ub.status == ShelfStatus.want_to_read:
            want_to_read.append(item)

        for q in ub.quotes[:3]:
            if q.content and q.content.strip():
                quotes.append({"book_title": ub.book.title, "content": q.content.strip()})

    return {
        "reading": reading,
        "completed": completed,
        "want_to_read": want_to_read,
        "quotes": quotes,
    }


@router.get("/quota", response_model=AiChatQuotaResponse)
async def get_ai_chat_quota(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> AiChatQuotaResponse:
    return await _compute_chat_quota(db, current_user)


@router.get("/sessions", response_model=list[AiChatSessionResponse])
async def list_ai_chat_sessions(
    book_id: uuid.UUID | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[AiChatSessionResponse]:
    stmt = (
        select(AiChatSession)
        .options(
            selectinload(AiChatSession.book)
            .selectinload(Book.book_authors)
            .selectinload(BookAuthor.author)
        )
        .where(AiChatSession.user_id == current_user.id)
        .order_by(desc(AiChatSession.updated_at))
        .limit(100)
    )
    if book_id is not None:
        stmt = stmt.where(AiChatSession.book_id == book_id)

    sessions = list((await db.execute(stmt)).scalars().all())
    book_ids = [s.book_id for s in sessions if s.book_id is not None]
    user_books_by_book_id: dict[uuid.UUID, UserBook] = {}
    if book_ids:
        ub_rows = (
            await db.execute(
                select(UserBook).where(
                    UserBook.user_id == current_user.id,
                    UserBook.book_id.in_(book_ids),
                )
            )
        ).scalars().all()
        user_books_by_book_id = {ub.book_id: ub for ub in ub_rows}

    return [_serialize_session(s, user_books_by_book_id) for s in sessions]


@router.post(
    "/sessions",
    response_model=AiChatSessionResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_ai_chat_session(
    payload: AiChatSessionCreateRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> AiChatSessionResponse:
    book: Book | None = None
    if payload.book_id is not None:
        book = (
            await db.execute(
                select(Book)
                .options(
                    selectinload(Book.book_authors).selectinload(BookAuthor.author),
                )
                .where(Book.id == payload.book_id, Book.deleted_at.is_(None))
            )
        ).scalar_one_or_none()
        if book is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Kitob topilmadi." if payload.language == "uz" else "Book not found.",
            )

    title = payload.title or (
        book.title[:200] if book is not None else _default_general_title(payload.language)
    )
    session = AiChatSession(
        user_id=current_user.id,
        book_id=book.id if book is not None else None,
        title=title,
        language=payload.language,
    )
    db.add(session)
    await db.commit()
    await db.refresh(session)

    user_books_by_book_id: dict[uuid.UUID, UserBook] = {}
    if book is not None:
        session.book = book
        ub = (
            await db.execute(
                select(UserBook).where(
                    UserBook.user_id == current_user.id,
                    UserBook.book_id == book.id,
                )
            )
        ).scalar_one_or_none()
        if ub is not None:
            user_books_by_book_id[book.id] = ub

    return _serialize_session(session, user_books_by_book_id)


@router.get("/sessions/{session_id}/messages", response_model=list[AiChatMessageResponse])
async def list_ai_chat_messages(
    session_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[AiChatMessageResponse]:
    session = (
        await db.execute(
            select(AiChatSession).where(
                AiChatSession.id == session_id,
                AiChatSession.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if session is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Suhbat topilmadi.",
        )

    rows = (
        await db.execute(
            select(AiChatMessage)
            .where(AiChatMessage.session_id == session.id)
            .order_by(AiChatMessage.created_at.asc())
        )
    ).scalars().all()

    return [
        AiChatMessageResponse(
            id=m.id,
            session_id=m.session_id,
            role=m.role.value,  # type: ignore[arg-type]
            content=m.content,
            model_used=m.model_used,
            created_at=m.created_at,
        )
        for m in rows
    ]


@router.delete("/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_ai_chat_session(
    session_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    session = (
        await db.execute(
            select(AiChatSession).where(
                AiChatSession.id == session_id,
                AiChatSession.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if session is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Suhbat topilmadi.",
        )

    await db.delete(session)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/sessions/{session_id}/messages")
async def send_ai_chat_message(
    session_id: uuid.UUID,
    payload: AiChatSendMessageRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    session = (
        await db.execute(
            select(AiChatSession)
            .options(
                selectinload(AiChatSession.book)
                .selectinload(Book.book_authors)
                .selectinload(BookAuthor.author),
                selectinload(AiChatSession.book)
                .selectinload(Book.book_genres)
                .selectinload(BookGenre.genre),
            )
            .where(
                AiChatSession.id == session_id,
                AiChatSession.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if session is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Suhbat topilmadi." if payload.language == "uz" else "Chat session not found.",
        )

    settings = get_settings()
    if not settings.has_gemini_config:
        msg = (
            "AI Suhbat xizmati hali sozlanmagan (GEMINI_API_KEY kiritilmagan)."
            if payload.language == "uz"
            else "AI Chat service is not configured yet (GEMINI_API_KEY is missing)."
        )
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=msg)

    quota = await _compute_chat_quota(db, current_user)
    if not quota.is_unlimited and quota.used_today >= quota.daily_limit:
        detail = (
            f"Kunlik AI suhbat limiti tugadi ({quota.daily_limit}/{quota.daily_limit}). Ertaga qayta urinib ko'ring."
            if payload.language == "uz"
            else f"Daily AI chat limit reached ({quota.daily_limit}/{quota.daily_limit}). Please try again tomorrow."
        )
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=detail)

    # Load prior conversation history (last 16 messages)
    prior_messages = list(
        (
            await db.execute(
                select(AiChatMessage)
                .where(AiChatMessage.session_id == session.id)
                .order_by(AiChatMessage.created_at.asc())
            )
        ).scalars().all()
    )

    user_book: UserBook | None = None
    quotes = []
    if session.book is not None:
        user_book = (
            await db.execute(
                select(UserBook)
                .options(selectinload(UserBook.quotes))
                .where(
                    UserBook.user_id == current_user.id,
                    UserBook.book_id == session.book.id,
                )
            )
        ).scalar_one_or_none()
        if user_book is not None:
            quotes = list(user_book.quotes)

    library_summary = await _load_library_summary(
        db,
        user_id=current_user.id,
        language=payload.language,
    )

    system_instruction = build_chat_system_prompt(
        user=current_user,
        book=session.book,
        user_book=user_book,
        quotes=quotes,
        library_summary=library_summary,
        language=payload.language,
    )
    contents = build_gemini_history_contents(prior_messages, payload.content, max_history=16)

    # Persist user message and update session before streaming begins
    now_utc = datetime.now(timezone.utc)
    user_msg = AiChatMessage(
        session_id=session.id,
        role=ChatMessageRole.user,
        content=payload.content,
    )
    db.add(user_msg)
    session.language = payload.language
    session.updated_at = now_utc
    if (
        session.book_id is None
        and len(prior_messages) == 0
        and session.title in _DEFAULT_GENERAL_TITLES
    ):
        snippet = payload.content.replace("\n", " ").strip()
        if len(snippet) > 64:
            snippet = snippet[:61].rstrip() + "..."
        if snippet:
            session.title = snippet
    await db.commit()

    api_key = settings.gemini_api_key.strip()
    model_name = (
        (settings.gemini_model or DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
    )
    target_session_id = session.id
    req_language = payload.language
    remaining_after = (
        quota.daily_limit
        if quota.is_unlimited
        else max(0, quota.daily_limit - (quota.used_today + 1))
    )

    async def event_generator() -> AsyncGenerator[str, None]:
        chunks: list[str] = []
        used_model = model_name
        try:
            async for event_type, text_or_model in stream_chat_with_fallback(
                api_key=api_key,
                model_name=model_name,
                system_instruction=system_instruction,
                contents=contents,
                temperature=0.55,
            ):
                if event_type == "delta":
                    chunks.append(text_or_model)
                    frame = json.dumps(
                        {"type": "delta", "text": text_or_model},
                        ensure_ascii=False,
                    )
                    yield f"data: {frame}\n\n"
                elif event_type == "done":
                    used_model = text_or_model

            full_content = "".join(chunks).strip()
            if not full_content:
                raise RuntimeError("Gemini bo'sh javob qaytardi.")

            # Persist assistant message in a short-lived DB session
            sf = get_session_factory()
            async with sf() as write_db:
                assistant_msg = AiChatMessage(
                    session_id=target_session_id,
                    role=ChatMessageRole.assistant,
                    content=full_content,
                    model_used=used_model[:64],
                )
                write_db.add(assistant_msg)
                sess_row = (
                    await write_db.execute(
                        select(AiChatSession).where(AiChatSession.id == target_session_id)
                    )
                ).scalar_one_or_none()
                if sess_row is not None:
                    sess_row.updated_at = datetime.now(timezone.utc)
                await write_db.commit()
                await write_db.refresh(assistant_msg)
                saved_msg_id = str(assistant_msg.id)

            done_frame = json.dumps(
                {
                    "type": "done",
                    "message_id": saved_msg_id,
                    "model_used": used_model,
                    "remaining_today": remaining_after,
                },
                ensure_ascii=False,
            )
            yield f"data: {done_frame}\n\n"
        except AiUpstreamOverloadedError:
            err_detail = (
                "Google AI serverlarida hozir yuqori yuklama kuzatilmoqda. Iltimos, 10–15 soniyadan so'ng qayta urinib ko'ring."
                if req_language == "uz"
                else "Google AI servers are experiencing temporary high demand. Please try again in 10–15 seconds."
            )
            err_frame = json.dumps(
                {"type": "error", "detail": err_detail},
                ensure_ascii=False,
            )
            yield f"data: {err_frame}\n\n"
        except Exception as exc:
            safe_msg = scrub_api_key(str(exc), api_key)[:300]
            err_detail = (
                f"AI javobini yaratishda xatolik yuz berdi: {safe_msg}"
                if req_language == "uz"
                else f"Failed to generate AI response: {safe_msg}"
            )
            err_frame = json.dumps(
                {"type": "error", "detail": err_detail},
                ensure_ascii=False,
            )
            yield f"data: {err_frame}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
