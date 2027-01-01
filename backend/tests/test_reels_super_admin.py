from __future__ import annotations

import io
import uuid
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from PIL import Image
from sqlalchemy import delete, or_, select

from app.core.config import get_settings
from app.core.database import dispose_engine, get_session_factory
from app.main import app
from app.models.observability import AdminAuditLog, ErrorLog, RequestLog, UserSession
from app.models.reels import ReelJob
from app.models.user_shelf import User
from app.services.reels_service import (
    _compose_reel_assets,
    _get_graph_base,
    format_telegram_html_caption,
    publish_telegram_video,
)


@pytest.fixture(autouse=True)
async def configure_reels_test_env(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "pytest-google-client.apps.googleusercontent.com")
    monkeypatch.setenv("ALLOW_ONLY_GMAIL", "true")
    monkeypatch.setenv("COOKIE_SECURE", "false")
    get_settings.cache_clear()
    await dispose_engine()

    created_user_subs: list[str] = []
    created_job_ids: list[uuid.UUID] = []

    try:
        yield {
            "user_subs": created_user_subs,
            "job_ids": created_job_ids,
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

            if created_job_ids:
                await db.execute(delete(ReelJob).where(ReelJob.id.in_(created_job_ids)))
            if user_ids:
                await db.execute(delete(ReelJob).where(ReelJob.user_id.in_(user_ids)))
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
            await db.execute(delete(ErrorLog).where(ErrorLog.user_agent.ilike("python-httpx%")))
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
        )


def _sample_jpeg_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (600, 900), color=(48, 30, 18)).save(buf, format="JPEG")
    return buf.getvalue()


def test_graph_base_auto_selection():
    assert _get_graph_base("IGAA1234567890") == "https://graph.instagram.com/v21.0"
    assert _get_graph_base("IGQV987654321") == "https://graph.instagram.com/v21.0"
    assert _get_graph_base("EAAB1234567890") == "https://graph.facebook.com/v21.0"


def test_compose_reel_assets_creates_9x16_overlays(tmp_path: Path):
    src = tmp_path / "page.jpg"
    src.write_bytes(_sample_jpeg_bytes())

    bg_path, main_ov, outro_ov = _compose_reel_assets(
        image_path=src,
        work_dir=tmp_path,
        quote="Ilm inson qalbini nurafshon etadi.",
        book_title="O'tkan kunlar",
        author="Abdulla Qodiriy",
    )
    assert bg_path.is_file()
    assert main_ov.is_file()
    assert outro_ov.is_file()

    with Image.open(bg_path) as bg_img:
        assert bg_img.size == (1080, 1920)
    with Image.open(main_ov) as main_img:
        assert main_img.size == (1080, 1920)
        assert main_img.mode == "RGBA"
    with Image.open(outro_ov) as outro_img:
        assert outro_img.size == (1080, 1920)
        assert outro_img.mode == "RGBA"


async def test_super_admin_passes_admin_and_reels_while_others_get_403(
    monkeypatch: pytest.MonkeyPatch,
    configure_reels_test_env,
):
    super_sub = f"pytest-super-{uuid.uuid4().hex[:10]}"
    super_email = f"pytest.super.{uuid.uuid4().hex[:8]}@gmail.com"
    admin_sub = f"pytest-adm-{uuid.uuid4().hex[:10]}"
    admin_email = f"pytest.adm.{uuid.uuid4().hex[:8]}@gmail.com"
    user_sub = f"pytest-usr-{uuid.uuid4().hex[:10]}"
    user_email = f"pytest.usr.{uuid.uuid4().hex[:8]}@gmail.com"

    configure_reels_test_env["user_subs"].extend([super_sub, admin_sub, user_sub])

    monkeypatch.setenv("SUPER_ADMIN_EMAIL", f"pytest.root.admin@gmail.com,{super_email}")
    monkeypatch.setenv("ADMIN_EMAILS", f"pytest.root.admin@gmail.com,{admin_email}")
    get_settings.cache_clear()

    # 1. Super Admin resolves as super_admin and passes BOTH /api/v1/admin/* and /api/reels/*
    async with _make_client() as super_client:
        login_res = await _login_google(
            super_client,
            sub=super_sub,
            email=super_email,
            name="Pytest Super Admin",
        )
        assert login_res.status_code == 200
        assert login_res.json()["role"] == "super_admin"

        admin_res = await super_client.get("/api/v1/admin/overview")
        assert admin_res.status_code == 200

        reels_res = await super_client.get("/api/reels/jobs")
        assert reels_res.status_code == 200
        assert isinstance(reels_res.json(), list)

    # 2. Regular Admin passes /api/v1/admin/overview (200) but receives 403 on ALL /api/reels/*
    async with _make_client() as admin_client:
        login_res = await _login_google(
            admin_client,
            sub=admin_sub,
            email=admin_email,
            name="Pytest Regular Admin",
        )
        assert login_res.status_code == 200
        assert login_res.json()["role"] == "admin"

        assert (await admin_client.get("/api/v1/admin/overview")).status_code == 200
        assert (await admin_client.get("/api/reels/jobs")).status_code == 403
        assert (await admin_client.get(f"/api/reels/jobs/{uuid.uuid4()}")).status_code == 403
        assert (
            await admin_client.post(f"/api/reels/jobs/{uuid.uuid4()}/publish", json={})
        ).status_code == 403
        gen_forbidden = await admin_client.post(
            "/api/reels/generate",
            files={"image": ("page.jpg", _sample_jpeg_bytes(), "image/jpeg")},
            data={"quote": "Test", "book_title": "Test", "author": "Test"},
        )
        assert gen_forbidden.status_code == 403

    # 3. Regular User receives 403 on /api/reels/*
    async with _make_client() as user_client:
        login_res = await _login_google(
            user_client,
            sub=user_sub,
            email=user_email,
            name="Pytest Reader",
        )
        assert login_res.status_code == 200
        assert login_res.json()["role"] == "user"
        assert (await user_client.get("/api/reels/jobs")).status_code == 403


