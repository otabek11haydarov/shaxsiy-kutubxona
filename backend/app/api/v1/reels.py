from __future__ import annotations

import asyncio
import shutil
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
    status,
)
from sqlalchemy import desc, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db, get_session_factory
from app.core.security import require_super_admin
from app.middleware.observability import scrub_sensitive_text
from app.models.reels import ReelJob, ReelJobStatus
from app.models.user_shelf import User
from app.schemas.reels import (
    ReelGenerateResponse,
    ReelJobRead,
    ReelManualCommentRequest,
    ReelManualCommentResponse,
    ReelPublishRequest,
    ReelPublishResponse,
    ReelTelegramPublishResponse,
    ReelUploadResponse,
)
from app.services.reels_service import (
    MAX_REEL_UPLOAD_BYTES,
    build_default_caption,
    format_telegram_html_caption,
    post_instagram_comment,
    post_telegram_comment,
    publish_instagram_reel,
    publish_telegram_video,
    render_book_reel,
    upload_to_supabase_storage,
)

MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024  # 10 MB
MAX_MUSIC_UPLOAD_BYTES = 25 * 1024 * 1024  # 25 MB
ALLOWED_AUDIO_EXTENSIONS = {".mp3", ".wav", ".mp4", ".m4a", ".aac", ".ogg"}

router = APIRouter(
    prefix="/reels",
    tags=["reels"],
    dependencies=[Depends(require_super_admin)],
)


def _scrub_reel_error(raw_message: str) -> str:
    """Redact all configured backend secrets and token patterns from error messages."""
    settings = get_settings()
    cleaned = raw_message
    for secret in (
        settings.ig_access_token,
        settings.telegram_bot_token,
        settings.effective_supabase_service_key,
        settings.jwt_secret_key,
        settings.gemini_api_key,
    ):
        if secret and secret.strip():
            cleaned = cleaned.replace(secret.strip(), "[REDACTED]")
    return scrub_sensitive_text(cleaned, max_len=2000)


def _serialize_reel_job(job: ReelJob) -> ReelJobRead:
    return ReelJobRead(
        id=job.id,
        job_id=job.id,
        user_id=job.user_id,
        book_title=job.book_title,
        author=job.author,
        quote=job.quote,
        caption=job.caption,
        status=job.status,
        video_url=job.video_url,
        ig_media_id=job.ig_media_id,
        tg_message_id=job.tg_message_id,
        tg_published_at=job.tg_published_at,
        comment_text=job.comment_text,
        ig_comment_id=job.ig_comment_id,
        tg_comment_message_id=job.tg_comment_message_id,
        hook_text=job.hook_text,
        hook_duration_ms=job.hook_duration_ms if job.hook_duration_ms is not None else 2500,
        thumb_offset_ms=job.thumb_offset_ms if job.thumb_offset_ms is not None else 0,
        error_message=job.error_message,
        created_at=job.created_at,
        updated_at=job.updated_at,
    )


def _detect_image_extension(data: bytes) -> str:
    if len(data) < 12:
        raise ValueError("Rasm fayli bo'sh yoki buzilgan.")
    if data[:3] == b"\xff\xd8\xff":
        return ".jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    raise ValueError("Faqat JPEG, PNG yoki WebP formatidagi rasmlar qabul qilinadi.")


def _validate_mp4_header(header: bytes, filename: str | None, content_type: str | None) -> None:
    ext = Path(filename or "").suffix.lower()
    if ext and ext != ".mp4" and (content_type or "").lower() != "video/mp4":
        raise ValueError("Faqat .mp4 formatidagi video fayllar qabul qilinadi.")
    if len(header) < 12 or b"ftyp" not in header[:32]:
        raise ValueError("Faqat haqiqiy .mp4 formatidagi video fayllar qabul qilinadi.")


