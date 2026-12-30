from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]
ENV_FILE_PATH = BACKEND_DIR / ".env"


def normalize_async_database_url(raw_url: str) -> str:
    """Ensure PostgreSQL URI uses the asyncpg driver and strips unsupported PgBouncer query args."""
    cleaned = raw_url.strip()
    if not cleaned:
        return ""
    if cleaned.startswith("postgres://"):
        cleaned = "postgresql+asyncpg://" + cleaned[len("postgres://") :]
    elif cleaned.startswith("postgresql://"):
        cleaned = "postgresql+asyncpg://" + cleaned[len("postgresql://") :]

    parts = urlsplit(cleaned)
    if parts.query:
        filtered_params = [
            (k, v)
            for k, v in parse_qsl(parts.query, keep_blank_values=True)
            if k.lower() not in {"pgbouncer", "connection_limit"}
        ]
        cleaned = urlunsplit(
            (parts.scheme, parts.netloc, parts.path, urlencode(filtered_params), parts.fragment)
        )
    return cleaned


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(ENV_FILE_PATH),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    database_url: str = ""
    supabase_url: str = ""
    supabase_service_role_key: str = ""
    supabase_service_key: str = ""
    supabase_storage_bucket: str = "book-covers"
    supabase_bucket: str = "reels"
    cors_origins: str = (
        "http://localhost:5173,http://localhost:5174,"
        "http://127.0.0.1:5173,http://127.0.0.1:5174,"
        "https://shaxsiy-kutubxona.vercel.app"
    )
    cors_origin_regex: str = r"^https://shaxsiy-kutubxona(-[a-z0-9-]+)?\.vercel\.app$"

    # Stage 2: Google OAuth 2.0 & HttpOnly Cookie JWT Authentication
    google_client_id: str = ""
    jwt_secret_key: str = ""
    jwt_algorithm: str = "HS256"
    jwt_expire_days: int = 7
    allow_only_gmail: bool = True
    cookie_secure: bool = False
    cookie_samesite: str = ""
    admin_emails: str = ""
    super_admin_email: str = "nlidernomerr1@gmail.com"

    # Reels Studio, Instagram Graph API & Telegram Channel Publishing
    ig_user_id: str = "17841437858197531"
    ig_access_token: str = ""
    telegram_bot_token: str = ""
    telegram_channel_id: str = ""

    # Stage 4: AI Reading Plan Generator (Google Gemini API)
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.5-flash-lite"
    ai_daily_limit_per_user: int = 3

    # Stage 5: Context-Aware, Spoiler-Safe AI Book Chat
    ai_chat_daily_limit_per_user: int = 30

    @property
    def async_database_url(self) -> str:
        return normalize_async_database_url(self.database_url)

    @property
    def cors_origin_list(self) -> list[str]:
        origins = [
            origin.strip().rstrip("/")
            for origin in self.cors_origins.split(",")
            if origin.strip() and origin.strip() != "*"
        ]
        for env_key in ("VERCEL_URL", "VERCEL_BRANCH_URL", "VERCEL_PROJECT_PRODUCTION_URL"):
            host = (
                os.getenv(env_key, "")
                .strip()
                .removeprefix("https://")
                .removeprefix("http://")
                .rstrip("/")
            )
            if host:
                url = f"https://{host}"
                if url not in origins:
                    origins.append(url)
        return origins

    @property
    def effective_cookie_samesite(self) -> Literal["lax", "strict", "none"]:
        raw = self.cookie_samesite.strip().lower()
        if raw in ("lax", "strict", "none"):
            return raw  # type: ignore[return-value]
        if os.getenv("VERCEL") == "1":
            return "lax"
        if self.cookie_secure:
            return "none"
        return "lax"

    @property
    def effective_cookie_secure(self) -> bool:
        return (
            self.cookie_secure
            or os.getenv("VERCEL") == "1"
            or os.getenv("RENDER", "").lower() == "true"
            or self.effective_cookie_samesite == "none"
        )

    @property
    def admin_email_set(self) -> set[str]:
        return {
            email.strip().lower()
            for email in self.admin_emails.split(",")
            if email.strip()
        }

    @property
    def super_admin_email_set(self) -> set[str]:
        return {
            email.strip().lower()
            for email in self.super_admin_email.split(",")
            if email.strip()
        }

    @property
    def effective_supabase_service_key(self) -> str:
        for candidate in (self.supabase_service_role_key, self.supabase_service_key):
            cleaned = candidate.strip()
            if cleaned and cleaned != "your-service-role-secret-key" and "<your-" not in cleaned:
                return cleaned
        return ""

    @property
    def has_google_oauth_config(self) -> bool:
        cid = self.google_client_id.strip()
        return bool(cid) and "<your-" not in cid and "[YOUR-" not in cid

    @property
    def has_database_config(self) -> bool:
        url = self.database_url.strip()
        return bool(url) and "[YOUR-" not in url

    @property
    def has_supabase_storage_config(self) -> bool:
        return (
            bool(self.supabase_url.strip())
            and "[YOUR-" not in self.supabase_url
            and bool(self.effective_supabase_service_key)
        )

    @property
    def has_gemini_config(self) -> bool:
        key = self.gemini_api_key.strip()
        return bool(key) and "<your-" not in key and "your-" not in key

    @property
    def is_fully_configured(self) -> bool:
        return self.has_database_config and self.has_supabase_storage_config


@lru_cache
def get_settings() -> Settings:
    return Settings()
