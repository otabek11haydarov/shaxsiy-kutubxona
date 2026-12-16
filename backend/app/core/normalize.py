from __future__ import annotations

import re

# All apostrophe and Uzbek modifier-letter variants stripped during normalization
_APOSTROPHE_PATTERN = re.compile(r"['\u2018\u2019`\u00b4\u02bb\u02bc\u02bd\u02c8\u2032]")
_WHITESPACE_PATTERN = re.compile(r"\s+")
_NON_SLUG_PATTERN = re.compile(r"[^a-z0-9]+")


def normalize_text(value: str) -> str:
    """
    Lowercase, strip all Uzbek apostrophe variants, collapse whitespace, and trim.
    Examples:
        "O'tkan kunlar"  -> "otkan kunlar"
        "O‘tkan kunlar"  -> "otkan kunlar"
        "  otkan  kunlar" -> "otkan kunlar"
    """
    if not value:
        return ""
    stripped = _APOSTROPHE_PATTERN.sub("", value.lower())
    return _WHITESPACE_PATTERN.sub(" ", stripped).strip()


def slugify_uz(value: str) -> str:
    """Convert an Uzbek Latin or English label into a URL-safe ASCII slug."""
    normalized = normalize_text(value)
    slug = _NON_SLUG_PATTERN.sub("-", normalized).strip("-")
    return slug or "boshqa"