async def fail_stale_reel_jobs() -> int:
    """Mark any queued/rendering reel jobs left behind by a container restart as failed."""
    try:
        session_factory = get_session_factory()
        async with session_factory() as db:
            res = await db.execute(
                update(ReelJob)
                .where(
                    ReelJob.status.in_(
                        [ReelJobStatus.queued.value, ReelJobStatus.rendering.value]
                    )
                )
                .values(
                    status=ReelJobStatus.failed.value,
                    error_message=(
                        "Server qayta ishga tushgani sababli render jarayoni to'xtatildi. "
                        "Iltimos, qayta urinib ko'ring."
                    ),
                    updated_at=datetime.now(timezone.utc),
                )
            )
            await db.commit()
            return int(res.rowcount or 0)
    except Exception:
        return 0


async def process_reel_generation_job(
    *,
    job_id: uuid.UUID,
    temp_dir: Path,
    image_path: Path,
    music_path: Path | None,
    quote: str,
    book_title: str,
    author: str,
    duration: float,
    music_start: float,
    hook_text: str | None = None,
    hook_duration_ms: int = 2500,
) -> None:
    """Background worker: renders MP4 via FFmpeg, uploads to Supabase Storage, cleans temp files."""
    session_factory = get_session_factory()
    output_path = temp_dir / f"{job_id}.mp4"
    try:
        async with session_factory() as db:
            job = (await db.execute(select(ReelJob).where(ReelJob.id == job_id))).scalar_one_or_none()
            if job is None:
                return
            job.status = ReelJobStatus.rendering.value
            job.error_message = None
            job.updated_at = datetime.now(timezone.utc)
            await db.commit()

        await asyncio.to_thread(
            render_book_reel,
            image_path,
            music_path,
            output_path,
            quote=quote,
            book_title=book_title,
            author=author,
            duration=duration,
            music_start=music_start,
            hook_text=hook_text,
            hook_duration_ms=hook_duration_ms,
        )

        video_url = await asyncio.to_thread(
            upload_to_supabase_storage,
            output_path,
            f"{job_id}.mp4",
        )

        async with session_factory() as db:
            job = (await db.execute(select(ReelJob).where(ReelJob.id == job_id))).scalar_one_or_none()
            if job is not None:
                job.status = ReelJobStatus.ready.value
                job.video_url = video_url
                job.error_message = None
                job.updated_at = datetime.now(timezone.utc)
                await db.commit()
    except Exception as exc:
        raw_err = _scrub_reel_error(str(exc) or type(exc).__name__)
        async with session_factory() as db:
            job = (await db.execute(select(ReelJob).where(ReelJob.id == job_id))).scalar_one_or_none()
            if job is not None:
                job.status = ReelJobStatus.failed.value
                job.error_message = raw_err[:2000]
                job.updated_at = datetime.now(timezone.utc)
                await db.commit()
    finally:
        # Always clean temporary image, audio, overlay, and rendered video files
        shutil.rmtree(temp_dir, ignore_errors=True)