async def test_reels_generate_poll_and_publish_lifecycle(
    monkeypatch: pytest.MonkeyPatch,
    configure_reels_test_env,
):
    super_sub = f"pytest-reels-owner-{uuid.uuid4().hex[:10]}"
    super_email = f"pytest.reels.owner.{uuid.uuid4().hex[:8]}@gmail.com"
    configure_reels_test_env["user_subs"].append(super_sub)

    monkeypatch.setenv("SUPER_ADMIN_EMAIL", f"pytest.root.admin@gmail.com,{super_email}")
    get_settings.cache_clear()

    observed_temp_dirs: list[Path] = []

    def fake_render(image_path: Path, music_path: Path | None, output_path: Path, **_kwargs) -> Path:
        observed_temp_dirs.append(output_path.parent)
        output_path.write_bytes(b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom")
        return output_path

    def fake_upload(_video_path: Path, object_name: str) -> str:
        return f"https://example.supabase.co/storage/v1/object/public/reels/{object_name}"

    async with _make_client() as client:
        login_res = await _login_google(
            client,
            sub=super_sub,
            email=super_email,
            name="Reels Super Admin",
        )
        assert login_res.status_code == 200

        with (
            patch("app.api.v1.reels.render_book_reel", side_effect=fake_render),
            patch("app.api.v1.reels.upload_to_supabase_storage", side_effect=fake_upload),
        ):
            gen_res = await client.post(
                "/api/reels/generate",
                files={"image": ("page.jpg", _sample_jpeg_bytes(), "image/jpeg")},
                data={
                    "quote": "Sabr va ilm har qanday eshikni ochadi.",
                    "book_title": "O'tkan kunlar",
                    "author": "Abdulla Qodiriy",
                    "duration": "10",
                    "music_start": "0",
                },
            )

        assert gen_res.status_code == 202
        gen_body = gen_res.json()
        job_id = gen_body["job_id"]
        configure_reels_test_env["job_ids"].append(uuid.UUID(job_id))
        assert gen_body["status"] == "queued"

        # Verify temp directory was cleaned up in finally block
        assert len(observed_temp_dirs) == 1
        assert not observed_temp_dirs[0].exists()

        # Poll job -> ready with public video_url
        poll_res = await client.get(f"/api/reels/jobs/{job_id}")
        assert poll_res.status_code == 200
        job_data = poll_res.json()
        assert job_data["status"] == "ready"
        assert job_data["video_url"].endswith(f"/reels/{job_id}.mp4")

        # Publish to Instagram (mocked Graph API)
        with patch(
            "app.api.v1.reels.publish_instagram_reel",
            new=AsyncMock(return_value="17999999999999999"),
        ) as mock_publish:
            pub_res = await client.post(
                f"/api/reels/jobs/{job_id}/publish",
                json={"caption": "Yangilangan caption #kitob #mutolaa"},
            )

        assert pub_res.status_code == 200
        assert pub_res.json() == {
            "status": "published",
            "ig_media_id": "17999999999999999",
        }
        mock_publish.assert_awaited_once()


async def test_reels_upload_ready_video_and_publish(
    monkeypatch: pytest.MonkeyPatch,
    configure_reels_test_env,
):
    super_sub = f"pytest-upload-super-{uuid.uuid4().hex[:10]}"
    super_email = f"pytest.upload.super.{uuid.uuid4().hex[:8]}@gmail.com"
    admin_sub = f"pytest-upload-adm-{uuid.uuid4().hex[:10]}"
    admin_email = f"pytest.upload.adm.{uuid.uuid4().hex[:8]}@gmail.com"
    configure_reels_test_env["user_subs"].extend([super_sub, admin_sub])

    monkeypatch.setenv("SUPER_ADMIN_EMAIL", f"pytest.root.admin@gmail.com,{super_email}")
    monkeypatch.setenv("ADMIN_EMAILS", f"pytest.root.admin@gmail.com,{admin_email}")
    get_settings.cache_clear()

    sample_mp4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom\x00\x00\x00\x08free"

    # Non-super_admin (regular admin) receives 403 on POST /api/reels/upload
    async with _make_client() as admin_client:
        login_res = await _login_google(
            admin_client,
            sub=admin_sub,
            email=admin_email,
            name="Regular Admin",
        )
        assert login_res.status_code == 200
        forbidden = await admin_client.post(
            "/api/reels/upload",
            files={"video": ("ready.mp4", sample_mp4, "video/mp4")},
            data={"caption": "Test caption #kitob"},
        )
        assert forbidden.status_code == 403

    # Super Admin uploads ready .mp4 with zero FFmpeg execution and publishes to Instagram
    async with _make_client() as super_client:
        login_res = await _login_google(
            super_client,
            sub=super_sub,
            email=super_email,
            name="Upload Super Admin",
        )
        assert login_res.status_code == 200

        # Invalid non-MP4 file rejected with 400
        bad_res = await super_client.post(
            "/api/reels/upload",
            files={"video": ("notes.txt", b"not-a-valid-video-file", "text/plain")},
            data={"caption": "Bad file"},
        )
        assert bad_res.status_code == 400

        def fake_upload(video_path: Path, object_name: str) -> str:
            assert video_path.is_file()
            assert video_path.read_bytes() == sample_mp4
            return f"https://example.supabase.co/storage/v1/object/public/reels/{object_name}"

        with (
            patch("app.api.v1.reels.render_book_reel") as mock_render,
            patch("app.api.v1.reels.upload_to_supabase_storage", side_effect=fake_upload),
        ):
            up_res = await super_client.post(
                "/api/reels/upload",
                files={"video": ("otkan-kunlar.mp4", sample_mp4, "video/mp4")},
                data={
                    "caption": "Tayyor video #kitob #mutolaa",
                    "book_title": "O'tkan kunlar",
                    "author": "Abdulla Qodiriy",
                },
            )

        assert up_res.status_code == 200
        up_body = up_res.json()
        job_id = up_body["job_id"]
        configure_reels_test_env["job_ids"].append(uuid.UUID(job_id))
        assert up_body["status"] == "ready"
        assert up_body["video_url"].endswith(f"/reels/{job_id}.mp4")
        mock_render.assert_not_called()

        # Publish uploaded video via existing publish endpoint
        with patch(
            "app.api.v1.reels.publish_instagram_reel",
            new=AsyncMock(return_value="17888888888888888"),
        ) as mock_publish:
            pub_res = await super_client.post(
                f"/api/reels/jobs/{job_id}/publish",
                json={"caption": "Tayyor video #kitob #mutolaa"},
            )
        assert pub_res.status_code == 200
        assert pub_res.json() == {
            "status": "published",
            "ig_media_id": "17888888888888888",
        }
        mock_publish.assert_awaited_once()


def test_format_telegram_html_caption_escaping_structure_and_limit():
    # 1. Structured editorial format with HTML special chars escaped
    rendered = format_telegram_html_caption(
        quote="Ilm <oliy> & buyuk ne'mat",
        book_title="O'tkan <kunlar>",
        author="A. Qodiriy & Co",
        caption=None,
    )
    assert "<blockquote>«Ilm &lt;oliy&gt; &amp; buyuk ne'mat»</blockquote>" in rendered
    assert "📖 <b>«O'tkan &lt;kunlar&gt;»</b> — <i>A. Qodiriy &amp; Co</i>" in rendered
    assert "#kitob #mutolaa" in rendered
    assert len(rendered) <= 1024

    # 2. Author omitted cleanly when empty
    no_author = format_telegram_html_caption(
        quote="Sabr tagi oltin",
        book_title="Hikmatlar",
        author="",
        caption="#kitob #hikmat",
    )
    assert "📖 <b>«Hikmatlar»</b>" in no_author
    assert "<i>" not in no_author
    assert "#kitob #hikmat" in no_author

    # 3. Custom caption wraps first non-hashtag line in <blockquote> and escapes HTML
    custom = format_telegram_html_caption(
        quote=None,
        book_title=None,
        author=None,
        caption="Birinchi <satr> & iqtibos\nIkkinchi izoh\n#mutolaa",
    )
    assert custom.startswith("<blockquote>Birinchi &lt;satr&gt; &amp; iqtibos</blockquote>")
    assert "Ikkinchi izoh" in custom
    assert "#mutolaa" in custom

    # 4. Very long quote stays <= 1024 without splitting HTML tags
    long_rendered = format_telegram_html_caption(
        quote="So'z & <matn> " * 200,
        book_title="Katta asar",
        author="Muallif",
        caption=None,
    )
    assert len(long_rendered) <= 1024
    assert long_rendered.count("<blockquote>") == 1
    assert long_rendered.count("</blockquote>") == 1
    assert "📖 <b>«Katta asar»</b> — <i>Muallif</i>" in long_rendered


async def test_publish_telegram_video_service_payload_and_error_scrubbing():
    captured_calls: list[dict] = []

    class FakeResp:
        status_code = 200
        text = '{"ok": true, "result": {"message_id": 4242}}'

        def json(self):
            return {"ok": True, "result": {"message_id": 4242}}

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, json=None):
            captured_calls.append({"url": url, "json": json})
            return FakeResp()

    long_caption = "A" * 1500
    with patch("app.services.reels_service.httpx.AsyncClient", FakeClient):
        msg_id = await publish_telegram_video(
            "123456:SECRET_TG_TOKEN",
            "@shaxsiy_kutubxona_ch",
            "https://example.supabase.co/storage/v1/object/public/reels/demo.mp4",
            long_caption,
        )

    assert msg_id == "4242"
    assert captured_calls[0]["url"] == "https://api.telegram.org/bot123456:SECRET_TG_TOKEN/sendVideo"
    assert captured_calls[0]["json"] == {
        "chat_id": "@shaxsiy_kutubxona_ch",
        "video": "https://example.supabase.co/storage/v1/object/public/reels/demo.mp4",
        "caption": "A" * 1024,
        "supports_streaming": True,
        "parse_mode": "HTML",
    }

    # Verify parse-error fallback retries once WITHOUT parse_mode using plain text
    fallback_calls: list[dict] = []

    class FakeParseFallbackClient(FakeClient):
        async def post(self, url, json=None):
            fallback_calls.append({"url": url, "json": json})
            if len(fallback_calls) == 1:
                class ParseErrResp:
                    status_code = 400
                    text = '{"ok": false, "description": "Bad Request: can\'t parse entities"}'

                    def json(self):
                        return {"ok": False, "description": "Bad Request: can't parse entities"}

                return ParseErrResp()
            return FakeResp()

    with patch("app.services.reels_service.httpx.AsyncClient", FakeParseFallbackClient):
        fb_msg_id = await publish_telegram_video(
            "123456:SECRET_TG_TOKEN",
            "@shaxsiy_kutubxona_ch",
            "https://example.supabase.co/storage/v1/object/public/reels/demo.mp4",
            "<blockquote>Salom</blockquote>",
            plain_caption="Salom plain",
        )
    assert fb_msg_id == "4242"
    assert len(fallback_calls) == 2
    assert fallback_calls[0]["json"]["parse_mode"] == "HTML"
    assert "parse_mode" not in fallback_calls[1]["json"]
    assert fallback_calls[1]["json"]["caption"] == "Salom plain"

    # Verify non-parse ok=false raises a clear error and scrubs bot_token
    class FakeErrResp:
        status_code = 400
        text = '{"ok": false, "description": "Bad Request: chat not found 123456:SECRET_TG_TOKEN"}'

        def json(self):
            return {
                "ok": False,
                "description": "Bad Request: chat not found 123456:SECRET_TG_TOKEN",
            }

    class FakeErrClient(FakeClient):
        async def post(self, url, json=None):
            return FakeErrResp()

    with patch("app.services.reels_service.httpx.AsyncClient", FakeErrClient):
        with pytest.raises(RuntimeError) as exc_info:
            await publish_telegram_video(
                "123456:SECRET_TG_TOKEN",
                "@bad_channel",
                "https://example.supabase.co/storage/v1/object/public/reels/demo.mp4",
                "Test",
            )
    assert "chat not found" in str(exc_info.value)
    assert "SECRET_TG_TOKEN" not in str(exc_info.value)


