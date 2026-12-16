from __future__ import annotations

import os
from collections.abc import AsyncGenerator

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.pool import NullPool

from app.core.config import get_settings


class Base(DeclarativeBase):
    pass


_engine: AsyncEngine | None = None
_session_factory: async_sessionmaker[AsyncSession] | None = None


def get_engine() -> AsyncEngine:
    global _engine, _session_factory
    if _engine is None:
        settings = get_settings()
        if not settings.has_database_config:
            raise RuntimeError(
                "DATABASE_URL is not configured in backend/.env. "
                "Please set DATABASE_URL before connecting to PostgreSQL."
            )
        # statement_cache_size=0 ensures compatibility with both Supabase direct (5432)
        # and Supavisor/PgBouncer transaction pooler (6543) connections.
        # On Vercel serverless (VERCEL=1), NullPool prevents event-loop reuse errors
        # across invocations and relies on Supabase Supavisor server-side pooling.
        engine_kwargs: dict[str, object] = {
            "echo": False,
            "connect_args": {"statement_cache_size": 0},
        }
        if os.getenv("VERCEL") == "1":
            engine_kwargs["poolclass"] = NullPool
        else:
            engine_kwargs["pool_pre_ping"] = True

        _engine = create_async_engine(settings.async_database_url, **engine_kwargs)
        _session_factory = async_sessionmaker(
            bind=_engine,
            class_=AsyncSession,
            expire_on_commit=False,
            autoflush=False,
        )
    return _engine


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    get_engine()
    assert _session_factory is not None
    return _session_factory


async def dispose_engine() -> None:
    global _engine, _session_factory
    if _engine is not None:
        await _engine.dispose()
        _engine = None
        _session_factory = None


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    try:
        session_factory = get_session_factory()
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc

    async with session_factory() as session:
        yield session
