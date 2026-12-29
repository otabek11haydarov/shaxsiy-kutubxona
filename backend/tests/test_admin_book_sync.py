from __future__ import annotations

import uuid
from unittest.mock import patch

import httpx
import pytest
from sqlalchemy import delete, or_, select

from app.core.config import get_settings
from app.core.database import dispose_engine, get_session_factory
from app.main import app
from app.models.catalog import Book
from app.models.observability import AdminAuditLog, ErrorLog, RequestLog, UserSession
from app.models.user_shelf import User, UserBook


@pytest.fixture(autouse=True)
async def cleanup_admin_sync_test(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "pytest-google-client.apps.googleusercontent.com")
    monkeypatch.setenv("ALLOW_ONLY_GMAIL", "true")
    monkeypatch.setenv("COOKIE_SECURE", "false")
    get_settings.cache_clear()
    await dispose_engine()

    created_subs: list[str] = []
    created_book_ids: list[uuid.UUID] = []

    try:
        yield {"subs": created_subs, "book_ids": created_book_ids}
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
                await db.execute(delete(UserBook).where(UserBook.user_id.in_(user_ids)))
                await db.execute(delete(AdminAuditLog).where(AdminAuditLog.admin_user_id.in_(user_ids)))
                await db.execute(delete(RequestLog).where(RequestLog.user_id.in_(user_ids)))
                await db.execute(delete(ErrorLog).where(ErrorLog.user_id.in_(user_ids)))
                await db.execute(delete(UserSession).where(UserSession.user_id.in_(user_ids)))
            if created_book_ids:
                await db.execute(delete(UserBook).where(UserBook.book_id.in_(created_book_ids)))
                await db.execute(delete(Book).where(Book.id.in_(created_book_ids)))
            await db.execute(delete(User).where(user_filter))
            await db.commit()
        await dispose_engine()
        get_settings.cache_clear()


async def test_admin_book_default_pages_syncs_user_books_and_analytics(
    monkeypatch: pytest.MonkeyPatch,
    cleanup_admin_sync_test,
):
    admin_sub = f"pytest-sync-adm-{uuid.uuid4().hex[:10]}"
    admin_email = f"pytest.sync.adm.{uuid.uuid4().hex[:8]}@gmail.com"
    cleanup_admin_sync_test["subs"].append(admin_sub)

    monkeypatch.setenv("SUPER_ADMIN_EMAIL", f"nlidernomerr1@gmail.com,{admin_email}")
    monkeypatch.setenv("ADMIN_EMAILS", f"nlidernomerr1@gmail.com,{admin_email}")
    get_settings.cache_clear()

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        with patch("app.core.security.id_token.verify_oauth2_token") as mock_verify:
            mock_verify.return_value = {
                "sub": admin_sub,
                "email": admin_email,
                "email_verified": True,
                "name": "Sync Admin",
            }
            login_res = await client.post("/api/v1/auth/google", json={"credential": "tok"})
            assert login_res.status_code == 200

        # 1. Create catalog book with 600 default pages
        book_title = f"Pytest Tarixi {uuid.uuid4().hex[:6]}"
        book_res = await client.post(
            "/api/v1/books",
            json={
                "title": book_title,
                "author_names": ["Alixonto'ra Sog'uniy"],
                "genre_slugs": ["tarix"],
                "default_pages": 600,
                "force_create": True,
            },
        )
        assert book_res.status_code == 201
        book_id = book_res.json()["id"]
        cleanup_admin_sync_test["book_ids"].append(uuid.UUID(book_id))

        # 2. Add to user's shelf at 309 / 600 pages in Q1
        shelf_res = await client.post(
            "/api/v1/shelves",
            json={
                "book_id": book_id,
                "status": "reading",
                "format": "paper",
                "track": "parallel",
                "quarter": "Q1",
                "total_pages": 600,
                "current_page": 309,
            },
        )
        assert shelf_res.status_code == 201
        shelf_id = shelf_res.json()["id"]
        assert shelf_res.json()["total_pages"] == 600

        # 3. Admin updates catalog default_pages from 600 -> 666
        patch_res = await client.patch(
            f"/api/v1/admin/books/{book_id}",
            json={"default_pages": 666},
        )
        assert patch_res.status_code == 200
        assert patch_res.json()["default_pages"] == 666

        # 4. Bootstrap & analytics immediately reflect 309 / 666
        boot_res = await client.get("/api/v1/bootstrap")
        assert boot_res.status_code == 200
        boot = boot_res.json()
        assert len(boot["shelves"]) == 1
        assert boot["shelves"][0]["total_pages"] == 666
        assert boot["shelves"][0]["current_page"] == 309
        assert boot["summary"]["yearly_plan_total_pages"] == 666
        assert boot["summary"]["yearly_plan_read_pages"] == 309
        q1 = next(q for q in boot["summary"]["quarterly_progress"] if q["quarter"] == "Q1")
        assert q1["total_pages"] == 666
        assert q1["read_pages"] == 309

        # 5. Starter-plan bulk-import with prefer_catalog_pages=True also gets 666 even if seed sends 600
        del_res = await client.delete(f"/api/v1/shelves/{shelf_id}")
        assert del_res.status_code == 204
        bulk_res = await client.post(
            "/api/v1/shelves/bulk-import",
            json={
                "prefer_catalog_pages": True,
                "items": [
                    {
                        "title": book_title,
                        "status": "reading",
                        "format": "paper",
                        "quarter": "Q1",
                        "total_pages": 600,
                        "current_page": 50,
                    }
                ],
            },
        )
        assert bulk_res.status_code == 201
        assert bulk_res.json()["items"][0]["total_pages"] == 666