@router.post("/upload", response_model=ReelUploadResponse)
async def upload_ready_reel(
    video: UploadFile = File(...),
    caption: str = Form(default="", max_length=2200),
    quote: str | None = Form(default=None, max_length=1500),
    book_title: str | None = Form(default=None, max_length=255),
    author: str | None = Form(default=None, max_length=255),
    comment_text: str | None = Form(default=None, max_length=2200),
    thumb_offset_ms: int = Form(default=0),
    hook_text: str | None = Form(default=None),
    current_user: User = Depends(require_super_admin),
    db: AsyncSession = Depends(get_db),
) -> ReelUploadResponse:
    """Upload a pre-rendered .mp4 directly to Supabase Storage (no FFmpeg, zero OOM)."""
    if int(thumb_offset_ms) < 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="thumb_offset_ms 0 yoki undan katta butun son bo'lishi kerak.",
        )
    cleaned_hook = (hook_text or "").strip() or None
    if cleaned_hook and len(cleaned_hook) > 90:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Hook matni 90 ta belgidan oshmasligi kerak.",
        )

    job_id = uuid.uuid4()
    temp_dir = Path(tempfile.mkdtemp(prefix=f"reel_up_{job_id.hex[:10]}_"))
    temp_video_path = temp_dir / f"{job_id}.mp4"

    try:
        total_bytes = 0
        header_checked = False
        with temp_video_path.open("wb") as out_f:
            while True:
                chunk = await video.read(65536)
                if not chunk:
                    break
                if not header_checked:
                    try:
                        _validate_mp4_header(chunk, video.filename, video.content_type)
                    except ValueError as exc:
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail=str(exc),
                        ) from exc
                    header_checked = True
                total_bytes += len(chunk)
                if total_bytes > MAX_REEL_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        detail="Video fayli hajmi 50 MB dan oshmasligi kerak.",
                    )
                out_f.write(chunk)

        if total_bytes == 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Video fayli bo'sh. Iltimos, haqiqiy .mp4 fayl tanlang.",
            )

        video_url = await asyncio.to_thread(
            upload_to_supabase_storage,
            temp_video_path,
            f"{job_id}.mp4",
        )
    except HTTPException:
        raise
    except Exception as exc:
        err_msg = _scrub_reel_error(
            str(exc) or "Videoni Supabase Storage'ga yuklab bo'lmadi."
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=err_msg[:500],
        ) from exc
    finally:
        await video.close()
        shutil.rmtree(temp_dir, ignore_errors=True)

    fallback_stem = Path(video.filename or "").stem.strip()[:255]
    resolved_title = (book_title or "").strip() or fallback_stem or "Tayyor Reel"
    resolved_author = (author or "").strip()
    resolved_caption = (caption or "").strip()
    resolved_quote = (quote or "").strip()
    resolved_comment = (comment_text or "").strip() or None

    job = ReelJob(
        id=job_id,
        user_id=current_user.id,
        book_title=resolved_title,
        author=resolved_author,
        quote=resolved_quote,
        caption=resolved_caption,
        comment_text=resolved_comment,
        hook_text=cleaned_hook,
        thumb_offset_ms=int(thumb_offset_ms),
        status=ReelJobStatus.ready.value,
        video_url=video_url,
    )
    db.add(job)
    await db.commit()

    return ReelUploadResponse(
        job_id=job_id,
        status=ReelJobStatus.ready.value,
        video_url=video_url,
    )


