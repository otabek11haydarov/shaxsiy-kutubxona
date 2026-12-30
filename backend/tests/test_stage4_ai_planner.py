from __future__ import annotations

import uuid
from unittest.mock import AsyncMock, patch

import httpx
import pydantic
import pytest
from google import genai
from google.genai import _transformers, types
from sqlalchemy import delete, or_, select

from app.core.config import get_settings
from app.core.database import dispose_engine, get_session_factory
from app.main import app
from app.models.ai_plan import AiReadingPlan
from app.models.catalog import Book
from app.models.observability import AdminAuditLog, ErrorLog, RequestLog, UserSession
from app.models.user_shelf import ShelfStatus, User, UserBook
from app.schemas.ai_plan import (
    AiGeneratedPlan,
    AiPlannedBook,
    AiQuartersPlan,
    AiReservePlan,
)


@pytest.fixture(autouse=True)
async def cleanup_stage4_ai_tests(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "pytest-google-client.apps.googleusercontent.com")
    monkeypatch.setenv("ALLOW_ONLY_GMAIL", "true")
    monkeypatch.setenv("COOKIE_SECURE", "false")
    monkeypatch.setenv("AI_DAILY_LIMIT_PER_USER", "2")
    get_settings.cache_clear()
    await dispose_engine()

    created_subs: list[str] = []
    created_book_titles: list[str] = []

    try:
        yield {"subs": created_subs, "book_titles": created_book_titles}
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
                await db.execute(delete(AiReadingPlan).where(AiReadingPlan.user_id.in_(user_ids)))
                await db.execute(delete(UserBook).where(UserBook.user_id.in_(user_ids)))
                await db.execute(
                    delete(AdminAuditLog).where(AdminAuditLog.admin_user_id.in_(user_ids))
                )
                await db.execute(delete(RequestLog).where(RequestLog.user_id.in_(user_ids)))
                await db.execute(delete(ErrorLog).where(ErrorLog.user_id.in_(user_ids)))
                await db.execute(delete(UserSession).where(UserSession.user_id.in_(user_ids)))
                await db.execute(delete(Book).where(Book.created_by_user_id.in_(user_ids)))
            if created_book_titles:
                await db.execute(delete(Book).where(Book.title.in_(created_book_titles)))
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
        return await client.post("/api/v1/auth/google", json={"credential": f"tok-{sub}"})


def _sample_ai_plan(new_book_title: str, skipped_title: str) -> AiGeneratedPlan:
    return AiGeneratedPlan(
        overview="Data Analytics va tarix qiziqishlaringizga mos muvozanatli 1 yillik mutolaa strategiyasi.",
        yearly_page_budget=6600,
        quarters=AiQuartersPlan(
            Q1=[
                AiPlannedBook(
                    title="O'tkan kunlar",
                    author="Abdulla Qodiriy",
                    genre_slug="ozbek-adabiyoti",
                    estimated_pages=380,
                    difficulty="medium",
                    is_ai_addition=False,
                    reason="O'zbek klassikasi bilan yilni yengil boshlash uchun.",
                ),
                AiPlannedBook(
                    title=new_book_title,
                    author="Martin Kleppmann",
                    genre_slug="data-va-sport",
                    estimated_pages=420,
                    difficulty="heavy",
                    is_ai_addition=True,
                    reason="Data Engineering poydevorini mustahkamlash uchun AI tavsiyasi.",
                ),
            ],
            Q2=[
                AiPlannedBook(
                    title=skipped_title,
                    author="Ray Bradbury",
                    genre_slug="ilmiy-fantastika",
                    estimated_pages=220,
                    difficulty="easy",
                    is_ai_addition=False,
                    reason="Ilmiy-fantastika orqali dam olish uchun.",
                )
            ],
            Q3=[],
            Q4=[],
        ),
        reserve=AiReservePlan(
            year2=[],
            paper_reread=[],
            free_time=[],
        ),
        strategy_notes=[
            "Og'ir texnik kitobdan so'ng yengil badiiy asarga o'ting.",
            "Har kuni kamida 20 bet o'qish zanjirini saqlang.",
        ],
    )