async def test_reels_publish_telegram_rbac_and_alongside_instagram(
    monkeypatch: pytest.MonkeyPatch,
    configure_reels_test_env,
):
    super_sub = f"pytest-tg-super-{uuid.uuid4().hex[:10]}"
    super_email = f"pytest.tg.super.{uuid.uuid4().hex[:8]}@gmail.com"
    admin_sub = f"pytest-tg-adm-{uuid.uuid4().hex[:10]}"
    admin_email = f"pytest.tg.adm.{uuid.uuid4().hex[:8]}@gmail.com"
    configure_reels_test_env["user_subs"].extend([super_sub, admin_sub])

    monkeypatch.setenv("SUPER_ADMIN_EMAIL", f"pytest.root.admin@gmail.com,{super_email}")
    monkeypatch.setenv("ADMIN_EMAILS", f"pytest.root.admin@gmail.com,{admin_email}")
    get_settings.cache_clear()

    # Non-super_admin receives 403 on POST /api/reels/jobs/{id}/publish-telegram
    async with _make_client() as admin_client:
        assert (
            await _login_google(
                admin_client,
                sub=admin_sub,
                email=admin_email,
                name="TG Regular Admin",
            )
        ).status_code == 200
        forbidden = await admin_client.post(
            f"/api/reels/jobs/{uuid.uuid4()}/publish-telegram",
            json={"caption": "Test"},
        )
        assert forbidden.status_code == 403

    # Super Admin uploads ready video, publishes to Telegram, then ALSO publishes to Instagram
    sample_mp4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"
    async with _make_client() as super_client:
        assert (
            await _login_google(
                super_client,
                sub=super_sub,
                email=super_email,
                name="TG Super Admin",
            )
        ).status_code == 200

        with patch(
            "app.api.v1.reels.upload_to_supabase_storage",
            side_effect=lambda _p, name: f"https://example.supabase.co/storage/v1/object/public/reels/{name}",
        ):
            up_res = await super_client.post(
                "/api/reels/upload",
                files={"video": ("tg-reel.mp4", sample_mp4, "video/mp4")},
                data={"caption": "Telegram + IG Reel #kitob"},
            )
        assert up_res.status_code == 200
        job_id = up_res.json()["job_id"]
        configure_reels_test_env["job_ids"].append(uuid.UUID(job_id))

        with patch(
            "app.api.v1.reels.publish_telegram_video",
            new=AsyncMock(return_value="998877"),
        ) as mock_tg:
            tg_res = await super_client.post(
                f"/api/reels/jobs/{job_id}/publish-telegram",
                json={"caption": "Yangilangan TG caption #mutolaa"},
            )
        assert tg_res.status_code == 200
        assert tg_res.json() == {
            "status": "published_telegram",
            "tg_message_id": "998877",
        }
        mock_tg.assert_awaited_once()

        # Existing Instagram publishing still works on the same job
        with patch(
            "app.api.v1.reels.publish_instagram_reel",
            new=AsyncMock(return_value="17777777777777777"),
        ) as mock_ig:
            ig_res = await super_client.post(
                f"/api/reels/jobs/{job_id}/publish",
                json={"caption": "Yangilangan IG caption #mutolaa"},
            )
        assert ig_res.status_code == 200
        assert ig_res.json() == {
            "status": "published",
            "ig_media_id": "17777777777777777",
        }
        mock_ig.assert_awaited_once()

        # GET /api/reels/jobs/{job_id} returns BOTH ig_media_id and tg_message_id
        job_res = await super_client.get(f"/api/reels/jobs/{job_id}")
        assert job_res.status_code == 200
        job_body = job_res.json()
        assert job_body["ig_media_id"] == "17777777777777777"
        assert job_body["tg_message_id"] == "998877"
        assert job_body["tg_published_at"] is not None


