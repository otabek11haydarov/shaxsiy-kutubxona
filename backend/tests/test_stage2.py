from __future__ import annotations

import uuid
from datetime import date, timedelta
from unittest.mock import patch

import httpx
import pytest
from sqlalchemy import delete, or_, select

from app.core.config import get_settings
from app.core.database import dispose_engine, get_session_factory
from app.main import app
from app.models.catalog import Book
from app.models.observability import AdminAuditLog, ErrorLog, RequestLog, UserSession
from app.models.user_shelf import User


@pytest.fixture(autouse=True)
async def configure_test_env(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "pytest-google-client.apps.googleusercontent.com")
    monkeypatch.setenv("ALLOW_ONLY_GMAIL", "true")
    monkeypatch.setenv("COOKIE_SECURE", "false")
    get_settings.cache_clear()
    await dispose_engine()

    created_user_subs: list[str] = []
    created_book_ids: list[uuid.UUID] = []

    try:
        yield {
            "user_subs": created_user_subs,
            "book_ids": created_book_ids,
        }
    finally:
        # Guaranteed cleanup of all temporary pytest.*@gmail.com users, books, and logs
        session_factory = get_session_factory()
        async with session_factory() as db:
            user_filter = or_(
                User.google_sub.in_(created_user_subs) if created_user_subs else False,
                User.email.ilike("pytest.%@gmail.com"),
                User.google_sub.ilike("pytest-%"),
            )
            user_ids = list((await db.execute(select(User.id).where(user_filter))).scalars().all())
            if user_ids:
                await db.execute(
                    delete(AdminAuditLog).where(AdminAuditLog.admin_user_id.in_(user_ids))
                )
                await db.execute(delete(RequestLog).where(RequestLog.user_id.in_(user_ids)))
                await db.execute(delete(ErrorLog).where(ErrorLog.user_id.in_(user_ids)))
                await db.execute(delete(UserSession).where(UserSession.user_id.in_(user_ids)))

            await db.execute(
                delete(RequestLog).where(
                    or_(
                        RequestLog.user_email.ilike("pytest.%@gmail.com"),
                        RequestLog.user_agent.ilike("python-httpx%"),
                    )
                )
            )
            await db.execute(
                delete(ErrorLog).where(ErrorLog.user_agent.ilike("python-httpx%"))
            )
            if created_book_ids:
                await db.execute(delete(Book).where(Book.id.in_(created_book_ids)))
            await db.execute(delete(User).where(user_filter))
            await db.commit()
        await dispose_engine()
        get_settings.cache_clear()


def _make_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    )


async def test_google_oauth_verified_gmail_and_rejections(configure_test_env):
    sub_ok = f"pytest-sub-{uuid.uuid4().hex[:12]}"
    email_ok = f"pytest.{uuid.uuid4().hex[:10]}@gmail.com"
    configure_test_env["user_subs"].append(sub_ok)

    async with _make_client() as client:
        # 1. Unverified email -> 403 Forbidden
        with patch("app.core.security.id_token.verify_oauth2_token") as mock_verify:
            mock_verify.return_value = {
                "sub": "unverified-sub",
                "email": "unverified@gmail.com",
                "email_verified": False,
                "name": "Unverified User",
            }
            resp = await client.post("/api/v1/auth/google", json={"credential": "fake-token"})
            assert resp.status_code == 403
            assert "access_token" not in resp.cookies

        # 2. Non-Gmail email when ALLOW_ONLY_GMAIL=true -> 403 Forbidden
        with patch("app.core.security.id_token.verify_oauth2_token") as mock_verify:
            mock_verify.return_value = {
                "sub": "non-gmail-sub",
                "email": "employee@company.uz",
                "email_verified": True,
                "name": "Corporate User",
            }
            resp = await client.post("/api/v1/auth/google", json={"credential": "fake-token"})
            assert resp.status_code == 403
            assert "access_token" not in resp.cookies

        # 3. Verified @gmail.com -> 200 OK + HttpOnly SameSite=Lax cookie
        with patch("app.core.security.id_token.verify_oauth2_token") as mock_verify:
            mock_verify.return_value = {
                "sub": sub_ok,
                "email": email_ok,
                "email_verified": True,
                "name": "Otabek Test",
                "picture": "https://lh3.googleusercontent.com/test-avatar",
            }
            resp = await client.post("/api/v1/auth/google", json={"credential": "valid-token"})
            assert resp.status_code == 200
            body = resp.json()
            assert body["email"] == email_ok
            assert body["full_name"] == "Otabek Test"
            assert body["role"] == "user"
            assert body["daily_page_goal"] == 20

            set_cookie = resp.headers.get("set-cookie", "").lower()
            assert "access_token=" in set_cookie
            assert "httponly" in set_cookie
            assert "samesite=lax" in set_cookie

        # 4. GET /auth/me with cookie
        me_resp = await client.get("/api/v1/auth/me")
        assert me_resp.status_code == 200
        assert me_resp.json()["email"] == email_ok

        # 5. PATCH /auth/me updates daily_page_goal (20 -> 30)
        patch_resp = await client.patch("/api/v1/auth/me", json={"daily_page_goal": 30})
        assert patch_resp.status_code == 200
        assert patch_resp.json()["daily_page_goal"] == 30

        # 6. POST /auth/logout clears cookie -> subsequent /auth/me & /shelves return 401
        logout_resp = await client.post("/api/v1/auth/logout")
        assert logout_resp.status_code == 200
        assert (await client.get("/api/v1/auth/me")).status_code == 401
        assert (await client.get("/api/v1/shelves")).status_code == 401


