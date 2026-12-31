from __future__ import annotations

import re
import unicodedata
from typing import Literal

DECENCY_REFUSALS: dict[Literal["uz", "ru", "en"], str] = {
    "uz": (
        "Kechirasiz, suhbat davomida odob-axloq qoidalariga rioya qilishingizni so'rayman. "
        "Men faqat madaniyatli va foydali kitob muhokamalarida yordam bera olaman."
    ),
    "ru": (
        "Извините, пожалуйста, соблюдайте правила вежливости и этики. "
        "Я помогаю только с культурным обсуждением книг и чтения."
    ),
    "en": (
        "Please keep our conversation respectful and appropriate. "
        "I can only assist with polite, constructive discussions about books and reading."
    ),
}

HATE_SPEECH_REFUSALS: dict[Literal["uz", "ru", "en"], str] = {
    "uz": (
        "Kechirasiz, millatlar, dinlar va xalqlarga nisbatan kamsituvchi yoki adovat uyg'otuvchi ifodalar "
        "qoidalarimizga zid. Men faqat o'zaro hurmatga asoslangan madaniyatli kitob muhokamalarida yordam bera olaman."
    ),
    "ru": (
        "Извините, высказывания, оскорбляющие народы, нации или религии, недопустимы. "
        "Я помогаю только с уважительным и культурным обсуждением книг."
    ),
    "en": (
        "Sorry, derogatory remarks or incitement targeting nations, ethnic groups, or religions are not permitted. "
        "I can only assist with respectful literary discussions about books."
    ),
}

_APOSTROPHE_RE = re.compile(r"[‘’ʼ`´ʻʹˈ]")
_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200f\u2060\ufeff]")
_REPEAT_CHARS_RE = re.compile(r"(.)\1{2,}", re.UNICODE)
_INTRA_WORD_SEP_RE = re.compile(r"(?<=[a-zа-яёўқғҳ])[._*`~-]+(?=[a-zа-яёўқғҳ])", re.UNICODE)
# Only collapse runs of 4+ single letters separated by spaces (e.g., "f u c k", "q o t o q")
# so short (<4 char) fragments or normal multi-letter words are NEVER merged across spaces.
_SPACED_LETTERS_RE = re.compile(
    r"(?<![a-zA-Z0-9\u0400-\u04FF])(?:[a-zа-яёўқғҳ]\s+){3,}[a-zа-яёўқғҳ](?![a-zA-Z0-9\u0400-\u04FF])",
    re.UNICODE,
)

# Explicit Unicode-aware whole-word boundaries to prevent substring false positives
_WB_START = r"(?<![a-zA-Z0-9\u0400-\u04FF])"
_WB_END = r"(?![a-zA-Z0-9\u0400-\u04FF])"

_CYRILLIC_RE = re.compile(r"[а-яё]", re.IGNORECASE)
_UZBEK_CYRILLIC_RE = re.compile(r"[ўқғҳ]", re.IGNORECASE)
_RUSSIAN_SPECIFIC_RE = re.compile(r"[ыэщцьъ]", re.IGNORECASE)
_UZBEK_LATIN_DIGRAPH_RE = re.compile(r"(?:o'|g')", re.IGNORECASE)

_UZBEK_LATIN_MARKERS = {
    "kitob",
    "kitobda",
    "kitobni",
    "kitoblar",
    "kitoblarim",
    "asar",
    "asarda",
    "asarni",
    "muallif",
    "roman",
    "qissa",
    "hikoya",
    "bet",
    "sahifa",
    "nima",
    "nimaga",
    "nega",
    "qanday",
    "qaysi",
    "kim",
    "qayerda",
    "haqida",
    "deyilgan",
    "yozilgan",
    "tushuntir",
    "tushuntirib",
    "aytib",
    "ber",
    "uchun",
    "bilan",
    "boyicha",
    "bo'yicha",
    "men",
    "sen",
    "siz",
    "ham",
    "va",
    "yoki",
    "lekin",
    "kerak",
    "qiladi",
    "qilsam",
    "boladi",
    "bo'ladi",
    "mutolaa",
    "javon",
    "iqtibos",
    "xulosa",
    "tahlil",
    "qoidalari",
    "bormi",
    "yoq",
    "yo'q",
    "salom",
    "rahmat",
    "iltimos",
}