async def test_post_instagram_and_telegram_comment_services_and_auto_comment_endpoints(
    monkeypatch: pytest.MonkeyPatch,
    configure_reels_test_env,
):
    from app.services.reels_service import post_instagram_comment, post_telegram_comment

    # 1. Service test: post_instagram_comment
    ig_calls: list[dict] = []

    class FakeIgCommentResp:
        status_code = 200
        text = '{"id": "ig_comm_101"}'

        def json(self):
            return {"id": "ig_comm_101"}

    class FakeIgClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, data=None, json=None):
            ig_calls.append({"url": url, "data": data, "json": json})
            return FakeIgCommentResp()

    with patch("app.services.reels_service.httpx.AsyncClient", FakeIgClient):
        ig_c_res = await post_instagram_comment("179000111", "IGAA_TEST_TOKEN", "Manba: Mutolaa")
    assert ig_c_res == {
        "ig_comment_id": "ig_comm_101",
        "pinned": False,
        "pin_note": "Pin manually in Instagram app",
    }
    assert ig_calls[0]["url"] == "https://graph.instagram.com/v21.0/179000111/comments"
    assert ig_calls[0]["data"]["message"] == "Manba: Mutolaa"

    # 2. Service test: post_telegram_comment with HTML escape, reply_to_message_id, and pin=True
    tg_calls: list[dict] = []

    class FakeTgClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, json=None):
            tg_calls.append({"url": url, "json": json})
            if url.endswith("/sendMessage"):
                class SendResp:
                    status_code = 200
                    content = b'{"ok": true, "result": {"message_id": 5551}}'
                    text = content.decode()

                    def json(self):
                        return {"ok": True, "result": {"message_id": 5551}}

                return SendResp()

            class PinResp:
                status_code = 200
                content = b'{"ok": true, "result": true}'
                text = content.decode()

                def json(self):
                    return {"ok": True, "result": True}

            return PinResp()

    with patch("app.services.reels_service.httpx.AsyncClient", FakeTgClient):
        tg_c_res = await post_telegram_comment(
            "123456:SECRET_TG_TOK",
            "@al_waraq",
            "Kitob: <O'tkan kunlar> & Mutolaa",
            reply_to_message_id="5550",
            pin=True,
        )
    assert tg_c_res == {
        "tg_comment_message_id": "5551",
        "pinned": True,
        "pin_note": None,
    }
    assert tg_calls[0]["url"].endswith("/sendMessage")
    assert tg_calls[0]["json"]["reply_to_message_id"] == 5550
    assert "&lt;O'tkan kunlar&gt; &amp; Mutolaa" in tg_calls[0]["json"]["text"]
    assert tg_calls[1]["url"].endswith("/pinChatMessage")
    assert tg_calls[1]["json"]["message_id"] == 5551

    # 3. End-to-end router test: upload with comment_text, best-effort IG comment failure,
    # TG auto-comment + pin, standalone POST /comment retry, and 403 for non-super_admin
    super_sub = f"pytest-comm-super-{uuid.uuid4().hex[:10]}"
    super_email = f"pytest.comm.super.{uuid.uuid4().hex[:8]}@gmail.com"
    admin_sub = f"pytest-comm-adm-{uuid.uuid4().hex[:10]}"
    admin_email = f"pytest.comm.adm.{uuid.uuid4().hex[:8]}@gmail.com"
    configure_reels_test_env["user_subs"].extend([super_sub, admin_sub])

    monkeypatch.setenv("SUPER_ADMIN_EMAIL", f"pytest.root.admin@gmail.com,{super_email}")
    monkeypatch.setenv("ADMIN_EMAILS", f"pytest.root.admin@gmail.com,{admin_email}")
    get_settings.cache_clear()

    async with _make_client() as admin_client:
        assert (await _login_google(admin_client, sub=admin_sub, email=admin_email, name="Adm")).status_code == 200
        assert (
            await admin_client.post(
                f"/api/reels/jobs/{uuid.uuid4()}/comment",
                json={"platform": "instagram", "comment_text": "Test"},
            )
        ).status_code == 403

    sample_mp4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"
    async with _make_client() as super_client:
        assert (await _login_google(super_client, sub=super_sub, email=super_email, name="Sup")).status_code == 200

        with patch(
            "app.api.v1.reels.upload_to_supabase_storage",
            side_effect=lambda _p, name: f"https://example.supabase.co/storage/v1/object/public/reels/{name}",
        ):
            up_res = await super_client.post(
                "/api/reels/upload",
                files={"video": ("comm-reel.mp4", sample_mp4, "video/mp4")},
                data={
                    "caption": "Caption #kitob",
                    "comment_text": "Manba: Mutolaa",
                },
            )
        assert up_res.status_code == 200
        job_id = up_res.json()["job_id"]
        configure_reels_test_env["job_ids"].append(uuid.UUID(job_id))

        # IG publish succeeds EVEN IF post_instagram_comment fails (best-effort)
        with (
            patch("app.api.v1.reels.publish_instagram_reel", new=AsyncMock(return_value="171111111")),
            patch(
                "app.api.v1.reels.post_instagram_comment",
                new=AsyncMock(side_effect=RuntimeError("Missing instagram_manage_comments")),
            ),
        ):
            ig_pub = await super_client.post(
                f"/api/reels/jobs/{job_id}/publish",
                json={"caption": "Caption #kitob", "comment_text": "Manba: Mutolaa"},
            )
        assert ig_pub.status_code == 200
        ig_body = ig_pub.json()
        assert ig_body["status"] == "published"
        assert ig_body["ig_media_id"] == "171111111"
        assert "Missing instagram_manage_comments" in ig_body["comment_error"]

        # TG publish posts video + auto-comment + pin
        with (
            patch("app.api.v1.reels.publish_telegram_video", new=AsyncMock(return_value="8801")),
            patch(
                "app.api.v1.reels.post_telegram_comment",
                new=AsyncMock(
                    return_value={"tg_comment_message_id": "8802", "pinned": True, "pin_note": None}
                ),
            ) as mock_tg_comm,
        ):
            tg_pub = await super_client.post(
                f"/api/reels/jobs/{job_id}/publish-telegram",
                json={
                    "caption": "Caption #kitob",
                    "comment_text": "Manba: Mutolaa",
                    "pin_telegram_comment": True,
                },
            )
        assert tg_pub.status_code == 200
        assert tg_pub.json()["tg_message_id"] == "8801"
        assert tg_pub.json()["tg_comment_message_id"] == "8802"
        assert tg_pub.json()["comment_pinned"] is True
        mock_tg_comm.assert_awaited_once()

        # Manual retry endpoint posts IG comment cleanly
        with patch(
            "app.api.v1.reels.post_instagram_comment",
            new=AsyncMock(
                return_value={
                    "ig_comment_id": "ig_retry_99",
                    "pinned": False,
                    "pin_note": "Pin manually in Instagram app",
                }
            ),
        ):
            manual_res = await super_client.post(
                f"/api/reels/jobs/{job_id}/comment",
                json={"platform": "instagram", "comment_text": "Yangilangan manba: Mutolaa", "pin": False},
            )
        assert manual_res.status_code == 200
        assert manual_res.json()["ig_comment_id"] == "ig_retry_99"
        assert manual_res.json()["pinned"] is False
        assert manual_res.json()["pin_note"] == "Pin manually in Instagram app"

        # Job read exposes saved comment_text, ig_comment_id, and tg_comment_message_id
        job_after = (await super_client.get(f"/api/reels/jobs/{job_id}")).json()
        assert job_after["comment_text"] == "Yangilangan manba: Mutolaa"
        assert job_after["ig_comment_id"] == "ig_retry_99"
        assert job_after["tg_comment_message_id"] == "8802"