async def test_shelf_crud_readers_count_and_multi_tenant_isolation(configure_test_env):
    sub_a = f"pytest-sub-a-{uuid.uuid4().hex[:10]}"
    sub_b = f"pytest-sub-b-{uuid.uuid4().hex[:10]}"
    email_a = f"pytest.a.{uuid.uuid4().hex[:8]}@gmail.com"
    email_b = f"pytest.b.{uuid.uuid4().hex[:8]}@gmail.com"
    configure_test_env["user_subs"].extend([sub_a, sub_b])

    async with _make_client() as client_a, _make_client() as client_b:
        # Login User A
        with patch("app.core.security.id_token.verify_oauth2_token") as mock_verify:
            mock_verify.return_value = {
                "sub": sub_a,
                "email": email_a,
                "email_verified": True,
                "name": "User A",
            }
            login_a = await client_a.post("/api/v1/auth/google", json={"credential": "tok-a"})
            assert login_a.status_code == 200
            user_a_id = uuid.UUID(login_a.json()["id"])

        # Login User B
        with patch("app.core.security.id_token.verify_oauth2_token") as mock_verify:
            mock_verify.return_value = {
                "sub": sub_b,
                "email": email_b,
                "email_verified": True,
                "name": "User B",
            }
            login_b = await client_b.post("/api/v1/auth/google", json={"credential": "tok-b"})
            assert login_b.status_code == 200

        # User A creates a brand-new book in global catalog (records created_by_user_id)
        unique_title = f"Pytest Stage2 Book {uuid.uuid4().hex[:8]}"
        create_book_resp = await client_a.post(
            "/api/v1/books",
            json={
                "title": unique_title,
                "author_names": ["Pytest Author"],
                "genre_slugs": ["tarix"],
                "default_pages": 220,
                "force_create": True,
            },
        )
        assert create_book_resp.status_code == 201
        book_id = uuid.UUID(create_book_resp.json()["id"])
        configure_test_env["book_ids"].append(book_id)
        assert create_book_resp.json()["readers_count"] == 0

        # Confirm created_by_user_id is recorded in DB
        async with get_session_factory()() as db:
            db_book = (await db.execute(select(Book).where(Book.id == book_id))).scalar_one()
            assert db_book.created_by_user_id == user_a_id
            assert db_book.readers_count == 0

        # User A adds book to shelf -> readers_count becomes 1
        add_resp = await client_a.post(
            "/api/v1/shelves",
            json={
                "book_id": str(book_id),
                "status": "reading",
                "format": "paper",
                "track": "main",
                "total_pages": 220,
                "current_page": 10,
            },
        )
        assert add_resp.status_code == 201
        ub_a = add_resp.json()
        ub_a_id = ub_a["id"]
        assert ub_a["started_at"] is not None

        async with get_session_factory()() as db:
            db_book = (await db.execute(select(Book).where(Book.id == book_id))).scalar_one()
            assert db_book.readers_count == 1

        # Adding duplicate book to User A's shelf -> 409 Conflict
        dup_resp = await client_a.post(
            "/api/v1/shelves",
            json={"book_id": str(book_id), "status": "want_to_read", "total_pages": 220},
        )
        assert dup_resp.status_code == 409

        # User A adds a personal quote
        quote_resp = await client_a.post(
            f"/api/v1/shelves/{ub_a_id}/quotes",
            json={"content": "Ilm nurdir.", "page_number": 12},
        )
        assert quote_resp.status_code == 201
        quote_id = quote_resp.json()["id"]

        # Strict multi-tenant isolation: User B cannot view, update, log, quote, or delete User A's records
        b_shelves = await client_b.get("/api/v1/shelves")
        assert b_shelves.status_code == 200
        assert b_shelves.json() == []

        assert (
            await client_b.patch(f"/api/v1/shelves/{ub_a_id}", json={"notes": "hacked"})
        ).status_code == 404
        assert (await client_b.delete(f"/api/v1/shelves/{ub_a_id}")).status_code == 404
        assert (
            await client_b.post(
                f"/api/v1/shelves/{ub_a_id}/log-pages",
                json={"pages_read": 5, "format": "paper"},
            )
        ).status_code == 404
        assert (
            await client_b.post(
                f"/api/v1/shelves/{ub_a_id}/quotes",
                json={"content": "Unauthorized quote"},
            )
        ).status_code == 404
        assert (await client_b.delete(f"/api/v1/quotes/{quote_id}")).status_code == 404

        # User A deletes own quote -> 204
        assert (await client_a.delete(f"/api/v1/quotes/{quote_id}")).status_code == 204

        # User A deletes own shelf entry -> 204 and readers_count decrements back to 0
        assert (await client_a.delete(f"/api/v1/shelves/{ub_a_id}")).status_code == 204
        async with get_session_factory()() as db:
            db_book = (await db.execute(select(Book).where(Book.id == book_id))).scalar_one()
            assert db_book.readers_count == 0


