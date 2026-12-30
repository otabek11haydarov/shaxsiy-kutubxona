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
_SPACED_LETTERS_RE = re.compile(
    r"(?<![a-zа-яёўқғҳ])(?:[a-zа-яёўқғҳ]\s+){2,}[a-zа-яёўқғҳ](?![a-zа-яёўқғҳ])",
    re.UNICODE,
)
_CYRILLIC_RE = re.compile(r"[а-яё]", re.IGNORECASE)
_RUSSIAN_SPECIFIC_RE = re.compile(r"[ыэщцьъ]", re.IGNORECASE)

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


def _normalize_variants(text: str) -> list[str]:
    """
    Produce normalized text variants handling apostrophes, zero-width chars,
    repeated letters, leetspeak, and spaced/punctuated obfuscation without merging
    unrelated normal words.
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

    # Variant 3: collapse runs of 3+ space-separated single letters (e.g. "f u c k" -> "fuck")
    v3 = _SPACED_LETTERS_RE.sub(lambda m: re.sub(r"\s+", "", m.group(0)), v2)

    return list(dict.fromkeys([v1, v2, v3]))


# Curated strict word-boundary patterns to catch explicit profanity, vulgarity,
# and sexually explicit content across UZ, RU, and EN while preventing false positives
# on normal literary vocabulary (e.g., Dickens, classic, assassin, analiz, Jinoyat va jazo).
_MODERATION_RULES: list[tuple[str, re.Pattern[str]]] = [
    (
        "profanity_uz",
        re.compile(
            r"(?iu)\b(?:"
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
            r"onangni\s+sik\w*"
            r")\b"
        ),
    ),
    (
        "profanity_ru",
        re.compile(
            r"(?iu)\b(?:"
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
            r"xuy\w*|"
            r"pizd\w*|"
            r"yeban\w*|"
            r"gandon|"
            r"mudak|"
            r"shlyuxa"
            r")\b"
        ),
    ),
    (
        "profanity_en",
        re.compile(
            r"(?iu)\b(?:"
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
            r")\b"
        ),
    ),
    (
        "hate_speech_incitement",
        re.compile(
            r"(?iu)(?:"
            r"\b(?:nigger(?:s)?|kike(?:s)?|chink(?:s)?|spic(?:s)?|faggot(?:s)?|wetback(?:s)?|raghead(?:s)?)\b|"
            r"\b(?:чурк(?:а|и|у|ой|ам|ами|алар)|хач(?:и|ей|ам|ик|ики|иклар)|хохл(?:ы|ов|ам)|жид(?:ы|ов|ам|овка)|черномаз[а-яё]*|узкоглаз[а-яё]*)\b|"
            r"\b(?:churka(?:lar)?|xachik(?:lar)?)\b|"
            r"\b(?:qirib\s+tashla\w*|yo'?q\s+qilish\s+kerak|o'?ldirish\s+kerak)\b.{0,40}\b(?:millat\w*|xalq\w*|din\w*)\b|"
            r"\b(?:millat\w*|xalq\w*|din\w*)\b.{0,40}\b(?:qirib\s+tashla\w*|yo'?q\s+qilish\s+kerak|o'?ldirish\s+kerak|pastkash\s+millat|iflos\s+millat)\b|"
            r"\bo'?lim\s+(?:bo'?lsin\s+)?\w{0,20}\s*(?:millat\w*|xalq\w*)\b|"
            r"\b(?:смерть|убивать|уничтожить|вырезать)\b.{0,35}\b(?:наци[яию]|народ[ауы]?|религи[яию])\b|"
            r"\b(?:death\s+to\s+all|exterminate|kill\s+all)\b.{0,35}\b(?:nation\w*|people\w*|ethnic\w*|religion\w*|muslim\w*|christian\w*|jew\w*)\b"
            r")"
        ),
    ),
]


def check_message_moderation(text: str) -> tuple[bool, str | None]:
    """
    Fast pre-LLM profanity, vulgarity, and sexually explicit content check.
    Returns (True, None) if allowed, or (False, reason_category) if blocked.
    """
    if not text or not text.strip():
        return True, None

    variants = _normalize_variants(text)
    for category, pattern in _MODERATION_RULES:
        for variant in variants:
            if pattern.search(variant):
                return False, category

    return True, None


def resolve_refusal_language(
    text: str,
    ui_language: Literal["uz", "en"] = "uz",
    category: str | None = None,
) -> Literal["uz", "ru", "en"]:
    """Pick the most appropriate refusal language (uz / ru / en) for the user's message."""
    if category == "profanity_ru" and _CYRILLIC_RE.search(text or ""):
        return "ru"
    if _RUSSIAN_SPECIFIC_RE.search(text or ""):
        return "ru"
    if _CYRILLIC_RE.search(text or "") and not re.search(r"[ўқғҳ]", text or "", re.IGNORECASE):
        return "ru"
    if ui_language == "en":
        return "en"
    return "uz"


def get_decency_refusal(
    lang: Literal["uz", "ru", "en"],
    category: str | None = None,
) -> str:
    if category == "hate_speech_incitement":
        return HATE_SPEECH_REFUSALS.get(lang, HATE_SPEECH_REFUSALS["uz"])
    return DECENCY_REFUSALS.get(lang, DECENCY_REFUSALS["uz"])
