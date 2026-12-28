from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import (
    ACCESS_TOKEN_COOKIE,
    clear_auth_cookie,
    create_access_token,
    decode_access_token,
    derive_device_label,
    extract_client_ip,
    get_current_user,
    set_auth_cookie,
    verify_google_credential,
)
from app.models.observability import UserSession
from app.models.user_shelf import User, UserRole
from app.schemas.user_shelf import GoogleAuthRequest, UserRead, UserUpdateRequest

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/google", response_model=UserRead)
async def google_login(
    payload: GoogleAuthRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> UserRead:
    identity = await verify_google_credential(payload.credential)
    settings = get_settings()
    now = datetime.now(timezone.utc)
    email_lower = identity["email"].lower()
    is_configured_super_admin = email_lower in settings.super_admin_email_set
    is_configured_admin = email_lower in settings.admin_email_set

    user = (
        await db.execute(select(User).where(User.google_sub == identity["google_sub"]))
    ).scalar_one_or_none()

    if user is None:
        user = (
            await db.execute(select(User).where(User.email == identity["email"]))
        ).scalar_one_or_none()

    if user is not None and not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Hisobingiz administrator tomonidan bloklangan.",
        )

    if user is None:
        initial_role = (
            UserRole.super_admin
            if is_configured_super_admin
            else (UserRole.admin if is_configured_admin else UserRole.user)
        )
        user = User(
            email=identity["email"],
            google_sub=identity["google_sub"],
            full_name=identity["full_name"],
            avatar_url=identity["avatar_url"],
            is_verified=True,
            is_active=True,
            role=initial_role,
            daily_page_goal=20,
            last_login_at=now,
        )
        db.add(user)
        await db.flush()
    else:
        user.google_sub = identity["google_sub"]
        user.email = identity["email"]
        user.full_name = identity["full_name"]
        user.avatar_url = identity["avatar_url"]
        user.is_verified = True
        if is_configured_super_admin:
            user.role = UserRole.super_admin
        elif is_configured_admin and user.role != UserRole.super_admin:
            user.role = UserRole.admin
        user.last_login_at = now

    jti = uuid.uuid4().hex
    user_agent = request.headers.get("user-agent")
    ip_address = extract_client_ip(
        request.headers,
        request.client.host if request.client else None,
    )
    session_row = UserSession(
        user_id=user.id,
        jti=jti,
        ip_address=ip_address,
        user_agent=user_agent,
        device_label=derive_device_label(user_agent),
        created_at=now,
        last_seen_at=now,
        expires_at=now + timedelta(days=settings.jwt_expire_days),
    )
    db.add(session_row)

    await db.commit()
    await db.refresh(user)

    request.state.user_id = user.id
    request.state.user_email = user.email
    request.state.user_name = user.full_name
    request.state.session_jti = jti

    token = create_access_token(user.id, jti=jti)
    set_auth_cookie(response, token)
    return UserRead.model_validate(user)


@router.get("/me", response_model=UserRead)
async def get_me(current_user: User = Depends(get_current_user)) -> UserRead:
    return UserRead.model_validate(current_user)


@router.patch("/me", response_model=UserRead)
async def update_me(
    payload: UserUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> UserRead:
    current_user.daily_page_goal = payload.daily_page_goal
    await db.commit()
    await db.refresh(current_user)
    return UserRead.model_validate(current_user)


@router.post("/logout")
async def logout(
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    token = request.cookies.get(ACCESS_TOKEN_COOKIE)
    if token:
        try:
            _user_id, jti = decode_access_token(token)
            await db.execute(
                update(UserSession)
                .where(UserSession.jti == jti, UserSession.revoked_at.is_(None))
                .values(revoked_at=datetime.now(timezone.utc))
            )
            await db.commit()
        except Exception:
            # Always proceed to clear cookie even if token was already expired/invalid
            pass

    clear_auth_cookie(response)
    return {"status": "ok"}