async def test_atomic_log_pages_streak_bulk_import_and_analytics(configure_test_env):
    sub = f"pytest-sub-logs-{uuid.uuid4().hex[:10]}"
    email = f"pytest.logs.{uuid.uuid4().hex[:8]}@gmail.com"
    configure_test_env["user_subs"].append(sub)

    async with _make_client() as client:
        with patch("app.core.security.id_token.verify_oauth2_token") as mock_verify:
            mock_verify.return_value = {
                "sub": sub,
                "email": email,
                "email_verified": True,
                "name": "Analytics Tester",
            }
            assert (await client.post("/api/v1/auth/google", json={"credential": "tok"})).status_code == 200

        # Bulk-import matching existing global book ("O'tkan kunlar") + duplicate "(Qayta mutolaa)" variant
        bulk_resp = await client.post(
            "/api/v1/shelves/bulk-import",
            json={
                "items": [
                    {
                        "title": "O'tkan kunlar",
                        "author": "Abdulla Qodiriy",
                        "genre": "O'zbek adabiyoti",
                        "status": "reading",
                        "format": "paper",
                        "track": "main",
                        "quarter": "Q1",
                        "total_pages": 100,
                        "current_page": 0,
                    },
                    {
                        "title": "O'tkan kunlar (Qayta mutolaa)",
                        "author": "Abdulla Qodiriy",
                        "genre": "O'zbek adabiyoti",
                        "status": "reserve",
                        "format": "paper",
                        "reserve_category": "paper_reread",
                        "total_pages": 100,
                        "current_page": 0,
                    },
                ]
            },
        )
        assert bulk_resp.status_code == 201
        bulk_data = bulk_resp.json()
        assert bulk_data["imported_count"] == 1
        assert bulk_data["skipped_count"] == 1
        ub_id = bulk_data["items"][0]["id"]
        global_book_id = uuid.UUID(bulk_data["items"][0]["book_id"])

        try:
            today = date.today()
            d_minus_2 = (today - timedelta(days=2)).isoformat()
            d_minus_1 = (today - timedelta(days=1)).isoformat()
            d_today = today.isoformat()

            # Log 3 consecutive days meeting daily_page_goal (20)
            r1 = await client.post(
                f"/api/v1/shelves/{ub_id}/log-pages",
                json={"pages_read": 20, "format": "paper", "log_date": d_minus_2},
            )
            assert r1.status_code == 200
            assert r1.json()["current_page"] == 20
            assert r1.json()["current_streak"] == 1

            r2 = await client.post(
                f"/api/v1/shelves/{ub_id}/log-pages",
                json={"pages_read": 25, "format": "paper", "log_date": d_minus_1},
            )
            assert r2.status_code == 200
            assert r2.json()["current_page"] == 45
            assert r2.json()["current_streak"] == 2

            r3 = await client.post(
                f"/api/v1/shelves/{ub_id}/log-pages",
                json={"pages_read": 20, "format": "paper", "log_date": d_today},
            )
            assert r3.status_code == 200
            r3_data = r3.json()
            assert r3_data["user_book_id"] == ub_id
            assert r3_data["current_page"] == 65
            assert r3_data["total_pages"] == 100
            assert r3_data["today_pages"] == 20
            assert r3_data["daily_goal"] == 20
            assert r3_data["goal_reached"] is True
            assert r3_data["current_streak"] == 3

            # Overflow test: logging 60 more pages clamps current_page at total_pages (100)
            r4 = await client.post(
                f"/api/v1/shelves/{ub_id}/log-pages",
                json={"pages_read": 60, "format": "paper", "log_date": d_today},
            )
            assert r4.status_code == 200
            assert r4.json()["current_page"] == 100
            assert r4.json()["today_pages"] == 80

            # Analytics summary check
            analytics_resp = await client.get(
                "/api/v1/analytics/summary", params={"today": d_today}
            )
            assert analytics_resp.status_code == 200
            summary = analytics_resp.json()
            assert summary["today_pages"] == 80
            assert summary["current_streak"] == 3
            assert summary["total_pages_read"] == 100
            assert len(summary["last_14_days"]) == 14
            assert len(summary["quarterly_progress"]) == 4
            assert len(summary["genre_breakdown"]) >= 1
        finally:
            # Delete shelf entry via API so global "O'tkan kunlar" readers_count returns to exact pre-test value
            await client.delete(f"/api/v1/shelves/{ub_id}")
            async with get_session_factory()() as db:
                db_book = (
                    await db.execute(select(Book).where(Book.id == global_book_id))
                ).scalar_one()
                assert db_book.readers_count >= 0


