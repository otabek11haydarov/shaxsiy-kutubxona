from __future__ import annotations

import asyncio
import time
from typing import Any

import httpx
from supabase import Client, ClientOptions, create_client

from app.core.config import get_settings
from app.models.catalog import CoverSource

MAX_COVER_SIZE_BYTES = 5 * 1024 * 1024  # 5 MB
MIN_COVER_SIZE_BYTES = 512

_supabase_client: Client | None = None
_bucket_verified: bool = False


def validate_image_magic_bytes(data: bytes) -> tuple[str, str]:
    """
    Validate raw image bytes via file signature (magic bytes) and size limits.
    Returns (file_extension, mime_type) or raises ValueError.
    """
    if len(data) > MAX_COVER_SIZE_BYTES:
        raise ValueError("Rasm hajmi 5 MB dan oshmasligi kerak.")
    if len(data) < MIN_COVER_SIZE_BYTES:
        raise ValueError("Fayl hajmi juda kichik yoki buzilgan rasm.")

    # JPEG: FF D8 FF
    if data[:3] == b"\xff\xd8\xff":
        return ("jpg", "image/jpeg")
    # PNG: 89 50 4E 47 0D 0A 1A 0A
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ("png", "image/png")
    # WebP: RIFF....WEBP
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ("webp", "image/webp")

    raise ValueError("Faqat JPEG, PNG yoki WebP formatidagi haqiqiy rasmlar qabul qilinadi.")


def _get_supabase_client() -> Client:
    global _supabase_client
    if _supabase_client is None:
        settings = get_settings()
        if not settings.has_supabase_storage_config:
            raise RuntimeError(
                "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in backend/.env."
            )
        http_client = httpx.Client(
            http2=False,
            follow_redirects=True,
            timeout=httpx.Timeout(30.0),
        )
        _supabase_client = create_client(
            settings.supabase_url,
            settings.effective_supabase_service_key,
            options=ClientOptions(httpx_client=http_client),
        )
    return _supabase_client


def _ensure_bucket_sync() -> None:
    global _bucket_verified
    if _bucket_verified:
        return
    settings = get_settings()
    bucket_name = settings.supabase_storage_bucket
    client = _get_supabase_client()

    buckets = client.storage.list_buckets()
    existing_names = {
        getattr(b, "name", None) or (b.get("name") if isinstance(b, dict) else None)
        for b in buckets
    }
    if bucket_name not in existing_names:
        client.storage.create_bucket(
            bucket_name,
            options={
                "public": True,
                "file_size_limit": MAX_COVER_SIZE_BYTES,
                "allowed_mime_types": ["image/jpeg", "image/png", "image/webp"],
            },
        )
    _bucket_verified = True


def _upload_cover_sync(object_path: str, data: bytes, mime_type: str) -> str:
    _ensure_bucket_sync()
    settings = get_settings()
    bucket_name = settings.supabase_storage_bucket
    client = _get_supabase_client()

    storage_bucket = client.storage.from_(bucket_name)
    last_exc: Exception | None = None
    for attempt in range(3):
        try:
            storage_bucket.upload(
                path=object_path,
                file=data,
                file_options={
                    "content-type": mime_type,
                    "upsert": "true",
                    "cache-control": "31536000",
                },
            )
            last_exc = None
            break
        except httpx.TransportError as exc:
            last_exc = exc
            if attempt < 2:
                time.sleep(0.5 * (attempt + 1))
    if last_exc is not None:
        raise last_exc
    public_url: Any = storage_bucket.get_public_url(object_path)
    if isinstance(public_url, dict):
        return str(public_url.get("publicUrl") or public_url.get("public_url") or "")
    return str(public_url)


async def ensure_bucket_exists() -> None:
    await asyncio.to_thread(_ensure_bucket_sync)


async def upload_cover_bytes(
    book_id: str,
    data: bytes,
    content_type: str | None = None,
) -> str:
    """
    Validate magic bytes and upload cover image bytes to Supabase Storage `book-covers`
    without blocking the FastAPI async event loop. Returns permanent public URL.
    """
    ext, detected_mime = validate_image_magic_bytes(data)
    mime = detected_mime if not content_type else detected_mime
    object_path = f"{book_id}.{ext}"
    raw_url = await asyncio.to_thread(_upload_cover_sync, object_path, data, mime)
    base_url = raw_url.split("?")[0]
    return f"{base_url}?v={int(time.time())}"


async def mirror_external_cover(
    book_id: str,
    external_url: str,
    preferred_source: CoverSource | None = None,
) -> tuple[str, CoverSource] | None:
    """
    Download an external cover image via httpx.AsyncClient, validate magic bytes,
    and mirror it into Supabase Storage so books.cover_url never hotlinks third-party URLs.
    """
    settings = get_settings()
    if not settings.has_supabase_storage_config or not external_url:
        return None

    try:
        async with httpx.AsyncClient(
            follow_redirects=True,
            timeout=httpx.Timeout(12.0),
            headers={"User-Agent": "ShaxsiyKutubxonaBackend/1.0"},
        ) as client:
            response = await client.get(external_url)
            if response.status_code != 200:
                return None
            raw = response.content

        public_url = await upload_cover_bytes(book_id, raw)
        if preferred_source and preferred_source != CoverSource.none:
            source = preferred_source
        elif "googleapis.com" in external_url or "googleusercontent.com" in external_url:
            source = CoverSource.google_books
        elif "openlibrary.org" in external_url:
            source = CoverSource.open_library
        else:
            source = CoverSource.user_upload
        return (public_url, source)
    except Exception:
        return None