@router.post("/generate", response_model=ReelGenerateResponse, status_code=status.HTTP_202_ACCEPTED)
async def generate_reel(
    background_tasks: BackgroundTasks,
    image: UploadFile = File(...),
    music: UploadFile | None = File(default=None),
    quote: str = Form(..., min_length=1, max_length=1500),
    book_title: str = Form(..., min_length=1, max_length=255),
    author: str = Form(..., min_length=1, max_length=255),
    duration: float = Form(default=10.0, ge=7.0, le=15.0),
    music_start: float = Form(default=0.0, ge=0.0, le=3600.0),
    caption: str | None = Form(default=None, max_length=2200),
    comment_text: str | None = Form(default=None, max_length=2200),
    hook_text: str | None = Form(default=None),
    hook_duration_ms: int = Form(default=2500),
    thumb_offset_ms: int = Form(default=0),
    current_user: User = Depends(require_super_admin),
    db: AsyncSession = Depends(get_db),
) -> ReelGenerateResponse:
    cleaned_quote = quote.strip()
    cleaned_title = book_title.strip()
    cleaned_author = author.strip()
    if not cleaned_quote or not cleaned_title or not cleaned_author:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Iqtibos, kitob nomi va muallif maydonlari to'ldirilishi shart.",
        )

    cleaned_hook = (hook_text or "").strip() or None
    if cleaned_hook and len(cleaned_hook) > 90:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Hook matni 90 ta belgidan oshmasligi kerak.",
        )
    clamped_hook_duration_ms = max(1000, min(4000, int(hook_duration_ms)))
    if int(thumb_offset_ms) < 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="thumb_offset_ms 0 yoki undan katta butun son bo'lishi kerak.",
        )

    image_bytes = await image.read(MAX_IMAGE_UPLOAD_BYTES + 1)
    if len(image_bytes) > MAX_IMAGE_UPLOAD_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Kitob rasmi hajmi 10 MB dan oshmasligi kerak.",
        )
    try:
        image_ext = _detect_image_extension(image_bytes)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    music_bytes: bytes | None = None
    music_ext = ".mp3"
    if music is not None and (music.filename or "").strip():
        music_ext = Path(music.filename or "audio.mp3").suffix.lower()
        if music_ext not in ALLOWED_AUDIO_EXTENSIONS:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Musiqa fayli .mp3, .wav, .mp4, .m4a, .aac yoki .ogg formatida bo'lishi kerak.",
            )
        music_bytes = await music.read(MAX_MUSIC_UPLOAD_BYTES + 1)
        if len(music_bytes) > MAX_MUSIC_UPLOAD_BYTES:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail="Musiqa fayli hajmi 25 MB dan oshmasligi kerak.",
            )
        if len(music_bytes) == 0:
            music_bytes = None

    resolved_caption = (
        caption.strip()
        if caption and caption.strip()
        else build_default_caption(cleaned_quote, cleaned_title, cleaned_author)
    )

    job_id = uuid.uuid4()
    temp_dir = Path(tempfile.mkdtemp(prefix=f"reel_{job_id.hex[:10]}_"))
    try:
        image_path = temp_dir / f"source{image_ext}"
        image_path.write_bytes(image_bytes)

        music_path: Path | None = None
        if music_bytes is not None:
            music_path = temp_dir / f"music{music_ext}"
            music_path.write_bytes(music_bytes)

        job = ReelJob(
            id=job_id,
            user_id=current_user.id,
            book_title=cleaned_title,
            author=cleaned_author,
            quote=cleaned_quote,
            caption=resolved_caption,
            comment_text=(comment_text or "").strip() or None,
            hook_text=cleaned_hook,
            hook_duration_ms=clamped_hook_duration_ms,
            thumb_offset_ms=int(thumb_offset_ms),
            status=ReelJobStatus.queued.value,
        )
        db.add(job)
        await db.commit()
    except Exception:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise

    background_tasks.add_task(
        process_reel_generation_job,
        job_id=job_id,
        temp_dir=temp_dir,
        image_path=image_path,
        music_path=music_path,
        quote=cleaned_quote,
        book_title=cleaned_title,
        author=cleaned_author,
        duration=duration,
        music_start=music_start,
        hook_text=cleaned_hook,
        hook_duration_ms=clamped_hook_duration_ms,
    )

    return ReelGenerateResponse(job_id=job_id, status=ReelJobStatus.queued.value)


@router.get("/jobs", response_model=list[ReelJobRead])
async def list_reel_jobs(
    limit: int = Query(default=30, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
) -> list[ReelJobRead]:
    rows = (
        await db.execute(
            select(ReelJob).order_by(desc(ReelJob.created_at)).limit(limit)
        )
    ).scalars().all()
    return [_serialize_reel_job(row) for row in rows]


@router.get("/jobs/{job_id}", response_model=ReelJobRead)
async def get_reel_job(
    job_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
) -> ReelJobRead:
    job = (await db.execute(select(ReelJob).where(ReelJob.id == job_id))).scalar_one_or_none()
    if job is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Reel topshirig'i topilmadi.",
        )
    return _serialize_reel_job(job)


