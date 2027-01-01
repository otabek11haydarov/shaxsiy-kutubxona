from __future__ import annotations

import asyncio
import gc
import html
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Literal

import httpx
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps
from supabase import Client, ClientOptions, create_client

from app.core.config import get_settings

# Brand palette: Warm Editorial Obsidian & Amber-Orange
CANVAS_WIDTH = 1080
CANVAS_HEIGHT = 1920
VIDEO_FPS = 24

OBSIDIAN_BG = (20, 13, 8)  # #140D08
AMBER_ORANGE = (242, 123, 53)  # #F27B35
AMBER_GOLD = (245, 183, 59)  # #F5B73B
CREAM_TEXT = (250, 243, 235)  # #FAF3EB
WARM_CREAM_HOOK = (255, 247, 237)  # #FFF7ED
MUTED_BRONZE = (196, 172, 148)

MAX_REEL_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MB

_RENDER_SEMAPHORE = threading.Semaphore(1)
_reels_supabase_client: Client | None = None
_reels_bucket_verified: bool = False


def build_default_caption(quote: str, book_title: str, author: str) -> str:
    clean_quote = quote.strip()
    clean_title = book_title.strip()
    clean_author = author.strip()
    return (
        f"“{clean_quote}”\n\n"
        f"📖 «{clean_title}» — {clean_author}\n\n"
        f"#kitob #mutolaa #shaxsiykutubxona #iqtibos"
    )


_DEFAULT_HASHTAGS = "#kitob #mutolaa #shaxsiykutubxona #iqtibos"
_TELEGRAM_CAPTION_LIMIT = 1024


def _strip_wrapping_quotes(value: str) -> str:
    s = value.strip()
    for left, right in (("«", "»"), ("“", "”"), ('"', '"'), ("‘", "’")):
        if len(s) >= 2 and s.startswith(left) and s.endswith(right):
            s = s[1:-1].strip()
    return s


def _strip_telegram_html(value: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", value or ""))


def _is_hashtag_line(line: str) -> bool:
    tokens = line.strip().split()
    return bool(tokens) and all(tok.startswith("#") and len(tok) > 1 for tok in tokens)


def format_telegram_html_caption(
    quote: str | None,
    book_title: str | None,
    author: str | None,
    caption: str | None,
) -> str:
    """
    Format an editorial Telegram HTML caption (<= 1024 chars) with all dynamic text
    safely escaped via html.escape.
    """
    clean_quote = _strip_wrapping_quotes((quote or "").strip())
    clean_title = _strip_wrapping_quotes((book_title or "").strip())
    clean_author = (author or "").strip()
    raw_caption = (caption or "").replace("\r\n", "\n").strip()

    caption_lines = raw_caption.split("\n") if raw_caption else []
    hashtag_lines = [ln.strip() for ln in caption_lines if _is_hashtag_line(ln)]
    non_hashtag_lines = [
        ln.strip() for ln in caption_lines if ln.strip() and not _is_hashtag_line(ln)
    ]

    # Decide between structured editorial mode vs custom multi-line caption mode
    has_structured_meta = bool(clean_quote or clean_title)
    is_custom_override = False
    if has_structured_meta and non_hashtag_lines:
        # Auto-prefilled template contains the 📖 book line or directly mirrors the quote/title
        has_template_marker = any("📖" in ln for ln in non_hashtag_lines)
        mirrors_quote_only = (
            len(non_hashtag_lines) == 1
            and clean_quote
            and _strip_wrapping_quotes(non_hashtag_lines[0]) == clean_quote
        )
        if not has_template_marker and not mirrors_quote_only:
            is_custom_override = True

    if has_structured_meta and not is_custom_override:
        hashtags_str = " ".join(hashtag_lines) if hashtag_lines else (
            _DEFAULT_HASHTAGS if not raw_caption else ""
        )

        # Build static non-quote sections first so we can safely budget quote length <= 1024
        book_block = ""
        if clean_title and clean_author:
            book_block = (
                f"📖 <b>«{html.escape(clean_title, quote=False)}»</b>"
                f" — <i>{html.escape(clean_author, quote=False)}</i>"
            )
        elif clean_title:
            book_block = f"📖 <b>«{html.escape(clean_title, quote=False)}»</b>"
        elif clean_author:
            book_block = f"— <i>{html.escape(clean_author, quote=False)}</i>"

        hashtags_block = html.escape(hashtags_str, quote=False) if hashtags_str else ""

        def _assemble(quote_text: str) -> str:
            parts: list[str] = []
            if quote_text:
                parts.append(f"<blockquote>«{html.escape(quote_text, quote=False)}»</blockquote>")
            if book_block:
                parts.append(book_block)
            if hashtags_block:
                parts.append(hashtags_block)
            return "\n\n".join(parts)

        assembled = _assemble(clean_quote)
        if len(assembled) <= _TELEGRAM_CAPTION_LIMIT:
            return assembled

        if clean_quote:
            # Binary-search max quote prefix that keeps assembled HTML <= 1024 without splitting tags/entities
            lo, hi = 0, len(clean_quote)
            best = _assemble("")
            while lo <= hi:
                mid = (lo + hi) // 2
                candidate = clean_quote[:mid].rstrip() + ("…" if mid < len(clean_quote) else "")
                rendered = _assemble(candidate)
                if len(rendered) <= _TELEGRAM_CAPTION_LIMIT:
                    best = rendered
                    lo = mid + 1
                else:
                    hi = mid - 1
            return best

        return assembled[:_TELEGRAM_CAPTION_LIMIT]

    # Custom caption mode: preserve text (escaped) & wrap first non-hashtag lead line in <blockquote>
    if not raw_caption:
        return ""

    def _render_custom(source_text: str) -> str:
        lines = source_text.split("\n")
        wrapped_first = False
        rendered_lines: list[str] = []
        for ln in lines:
            stripped = ln.strip()
            if (
                not wrapped_first
                and stripped
                and not _is_hashtag_line(stripped)
                and not stripped.startswith("📖")
            ):
                rendered_lines.append(f"<blockquote>{html.escape(stripped, quote=False)}</blockquote>")
                wrapped_first = True
            else:
                rendered_lines.append(html.escape(ln, quote=False))
        return "\n".join(rendered_lines)

    rendered_custom = _render_custom(raw_caption)
    if len(rendered_custom) <= _TELEGRAM_CAPTION_LIMIT:
        return rendered_custom

    lo, hi = 0, len(raw_caption)
    best_custom = ""
    while lo <= hi:
        mid = (lo + hi) // 2
        candidate = raw_caption[:mid].rstrip() + ("…" if mid < len(raw_caption) else "")
        rendered = _render_custom(candidate)
        if len(rendered) <= _TELEGRAM_CAPTION_LIMIT:
            best_custom = rendered
            lo = mid + 1
        else:
            hi = mid - 1
    return best_custom


def _scrub_secret(text: str, secret: str | None) -> str:
    if not secret:
        return text
    cleaned_secret = secret.strip()
    if not cleaned_secret:
        return text
    return text.replace(cleaned_secret, "[REDACTED]")


def _get_graph_base(access_token: str) -> str:
    """
    Auto-select Instagram Graph API base URL by token prefix:
    - IG... tokens (Instagram Login) -> https://graph.instagram.com/v21.0
    - EAA... tokens (Facebook Login) -> https://graph.facebook.com/v21.0
    """
    token = (access_token or "").strip()
    if token.startswith("IG"):
        return "https://graph.instagram.com/v21.0"
    return "https://graph.facebook.com/v21.0"


def _load_font(
    kind: Literal["serif_bold", "serif_italic", "sans_regular", "sans_bold"],
    size: int,
) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates: dict[str, list[str]] = {
        "serif_bold": [
            "/usr/local/share/fonts/reels/CormorantGaramond-Bold.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
            "C:/Windows/Fonts/georgiab.ttf",
            "C:/Windows/Fonts/timesbd.ttf",
        ],
        "serif_italic": [
            "/usr/local/share/fonts/reels/CormorantGaramond-Italic.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Italic.ttf",
            "C:/Windows/Fonts/georgiai.ttf",
            "C:/Windows/Fonts/timesi.ttf",
        ],
        "sans_regular": [
            "/usr/local/share/fonts/reels/DMSans-Regular.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "C:/Windows/Fonts/segoeui.ttf",
            "C:/Windows/Fonts/arial.ttf",
        ],
        "sans_bold": [
            "/usr/local/share/fonts/reels/DMSans-Regular.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            "C:/Windows/Fonts/segoeuib.ttf",
            "C:/Windows/Fonts/arialbd.ttf",
        ],
    }

    for path in candidates.get(kind, []):
        p = Path(path)
        if p.is_file():
            try:
                return ImageFont.truetype(str(p), size=size)
            except Exception:
                continue
    return ImageFont.load_default()


def _wrap_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    max_width: int,
) -> list[str]:
    lines: list[str] = []
    for paragraph in text.replace("\r\n", "\n").split("\n"):
        words = paragraph.strip().split()
        if not words:
            if lines and lines[-1] != "":
                lines.append("")
            continue
        current = words[0]
        for word in words[1:]:
            test_line = f"{current} {word}"
            bbox = draw.textbbox((0, 0), test_line, font=font)
            if (bbox[2] - bbox[0]) <= max_width:
                current = test_line
            else:
                lines.append(current)
                current = word
        lines.append(current)
    return lines or [text.strip()]


