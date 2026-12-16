from __future__ import annotations

import asyncio
import re
import sys
import uuid
from dataclasses import dataclass
from pathlib import Path

# Allow running directly as `python scripts/seed_catalog.py` or `python backend/scripts/seed_catalog.py`
BACKEND_DIR = Path(__file__).resolve().parents[1]
PROJECT_ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from sqlalchemy import select  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.core.database import dispose_engine, get_session_factory  # noqa: E402
from app.core.normalize import normalize_text, slugify_uz  # noqa: E402
from app.models.catalog import (  # noqa: E402
    Author,
    AuthorRole,
    Book,
    BookAuthor,
    BookDifficulty,
    BookGenre,
    CoverSource,
    Genre,
    VerificationStatus,
)
from app.services.cover_lookup import lookup_external_books  # noqa: E402
from app.services.storage import (  # noqa: E402
    ensure_bucket_exists,
    mirror_external_cover,
    upload_cover_bytes,
)

FRONTEND_SEED_TS = PROJECT_ROOT / "src" / "data" / "seedBooks.ts"
PUBLIC_COVERS_DIR = PROJECT_ROOT / "public" / "covers"

# Hierarchical Stage 1 Genre Taxonomy (slug, name_uz, name_en, parent_slug)
GENRE_HIERARCHY: list[tuple[str, str, str, str | None]] = [
    # Top-level parent categories
    ("badiiy-adabiyot", "Badiiy adabiyot", "Fiction", None),
    ("siyosat", "Siyosat", "Politics", None),
    ("tarix", "Tarix", "History", None),
    ("diniy-marifiy", "Diniy-ma'rifiy", "Religious & Spiritual", None),
    ("shaxsiy-rivojlanish", "Shaxsiy rivojlanish", "Self-Development", None),
    ("biznes-va-iqtisod", "Biznes va iqtisod", "Business & Economics", None),
    ("data-va-sport", "Data va sport", "Data & Sports", None),
    ("boshqa", "Boshqa", "Other", None),
    # Child categories under Badiiy adabiyot
    ("jahon-adabiyoti", "Jahon adabiyoti", "World Literature", "badiiy-adabiyot"),
    ("ozbek-adabiyoti", "O'zbek adabiyoti", "Uzbek Literature", "badiiy-adabiyot"),
    ("ilmiy-fantastika", "Ilmiy-fantastika", "Science Fiction", "badiiy-adabiyot"),
    ("psixologik-triller", "Psixologik triller", "Psychological Thriller", "badiiy-adabiyot"),
    # Child categories under Siyosat
    ("geopolitika", "Geopolitika", "Geopolitics", "siyosat"),
    ("siyosiy-falsafa", "Siyosiy falsafa", "Political Philosophy", "siyosat"),
    ("siyosat-va-media", "Siyosat va media", "Politics & Media", "siyosat"),
    # Child categories under Tarix
    ("tarix-va-siyosat", "Tarix va siyosat", "History & Politics", "tarix"),
    ("diniy-tarixiy", "Diniy-tarixiy", "Religious History", "tarix"),
]

# Explicit difficulty overrides for notable dense/classic or light works
HEAVY_TITLES = {
    "muqaddima",
    "telba",
    "jinoyat va jazo",
    "tarixi muhammadiy",
    "boburnoma",
    "kulayotgan odam",
    "yulduzli tunlar",
    "ikki eshik orasi",
    "mukoshafatul qulub",
    "qutadgu bilig",
    "choqintirgan ota",
    "gannibal",
    "navoiy",
    "oltin zanglamas",
    "fozil odamlar shahri",
    "tort ulus tarixi",
    "buyuk shaxmat taxtasi",
    "ulugbek xazinasi",
}

EASY_TITLES = {
    "garov",
    "shaxmat novellasi",
    "evrilish",
    "kichkina shahzoda",
    "ilm olish sirlari",
    "molxona",
    "chol va dengiz",
    "sarviqomat dilbarim",
    "isrof",
    "kozingni haromdan asra",
    "samaradorlikning 21 usuli",
    "otoyining tugilgan yili",
    "til ofatlari",
    "sohil boylab chopayotgan olapar",
    "oq kema",
}


@dataclass
class ParsedSeedBook:
    seed_id: str
    title: str
    normalized_title: str
    authors: list[str]
    genre_slug: str
    default_pages: int
    difficulty: BookDifficulty
    description: str | None
    local_cover_file: Path | None


def _clean_catalog_title(raw_title: str) -> str:
    """Strip personal shelf annotations like '(Qayta mutolaa)' so duplicate titles merge globally."""
    return re.sub(r"\s*\(qayta mutolaa\)\s*$", "", raw_title, flags=re.IGNORECASE).strip()


def _infer_difficulty(norm_title: str, pages: int) -> BookDifficulty:
    if norm_title in HEAVY_TITLES or pages >= 450:
        return BookDifficulty.heavy
    if norm_title in EASY_TITLES or pages <= 170:
        return BookDifficulty.easy
    return BookDifficulty.medium


