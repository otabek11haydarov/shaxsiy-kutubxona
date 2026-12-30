from __future__ import annotations

import asyncio
import json
import time
from typing import Any

from google import genai

from app.core.config import get_settings
from app.schemas.ai_plan import (
    VALID_GENRE_SLUGS,
    AiGeneratedPlan,
    AiPlanGenerateRequest,
)
from app.services.gemini_client import (
    DEFAULT_GEMINI_MODEL,
    DEPRECATED_MODEL_REMAP as _DEPRECATED_MODEL_REMAP,
    FALLBACK_GEMINI_MODELS as _FALLBACK_GEMINI_MODELS,
    AiServiceUnavailableError,
    AiUpstreamOverloadedError,
    generate_structured_sync,
    is_transient_or_unavailable_error as _is_transient_or_unavailable_error,
    scrub_api_key as _scrub_key,
)

__all__ = [
    "AiServiceUnavailableError",
    "AiUpstreamOverloadedError",
    "_DEPRECATED_MODEL_REMAP",
    "_FALLBACK_GEMINI_MODELS",
    "_call_gemini_sync",
    "_is_transient_or_unavailable_error",
    "_scrub_key",
    "generate_reading_plan",
]


def _build_prompts(
    request: AiPlanGenerateRequest,
    existing_completed: list[str],
    existing_reading: list[str],
    available_genre_slugs: list[str],
    verified_catalog: list[dict[str, Any]] | None = None,
) -> tuple[str, str]:
    yearly_budget = request.daily_page_goal * 330
    all_completed = list(dict.fromkeys([*existing_completed, *request.extra_completed_books]))
    slugs_list = available_genre_slugs or list(VALID_GENRE_SLUGS)
    lang_directive = (
        "Write ALL human-readable text (`overview`, `reason`, `strategy_notes`) strictly in natural, "
        "modern Latin Uzbek (O'zbek lotin alifbosi)."
        if request.language == "uz"
        else "Write ALL human-readable text (`overview`, `reason`, `strategy_notes`) strictly in clear, natural English."
    )
    ai_additions_rule = (
        "Since `allow_ai_additions` is true, proactively include 2 to 4 high-value, well-known books "
        "bridging the reader's occupation and personal interests that are NOT in their wishlist or completed list, "
        "and mark ONLY those newly added recommendations with `is_ai_addition = true` (set `is_ai_addition = false` for user wishlist items)."
        if request.allow_ai_additions
        else "Since `allow_ai_additions` is false, rely strictly on the reader's wishlist (or minimal classic equivalents if wishlist is empty) and set `is_ai_addition = false` on every book."
    )

    system_instruction = (
        "You are an expert literary curator and personal reading strategist for 'Shaxsiy Kutubxona'.\n"
        "Design a realistic, energizing 1-year quarterly reading plan (Q1, Q2, Q3, Q4) plus a Reserve shelf "
        "(year2, paper_reread, free_time).\n\n"
        "STRICT RULES:\n"
        f"1. Yearly page budget MUST equal `daily_page_goal * 330` = {yearly_budget} pages "
        "(reserving ~35 buffer days per year). Keep the total `estimated_pages` across Q1–Q4 realistic "
        f"(roughly 85%–110% of {yearly_budget} pages). Overflow worthwhile books into `reserve.year2` or `reserve.free_time`.\n"
        "2. Alternate genres and `difficulty` (`easy`, `medium`, `heavy`) inside and across Q1–Q4 so the reader "
        "never faces two heavy books back-to-back and avoids reading fatigue.\n"
        "3. NEVER repeat any book from `completed_books` or `currently_reading_books` inside Q1, Q2, Q3, or Q4. "
        "Only place a completed book into `reserve.paper_reread` if the reader explicitly asked to re-read it on paper.\n"
        f"4. {ai_additions_rule}\n"
        f"5. Choose `genre_slug` strictly from this exact list: {', '.join(slugs_list)}.\n"
        "6. Keep each book's `reason` to 1 crisp, personalized sentence explaining why it fits this reader. "
        "Keep `overview` to 2–3 sentences and `strategy_notes` to 2–4 short actionable bullets.\n"
        "7. Recommend ONLY real, well-known published books with accurate authors and realistic page counts.\n"
        "8. The platform already maintains a permanent verified global catalog (`platform_verified_catalog_books`) "
        "with high-resolution covers and curated page counts. Whenever a book in `platform_verified_catalog_books` "
        "matches the reader's wishlist, profession, interests, or language, prefer its exact `title`, `author`, "
        "`genre_slug`, `pages` (as `estimated_pages`), and `difficulty` so it links seamlessly to the existing catalog entry. "
        "You may also recommend any other real published books outside the catalog whenever they better fit the reader.\n"
        f"9. {lang_directive}"
    )

    user_payload: dict[str, Any] = {
        "occupation_or_study": request.occupation,
        "interests": request.interests,
        "daily_page_goal": request.daily_page_goal,
        "yearly_page_budget": yearly_budget,
        "preferred_book_languages": request.book_languages,
        "completed_books_do_not_repeat_in_Q1_Q4": all_completed[:150],
        "currently_reading_books_do_not_repeat": existing_reading[:30],
        "wishlist_books": request.wishlist_books[:100],
        "allow_ai_additions": request.allow_ai_additions,
        "output_language": request.language,
    }
    if verified_catalog:
        user_payload["platform_verified_catalog_books"] = [
            f"{c['title']} — {c['author']} [{c['genre_slug']}, {c['pages']}p, {c['difficulty']}]"
            for c in verified_catalog[:80]
        ]
    user_prompt = (
        "Generate a personalized 1-year quarterly reading plan matching the JSON schema for this reader profile:\n"
        + json.dumps(user_payload, ensure_ascii=False)
    )
    return system_instruction, user_prompt


