from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.models.catalog import Genre
from app.schemas.catalog import GenreRead

router = APIRouter(prefix="/genres", tags=["genres"])


@router.get("", response_model=list[GenreRead])
async def list_genres(
    flat: bool = False,
    db: AsyncSession = Depends(get_db),
) -> list[GenreRead]:
    rows = (
        await db.execute(select(Genre).order_by(Genre.name_uz.asc()))
    ).scalars().all()

    if flat:
        return [
            GenreRead(
                id=g.id,
                slug=g.slug,
                name_uz=g.name_uz,
                name_en=g.name_en,
                parent_id=g.parent_id,
                children=[],
            )
            for g in rows
        ]

    nodes: dict[str, GenreRead] = {
        str(g.id): GenreRead(
            id=g.id,
            slug=g.slug,
            name_uz=g.name_uz,
            name_en=g.name_en,
            parent_id=g.parent_id,
            children=[],
        )
        for g in rows
    }

    roots: list[GenreRead] = []
    for g in rows:
        node = nodes[str(g.id)]
        if g.parent_id and str(g.parent_id) in nodes:
            nodes[str(g.parent_id)].children.append(node)
        else:
            roots.append(node)

    return roots
