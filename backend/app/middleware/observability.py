from __future__ import annotations

import json
import re
import time
import traceback
import uuid
from datetime import datetime, timezone
from typing import Any
from urllib.parse import parse_qsl, urlencode

from sqlalchemy import select
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.database import get_session_factory
from app.core.security import ACCESS_TOKEN_COOKIE, decode_access_token, extract_client_ip
from app.models.observability import ErrorLog, RequestLog, UserSession
from app.models.user_shelf import User

_ROUTINE_401_PATHS = {"/api/v1/auth/me", "/api/v1/bootstrap"}
_SKIP_REQUEST_LOG_GET_PATHS = {
    "/api/v1/health",
    "/api/v1/admin/requests",
    "/api/v1/admin/errors",
}
_SENSITIVE_KEY_TOKENS = (
    "password",
    "token",
    "credential",
    "secret",
    "cookie",
    "authorization",
    "jwt",
    "api_key",
)
_MAX_JSON_BUFFER_BYTES = 65536
_MAX_REQUEST_SUMMARY_BYTES = 2048

_SCRUB_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    # JWTs (three base64url segments starting with eyJ)
    (re.compile(r"eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"), "[REDACTED_JWT]"),
    # Supabase service keys
    (re.compile(r"sb_secret_[A-Za-z0-9_-]+"), "[REDACTED_SUPABASE_KEY]"),
    # Google / Gemini API keys
    (re.compile(r"AIza[A-Za-z0-9_-]{30,}"), "[REDACTED_GEMINI_KEY]"),
    # Telegram Bot API tokens (<digits>:<token>)
    (re.compile(r"\b\d{8,12}:[A-Za-z0-9_-]{30,}\b"), "[REDACTED_TELEGRAM_TOKEN]"),
    # Instagram / Meta Graph API access tokens
    (re.compile(r"\b(?:EAA|IGAA|IGQW)[A-Za-z0-9]{20,}\b"), "[REDACTED_IG_TOKEN]"),
    # Bearer tokens
    (re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+"), "Bearer [REDACTED]"),
    # Cookie access_token values
    (re.compile(r"(?i)\baccess_token=[^;\s\"']+"), "access_token=[REDACTED]"),
    # PostgreSQL URI credentials
    (re.compile(r"(?i)(postgres(?:ql)?(?:\+\w+)?://[^:\s]+:)[^@\s]+(@)"), r"\1[REDACTED]\2"),
    # Generic password / token / credential key-value assignments
    (
        re.compile(
            r"(?i)(\"?(?:password|credential|jwt_secret_key|service_role_key|authorization)\"?\s*[:=]\s*\"?)[^\",\s}]+"
        ),
        r"\1[REDACTED]",
    ),
]


def scrub_sensitive_text(raw: str | None, max_len: int = 8000) -> str:
    if not raw:
        return ""
    cleaned = raw
    for pattern, replacement in _SCRUB_PATTERNS:
        cleaned = pattern.sub(replacement, cleaned)
    if len(cleaned) > max_len:
        cleaned = cleaned[: max_len - 3] + "..."
    return cleaned


def _is_sensitive_key(key: str) -> bool:
    low = key.lower()
    return any(tok in low for tok in _SENSITIVE_KEY_TOKENS)


def scrub_query_params(raw_qs: bytes | str | None) -> str | None:
    if not raw_qs:
        return None
    qs_str = raw_qs.decode("latin-1", errors="ignore") if isinstance(raw_qs, bytes) else raw_qs
    qs_str = qs_str.strip()
    if not qs_str:
        return None
    try:
        pairs = parse_qsl(qs_str, keep_blank_values=True)
        if pairs:
            scrubbed_pairs = [
                (k, "[REDACTED]" if _is_sensitive_key(k) else scrub_sensitive_text(v, max_len=200))
                for k, v in pairs
            ]
            encoded = urlencode(scrubbed_pairs)
            return scrub_sensitive_text(encoded, max_len=1000) or None
    except Exception:
        pass
    return scrub_sensitive_text(qs_str, max_len=1000) or None


