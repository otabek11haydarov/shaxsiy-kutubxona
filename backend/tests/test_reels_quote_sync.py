from __future__ import annotations

import uuid
from unittest.mock import patch

import httpx
import pytest
from sqlalchemy import delete, or_, select

from app.core.config import get_settings
from app.core.database import dispose_engine, get_session_factory
from app.main import app
from app.models.observability import ErrorLog, RequestLog, UserSession
from app.models.user_shelf import BookQuote, User, UserBook


@pytest.fixture(autouse=True)
async def cleanup_quote_sync_tests(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "pytest-google-client.apps.googleusercontent.com")
    monkeypatch.setenv("ALLOW_ONLY_GMAIL", "true")
    monkeypatch.setenv("COOKIE_SECURE", "false")
    get_settings.cache_clear()
    await dispose_engine()

    created_subs: list[str] = []
    try:
        yield {"subs": created_subs}
    finally:
        sf = get_session_factory()
        async with sf() as db:
            user_filter = or_(
                User.google_sub.in_(created_subs) if created_subs else False,
                User.email.ilike("pytest.%@gmail.com"),
                User.google_sub.ilike("pytest-%"),
            )
            user_ids = list((await db.execute(select(User.id).where(user_filter))).scalars().all())
            if user_ids:
                ub_ids = list(
                    (await db.execute(select(UserBook.id).where(UserBook.user_id.in_(user_ids))))
                    .scalars()
                    .all()
                )
                if ub_ids:
                    await db.execute(delete(BookQuote).where(BookQuote.user_book_id.in_(ub_ids)))
                await db.execute(delete(UserBook).where(UserBook.user_id.in_(user_ids)))
                await db.execute(delete(RequestLog).where(RequestLog.user_id.in_(user_ids)))
                await db.execute(delete(ErrorLog).where(ErrorLog.user_id.in_(user_ids)))
                await db.execute(delete(UserSession).where(UserSession.user_id.in_(user_ids)))
            await db.execute(delete(User).where(user_filter))
            await db.commit()
        await dispose_engine()
        get_settings.cache_clear()


async def test_duplicate_safe_quote_creation_on_shelves_quotes(cleanup_quote_sync_tests):
    sub = f"pytest-qsync-{uuid.uuid4().hex[:10]}"
    email = f"pytest.qsync.{uuid.uuid4().hex[:8]}@gmail.com"
    cleanup_quote_sync_tests["subs"].append(sub)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        with patch("app.core.security.id_token.verify_oauth2_token") as mock_verify:
            mock_verify.return_value = {
                "sub": sub,
                "email": email,
                "email_verified": True,
                "name": "Quote Sync User",
            }
            assert (await client.post("/api/v1/auth/google", json={"credential": f"tok-{sub}"})).status_code == 200

        search_res = await client.get(
            "/api/v1/books/search",
            params={"q": "O'tkan kunlar", "include_external": "false"},
        )
        assert search_res.status_code == 200
        book_id = search_res.json()["local_matches"][0]["id"]

        shelf_res = await client.post(
            "/api/v1/shelves",
            json={
                "book_id": book_id,
                "status": "reading",
                "format": "paper",
                "total_pages": 380,
                "current_page": 40,
            },
        )
        assert shelf_res.status_code == 201
        ub_id = shelf_res.json()["id"]

        # 1. Empty / whitespace-only content -> 422
        empty_res = await client.post(
            f"/api/v1/shelves/{ub_id}/quotes",
            json={"content": "    "},
        )
        assert empty_res.status_code == 422

        # 2. First save -> 201 Created, already_exists=False
        first_res = await client.post(
            f"/api/v1/shelves/{ub_id}/quotes",
            json={"content": "  Ilm   nurdir,  jaholat zulmatdir.  ", "page_number": 15},
        )
        assert first_res.status_code == 201
        first_data = first_res.json()
        assert first_data["content"] == "Ilm   nurdir,  jaholat zulmatdir."
        assert first_data["already_exists"] is False

        # 3. Duplicate save (different casing, collapsed whitespace, outer guillemets) -> 200 OK, same ID, already_exists=True
        dup_res = await client.post(
            f"/api/v1/shelves/{ub_id}/quotes",
            json={"content": "«ILM NURDIR, JAHOLAT ZULMATDIR.»"},
        )
        assert dup_res.status_code == 200
        dup_data = dup_res.json()
        assert dup_data["id"] == first_data["id"]
        assert dup_data["already_exists"] is True

        # 4. Shelf contains strictly 1 quote (zero duplicates)
        shelves = (await client.get("/api/v1/shelves")).json()
        target = next(s for s in shelves if s["id"] == ub_id)
        assert len(target["quotes"]) == 1
        assert target["quotes"][0]["id"] == first_data["id"]