async def test_stage1_catalog_endpoints_regression():
    async with _make_client() as client:
        assert (await client.get("/api/v1/health")).status_code == 200
        search = await client.get(
            "/api/v1/books/search",
            params={"q": "otkan kunlar", "include_external": "false"},
        )
        assert search.status_code == 200
        assert len(search.json()["local_matches"]) >= 1
        assert (await client.get("/api/v1/genres")).status_code == 200
        assert (await client.get("/api/v1/authors", params={"q": "qodiriy"})).status_code == 200


async def test_vercel_and_cross_origin_cookie_flags(monkeypatch: pytest.MonkeyPatch):
    from fastapi import Response
    from app.core.security import set_auth_cookie
    from app.main import create_app

    # 1. Unified Vercel (VERCEL=1): Secure + HttpOnly + SameSite=lax + Vercel CORS origins
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setenv("COOKIE_SECURE", "false")
    monkeypatch.delenv("COOKIE_SAMESITE", raising=False)
    monkeypatch.setenv("CORS_ORIGINS", "https://shaxsiy-kutubxona.vercel.app/")
    get_settings.cache_clear()

    resp_vercel = Response()
    set_auth_cookie(resp_vercel, "dummy-jwt")
    cookie_vercel = resp_vercel.headers.get("set-cookie", "").lower()
    assert "secure" in cookie_vercel
    assert "httponly" in cookie_vercel
    assert "samesite=lax" in cookie_vercel

    vercel_app = create_app()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=vercel_app),
        base_url="http://test",
    ) as client:
        for origin in (
            "https://shaxsiy-kutubxona.vercel.app",
            "https://shaxsiy-kutubxona-git-main.vercel.app",
        ):
            preflight = await client.options(
                "/api/v1/auth/google",
                headers={
                    "Origin": origin,
                    "Access-Control-Request-Method": "POST",
                },
            )
            assert preflight.status_code == 200
            assert preflight.headers.get("access-control-allow-origin") == origin
            assert preflight.headers.get("access-control-allow-credentials") == "true"

    # 2. External HTTPS FastAPI backend serving Vercel frontend (COOKIE_SECURE=true, VERCEL unset):
    #    Secure + HttpOnly + SameSite=none so cross-origin credentials:'include' works
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.setenv("COOKIE_SECURE", "true")
    monkeypatch.delenv("COOKIE_SAMESITE", raising=False)
    get_settings.cache_clear()

    resp_ext = Response()
    set_auth_cookie(resp_ext, "dummy-jwt")
    cookie_ext = resp_ext.headers.get("set-cookie", "").lower()
    assert "secure" in cookie_ext
    assert "httponly" in cookie_ext
    assert "samesite=none" in cookie_ext