@router.post(
    "/jobs/{job_id}/publish",
    response_model=ReelPublishResponse,
    response_model_exclude_none=True,
)
async def publish_reel_job(
    job_id: uuid.UUID,
    payload: ReelPublishRequest | None = None,
    db: AsyncSession = Depends(get_db),
) -> ReelPublishResponse:
    job = (await db.execute(select(ReelJob).where(ReelJob.id == job_id))).scalar_one_or_none()
    if job is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Reel topshirig'i topilmadi.",
        )

    if job.status != ReelJobStatus.ready.value or not job.video_url:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Faqat tayyor (ready) holatidagi va video havolasi mavjud Reel ni nashr qilish mumkin.",
        )

    if payload is not None:
        if payload.caption is not None:
            job.caption = payload.caption.strip()
        if payload.comment_text is not None:
            job.comment_text = payload.comment_text.strip() or None
        if payload.thumb_offset_ms is not None:
            if int(payload.thumb_offset_ms) < 0:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="thumb_offset_ms 0 yoki undan katta butun son bo'lishi kerak.",
                )
            job.thumb_offset_ms = int(payload.thumb_offset_ms)

    effective_thumb_offset_ms = int(job.thumb_offset_ms or 0)

    job.status = ReelJobStatus.publishing.value
    job.error_message = None
    job.updated_at = datetime.now(timezone.utc)
    await db.commit()

    try:
        ig_media_id = await publish_instagram_reel(
            video_url=job.video_url,
            caption=job.caption or "",
            thumb_offset_ms=effective_thumb_offset_ms,
        )
    except Exception as exc:
        err_msg = _scrub_reel_error(str(exc) or "Instagram nashr qilishda xatolik yuz berdi.")
        job.status = ReelJobStatus.ready.value
        job.error_message = err_msg[:2000]
        job.updated_at = datetime.now(timezone.utc)
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=err_msg,
        ) from exc

    job.status = ReelJobStatus.published.value
    job.ig_media_id = ig_media_id
    job.error_message = None
    job.updated_at = datetime.now(timezone.utc)
    await db.commit()

    # Best-effort auto-comment on Instagram (never fail the published Reel if comment permission is missing)
    ig_comment_id: str | None = None
    comment_pinned: bool | None = None
    pin_note: str | None = None
    comment_error: str | None = None
    effective_comment = (job.comment_text or "").strip()
    if effective_comment and not job.ig_comment_id:
        try:
            settings = get_settings()
            comment_res = await post_instagram_comment(
                ig_media_id=ig_media_id,
                access_token=settings.ig_access_token,
                message=effective_comment,
            )
            ig_comment_id = str(comment_res["ig_comment_id"])
            comment_pinned = bool(comment_res.get("pinned", False))
            pin_note = comment_res.get("pin_note")
            job.ig_comment_id = ig_comment_id
            job.updated_at = datetime.now(timezone.utc)
            await db.commit()
        except Exception as c_exc:
            comment_error = _scrub_reel_error(str(c_exc))[:400]

    return ReelPublishResponse(
        status=job.status,
        ig_media_id=ig_media_id,
        ig_comment_id=ig_comment_id,
        comment_pinned=comment_pinned,
        pin_note=pin_note,
        comment_error=comment_error,
    )


@router.post(
    "/jobs/{job_id}/publish-telegram",
    response_model=ReelTelegramPublishResponse,
    response_model_exclude_none=True,
)
async def publish_reel_job_telegram(
    job_id: uuid.UUID,
    payload: ReelPublishRequest | None = None,
    db: AsyncSession = Depends(get_db),
) -> ReelTelegramPublishResponse:
    job = (await db.execute(select(ReelJob).where(ReelJob.id == job_id))).scalar_one_or_none()
    if job is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Reel topshirig'i topilmadi.",
        )

    if not job.video_url or job.status not in {
        ReelJobStatus.ready.value,
        ReelJobStatus.published.value,
    }:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Faqat tayyor (ready) holatidagi va video havolasi mavjud Reel ni Telegram'ga joylash mumkin.",
        )

    if payload is not None:
        if payload.caption is not None:
            job.caption = payload.caption.strip()
        if payload.quote is not None:
            job.quote = payload.quote.strip()
        if payload.book_title is not None and payload.book_title.strip():
            job.book_title = payload.book_title.strip()
        if payload.author is not None:
            job.author = payload.author.strip()
        if payload.comment_text is not None:
            job.comment_text = payload.comment_text.strip() or None

    effective_quote = (job.quote or "").strip()
    effective_title = (job.book_title or "").strip()
    effective_author = (job.author or "").strip()
    if (
        effective_title == "Tayyor Reel"
        and not (payload and payload.book_title)
        and not effective_quote
        and not effective_author
    ):
        effective_title = ""

    effective_caption = (job.caption or "").strip()
    html_caption = format_telegram_html_caption(
        quote=effective_quote,
        book_title=effective_title,
        author=effective_author,
        caption=effective_caption,
    )

    settings = get_settings()
    try:
        tg_message_id = await publish_telegram_video(
            settings.telegram_bot_token,
            settings.telegram_channel_id,
            job.video_url,
            html_caption,
            parse_mode="HTML",
            plain_caption=effective_caption,
        )
    except Exception as exc:
        err_msg = _scrub_reel_error(
            str(exc) or "Telegram kanalga yuborishda xatolik yuz berdi."
        )
        job.error_message = err_msg[:2000]
        job.updated_at = datetime.now(timezone.utc)
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=err_msg,
        ) from exc

    now = datetime.now(timezone.utc)
    job.tg_message_id = str(tg_message_id)
    job.tg_published_at = now
    job.error_message = None
    job.updated_at = now
    await db.commit()

    # Best-effort auto-comment & optional pin on Telegram
    tg_comment_message_id: str | None = None
    comment_pinned: bool | None = None
    pin_note: str | None = None
    comment_error: str | None = None
    effective_comment = (job.comment_text or "").strip()
    want_pin = bool(payload.pin_telegram_comment) if payload is not None else False
    if effective_comment and not job.tg_comment_message_id:
        try:
            tg_comment_res = await post_telegram_comment(
                settings.telegram_bot_token,
                settings.telegram_channel_id,
                effective_comment,
                reply_to_message_id=tg_message_id,
                pin=want_pin,
            )
            tg_comment_message_id = str(tg_comment_res["tg_comment_message_id"])
            comment_pinned = bool(tg_comment_res.get("pinned", False))
            pin_note = tg_comment_res.get("pin_note")
            job.tg_comment_message_id = tg_comment_message_id
            job.updated_at = datetime.now(timezone.utc)
            await db.commit()
        except Exception as c_exc:
            comment_error = _scrub_reel_error(str(c_exc))[:400]

    return ReelTelegramPublishResponse(
        status="published_telegram",
        tg_message_id=str(tg_message_id),
        tg_comment_message_id=tg_comment_message_id,
        comment_pinned=comment_pinned,
        pin_note=pin_note,
        comment_error=comment_error,
    )