def _scrub_json_value(value: Any, depth: int = 0) -> Any:
    if depth >= 4:
        return "[TRUNCATED]"
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for idx, (k, v) in enumerate(value.items()):
            if idx >= 30:
                out["_more_keys"] = len(value) - idx
                break
            key_str = str(k)
            if _is_sensitive_key(key_str):
                out[key_str] = "[REDACTED]"
            else:
                out[key_str] = _scrub_json_value(v, depth + 1)
        return out
    if isinstance(value, list):
        limit = 10
        items = [_scrub_json_value(item, depth + 1) for item in value[:limit]]
        if len(value) > limit:
            items.append(f"... (+{len(value) - limit} more)")
        return items
    if isinstance(value, str):
        return scrub_sensitive_text(value, max_len=300)
    if isinstance(value, (int, float, bool)) or value is None:
        return value
    return scrub_sensitive_text(str(value), max_len=200)


def summarize_json_payload(raw_bytes: bytes) -> dict[str, Any] | list[Any] | None:
    if not raw_bytes:
        return None
    try:
        parsed = json.loads(raw_bytes.decode("utf-8", errors="ignore"))
    except Exception:
        return None
    if not isinstance(parsed, (dict, list)):
        return None

    scrubbed = _scrub_json_value(parsed)
    encoded = json.dumps(scrubbed, ensure_ascii=False).encode("utf-8")
    if len(encoded) <= _MAX_REQUEST_SUMMARY_BYTES:
        return scrubbed

    if isinstance(scrubbed, dict):
        return {
            "_truncated": True,
            "keys": list(scrubbed.keys())[:20],
            "size_bytes": len(encoded),
        }
    return {
        "_truncated": True,
        "items_count": len(parsed),
        "size_bytes": len(encoded),
    }


def _headers_from_scope(scope: Scope) -> dict[str, str]:
    result: dict[str, str] = {}
    for raw_k, raw_v in scope.get("headers") or []:
        key = raw_k.decode("latin-1").lower()
        if key in {"cookie", "authorization"}:
            # Never store raw cookie or authorization headers in the dict returned for logging
            continue
        result[key] = raw_v.decode("latin-1")
    return result


def _extract_cookie_identity_token(scope: Scope) -> tuple[uuid.UUID, str] | None:
    """Decode (user_id, jti) from access_token cookie in memory without ever persisting the token."""
    for raw_k, raw_v in scope.get("headers") or []:
        if raw_k.decode("latin-1").lower() != "cookie":
            continue
        cookie_header = raw_v.decode("latin-1")
        for part in cookie_header.split(";"):
            if "=" not in part:
                continue
            k, v = part.split("=", 1)
            if k.strip() == ACCESS_TOKEN_COOKIE:
                try:
                    return decode_access_token(v.strip())
                except Exception:
                    return None
    return None


def _error_type_for_status(status_code: int) -> str:
    mapping = {
        400: "BadRequestError",
        401: "UnauthorizedError",
        403: "ForbiddenError",
        404: "NotFoundError",
        405: "MethodNotAllowedError",
        409: "ConflictError",
        413: "PayloadTooLargeError",
        422: "RequestValidationError",
        429: "TooManyRequestsError",
        503: "ServiceUnavailableError",
    }
    if status_code in mapping:
        return mapping[status_code]
    return "HTTPServerError" if status_code >= 500 else "HTTPException"


def _extract_error_message(body_bytes: bytes, status_code: int) -> str:
    if not body_bytes:
        return f"HTTP {status_code}"
    try:
        parsed: Any = json.loads(body_bytes.decode("utf-8", errors="ignore"))
        if isinstance(parsed, dict):
            detail = parsed.get("detail") or parsed.get("message")
            if isinstance(detail, str) and detail.strip():
                return scrub_sensitive_text(detail.strip(), max_len=2000)
            if detail is not None:
                return scrub_sensitive_text(json.dumps(detail, ensure_ascii=False), max_len=2000)
    except Exception:
        pass
    text_body = body_bytes.decode("utf-8", errors="ignore").strip()
    return scrub_sensitive_text(text_body, max_len=2000) or f"HTTP {status_code}"


def _should_log_request(method: str, path: str) -> bool:
    if not (
        path.startswith("/api/v1/")
        or path == "/api/v1"
        or path.startswith("/api/reels/")
        or path == "/api/reels"
    ):
        return False
    if method == "OPTIONS":
        return False
    if method == "GET" and (
        path in _SKIP_REQUEST_LOG_GET_PATHS
        or path.startswith("/api/reels/jobs")
        or path.startswith("/api/v1/reels/jobs")
    ):
        return False
    return True