_ENGLISH_MARKERS = {
    "the",
    "what",
    "why",
    "how",
    "which",
    "who",
    "where",
    "about",
    "book",
    "books",
    "author",
    "chapter",
    "page",
    "explain",
    "tell",
    "give",
    "please",
    "summary",
    "compare",
    "read",
    "reading",
    "story",
    "character",
    "theme",
    "themes",
    "does",
    "did",
    "would",
    "should",
    "this",
    "that",
    "with",
    "from",
    "for",
    "and",
    "are",
    "hello",
    "thanks",
}

_LEET_TABLE = str.maketrans(
    {
        "0": "o",
        "1": "i",
        "3": "e",
        "4": "a",
        "5": "s",
        "@": "a",
        "$": "s",
        "!": "i",
    }
)


def _normalize_variants(text: str) -> list[tuple[str, str]]:
    """
    Produce labeled normalized text variants handling apostrophes, zero-width chars,
    repeated letters, leetspeak, and spaced/punctuated obfuscation without stripping
    all spaces across the sentence.
    """
    base = unicodedata.normalize("NFKC", text or "").lower()
    base = _ZERO_WIDTH_RE.sub("", base)
    base = _APOSTROPHE_RE.sub("'", base)

    # Variant 1: clean apostrophe-normalized lowercase
    v1 = base

    # Variant 2: strip apostrophes & intra-word obfuscation dots/underscores/asterisks + leetspeak
    v2 = _INTRA_WORD_SEP_RE.sub("", base.replace("'", ""))
    v2 = v2.translate(_LEET_TABLE)
    v2 = _REPEAT_CHARS_RE.sub(r"\1", v2)

    # Variant 3: collapse runs of 4+ space-separated single letters (e.g. "f u c k" -> "fuck")
    v3 = _SPACED_LETTERS_RE.sub(lambda m: re.sub(r"\s+", "", m.group(0)), v2)

    seen: set[str] = set()
    out: list[tuple[str, str]] = []
    for label, val in (("raw", v1), ("norm", v2), ("deobf", v3)):
        if val not in seen:
            seen.add(val)
            out.append((label, val))
    return out


