from __future__ import annotations

import csv
import io
import uuid
from datetime import date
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
async def configure_stage3_test_env(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "pytest-google-client.apps.googleusercontent.com")
    monkeypatch.setenv("ALLOW_ONLY_GMAIL", "true")
    monkeypatch.setenv("COOKIE_SECURE", "false")
    get_settings.cache_clear()
    await dispose_engine()

    created_user_subs: list[str] = []
    created_book_ids: list[uuid.UUID] = []
    created_error_request_ids: list[str] = []
    created_error_paths: list[str] = []

    try:
        yield {
            "user_subs": created_user_subs,
            "book_ids": created_book_ids,
            "error_request_ids": created_error_request_ids,
            "error_paths": created_error_paths,
        }
    finally:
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
            if created_error_request_ids:
                await db.execute(
                    delete(ErrorLog).where(ErrorLog.request_id.in_(created_error_request_ids))
                )
                await db.execute(
                    delete(RequestLog).where(RequestLog.request_id.in_(created_error_request_ids))
                )
            if created_error_paths:
                await db.execute(delete(ErrorLog).where(ErrorLog.path.in_(created_error_paths)))
                await db.execute(delete(RequestLog).where(RequestLog.path.in_(created_error_paths)))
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


async def _login_google(
    client: httpx.AsyncClient,
    *,
    sub: str,
    email: str,
    name: str,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    with patch("app.core.security.id_token.verify_oauth2_token") as mock_verify:
        mock_verify.return_value = {
            "sub": sub,
            "email": email,
            "email_verified": True,
            "name": name,
        }
        return await client.post(
            "/api/v1/auth/google",
            json={"credential": f"tok-{sub}"},
            headers=headers or {},
        )


async def test_non_admin_forbidden_on_admin_endpoints(configure_stage3_test_env):
    sub = f"pytest-s3-user-{uuid.uuid4().hex[:10]}"
    email = f"pytest.s3.user.{uuid.uuid4().hex[:8]}@gmail.com"
    configure_stage3_test_env["user_subs"].append(sub)

    async with _make_client() as client:
        login_resp = await _login_google(client, sub=sub, email=email, name="Regular Reader")
        assert login_resp.status_code == 200
        assert login_resp.json()["role"] == "user"

        for path in (
            "/api/v1/admin/overview",
            "/api/v1/admin/books",
            "/api/v1/admin/users",
            "/api/v1/admin/sessions",
            "/api/v1/admin/requests",
            "/api/v1/admin/requests/export",
            "/api/v1/admin/errors",
            "/api/v1/admin/errors/export",
            "/api/v1/admin/audit-logs",
        ):
            resp = await client.get(path)
            assert resp.status_code == 403, f"Expected 403 for {path}, got {resp.status_code}"


async def test_admin_auto_promotion_user_management_and_self_protection(
    configure_stage3_test_env, monkeypatch: pytest.MonkeyPatch
):
    admin_sub = f"pytest-s3-admin-{uuid.uuid4().hex[:10]}"
    admin_email = f"pytest.s3.admin.{uuid.uuid4().hex[:8]}@gmail.com"
    configure_stage3_test_env["user_subs"].append(admin_sub)

    monkeypatch.setenv("ADMIN_EMAILS", admin_email)
    get_settings.cache_clear()

    async with _make_client() as admin_client:
        login_resp = await _login_google(
            admin_client,
            sub=admin_sub,
            email=admin_email,
            name="Stage3 Admin",
            headers={
                "X-Forwarded-For": "203.0.113.42",
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/125.0.0.0 Safari/537.36",
            },
        )
        assert login_resp.status_code == 200
        admin_data = login_resp.json()
        assert admin_data["role"] == "admin"
        assert admin_data["is_active"] is True
        admin_id = admin_data["id"]

        # Verify UserSession row recorded IP and device_label
        async with get_session_factory()() as db:
            sess = (
                await db.execute(
                    select(UserSession).where(UserSession.user_id == uuid.UUID(admin_id))
                )
            ).scalar_one()
            assert sess.ip_address == "203.0.113.42"
            assert sess.device_label == "Chrome · Windows"
            assert sess.revoked_at is None

        # Admin overview works
        overview = await admin_client.get("/api/v1/admin/overview")
        assert overview.status_code == 200
        ov_body = overview.json()
        assert ov_body["total_users"] >= 1
        assert ov_body["active_sessions"] >= 1
        assert set(ov_body["books_by_status"].keys()) == {"verified", "pending", "rejected"}

        # Admin cannot demote or deactivate themselves -> 400 Bad Request
        demote_self = await admin_client.patch(
            f"/api/v1/admin/users/{admin_id}", json={"role": "user"}
        )
        assert demote_self.status_code == 400
        disable_self = await admin_client.patch(
            f"/api/v1/admin/users/{admin_id}", json={"is_active": False}
        )
        assert disable_self.status_code == 400

        # Create a test catalog book, moderate it, soft-delete it, and verify audit logs
        create_book = await admin_client.post(
            "/api/v1/books",
            json={
                "title": f"Pytest Admin Moderation {uuid.uuid4().hex[:8]}",
                "author_names": ["Moderation Author"],
                "genre_slugs": ["tarix"],
                "default_pages": 180,
                "force_create": True,
            },
        )
        assert create_book.status_code == 201
        book_id = create_book.json()["id"]
        configure_stage3_test_env["book_ids"].append(uuid.UUID(book_id))

        mod_resp = await admin_client.patch(
            f"/api/v1/admin/books/{book_id}",
            json={
                "verification_status": "verified",
                "difficulty": "heavy",
                "author_names": ["Yangi Muallif", "Hammuallif"],
                "genre_names": ["Falsafa", "Tarix"],
                "default_pages": 340,
                "published_year": 2023,
                "language": "uz",
                "description": "To'liq yangilangan tavsif",
            },
        )
        assert mod_resp.status_code == 200
        mod_data = mod_resp.json()
        assert mod_data["verification_status"] == "verified"
        assert mod_data["difficulty"] == "heavy"
        assert mod_data["default_pages"] == 340
        assert mod_data["published_year"] == 2023
        assert mod_data["description"] == "To'liq yangilangan tavsif"
        assert [a["name"] for a in mod_data["authors"]] == ["Yangi Muallif", "Hammuallif"]
        assert mod_data["genres"][0]["name_uz"] == "Falsafa"
        assert mod_data["genres"][0]["is_primary"] is True
        assert {g["name_uz"] for g in mod_data["genres"]} == {"Falsafa", "Tarix"}

        # Admin uploads a new cover image
        with patch(
            "app.api.v1.admin.upload_cover_bytes",
            return_value="https://example.supabase.co/storage/v1/object/public/book-covers/test.png?v=123",
        ):
            cover_resp = await admin_client.post(
                f"/api/v1/admin/books/{book_id}/cover",
                files={"file": ("cover.png", b"\x89PNG\r\n\x1a\n" + b"\x00" * 600, "image/png")},
            )
            assert cover_resp.status_code == 200
            assert cover_resp.json()["cover_url"].endswith("test.png?v=123")

        del_resp = await admin_client.delete(f"/api/v1/admin/books/{book_id}")
        assert del_resp.status_code == 204

        audits_resp = await admin_client.get("/api/v1/admin/audit-logs", params={"limit": 20})
        assert audits_resp.status_code == 200
        actions = [a["action"] for a in audits_resp.json() if a["target_id"] == book_id]
        assert "update_book" in actions
        assert "upload_book_cover" in actions
        assert "soft_delete_book" in actions


async def test_session_revocation_and_user_deactivation(
    configure_stage3_test_env, monkeypatch: pytest.MonkeyPatch
):
    admin_sub = f"pytest-s3-adm2-{uuid.uuid4().hex[:10]}"
    admin_email = f"pytest.s3.adm2.{uuid.uuid4().hex[:8]}@gmail.com"
    user_sub = f"pytest-s3-usr2-{uuid.uuid4().hex[:10]}"
    user_email = f"pytest.s3.usr2.{uuid.uuid4().hex[:8]}@gmail.com"
    configure_stage3_test_env["user_subs"].extend([admin_sub, user_sub])

    monkeypatch.setenv("ADMIN_EMAILS", admin_email)
    get_settings.cache_clear()

    async with _make_client() as admin_client, _make_client() as user_client:
        assert (
            await _login_google(admin_client, sub=admin_sub, email=admin_email, name="Admin Two")
        ).status_code == 200
        user_login = await _login_google(
            user_client, sub=user_sub, email=user_email, name="Session User"
        )
        assert user_login.status_code == 200
        user_id = user_login.json()["id"]

        assert (await user_client.get("/api/v1/auth/me")).status_code == 200

        # Admin finds user's active session and revokes it
        sessions_resp = await admin_client.get(
            "/api/v1/admin/sessions", params={"active_only": "true"}
        )
        assert sessions_resp.status_code == 200
        target_sessions = [s for s in sessions_resp.json() if s["user_id"] == user_id]
        assert len(target_sessions) == 1
        session_id = target_sessions[0]["id"]

        revoke_resp = await admin_client.post(f"/api/v1/admin/sessions/{session_id}/revoke")
        assert revoke_resp.status_code == 200
        assert revoke_resp.json()["revoked_at"] is not None

        # Existing cookie is immediately invalidated with 401
        assert (await user_client.get("/api/v1/auth/me")).status_code == 401
        assert (await user_client.get("/api/v1/shelves")).status_code == 401

        # Re-login user, then deactivate account -> active session revoked & future login blocked (403)
        assert (
            await _login_google(user_client, sub=user_sub, email=user_email, name="Session User")
        ).status_code == 200
        assert (await user_client.get("/api/v1/auth/me")).status_code == 200

        block_resp = await admin_client.patch(
            f"/api/v1/admin/users/{user_id}", json={"is_active": False}
        )
        assert block_resp.status_code == 200
        assert block_resp.json()["is_active"] is False
        assert block_resp.json()["active_sessions_count"] == 0

        assert (await user_client.get("/api/v1/auth/me")).status_code == 401
        relogin_blocked = await _login_google(
            user_client, sub=user_sub, email=user_email, name="Session User"
        )
        assert relogin_blocked.status_code == 403


async def test_error_logging_middleware_scrubbing_triage_and_csv_export(
    configure_stage3_test_env, monkeypatch: pytest.MonkeyPatch
):
    admin_sub = f"pytest-s3-adm3-{uuid.uuid4().hex[:10]}"
    admin_email = f"pytest.s3.adm3.{uuid.uuid4().hex[:8]}@gmail.com"
    configure_stage3_test_env["user_subs"].append(admin_sub)

    monkeypatch.setenv("ADMIN_EMAILS", admin_email)
    get_settings.cache_clear()

    boom_path = f"/api/v1/_pytest_boom_{uuid.uuid4().hex[:8]}"
    configure_stage3_test_env["error_paths"].append(boom_path)

    async def _boom_handler():
        raise RuntimeError(
            "Simulated failure with Bearer secret123 and access_token=mysecretjwt"
        )

    app.add_api_route(boom_path, _boom_handler, methods=["GET"])
    try:
        async with _make_client() as admin_client:
            assert (
                await _login_google(
                    admin_client, sub=admin_sub, email=admin_email, name="Error Admin"
                )
            ).status_code == 200

            boom_resp = await admin_client.get(
                boom_path,
                headers={"Authorization": "Bearer secret123"},
            )
            assert boom_resp.status_code == 500
            req_id = boom_resp.headers.get("x-request-id")
            assert req_id is not None
            boom_body = boom_resp.json()
            assert boom_body["detail"] == "Ichki server xatoligi yuz berdi."
            assert boom_body["request_id"] == req_id
            configure_stage3_test_env["error_request_ids"].append(req_id)

            # Inspect persisted ErrorLog via Admin API
            errs_resp = await admin_client.get(
                "/api/v1/admin/errors", params={"status_code": 500, "limit": 50}
            )
            assert errs_resp.status_code == 200
            matched = [e for e in errs_resp.json() if e["request_id"] == req_id]
            assert len(matched) == 1
            err_row = matched[0]
            assert err_row["path"] == boom_path
            assert err_row["error_type"] == "RuntimeError"
            assert err_row["resolved"] is False
            assert err_row["duration_ms"] is not None and err_row["duration_ms"] >= 0
            # Verify sensitive tokens were scrubbed
            assert "secret123" not in err_row["message"]
            assert "mysecretjwt" not in err_row["message"]
            assert "[REDACTED]" in err_row["message"]
            if err_row["stack_trace"]:
                assert "secret123" not in err_row["stack_trace"]
                assert "mysecretjwt" not in err_row["stack_trace"]

            # Resolve error
            resolve_resp = await admin_client.patch(
                f"/api/v1/admin/errors/{err_row['id']}/resolve",
                json={"resolved": True},
            )
            assert resolve_resp.status_code == 200
            assert resolve_resp.json()["resolved"] is True

            # Export CSV dataset
            csv_resp = await admin_client.get("/api/v1/admin/errors/export")
            assert csv_resp.status_code == 200
            assert 'filename="error_logs.csv"' in csv_resp.headers.get("content-disposition", "")
            reader = list(csv.reader(io.StringIO(csv_resp.text)))
            assert reader[0] == [
                "id",
                "created_at",
                "request_id",
                "status_code",
                "method",
                "path",
                "error_type",
                "message",
                "duration_ms",
                "resolved",
                "user_id",
                "ip_address",
                "user_agent",
            ]
            assert any(row[2] == req_id and row[6] == "RuntimeError" for row in reader[1:])
    finally:
        app.router.routes[:] = [
            r for r in app.router.routes if getattr(r, "path", None) != boom_path
        ]


async def test_bootstrap_single_request_and_gzip(configure_stage3_test_env):
    sub = f"pytest-s3-boot-{uuid.uuid4().hex[:10]}"
    email = f"pytest.s3.boot.{uuid.uuid4().hex[:8]}@gmail.com"
    configure_stage3_test_env["user_subs"].append(sub)

    async with _make_client() as client:
        assert (
            await _login_google(client, sub=sub, email=email, name="Bootstrap Reader")
        ).status_code == 200

        # Create a test book, add to shelf, and log 20 pages
        book_resp = await client.post(
            "/api/v1/books",
            json={
                "title": f"Pytest Bootstrap Book {uuid.uuid4().hex[:8]}",
                "author_names": ["Bootstrap Author"],
                "genre_slugs": ["tarix"],
                "default_pages": 200,
                "force_create": True,
            },
        )
        assert book_resp.status_code == 201
        book_id = uuid.UUID(book_resp.json()["id"])
        configure_stage3_test_env["book_ids"].append(book_id)

        shelf_resp = await client.post(
            "/api/v1/shelves",
            json={
                "book_id": str(book_id),
                "status": "reading",
                "format": "paper",
                "track": "main",
                "quarter": "Q1",
                "total_pages": 200,
                "current_page": 20,
            },
        )
        assert shelf_resp.status_code == 201
        ub_id = shelf_resp.json()["id"]

        today_iso = date.today().isoformat()
        log_resp = await client.post(
            f"/api/v1/shelves/{ub_id}/log-pages",
            json={"pages_read": 20, "format": "paper", "log_date": today_iso},
        )
        assert log_resp.status_code == 200
        # Verify inline summary is returned by log-pages
        log_body = log_resp.json()
        assert log_body["summary"] is not None
        assert log_body["summary"]["today_pages"] == 20
        assert log_body["summary"]["yearly_plan_read_pages"] == 40
        assert log_body["summary"]["yearly_plan_percent"] == 20

        # Single /bootstrap request with GZip negotiation
        boot_resp = await client.get(
            "/api/v1/bootstrap",
            params={"today": today_iso},
            headers={"Accept-Encoding": "gzip"},
        )
        assert boot_resp.status_code == 200
        assert boot_resp.headers.get("content-encoding") == "gzip"
        boot_data = boot_resp.json()
        assert set(boot_data.keys()) == {"user", "shelves", "logs", "summary"}
        assert boot_data["user"]["email"] == email
        assert len(boot_data["shelves"]) == 1
        assert len(boot_data["logs"]) == 1
        assert boot_data["summary"]["today_pages"] == 20
        assert boot_data["summary"]["yearly_plan_read_pages"] == 40

        # Verify reserve_category='parallel' is accepted by PostgreSQL enum
        par_update = await client.patch(
            f"/api/v1/shelves/{ub_id}",
            json={"status": "reserve", "reserve_category": "parallel", "track": "parallel"},
        )
        assert par_update.status_code == 200
        assert par_update.json()["reserve_category"] == "parallel"
        assert par_update.json()["track"] == "parallel"


async def test_root_health_and_per_user_request_logs_and_csv_export(
    configure_stage3_test_env, monkeypatch: pytest.MonkeyPatch
):
    admin_sub = f"pytest-s3-adm-req-{uuid.uuid4().hex[:8]}"
    admin_email = f"pytest.s3.adm.req.{uuid.uuid4().hex[:6]}@gmail.com"
    configure_stage3_test_env["user_subs"].append(admin_sub)

    monkeypatch.setenv("ADMIN_EMAILS", admin_email)
    get_settings.cache_clear()

    async with _make_client() as client:
        # 1. GET / and HEAD / return 200 OK without logging 404 errors
        root_get = await client.get("/")
        assert root_get.status_code == 200
        assert root_get.json() == {"service": "Shaxsiy Kutubxona API", "status": "ok"}
        root_head = await client.head("/")
        assert root_head.status_code == 200

        # 2. Login via Google (credential must be redacted in request_summary!)
        login_resp = await _login_google(
            client, sub=admin_sub, email=admin_email, name="Request Logger Admin"
        )
        assert login_resp.status_code == 200

        # 3. Authenticated PATCH /api/v1/auth/me with JSON payload + GET /api/v1/health (skipped)
        patch_resp = await client.patch("/api/v1/auth/me?source=dashboard", json={"daily_page_goal": 25})
        assert patch_resp.status_code == 200
        health_resp = await client.get("/api/v1/health")
        assert health_resp.status_code == 200

        # 4. Query /api/v1/admin/requests with filters
        reqs_resp = await client.get(
            "/api/v1/admin/requests",
            params={
                "user_email": admin_email,
                "method": "PATCH",
                "status_group": "2xx",
                "path": "/api/v1/auth/me",
            },
        )
        assert reqs_resp.status_code == 200
        reqs = reqs_resp.json()
        assert len(reqs) >= 1
        entry = reqs[0]
        assert entry["user_email"] == admin_email
        assert entry["user_name"] == "Request Logger Admin"
        assert entry["method"] == "PATCH"
        assert entry["path"] == "/api/v1/auth/me"
        assert entry["query_params"] == "source=dashboard"
        assert entry["request_summary"] == {"daily_page_goal": 25}
        assert entry["status_code"] == 200

        # Verify credential was scrubbed in POST /api/v1/auth/google request_summary
        login_reqs = (
            await client.get(
                "/api/v1/admin/requests",
                params={"user_email": admin_email, "method": "POST", "path": "/api/v1/auth/google"},
            )
        ).json()
        assert len(login_reqs) >= 1
        assert login_reqs[0]["request_summary"] == {"credential": "[REDACTED]"}

        # Verify skipped paths (health, admin/requests, admin/errors) were NOT logged
        all_reqs = (
            await client.get("/api/v1/admin/requests", params={"limit": 100})
        ).json()
        logged_get_paths = {r["path"] for r in all_reqs if r["method"] == "GET"}
        assert "/api/v1/health" not in logged_get_paths
        assert "/api/v1/admin/requests" not in logged_get_paths
        assert "/api/v1/admin/errors" not in logged_get_paths

        # 5. Export request_logs.csv
        csv_resp = await client.get(
            "/api/v1/admin/requests/export",
            params={"user_email": admin_email, "method": "PATCH"},
        )
        assert csv_resp.status_code == 200
        assert 'filename="request_logs.csv"' in csv_resp.headers.get("content-disposition", "")
        rows = list(csv.reader(io.StringIO(csv_resp.text)))
        assert rows[0] == [
            "id",
            "created_at",
            "request_id",
            "user_id",
            "user_name",
            "user_email",
            "method",
            "path",
            "query_params",
            "request_summary",
            "status_code",
            "duration_ms",
            "ip_address",
            "user_agent",
        ]
        assert any(r[5] == admin_email and r[7] == "/api/v1/auth/me" for r in rows[1:])