@router.post("/jobs/{job_id}/comment", response_model=ReelManualCommentResponse)
async def post_reel_job_comment(
    job_id: uuid.UUID,
    payload: ReelManualCommentRequest,
    db: AsyncSession = Depends(get_db),
) -> ReelManualCommentResponse:
    """Standalone manual comment / retry endpoint for an already-published Reel."""
    job = (await db.execute(select(ReelJob).where(ReelJob.id == job_id))).scalar_one_or_none()
    if job is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Reel topshirig'i topilmadi.",
        )

    cleaned_comment = payload.comment_text.strip()
    if not cleaned_comment:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Izoh matni bo'sh bo'lishi mumkin emas.",
        )

    settings = get_settings()
    if payload.platform == "instagram":
        if not job.ig_media_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Ushbu Reel hali Instagram'ga joylanmagan.",
            )
        try:
            res = await post_instagram_comment(
                ig_media_id=job.ig_media_id,
                access_token=settings.ig_access_token,
                message=cleaned_comment,
            )
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=_scrub_reel_error(str(exc)),
            ) from exc

        job.comment_text = cleaned_comment
        job.ig_comment_id = str(res["ig_comment_id"])
        job.updated_at = datetime.now(timezone.utc)
        await db.commit()
        return ReelManualCommentResponse(
            platform="instagram",
            ig_comment_id=job.ig_comment_id,
            pinned=False,
            pin_note=res.get("pin_note"),
        )

    # platform == "telegram"
    if not job.tg_message_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ushbu Reel hali Telegram kanalga joylanmagan.",
        )
    try:
        res = await post_telegram_comment(
            settings.telegram_bot_token,
            settings.telegram_channel_id,
            cleaned_comment,
            reply_to_message_id=job.tg_message_id,
            pin=payload.pin,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=_scrub_reel_error(str(exc)),
        ) from exc

    job.comment_text = cleaned_comment
    job.tg_comment_message_id = str(res["tg_comment_message_id"])
    job.updated_at = datetime.now(timezone.utc)
    await db.commit()
    return ReelManualCommentResponse(
        platform="telegram",
        tg_comment_message_id=job.tg_comment_message_id,
        pinned=bool(res.get("pinned", False)),
        pin_note=res.get("pin_note"),
    )
