from __future__ import annotations

import asyncio
import random
import threading
import time
from collections.abc import AsyncGenerator, Callable
from typing import Any, TypeVar

from google import genai
from google.genai import types
from pydantic import BaseModel

TModel = TypeVar("TModel", bound=BaseModel)


class AiServiceUnavailableError(RuntimeError):
    """Raised when GEMINI_API_KEY is missing or unconfigured."""


class AiUpstreamOverloadedError(RuntimeError):
    """Raised when all fallback Gemini models are temporarily overloaded (503/504/429)."""


class AiSafetyBlockedError(RuntimeError):
    """Raised when Gemini safety filters block the prompt or generated response."""


STRICT_SAFETY_SETTINGS: list[types.SafetySetting] = [
    types.SafetySetting(
        category=types.HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
        threshold=types.HarmBlockThreshold.BLOCK_LOW_AND_ABOVE,
    ),
    types.SafetySetting(
        category=types.HarmCategory.HARM_CATEGORY_HARASSMENT,
        threshold=types.HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE,
    ),
    types.SafetySetting(
        category=types.HarmCategory.HARM_CATEGORY_HATE_SPEECH,
        threshold=types.HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE,
    ),
    types.SafetySetting(
        category=types.HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
        threshold=types.HarmBlockThreshold.BLOCK_ONLY_HIGH,
    ),
]

