from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import (
    clear_auth_cookie,
    create_access_token,
    get_current_user,
    set_auth_cookie,
    verify_google_credential,
)
from app.models.user_shelf import User, UserRole
from app.schemas.user_shelf import GoogleAuthRequest, UserRead, UserUpdateRequest

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/google", response_model=UserRead)
async def google_login(
    payload: GoogleAuthRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> UserRead:
    identity = await verify_google_credential(payload.credential)
    now = datetime.now(timezone.utc)

    user = (
        await db.execute(select(User).where(User.google_sub == identity["google_sub"]))
    ).scalar_one_or_none()

    if user is None:
        user = (
            await db.execute(select(User).where(User.email == identity["email"]))
        ).scalar_one_or_none()

    if user is None:
        user = User(
            email=identity["email"],
            google_sub=identity["google_sub"],
            full_name=identity["full_name"],
            avatar_url=identity["avatar_url"],
            is_verified=True,
            role=UserRole.user,
            daily_page_goal=20,
            last_login_at=now,
        )
        db.add(user)
    else:
        user.google_sub = identity["google_sub"]
        user.email = identity["email"]
        user.full_name = identity["full_name"]
        user.avatar_url = identity["avatar_url"]
        user.is_verified = True
        user.last_login_at = now

    await db.commit()
    await db.refresh(user)

    token = create_access_token(user.id)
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
async def logout(response: Response) -> dict[str, str]:
    clear_auth_cookie(response)
    return {"status": "ok"}
