from __future__ import annotations

import asyncio
import uuid
from collections.abc import Mapping
from datetime import datetime, timedelta, timezone
from typing import Any

import jwt
from fastapi import Depends, HTTPException, Request, Response, status
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token
from jwt import InvalidTokenError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db
from app.models.observability import UserSession
from app.models.user_shelf import User, UserRole

ACCESS_TOKEN_COOKIE = "access_token"
SESSION_LAST_SEEN_THROTTLE = timedelta(minutes=5)


def extract_client_ip(
    headers: Mapping[str, str],
    client_host: str | None = None,
) -> str | None:
    """Extract client IP from proxy headers (X-Forwarded-For / X-Real-IP) or socket peer."""
    xff = headers.get("x-forwarded-for") or headers.get("X-Forwarded-For")
    if xff:
        first_ip = xff.split(",")[0].strip()
        if first_ip:
            return first_ip[:45]
    real_ip = headers.get("x-real-ip") or headers.get("X-Real-IP")
    if real_ip and real_ip.strip():
        return real_ip.strip()[:45]
    if client_host and client_host.strip():
        return client_host.strip()[:45]
    return None


def derive_device_label(user_agent: str | None) -> str:
    """Derive a concise human-readable device/browser label from User-Agent."""
    ua = (user_agent or "").strip()
    if not ua:
        return "Noma'lum qurilma"

    ua_low = ua.lower()
    if "edg/" in ua_low or "edga/" in ua_low or "edgios/" in ua_low:
        browser = "Edge"
    elif "opr/" in ua_low or "opera" in ua_low:
        browser = "Opera"
    elif "firefox/" in ua_low or "fxios/" in ua_low:
        browser = "Firefox"
    elif "chrome/" in ua_low or "crios/" in ua_low:
        browser = "Chrome"
    elif "safari/" in ua_low:
        browser = "Safari"
    elif "python-httpx" in ua_low or "httpx" in ua_low:
        browser = "HTTPX"
    elif "curl/" in ua_low:
        browser = "cURL"
    else:
        browser = "Brauzer"

    if "iphone" in ua_low or "ipad" in ua_low or "ios" in ua_low:
        os_name = "iOS"
    elif "android" in ua_low:
        os_name = "Android"
    elif "windows" in ua_low:
        os_name = "Windows"
    elif "mac os x" in ua_low or "macintosh" in ua_low:
        os_name = "macOS"
    elif "linux" in ua_low:
        os_name = "Linux"
    else:
        os_name = "Desktop/Client"

    return f"{browser} · {os_name}"[:100]


async def verify_google_credential(credential: str) -> dict[str, Any]:
    """
    Verify a Google Identity Services ID token and strictly enforce verified Gmail accounts.
    """
    settings = get_settings()
    if not settings.has_google_oauth_config:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "GOOGLE_CLIENT_ID backend/.env faylida sozlanmagan. "
                "Google Cloud Console dan OAuth Client ID olib sozlang."
            ),
        )

    cleaned_token = credential.strip()
    if not cleaned_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google credential tokeni bo'sh.",
        )

    try:
        idinfo = await asyncio.to_thread(
            id_token.verify_oauth2_token,
            cleaned_token,
            google_requests.Request(),
            settings.google_client_id.strip(),
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google autentifikatsiya tokeni yaroqsiz yoki muddati tugagan.",
        ) from exc

    google_sub = str(idinfo.get("sub") or "").strip()
    if not google_sub:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google hisob identifikatori (sub) topilmadi.",
        )

    email = str(idinfo.get("email") or "").strip().lower()
    email_verified = idinfo.get("email_verified") is True
    if not email or not email_verified:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Google hisobingizdagi email manzili tasdiqlanmagan.",
        )

    if settings.allow_only_gmail and not email.endswith("@gmail.com"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Faqat tasdiqlangan @gmail.com hisobi orqali kirish mumkin.",
        )

    raw_name = str(idinfo.get("name") or email.split("@")[0]).strip()
    full_name = (raw_name or "Kitobxon")[:150]
    raw_picture = idinfo.get("picture")
    avatar_url = str(raw_picture).strip() if raw_picture else None

    return {
        "google_sub": google_sub,
        "email": email,
        "full_name": full_name,
        "avatar_url": avatar_url,
    }


