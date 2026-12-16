from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy import desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.normalize import normalize_text
from app.models.catalog import Author
from app.schemas.catalog import AuthorRead

router = APIRouter(prefix="/authors", tags=["authors"])


@router.get("", response_model=list[AuthorRead])
async def list_authors(
    q: str = Query(default="", description="Muallif ismi bo'yicha qidiruv"),
    limit: int = Query(default=20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
) -> list[AuthorRead]:
    norm_q = normalize_text(q)
    if not norm_q:
        rows = (
            await db.execute(select(Author).order_by(Author.name.asc()).limit(limit))
        ).scalars().all()
        return [AuthorRead.model_validate(a) for a in rows]

    sim = func.similarity(Author.normalized_name, norm_q).label("sim")
    stmt = (
        select(Author)
        .where(
            or_(
                sim > 0.2,
                Author.normalized_name.ilike(f"%{norm_q}%"),
            )
        )
        .order_by(desc(sim), Author.name.asc())
        .limit(limit)
    )
    rows = (await db.execute(stmt)).scalars().all()
    return [AuthorRead.model_validate(a) for a in rows]
