from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1 import (
    admin,
    ai_chat,
    ai_planner,
    analytics,
    auth,
    authors,
    books,
    bootstrap,
    genres,
    reels,
    shelves,
)
from app.core.database import get_db
from app.schemas.catalog import HealthResponse

api_router = APIRouter()
api_router.include_router(auth.router)
api_router.include_router(bootstrap.router)
api_router.include_router(shelves.router)
api_router.include_router(shelves.quotes_router)
api_router.include_router(analytics.router)
api_router.include_router(ai_planner.router)
api_router.include_router(ai_chat.router)
api_router.include_router(admin.router)
api_router.include_router(reels.router)
api_router.include_router(books.router)
api_router.include_router(genres.router)
api_router.include_router(authors.router)


@api_router.get("/health", response_model=HealthResponse, tags=["health"])
async def health_check(db: AsyncSession = Depends(get_db)) -> HealthResponse:
    try:
        await db.execute(select(literal(1)))
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Ma'lumotlar bazasiga ulanib bo'lmadi: {exc}",
        ) from exc
    return HealthResponse(status="ok", database="connected")
