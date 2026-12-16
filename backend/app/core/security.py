from __future__ import annotations

import asyncio
import uuid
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
from app.models.user_shelf import User

ACCESS_TOKEN_COOKIE = "access_token"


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


def create_access_token(user_id: uuid.UUID) -> str:
    settings = get_settings()
    secret = _require_jwt_secret()
    now = datetime.now(timezone.utc)
    exp = now + timedelta(days=settings.jwt_expire_days)
    payload = {
        "sub": str(user_id),
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    return jwt.encode(payload, secret, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str) -> uuid.UUID:
    settings = get_settings()
    secret = _require_jwt_secret()
    try:
        payload = jwt.decode(
            token,
            secret,
            algorithms=[settings.jwt_algorithm],
            options={"require": ["sub", "exp"]},
        )
        return uuid.UUID(str(payload["sub"]))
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

    user_id = decode_access_token(token)
    user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Foydalanuvchi topilmadi. Qayta kiring.",
        )
    return user


async def get_optional_current_user(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> User | None:
    token = request.cookies.get(ACCESS_TOKEN_COOKIE)
    if not token:
        return None
    try:
        user_id = decode_access_token(token)
    except HTTPException:
        return None
    return (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