async def _persist_observability(
    *,
    scope: Scope,
    state: dict[str, Any],
    request_id: str,
    method: str,
    path: str,
    query_params: str | None,
    request_summary: dict[str, Any] | list[Any] | None,
    status_code: int,
    duration_ms: int,
    ip_address: str | None,
    user_agent: str | None,
    log_request: bool,
    log_error: bool,
    error_type: str | None = None,
    error_message: str | None = None,
    stack_trace: str | None = None,
) -> None:
    """Persist RequestLog and/or ErrorLog using an isolated async DB session."""
    if not log_request and not log_error:
        return

    try:
        session_factory = get_session_factory()
        async with session_factory() as log_db:
            user_id: uuid.UUID | None = (
                state.get("user_id") if isinstance(state.get("user_id"), uuid.UUID) else None
            )
            user_email: str | None = (
                str(state["user_email"]) if state.get("user_email") else None
            )
            user_name: str | None = str(state["user_name"]) if state.get("user_name") else None

            if user_id is None:
                cookie_ident = _extract_cookie_identity_token(scope)
                if cookie_ident is not None:
                    cookie_uid, cookie_jti = cookie_ident
                    now = datetime.now(timezone.utc)
                    row = (
                        await log_db.execute(
                            select(User.id, User.email, User.full_name)
                            .join(UserSession, UserSession.user_id == User.id)
                            .where(
                                User.id == cookie_uid,
                                User.is_active.is_(True),
                                UserSession.jti == cookie_jti,
                                UserSession.revoked_at.is_(None),
                                UserSession.expires_at > now,
                            )
                        )
                    ).one_or_none()
                    if row is not None:
                        user_id, user_email, user_name = row[0], row[1], row[2]
            elif user_email is None or user_name is None:
                row = (
                    await log_db.execute(
                        select(User.email, User.full_name).where(User.id == user_id)
                    )
                ).one_or_none()
                if row is not None:
                    user_email = user_email or row[0]
                    user_name = user_name or row[1]

            safe_ua = scrub_sensitive_text(user_agent, max_len=500) if user_agent else None
            safe_ip = ip_address[:45] if ip_address else None
            safe_duration = max(0, duration_ms)

            if log_request:
                log_db.add(
                    RequestLog(
                        request_id=request_id[:36],
                        user_id=user_id,
                        user_email=user_email[:255] if user_email else None,
                        user_name=user_name[:150] if user_name else None,
                        method=method[:10],
                        path=path[:255],
                        query_params=query_params,
                        request_summary=request_summary,
                        status_code=status_code,
                        duration_ms=safe_duration,
                        ip_address=safe_ip,
                        user_agent=safe_ua,
                    )
                )

            if log_error:
                log_db.add(
                    ErrorLog(
                        request_id=request_id[:36],
                        user_id=user_id,
                        method=method[:10],
                        path=path[:255],
                        query_params=query_params,
                        request_summary=request_summary,
                        status_code=status_code,
                        error_type=(error_type or _error_type_for_status(status_code))[:120],
                        message=scrub_sensitive_text(error_message, max_len=4000)
                        or f"HTTP {status_code}",
                        stack_trace=scrub_sensitive_text(stack_trace, max_len=8000)
                        if stack_trace
                        else None,
                        ip_address=safe_ip,
                        user_agent=safe_ua,
                        duration_ms=safe_duration,
                        resolved=False,
                    )
                )

            await log_db.commit()
    except Exception:
        # Never crash the HTTP response if logging storage itself is unavailable
        pass