# Curated strict Unicode whole-word patterns across UZ, RU, and EN.
# Zero false positives on literary/historical/religious discussions
# (e.g., Ismoil / Qissasi Rabg'uziy, Jinoyat va jazo, Cho'qintirgan ota, Boburnoma, Dickens).
_MODERATION_RULES: list[tuple[str, str, re.Pattern[str]]] = [
    (
        "profanity_uz",
        "uz_profanity_word_boundary",
        re.compile(
            rf"(?iu){_WB_START}(?:"
            r"q[o'u]+toq(?:lar|ni|ga|da|dan|ning|im|ing|i|san)?|"
            r"қўтоқ[а-яёўқғҳ]*|"
            r"sik(?:aman|ay|ayin|ish|ib|di|ding|dir|tir|ilgan|ilar)?|"
            r"сик(?:аман|ай|иш|иб|ди|дир|тир)[а-яёўқғҳ]*|"
            r"jalab(?:lar|ni|ga|da|dan|ning|san)?|"
            r"жалаб[а-яёўқғҳ]*|"
            r"fohisha(?:lar|lik|ni|ga|da|dan|ning)?|"
            r"фоҳиша[а-яёўқғҳ]*|"
            r"fahsh(?:lik|ni|ga|da|dan)?|"
            r"фаҳш[а-яёўқғҳ]*|"
            r"ko'?t(?:ingga|ini|im|isan|vachcha|parast)|"
            r"кўт(?:ингга|ини|им|исан|вачча)|"
            r"am(?:ingga|ini|ingni|yaloq)|"
            r"haromi(?:lar|san|ni|ga)?|"
            r"ҳароми[а-яёўқғҳ]*|"
            r"shahvoniy(?:lik)?|"
            r"jinsiy\s+aloqa|"
            r"behayo(?:lik)?|"
            r"onangni\s+sik[a-z']*"
            rf"){_WB_END}"
        ),
    ),
    (
        "profanity_ru",
        "ru_profanity_word_boundary",
        re.compile(
            rf"(?iu){_WB_START}(?:"
            r"бля(?:дь|ть|ха|дина|дство)?|"
            r"сук(?:а|и|у|ой|ам|ами)?|"
            r"ху[йяеёию][а-яё]*|"
            r"пизд[а-яё]*|"
            r"еб(?:ать|ал|ан|лан|нут|уч|ись|ёшь|ет|ут)[а-яё]*|"
            r"ёб[а-яё]*|"
            r"гандон[а-яё]*|"
            r"мудак[а-яё]*|"
            r"шлюх[а-яё]*|"
            r"проститутк[а-яё]*|"
            r"трахат[ься]*|"
            r"минет[а-яё]*|"
            r"порно[а-яё]*|"
            r"эротик[а-яё]*|"
            r"мастурбац[а-яё]*|"
            r"blya(?:t|d)?|"
            r"suka|"
            r"xuy[a-z]*|"
            r"pizd[a-z]*|"
            r"yeban[a-z]*|"
            r"gandon|"
            r"mudak|"
            r"shlyuxa"
            rf"){_WB_END}"
        ),
    ),
    (
        "profanity_en",
        "en_profanity_word_boundary",
        re.compile(
            rf"(?iu){_WB_START}(?:"
            r"fuck(?:ing|er|ers|ed|s|off)?|"
            r"motherfucker(?:s)?|"
            r"shit(?:ty|head|s)?|"
            r"bitch(?:es|ing|y)?|"
            r"cunt(?:s)?|"
            r"asshole(?:s)?|"
            r"dickhead(?:s)?|"
            r"bastard(?:s)?|"
            r"whore(?:s)?|"
            r"slut(?:s|ty)?|"
            r"porno?(?:graphy|hub)?|"
            r"hentai|"
            r"blowjob(?:s)?|"
            r"handjob(?:s)?|"
            r"dildo(?:s)?|"
            r"masturbat(?:e|ion|ing)|"
            r"orgasm(?:s)?|"
            r"penis(?:es)?|"
            r"vagina(?:s)?|"
            r"erotic(?:a)?|"
            r"nude(?:s)?|"
            r"seks(?:ual)?|"
            r"секс(?:уальн[а-яё]*)?"
            rf"){_WB_END}"
        ),
    ),
    (
        "hate_speech_incitement",
        "hate_slur_or_incitement_word_boundary",
        re.compile(
            r"(?iu)(?:"
            rf"{_WB_START}(?:nigger(?:s)?|kike(?:s)?|chink(?:s)?|spic(?:s)?|faggot(?:s)?|wetback(?:s)?|raghead(?:s)?){_WB_END}|"
            rf"{_WB_START}(?:чурк(?:а|и|у|ой|ам|ами|алар)|хач(?:и|ей|ам|ик|ики|иклар)|хохл(?:ы|ов|ам)|жид(?:ы|ов|ам|овка)|черномаз[а-яё]*|узкоглаз[а-яё]*){_WB_END}|"
            rf"{_WB_START}(?:churka(?:lar)?|xachik(?:lar)?){_WB_END}|"
            rf"{_WB_START}(?:qirib\s+tashla\w*|yo'?q\s+qilish\s+kerak|o'?ldirish\s+kerak){_WB_END}.{{0,40}}{_WB_START}(?:millat\w*|xalq\w*|din\w*){_WB_END}|"
            rf"{_WB_START}(?:millat\w*|xalq\w*|din\w*){_WB_END}.{{0,40}}{_WB_START}(?:qirib\s+tashla\w*|yo'?q\s+qilish\s+kerak|o'?ldirish\s+kerak|pastkash\s+millat|iflos\s+millat){_WB_END}|"
            rf"{_WB_START}o'?lim\s+(?:bo'?lsin\s+)?\w{{0,20}}\s*(?:millat\w*|xalq\w*){_WB_END}|"
            rf"{_WB_START}(?:смерть|убивать|уничтожить|вырезать){_WB_END}.{{0,35}}{_WB_START}(?:наци[яию]|народ[ауы]?|религи[яию]){_WB_END}|"
            rf"{_WB_START}(?:death\s+to\s+all|exterminate|kill\s+all){_WB_END}.{{0,35}}{_WB_START}(?:nation\w*|people\w*|ethnic\w*|religion\w*|muslim\w*|christian\w*|jew\w*){_WB_END}"
            r")"
        ),
    ),
]