def _compose_hook_overlay(
    *,
    work_dir: Path,
    hook_text: str,
) -> tuple[Path, int, int]:
    """
    Render a compact cropped RGBA opening headline banner (width=928px, <1MB RAM)
    positioned in the upper safe zone (~14-16% from top of 1080x1920) so it never
    overlaps the quote card or «Book Title».
    """
    clean_hook = hook_text.strip()
    banner_w = 928
    pad_x = 46
    pad_y = 24
    max_text_w = banner_w - pad_x * 2 - 18

    scratch = Image.new("RGBA", (banner_w, 240), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(scratch)

    chosen_size = 30
    chosen_font = _load_font("sans_bold", chosen_size)
    chosen_lines = _wrap_text(sdraw, clean_hook, chosen_font, max_text_w)[:3]
    for candidate_size in (40, 36, 33, 30):
        candidate_font = _load_font("sans_bold", candidate_size)
        candidate_lines = _wrap_text(sdraw, clean_hook, candidate_font, max_text_w)
        if len(candidate_lines) <= 3:
            chosen_size = candidate_size
            chosen_font = candidate_font
            chosen_lines = candidate_lines
            break
    del sdraw, scratch

    line_h = int(chosen_size * 1.28)
    text_block_h = len(chosen_lines) * line_h
    banner_h = min(192, max(108, text_block_h + pad_y * 2))

    banner = Image.new("RGBA", (banner_w, banner_h), (0, 0, 0, 0))
    bdraw = ImageDraw.Draw(banner)

    # Subtle dark obsidian container with warm amber-orange hairline border
    bdraw.rounded_rectangle(
        (0, 0, banner_w - 1, banner_h - 1),
        radius=28,
        fill=(*OBSIDIAN_BG, 226),
        outline=(*AMBER_ORANGE, 185),
        width=2,
    )

    # Thin burnt amber-orange left accent bar inside the banner
    bdraw.rounded_rectangle(
        (18, 22, 24, banner_h - 22),
        radius=3,
        fill=(*AMBER_ORANGE, 245),
    )

    cur_y = (banner_h - text_block_h) // 2
    for line in chosen_lines:
        if line:
            bbox = bdraw.textbbox((0, 0), line, font=chosen_font)
            tw = bbox[2] - bbox[0]
            tx = max(36, (banner_w - tw) // 2 + 6)
            # Subtle dark text shadow for legibility
            bdraw.text((tx + 1, cur_y + 2), line, font=chosen_font, fill=(10, 6, 4, 190))
            bdraw.text((tx, cur_y), line, font=chosen_font, fill=(*WARM_CREAM_HOOK, 255))
        cur_y += line_h

    hook_path = work_dir / "overlay_hook.png"
    banner.save(hook_path, format="PNG")
    del bdraw, banner

    x_pos = (CANVAS_WIDTH - banner_w) // 2
    # Center around 14.4% from top (y=276), strictly above card_top=388 (bottom <= 364)
    y_center = 276
    y_pos = max(164, min(364 - banner_h, y_center - banner_h // 2))
    return hook_path, x_pos, y_pos


def _compose_reel_assets(
    *,
    image_path: Path,
    work_dir: Path,
    quote: str,
    book_title: str,
    author: str,
    hook_text: str | None = None,
) -> tuple[Path, Path, Path]:
    """
    Compose 9:16 (1080x1920) aesthetic visual layers on dark obsidian (#140D08)
    with warm amber-orange (#F27B35) and gold (#F5B73B) accents.

    STRICT RULE: Never render any page number anywhere on any frame.
    Main card renders ONLY the quote and «Book Title».
    Closing card renders «Book Title» and Author.
    """
    clean_quote = quote.strip()
    clean_title = book_title.strip()
    clean_author = author.strip()

    # 1. Background image: downscale immediately to cap RAM on large 12MP+ photos,
    # then cover-fit 1080x1920, softly blur + dark obsidian tint + warm glow
    with Image.open(image_path) as raw_img:
        im = ImageOps.exif_transpose(raw_img)
        im.thumbnail((1080, 1440), Image.Resampling.LANCZOS)
        img = im.convert("RGB")
        del im
        bg = ImageOps.fit(
            img,
            (CANVAS_WIDTH, CANVAS_HEIGHT),
            method=Image.Resampling.LANCZOS,
            centering=(0.5, 0.5),
        )
        del img
    bg = bg.filter(ImageFilter.GaussianBlur(radius=14)).convert("RGBA")

    # Dark obsidian veil so book page texture remains atmospheric with high text contrast
    obsidian_veil = Image.new("RGBA", (CANVAS_WIDTH, CANVAS_HEIGHT), (*OBSIDIAN_BG, 212))
    bg = Image.alpha_composite(bg, obsidian_veil)
    del obsidian_veil

    # Subtle warm amber radial glow behind center card
    glow = Image.new("RGBA", (CANVAS_WIDTH, CANVAS_HEIGHT), (0, 0, 0, 0))
    glow_draw = ImageDraw.Draw(glow)
    glow_draw.ellipse(
        (140, 320, 940, 1120),
        fill=(*AMBER_ORANGE, 34),
    )
    glow_draw.ellipse(
        (220, 960, 860, 1600),
        fill=(*AMBER_GOLD, 22),
    )
    glow = glow.filter(ImageFilter.GaussianBlur(radius=110))
    bg = Image.alpha_composite(bg, glow)
    del glow_draw, glow

    bg_path = work_dir / "bg_source.png"
    bg.convert("RGB").save(bg_path, format="PNG")
    del bg

    # 2. Main Quote Overlay (transparent RGBA): Quote + «Book Title» (NO page number!)
    main_overlay = Image.new("RGBA", (CANVAS_WIDTH, CANVAS_HEIGHT), (0, 0, 0, 0))
    draw = ImageDraw.Draw(main_overlay)

    # Editorial card container
    has_hook = bool((hook_text or "").strip())
    card_margin_x = 76
    card_top = 388 if has_hook else 340
    card_bottom = 1580
    draw.rounded_rectangle(
        (card_margin_x, card_top, CANVAS_WIDTH - card_margin_x, card_bottom),
        radius=42,
        fill=(*OBSIDIAN_BG, 168),
        outline=(*AMBER_ORANGE, 115),
        width=2,
    )

    # Subtle top amber accent bar inside card
    bar_w = 120
    draw.rounded_rectangle(
        (
            (CANVAS_WIDTH - bar_w) // 2,
            card_top + 64,
            (CANVAS_WIDTH + bar_w) // 2,
            card_top + 70,
        ),
        radius=3,
        fill=(*AMBER_GOLD, 230),
    )

    # Decorative opening quotation mark
    quote_mark_font = _load_font("serif_bold", 128)
    qm_bbox = draw.textbbox((0, 0), "“", font=quote_mark_font)
    qm_w = qm_bbox[2] - qm_bbox[0]
    draw.text(
        ((CANVAS_WIDTH - qm_w) // 2, card_top + 96),
        "“",
        font=quote_mark_font,
        fill=(*AMBER_ORANGE, 225),
    )

    # Auto-scale quote font so short & long quotes fit comfortably inside safe bounds
    max_text_w = CANVAS_WIDTH - (card_margin_x + 76) * 2
    max_quote_h = 700 if has_hook else 740
    quote_font = _load_font("serif_bold", 54)
    wrapped_lines: list[str] = []
    line_height = 72
    for candidate_size in (58, 52, 46, 42, 38, 34, 30):
        candidate_font = _load_font("serif_bold", candidate_size)
        candidate_lines = _wrap_text(draw, clean_quote, candidate_font, max_text_w)
        candidate_lh = int(candidate_size * 1.38)
        total_h = len(candidate_lines) * candidate_lh
        quote_font = candidate_font
        wrapped_lines = candidate_lines
        line_height = candidate_lh
        if total_h <= max_quote_h:
            break

    quote_block_top = card_top + 230
    quote_block_bottom = card_bottom - 240
    total_quote_h = len(wrapped_lines) * line_height
    cur_y = quote_block_top + max(0, (quote_block_bottom - quote_block_top - total_quote_h) // 2)

    for line in wrapped_lines:
        if line:
            bbox = draw.textbbox((0, 0), line, font=quote_font)
            w = bbox[2] - bbox[0]
            draw.text(
                ((CANVAS_WIDTH - w) // 2, cur_y),
                line,
                font=quote_font,
                fill=(*CREAM_TEXT, 250),
            )
        cur_y += line_height

    # Gold divider above «Book Title»
    div_y = card_bottom - 190
    draw.line(
        ((CANVAS_WIDTH - 160) // 2, div_y, (CANVAS_WIDTH + 160) // 2, div_y),
        fill=(*AMBER_ORANGE, 180),
        width=2,
    )

    # «Book Title» attribution (strictly NO page number)
    title_label = f"«{clean_title}»"
    title_font = _load_font("sans_bold", 34)
    title_lines = _wrap_text(draw, title_label, title_font, max_text_w)[:2]
    title_y = div_y + 34
    for tline in title_lines:
        tbbox = draw.textbbox((0, 0), tline, font=title_font)
        tw = tbbox[2] - tbbox[0]
        draw.text(
            ((CANVAS_WIDTH - tw) // 2, title_y),
            tline,
            font=title_font,
            fill=(*AMBER_GOLD, 255),
        )
        title_y += 44

    main_overlay_path = work_dir / "overlay_main.png"
    main_overlay.save(main_overlay_path, format="PNG")
    del draw, main_overlay

    # 3. Closing Card Overlay (last ~2.3s): «Book Title» + Author (NO page number!)
    outro_overlay = Image.new("RGBA", (CANVAS_WIDTH, CANVAS_HEIGHT), (0, 0, 0, 0))
    odraw = ImageDraw.Draw(outro_overlay)
    odraw.rectangle(
        (0, 0, CANVAS_WIDTH, CANVAS_HEIGHT),
        fill=(*OBSIDIAN_BG, 218),
    )

    outro_title_font = _load_font("serif_bold", 64)
    outro_title_lines = _wrap_text(odraw, f"«{clean_title}»", outro_title_font, 860)[:3]
    outro_author_font = _load_font("sans_bold", 34)
    outro_author_lines = _wrap_text(odraw, clean_author.upper(), outro_author_font, 820)[:2]

    title_lh = 80
    author_lh = 46
    block_h = len(outro_title_lines) * title_lh + 56 + len(outro_author_lines) * author_lh
    start_y = (CANVAS_HEIGHT - block_h) // 2

    # Warm accent bar above closing title
    odraw.rounded_rectangle(
        ((CANVAS_WIDTH - 140) // 2, start_y - 46, (CANVAS_WIDTH + 140) // 2, start_y - 40),
        radius=3,
        fill=(*AMBER_ORANGE, 240),
    )

    oy = start_y
    for line in outro_title_lines:
        bbox = odraw.textbbox((0, 0), line, font=outro_title_font)
        w = bbox[2] - bbox[0]
        odraw.text(((CANVAS_WIDTH - w) // 2, oy), line, font=outro_title_font, fill=(*CREAM_TEXT, 255))
        oy += title_lh

    oy += 22
    odraw.line(
        ((CANVAS_WIDTH - 100) // 2, oy, (CANVAS_WIDTH + 100) // 2, oy),
        fill=(*AMBER_GOLD, 210),
        width=2,
    )
    oy += 34

    for line in outro_author_lines:
        bbox = odraw.textbbox((0, 0), line, font=outro_author_font)
        w = bbox[2] - bbox[0]
        odraw.text(((CANVAS_WIDTH - w) // 2, oy), line, font=outro_author_font, fill=(*AMBER_ORANGE, 245))
        oy += author_lh

    outro_overlay_path = work_dir / "overlay_outro.png"
    outro_overlay.save(outro_overlay_path, format="PNG")
    del odraw, outro_overlay
    gc.collect()

    return bg_path, main_overlay_path, outro_overlay_path


def render_book_reel(
    image_path: Path,
    music_path: Path | None,
    output_path: Path,
    *,
    quote: str,
    book_title: str,
    author: str,
    duration: float = 10.0,
    music_start: float = 0.0,
    hook_text: str | None = None,
    hook_duration_ms: int = 2500,
) -> Path:
    """
    Render a 9:16 vertical (1080x1920) Instagram Reel MP4 using Pillow + FFmpeg.
    Optimized for 512MB RAM containers (single-threaded x264, 24 FPS, semaphore-guarded).
    Runs synchronously (invoke inside asyncio.to_thread / BackgroundTasks).
    """
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError(
            "FFmpeg tizimda topilmadi. Render Dockerfile orqali ffmpeg o'rnatilganligini tekshiring."
        )

    dur = max(7.0, min(15.0, float(duration)))
    start_sec = max(0.0, float(music_start))
    outro_dur = min(2.4, max(1.8, dur * 0.23))
    outro_start = max(2.0, dur - outro_dur)
    fade_dur = 0.45
    clean_hook = (hook_text or "").strip() or None
    clamped_hook_ms = max(1000, min(4000, int(hook_duration_ms)))

    with _RENDER_SEMAPHORE:
        gc.collect()
        try:
            work_dir = output_path.parent
            bg_path, main_overlay_path, outro_overlay_path = _compose_reel_assets(
                image_path=image_path,
                work_dir=work_dir,
                quote=quote,
                book_title=book_title,
                author=author,
                hook_text=clean_hook,
            )

            # Pre-composite flat 1080x1920 scenes once in Pillow so FFmpeg stays low-RAM
            scene_main_path = work_dir / "scene_main.jpg"
            scene_outro_path = work_dir / "scene_outro.jpg"
            with Image.open(bg_path) as bg_im:
                bg_rgba = bg_im.convert("RGBA")
            with Image.open(main_overlay_path) as main_im:
                Image.alpha_composite(bg_rgba, main_im).convert("RGB").save(
                    scene_main_path, format="JPEG", quality=92
                )
            with Image.open(outro_overlay_path) as outro_im:
                Image.alpha_composite(bg_rgba, outro_im).convert("RGB").save(
                    scene_outro_path, format="JPEG", quality=92
                )
            del bg_rgba

            hook_overlay_info: tuple[Path, int, int, float] | None = None
            if clean_hook:
                hook_dur_sec = min(clamped_hook_ms / 1000.0, max(1.0, outro_start - 0.25))
                hook_png_path, hook_x, hook_y = _compose_hook_overlay(
                    work_dir=work_dir,
                    hook_text=clean_hook,
                )
                hook_overlay_info = (hook_png_path, hook_x, hook_y, hook_dur_sec)

            gc.collect()

            # Build low-memory FFmpeg filter_complex (2 flat scenes crossfaded at 24 FPS)
            if hook_overlay_info is not None:
                hook_png_path, hook_x, hook_y, hook_dur_sec = hook_overlay_info
                hook_fade_out_st = max(0.20, hook_dur_sec - 0.30)
                filter_parts = [
                    f"[0:v]fps={VIDEO_FPS},format=yuv420p[vmain]",
                    f"[1:v]fps={VIDEO_FPS},format=yuv420p[voutro]",
                    (
                        f"[vmain][voutro]xfade=transition=fade:"
                        f"duration={fade_dur:.2f}:offset={max(0.8, outro_start - fade_dur):.2f}[vbase]"
                    ),
                    (
                        f"[2:v]fps={VIDEO_FPS},format=rgba,"
                        f"fade=t=in:st=0.00:d=0.20:alpha=1,"
                        f"fade=t=out:st={hook_fade_out_st:.2f}:d=0.30:alpha=1[vhook]"
                    ),
                    (
                        f"[vbase][vhook]overlay=x={hook_x}:y={hook_y}:eof_action=pass:"
                        f"enable='between(t,0,{hook_dur_sec:.2f})',"
                        f"fade=t=in:st=0:d=0.40:color=0x140D08,"
                        f"fade=t=out:st={max(0.5, dur - 0.45):.2f}:d=0.45:color=0x140D08,"
                        f"format=yuv420p[vout]"
                    ),
                ]
            else:
                filter_parts = [
                    f"[0:v]fps={VIDEO_FPS},format=yuv420p[vmain]",
                    f"[1:v]fps={VIDEO_FPS},format=yuv420p[voutro]",
                    (
                        f"[vmain][voutro]xfade=transition=fade:"
                        f"duration={fade_dur:.2f}:offset={max(0.8, outro_start - fade_dur):.2f},"
                        f"fade=t=in:st=0:d=0.40:color=0x140D08,"
                        f"fade=t=out:st={max(0.5, dur - 0.45):.2f}:d=0.45:color=0x140D08,"
                        f"format=yuv420p[vout]"
                    ),
                ]

            cmd: list[str] = [
                ffmpeg_bin,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-threads",
                "1",
                "-filter_threads",
                "1",
                "-filter_complex_threads",
                "1",
                "-loop",
                "1",
                "-t",
                f"{dur:.2f}",
                "-i",
                str(scene_main_path),
                "-loop",
                "1",
                "-t",
                f"{dur:.2f}",
                "-i",
                str(scene_outro_path),
            ]

            audio_input_idx = 2
            if hook_overlay_info is not None:
                hook_png_path, _hx, _hy, hook_dur_sec = hook_overlay_info
                cmd.extend(
                    [
                        "-loop",
                        "1",
                        "-t",
                        f"{hook_dur_sec:.2f}",
                        "-i",
                        str(hook_png_path),
                    ]
                )
                audio_input_idx = 3

            if music_path is not None and music_path.is_file():
                cmd.extend(["-threads", "1", "-ss", f"{start_sec:.2f}", "-t", f"{dur:.2f}", "-i", str(music_path)])
                audio_fade_out = max(0.5, dur - 1.0)
                filter_parts.append(
                    f"[{audio_input_idx}:a]apad=whole_dur={dur:.2f},"
                    f"afade=t=in:st=0:d=0.6,"
                    f"afade=t=out:st={audio_fade_out:.2f}:d=1.0,"
                    f"atrim=duration={dur:.2f}[aout]"
                )
            else:
                cmd.extend(
                    [
                        "-f",
                        "lavfi",
                        "-t",
                        f"{dur:.2f}",
                        "-i",
                        "anullsrc=channel_layout=stereo:sample_rate=44100",
                    ]
                )
                filter_parts.append(f"[{audio_input_idx}:a]atrim=duration={dur:.2f}[aout]")

            cmd.extend(
                [
                    "-filter_complex",
                    ";".join(filter_parts),
                    "-map",
                    "[vout]",
                    "-map",
                    "[aout]",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-crf",
                    "23",
                    "-threads",
                    "1",
                    "-x264-params",
                    "rc-lookahead=10:ref=1:bframes=0",
                    "-pix_fmt",
                    "yuv420p",
                    "-r",
                    str(VIDEO_FPS),
                    "-movflags",
                    "+faststart",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "192k",
                    "-ar",
                    "44100",
                    "-ac",
                    "2",
                    "-t",
                    f"{dur:.2f}",
                    str(output_path),
                ]
            )

            proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
            if proc.returncode != 0 or not output_path.is_file():
                err_tail = (proc.stderr or proc.stdout or "FFmpeg encoding failed").strip()[-800:]
                raise RuntimeError(f"FFmpeg video generatsiya xatoligi: {err_tail}")

            return output_path
        finally:
            gc.collect()


def _get_reels_supabase_client() -> Client:
    global _reels_supabase_client
    if _reels_supabase_client is None:
        settings = get_settings()
        service_key = settings.effective_supabase_service_key
        if not settings.supabase_url.strip() or not service_key:
            raise RuntimeError(
                "SUPABASE_URL va SUPABASE_SERVICE_KEY (yoki SUPABASE_SERVICE_ROLE_KEY) sozlanmagan."
            )
        http_client = httpx.Client(
            http2=False,
            follow_redirects=True,
            timeout=httpx.Timeout(60.0),
        )
        _reels_supabase_client = create_client(
            settings.supabase_url.strip(),
            service_key,
            options=ClientOptions(httpx_client=http_client),
        )
    return _reels_supabase_client


def _ensure_reels_bucket_sync() -> None:
    global _reels_bucket_verified
    if _reels_bucket_verified:
        return
    settings = get_settings()
    bucket_name = (settings.supabase_bucket or "reels").strip() or "reels"
    client = _get_reels_supabase_client()
    buckets = client.storage.list_buckets()
    existing_names = {
        getattr(b, "name", None) or (b.get("name") if isinstance(b, dict) else None)
        for b in buckets
    }
    if bucket_name not in existing_names:
        client.storage.create_bucket(
            bucket_name,
            options={
                "public": True,
                "file_size_limit": MAX_REEL_UPLOAD_BYTES,
                "allowed_mime_types": ["video/mp4"],
            },
        )
    _reels_bucket_verified = True


def upload_to_supabase_storage(video_path: Path, object_name: str) -> str:
    """Upload rendered MP4 to Supabase Storage public `reels` bucket and return public HTTPS URL."""
    _ensure_reels_bucket_sync()
    settings = get_settings()
    bucket_name = (settings.supabase_bucket or "reels").strip() or "reels"
    client = _get_reels_supabase_client()
    storage_bucket = client.storage.from_(bucket_name)

    last_exc: Exception | None = None
    for attempt in range(3):
        try:
            storage_bucket.upload(
                path=object_name,
                file=video_path,
                file_options={
                    "content-type": "video/mp4",
                    "upsert": "true",
                    "cache-control": "3600",
                },
            )
            last_exc = None
            break
        except httpx.TransportError as exc:
            last_exc = exc
            if attempt < 2:
                time.sleep(0.6 * (attempt + 1))

    if last_exc is not None:
        raise last_exc

    public_url: Any = storage_bucket.get_public_url(object_name)
    if isinstance(public_url, dict):
        return str(public_url.get("publicUrl") or public_url.get("public_url") or "")
    return str(public_url)


async def publish_instagram_reel(
    video_url: str,
    caption: str,
    *,
    ig_user_id: str | None = None,
    access_token: str | None = None,
    poll_interval: float = 4.0,
    max_wait_seconds: float = 180.0,
    thumb_offset_ms: int = 0,
    video_duration_ms: int | None = None,
) -> str:
    """
    Publish a rendered MP4 Reel to Instagram via official Instagram Graph API:
    1. Create REELS media container (including integer thumb_offset only when > 0)
    2. Poll container status until FINISHED
    3. Publish container and return ig_media_id
    """
    settings = get_settings()
    resolved_user_id = (ig_user_id or settings.ig_user_id).strip()
    resolved_token = (access_token or settings.ig_access_token).strip()

    if not resolved_user_id:
        raise RuntimeError("IG_USER_ID muhit o'zgaruvchisi sozlanmagan.")
    if not resolved_token:
        raise RuntimeError(
            "IG_ACCESS_TOKEN sozlanmagan. Render yoki backend/.env faylida IG_ACCESS_TOKEN ni kiriting."
        )

    effective_offset = int(thumb_offset_ms or 0)
    if effective_offset < 0:
        raise ValueError("thumb_offset_ms manfiy bo'lishi mumkin emas.")
    if (
        video_duration_ms is not None
        and video_duration_ms > 0
        and effective_offset >= int(video_duration_ms)
    ):
        effective_offset = max(0, int(video_duration_ms) - 500)

    graph_base = _get_graph_base(resolved_token)

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(30.0)) as client:
            # Step 1: Create REELS container
            container_payload: dict[str, Any] = {
                "media_type": "REELS",
                "video_url": video_url,
                "caption": caption,
                "share_to_feed": "true",
                "access_token": resolved_token,
            }
            if effective_offset > 0:
                container_payload["thumb_offset"] = effective_offset

            create_resp = await client.post(
                f"{graph_base}/{resolved_user_id}/media",
                data=container_payload,
            )
            if create_resp.status_code >= 400:
                raise RuntimeError(
                    f"Instagram konteyner yaratishda xatolik ({create_resp.status_code}): "
                    f"{create_resp.text[:400]}"
                )
            create_data = create_resp.json()
            creation_id = str(create_data.get("id") or "").strip()
            if not creation_id:
                raise RuntimeError("Instagram API creation_id qaytarmadi.")

            # Step 2: Poll processing status until FINISHED
            deadline = time.monotonic() + max_wait_seconds
            while True:
                status_resp = await client.get(
                    f"{graph_base}/{creation_id}",
                    params={
                        "fields": "status_code,status",
                        "access_token": resolved_token,
                    },
                )
                if status_resp.status_code >= 400:
                    raise RuntimeError(
                        f"Instagram status tekshirishda xatolik ({status_resp.status_code}): "
                        f"{status_resp.text[:400]}"
                    )
                status_data = status_resp.json()
                status_code = str(status_data.get("status_code") or "").upper()
                if status_code == "FINISHED":
                    break
                if status_code in {"ERROR", "EXPIRED"}:
                    detail = status_data.get("status") or status_code
                    raise RuntimeError(f"Instagram video qayta ishlashda xatolik: {detail}")
                if time.monotonic() >= deadline:
                    raise RuntimeError("Instagram video qayta ishlash vaqti tugadi (timeout).")
                await asyncio.sleep(poll_interval)

            # Step 3: Publish container
            pub_resp = await client.post(
                f"{graph_base}/{resolved_user_id}/media_publish",
                data={
                    "creation_id": creation_id,
                    "access_token": resolved_token,
                },
            )
            if pub_resp.status_code >= 400:
                raise RuntimeError(
                    f"Instagram nashr qilishda xatolik ({pub_resp.status_code}): "
                    f"{pub_resp.text[:400]}"
                )
            pub_data = pub_resp.json()
            ig_media_id = str(pub_data.get("id") or "").strip()
            if not ig_media_id:
                raise RuntimeError("Instagram API ig_media_id qaytarmadi.")
            return ig_media_id
    except Exception as exc:
        raise RuntimeError(_scrub_secret(str(exc), resolved_token)) from exc


async def publish_telegram_video(
    bot_token: str | None,
    chat_id: str | None,
    video_url: str,
    caption: str = "",
    *,
    parse_mode: str | None = "HTML",
    plain_caption: str | None = None,
) -> str:
    """
    Publish a ready MP4 Reel to a Telegram channel via Bot API sendVideo.
    Uses parse_mode="HTML" by default and falls back cleanly to plain text if Telegram
    reports an HTML entity parse error. Returns result.message_id as a string.
    """
    settings = get_settings()
    resolved_token = (bot_token or settings.telegram_bot_token).strip()
    resolved_chat_id = (chat_id or settings.telegram_channel_id).strip()
    resolved_video_url = (video_url or "").strip()

    if not resolved_token:
        raise RuntimeError(
            "TELEGRAM_BOT_TOKEN sozlanmagan. Render yoki backend/.env faylida TELEGRAM_BOT_TOKEN ni kiriting."
        )
    if not resolved_chat_id:
        raise RuntimeError(
            "TELEGRAM_CHANNEL_ID sozlanmagan. Render yoki backend/.env faylida TELEGRAM_CHANNEL_ID ni kiriting."
        )
    if not resolved_video_url:
        raise RuntimeError("Video havolasi (video_url) topilmadi.")

    payload: dict[str, Any] = {
        "chat_id": resolved_chat_id,
        "video": resolved_video_url,
        "caption": (caption or "")[:_TELEGRAM_CAPTION_LIMIT],
        "supports_streaming": True,
    }
    if parse_mode:
        payload["parse_mode"] = parse_mode

    endpoint = f"https://api.telegram.org/bot{resolved_token}/sendVideo"

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(60.0)) as client:
            resp = await client.post(endpoint, json=payload)
            try:
                data = resp.json()
            except Exception:
                data = None

            if not isinstance(data, dict):
                raise RuntimeError(
                    f"Telegram API kutilmagan javob qaytardi ({resp.status_code}): {resp.text[:300]}"
                )

            if not data.get("ok"):
                desc = str(data.get("description") or f"HTTP {resp.status_code}")
                if parse_mode and ("parse" in desc.lower() or "entities" in desc.lower()):
                    fallback_text = (
                        plain_caption
                        if plain_caption is not None
                        else _strip_telegram_html(caption or "")
                    )[:_TELEGRAM_CAPTION_LIMIT]
                    fallback_payload = {
                        "chat_id": resolved_chat_id,
                        "video": resolved_video_url,
                        "caption": fallback_text,
                        "supports_streaming": True,
                    }
                    fb_resp = await client.post(endpoint, json=fallback_payload)
                    try:
                        fb_data = fb_resp.json()
                    except Exception:
                        fb_data = None
                    if not isinstance(fb_data, dict):
                        raise RuntimeError(
                            f"Telegram API kutilmagan javob qaytardi ({fb_resp.status_code}): {fb_resp.text[:300]}"
                        )
                    if not fb_data.get("ok"):
                        fb_desc = str(fb_data.get("description") or f"HTTP {fb_resp.status_code}")
                        raise RuntimeError(f"Telegram kanalga yuborishda xatolik: {fb_desc}")
                    data = fb_data
                else:
                    raise RuntimeError(f"Telegram kanalga yuborishda xatolik: {desc}")

            result = data.get("result") or {}
            message_id = result.get("message_id")
            if message_id is None:
                raise RuntimeError("Telegram API message_id qaytarmadi.")
            return str(message_id)
    except Exception as exc:
        raise RuntimeError(_scrub_secret(str(exc), resolved_token)) from exc


async def post_instagram_comment(
    ig_media_id: str,
    access_token: str | None,
    message: str,
) -> dict[str, Any]:
    """
    Post a first comment under a published Instagram Reel via Instagram Graph API.
    Note: Instagram Graph API does not support pinning comments programmatically, so
    this returns pinned=False with a clear manual pin note.
    """
    settings = get_settings()
    resolved_token = (access_token or settings.ig_access_token).strip()
    resolved_media_id = (ig_media_id or "").strip()
    cleaned_message = (message or "").strip()[:2200]

    if not resolved_media_id:
        raise RuntimeError("Instagram ig_media_id topilmadi.")
    if not resolved_token:
        raise RuntimeError(
            "IG_ACCESS_TOKEN sozlanmagan. Render yoki backend/.env faylida IG_ACCESS_TOKEN ni kiriting."
        )
    if not cleaned_message:
        raise RuntimeError("Izoh matni bo'sh bo'lishi mumkin emas.")

    graph_base = _get_graph_base(resolved_token)
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(30.0)) as client:
            resp = await client.post(
                f"{graph_base}/{resolved_media_id}/comments",
                data={
                    "message": cleaned_message,
                    "access_token": resolved_token,
                },
            )
            if resp.status_code >= 400:
                raise RuntimeError(
                    f"Instagram izoh yuborishda xatolik ({resp.status_code}): {resp.text[:400]}"
                )
            data = resp.json()
            comment_id = str(data.get("id") or "").strip()
            if not comment_id:
                raise RuntimeError("Instagram API comment id qaytarmadi.")
            return {
                "ig_comment_id": comment_id,
                "pinned": False,
                "pin_note": "Pin manually in Instagram app",
            }
    except Exception as exc:
        raise RuntimeError(_scrub_secret(str(exc), resolved_token)) from exc


async def post_telegram_comment(
    bot_token: str | None,
    chat_id: str | None,
    text: str,
    reply_to_message_id: str | int | None = None,
    pin: bool = False,
) -> dict[str, Any]:
    """
    Post a follow-up comment/attribution message to a Telegram channel using HTML parse mode
    (with html.escape and plain-text fallback on parse error), optionally replying to the
    published video message and pinning via pinChatMessage when pin=True.
    """
    settings = get_settings()
    resolved_token = (bot_token or settings.telegram_bot_token).strip()
    resolved_chat_id = (chat_id or settings.telegram_channel_id).strip()
    cleaned_text = (text or "").replace("\r\n", "\n").strip()

    if not resolved_token:
        raise RuntimeError(
            "TELEGRAM_BOT_TOKEN sozlanmagan. Render yoki backend/.env faylida TELEGRAM_BOT_TOKEN ni kiriting."
        )
    if not resolved_chat_id:
        raise RuntimeError(
            "TELEGRAM_CHANNEL_ID sozlanmagan. Render yoki backend/.env faylida TELEGRAM_CHANNEL_ID ni kiriting."
        )
    if not cleaned_text:
        raise RuntimeError("Telegram izoh matni bo'sh bo'lishi mumkin emas.")

    escaped_html = html.escape(cleaned_text, quote=False)[:4096]
    payload: dict[str, Any] = {
        "chat_id": resolved_chat_id,
        "text": escaped_html,
        "parse_mode": "HTML",
        "disable_web_page_preview": True,
    }
    reply_id_int: int | None = None
    if reply_to_message_id is not None and str(reply_to_message_id).strip().isdigit():
        reply_id_int = int(str(reply_to_message_id).strip())
        payload["reply_to_message_id"] = reply_id_int
        payload["allow_sending_without_reply"] = True

    send_url = f"https://api.telegram.org/bot{resolved_token}/sendMessage"
    pin_url = f"https://api.telegram.org/bot{resolved_token}/pinChatMessage"

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(30.0)) as client:
            resp = await client.post(send_url, json=payload)
            try:
                data = resp.json()
            except Exception:
                data = None

            if not isinstance(data, dict):
                raise RuntimeError(
                    f"Telegram API kutilmagan javob qaytardi ({resp.status_code}): {resp.text[:300]}"
                )

            if not data.get("ok"):
                desc = str(data.get("description") or f"HTTP {resp.status_code}")
                if "parse" in desc.lower() or "entities" in desc.lower():
                    fallback_payload: dict[str, Any] = {
                        "chat_id": resolved_chat_id,
                        "text": cleaned_text[:4096],
                        "disable_web_page_preview": True,
                    }
                    if reply_id_int is not None:
                        fallback_payload["reply_to_message_id"] = reply_id_int
                        fallback_payload["allow_sending_without_reply"] = True
                    fb_resp = await client.post(send_url, json=fallback_payload)
                    try:
                        fb_data = fb_resp.json()
                    except Exception:
                        fb_data = None
                    if not isinstance(fb_data, dict) or not fb_data.get("ok"):
                        fb_desc = (
                            str(fb_data.get("description"))
                            if isinstance(fb_data, dict)
                            else f"HTTP {fb_resp.status_code}"
                        )
                        raise RuntimeError(f"Telegram izoh yuborishda xatolik: {fb_desc}")
                    data = fb_data
                else:
                    raise RuntimeError(f"Telegram izoh yuborishda xatolik: {desc}")

            result = data.get("result") or {}
            msg_id = result.get("message_id")
            if msg_id is None:
                raise RuntimeError("Telegram API izoh message_id qaytarmadi.")

            pinned = False
            pin_note: str | None = None
            if pin:
                try:
                    pin_resp = await client.post(
                        pin_url,
                        json={
                            "chat_id": resolved_chat_id,
                            "message_id": int(msg_id),
                            "disable_notification": True,
                        },
                    )
                    pin_data = pin_resp.json() if pin_resp.content else {}
                    if isinstance(pin_data, dict) and pin_data.get("ok"):
                        pinned = True
                    else:
                        pin_desc = (
                            str(pin_data.get("description") or f"HTTP {pin_resp.status_code}")
                            if isinstance(pin_data, dict)
                            else f"HTTP {pin_resp.status_code}"
                        )
                        pin_note = f"Pin qilib bo'lmadi: {pin_desc}"
                except Exception as pin_exc:
                    pin_note = f"Pin qilib bo'lmadi: {_scrub_secret(str(pin_exc), resolved_token)}"

            return {
                "tg_comment_message_id": str(msg_id),
                "pinned": pinned,
                "pin_note": pin_note,
            }
    except Exception as exc:
        raise RuntimeError(_scrub_secret(str(exc), resolved_token)) from exc