def test_compose_hook_overlay_stays_in_upper_safe_zone(tmp_path: Path):
    from app.services.reels_service import _compose_hook_overlay

    src = tmp_path / "page.jpg"
    src.write_bytes(_sample_jpeg_bytes())

    hook_path, x_pos, y_pos = _compose_hook_overlay(
        work_dir=tmp_path,
        hook_text="Bu birgina gap butun kitobga teng...",
    )
    assert hook_path.is_file()
    with Image.open(hook_path) as hook_im:
        assert hook_im.mode == "RGBA"
        w, h = hook_im.size
        assert w == 928
        assert x_pos == (1080 - w) // 2
        assert y_pos >= 164
        # Strictly above the nudged quote card top (388px) -> zero overlap
        assert (y_pos + h) <= 364

    bg_path, main_ov, outro_ov = _compose_reel_assets(
        image_path=src,
        work_dir=tmp_path,
        quote="Kimda-kim yomonlikdan saqlansa va sabr qilsa...",
        book_title="Qissasi Rabg'uziy",
        author="Nosiriddin Rabg'uziy",
        hook_text="Bu birgina gap butun kitobga teng...",
    )
    assert bg_path.is_file() and main_ov.is_file() and outro_ov.is_file()


async def test_publish_instagram_reel_thumb_offset_behavior():
    from app.services.reels_service import publish_instagram_reel

    recorded_container_payloads: list[dict] = []

    class FakeIgClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, data=None):
            if url.endswith("/media"):
                recorded_container_payloads.append(dict(data or {}))

                class CreateResp:
                    status_code = 200
                    text = '{"id": "creation_1"}'

                    def json(self):
                        return {"id": "creation_1"}

                return CreateResp()

            class PubResp:
                status_code = 200
                text = '{"id": "ig_media_999"}'

                def json(self):
                    return {"id": "ig_media_999"}

            return PubResp()

        async def get(self, url, params=None):
            class StatusResp:
                status_code = 200
                text = '{"status_code": "FINISHED"}'

                def json(self):
                    return {"status_code": "FINISHED"}

            return StatusResp()

    with patch("app.services.reels_service.httpx.AsyncClient", FakeIgClient):
        # 1. thumb_offset_ms = 0 -> thumb_offset MUST be omitted
        await publish_instagram_reel(
            "https://example.supabase.co/storage/v1/object/public/reels/a.mp4",
            "Caption 0",
            ig_user_id="17841437858197531",
            access_token="IGAA_TEST_TOKEN",
            thumb_offset_ms=0,
        )
        # 2. thumb_offset_ms = 3000 -> integer 3000 included
        await publish_instagram_reel(
            "https://example.supabase.co/storage/v1/object/public/reels/b.mp4",
            "Caption 3s",
            ig_user_id="17841437858197531",
            access_token="IGAA_TEST_TOKEN",
            thumb_offset_ms=3000,
        )
        # 3. thumb_offset_ms >= video_duration_ms -> clamped to duration - 500
        await publish_instagram_reel(
            "https://example.supabase.co/storage/v1/object/public/reels/c.mp4",
            "Caption clamped",
            ig_user_id="17841437858197531",
            access_token="IGAA_TEST_TOKEN",
            thumb_offset_ms=12000,
            video_duration_ms=10000,
        )

    assert "thumb_offset" not in recorded_container_payloads[0]
    assert recorded_container_payloads[1]["thumb_offset"] == 3000
    assert isinstance(recorded_container_payloads[1]["thumb_offset"], int)
    assert recorded_container_payloads[2]["thumb_offset"] == 9500