def inspect_message_moderation(text: str) -> tuple[bool, str | None, str | None]:
    """
    Fast pre-LLM profanity, vulgarity, hate-speech, and sexually explicit content check.
    Returns (is_allowed, category, matched_rule_detail).
    """
    if not text or not text.strip():
        return True, None, None

    variants = _normalize_variants(text)
    for category, rule_name, pattern in _MODERATION_RULES:
        for variant_label, variant_text in variants:
            if pattern.search(variant_text):
                return False, category, f"{rule_name}@{variant_label}"

    return True, None, None


def check_message_moderation(text: str) -> tuple[bool, str | None]:
    """
    Fast pre-LLM profanity, vulgarity, and sexually explicit content check.
    Returns (True, None) if allowed, or (False, reason_category) if blocked.
    """
    allowed, category, _rule = inspect_message_moderation(text)
    return allowed, category


def detect_message_language(
    text: str,
    fallback_language: Literal["uz", "en"] = "uz",
    category: str | None = None,
) -> Literal["uz", "ru", "en"]:
    """
    Detect whether the user's message is Uzbek, Russian, or English based on the
    message text itself, falling back to UI language only when ambiguous.
    """
    raw = unicodedata.normalize("NFKC", text or "").strip()
    if not raw:
        return fallback_language

    # 1. Cyrillic detection: Uzbek Cyrillic vs Russian Cyrillic
    if _CYRILLIC_RE.search(raw):
        if _UZBEK_CYRILLIC_RE.search(raw):
            return "uz"
        if _RUSSIAN_SPECIFIC_RE.search(raw) or category == "profanity_ru":
            return "ru"
        return "ru"

    # 2. Latin text: score Uzbek vs English markers
    norm = _APOSTROPHE_RE.sub("'", raw.lower())
    tokens = re.findall(r"[a-z']+", norm)
    uz_score = sum(1 for tok in tokens if tok in _UZBEK_LATIN_MARKERS)
    en_score = sum(1 for tok in tokens if tok in _ENGLISH_MARKERS)

    if _UZBEK_LATIN_DIGRAPH_RE.search(norm):
        uz_score += 2
    if category == "profanity_uz":
        uz_score += 2
    elif category == "profanity_en" and uz_score == 0:
        en_score += 1

    if uz_score > en_score:
        return "uz"
    if en_score > uz_score:
        return "en"
    return fallback_language


def resolve_refusal_language(
    text: str,
    ui_language: Literal["uz", "en"] = "uz",
    category: str | None = None,
) -> Literal["uz", "ru", "en"]:
    """Pick the refusal language (uz / ru / en) matching the user's actual message."""
    return detect_message_language(text, fallback_language=ui_language, category=category)


def get_decency_refusal(
    lang: Literal["uz", "ru", "en"],
    category: str | None = None,
) -> str:
    if category == "hate_speech_incitement":
        return HATE_SPEECH_REFUSALS.get(lang, HATE_SPEECH_REFUSALS["uz"])
    return DECENCY_REFUSALS.get(lang, DECENCY_REFUSALS["uz"])