def _parse_ts_string(block: str, field: str) -> str:
    # Matches single-quoted or double-quoted TypeScript string literal for a field
    pattern = rf"{field}:\s*(?:'((?:\\'|[^'])*)'|\"((?:\\\"|[^\"])*)\")"
    match = re.search(pattern, block)
    if not match:
        return ""
    raw = match.group(1) if match.group(1) is not None else match.group(2)
    return raw.replace("\\'", "'").replace('\\"', '"').strip()


def _parse_ts_int(block: str, field: str, default: int = 200) -> int:
    match = re.search(rf"{field}:\s*(\d+)", block)
    return int(match.group(1)) if match else default


def parse_frontend_seed_books(seed_ts_path: Path = FRONTEND_SEED_TS) -> list[ParsedSeedBook]:
    """
    Parse all books from src/data/seedBooks.ts and deduplicate repeated titles
    (e.g. "O'tkan kunlar" and "O'tkan kunlar (Qayta mutolaa)") into single global records.
    """
    source = seed_ts_path.read_text(encoding="utf-8")
    array_match = re.search(
        r"export const SEED_BOOKS:\s*Book\[\]\s*=\s*\[([\s\S]*?)\n\];", source
    )
    if not array_match:
        raise RuntimeError(f"Could not locate SEED_BOOKS array in {seed_ts_path}")

    body = array_match.group(1)
    raw_blocks = re.findall(r"\{[^{}]*id:\s*'[^']+'[^{}]*\}", body)

    deduped: dict[str, ParsedSeedBook] = {}
    for block in raw_blocks:
        seed_id = _parse_ts_string(block, "id")
        raw_title = _parse_ts_string(block, "title")
        raw_author = _parse_ts_string(block, "author")
        raw_genre = _parse_ts_string(block, "genre")
        pages = max(1, _parse_ts_int(block, "totalPages", 200))
        notes = _parse_ts_string(block, "notes")
        cover_rel = _parse_ts_string(block, "coverUrl")

        canonical_title = _clean_catalog_title(raw_title)
        norm_title = normalize_text(canonical_title)
        if not norm_title:
            continue

        # Split co-authors separated by commas (e.g. "Piter Til, Bleyk Masters")
        authors = [a.strip() for a in raw_author.split(",") if a.strip()]
        genre_slug = slugify_uz(raw_genre)

        local_cover: Path | None = None
        if cover_rel.startswith("/covers/"):
            candidate_path = PROJECT_ROOT / "public" / cover_rel.lstrip("/")
            if candidate_path.is_file():
                local_cover = candidate_path
        elif (PUBLIC_COVERS_DIR / f"{seed_id}.jpg").is_file():
            local_cover = PUBLIC_COVERS_DIR / f"{seed_id}.jpg"

        if norm_title in deduped:
            existing = deduped[norm_title]
            if not existing.local_cover_file and local_cover:
                existing.local_cover_file = local_cover
            if not existing.description and notes:
                existing.description = notes
            continue

        deduped[norm_title] = ParsedSeedBook(
            seed_id=seed_id,
            title=canonical_title,
            normalized_title=norm_title,
            authors=authors,
            genre_slug=genre_slug,
            default_pages=pages,
            difficulty=_infer_difficulty(norm_title, pages),
            description=notes or None,
            local_cover_file=local_cover,
        )

    return list(deduped.values())