async def test_reels_hook_text_and_thumb_offset_endpoints(
    monkeypatch: pytest.MonkeyPatch,
    configure_reels_test_env,
):
    super_sub = f"pytest-hook-super-{uuid.uuid4().hex[:10]}"
    super_email = f"pytest.hook.super.{uuid.uuid4().hex[:8]}@gmail.com"
    configure_reels_test_env["user_subs"].append(super_sub)

    monkeypatch.setenv("SUPER_ADMIN_EMAIL", f"pytest.root.admin@gmail.com,{super_email}")
    get_settings.cache_clear()

    render_kwargs_log: list[dict] = []

    def fake_render(_img: Path, _mus: Path | None, output_path: Path, **kwargs) -> Path:
        render_kwargs_log.append(kwargs)
        output_path.write_bytes(b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom")
        return output_path

    def fake_upload(_video_path: Path, object_name: str) -> str:
        return f"https://example.supabase.co/storage/v1/object/public/reels/{object_name}"

    sample_mp4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"

    async with _make_client() as client:
        assert (
            await _login_google(
                client,
                sub=super_sub,
                email=super_email,
                name="Hook Super Admin",
            )
        ).status_code == 200

        # 1. Generate rejects hook_text > 90 chars (HTTP 400) and negative thumb_offset_ms (HTTP 400)
        too_long = await client.post(
            "/api/reels/generate",
            files={"image": ("page.jpg", _sample_jpeg_bytes(), "image/jpeg")},
            data={
                "quote": "Sabr qilsangiz...",
                "book_title": "Qissasi Rabg'uziy",
                "author": "Nosiriddin Rabg'uziy",
                "hook_text": "A" * 91,
            },
        )
        assert too_long.status_code == 400

        neg_gen = await client.post(
            "/api/reels/generate",
            files={"image": ("page.jpg", _sample_jpeg_bytes(), "image/jpeg")},
            data={
                "quote": "Sabr qilsangiz...",
                "book_title": "Qissasi Rabg'uziy",
                "author": "Nosiriddin Rabg'uziy",
                "thumb_offset_ms": "-500",
            },
        )
        assert neg_gen.status_code == 400

        # 2. Generate succeeds, clamps hook_duration_ms (9000 -> 4000), persists hook_text & thumb_offset_ms
        with (
            patch("app.api.v1.reels.render_book_reel", side_effect=fake_render),
            patch("app.api.v1.reels.upload_to_supabase_storage", side_effect=fake_upload),
        ):
            gen_res = await client.post(
                "/api/reels/generate",
                files={"image": ("page.jpg", _sample_jpeg_bytes(), "image/jpeg")},
                data={
                    "quote": "Kimda-kim yomonlikdan saqlansa va sabr qilsa...",
                    "book_title": "Qissasi Rabg'uziy",
                    "author": "Nosiriddin Rabg'uziy",
                    "hook_text": "  Bu birgina gap butun kitobga teng...  ",
                    "hook_duration_ms": "9000",
                    "thumb_offset_ms": "3000",
                },
            )
        assert gen_res.status_code == 202
        gen_job_id = gen_res.json()["job_id"]
        configure_reels_test_env["job_ids"].append(uuid.UUID(gen_job_id))
        assert render_kwargs_log[0]["hook_text"] == "Bu birgina gap butun kitobga teng..."
        assert render_kwargs_log[0]["hook_duration_ms"] == 4000

        gen_job = (await client.get(f"/api/reels/jobs/{gen_job_id}")).json()
        assert gen_job["hook_text"] == "Bu birgina gap butun kitobga teng..."
        assert gen_job["hook_duration_ms"] == 4000
        assert gen_job["thumb_offset_ms"] == 3000

        # 3. Upload rejects negative thumb_offset_ms (HTTP 400)
        neg_up = await client.post(
            "/api/reels/upload",
            files={"video": ("ready.mp4", sample_mp4, "video/mp4")},
            data={"caption": "Test", "thumb_offset_ms": "-1"},
        )
        assert neg_up.status_code == 400

        # 4. Upload stores thumb_offset_ms & hook_text metadata with ZERO FFmpeg calls
        with (
            patch("app.api.v1.reels.render_book_reel") as mock_render,
            patch("app.api.v1.reels.upload_to_supabase_storage", side_effect=fake_upload),
        ):
            up_res = await client.post(
                "/api/reels/upload",
                files={"video": ("ready.mp4", sample_mp4, "video/mp4")},
                data={
                    "caption": "Tayyor video #kitob",
                    "thumb_offset_ms": "2500",
                    "hook_text": "Metadata hook",
                },
            )
        assert up_res.status_code == 200
        mock_render.assert_not_called()
        up_job_id = up_res.json()["job_id"]
        configure_reels_test_env["job_ids"].append(uuid.UUID(up_job_id))

        up_job = (await client.get(f"/api/reels/jobs/{up_job_id}")).json()
        assert up_job["thumb_offset_ms"] == 2500
        assert up_job["hook_text"] == "Metadata hook"

        # 5. Publish passes overridden thumb_offset_ms to publish_instagram_reel
        with patch(
            "app.api.v1.reels.publish_instagram_reel",
            new=AsyncMock(return_value="175555555555"),
        ) as mock_ig_pub:
            pub_res = await client.post(
                f"/api/reels/jobs/{up_job_id}/publish",
                json={"thumb_offset_ms": 4500},
            )
        assert pub_res.status_code == 200
        assert mock_ig_pub.await_args.kwargs["thumb_offset_ms"] == 4500

        up_job_after = (await client.get(f"/api/reels/jobs/{up_job_id}")).json()
        assert up_job_after["thumb_offset_ms"] == 4500
