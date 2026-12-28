from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from app.api.v1 import reels
from app.api.v1.router import api_router
from app.core.config import get_settings
from app.core.database import dispose_engine
from app.middleware.observability import ObservabilityMiddleware


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await reels.fail_stale_reel_jobs()
    yield
    await dispose_engine()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="Shaxsiy Kutubxona — Catalog, Shelves, Observability & Admin API (Stage 3)",
        version="3.0.0",
        description=(
            "Global kitob katalogi, pg_trgm qidiruv, Google OAuth 2.0 (jti HttpOnly sessiyalar), "
            "shaxsiy javonlar, bootstrap optimizatsiya, xatolik loglari va Admin Panel API."
        ),
        lifespan=lifespan,
    )

    # Middleware execution order (last added = outermost):
    # CORSMiddleware (outermost) -> GZipMiddleware -> ObservabilityMiddleware -> Routes
    app.add_middleware(ObservabilityMiddleware)
    app.add_middleware(GZipMiddleware, minimum_size=500)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_origin_regex=settings.cors_origin_regex or None,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.api_route("/", methods=["GET", "HEAD"], include_in_schema=False)
    async def root_health() -> dict[str, str]:
        return {"service": "Shaxsiy Kutubxona API", "status": "ok"}

    app.include_router(api_router, prefix="/api/v1")
    app.include_router(reels.router, prefix="/api")
    return app


app = create_app()