async def seed_catalog() -> None:
    settings = get_settings()
    if not settings.is_fully_configured:
        print(
            "ERROR: backend/.env is missing or incomplete.\n"
            "Please configure DATABASE_URL, SUPABASE_URL, and SUPABASE_SERVICE_ROLE_KEY "
            "in backend/.env before running seed_catalog.py.",
            file=sys.stderr,
        )
        sys.exit(1)

    parsed_books = parse_frontend_seed_books()
    print(f"Parsed {len(parsed_books)} unique global books from src/data/seedBooks.ts")

    await ensure_bucket_exists()
    session_factory = get_session_factory()

    stats = {
        "genres_inserted": 0,
        "genres_existing": 0,
        "authors_inserted": 0,
        "authors_existing": 0,
        "books_inserted": 0,
        "books_existing": 0,
        "covers_uploaded": 0,
        "covers_skipped": 0,
    }

    async with session_factory() as db:
        # 1. Seed hierarchical genres (parents first, then children)
        genre_map: dict[str, Genre] = {}
        for slug, name_uz, name_en, parent_slug in GENRE_HIERARCHY:
            existing = (
                await db.execute(select(Genre).where(Genre.slug == slug))
            ).scalar_one_or_none()
            parent_id = genre_map[parent_slug].id if parent_slug and parent_slug in genre_map else None
            if existing is None:
                genre_obj = Genre(
                    slug=slug,
                    name_uz=name_uz,
                    name_en=name_en,
                    parent_id=parent_id,
                )
                db.add(genre_obj)
                await db.flush()
                genre_map[slug] = genre_obj
                stats["genres_inserted"] += 1
            else:
                if parent_id and existing.parent_id is None:
                    existing.parent_id = parent_id
                genre_map[slug] = existing
                stats["genres_existing"] += 1

        # 2. Upsert authors & books
        author_cache: dict[str, Author] = {}
        books_needing_covers: list[tuple[Book, ParsedSeedBook]] = []

        for item in parsed_books:
            # Upsert authors
            book_author_objs: list[tuple[Author, AuthorRole]] = []
            for idx, author_name in enumerate(item.authors):
                norm_author = normalize_text(author_name)
                if not norm_author:
                    continue
                if norm_author not in author_cache:
                    existing_author = (
                        await db.execute(
                            select(Author).where(Author.normalized_name == norm_author)
                        )
                    ).scalar_one_or_none()
                    if existing_author is None:
                        existing_author = Author(
                            name=author_name,
                            normalized_name=norm_author,
                        )
                        db.add(existing_author)
                        await db.flush()
                        stats["authors_inserted"] += 1
                    else:
                        stats["authors_existing"] += 1
                    author_cache[norm_author] = existing_author

                role = AuthorRole.author if idx == 0 else AuthorRole.co_author
                book_author_objs.append((author_cache[norm_author], role))

            # Upsert book by normalized_title
            existing_book = (
                await db.execute(
                    select(Book).where(
                        Book.normalized_title == item.normalized_title,
                        Book.deleted_at.is_(None),
                    )
                )
            ).scalar_one_or_none()

            if existing_book is None:
                book_obj = Book(
                    id=uuid.uuid4(),
                    title=item.title,
                    normalized_title=item.normalized_title,
                    default_pages=item.default_pages,
                    language="uz",
                    difficulty=item.difficulty,
                    description=item.description,
                    cover_url=None,
                    cover_source=CoverSource.none,
                    verification_status=VerificationStatus.verified,
                    readers_count=1,
                )
                db.add(book_obj)
                await db.flush()
                stats["books_inserted"] += 1

                for author_obj, role in book_author_objs:
                    db.add(BookAuthor(book_id=book_obj.id, author_id=author_obj.id, role=role))

                genre_obj = genre_map.get(item.genre_slug) or genre_map["boshqa"]
                db.add(BookGenre(book_id=book_obj.id, genre_id=genre_obj.id, is_primary=True))
                if genre_obj.parent_id:
                    db.add(
                        BookGenre(
                            book_id=book_obj.id,
                            genre_id=genre_obj.parent_id,
                            is_primary=False,
                        )
                    )
            else:
                book_obj = existing_book
                stats["books_existing"] += 1

            # Queue cover upload if book does not yet point to Supabase Storage
            if book_obj.cover_url and settings.supabase_url in book_obj.cover_url:
                stats["covers_skipped"] += 1
            else:
                books_needing_covers.append((book_obj, item))

        await db.commit()

        # 3. Upload local covers (or fallback external lookup) to Supabase Storage concurrently
        semaphore = asyncio.Semaphore(5)

        async def upload_one(book_obj: Book, item: ParsedSeedBook) -> tuple[uuid.UUID, str | None, CoverSource]:
            async with semaphore:
                if item.local_cover_file and item.local_cover_file.is_file():
                    raw = item.local_cover_file.read_bytes()
                    public_url = await upload_cover_bytes(str(book_obj.id), raw)
                    return (book_obj.id, public_url, CoverSource.user_upload)

                candidates = await lookup_external_books(
                    f"{item.title} {' '.join(item.authors)}", limit=3
                )
                for cand in candidates:
                    if cand.cover_url:
                        mirrored = await mirror_external_cover(
                            str(book_obj.id),
                            cand.cover_url,
                            preferred_source=CoverSource(cand.source),
                        )
                        if mirrored:
                            return (book_obj.id, mirrored[0], mirrored[1])
                return (book_obj.id, None, CoverSource.none)

        if books_needing_covers:
            print(
                f"Uploading {len(books_needing_covers)} covers to Supabase Storage bucket "
                f"'{settings.supabase_storage_bucket}'..."
            )
            upload_results = await asyncio.gather(
                *(upload_one(b, item) for b, item in books_needing_covers)
            )
            book_by_id = {b.id: b for b, _ in books_needing_covers}
            for bid, url, source in upload_results:
                if url:
                    book_by_id[bid].cover_url = url
                    book_by_id[bid].cover_source = source
                    stats["covers_uploaded"] += 1
            await db.commit()

    await dispose_engine()

    print("\n================ SEED SUMMARY ================")
    print(f"Genres : +{stats['genres_inserted']} inserted ({stats['genres_existing']} existing)")
    print(f"Authors: +{stats['authors_inserted']} inserted ({stats['authors_existing']} existing)")
    print(f"Books  : +{stats['books_inserted']} inserted ({stats['books_existing']} existing)")
    print(f"Covers : +{stats['covers_uploaded']} uploaded ({stats['covers_skipped']} already mirrored)")
    print("==============================================")


if __name__ == "__main__":
    asyncio.run(seed_catalog())