def _call_gemini_sync(
    *,
    api_key: str,
    model_name: str,
    system_instruction: str,
    user_prompt: str,
) -> tuple[AiGeneratedPlan, str]:
    return generate_structured_sync(
        api_key=api_key,
        model_name=model_name,
        system_instruction=system_instruction,
        user_prompt=user_prompt,
        response_schema=AiGeneratedPlan,
        temperature=0.4,
        client_cls=genai.Client,
        sleep_fn=time.sleep,
    )


async def generate_reading_plan(
    request: AiPlanGenerateRequest,
    *,
    existing_completed: list[str],
    existing_reading: list[str],
    available_genre_slugs: list[str],
    verified_catalog: list[dict[str, Any]] | None = None,
    timeout_seconds: float = 90.0,
) -> tuple[AiGeneratedPlan, str]:
    """
    Call Google Gemini (`gemini-3.5-flash-lite` with fast fallback to `gemini-3.1-flash-lite`
    and `gemini-3.5-flash`) via the shared `gemini_client` fallback router.
    """
    settings = get_settings()
    if not settings.has_gemini_config:
        msg = (
            "AI Mutolaa Rejasi xizmati hali sozlanmagan (GEMINI_API_KEY kiritilmagan)."
            if request.language == "uz"
            else "AI Reading Plan service is not configured yet (GEMINI_API_KEY is missing)."
        )
        raise AiServiceUnavailableError(msg)

    api_key = settings.gemini_api_key.strip()
    model_name = (
        (settings.gemini_model or DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
    )
    system_instruction, user_prompt = _build_prompts(
        request=request,
        existing_completed=existing_completed,
        existing_reading=existing_reading,
        available_genre_slugs=available_genre_slugs,
        verified_catalog=verified_catalog,
    )

    try:
        plan, actual_model = await asyncio.wait_for(
            asyncio.to_thread(
                _call_gemini_sync,
                api_key=api_key,
                model_name=model_name,
                system_instruction=system_instruction,
                user_prompt=user_prompt,
            ),
            timeout=timeout_seconds,
        )
    except (asyncio.TimeoutError, AiServiceUnavailableError, AiUpstreamOverloadedError):
        raise
    except Exception as exc:
        raise RuntimeError(_scrub_key(str(exc), api_key)) from exc

    expected_budget = request.daily_page_goal * 330
    if plan.yearly_page_budget <= 0:
        plan = plan.model_copy(update={"yearly_page_budget": expected_budget})

    return plan, actual_model
