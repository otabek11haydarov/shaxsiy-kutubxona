from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from starlette.types import ASGIApp, Receive, Scope, Send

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


class SseBypassGZipMiddleware:
    """Applies GZipMiddleware to normal responses while bypassing SSE streams so chunks flush immediately."""

    def __init__(self, app: ASGIApp, minimum_size: int = 500) -> None:
        self.raw_app = app
        self.gzip_app = GZipMiddleware(app, minimum_size=minimum_size)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            path = str(scope.get("path", ""))
            method = str(scope.get("method", "GET")).upper()
            accept = b""
            for raw_k, raw_v in scope.get("headers") or []:
                if raw_k.lower() == b"accept":
                    accept = raw_v.lower()
                    break
            if b"text/event-stream" in accept or (
                method == "POST"
                and "/ai/chat/sessions/" in path
                and path.endswith("/messages")
            ):
                await self.raw_app(scope, receive, send)
                return
        await self.gzip_app(scope, receive, send)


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
    app.add_middleware(SseBypassGZipMiddleware, minimum_size=500)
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