def test_google_genai_response_schema_builds_without_validation_error():
    cfg = types.GenerateContentConfig(
        response_mime_type="application/json",
        response_schema=AiGeneratedPlan,
    )
    client = genai.Client(api_key="dummy-key")
    schema = _transformers.t_schema(client._api_client, cfg.response_schema)
    assert isinstance(schema, types.Schema)
    assert schema.properties is not None
    assert "yearly_page_budget" in schema.properties
    assert "quarters" in schema.properties
    assert "reserve" in schema.properties

    # Post-parse business validators still enforce yearly_page_budget >= 1 and estimated_pages >= 1
    with pytest.raises(pydantic.ValidationError):
        AiPlannedBook(
            title="Test",
            author="Author",
            genre_slug="tarix",
            estimated_pages=0,
            difficulty="easy",
            is_ai_addition=False,
            reason="Reason",
        )

    with pytest.raises(pydantic.ValidationError):
        AiGeneratedPlan(
            overview="Overview",
            yearly_page_budget=0,
            quarters=AiQuartersPlan(),
            reserve=AiReservePlan(),
            strategy_notes=[],
        )


def test_gemini_503_high_demand_automatically_falls_back_to_next_model():
    from app.services.ai_planner import AiUpstreamOverloadedError, _call_gemini_sync

    sample = _sample_ai_plan("Fallback Book", "Skip Book")
    called_models: list[str] = []

    class FakeModels:
        def generate_content(self, *, model, contents, config):
            called_models.append(model)
            if model == "gemini-3.5-flash-lite":
                raise RuntimeError(
                    "503 UNAVAILABLE. {'error': {'code': 503, 'message': 'This model is currently experiencing high demand.'}}"
                )

            class FakeResp:
                text = sample.model_dump_json()
                parsed = None

            return FakeResp()

    class FakeClient:
        def __init__(self, **_kwargs):
            self.models = FakeModels()

    with (
        patch("app.services.ai_planner.genai.Client", FakeClient),
        patch("app.services.ai_planner.time.sleep"),
    ):
        plan, used_model = _call_gemini_sync(
            api_key="dummy",
            model_name="gemini-2.5-flash",  # deprecated model remaps to gemini-3.5-flash-lite first
            system_instruction="sys",
            user_prompt="usr",
        )

    assert used_model == "gemini-3.1-flash-lite"
    assert called_models == ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]
    assert plan.yearly_page_budget == 6600

    # If every candidate across both passes returns 503, raises clean AiUpstreamOverloadedError
    class Always503Models:
        def generate_content(self, *, model, contents, config):
            raise RuntimeError("503 UNAVAILABLE: high demand")

    class Always503Client:
        def __init__(self, **_kwargs):
            self.models = Always503Models()

    with (
        patch("app.services.ai_planner.genai.Client", Always503Client),
        patch("app.services.ai_planner.time.sleep"),
    ):
        with pytest.raises(AiUpstreamOverloadedError):
            _call_gemini_sync(
                api_key="dummy",
                model_name="gemini-3.5-flash-lite",
                system_instruction="sys",
                user_prompt="usr",
            )


async def test_ai_planner_missing_key_returns_503(
    monkeypatch: pytest.MonkeyPatch,
    cleanup_stage4_ai_tests,
):
    sub = f"pytest-ai503-{uuid.uuid4().hex[:10]}"
    email = f"pytest.ai503.{uuid.uuid4().hex[:8]}@gmail.com"
    cleanup_stage4_ai_tests["subs"].append(sub)

    monkeypatch.setenv("GEMINI_API_KEY", "")
    get_settings.cache_clear()

    async with _make_client() as client:
        assert (await _login_google(client, sub=sub, email=email, name="AI 503")).status_code == 200
        res = await client.post(
            "/api/v1/ai/reading-plan/generate",
            json={
                "occupation": "Data Analytics talabasi",
                "interests": ["Tarix"],
                "daily_page_goal": 20,
                "book_languages": ["uz"],
                "language": "uz",
            },
        )
        assert res.status_code == 503


