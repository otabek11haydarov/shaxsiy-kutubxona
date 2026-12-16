from __future__ import annotations

import asyncio
import re

import httpx

from app.core.normalize import normalize_text
from app.schemas.catalog import ExternalBookCandidate

_YEAR_PATTERN = re.compile(r"\b(\d{4})\b")


def _extract_year(raw: object) -> int | None:
    if isinstance(raw, int):
        return raw if 1000 <= raw <= 2100 else None
    if isinstance(raw, str):
        match = _YEAR_PATTERN.search(raw)
        if match:
            year = int(match.group(1))
            return year if 1000 <= year <= 2100 else None
    return None


def _extract_isbn13(identifiers: list[dict[str, str]] | list[str] | None) -> str | None:
    if not identifiers:
        return None
    for entry in identifiers:
        if isinstance(entry, dict):
            if entry.get("type") == "ISBN_13" and entry.get("identifier"):
                digits = re.sub(r"\D", "", entry["identifier"])
                if len(digits) == 13:
                    return digits
        elif isinstance(entry, str):
            digits = re.sub(r"\D", "", entry)
            if len(digits) == 13:
                return digits
    return None


async def _query_google_books(
    client: httpx.AsyncClient, query: str, limit: int
) -> list[ExternalBookCandidate]:
    try:
        res = await client.get(
            "https://www.googleapis.com/books/v1/volumes",
            params={"q": query, "maxResults": min(limit, 10), "printType": "books"},
        )
        if res.status_code != 200:
            return []
        data = res.json()
        candidates: list[ExternalBookCandidate] = []
        for item in data.get("items") or []:
            info = item.get("volumeInfo") or {}
            title = (info.get("title") or "").strip()
            if not title:
                continue
            image_links = info.get("imageLinks") or {}
            raw_cover = (
                image_links.get("large")
                or image_links.get("medium")
                or image_links.get("thumbnail")
                or image_links.get("smallThumbnail")
            )
            cover_url = (
                raw_cover.replace("http://", "https://").replace("&edge=curl", "")
                if isinstance(raw_cover, str)
                else None
            )
            page_count = info.get("pageCount")
            pages = int(page_count) if isinstance(page_count, int) and page_count > 0 else None
            candidates.append(
                ExternalBookCandidate(
                    title=title,
                    authors=[a for a in (info.get("authors") or []) if isinstance(a, str)],
                    isbn_13=_extract_isbn13(info.get("industryIdentifiers")),
                    google_books_id=item.get("id"),
                    pages=pages,
                    published_year=_extract_year(info.get("publishedDate")),
                    cover_url=cover_url,
                    source="google_books",
                )
            )
        return candidates
    except Exception:
        return []


async def _query_open_library(
    client: httpx.AsyncClient, query: str, limit: int
) -> list[ExternalBookCandidate]:
    try:
        res = await client.get(
            "https://openlibrary.org/search.json",
            params={
                "q": query,
                "limit": min(limit, 10),
                "fields": "title,author_name,isbn,number_of_pages_median,cover_i,first_publish_year",
            },
        )
        if res.status_code != 200:
            return []
        data = res.json()
        candidates: list[ExternalBookCandidate] = []
        for doc in data.get("docs") or []:
            title = (doc.get("title") or "").strip()
            if not title:
                continue
            cover_i = doc.get("cover_i")
            cover_url = (
                f"https://covers.openlibrary.org/b/id/{cover_i}-L.jpg" if cover_i else None
            )
            median_pages = doc.get("number_of_pages_median")
            pages = int(median_pages) if isinstance(median_pages, int) and median_pages > 0 else None
            candidates.append(
                ExternalBookCandidate(
                    title=title,
                    authors=[a for a in (doc.get("author_name") or []) if isinstance(a, str)][:3],
                    isbn_13=_extract_isbn13(doc.get("isbn")),
                    google_books_id=None,
                    pages=pages,
                    published_year=_extract_year(doc.get("first_publish_year")),
                    cover_url=cover_url,
                    source="open_library",
                )
            )
        return candidates
    except Exception:
        return []


async def lookup_external_books(query: str, limit: int = 5) -> list[ExternalBookCandidate]:
    """
    Query Google Books API and Open Library Search API concurrently via httpx.AsyncClient,
    deduplicating results and returning up to `limit` candidates.
    """
    cleaned = query.strip()
    if not cleaned:
        return []

    async with httpx.AsyncClient(
        timeout=httpx.Timeout(6.0),
        headers={"User-Agent": "ShaxsiyKutubxonaCatalog/1.0"},
    ) as client:
        gb_results, ol_results = await asyncio.gather(
            _query_google_books(client, cleaned, limit),
            _query_open_library(client, cleaned, limit),
        )

    merged: list[ExternalBookCandidate] = []
    seen_keys: set[str] = set()

    # Prefer entries with covers first while preserving Google Books -> Open Library order
    for item in [*gb_results, *ol_results]:
        dedup_key = f"{normalize_text(item.title)}|{normalize_text(item.authors[0] if item.authors else '')}"
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)
        merged.append(item)

    merged.sort(key=lambda c: (0 if c.cover_url else 1, 0 if c.source == "google_books" else 1))
    return merged[:limit]