class ObservabilityMiddleware:
    """
    Pure ASGI middleware that attaches X-Request-ID, measures duration_ms,
    records per-user /api/v1/* requests to request_logs, and automatically
    persists 4xx/5xx and unhandled 500 errors to error_logs.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request_id = str(uuid.uuid4())
        state = scope.setdefault("state", {})
        state["request_id"] = request_id

        start = time.perf_counter()
        method = str(scope.get("method", "GET")).upper()
        path = str(scope.get("path", "/"))
        query_params = scrub_query_params(scope.get("query_string", b""))
        safe_headers = _headers_from_scope(scope)
        client_tuple = scope.get("client")
        client_host = client_tuple[0] if client_tuple and len(client_tuple) > 0 else None
        ip_address = extract_client_ip(safe_headers, client_host)
        user_agent = safe_headers.get("user-agent")

        # Safely capture JSON request body for mutating endpoints without buffering multipart uploads
        content_type = safe_headers.get("content-type", "").lower()
        is_json_mutation = (
            method in {"POST", "PATCH", "PUT", "DELETE"} and "application/json" in content_type
        )
        captured_req_body = bytearray()
        active_receive: Receive = receive

        if is_json_mutation:
            try:
                content_length = int(safe_headers.get("content-length") or "0")
            except ValueError:
                content_length = 0

            if content_length <= _MAX_JSON_BUFFER_BYTES:
                chunks: list[bytes] = []
                total_len = 0
                more_body = True
                while more_body and total_len <= _MAX_JSON_BUFFER_BYTES:
                    msg = await receive()
                    if msg["type"] != "http.request":
                        break
                    chunk = msg.get("body", b"")
                    if chunk:
                        chunks.append(chunk)
                        total_len += len(chunk)
                    more_body = bool(msg.get("more_body", False))

                full_body = b"".join(chunks)
                captured_req_body.extend(full_body[:_MAX_JSON_BUFFER_BYTES])
                replayed = False

                async def replay_receive() -> Message:
                    nonlocal replayed
                    if not replayed:
                        replayed = True
                        return {
                            "type": "http.request",
                            "body": full_body,
                            "more_body": more_body,
                        }
                    return await receive()

                active_receive = replay_receive
            else:
                max_tee = 16384

                async def tee_receive() -> Message:
                    msg = await receive()
                    if msg["type"] == "http.request" and len(captured_req_body) < max_tee:
                        chunk = msg.get("body", b"")
                        if chunk:
                            captured_req_body.extend(chunk[: max_tee - len(captured_req_body)])
                    return msg

                active_receive = tee_receive

        status_code: int | None = None
        response_started = False
        captured_resp_body = bytearray()
        max_capture = 4096

        async def send_wrapper(message: Message) -> None:
            nonlocal status_code, response_started
            if message["type"] == "http.response.start":
                response_started = True
                status_code = int(message["status"])
                raw_headers = list(message.get("headers", []))
                raw_headers.append((b"x-request-id", request_id.encode("ascii")))
                message["headers"] = raw_headers
            elif (
                message["type"] == "http.response.body"
                and status_code is not None
                and status_code >= 400
                and len(captured_resp_body) < max_capture
            ):
                chunk = message.get("body", b"")
                if chunk:
                    remaining = max_capture - len(captured_resp_body)
                    captured_resp_body.extend(chunk[:remaining])

            await send(message)

        try:
            await self.app(scope, active_receive, send_wrapper)
        except Exception as exc:
            duration_ms = int((time.perf_counter() - start) * 1000)
            tb_text = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
            req_summary = summarize_json_payload(bytes(captured_req_body)) if is_json_mutation else None

            await _persist_observability(
                scope=scope,
                state=state,
                request_id=request_id,
                method=method,
                path=path,
                query_params=query_params,
                request_summary=req_summary,
                status_code=500,
                duration_ms=duration_ms,
                ip_address=ip_address,
                user_agent=user_agent,
                log_request=_should_log_request(method, path),
                log_error=True,
                error_type=type(exc).__name__,
                error_message=str(exc) or type(exc).__name__,
                stack_trace=tb_text,
            )

            if not response_started:
                payload = json.dumps(
                    {
                        "detail": "Ichki server xatoligi yuz berdi.",
                        "request_id": request_id,
                    },
                    ensure_ascii=False,
                ).encode("utf-8")
                await send(
                    {
                        "type": "http.response.start",
                        "status": 500,
                        "headers": [
                            (b"content-type", b"application/json; charset=utf-8"),
                            (b"content-length", str(len(payload)).encode("ascii")),
                            (b"x-request-id", request_id.encode("ascii")),
                        ],
                    }
                )
                await send({"type": "http.response.body", "body": payload})
            return

        final_status = status_code if status_code is not None else 200
        log_req = _should_log_request(method, path)
        log_err = final_status >= 400 and not (
            final_status == 401 and method == "GET" and path in _ROUTINE_401_PATHS
        )

        if log_req or log_err:
            duration_ms = int((time.perf_counter() - start) * 1000)
            req_summary = (
                summarize_json_payload(bytes(captured_req_body)) if is_json_mutation else None
            )
            await _persist_observability(
                scope=scope,
                state=state,
                request_id=request_id,
                method=method,
                path=path,
                query_params=query_params,
                request_summary=req_summary,
                status_code=final_status,
                duration_ms=duration_ms,
                ip_address=ip_address,
                user_agent=user_agent,
                log_request=log_req,
                log_error=log_err,
                error_type=_error_type_for_status(final_status) if log_err else None,
                error_message=_extract_error_message(bytes(captured_resp_body), final_status)
                if log_err
                else None,
                stack_trace=None,
            )