async def test_ai_planner_generate_rate_limit_admin_unlimited_and_apply_protects_completed(
    monkeypatch: pytest.MonkeyPatch,
    cleanup_stage4_ai_tests,
):
    user_sub = f"pytest-aiusr-{uuid.uuid4().hex[:10]}"
    user_email = f"pytest.aiusr.{uuid.uuid4().hex[:8]}@gmail.com"
    admin_sub = f"pytest-aiadm-{uuid.uuid4().hex[:10]}"
    admin_email = f"pytest.aiadm.{uuid.uuid4().hex[:8]}@gmail.com"
    cleanup_stage4_ai_tests["subs"].extend([user_sub, admin_sub])

    monkeypatch.setenv("GEMINI_API_KEY", "AIzaSyPytestDummyKey12345678901234567890")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-2.5-flash")
    monkeypatch.setenv("AI_DAILY_LIMIT_PER_USER", "2")
    monkeypatch.setenv("ADMIN_EMAILS", f"nlidernomerr1@gmail.com,{admin_email}")
    get_settings.cache_clear()

    unique_new_title = f"Pytest Data Intensive {uuid.uuid4().hex[:6]}"
    unique_skip_title = f"Pytest Excluded Book {uuid.uuid4().hex[:6]}"
    cleanup_stage4_ai_tests["book_titles"].extend([unique_new_title, unique_skip_title])
    mock_plan = _sample_ai_plan(unique_new_title, unique_skip_title)

    req_body = {
        "occupation": "Data Analytics talabasi",
        "interests": ["Tarix", "Texnologiya / Data"],
        "daily_page_goal": 20,
        "book_languages": ["uz", "en"],
        "extra_completed_books": ["1984"],
        "wishlist_books": ["O'tkan kunlar"],
        "allow_ai_additions": True,
        "language": "uz",
    }

    # 1. Regular user: 2 generations succeed, 3rd returns 429 Too Many Requests
    async with _make_client() as user_client:
        assert (
            await _login_google(user_client, sub=user_sub, email=user_email, name="AI Reader")
        ).status_code == 200

        # Add a completed book & an unstarted want_to_read book to verify apply safety
        search_res = await user_client.get(
            "/api/v1/books/search",
            params={"q": "O'tkan kunlar", "include_external": "false"},
        )
        assert search_res.status_code == 200
        otkan_id = search_res.json()["local_matches"][0]["id"]

        # Put "O'tkan kunlar" on user's shelf as COMPLETED -> apply MUST NOT overwrite or delete it!
        comp_res = await user_client.post(
            "/api/v1/shelves",
            json={
                "book_id": otkan_id,
                "status": "completed",
                "format": "paper",
                "total_pages": 380,
                "current_page": 380,
            },
        )
        assert comp_res.status_code == 201
        completed_ub_id = comp_res.json()["id"]

        with patch(
            "app.services.ai_planner._call_gemini_sync",
            return_value=(mock_plan, "gemini-3.5-flash-lite"),
        ):
            r1 = await user_client.post("/api/v1/ai/reading-plan/generate", json=req_body)
            assert r1.status_code == 200
            d1 = r1.json()
            plan_id = d1["plan_id"]
            assert d1["remaining_today"] == 1
            assert d1["plan"]["yearly_page_budget"] == 6600

            r2 = await user_client.post("/api/v1/ai/reading-plan/generate", json=req_body)
            assert r2.status_code == 200
            assert r2.json()["remaining_today"] == 0

            # 3rd attempt hits 429
            r3 = await user_client.post("/api/v1/ai/reading-plan/generate", json=req_body)
            assert r3.status_code == 429

        # History endpoint returns both saved plans
        hist_res = await user_client.get("/api/v1/ai/reading-plan/history")
        assert hist_res.status_code == 200
        assert len(hist_res.json()) == 2

        # Apply plan in replace_plan mode with unique_skip_title excluded
        with patch(
            "app.api.v1.ai_planner.lookup_external_books",
            new=AsyncMock(return_value=[]),
        ):
            apply_res = await user_client.post(
                f"/api/v1/ai/reading-plan/{plan_id}/apply",
                json={
                    "mode": "replace_plan",
                    "excluded_titles": [unique_skip_title],
                },
            )
        assert apply_res.status_code == 200
        apply_data = apply_res.json()
        # unique_new_title applied & created in catalog; O'tkan kunlar (completed) + unique_skip_title skipped
        assert apply_data["applied_count"] == 1
        assert apply_data["skipped_count"] == 2
        assert apply_data["created_catalog_books"] == 1

        # Verify completed book was untouched and new AI book is in Q1 want_to_read
        shelves_res = await user_client.get("/api/v1/shelves")
        assert shelves_res.status_code == 200
        shelves = shelves_res.json()
        by_id = {s["id"]: s for s in shelves}
        assert completed_ub_id in by_id
        assert by_id[completed_ub_id]["status"] == ShelfStatus.completed.value
        new_items = [s for s in shelves if s["book"]["title"] == unique_new_title]
        assert len(new_items) == 1
        assert new_items[0]["status"] == ShelfStatus.want_to_read.value
        assert new_items[0]["quarter"] == "Q1"

    # 2. Admin user has unlimited daily quota (3rd call still succeeds with 200)
    async with _make_client() as admin_client:
        assert (
            await _login_google(admin_client, sub=admin_sub, email=admin_email, name="AI Admin")
        ).status_code == 200

        with patch(
            "app.services.ai_planner._call_gemini_sync",
            return_value=(mock_plan, "gemini-3.5-flash-lite"),
        ):
            for _ in range(3):
                res = await admin_client.post("/api/v1/ai/reading-plan/generate", json=req_body)
                assert res.status_code == 200
                assert res.json()["is_unlimited"] is True