_SAFETY_FINISH_TOKENS = ("SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "MODEL_ARMOR")


def _extract_chunk_safety_block_detail(chunk: Any) -> str | None:
    prompt_feedback = getattr(chunk, "prompt_feedback", None)
    if prompt_feedback is not None:
        block_reason = getattr(prompt_feedback, "block_reason", None)
        if block_reason:
            return f"prompt_block_reason={block_reason}"
    for cand in getattr(chunk, "candidates", None) or []:
        finish_reason = getattr(cand, "finish_reason", None)
        if finish_reason is not None:
            fr_str = str(finish_reason).upper()
            if any(tok in fr_str for tok in _SAFETY_FINISH_TOKENS):
                ratings_summary: list[str] = []
                for rating in getattr(cand, "safety_ratings", None) or []:
                    cat = str(getattr(rating, "category", "") or "")
                    prob = str(getattr(rating, "probability", "") or "")
                    blocked = bool(getattr(rating, "blocked", False))
                    if blocked or (prob and "NEGLIGIBLE" not in prob.upper()):
                        ratings_summary.append(f"{cat}:{prob}{'(blocked)' if blocked else ''}")
                ratings_part = f", ratings=[{', '.join(ratings_summary)}]" if ratings_summary else ""
                return f"finish_reason={finish_reason}{ratings_part}"
    return None


def _is_safety_block_exception(err_lower: str) -> bool:
    return any(
        tok in err_lower
        for tok in (
            "prohibited_content",
            "harm_category",
            "blocked by safety",
            "safety filter",
            "finish_reason.safety",
        )
    )


DEPRECATED_MODEL_REMAP: dict[str, str] = {
    "gemini-2.5-flash": "gemini-3.5-flash-lite",
    "models/gemini-2.5-flash": "gemini-3.5-flash-lite",
}

FALLBACK_GEMINI_MODELS: tuple[str, ...] = (
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash",
)

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"


def scrub_api_key(message: str, api_key: str) -> str:
    cleaned = (api_key or "").strip()
    if cleaned:
        return message.replace(cleaned, "[REDACTED_GEMINI_KEY]")
    return message


def resolve_candidate_models(model_name: str | None) -> list[str]:
    raw = (model_name or DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
    primary = DEPRECATED_MODEL_REMAP.get(raw, raw)
    return list(dict.fromkeys([primary, *FALLBACK_GEMINI_MODELS]))


def is_transient_or_unavailable_error(err_lower: str) -> bool:
    return any(
        tok in err_lower
        for tok in (
            "503",
            "unavailable",
            "high demand",
            "overloaded",
            "504",
            "deadline",
            "timeout",
            "timed out",
            "429",
            "resource_exhausted",
            "404",
            "not_found",
            "no longer available",
        )
    )


def is_overload_error(err_lower: str) -> bool:
    return any(
        tok in err_lower
        for tok in (
            "503",
            "unavailable",
            "high demand",
            "overloaded",
            "504",
            "429",
            "resource_exhausted",
            "deadline",
            "timeout",
            "timed out",
        )
    )


def build_thinking_config_kwargs(model_name: str) -> dict[str, Any]:
    if "flash-lite" not in model_name:
        return {"thinking_config": types.ThinkingConfig(thinking_budget=0)}
    return {}


def generate_structured_sync(
    *,
    api_key: str,
    model_name: str,
    system_instruction: str,
    user_prompt: str,
    response_schema: type[TModel],
    temperature: float = 0.4,
    timeout_ms: int = 30000,
    client_cls: Any | None = None,
    sleep_fn: Callable[[float], None] | None = None,
) -> tuple[TModel, str]:
    """
    Synchronously call Gemini with strict Pydantic `response_schema`, 30s per-attempt HTTP timeout,
    and 2-pass jittered backoff fallback across `FALLBACK_GEMINI_MODELS`.
    """
    active_client_cls = client_cls or genai.Client
    active_sleep_fn = sleep_fn or time.sleep
    client = active_client_cls(
        api_key=api_key,
        http_options=types.HttpOptions(timeout=timeout_ms),
    )
    candidates = resolve_candidate_models(model_name)
    last_exc: Exception | None = None
    saw_transient_overload = False

    for attempt_pass in range(2):
        for idx, candidate in enumerate(candidates):
            try:
                config_kwargs: dict[str, Any] = {
                    "system_instruction": system_instruction,
                    "response_mime_type": "application/json",
                    "response_schema": response_schema,
                    "temperature": temperature,
                    **build_thinking_config_kwargs(candidate),
                }

                response = client.models.generate_content(
                    model=candidate,
                    contents=user_prompt,
                    config=types.GenerateContentConfig(**config_kwargs),
                )
                raw_text = (getattr(response, "text", None) or "").strip()
                if raw_text:
                    return response_schema.model_validate_json(raw_text), candidate

                parsed = getattr(response, "parsed", None)
                if parsed is not None:
                    return response_schema.model_validate(parsed), candidate

                raise ValueError("Gemini bo'sh javob qaytardi.")
            except Exception as exc:
                err_lower = str(exc).lower()
                last_exc = exc
                if is_transient_or_unavailable_error(err_lower):
                    if is_overload_error(err_lower):
                        saw_transient_overload = True
                    has_more = not (attempt_pass == 1 and idx == len(candidates) - 1)
                    if has_more:
                        active_sleep_fn(0.35 + random.uniform(0.0, 0.25))
                        continue
                else:
                    raise

        if attempt_pass == 0:
            active_sleep_fn(1.2 + random.uniform(0.0, 0.4))

    if saw_transient_overload:
        raise AiUpstreamOverloadedError(
            "Google AI servers are currently experiencing temporary high demand."
        ) from last_exc
    assert last_exc is not None
    raise last_exc


async def stream_chat_with_fallback(
    *,
    api_key: str,
    model_name: str,
    system_instruction: str,
    contents: list[types.Content],
    temperature: float = 0.55,
    timeout_ms: int = 30000,
    client_cls: Any | None = None,
    sleep_fn: Callable[[float], None] | None = None,
) -> AsyncGenerator[tuple[str, str], None]:
    """
    Stream Gemini chat tokens asynchronously without blocking the FastAPI event loop.
    Yields:
      - ("delta", chunk_text) as soon as each non-empty text chunk arrives
      - ("reset", failed_model) if a model fails mid-stream before switching to fallback
      - ("done", model_used) when the stream finishes cleanly
    """
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()
    stop_event = threading.Event()
    candidates = resolve_candidate_models(model_name)
    active_client_cls = client_cls or genai.Client
    active_sleep_fn = sleep_fn or time.sleep

    def _enqueue(kind: str, payload: Any) -> None:
        if not loop.is_closed():
            loop.call_soon_threadsafe(queue.put_nowait, (kind, payload))

    def _worker() -> None:
        client = active_client_cls(
            api_key=api_key,
            http_options=types.HttpOptions(timeout=timeout_ms),
        )
        last_exc: Exception | None = None
        saw_transient_overload = False

        for attempt_pass in range(2):
            for idx, candidate in enumerate(candidates):
                if stop_event.is_set():
                    return
                emitted_any = False
                try:
                    config_kwargs: dict[str, Any] = {
                        "system_instruction": system_instruction,
                        "temperature": temperature,
                        "safety_settings": STRICT_SAFETY_SETTINGS,
                        **build_thinking_config_kwargs(candidate),
                    }
                    stream = client.models.generate_content_stream(
                        model=candidate,
                        contents=contents,
                        config=types.GenerateContentConfig(**config_kwargs),
                    )
                    for chunk in stream:
                        if stop_event.is_set():
                            return
                        safety_detail = _extract_chunk_safety_block_detail(chunk)
                        if safety_detail:
                            if emitted_any:
                                _enqueue("reset", candidate)
                            _enqueue(
                                "error",
                                AiSafetyBlockedError(
                                    f"Response blocked by Gemini safety filter ({candidate}; {safety_detail})."
                                ),
                            )
                            return
                        text_piece = getattr(chunk, "text", None) or ""
                        if text_piece:
                            emitted_any = True
                            _enqueue("delta", text_piece)

                    if emitted_any:
                        _enqueue("done", candidate)
                        return

                    raise ValueError("Gemini bo'sh javob qaytardi.")
                except Exception as exc:
                    err_lower = str(exc).lower()
                    last_exc = exc
                    if _is_safety_block_exception(err_lower):
                        if emitted_any:
                            _enqueue("reset", candidate)
                        _enqueue(
                            "error",
                            AiSafetyBlockedError(
                                f"Request blocked by Gemini safety filter ({candidate})."
                            ),
                        )
                        return
                    if is_transient_or_unavailable_error(err_lower):
                        if is_overload_error(err_lower):
                            saw_transient_overload = True
                        has_more = not (attempt_pass == 1 and idx == len(candidates) - 1)
                        if has_more and not stop_event.is_set():
                            if emitted_any:
                                _enqueue("reset", candidate)
                            backoff = (1.0 if attempt_pass == 0 else 2.0) + random.uniform(
                                0.0, 0.25
                            )
                            active_sleep_fn(backoff)
                            continue
                    else:
                        _enqueue("error", RuntimeError(scrub_api_key(str(exc), api_key)))
                        return

            if attempt_pass == 0 and not stop_event.is_set():
                active_sleep_fn(2.0 + random.uniform(0.0, 0.3))

        if saw_transient_overload:
            overloaded = AiUpstreamOverloadedError(
                "Google AI servers are currently experiencing temporary high demand."
            )
            if last_exc is not None:
                overloaded.__cause__ = RuntimeError(scrub_api_key(str(last_exc), api_key))
            _enqueue("error", overloaded)
        elif last_exc is not None:
            _enqueue("error", RuntimeError(scrub_api_key(str(last_exc), api_key)))
        else:
            _enqueue("error", RuntimeError("Gemini javob qaytarmadi."))

    worker = threading.Thread(target=_worker, daemon=True)
    worker.start()

    try:
        while True:
            kind, payload = await queue.get()
            if kind == "delta":
                yield ("delta", str(payload))
            elif kind == "reset":
                yield ("reset", str(payload))
            elif kind == "done":
                yield ("done", str(payload))
                return
            elif kind == "error":
                raise payload
    finally:
        stop_event.set()