def _require_jwt_secret() -> str:
    secret = get_settings().jwt_secret_key.strip()
    if not secret or "<" in secret:
        raise RuntimeError(
            "JWT_SECRET_KEY is not configured in backend/.env. "
            "Generate a 64-character hex secret before issuing JWTs."
        )
    return secret


def create_access_token(user_id: uuid.UUID, jti: str | None = None) -> str:
    settings = get_settings()
    secret = _require_jwt_secret()
    now = datetime.now(timezone.utc)
    exp = now + timedelta(days=settings.jwt_expire_days)
    payload = {
        "sub": str(user_id),
        "jti": jti or uuid.uuid4().hex,
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    return jwt.encode(payload, secret, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str) -> tuple[uuid.UUID, str]:
    settings = get_settings()
    secret = _require_jwt_secret()
    try:
        payload = jwt.decode(
            token,
            secret,
            algorithms=[settings.jwt_algorithm],
            options={"require": ["sub", "exp", "jti"]},
        )
        user_id = uuid.UUID(str(payload["sub"]))
        jti = str(payload["jti"]).strip()
        if not jti:
            raise ValueError("Missing jti")
        return user_id, jti
    except (InvalidTokenError, KeyError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sessiya muddati tugagan yoki yaroqsiz. Qayta kiring.",
        ) from exc


def set_auth_cookie(response: Response, token: str) -> None:
    settings = get_settings()
    response.set_cookie(
        key=ACCESS_TOKEN_COOKIE,
        value=token,
        httponly=True,
        secure=settings.effective_cookie_secure,
        samesite=settings.effective_cookie_samesite,
        max_age=settings.jwt_expire_days * 24 * 60 * 60,
        path="/",
    )


def clear_auth_cookie(response: Response) -> None:
    settings = get_settings()
    response.delete_cookie(
        key=ACCESS_TOKEN_COOKIE,
        httponly=True,
        secure=settings.effective_cookie_secure,
        samesite=settings.effective_cookie_samesite,
        path="/",
    )


async def get_current_user(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> User:
    token = request.cookies.get(ACCESS_TOKEN_COOKIE)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Tizimga kirish talab qilinadi.",
        )

    user_id, jti = decode_access_token(token)
    now = datetime.now(timezone.utc)

    row = (
        await db.execute(
            select(User, UserSession)
            .join(UserSession, UserSession.user_id == User.id)
            .where(User.id == user_id, UserSession.jti == jti)
        )
    ).one_or_none()

    if row is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sessiya topilmadi yoki bekor qilingan. Qayta kiring.",
        )

    user, session = row
    if session.revoked_at is not None or session.expires_at <= now:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sessiya muddati tugagan yoki bekor qilingan. Qayta kiring.",
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Hisobingiz administrator tomonidan bloklangan.",
        )

    # Server-side fallback: always keep SUPER_ADMIN_EMAIL promoted to super_admin
    settings = get_settings()
    needs_commit = False
    if user.email.strip().lower() in settings.super_admin_email_set and user.role != UserRole.super_admin:
        user.role = UserRole.super_admin
        needs_commit = True

    request.state.user_id = user.id
    request.state.user_email = user.email
    request.state.user_name = user.full_name
    request.state.session_jti = jti

    # Throttle last_seen_at writes to avoid write amplification on rapid requests
    if now - session.last_seen_at > SESSION_LAST_SEEN_THROTTLE:
        session.last_seen_at = now
        needs_commit = True

    if needs_commit:
        await db.commit()

    return user


async def get_optional_current_user(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> User | None:
    token = request.cookies.get(ACCESS_TOKEN_COOKIE)
    if not token:
        return None
    try:
        return await get_current_user(request=request, db=db)
    except HTTPException:
        return None


def is_super_admin_user(user: User) -> bool:
    settings = get_settings()
    return user.role == UserRole.super_admin or (
        bool(user.email) and user.email.strip().lower() in settings.super_admin_email_set
    )


def is_admin_user(user: User) -> bool:
    return is_super_admin_user(user) or user.role == UserRole.admin


async def require_admin(
    current_user: User = Depends(get_current_user),
) -> User:
    if not is_admin_user(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bu amalni faqat administratorlar bajarishi mumkin.",
        )
    return current_user


async def require_super_admin(
    current_user: User = Depends(get_current_user),
) -> User:
    if not is_super_admin_user(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bu bo'lim faqat Super Admin huquqiga ega foydalanuvchi uchun ruxsat etilgan.",
        )
    return current_user
