from __future__ import annotations

from collections.abc import Sequence
from typing import Any, Literal

from google.genai import types

from app.models.ai_chat import AiChatMessage, ChatMessageRole
from app.models.catalog import Book
from app.models.user_shelf import BookQuote, ShelfStatus, User, UserBook


def _extract_book_authors(book: Book) -> str:
    authors = [
        ba.author.name
        for ba in getattr(book, "book_authors", []) or []
        if getattr(ba, "author", None) is not None and ba.author.name
    ]
    return ", ".join(dict.fromkeys(authors)) or "Noma'lum muallif"


def _extract_book_genres(book: Book, language: Literal["uz", "en"]) -> str:
    genres = []
    for bg in getattr(book, "book_genres", []) or []:
        g = getattr(bg, "genre", None)
        if g is None:
            continue
        label = (g.name_en if language == "en" and g.name_en else g.name_uz) or g.slug
        if label:
            genres.append(label)
    return ", ".join(dict.fromkeys(genres)) or ("General" if language == "en" else "Umumiy")


def build_chat_system_prompt(
    *,
    user: User,
    book: Book | None,
    user_book: UserBook | None,
    quotes: Sequence[BookQuote],
    library_summary: dict[str, Any] | None,
    language: Literal["uz", "en"] = "uz",
) -> str:
    """
    Build a context-aware, spoiler-safe system prompt for Gemini book chat or general library chat.
    """
    lang_directive = (
        "Respond strictly in natural, modern Latin Uzbek (O'zbek lotin alifbosi). "
        "Keep answers warm, insightful, concise, and well-structured using clean Markdown "
        "(**bold**, bullet lists, and > blockquotes when quoting)."
        if language == "uz"
        else "Respond strictly in clear, natural English. "
        "Keep answers warm, insightful, concise, and well-structured using clean Markdown "
        "(**bold**, bullet lists, and > blockquotes when quoting)."
    )

    lines: list[str] = [
        "You are an insightful, friendly literary companion and reading mentor for 'Shaxsiy Kutubxona'.",
        f"Reader: {user.full_name} (daily reading goal: {user.daily_page_goal} pages/day).",
        lang_directive,
        "",
    ]

    if book is not None:
        authors_str = _extract_book_authors(book)
        genres_str = _extract_book_genres(book, language)
        total_pages = (
            user_book.total_pages
            if user_book is not None and user_book.total_pages > 0
            else (book.default_pages or 0)
        )
        difficulty = book.difficulty.value if getattr(book, "difficulty", None) else "medium"

        lines.append("=== ACTIVE BOOK CONTEXT ===")
        lines.append(f"Title: {book.title}")
        lines.append(f"Author(s): {authors_str}")
        lines.append(f"Genre(s): {genres_str}")
        lines.append(f"Difficulty: {difficulty}")
        if total_pages > 0:
            lines.append(f"Total pages: {total_pages}")

        if user_book is not None:
            lines.append(f"Shelf status: {user_book.status.value}")
            if user_book.rating is not None:
                lines.append(f"Reader rating: {user_book.rating}/5")
            if user_book.notes and user_book.notes.strip():
                lines.append(f"Reader's personal notes: {user_book.notes.strip()[:1500]}")

            if (
                user_book.status == ShelfStatus.reading
                and user_book.total_pages > 0
                and user_book.current_page < user_book.total_pages
            ):
                pct = round((user_book.current_page / max(1, user_book.total_pages)) * 100)
                lines.append("")
                lines.append("=== CRITICAL SPOILER-FREE PROTECTION ===")
                lines.append(
                    f"The user is currently on page {user_book.current_page} of {user_book.total_pages} ({pct}%). "
                    f"NEVER reveal plot twists, endings, character fates, or events occurring after page {user_book.current_page}. "
                    "If asked about later events or the ending, warn them gently and refuse to spoil."
                )
            elif user_book.status == ShelfStatus.completed:
                lines.append("")
                lines.append("=== FULL ANALYTICAL MODE ===")
                lines.append(
                    "The user has completed this book (100%). Full deep literary, historical, thematic, "
                    "philosophical, and ending analysis is allowed and encouraged."
                )
            else:
                lines.append("")
                lines.append("=== SPOILER CAUTION ===")
                lines.append(
                    "The user has not finished this book yet (it is on their plan or reserve shelf). "
                    "Avoid spoiling major plot twists or the ending unless they explicitly say they already read it."
                )
        else:
            lines.append("")
            lines.append("=== SPOILER CAUTION ===")
            lines.append(
                "This book is not marked completed on the user's shelf. Avoid revealing major plot twists "
                "or endings unless the user explicitly asks for full spoilers."
            )

        if quotes:
            lines.append("")
            lines.append("Reader's saved quotes from this book:")
            for q in list(quotes)[:15]:
                page_suffix = f" (p. {q.page_number})" if q.page_number else ""
                lines.append(f'- "{q.content.strip()[:300]}"{page_suffix}')

        if library_summary and library_summary.get("completed"):
            comp_titles = [
                f"{item['title']} ({item['author']})"
                for item in library_summary["completed"][:20]
            ]
            lines.append("")
            lines.append(
                "Other books the reader has completed (useful if they ask for comparisons): "
                + "; ".join(comp_titles)
            )
    else:
        lines.append("=== GENERAL PERSONAL LIBRARY CHAT ===")
        lines.append(
            "You are discussing the reader's entire personal library. Help them pick their next book, "
            "compare books they have read, synthesize insights from their notes/quotes, and reflect on reading habits. "
            "IMPORTANT: Never spoil endings or late plot twists of books listed under 'Currently Reading' or 'Planned'."
        )
        if library_summary:
            reading_items = library_summary.get("reading") or []
            completed_items = library_summary.get("completed") or []
            planned_items = library_summary.get("want_to_read") or []
            recent_quotes = library_summary.get("quotes") or []

            if reading_items:
                lines.append("")
                lines.append("Currently Reading:")
                for item in reading_items[:10]:
                    note_part = f" | Note: {item['notes'][:120]}" if item.get("notes") else ""
                    lines.append(
                        f"- {item['title']} — {item['author']} "
                        f"(page {item['current_page']}/{item['total_pages']}){note_part}"
                    )

            if completed_items:
                lines.append("")
                lines.append("Completed Books (top recent / rated):")
                for item in completed_items[:25]:
                    rating_part = f" [{item['rating']}/5]" if item.get("rating") else ""
                    note_part = f" | Note: {item['notes'][:120]}" if item.get("notes") else ""
                    lines.append(
                        f"- {item['title']} — {item['author']} ({item['genre']}){rating_part}{note_part}"
                    )

            if planned_items:
                lines.append("")
                lines.append("Reading Plan (Want to Read):")
                for item in planned_items[:20]:
                    q_part = f" [{item['quarter']}]" if item.get("quarter") else ""
                    lines.append(f"- {item['title']} — {item['author']}{q_part}")

            if recent_quotes:
                lines.append("")
                lines.append("Recent Saved Quotes:")
                for q in recent_quotes[:10]:
                    lines.append(f"- [{q['book_title']}] \"{q['content'][:200]}\"")
        else:
            lines.append("The reader's shelf is currently empty.")

    return "\n".join(lines)


def build_gemini_history_contents(
    prior_messages: Sequence[AiChatMessage],
    new_user_text: str,
    *,
    max_history: int = 16,
) -> list[types.Content]:
    """
    Convert the last `max_history` persisted messages plus the incoming user prompt
    into `google.genai.types.Content` objects.
    """
    contents: list[types.Content] = []
    for msg in list(prior_messages)[-max_history:]:
        gemini_role = "user" if msg.role == ChatMessageRole.user else "model"
        text_val = (msg.content or "").strip()
        if not text_val:
            continue
        contents.append(
            types.Content(
                role=gemini_role,
                parts=[types.Part.from_text(text=text_val)],
            )
        )

    contents.append(
        types.Content(
            role="user",
            parts=[types.Part.from_text(text=new_user_text.strip())],
        )
    )
    return contents
