from __future__ import annotations

import json
import re
import time
import traceback
import uuid
from typing import Any

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.database import get_session_factory
from app.core.security import ACCESS_TOKEN_COOKIE, decode_access_token, extract_client_ip
from app.models.observability import ErrorLog

_ROUTINE_401_PATHS = {"/api/v1/auth/me", "/api/v1/bootstrap"}

_SCRUB_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    # JWTs (three base64url segments starting with eyJ)
    (re.compile(r"eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"), "[REDACTED_JWT]"),
    # Supabase service keys
    (re.compile(r"sb_secret_[A-Za-z0-9_-]+"), "[REDACTED_SUPABASE_KEY]"),
    # Bearer tokens
    (re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+"), "Bearer [REDACTED]"),
    # Cookie access_token values
    (re.compile(r"(?i)\baccess_token=[^;\s\"']+"), "access_token=[REDACTED]"),
    # PostgreSQL URI credentials
    (re.compile(r"(?i)(postgres(?:ql)?(?:\+\w+)?://[^:\s]+:)[^@\s]+(@)"), r"\1[REDACTED]\2"),
    # Generic password / token / credential key-value assignments
    (
        re.compile(r"(?i)(\"?(?:password|credential|jwt_secret_key|service_role_key|authorization)\"?\s*[:=]\s*\"?)[^\",\s}]+"),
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


def _headers_from_scope(scope: Scope) -> dict[str, str]:
    result: dict[str, str] = {}
    for raw_k, raw_v in scope.get("headers") or []:
        key = raw_k.decode("latin-1").lower()
        if key in {"cookie", "authorization"}:
            # Never store raw cookie or authorization headers in the dict returned for logging
            continue
        result[key] = raw_v.decode("latin-1")
    return result


def _extract_user_id_from_cookie(scope: Scope) -> uuid.UUID | None:
    """Best-effort user_id resolution from access_token cookie in memory without ever persisting the token."""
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
                    user_id, _jti = decode_access_token(v.strip())
                    return user_id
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


async def _persist_error_log(
    *,
    request_id: str,
    user_id: uuid.UUID | None,
    method: str,
    path: str,
    status_code: int,
    error_type: str,
    message: str,
    stack_trace: str | None,
    ip_address: str | None,
    user_agent: str | None,
    duration_ms: int,
) -> None:
    """Persist an ErrorLog row using an isolated async DB session so rolled-back route transactions never lose it."""
    try:
        session_factory = get_session_factory()
        async with session_factory() as log_db:
            log_db.add(
                ErrorLog(
                    request_id=request_id[:36],
                    user_id=user_id,
                    method=method[:10],
                    path=path[:255],
                    status_code=status_code,
                    error_type=error_type[:120],
                    message=scrub_sensitive_text(message, max_len=4000) or f"HTTP {status_code}",
                    stack_trace=scrub_sensitive_text(stack_trace, max_len=8000) if stack_trace else None,
                    ip_address=ip_address[:45] if ip_address else None,
                    user_agent=scrub_sensitive_text(user_agent, max_len=500) if user_agent else None,
                    duration_ms=max(0, duration_ms),
                    resolved=False,
                )
            )
            await log_db.commit()
    except Exception:
        # Never crash the error response if logging storage itself is unavailable
        pass


class ObservabilityMiddleware:
    """
    Pure ASGI middleware that attaches X-Request-ID, measures duration_ms,
    and automatically persists 4xx/5xx and unhandled 500 errors to error_logs.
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
        safe_headers = _headers_from_scope(scope)
        client_tuple = scope.get("client")
        client_host = client_tuple[0] if client_tuple and len(client_tuple) > 0 else None
        ip_address = extract_client_ip(safe_headers, client_host)
        user_agent = safe_headers.get("user-agent")

        status_code: int | None = None
        response_started = False
        captured_body = bytearray()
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
                and len(captured_body) < max_capture
            ):
                chunk = message.get("body", b"")
                if chunk:
                    remaining = max_capture - len(captured_body)
                    captured_body.extend(chunk[:remaining])

            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception as exc:
            duration_ms = int((time.perf_counter() - start) * 1000)
            user_id = state.get("user_id") or _extract_user_id_from_cookie(scope)
            tb_text = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))

            await _persist_error_log(
                request_id=request_id,
                user_id=user_id if isinstance(user_id, uuid.UUID) else None,
                method=method,
                path=path,
                status_code=500,
                error_type=type(exc).__name__,
                message=str(exc) or type(exc).__name__,
                stack_trace=tb_text,
                ip_address=ip_address,
                user_agent=user_agent,
                duration_ms=duration_ms,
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

        # Log handled 4xx / 5xx responses (excluding routine unauthenticated 401 checks)
        if status_code is not None and status_code >= 400:
            if status_code == 401 and method == "GET" and path in _ROUTINE_401_PATHS:
                return

            duration_ms = int((time.perf_counter() - start) * 1000)
            user_id = state.get("user_id") or _extract_user_id_from_cookie(scope)
            await _persist_error_log(
                request_id=request_id,
                user_id=user_id if isinstance(user_id, uuid.UUID) else None,
                method=method,
                path=path,
                status_code=status_code,
                error_type=_error_type_for_status(status_code),
                message=_extract_error_message(bytes(captured_body), status_code),
                stack_trace=None,
                ip_address=ip_address,
                user_agent=user_agent,
                duration_ms=duration_ms,
            )
