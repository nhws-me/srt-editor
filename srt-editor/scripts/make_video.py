#!/usr/bin/env python3
"""
LuangPu-style Ambient Lyrics Video Generator (dhamma-player Edition)
Ports the visual engine of dhamma-player (https://luangpu.vercel.app/) to MP4:
- IBM Plex Sans Thai typography
- Moving 6-orb Fluid Canvas background (exact FLUID_ORBS_CONFIG + 14 THEMES or auto-from-photo)
- Ambient diffusion vignette + subtle film grain
- Portrait with elliptical radial mask + luminosity blend + contrast-110
- Apple Music / Spicy Lyrics synced scrolling + active line scale & karaoke sweep
- 16:9 (1920x1080) for YouTube long & 1:1 (1080x1080) for YouTube/TikTok short
- No bottom player UI
"""

import argparse
from bisect import bisect_right
import colorsys
import json
import math
import os
import random
import re
import shutil
import subprocess
from queue import Queue
from threading import Thread
import unicodedata
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

# Disable these to roll back T-079 without undoing the T-078 photo timing change.
RANDOMIZE_TRANSITION_LAYOUTS = True
RANDOMIZE_TRANSITION_MOTION = True
RANDOMIZE_PHOTO_SEQUENCE = True
RANDOMIZE_THEME_TIMING = True
RANDOM_THEME_INTERVAL_MIN_SECS = 30.0
RANDOM_THEME_INTERVAL_MAX_SECS = 60.0

try:
    from PyQt6.QtCore import Qt
    from PyQt6.QtGui import (
        QColor,
        QFont,
        QFontDatabase,
        QFontMetrics,
        QGuiApplication,
        QImage,
        QPainter,
    )

    HAS_PYQT6 = True
except Exception:
    HAS_PYQT6 = False

_QT_APP = None
_QT_FONT_CACHE: Dict[str, str] = {}


def _ensure_qt_font(font_path: str) -> Optional[str]:
    global _QT_APP
    if not HAS_PYQT6:
        return None
    if _QT_APP is None:
        _QT_APP = QGuiApplication.instance() or QGuiApplication(["make_video"])
    if font_path in _QT_FONT_CACHE:
        return _QT_FONT_CACHE[font_path]
    fid = QFontDatabase.addApplicationFont(font_path)
    if fid < 0:
        return None
    fams = QFontDatabase.applicationFontFamilies(fid)
    if not fams:
        return None
    _QT_FONT_CACHE[font_path] = fams[0]
    return fams[0]


def make_qt_font(font_path: str, pixel_size: int) -> Optional["QFont"]:
    fam = _ensure_qt_font(font_path)
    if not fam:
        return None
    qf = QFont(fam)
    qf.setPixelSize(pixel_size)
    return qf


def draw_lines_rgba(
    width: int,
    height: int,
    lines: List[str],
    x: int,
    y_start: int,
    line_step: int,
    font_path: str,
    pixel_size: int,
    rgba: Tuple[int, int, int, int],
    center_x: Optional[int] = None,
) -> Image.Image:
    """Render lines with native Windows DirectWrite/HarfBuzz shaping via PyQt6 when available."""
    qf = make_qt_font(font_path, pixel_size)
    if qf is not None:
        qimg = QImage(width, height, QImage.Format.Format_RGBA8888)
        qimg.fill(Qt.GlobalColor.transparent)
        painter = QPainter(qimg)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.TextAntialiasing, True)
        painter.setFont(qf)
        painter.setPen(QColor(rgba[0], rgba[1], rgba[2], rgba[3]))
        fm = QFontMetrics(qf)
        ascent = fm.ascent()
        ty = y_start
        for ln in lines:
            lx = int(round(center_x - fm.horizontalAdvance(ln) / 2.0)) if center_x is not None else x
            painter.drawText(lx, ty + ascent, ln)
            ty += line_step
        painter.end()
        ptr = qimg.bits()
        ptr.setsize(qimg.sizeInBytes())
        return Image.frombuffer("RGBA", (width, height), bytes(ptr), "raw", "RGBA", 0, 1).copy()

    pil_font = ImageFont.truetype(font_path, pixel_size)
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    ty = y_start
    for ln in lines:
        lx = int(round(center_x - pil_font.getlength(ln) / 2.0)) if center_x is not None else x
        draw.text((lx, ty), ln, font=pil_font, fill=rgba)
        ty += line_step
    return img


def measure_text_width(text: str, pil_font: ImageFont.FreeTypeFont, qfont: Optional["QFont"]) -> float:
    if qfont is not None:
        return float(QFontMetrics(qfont).horizontalAdvance(text))
    return float(pil_font.getlength(text))


try:
    import torch
    import torch.nn.functional as F

    if torch.cuda.is_available():
        # Smoke-test kernel execution (e.g. RTX 5070/5080 Blackwell requires cu128+).
        _ = (torch.zeros(1, device="cuda") + 1).item()
        HAS_CUDA_TORCH = True
    else:
        HAS_CUDA_TORCH = False
except Exception:
    torch = None
    F = None
    HAS_CUDA_TORCH = False


# ---------------------------------------------------------------------------
# Exact THEMES & FLUID_ORBS_CONFIG from dhamma-player/app/page.tsx
# ---------------------------------------------------------------------------

THEMES: Dict[str, dict] = {
    "amber": {
        "label": "อำพันอบอุ่น",
        "base": (46, 14, 3),
        "orbs": [
            (235, 90, 14), (190, 48, 6), (252, 136, 32),
            (22, 5, 1), (135, 28, 4), (15, 3, 1),
        ],
    },
    "midnight": {
        "label": "รัตติกาลสงบ",
        "base": (8, 12, 28),
        "orbs": [
            (38, 92, 192), (22, 54, 132), (82, 138, 236),
            (4, 6, 16), (52, 44, 150), (3, 5, 14),
        ],
    },
    "jade": {
        "label": "หยกพนา",
        "base": (6, 24, 16),
        "orbs": [
            (22, 136, 88), (12, 84, 58), (54, 182, 124),
            (3, 12, 8), (16, 110, 90), (2, 10, 7),
        ],
    },
    "lotus": {
        "label": "กลีบบัว",
        "base": (30, 8, 19),
        "orbs": [
            (196, 50, 108), (120, 22, 68), (236, 98, 142),
            (14, 3, 9), (148, 36, 100), (10, 2, 7),
        ],
    },
    "saffron": {
        "label": "ทองสุวรรณ",
        "base": (42, 26, 4),
        "orbs": [
            (224, 154, 24), (172, 106, 10), (248, 194, 62),
            (20, 12, 2), (142, 84, 8), (14, 8, 1),
        ],
    },
    "royal-indigo": {
        "label": "ม่วงดอกบัว",
        "base": (22, 10, 38),
        "orbs": [
            (126, 62, 214), (78, 34, 148), (168, 104, 244),
            (10, 4, 18), (96, 44, 176), (8, 3, 14),
        ],
    },
    "deep-teal": {
        "label": "ครามมหรรณพ",
        "base": (5, 24, 28),
        "orbs": [
            (20, 146, 162), (12, 92, 112), (56, 192, 206),
            (2, 11, 14), (16, 118, 134), (2, 9, 11),
        ],
    },
    "sandalwood": {
        "label": "ไม้จันทน์หอม",
        "base": (36, 20, 11),
        "orbs": [
            (178, 104, 58), (130, 68, 34), (212, 142, 92),
            (18, 9, 5), (110, 56, 28), (14, 7, 4),
        ],
    },
    "dawn-rose": {
        "label": "อรุณรุ่ง",
        "base": (38, 14, 18),
        "orbs": [
            (218, 86, 94), (158, 48, 62), (246, 132, 124),
            (18, 6, 8), (176, 62, 74), (14, 4, 6),
        ],
    },
    "deep-emerald": {
        "label": "มรกตเข้ม",
        "base": (4, 22, 12),
        "orbs": [
            (16, 142, 72), (10, 88, 46), (48, 186, 106),
            (2, 10, 6), (14, 112, 62), (2, 8, 5),
        ],
    },
    "sapphire-dusk": {
        "label": "น้ำเงินไพลิน",
        "base": (6, 16, 36),
        "orbs": [
            (32, 106, 212), (18, 64, 146), (74, 152, 246),
            (3, 8, 18), (24, 82, 178), (2, 6, 14),
        ],
    },
    "garnet-glow": {
        "label": "พลอยโกเมน",
        "base": (34, 6, 10),
        "orbs": [
            (194, 34, 52), (128, 16, 30), (232, 74, 88),
            (16, 2, 4), (154, 24, 40), (12, 2, 3),
        ],
    },
    "misty-slate": {
        "label": "หมอกขุนเขา",
        "base": (16, 20, 26),
        "orbs": [
            (84, 106, 132), (52, 68, 88), (124, 148, 174),
            (8, 10, 14), (66, 84, 106), (6, 8, 11),
        ],
    },
    "roasted-espresso": {
        "label": "กาแฟคั่วเข้ม",
        "base": (26, 16, 10),
        "orbs": [
            (134, 84, 52), (92, 54, 32), (172, 116, 78),
            (12, 7, 4), (108, 66, 40), (9, 5, 3),
        ],
    },
}

FLUID_ORBS_CONFIG = [
    {"cx": 0.22, "cy": 0.28, "rx": 0.26, "ry": 0.22, "sx": 0.42, "sy": 0.31, "phase": 0.0, "size": 0.58, "alpha": 0.90, "isShadow": False},
    {"cx": 0.78, "cy": 0.72, "rx": 0.28, "ry": 0.24, "sx": -0.36, "sy": 0.44, "phase": 1.4, "size": 0.64, "alpha": 0.84, "isShadow": False},
    {"cx": 0.52, "cy": 0.35, "rx": 0.30, "ry": 0.25, "sx": 0.51, "sy": -0.39, "phase": 2.7, "size": 0.50, "alpha": 0.75, "isShadow": False},
    {"cx": 0.30, "cy": 0.75, "rx": 0.25, "ry": 0.28, "sx": -0.46, "sy": -0.33, "phase": 4.1, "size": 0.56, "alpha": 0.90, "isShadow": True},
    {"cx": 0.75, "cy": 0.25, "rx": 0.24, "ry": 0.26, "sx": 0.38, "sy": 0.48, "phase": 5.2, "size": 0.54, "alpha": 0.80, "isShadow": False},
    {"cx": 0.50, "cy": 0.55, "rx": 0.32, "ry": 0.22, "sx": -0.54, "sy": 0.29, "phase": 3.3, "size": 0.52, "alpha": 0.88, "isShadow": True},
]


# ---------------------------------------------------------------------------
# SRT parsing & audio probing
# ---------------------------------------------------------------------------

@dataclass
class Cue:
    index: int
    start: float
    end: float
    text: str


TIME_RE = re.compile(
    r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})"
)


def parse_srt(path: Path) -> List[Cue]:
    raw = path.read_text(encoding="utf-8-sig")
    blocks = re.split(r"\r?\n\s*\r?\n", raw.strip())
    cues: List[Cue] = []
    for block in blocks:
        lines = [ln.strip() for ln in block.splitlines() if ln.strip()]
        if not lines:
            continue
        m = None
        time_line_idx = -1
        for idx, ln in enumerate(lines[:2]):
            m = TIME_RE.search(ln)
            if m:
                time_line_idx = idx
                break
        if not m or time_line_idx < 0:
            continue
        h1, m1, s1, ms1, h2, m2, s2, ms2 = map(int, m.groups())
        start = h1 * 3600 + m1 * 60 + s1 + ms1 / 1000.0
        end = h2 * 3600 + m2 * 60 + s2 + ms2 / 1000.0
        text = " ".join(lines[time_line_idx + 1 :]).strip()
        text = re.sub(r"<[^>]+>", "", text).strip()
        if text:
            cues.append(Cue(index=len(cues), start=start, end=end, text=text))
    return cues


def get_audio_metadata(audio_path: Path) -> Tuple[float, str, str]:
    cmd = [
        "ffprobe", "-v", "error",
        "-show_entries", "format=duration:format_tags=title,artist",
        "-of", "default=noprint_wrappers=1",
        str(audio_path),
    ]
    out = subprocess.check_output(cmd, text=True, encoding="utf-8", errors="replace")
    dur = 0.0
    title = audio_path.stem
    artist = "พระมงคลเทพมุนี"
    for ln in out.splitlines():
        if ln.startswith("duration="):
            dur = float(ln.split("=", 1)[1].strip())
        elif ln.startswith("TAG:title=") and ln.split("=", 1)[1].strip():
            title = ln.split("=", 1)[1].strip()
        elif ln.startswith("TAG:artist=") and ln.split("=", 1)[1].strip():
            artist = ln.split("=", 1)[1].strip()
    return dur, title, artist


# ---------------------------------------------------------------------------
# Thai-safe wrapping
# ---------------------------------------------------------------------------

def split_thai_clusters(text: str) -> List[str]:
    clusters: List[str] = []
    for ch in text:
        is_combining = (
            unicodedata.combining(ch) != 0
            or ("\u0e31" <= ch <= "\u0e3a")
            or ("\u0e47" <= ch <= "\u0e4e")
        )
        if is_combining and clusters:
            clusters[-1] += ch
        else:
            clusters.append(ch)
    return clusters


_WORD_TOKEN_CACHE: Dict[str, List[str]] = {}

try:
    from pythainlp.tokenize import word_tokenize as _pythai_word_tokenize
except Exception:
    _pythai_word_tokenize = None


def _merge_thai_tokens(tokens: List[str]) -> List[str]:
    """Keep Thai repeat/abbrev marks and trailing punctuation attached to previous word."""
    merged: List[str] = []
    for tok in tokens:
        if not tok:
            continue
        first = tok[0]
        is_attach = (
            first in ("ๆ", "ฯ", ",", ".", "!", "?", ";", ":", ")", "]", "”", "’", "%")
            or unicodedata.combining(first) != 0
            or ("\u0e31" <= first <= "\u0e3a")
            or ("\u0e47" <= first <= "\u0e4e")
        )
        if is_attach and merged:
            if not merged[-1].isspace():
                merged[-1] += tok
            elif first in ("ๆ", "ฯ") and len(merged) >= 2 and not merged[-2].isspace():
                sp = merged.pop()
                merged[-1] += sp + tok
            else:
                merged.append(tok)
        else:
            merged.append(tok)
    return merged


def batch_tokenize_thai(texts: List[str]) -> None:
    """Populate _WORD_TOKEN_CACHE for all given texts in one pass."""
    missing = [t for t in dict.fromkeys(texts) if t and t not in _WORD_TOKEN_CACHE]
    if not missing:
        return

    if _pythai_word_tokenize is not None:
        for t in missing:
            try:
                _WORD_TOKEN_CACHE[t] = _merge_thai_tokens(
                    _pythai_word_tokenize(t, engine="newmm", keep_whitespace=True)
                )
            except Exception:
                _WORD_TOKEN_CACHE[t] = split_thai_clusters(t)
        return

    js_runtime = shutil.which("bun") or shutil.which("node")
    if js_runtime:
        js = (
            "const fs=require('fs');"
            "const seg=new Intl.Segmenter('th',{granularity:'word'});"
            "const texts=JSON.parse(fs.readFileSync(0,'utf8'));"
            "process.stdout.write(JSON.stringify(texts.map(t=>Array.from(seg.segment(t),s=>s.segment))));"
        )
        try:
            kwargs: dict = {
                "input": json.dumps(missing, ensure_ascii=False),
                "text": True,
                "capture_output": True,
                "encoding": "utf-8",
                "timeout": 15,
            }
            if os.name == "nt":
                kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
            proc = subprocess.run([js_runtime, "-e", js], **kwargs)
            if proc.returncode == 0 and proc.stdout:
                parsed = json.loads(proc.stdout)
                if isinstance(parsed, list) and len(parsed) == len(missing):
                    for t, toks in zip(missing, parsed):
                        _WORD_TOKEN_CACHE[t] = _merge_thai_tokens(toks)
                    return
        except Exception:
            pass

    for t in missing:
        _WORD_TOKEN_CACHE[t] = split_thai_clusters(t)


def tokenize_thai_words(text: str) -> List[str]:
    if not text:
        return []
    if text not in _WORD_TOKEN_CACHE:
        batch_tokenize_thai([text])
    return _WORD_TOKEN_CACHE.get(text) or split_thai_clusters(text)


def wrap_text(
    text: str,
    font: ImageFont.FreeTypeFont,
    max_width: int,
    qfont: Optional["QFont"] = None,
) -> List[str]:
    if not text:
        return [""]
    lines: List[str] = []
    for para in text.split("\n"):
        if not para:
            lines.append("")
            continue
        tokens = tokenize_thai_words(para)
        current = ""
        for tok in tokens:
            if not current and tok.isspace():
                continue
            candidate = current + tok
            if measure_text_width(candidate, font, qfont) <= max_width:
                current = candidate
                continue
            if current:
                lines.append(current.rstrip())
                current = ""
            if tok.isspace():
                continue
            if measure_text_width(tok, font, qfont) <= max_width:
                current = tok.lstrip()
            else:
                # Single word wider than max_width: fall back to cluster wrapping
                for cl in split_thai_clusters(tok):
                    cand_cl = current + cl
                    if measure_text_width(cand_cl, font, qfont) <= max_width or not current:
                        current = cand_cl
                    else:
                        lines.append(current.rstrip())
                        current = cl.lstrip()
        if current:
            lines.append(current.rstrip())
    return lines or [""]


# ---------------------------------------------------------------------------
# Theme palette extraction (matching dhamma-player)
# ---------------------------------------------------------------------------

def extract_theme_from_photo(photo_path: Path) -> dict:
    img = Image.open(photo_path).convert("RGB").resize((64, 64))
    arr = np.asarray(img, dtype=np.float32) / 255.0
    mean_rgb = arr[12:52, 12:52].mean(axis=(0, 1))
    h, s, _ = colorsys.rgb_to_hsv(float(mean_rgb[0]), float(mean_rgb[1]), float(mean_rgb[2]))
    if s < 0.12:
        h = 28 / 360.0
        s = 0.72
    else:
        s = min(max(s * 1.15, 0.55), 0.90)

    def hsv255(hh: float, ss: float, vv: float) -> Tuple[int, int, int]:
        r, g, b = colorsys.hsv_to_rgb(hh % 1.0, min(1.0, max(0.0, ss)), min(1.0, max(0.0, vv)))
        return (int(r * 255), int(g * 255), int(b * 255))

    return {
        "label": "auto",
        "base": hsv255(h, s * 0.9, 0.16),
        "orbs": [
            hsv255(h, s, 0.88),
            hsv255(h - 0.02, s * 0.95, 0.70),
            hsv255(h + 0.02, s * 0.85, 0.95),
            hsv255(h, s, 0.08),
            hsv255(h - 0.01, s * 0.9, 0.52),
            hsv255(h, s, 0.05),
        ],
    }


def generate_procedural_palette(step_idx: int, seed_h: float, rng: random.Random) -> dict:
    """Generate an unlimited harmonious 6-orb palette, including soft warm-white / cream tones."""
    def hsv255(hh: float, ss: float, vv: float) -> Tuple[int, int, int]:
        r, g, b = colorsys.hsv_to_rgb(hh % 1.0, min(1.0, max(0.0, ss)), min(1.0, max(0.0, vv)))
        return (int(r * 255), int(g * 255), int(b * 255))

    # Every 4th palette introduces a soft warm-white / creamy pearl neutral
    if step_idx % 4 == 2:
        h = rng.choice([0.09, 0.11, 0.56, 0.78]) + rng.uniform(-0.03, 0.03)
        s = rng.uniform(0.08, 0.18)
        return {
            "base": hsv255(h, s, rng.uniform(0.30, 0.36)),
            "orbs": [
                hsv255(h, s * 0.9, rng.uniform(0.68, 0.76)),
                hsv255(h - 0.02, s * 1.1, rng.uniform(0.54, 0.62)),
                hsv255(h + 0.02, s * 0.7, rng.uniform(0.76, 0.84)),
                hsv255(h, s * 1.1, 0.18),
                hsv255(h - 0.01, s, 0.44),
                hsv255(h, s * 1.2, 0.14),
            ],
        }

    h = (seed_h + step_idx * 0.61803398875 + rng.uniform(-0.04, 0.04)) % 1.0
    s = rng.uniform(0.48, 0.86)
    return {
        "base": hsv255(h, s * 0.9, rng.uniform(0.09, 0.16)),
        "orbs": [
            hsv255(h, s, rng.uniform(0.76, 0.90)),
            hsv255(h - 0.03, min(0.95, s * 1.05), rng.uniform(0.52, 0.68)),
            hsv255(h + 0.03, s * 0.85, rng.uniform(0.84, 0.96)),
            hsv255(h, s, 0.07),
            hsv255(h - 0.015, s * 0.9, rng.uniform(0.42, 0.56)),
            hsv255(h, s, 0.05),
        ],
    }


def resolve_theme(theme_name: str, photo_path: Path) -> dict:
    parts = [p.strip() for p in theme_name.split(",") if p.strip()]
    if "procedural" in parts or "unlimited" in parts or parts == ["auto"]:
        rng = random.Random()
        seed_h = rng.random()
        palettes = [generate_procedural_palette(i, seed_h, rng) for i in range(64)]
        return {"label": "procedural (unlimited + warm white)", "cycle_palettes": palettes}
    if len(parts) > 1:
        keys = [p for p in parts if p in THEMES]
        if keys:
            random.shuffle(keys)
            return {"label": f"cycle ({len(keys)} themes, shuffled)", "cycle_keys": keys}
    single = parts[0] if parts else "amber"
    if single == "auto":
        return extract_theme_from_photo(photo_path)
    if single == "random":
        key = random.choice(list(THEMES.keys()))
        print(f"Random theme selected: {key} ({THEMES[key]['label']})")
        return THEMES[key]
    if single == "cycle":
        keys = list(THEMES.keys())
        random.shuffle(keys)
        return {"label": "cycle (all 14 themes, shuffled)", "cycle_keys": keys}
    if single in THEMES:
        return THEMES[single]
    return THEMES["amber"]


def build_theme_cycle_starts(theme: dict, duration: float) -> List[float]:
    cycle_count = len(theme.get("cycle_palettes") or theme.get("cycle_keys") or [])
    if cycle_count < 2:
        return []

    starts = [0.0]
    while starts[-1] <= duration:
        interval = random.uniform(
            RANDOM_THEME_INTERVAL_MIN_SECS,
            RANDOM_THEME_INTERVAL_MAX_SECS,
        )
        starts.append(starts[-1] + interval)
    return starts


def order_transition_layouts(
    layouts: List[str],
    rng: Optional[random.Random] = None,
) -> List[str]:
    ordered = list(layouts)
    if RANDOMIZE_TRANSITION_LAYOUTS and len(ordered) > 1:
        (rng or random).shuffle(ordered)
    return ordered


def transition_motion_shift(
    alpha: float,
    motion_offset: Tuple[float, float],
) -> Tuple[int, int]:
    envelope = 4.0 * alpha * (1.0 - alpha)
    return (
        int(round(motion_offset[0] * envelope)),
        int(round(motion_offset[1] * envelope)),
    )


def random_transition_motion(width: int, height: int) -> Tuple[float, float]:
    if not RANDOMIZE_TRANSITION_MOTION:
        return (0.0, 0.0)
    return (
        random.uniform(-width * 0.025, width * 0.025),
        random.uniform(-height * 0.025, height * 0.025),
    )


def order_photos_for_video(
    photos: List[Path],
    rng: Optional[random.Random] = None,
) -> List[Path]:
    ordered = list(photos)
    if RANDOMIZE_PHOTO_SEQUENCE and len(ordered) > 1:
        rest = ordered[1:]
        (rng or random).shuffle(rest)
        ordered = [ordered[0], *rest]
    return ordered


def _cycle_blend(frac: float) -> float:
    blend = 0.0 if frac < 0.75 else (frac - 0.75) / 0.25
    return blend * blend * (3.0 - 2.0 * blend)


def _theme_cycle_indices(
    theme: dict,
    t: float,
    cycle_secs: float,
    item_count: int,
) -> Tuple[int, int, float]:
    starts = theme.get("cycle_starts")
    if starts:
        idx = min(bisect_right(starts, t) - 1, len(starts) - 2)
        segment_start = starts[idx]
        segment_end = starts[idx + 1]
        frac = (t - segment_start) / (segment_end - segment_start)
    else:
        period = max(5.0, cycle_secs)
        pos = (t / period) % item_count
        idx = int(pos)
        frac = pos - idx

    blend = _cycle_blend(frac)
    return idx % item_count, (idx + 1) % item_count, blend


def theme_at_time(theme: dict, t: float, cycle_secs: float) -> Tuple[np.ndarray, List[np.ndarray]]:
    """Return (base_rgb, orbs_rgb_list) at time t; smoothly interpolates when cycle_keys or cycle_palettes is set."""
    palettes = theme.get("cycle_palettes")
    if palettes:
        idx0, idx1, blend = _theme_cycle_indices(theme, t, cycle_secs, len(palettes))
        t0, t1 = palettes[idx0], palettes[idx1]
        base = np.array(t0["base"], dtype=np.float32) * (1.0 - blend) + np.array(t1["base"], dtype=np.float32) * blend
        orbs = [
            np.array(t0["orbs"][i], dtype=np.float32) * (1.0 - blend) + np.array(t1["orbs"][i], dtype=np.float32) * blend
            for i in range(6)
        ]
        return base, orbs

    keys = theme.get("cycle_keys")
    if not keys:
        return (
            np.array(theme["base"], dtype=np.float32),
            [np.array(c, dtype=np.float32) for c in theme["orbs"]],
        )
    if len(keys) == 1:
        t_only = THEMES[keys[0]]
        return (
            np.array(t_only["base"], dtype=np.float32),
            [np.array(c, dtype=np.float32) for c in t_only["orbs"]],
        )
    idx0, idx1, blend = _theme_cycle_indices(theme, t, cycle_secs, len(keys))
    t0, t1 = THEMES[keys[idx0]], THEMES[keys[idx1]]
    base = np.array(t0["base"], dtype=np.float32) * (1.0 - blend) + np.array(t1["base"], dtype=np.float32) * blend
    orbs = [
        np.array(t0["orbs"][i], dtype=np.float32) * (1.0 - blend) + np.array(t1["orbs"][i], dtype=np.float32) * blend
        for i in range(6)
    ]
    return base, orbs


# ---------------------------------------------------------------------------
# Moving Fluid Orbs Backdrop + Portrait Luminosity Mask
# ---------------------------------------------------------------------------

def make_rounded_card(photo_path: Path, size: int, radius: int = 24) -> Image.Image:
    """Crop/resize photo to a square rounded-corner card, preserving PNG alpha if present."""
    img = Image.open(photo_path).convert("RGBA")
    w, h = img.size
    side = min(w, h)
    left = (w - side) // 2
    top = (h - side) // 4 if h > w else (h - side) // 2  # favor portrait face
    img = img.crop((left, top, left + side, top + side)).resize((size, size), Image.Resampling.LANCZOS)

    orig_alpha = img.getchannel("A")
    has_transparency = orig_alpha.getextrema()[0] < 250

    mask = Image.new("L", (size, size), 0)
    mdraw = ImageDraw.Draw(mask)
    mdraw.rounded_rectangle((0, 0, size, size), radius=radius, fill=255)
    # Combine original PNG alpha with rounded-corner mask so transparent PNGs stay transparent
    combined_alpha = Image.fromarray(
        ((np.asarray(orig_alpha, dtype=np.float32) * np.asarray(mask, dtype=np.float32)) / 255.0).astype(np.uint8),
        mode="L",
    )
    img.putalpha(combined_alpha)

    # Subtle drop shadow: follow PNG silhouette when transparent, rounded rect when opaque
    pad = 24
    shadow = Image.new("RGBA", (size + pad * 2, size + pad * 2), (0, 0, 0, 0))
    if has_transparency:
        sil_alpha = combined_alpha.point(lambda a: int(a * 0.42))
        sil = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        sil.putalpha(sil_alpha)
        shadow.alpha_composite(sil, dest=(pad, pad + 6))
    else:
        sdraw = ImageDraw.Draw(shadow)
        sdraw.rounded_rectangle((pad, pad + 6, pad + size, pad + 6 + size), radius=radius, fill=(0, 0, 0, 110))
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=14))
    shadow.alpha_composite(img, dest=(pad, pad))
    return shadow


_SHARED_GRID_CACHE: Dict[Tuple[int, int, int, int], Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]] = {}
_SHARED_GPU_GRID_CACHE: Dict[Tuple[int, int, int, int], Tuple] = {}
_GAUSSIAN_KERNEL_CACHE: Dict[float, Tuple] = {}


def _get_shared_grids(width: int, height: int, lw: int, lh: int):
    key = (width, height, lw, lh)
    cached = _SHARED_GRID_CACHE.get(key)
    if cached is not None:
        return cached
    yy, xx = np.mgrid[0:lh, 0:lw].astype(np.float32)
    dist = np.sqrt(((xx - lw * 0.5) / (lw * 0.5)) ** 2 + ((yy - lh * 0.45) / (lh * 0.5)) ** 2)
    vig_alpha = np.clip(0.04 + 0.48 * np.clip(dist, 0.0, 1.0), 0.04, 0.52)
    vig_mul = (1.0 - vig_alpha)[..., None].astype(np.float32)
    rng = np.random.default_rng(42)
    grain = rng.normal(0.0, 4.0, size=(height, width, 1)).astype(np.int16)
    _SHARED_GRID_CACHE[key] = (yy, xx, vig_mul, grain)
    return _SHARED_GRID_CACHE[key]


def _get_shared_gpu_grids(width: int, height: int, lw: int, lh: int):
    key = (width, height, lw, lh)
    cached = _SHARED_GPU_GRID_CACHE.get(key)
    if cached is not None:
        return cached
    yy, xx, vig_mul, grain = _get_shared_grids(width, height, lw, lh)
    dev = torch.device("cuda")
    res = (
        torch.from_numpy(xx).to(dev),
        torch.from_numpy(yy).to(dev),
        torch.from_numpy(vig_mul).to(dev),
        torch.from_numpy(grain.astype(np.float32)).to(dev),
    )
    _SHARED_GPU_GRID_CACHE[key] = res
    return res


def _gpu_gaussian_blur_nchw(nchw, radius: float):
    """Separable 2D Gaussian blur on CUDA NCHW (1, 4, H, W) tensor matching Pillow sigma=radius."""
    if radius <= 0.05:
        return nchw
    dev = nchw.device
    key = round(float(radius), 3)
    cached = _GAUSSIAN_KERNEL_CACHE.get(key)
    if cached is None:
        sigma = float(radius)
        k_rad = max(1, int(math.ceil(sigma * 3.0)))
        xs = torch.arange(-k_rad, k_rad + 1, device=dev, dtype=torch.float32)
        k1d = torch.exp(-0.5 * (xs / sigma) ** 2)
        k1d = k1d / k1d.sum()
        kh = k1d.view(1, 1, 1, -1).expand(4, 1, 1, -1).contiguous()
        kv = k1d.view(1, 1, -1, 1).expand(4, 1, -1, 1).contiguous()
        cached = (kh, kv, k_rad)
        _GAUSSIAN_KERNEL_CACHE[key] = cached
    kh, kv, k_rad = cached
    x = F.conv2d(nchw, kh, padding=(0, k_rad), groups=4)
    return F.conv2d(x, kv, padding=(k_rad, 0), groups=4)


class AnimatedBackdrop:
    """
    Renders dhamma-player's moving 6-orb fluid canvas + ambient diffusion + film grain
    + either dissolved-edge luminosity portrait ('blend') or Spicy-Lyrics rounded card.
    """

    def __init__(
        self,
        width: int,
        height: int,
        photo_path: Path,
        mode: str,
        theme: dict,
        layout: str = "blend",
        title: str = "",
        speaker: str = "",
        font_path: str = "",
        portrait_opacity: Optional[float] = None,
    ):
        self.width = width
        self.height = height
        self.theme = theme
        self.layout = layout

        # Low-res grid (1/8 resolution) for ultra-fast smooth fluid orbs (~2ms/frame)
        self.lw = max(120, width // 8)
        self.lh = max(120, height // 8)
        self.max_dim = max(self.lw, self.lh)
        self.yy, self.xx, self.vig_mul, self.grain = _get_shared_grids(
            width, height, self.lw, self.lh
        )

        # Card overlay (for card-left, card-right, mini-top, card-top)
        self.card_overlay: Optional[Image.Image] = None
        self.card_img: Optional[Image.Image] = None
        self.card_pad: int = 24
        self.text_overlay: Optional[Image.Image] = None
        self.text_anchor: Tuple[int, int] = (0, 0)
        self.photo_rect: Tuple[int, int, int, int] = (0, 0, width, height)
        self.card_pos: Tuple[int, int] = (0, 0)

        if layout == "blend":
            portrait_rgba = Image.open(photo_path).convert("RGBA")
            portrait = ImageEnhance.Contrast(portrait_rgba.convert("RGB")).enhance(1.10)
            portrait_a = portrait_rgba.getchannel("A")
            if mode == "long":
                target_h = int(height * 0.94)
                scale = target_h / portrait.height
                target_w = int(portrait.width * scale)
                max_w = int(width * 0.48)
                if target_w > max_w:
                    scale = max_w / portrait.width
                    target_w = max_w
                    target_h = int(portrait.height * scale)
                self.px = int(width * 0.24 - target_w / 2)
                self.py = int(height * 0.50 - target_h / 2)
                opacity = portrait_opacity if portrait_opacity is not None else 0.85
            elif mode == "vertical":
                target_h = int(height * 0.42)
                scale = target_h / portrait.height
                target_w = int(portrait.width * scale)
                max_w = int(width * 0.90)
                if target_w > max_w:
                    scale = max_w / portrait.width
                    target_w = max_w
                    target_h = int(portrait.height * scale)
                self.px = int(width * 0.50 - target_w / 2)
                self.py = int(height * 0.03)
                opacity = portrait_opacity if portrait_opacity is not None else 0.82
            else:
                target_h = int(height * 0.56)
                scale = target_h / portrait.height
                target_w = int(portrait.width * scale)
                max_w = int(width * 0.90)
                if target_w > max_w:
                    scale = max_w / portrait.width
                    target_w = max_w
                    target_h = int(portrait.height * scale)
                self.px = int(width * 0.50 - target_w / 2)
                self.py = int(height * 0.01)
                opacity = portrait_opacity if portrait_opacity is not None else 0.82

            portrait = portrait.resize((target_w, target_h), Image.Resampling.LANCZOS)
            portrait_a = portrait_a.resize((target_w, target_h), Image.Resampling.LANCZOS)
            self.pw, self.ph = target_w, target_h
            self.photo_rect = (self.px, self.py, self.pw, self.ph)
            self.text_anchor = (self.px + self.pw // 2, self.py + self.ph // 2)

            pyy, pxx = np.mgrid[0:target_h, 0:target_w].astype(np.float32)
            nx = (pxx - target_w * 0.5) / (target_w * 0.46)
            ny = (pyy - target_h * 0.46) / (target_h * 0.46)
            r = np.sqrt(nx ** 2 + ny ** 2)
            t_edge = np.clip((0.96 - r) / 0.82, 0.0, 1.0)
            alpha = (t_edge * t_edge * (3.0 - 2.0 * t_edge)) ** 1.5
            png_a = np.asarray(portrait_a, dtype=np.float32) / 255.0
            self.p_alpha = (alpha * png_a * opacity)[..., None].astype(np.float32)

            p_arr = np.asarray(portrait, dtype=np.float32)
            self.p_luma = (0.299 * p_arr[..., 0] + 0.587 * p_arr[..., 1] + 0.114 * p_arr[..., 2])[..., None]
        else:
            # Build static RGBA overlay containing rounded photo card + title + speaker
            overlay = Image.new("RGBA", (width, height), (0, 0, 0, 0))
            text_overlay = Image.new("RGBA", (width, height), (0, 0, 0, 0))
            t_px = 34 if mode == "long" else 30
            s_px = max(18, int(round(t_px * 0.70)))
            t_font = ImageFont.truetype(font_path, t_px)
            s_font = ImageFont.truetype(font_path, s_px)
            t_qfont = make_qt_font(font_path, t_px)
            s_qfont = make_qt_font(font_path, s_px)
            t_step = int(round(t_px * 1.38))
            s_step = int(round(s_px * 1.38))

            def _render_meta_text(tx: int, ty: int, max_w: int, center: Optional[int] = None) -> None:
                cur_y = ty
                if title:
                    t_lines = wrap_text(title, t_font, max_w, qfont=t_qfont)
                    t_img = draw_lines_rgba(
                        width, height, t_lines, tx, cur_y, t_step,
                        font_path, t_px, (255, 255, 255, 245), center_x=center,
                    )
                    text_overlay.alpha_composite(t_img)
                    cur_y += len(t_lines) * t_step + 10
                if speaker:
                    s_lines = wrap_text(speaker, s_font, max_w, qfont=s_qfont)
                    s_img = draw_lines_rgba(
                        width, height, s_lines, tx, cur_y, s_step,
                        font_path, s_px, (255, 255, 255, 175), center_x=center,
                    )
                    text_overlay.alpha_composite(s_img)

            if layout == "intro-card":
                # Centered large card + big title below (for pre-speech intro -> morph into content)
                if mode == "long":
                    card_size = int(height * 0.52)
                    cx = (width - card_size) // 2
                    cy = int(height * 0.09)
                    max_w = int(width * 0.90)
                    intro_t_px = 120
                    min_t_px = 56
                elif mode == "vertical":
                    card_size = int(width * 0.68)
                    cx = (width - card_size) // 2
                    cy = int(height * 0.16)
                    max_w = int(width * 0.92)
                    intro_t_px = 104
                    min_t_px = 52
                else:  # short (1:1)
                    card_size = int(height * 0.52)
                    cx = (width - card_size) // 2
                    cy = int(height * 0.07)
                    max_w = int(width * 0.92)
                    intro_t_px = 96
                    min_t_px = 48

                card_img = make_rounded_card(photo_path, card_size, radius=26)
                pad = 24
                overlay.alpha_composite(card_img, dest=(cx - pad, cy - pad))

                center_x = width // 2
                ty = cy + card_size + (44 if mode == "long" else 68 if mode == "vertical" else 48)
                self.text_anchor = (center_x, ty)
                avail_h = max(120, height - ty - 36)

                chosen_px = intro_t_px
                if title:
                    chosen_lines: List[str] = [title]
                    while chosen_px >= min_t_px:
                        it_font = ImageFont.truetype(font_path, chosen_px)
                        it_qfont = make_qt_font(font_path, chosen_px)
                        lines = wrap_text(title, it_font, max_w, qfont=it_qfont)
                        # Thai below-base vowels (ุ, ู) + above tone marks need ~1.38x line height
                        step = int(round(chosen_px * 1.38))
                        if len(lines) * step <= avail_h and len(lines) <= 3:
                            chosen_lines = lines
                            break
                        chosen_px -= 6
                    step = int(round(chosen_px * 1.38))
                    t_img = draw_lines_rgba(
                        width, height, chosen_lines, (width - max_w) // 2, ty, step,
                        font_path, chosen_px, (255, 255, 255, 250), center_x=center_x,
                    )
                    text_overlay.alpha_composite(t_img)
                    ty += len(chosen_lines) * step + 32

                intro_s_px = max(20, int(round(chosen_px * 0.70)))
                intro_s_step = int(round(intro_s_px * 1.38))
                if speaker and ty + intro_s_step < height - 16:
                    is_font = ImageFont.truetype(font_path, intro_s_px)
                    is_qfont = make_qt_font(font_path, intro_s_px)
                    s_lines = wrap_text(speaker, is_font, max_w, qfont=is_qfont)
                    s_img = draw_lines_rgba(
                        width, height, s_lines, (width - max_w) // 2, ty, intro_s_step,
                        font_path, intro_s_px, (255, 255, 255, 185), center_x=center_x,
                    )
                    text_overlay.alpha_composite(s_img)
            elif layout in ("card-left", "card-right"):
                card_size = int(height * 0.52)
                card_img = make_rounded_card(photo_path, card_size, radius=22)
                pad = 24
                cx = int(width * 0.23 - card_size / 2) if layout == "card-left" else int(width * 0.77 - card_size / 2)
                cy = int(height * 0.42 - card_size / 2)
                overlay.alpha_composite(card_img, dest=(cx - pad, cy - pad))

                # Centered title & speaker under card (word-wrapped within left/right column)
                center_x = cx + card_size // 2
                ty = cy + card_size + 26
                self.text_anchor = (center_x, ty)
                max_w = int(width * 0.38)
                _render_meta_text(center_x - max_w // 2, ty, max_w, center=center_x)
            elif layout == "mini-top":
                card_size = 152 if mode == "long" else 132
                card_img = make_rounded_card(photo_path, card_size, radius=18 if mode == "long" else 16)
                pad = 24
                cx = int(width * 0.06) if mode == "long" else 54
                cy = 52 if mode == "long" else 48
                overlay.alpha_composite(card_img, dest=(cx - pad, cy - pad))
                tx = cx + card_size + (32 if mode == "long" else 28)
                ty = cy + (26 if mode == "long" else 16)
                self.text_anchor = (tx, ty)
                max_w = max(200, (int(width * 0.94) if mode == "long" else width - 48) - tx)
                _render_meta_text(tx, ty, max_w)
            elif layout == "card-top":
                if mode == "vertical":
                    card_size = 520
                    card_img = make_rounded_card(photo_path, card_size, radius=24)
                    pad = 24
                    cx = (width - card_size) // 2
                    cy = int(height * 0.05)
                    overlay.alpha_composite(card_img, dest=(cx - pad, cy - pad))
                    center_x = width // 2
                    ty = cy + card_size + 24
                    self.text_anchor = (center_x, ty)
                    max_w = int(width * 0.88)
                    _render_meta_text(center_x - max_w // 2, ty, max_w, center=center_x)
                else:
                    card_size = 380 if mode == "long" else 420
                    card_img = make_rounded_card(photo_path, card_size, radius=22)
                    pad = 24
                    cx = int(width * 0.06) if mode == "long" else 54
                    cy = 44 if mode == "long" else 48
                    overlay.alpha_composite(card_img, dest=(cx - pad, cy - pad))
                    tx = cx + card_size + (40 if mode == "long" else 36)
                    max_w = max(200, (int(width * 0.94) if mode == "long" else width - 48) - tx)
                    t_lines = wrap_text(title, t_font, max_w, qfont=t_qfont) if title else []
                    s_lines = wrap_text(speaker, s_font, max_w, qfont=s_qfont) if speaker else []
                    total_h = len(t_lines) * t_step + (10 + len(s_lines) * s_step if s_lines else 0)
                    ty = max(cy + 12, cy + card_size - total_h - 12)
                    self.text_anchor = (tx, ty)
                    _render_meta_text(tx, ty, max_w)

            if layout != "none":
                overlay.alpha_composite(text_overlay)
                self.card_img = card_img
                self.card_pad = pad
                self.text_overlay = text_overlay
                self.photo_rect = (cx, cy, card_size, card_size)

            self.card_overlay = overlay
            ov_arr = np.asarray(overlay, dtype=np.float32)
            nz_y, nz_x = np.where(ov_arr[..., 3] > 0.5)
            if len(nz_y) > 0:
                y1, y2 = int(nz_y.min()), int(nz_y.max()) + 1
                x1, x2 = int(nz_x.min()), int(nz_x.max()) + 1
                self.card_bbox: Optional[Tuple[int, int, int, int]] = (x1, y1, x2, y2)
                self.card_rgb = ov_arr[y1:y2, x1:x2, :3].copy()
                self.card_alpha = (ov_arr[y1:y2, x1:x2, 3:4] / 255.0).copy()
            else:
                self.card_bbox = None
                self.card_rgb = None
                self.card_alpha = None

        self.gpu_ready = False
        self._gpu_overlay_loaded = False
        self.p_luma_t = None
        self.p_alpha_t = None
        self.card_rgb_t = None
        self.card_alpha_t = None
        if HAS_CUDA_TORCH and torch is not None:
            try:
                self.xx_t, self.yy_t, self.vig_mul_t, self.grain_t = _get_shared_gpu_grids(
                    width, height, self.lw, self.lh
                )
                self.gpu_ready = True
            except Exception:
                self.gpu_ready = False

    def ensure_gpu_overlay(self) -> None:
        """Lazily upload this slot's portrait/card tensors to GPU only when active."""
        if self._gpu_overlay_loaded or not HAS_CUDA_TORCH or torch is None:
            return
        dev = torch.device("cuda")
        if self.layout == "blend":
            self.p_luma_t = torch.from_numpy(self.p_luma).to(dev)
            self.p_alpha_t = torch.from_numpy(self.p_alpha).to(dev)
        elif self.layout != "none" and self.card_bbox is not None and self.card_rgb is not None and self.card_alpha is not None:
            self.card_rgb_t = torch.from_numpy(self.card_rgb).to(dev)
            self.card_alpha_t = torch.from_numpy(self.card_alpha).to(dev)
        self._gpu_overlay_loaded = True

    def release_gpu_overlay(self) -> None:
        """Free this slot's portrait/card GPU tensors when switching to another slot."""
        self.p_luma_t = None
        self.p_alpha_t = None
        self.card_rgb_t = None
        self.card_alpha_t = None
        for attr in tuple(vars(self)):
            if attr.startswith("_gpu_trans_"):
                setattr(self, attr, None)
        self._gpu_overlay_loaded = False

    def render_bg_gpu(self, t: float, cycle_secs: float = 45.0, apply_overlay: bool = True):
        dev = torch.device("cuda")
        ft = t * 1.2
        base_np, orb_colors_np = theme_at_time(self.theme, t, cycle_secs)
        base_t = torch.from_numpy(base_np).to(dev)
        canvas = base_t.view(1, 1, 3).expand(self.lh, self.lw, 3).clone()

        for i, orb in enumerate(FLUID_ORBS_CONFIG):
            ox = (orb["cx"] + math.sin(ft * orb["sx"] + orb["phase"]) * orb["rx"]) * self.lw
            oy = (orb["cy"] + math.cos(ft * orb["sy"] + orb["phase"] * 1.3) * orb["ry"]) * self.lh
            breathe = 1.0 + 0.16 * math.sin(ft * 0.75 + orb["phase"])
            radius = max(1.0, orb["size"] * self.max_dim * breathe)

            d = torch.sqrt((self.xx_t - ox) ** 2 + (self.yy_t - oy) ** 2) / radius
            a = torch.where(
                d <= 0.55,
                orb["alpha"] * (1.0 - 0.55 * (d / 0.55)),
                torch.where(d < 1.0, orb["alpha"] * 0.45 * (1.0 - (d - 0.55) / 0.45), 0.0),
            ).unsqueeze(-1)
            orb_col = torch.from_numpy(orb_colors_np[i]).to(dev).view(1, 1, 3)
            if orb["isShadow"]:
                canvas = canvas * (1.0 - a) + orb_col * a
            else:
                src = orb_col * a
                canvas = 255.0 - (255.0 - canvas) * (255.0 - src) / 255.0

        canvas = (canvas * self.vig_mul_t).clamp(0.0, 255.0)
        # NCHW bilinear upscale to full resolution on GPU
        nchw = canvas.permute(2, 0, 1).unsqueeze(0)
        up = F.interpolate(nchw, size=(self.height, self.width), mode="bilinear", align_corners=False)
        out = (up.squeeze(0).permute(1, 2, 0) + self.grain_t).clamp(0.0, 255.0)

        if apply_overlay:
            self.ensure_gpu_overlay()
            if self.layout == "blend" and self.p_luma_t is not None and self.p_alpha_t is not None:
                y1, y2 = self.py, self.py + self.ph
                x1, x2 = self.px, self.px + self.pw
                bg_patch = out[y1:y2, x1:x2]
                bg_luma = (0.299 * bg_patch[..., 0:1] + 0.587 * bg_patch[..., 1:2] + 0.114 * bg_patch[..., 2:3])
                lum_patch = (bg_patch + (self.p_luma_t - bg_luma)).clamp(0.0, 255.0)
                out[y1:y2, x1:x2] = (bg_patch * (1.0 - self.p_alpha_t) + lum_patch * self.p_alpha_t).clamp(0.0, 255.0)
            elif self.card_bbox is not None and self.card_rgb_t is not None and self.card_alpha_t is not None:
                x1, y1, x2, y2 = self.card_bbox
                patch = out[y1:y2, x1:x2]
                out[y1:y2, x1:x2] = (patch * (1.0 - self.card_alpha_t) + self.card_rgb_t * self.card_alpha_t).clamp(0.0, 255.0)
        return out

    def render_bg_arr(self, t: float, cycle_secs: float = 45.0, apply_overlay: bool = True) -> np.ndarray:
        # Boost speed slightly like dhamma-player (playBoost = 1.2)
        ft = t * 1.2
        base, orb_colors = theme_at_time(self.theme, t, cycle_secs)
        canvas = np.broadcast_to(base, (self.lh, self.lw, 3)).copy()

        for i, orb in enumerate(FLUID_ORBS_CONFIG):
            ox = (orb["cx"] + math.sin(ft * orb["sx"] + orb["phase"]) * orb["rx"]) * self.lw
            oy = (orb["cy"] + math.cos(ft * orb["sy"] + orb["phase"] * 1.3) * orb["ry"]) * self.lh
            breathe = 1.0 + 0.16 * math.sin(ft * 0.75 + orb["phase"])
            radius = orb["size"] * self.max_dim * breathe

            d = np.sqrt((self.xx - ox) ** 2 + (self.yy - oy) ** 2) / max(1.0, radius)
            a = np.where(
                d <= 0.55,
                orb["alpha"] * (1.0 - 0.55 * (d / 0.55)),
                np.where(d < 1.0, orb["alpha"] * 0.45 * (1.0 - (d - 0.55) / 0.45), 0.0),
            )[..., None].astype(np.float32)

            orb_col = orb_colors[i][None, None, :]
            if orb["isShadow"]:
                canvas = canvas * (1.0 - a) + orb_col * a
            else:
                src = orb_col * a
                canvas = 255.0 - (255.0 - canvas) * (255.0 - src) / 255.0

        canvas = canvas * self.vig_mul
        small_img = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8), mode="RGB")
        full_img = small_img.resize((self.width, self.height), Image.Resampling.BILINEAR)
        arr = np.asarray(full_img, dtype=np.int16) + self.grain
        np.clip(arr, 0, 255, out=arr)
        out = arr.astype(np.uint8)

        if apply_overlay:
            if self.layout == "blend":
                y1, y2 = self.py, self.py + self.ph
                x1, x2 = self.px, self.px + self.pw
                bg_patch = out[y1:y2, x1:x2].astype(np.float32)
                bg_luma = (0.299 * bg_patch[..., 0] + 0.587 * bg_patch[..., 1] + 0.114 * bg_patch[..., 2])[..., None]
                lum_patch = np.clip(bg_patch + (self.p_luma - bg_luma), 0.0, 255.0)
                out[y1:y2, x1:x2] = np.clip(bg_patch * (1.0 - self.p_alpha) + lum_patch * self.p_alpha, 0, 255).astype(np.uint8)
            elif self.card_bbox is not None and self.card_rgb is not None and self.card_alpha is not None:
                x1, y1, x2, y2 = self.card_bbox
                patch = out[y1:y2, x1:x2].astype(np.float32)
                out[y1:y2, x1:x2] = np.clip(
                    patch * (1.0 - self.card_alpha) + self.card_rgb * self.card_alpha,
                    0,
                    255,
                ).astype(np.uint8)
        return out

    def render_bg(self, t: float, cycle_secs: float = 45.0, apply_overlay: bool = True) -> Image.Image:
        return Image.fromarray(self.render_bg_arr(t, cycle_secs, apply_overlay=apply_overlay), mode="RGB")


# ---------------------------------------------------------------------------
# Lyrics layouts & karaoke sweep compositor
# ---------------------------------------------------------------------------

@dataclass
class RenderedCueLayout:
    cue: Cue
    lines: List[str]
    y_center: float
    height: int
    sprite_np: dict
    active_rgb: np.ndarray
    active_alpha: np.ndarray
    active_x_min: int
    active_x_max: int
    sprite_gpu: Optional[dict] = None
    active_rgb_t: object = None
    active_alpha_t: object = None
    line_bands: Optional[List[Tuple[int, int, int, int, float, float]]] = None
    sprite_height: int = 0
    active_height: int = 0
    font_path: str = ""
    font_size: int = 0
    pane_width: int = 0
    line_spacing: int = 0
    active_opacity: float = 0.72
    active_color: Tuple[int, int, int] = (255, 255, 255)
    inactive_color: Tuple[int, int, int] = (96, 94, 96)
    lazy_cpu: bool = False


_CPU_LAYOUT_ASSET_CACHE = OrderedDict()
_CPU_LAYOUT_ASSET_CACHE_BYTES = 0
_CPU_LAYOUT_ASSET_CACHE_LIMIT = 128 * 1024 * 1024
_GPU_LAYOUT_ASSET_CACHE = OrderedDict()
_GPU_LAYOUT_ASSET_CACHE_BYTES = 0
_GPU_LAYOUT_ASSET_CACHE_LIMIT = 512 * 1024 * 1024


SCRIPT_DIR = Path(__file__).resolve().parent


def parse_hex_rgb(hex_str: str, fallback: Tuple[int, int, int]) -> Tuple[int, int, int]:
    s = hex_str.strip().lstrip("#")
    if len(s) == 6:
        try:
            return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))
        except ValueError:
            pass
    return fallback


def find_thai_font(custom_font: Optional[str], font_family: str = "sarabun") -> str:
    if custom_font and Path(custom_font).exists():
        return custom_font
    if font_family == "ibm-plex":
        candidates = [
            SCRIPT_DIR / "fonts" / "IBMPlexSansThai-Medium.ttf",
            SCRIPT_DIR / "fonts" / "IBMPlexSansThai-SemiBold.ttf",
            SCRIPT_DIR / "fonts" / "Sarabun-Medium.ttf",
            SCRIPT_DIR / "fonts" / "Sarabun-SemiBold.ttf",
        ]
    else:
        candidates = [
            SCRIPT_DIR / "fonts" / "Sarabun-Medium.ttf",
            SCRIPT_DIR / "fonts" / "Sarabun-SemiBold.ttf",
            SCRIPT_DIR / "fonts" / "IBMPlexSansThai-Medium.ttf",
            SCRIPT_DIR / "fonts" / "IBMPlexSansThai-SemiBold.ttf",
        ]
    candidates.extend([
        Path(r"C:\Windows\Fonts\LeelaUIb.ttf"),
        Path(r"C:\Windows\Fonts\LeelawUI.ttf"),
    ])
    for c in candidates:
        if c.exists():
            return str(c)
    raise FileNotFoundError("No Thai font found. Pass --font path/to/font.ttf")


def build_cue_layouts(
    cues: List[Cue],
    font_path: str,
    font_size: int,
    pane_width: int,
    line_spacing: int,
    cue_gap: int,
    active_rgb: Tuple[int, int, int] = (255, 255, 255),
    active_opacity: float = 0.72,
    inactive_rgb: Tuple[int, int, int] = (96, 94, 96),
    use_gpu: bool = True,
    lazy_cpu: bool = False,
) -> List[RenderedCueLayout]:
    font = ImageFont.truetype(font_path, font_size)
    qfont = make_qt_font(font_path, font_size)
    active_px = int(round(font_size * 1.045))
    active_font = ImageFont.truetype(font_path, active_px)
    active_qfont = make_qt_font(font_path, active_px)
    layouts: List[RenderedCueLayout] = []
    cur_y = 0.0

    blur_levels = [1.3, 1.7, 2.2, 2.7, 3.2]
    pad = 28

    batch_tokenize_thai([p for c in cues for p in c.text.split("\n") if p])

    for cue in cues:
        wrapped = wrap_text(cue.text, active_font, max(120, pane_width - pad * 2 - 28), qfont=active_qfont)
        line_h = int(font_size * 1.32)
        block_h = len(wrapped) * line_h + max(0, len(wrapped) - 1) * line_spacing
        sprite_h = block_h + pad * 2

        # Inactive lines: smoky dark gray with stronger blur
        base_sprite = draw_lines_rgba(
            pane_width,
            sprite_h,
            wrapped,
            pad,
            pad,
            line_h + line_spacing,
            font_path,
            font_size,
            (inactive_rgb[0], inactive_rgb[1], inactive_rgb[2], 225),
        )

        # Active sprite (scaled 1.045x, dreamy translucent glow + 1.3px blur)
        a_line_h = int(font_size * 1.045 * 1.32)
        a_block_h = len(wrapped) * a_line_h + max(0, len(wrapped) - 1) * line_spacing
        raw_active = draw_lines_rgba(
            pane_width,
            a_block_h + pad * 2,
            wrapped,
            pad,
            pad,
            a_line_h + line_spacing,
            font_path,
            active_px,
            (active_rgb[0], active_rgb[1], active_rgb[2], 255),
        )

        sprite_np = {}
        sprite_gpu = None
        act_rgb_t = None
        act_alp_t = None
        if not lazy_cpu and use_gpu and HAS_CUDA_TORCH and torch is not None:
            try:
                dev = torch.device("cuda")
                base_nchw = (
                    torch.from_numpy(np.asarray(base_sprite, dtype=np.float32))
                    .to(dev)
                    .permute(2, 0, 1)
                    .unsqueeze(0)
                )
                sprite_gpu = {}
                for bl in blur_levels:
                    bl_hwc = _gpu_gaussian_blur_nchw(base_nchw, bl).squeeze(0).permute(1, 2, 0)
                    sprite_gpu[bl] = (
                        bl_hwc[..., :3].contiguous(),
                        (bl_hwc[..., 3:4] / 255.0).clamp(0.0, 1.0).contiguous(),
                    )

                raw_nchw = (
                    torch.from_numpy(np.asarray(raw_active, dtype=np.float32))
                    .to(dev)
                    .permute(2, 0, 1)
                    .unsqueeze(0)
                )
                glow_hwc = _gpu_gaussian_blur_nchw(raw_nchw, 10.0).squeeze(0).permute(1, 2, 0)
                g_rgb = glow_hwc[..., :3]
                g_alp = (glow_hwc[..., 3:4] / 255.0 * 0.38).clamp(0.0, 1.0)

                soft_hwc = _gpu_gaussian_blur_nchw(raw_nchw, 1.3).squeeze(0).permute(1, 2, 0)
                s_rgb = soft_hwc[..., :3]
                s_alp = (soft_hwc[..., 3:4] / 255.0 * active_opacity).clamp(0.0, 1.0)

                # Porter-Duff "soft over glow" directly on GPU
                out_alp = (s_alp + g_alp * (1.0 - s_alp)).clamp(0.0, 1.0)
                denom = out_alp.clamp(min=1e-6)
                out_rgb = ((s_rgb * s_alp + g_rgb * g_alp * (1.0 - s_alp)) / denom).clamp(0.0, 255.0)
                act_rgb_t = out_rgb.contiguous()
                act_alp_t = out_alp.contiguous()

                nz_cols = torch.where(act_alp_t[..., 0].max(dim=0).values > (10.0 / 255.0))[0]
                x_min = int(nz_cols[0].item()) if nz_cols.numel() > 0 else 0
                x_max = int(nz_cols[-1].item()) if nz_cols.numel() > 0 else 0

                act_rgb = np.empty((0, 0, 3), dtype=np.float32)
                act_alp = np.empty((0, 0, 1), dtype=np.float32)
            except Exception:
                sprite_gpu = None

        if lazy_cpu:
            act_arr = np.asarray(raw_active, dtype=np.uint8)
            col_has_text = np.where(act_arr[..., 3].max(axis=0) > 10)[0]
            x_min = int(col_has_text[0]) if len(col_has_text) > 0 else 0
            x_max = int(col_has_text[-1]) if len(col_has_text) > 0 else 0
            act_rgb = np.empty((0, 0, 3), dtype=np.uint8)
            act_alp = np.empty((0, 0, 1), dtype=np.uint8)
        elif sprite_gpu is None:
            # CPU Pillow fallback
            glow_layer = raw_active.filter(ImageFilter.GaussianBlur(radius=10.0))
            g_arr = np.asarray(glow_layer, dtype=np.float32).copy()
            g_arr[..., 3] *= 0.38
            glow_layer = Image.fromarray(g_arr.astype(np.uint8), mode="RGBA")

            soft_text = raw_active.filter(ImageFilter.GaussianBlur(radius=1.3))
            t_arr = np.asarray(soft_text, dtype=np.float32).copy()
            t_arr[..., 3] *= active_opacity
            soft_text = Image.fromarray(t_arr.astype(np.uint8), mode="RGBA")

            active_sprite = Image.alpha_composite(glow_layer, soft_text)
            if not lazy_cpu:
                for bl in blur_levels:
                    bl_img = base_sprite.filter(ImageFilter.GaussianBlur(radius=bl))
                    bl_arr = np.asarray(bl_img, dtype=np.uint8).copy()
                    sprite_np[bl] = (bl_arr[..., :3], bl_arr[..., 3:4])

            act_arr = np.asarray(active_sprite, dtype=np.uint8)
            col_has_text = np.where(act_arr[..., 3].max(axis=0) > 10)[0]
            x_min = int(col_has_text[0]) if len(col_has_text) > 0 else 0
            x_max = int(col_has_text[-1]) if len(col_has_text) > 0 else 0
            if lazy_cpu:
                act_rgb = np.empty((0, 0, 3), dtype=np.uint8)
                act_alp = np.empty((0, 0, 1), dtype=np.uint8)
            else:
                act_rgb = act_arr[..., :3].copy()
                act_alp = act_arr[..., 3:4].copy()

        y_center = cur_y + block_h / 2.0
        spr_total_h = a_block_h + pad * 2
        a_step = a_line_h + line_spacing
        line_weights = [max(1, len(ln.strip())) for ln in wrapped]
        total_w = float(sum(line_weights)) or 1.0
        line_bands: List[Tuple[int, int, int, int, float, float]] = []
        acc_w = 0.0
        for li, lw_val in enumerate(line_weights):
            ry0 = 0 if li == 0 else max(0, pad + li * a_step - line_spacing // 2)
            ry1 = spr_total_h if li == len(wrapped) - 1 else min(spr_total_h, pad + (li + 1) * a_step - line_spacing // 2)
            if act_rgb_t is not None:
                band_cols = torch.where(act_alp_t[ry0:ry1, :, 0].max(dim=0).values > (10.0 / 255.0))[0]
                bx0 = int(band_cols[0].item()) if band_cols.numel() > 0 else x_min
                bx1 = int(band_cols[-1].item()) if band_cols.numel() > 0 else x_max
            else:
                band_cols = np.where(act_arr[ry0:ry1, :, 3].max(axis=0) > 10)[0]
                bx0 = int(band_cols[0]) if len(band_cols) > 0 else x_min
                bx1 = int(band_cols[-1]) if len(band_cols) > 0 else x_max
            ws = acc_w / total_w
            acc_w += lw_val
            we = acc_w / total_w
            line_bands.append((ry0, ry1, bx0, bx1, ws, we))

        layouts.append(
            RenderedCueLayout(
                cue=cue,
                lines=wrapped,
                y_center=y_center,
                height=block_h,
                sprite_np=sprite_np,
                active_rgb=act_rgb,
                active_alpha=act_alp,
                active_x_min=x_min,
                active_x_max=x_max,
                sprite_gpu=sprite_gpu,
                active_rgb_t=act_rgb_t,
                active_alpha_t=act_alp_t,
                line_bands=line_bands,
                sprite_height=sprite_h,
                active_height=spr_total_h,
                font_path=font_path,
                font_size=font_size,
                pane_width=pane_width,
                line_spacing=line_spacing,
                active_opacity=active_opacity,
                active_color=active_rgb,
                inactive_color=inactive_rgb,
                lazy_cpu=lazy_cpu,
            )
        )
        cur_y += block_h + cue_gap

    return layouts


def _clear_cpu_layout_asset_cache() -> None:
    global _CPU_LAYOUT_ASSET_CACHE_BYTES
    _CPU_LAYOUT_ASSET_CACHE.clear()
    _CPU_LAYOUT_ASSET_CACHE_BYTES = 0


def _get_cpu_layout_assets(layout: RenderedCueLayout):
    global _CPU_LAYOUT_ASSET_CACHE_BYTES
    key = id(layout)
    cached = _CPU_LAYOUT_ASSET_CACHE.get(key)
    if cached is not None:
        _CPU_LAYOUT_ASSET_CACHE.move_to_end(key)
        return cached[1]

    pad = 28
    active_px = int(round(layout.font_size * 1.045))
    active_font = ImageFont.truetype(layout.font_path, active_px)
    line_height = int(layout.font_size * 1.32)
    active_line_height = int(layout.font_size * 1.045 * 1.32)
    base_sprite = draw_lines_rgba(
        layout.pane_width,
        layout.sprite_height,
        layout.lines,
        pad,
        pad,
        line_height + layout.line_spacing,
        layout.font_path,
        layout.font_size,
        (*layout.inactive_color, 225),
    )
    raw_active = draw_lines_rgba(
        layout.pane_width,
        layout.active_height,
        layout.lines,
        pad,
        pad,
        active_line_height + layout.line_spacing,
        layout.font_path,
        active_px,
        (*layout.active_color, 255),
    )

    glow = raw_active.filter(ImageFilter.GaussianBlur(radius=10.0))
    glow.putalpha(glow.getchannel("A").point(lambda value: int(value * 0.38)))
    soft = raw_active.filter(ImageFilter.GaussianBlur(radius=1.3))
    soft.putalpha(soft.getchannel("A").point(lambda value: int(value * layout.active_opacity)))
    active = np.asarray(Image.alpha_composite(glow, soft), dtype=np.uint8).copy()

    sprites = {}
    for blur in (1.3, 1.7, 2.2, 2.7, 3.2):
        image = base_sprite.filter(ImageFilter.GaussianBlur(radius=blur))
        rgba = np.asarray(image, dtype=np.uint8).copy()
        sprites[blur] = (rgba[..., :3], rgba[..., 3:4])

    assets = (sprites, active[..., :3], active[..., 3:4])
    size_bytes = sum(array.nbytes for pair in sprites.values() for array in pair)
    size_bytes += assets[1].nbytes + assets[2].nbytes
    _CPU_LAYOUT_ASSET_CACHE[key] = (layout, assets, size_bytes)
    _CPU_LAYOUT_ASSET_CACHE_BYTES += size_bytes
    while (
        _CPU_LAYOUT_ASSET_CACHE_BYTES > _CPU_LAYOUT_ASSET_CACHE_LIMIT
        and len(_CPU_LAYOUT_ASSET_CACHE) > 1
    ):
        _, (_, _, removed_bytes) = _CPU_LAYOUT_ASSET_CACHE.popitem(last=False)
        _CPU_LAYOUT_ASSET_CACHE_BYTES -= removed_bytes
    return assets


def _clear_gpu_layout_asset_cache() -> None:
    global _GPU_LAYOUT_ASSET_CACHE_BYTES
    _GPU_LAYOUT_ASSET_CACHE.clear()
    _GPU_LAYOUT_ASSET_CACHE_BYTES = 0


def _get_gpu_layout_assets(layout: RenderedCueLayout):
    global _GPU_LAYOUT_ASSET_CACHE_BYTES
    key = id(layout)
    cached = _GPU_LAYOUT_ASSET_CACHE.get(key)
    if cached is not None:
        _GPU_LAYOUT_ASSET_CACHE.move_to_end(key)
        return cached[1]

    pad = 28
    active_px = int(round(layout.font_size * 1.045))
    line_height = int(layout.font_size * 1.32)
    active_line_height = int(layout.font_size * 1.045 * 1.32)
    base_sprite = draw_lines_rgba(
        layout.pane_width,
        layout.sprite_height,
        layout.lines,
        pad,
        pad,
        line_height + layout.line_spacing,
        layout.font_path,
        layout.font_size,
        (*layout.inactive_color, 225),
    )
    raw_active = draw_lines_rgba(
        layout.pane_width,
        layout.active_height,
        layout.lines,
        pad,
        pad,
        active_line_height + layout.line_spacing,
        layout.font_path,
        active_px,
        (*layout.active_color, 255),
    )
    dev = torch.device("cuda")
    base_nchw = (
        torch.from_numpy(np.asarray(base_sprite, dtype=np.float32))
        .to(dev)
        .permute(2, 0, 1)
        .unsqueeze(0)
    )
    sprites = {}
    for blur in (1.3, 1.7, 2.2, 2.7, 3.2):
        blurred = _gpu_gaussian_blur_nchw(base_nchw, blur).squeeze(0).permute(1, 2, 0)
        sprites[blur] = (
            blurred[..., :3].contiguous(),
            (blurred[..., 3:4] / 255.0).clamp(0.0, 1.0).contiguous(),
        )

    raw_nchw = (
        torch.from_numpy(np.asarray(raw_active, dtype=np.float32))
        .to(dev)
        .permute(2, 0, 1)
        .unsqueeze(0)
    )
    glow = _gpu_gaussian_blur_nchw(raw_nchw, 10.0).squeeze(0).permute(1, 2, 0)
    glow_rgb = glow[..., :3]
    glow_alpha = (glow[..., 3:4] / 255.0 * 0.38).clamp(0.0, 1.0)
    soft = _gpu_gaussian_blur_nchw(raw_nchw, 1.3).squeeze(0).permute(1, 2, 0)
    soft_rgb = soft[..., :3]
    soft_alpha = (soft[..., 3:4] / 255.0 * layout.active_opacity).clamp(0.0, 1.0)
    active_alpha = (soft_alpha + glow_alpha * (1.0 - soft_alpha)).clamp(0.0, 1.0)
    active_rgb = (
        (soft_rgb * soft_alpha + glow_rgb * glow_alpha * (1.0 - soft_alpha))
        / active_alpha.clamp(min=1e-6)
    ).clamp(0.0, 255.0).contiguous()
    active_alpha = active_alpha.contiguous()
    assets = (sprites, active_rgb, active_alpha)
    size_bytes = sum(
        tensor.numel() * tensor.element_size()
        for pair in sprites.values()
        for tensor in pair
    )
    size_bytes += sum(
        tensor.numel() * tensor.element_size() for tensor in (active_rgb, active_alpha)
    )
    _GPU_LAYOUT_ASSET_CACHE[key] = (layout, assets, size_bytes)
    _GPU_LAYOUT_ASSET_CACHE_BYTES += size_bytes
    while (
        _GPU_LAYOUT_ASSET_CACHE_BYTES > _GPU_LAYOUT_ASSET_CACHE_LIMIT
        and len(_GPU_LAYOUT_ASSET_CACHE) > 1
    ):
        _, (_, _, removed_bytes) = _GPU_LAYOUT_ASSET_CACHE.popitem(last=False)
        _GPU_LAYOUT_ASSET_CACHE_BYTES -= removed_bytes
    return assets


def ease_out_cubic(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return 1.0 - (1.0 - t) ** 3


def compute_timeline_state(
    t: float,
    layouts: List[RenderedCueLayout],
    scroll_duration: float = 0.42,
) -> Tuple[int, int, float, float]:
    if not layouts:
        return -1, 0, 0.0, 0.0

    active_idx = -1
    for i, lay in enumerate(layouts):
        if lay.cue.start <= t <= lay.cue.end:
            active_idx = i
            break

    if active_idx >= 0:
        focus_idx = active_idx
        prev_idx = max(0, active_idx - 1)
        elapsed = t - layouts[active_idx].cue.start
        if active_idx == 0 and elapsed < scroll_duration:
            scroll_y = layouts[0].y_center
        elif elapsed < scroll_duration:
            prog = ease_out_cubic(elapsed / scroll_duration)
            scroll_y = layouts[prev_idx].y_center * (1.0 - prog) + layouts[active_idx].y_center * prog
        else:
            scroll_y = layouts[active_idx].y_center

        dur = max(0.5, layouts[active_idx].cue.end - layouts[active_idx].cue.start)
        sweep_pct = max(0.0, min(1.0, elapsed / dur))
        return active_idx, focus_idx, scroll_y, sweep_pct
    else:
        if t < layouts[0].cue.start:
            focus_idx = 0
            scroll_y = layouts[0].y_center
        else:
            last_idx = 0
            for i, lay in enumerate(layouts):
                if lay.cue.end < t:
                    last_idx = i
            focus_idx = last_idx
            scroll_y = layouts[last_idx].y_center
        return -1, focus_idx, scroll_y, 0.0


def apply_karaoke_sweep(sprite: Image.Image, sweep_pct: float, wave: bool = True) -> Image.Image:
    """
    Replicates Spicy Lyrics / dhamma-player's horizontal karaoke sweep:
    #ffffff up to sweep_pct, fading to rgba(255,255,255,0.42) beyond sweep_pct+8%,
    plus an optional smooth vertical wave lift (-5px) & glow boost at the wavefront!
    """
    arr = np.asarray(sprite, dtype=np.float32).copy()
    h, w = arr.shape[0], arr.shape[1]
    col_has_text = np.where(arr[..., 3].max(axis=0) > 10)[0]
    if len(col_has_text) == 0:
        return sprite
    x_min, x_max = int(col_has_text[0]), int(col_has_text[-1])
    span = max(1, x_max - x_min)
    xs = np.arange(w, dtype=np.float32)
    pos = (xs - x_min) / span

    s0 = sweep_pct
    s1 = sweep_pct + 0.08
    mul = np.where(
        pos <= s0,
        1.0,
        np.where(pos >= s1, 0.42, 1.0 - 0.58 * (pos - s0) / 0.08),
    )

    if wave:
        # Bell-shaped vertical lift & brightness boost right around the wavefront,
        # smoothly tapering down during the last 22% of the cue so it settles gently.
        taper = 1.0 if sweep_pct <= 0.78 else max(0.0, (1.0 - sweep_pct) / 0.22)
        taper = taper * taper * (3.0 - 2.0 * taper)
        wave_env = np.exp(-((pos - sweep_pct) / 0.085) ** 2) * taper
        # Boost alpha slightly at wavefront (up to 1.28x, clipped to 255)
        mul = mul * (1.0 + 0.28 * wave_env)
        arr[..., 3] = np.clip(arr[..., 3] * mul[None, :], 0.0, 255.0)
        # Shift each column up by round(wave_env * 5px)
        shifts = np.round(wave_env * 5.0).astype(np.int32)
        for s_val in np.unique(shifts):
            if s_val <= 0:
                continue
            cols = np.where(shifts == s_val)[0]
            arr[: h - s_val, cols, :] = arr[s_val:h, cols, :]
            arr[h - s_val :, cols, :] = 0.0
    else:
        arr[..., 3] *= mul[None, :]

    return Image.fromarray(arr.astype(np.uint8), mode="RGBA")


def composite_lyrics_gpu(
    bg_t,
    layouts: List[RenderedCueLayout],
    t: float,
    pane_x: int,
    pane_y: int,
    pane_w: int,
    pane_h: int,
    focus_y_offset: float,
    inactive_base_alpha: float = 0.78,
):
    dev = bg_t.device
    active_idx, focus_idx, scroll_y, sweep_pct = compute_timeline_state(t, layouts)
    target_screen_y = pane_h * focus_y_offset
    if layouts and 0 <= focus_idx < len(layouts):
        f_h = layouts[focus_idx].active_height
        min_center_y = min(pane_h * 0.5, f_h / 2.0 + 4.0)
        if target_screen_y < min_center_y:
            target_screen_y = min_center_y

    for i, lay in enumerate(layouts):
        if i == active_idx:
            spr_h = lay.active_height
            sprite_top = int(round(target_screen_y + (lay.y_center - scroll_y) - spr_h / 2.0))
            if sprite_top + spr_h <= 0 or sprite_top >= pane_h:
                continue

            _, rgb, alp = _get_gpu_layout_assets(lay)
            bands = lay.line_bands or [(0, spr_h, lay.active_x_min, lay.active_x_max, 0.0, 1.0)]
            if lay.active_x_max > lay.active_x_min:
                rgb = rgb.clone()
                alp = alp.clone()
                xs = torch.arange(rgb.shape[1], device=dev, dtype=torch.float32)
                cue_taper = 1.0 if sweep_pct <= 0.62 else max(0.0, (1.0 - sweep_pct) / 0.38)
                cue_taper = (cue_taper * cue_taper * (3.0 - 2.0 * cue_taper)) ** 1.4
                for ry0, ry1, bx0, bx1, ws, we in bands:
                    if bx1 <= bx0 or ry1 <= ry0:
                        continue
                    lsweep = max(0.0, min(1.0, (sweep_pct - ws) / max(1e-4, we - ws)))
                    if lsweep <= 0.0:
                        alp[ry0:ry1, :, :] *= 0.42
                        continue
                    span = max(1, bx1 - bx0)
                    pos = (xs - bx0) / span
                    s0 = lsweep
                    s1 = lsweep + 0.12
                    mul = torch.where(
                        pos <= s0,
                        1.0,
                        torch.where(pos >= s1, 0.42, 1.0 - 0.58 * (pos - s0) / 0.12),
                    )
                    if lsweep >= 1.0:
                        alp[ry0:ry1, :, :] = (alp[ry0:ry1, :, :] * mul.view(1, -1, 1)).clamp(0.0, 1.0)
                        continue
                    taper = 1.0 if lsweep <= 0.72 else max(0.0, (1.0 - lsweep) / 0.28)
                    taper = taper * taper * (3.0 - 2.0 * taper) * cue_taper
                    wave_env = torch.exp(-((pos - lsweep) / 0.11) ** 2) * taper
                    mul = mul * (1.0 + 0.24 * wave_env)
                    alp[ry0:ry1, :, :] = (alp[ry0:ry1, :, :] * mul.view(1, -1, 1)).clamp(0.0, 1.0)
                    shift_f = wave_env * 4.5
                    if float(shift_f.max().item()) > 0.05:
                        band_h = ry1 - ry0
                        s_lo = torch.floor(shift_f).to(torch.long)
                        frac = (shift_f - s_lo.float()).view(1, -1, 1)
                        ys = torch.arange(band_h, device=dev, dtype=torch.long).view(-1, 1)
                        y_lo = (ys + s_lo.view(1, -1)).clamp(0, band_h - 1)
                        y_hi = (y_lo + 1).clamp(0, band_h - 1)
                        col_idx = torch.arange(rgb.shape[1], device=dev, dtype=torch.long).view(1, -1)
                        r_band = rgb[ry0:ry1]
                        a_band = alp[ry0:ry1]
                        rgb[ry0:ry1] = r_band[y_lo, col_idx] * (1.0 - frac) + r_band[y_hi, col_idx] * frac
                        alp[ry0:ry1] = a_band[y_lo, col_idx] * (1.0 - frac) + a_band[y_hi, col_idx] * frac
            eff_alpha = 1.0
        else:
            dist = abs(i - focus_idx)
            alpha = max(inactive_base_alpha * 0.48, inactive_base_alpha - dist * 0.08)
            blur = 1.3 if dist == 0 else (1.7 if dist == 1 else (2.2 if dist == 2 else (2.7 if dist == 3 else 3.2)))
            spr_h = lay.sprite_height
            sprite_top = int(round(target_screen_y + (lay.y_center - scroll_y) - spr_h / 2.0))
            if sprite_top + spr_h <= 0 or sprite_top >= pane_h:
                continue

            sprite_gpu, _, _ = _get_gpu_layout_assets(lay)
            rgb, alp = sprite_gpu[blur]
            center_y = sprite_top + spr_h / 2.0
            if center_y < pane_h * 0.18:
                alpha *= max(0.0, center_y / (pane_h * 0.18))
            elif center_y > pane_h * 0.82:
                alpha *= max(0.0, (pane_h - center_y) / (pane_h * 0.18))
            if alpha <= 0.02:
                continue
            eff_alpha = alpha

        src_y0 = max(0, -sprite_top)
        src_y1 = min(spr_h, pane_h - sprite_top)
        if src_y1 <= src_y0:
            continue
        dst_y0 = pane_y + sprite_top + src_y0
        dst_y1 = pane_y + sprite_top + src_y1
        dst_x0 = pane_x
        dst_x1 = pane_x + min(pane_w, rgb.shape[1])
        src_w = dst_x1 - dst_x0

        a_slice = alp[src_y0:src_y1, :src_w, :] * eff_alpha
        r_slice = rgb[src_y0:src_y1, :src_w, :]
        dst_patch = bg_t[dst_y0:dst_y1, dst_x0:dst_x1]
        bg_t[dst_y0:dst_y1, dst_x0:dst_x1] = (
            dst_patch * (1.0 - a_slice) + r_slice * a_slice
        ).clamp(0.0, 255.0)

    return bg_t


def composite_lyrics_arr(
    bg_arr: np.ndarray,
    layouts: List[RenderedCueLayout],
    t: float,
    pane_x: int,
    pane_y: int,
    pane_w: int,
    pane_h: int,
    focus_y_offset: float,
    inactive_base_alpha: float = 0.78,
) -> np.ndarray:
    active_idx, focus_idx, scroll_y, sweep_pct = compute_timeline_state(t, layouts)
    target_screen_y = pane_h * focus_y_offset
    if layouts and 0 <= focus_idx < len(layouts):
        focus_layout = layouts[focus_idx]
        f_h = focus_layout.active_height if focus_layout.lazy_cpu else focus_layout.active_rgb.shape[0]
        min_center_y = min(pane_h * 0.5, f_h / 2.0 + 4.0)
        if target_screen_y < min_center_y:
            target_screen_y = min_center_y

    for i, lay in enumerate(layouts):
        if i == active_idx:
            spr_h = lay.active_height if lay.lazy_cpu else lay.active_rgb.shape[0]
            sprite_top = int(round(target_screen_y + (lay.y_center - scroll_y) - spr_h / 2.0))
            if sprite_top + spr_h <= 0 or sprite_top >= pane_h:
                continue

            if lay.lazy_cpu:
                _, active_rgb, active_alpha = _get_cpu_layout_assets(lay)
            else:
                active_rgb, active_alpha = lay.active_rgb, lay.active_alpha
            rgb = active_rgb.astype(np.float32)
            alp = active_alpha.astype(np.float32)
            if active_alpha.dtype == np.uint8:
                alp /= 255.0
            bands = lay.line_bands or [(0, spr_h, lay.active_x_min, lay.active_x_max, 0.0, 1.0)]
            if lay.active_x_max > lay.active_x_min:
                xs = np.arange(rgb.shape[1], dtype=np.float32)
                cue_taper = 1.0 if sweep_pct <= 0.62 else max(0.0, (1.0 - sweep_pct) / 0.38)
                cue_taper = (cue_taper * cue_taper * (3.0 - 2.0 * cue_taper)) ** 1.4
                for ry0, ry1, bx0, bx1, ws, we in bands:
                    if bx1 <= bx0 or ry1 <= ry0:
                        continue
                    lsweep = max(0.0, min(1.0, (sweep_pct - ws) / max(1e-4, we - ws)))
                    if lsweep <= 0.0:
                        alp[ry0:ry1, :, :] *= 0.42
                        continue
                    span = max(1, bx1 - bx0)
                    pos = (xs - bx0) / span
                    s0 = lsweep
                    s1 = lsweep + 0.12
                    mul = np.where(
                        pos <= s0,
                        1.0,
                        np.where(pos >= s1, 0.42, 1.0 - 0.58 * (pos - s0) / 0.12),
                    )
                    if lsweep >= 1.0:
                        alp[ry0:ry1, :, :] = np.clip(alp[ry0:ry1, :, :] * mul[None, :, None], 0.0, 1.0)
                        continue
                    taper = 1.0 if lsweep <= 0.72 else max(0.0, (1.0 - lsweep) / 0.28)
                    taper = taper * taper * (3.0 - 2.0 * taper) * cue_taper
                    wave_env = np.exp(-((pos - lsweep) / 0.11) ** 2) * taper
                    mul = mul * (1.0 + 0.24 * wave_env)
                    alp[ry0:ry1, :, :] = np.clip(alp[ry0:ry1, :, :] * mul[None, :, None], 0.0, 1.0)
                    shift_f = wave_env * 4.5
                    if float(shift_f.max()) > 0.05:
                        band_h = ry1 - ry0
                        s_lo = np.floor(shift_f).astype(np.int32)
                        frac = (shift_f - s_lo)[None, :, None]
                        ys = np.arange(band_h, dtype=np.int32)[:, None]
                        y_lo = np.clip(ys + s_lo[None, :], 0, band_h - 1)
                        y_hi = np.clip(y_lo + 1, 0, band_h - 1)
                        col_idx = np.arange(rgb.shape[1], dtype=np.int32)[None, :]
                        r_band = rgb[ry0:ry1]
                        a_band = alp[ry0:ry1]
                        rgb[ry0:ry1] = r_band[y_lo, col_idx] * (1.0 - frac) + r_band[y_hi, col_idx] * frac
                        alp[ry0:ry1] = a_band[y_lo, col_idx] * (1.0 - frac) + a_band[y_hi, col_idx] * frac
            eff_alpha = 1.0
        else:
            dist = abs(i - focus_idx)
            alpha = max(inactive_base_alpha * 0.48, inactive_base_alpha - dist * 0.08)
            blur = 1.3 if dist == 0 else (1.7 if dist == 1 else (2.2 if dist == 2 else (2.7 if dist == 3 else 3.2)))
            spr_h = lay.sprite_height if lay.lazy_cpu else lay.sprite_np[blur][0].shape[0]
            sprite_top = int(round(target_screen_y + (lay.y_center - scroll_y) - spr_h / 2.0))
            if sprite_top + spr_h <= 0 or sprite_top >= pane_h:
                continue

            if lay.lazy_cpu:
                sprite_np, _, _ = _get_cpu_layout_assets(lay)
            else:
                sprite_np = lay.sprite_np
            rgb_u8, alp_u8 = sprite_np[blur]
            rgb = rgb_u8.astype(np.float32)
            alp = alp_u8.astype(np.float32) / 255.0
            center_y = sprite_top + spr_h / 2.0
            if center_y < pane_h * 0.18:
                alpha *= max(0.0, center_y / (pane_h * 0.18))
            elif center_y > pane_h * 0.82:
                alpha *= max(0.0, (pane_h - center_y) / (pane_h * 0.18))
            if alpha <= 0.02:
                continue
            eff_alpha = alpha

        src_y0 = max(0, -sprite_top)
        src_y1 = min(spr_h, pane_h - sprite_top)
        if src_y1 <= src_y0:
            continue
        dst_y0 = pane_y + sprite_top + src_y0
        dst_y1 = pane_y + sprite_top + src_y1
        dst_x0 = pane_x
        dst_x1 = pane_x + min(pane_w, rgb.shape[1])
        src_w = dst_x1 - dst_x0

        a_slice = alp[src_y0:src_y1, :src_w, :] * eff_alpha
        r_slice = rgb[src_y0:src_y1, :src_w, :]
        dst_patch = bg_arr[dst_y0:dst_y1, dst_x0:dst_x1].astype(np.float32)
        bg_arr[dst_y0:dst_y1, dst_x0:dst_x1] = np.clip(
            dst_patch * (1.0 - a_slice) + r_slice * a_slice,
            0,
            255,
        ).astype(np.uint8)

    return bg_arr


def composite_lyrics(
    bg_rgb: Image.Image,
    layouts: List[RenderedCueLayout],
    t: float,
    pane_x: int,
    pane_y: int,
    pane_w: int,
    pane_h: int,
    focus_y_offset: float,
    inactive_base_alpha: float = 0.78,
) -> Image.Image:
    arr = np.asarray(bg_rgb, dtype=np.uint8).copy()
    composite_lyrics_arr(arr, layouts, t, pane_x, pane_y, pane_w, pane_h, focus_y_offset, inactive_base_alpha)
    return Image.fromarray(arr, mode="RGB")


# ---------------------------------------------------------------------------
# Video generation pipeline
# ---------------------------------------------------------------------------

def has_nvenc() -> bool:
    try:
        out = subprocess.check_output(
            ["ffmpeg", "-hide_banner", "-encoders"],
            text=True,
            encoding="utf-8",
            errors="replace",
            stderr=subprocess.DEVNULL,
        )
        return "h264_nvenc" in out
    except Exception:
        return False


def layout_geometry(mode: str, eff_layout: str) -> Tuple[int, int, int, int, int, int, float]:
    if mode == "long":
        width, height = 1920, 1080
        if eff_layout == "card-right":
            pane_x, pane_y = int(width * 0.04), int(height * 0.05)
            pane_w, pane_h = int(width * 0.52), int(height * 0.90)
            focus_y = 0.42
        elif eff_layout == "card-left":
            pane_x, pane_y = int(width * 0.43), int(height * 0.05)
            pane_w, pane_h = int(width * 0.52), int(height * 0.90)
            focus_y = 0.42
        elif eff_layout == "mini-top":
            pane_x, pane_y = int(width * 0.06), int(height * 0.21)
            pane_w, pane_h = int(width * 0.88), int(height * 0.75)
            focus_y = 0.22
        elif eff_layout == "card-top":
            pane_x, pane_y = int(width * 0.06), int(height * 0.42)
            pane_w, pane_h = int(width * 0.88), int(height * 0.54)
            focus_y = 0.30
        else:  # blend
            pane_x, pane_y = int(width * 0.45), int(height * 0.05)
            pane_w, pane_h = int(width * 0.52), int(height * 0.90)
            focus_y = 0.42
        return width, height, pane_x, pane_y, pane_w, pane_h, focus_y
    elif mode == "vertical":
        width, height = 1080, 1920
        if eff_layout == "mini-top":
            pane_x, pane_y = int(width * 0.05), int(height * 0.16)
            pane_w, pane_h = int(width * 0.90), int(height * 0.78)
            focus_y = 0.24
        elif eff_layout == "card-top":
            pane_x, pane_y = int(width * 0.05), int(height * 0.36)
            pane_w, pane_h = int(width * 0.90), int(height * 0.58)
            focus_y = 0.26
        else:  # blend
            pane_x, pane_y = int(width * 0.05), int(height * 0.34)
            pane_w, pane_h = int(width * 0.90), int(height * 0.60)
            focus_y = 0.28
        return width, height, pane_x, pane_y, pane_w, pane_h, focus_y
    else:
        width, height = 1080, 1080
        if eff_layout == "mini-top":
            pane_x, pane_y = int(width * 0.04), int(height * 0.20)
            pane_w, pane_h = int(width * 0.92), int(height * 0.77)
            focus_y = 0.25
        elif eff_layout == "card-top":
            pane_x, pane_y = int(width * 0.04), int(height * 0.46)
            pane_w, pane_h = int(width * 0.92), int(height * 0.52)
            focus_y = 0.28
        else:  # blend
            pane_x, pane_y = int(width * 0.04), int(height * 0.25)
            pane_w, pane_h = int(width * 0.92), int(height * 0.72)
            focus_y = 0.34
        return width, height, pane_x, pane_y, pane_w, pane_h, focus_y


def _composite_rgba_onto_rgb(
    bg_arr: np.ndarray,
    rgba_img: Image.Image,
    dest_x: int,
    dest_y: int,
    weight: float,
) -> None:
    """Alpha-composite an RGBA PIL image onto RGB float32/uint8 array with bounds clipping."""
    if weight <= 0.001:
        return
    fh, fw = bg_arr.shape[:2]
    iw, ih = rgba_img.size
    x1 = max(0, dest_x)
    y1 = max(0, dest_y)
    x2 = min(fw, dest_x + iw)
    y2 = min(fh, dest_y + ih)
    if x2 <= x1 or y2 <= y1:
        return
    sx1, sy1 = x1 - dest_x, y1 - dest_y
    sx2, sy2 = sx1 + (x2 - x1), sy1 + (y2 - y1)
    src = np.asarray(rgba_img, dtype=np.float32)[sy1:sy2, sx1:sx2]
    a = (src[..., 3:4] / 255.0) * weight
    patch = bg_arr[y1:y2, x1:x2]
    bg_arr[y1:y2, x1:x2] = patch * (1.0 - a) + src[..., :3] * a


def _composite_blend_portrait(
    bg_arr: np.ndarray,
    bd: "AnimatedBackdrop",
    dest_x: int,
    dest_y: int,
    dest_w: int,
    dest_h: int,
    weight: float,
) -> None:
    """Resize and luminosity-blend portrait onto RGB float32 array at arbitrary rect."""
    if weight <= 0.001 or dest_w <= 0 or dest_h <= 0:
        return
    fh, fw = bg_arr.shape[:2]
    x1 = max(0, dest_x)
    y1 = max(0, dest_y)
    x2 = min(fw, dest_x + dest_w)
    y2 = min(fh, dest_y + dest_h)
    if x2 <= x1 or y2 <= y1:
        return
    luma_img = Image.fromarray(bd.p_luma[..., 0], mode="F").resize((dest_w, dest_h), Image.Resampling.BILINEAR)
    alpha_img = Image.fromarray(bd.p_alpha[..., 0], mode="F").resize((dest_w, dest_h), Image.Resampling.BILINEAR)
    sx1, sy1 = x1 - dest_x, y1 - dest_y
    sx2, sy2 = sx1 + (x2 - x1), sy1 + (y2 - y1)
    luma = np.asarray(luma_img, dtype=np.float32)[sy1:sy2, sx1:sx2, None]
    a = np.asarray(alpha_img, dtype=np.float32)[sy1:sy2, sx1:sx2, None] * weight
    patch = bg_arr[y1:y2, x1:x2]
    bg_luma = (0.299 * patch[..., 0:1] + 0.587 * patch[..., 1:2] + 0.114 * patch[..., 2:3])
    lum_patch = np.clip(patch + (luma - bg_luma), 0.0, 255.0)
    bg_arr[y1:y2, x1:x2] = np.clip(patch * (1.0 - a) + lum_patch * a, 0.0, 255.0)


def _ensure_gpu_transition_assets(bd: "AnimatedBackdrop") -> None:
    if getattr(bd, "_gpu_trans_ready", False):
        return
    dev = torch.device("cuda")
    if bd.card_img is not None:
        arr = np.asarray(bd.card_img, dtype=np.float32)
        bd._card_img_t = torch.from_numpy(arr).to(dev)
    else:
        bd._card_img_t = None
    if bd.text_overlay is not None:
        arr = np.asarray(bd.text_overlay, dtype=np.float32)
        bd._text_ov_t = torch.from_numpy(arr).to(dev)
    else:
        bd._text_ov_t = None
    bd._gpu_trans_ready = True


def _gpu_composite_rgba(bg_t, rgba_t, dest_x: int, dest_y: int, weight: float) -> None:
    if weight <= 0.001 or rgba_t is None:
        return
    fh, fw = bg_t.shape[0], bg_t.shape[1]
    ih, iw = rgba_t.shape[0], rgba_t.shape[1]
    x1 = max(0, dest_x)
    y1 = max(0, dest_y)
    x2 = min(fw, dest_x + iw)
    y2 = min(fh, dest_y + ih)
    if x2 <= x1 or y2 <= y1:
        return
    sx1, sy1 = x1 - dest_x, y1 - dest_y
    sx2, sy2 = sx1 + (x2 - x1), sy1 + (y2 - y1)
    src = rgba_t[sy1:sy2, sx1:sx2]
    a = (src[..., 3:4] / 255.0) * weight
    patch = bg_t[y1:y2, x1:x2]
    bg_t[y1:y2, x1:x2] = (patch * (1.0 - a) + src[..., :3] * a).clamp(0.0, 255.0)


def _gpu_composite_blend_portrait(
    bg_t,
    bd: "AnimatedBackdrop",
    dest_x: int,
    dest_y: int,
    dest_w: int,
    dest_h: int,
    weight: float,
) -> None:
    if weight <= 0.001 or dest_w <= 0 or dest_h <= 0:
        return
    fh, fw = bg_t.shape[0], bg_t.shape[1]
    x1 = max(0, dest_x)
    y1 = max(0, dest_y)
    x2 = min(fw, dest_x + dest_w)
    y2 = min(fh, dest_y + dest_h)
    if x2 <= x1 or y2 <= y1:
        return
    luma_nchw = bd.p_luma_t.permute(2, 0, 1).unsqueeze(0)
    alp_nchw = bd.p_alpha_t.permute(2, 0, 1).unsqueeze(0)
    luma_rs = F.interpolate(luma_nchw, size=(dest_h, dest_w), mode="bilinear", align_corners=False).squeeze(0).permute(1, 2, 0)
    alp_rs = F.interpolate(alp_nchw, size=(dest_h, dest_w), mode="bilinear", align_corners=False).squeeze(0).permute(1, 2, 0)
    sx1, sy1 = x1 - dest_x, y1 - dest_y
    sx2, sy2 = sx1 + (x2 - x1), sy1 + (y2 - y1)
    luma = luma_rs[sy1:sy2, sx1:sx2]
    a = alp_rs[sy1:sy2, sx1:sx2] * weight
    patch = bg_t[y1:y2, x1:x2]
    bg_luma = 0.299 * patch[..., 0:1] + 0.587 * patch[..., 1:2] + 0.114 * patch[..., 2:3]
    lum_patch = (patch + (luma - bg_luma)).clamp(0.0, 255.0)
    bg_t[y1:y2, x1:x2] = (patch * (1.0 - a) + lum_patch * a).clamp(0.0, 255.0)


def _render_layout_transition_gpu(
    bg_t,
    bd_a: "AnimatedBackdrop",
    bd_b: "AnimatedBackdrop",
    alpha: float,
    motion_offset: Tuple[float, float] = (0.0, 0.0),
):
    out = bg_t.clone()
    bd_a.ensure_gpu_overlay()
    bd_b.ensure_gpu_overlay()
    _ensure_gpu_transition_assets(bd_a)
    _ensure_gpu_transition_assets(bd_b)
    ax, ay, aw, ah = bd_a.photo_rect
    bx, by, bw, bh = bd_b.photo_rect

    motion_x, motion_y = transition_motion_shift(alpha, motion_offset)
    cur_x = int(round(ax + (bx - ax) * alpha)) + motion_x
    cur_y = int(round(ay + (by - ay) * alpha)) + motion_y
    cur_w = max(16, int(round(aw + (bw - aw) * alpha)))
    cur_h = max(16, int(round(ah + (bh - ah) * alpha)))

    tax, tay = bd_a.text_anchor
    tbx, tby = bd_b.text_anchor
    tdx = tbx - tax
    tdy = tby - tay

    w_a = 1.0 - alpha
    if bd_a.layout == "blend":
        _gpu_composite_blend_portrait(out, bd_a, cur_x, cur_y, cur_w, cur_h, w_a)
    elif bd_a._card_img_t is not None:
        pad_a = int(round(bd_a.card_pad * (cur_w / max(1, aw))))
        c_nchw = bd_a._card_img_t.permute(2, 0, 1).unsqueeze(0)
        card_a = F.interpolate(c_nchw, size=(cur_h + pad_a * 2, cur_w + pad_a * 2), mode="bilinear", align_corners=False).squeeze(0).permute(1, 2, 0)
        _gpu_composite_rgba(out, card_a, cur_x - pad_a, cur_y - pad_a, w_a)
        _gpu_composite_rgba(out, bd_a._text_ov_t, int(round(tdx * alpha)) + motion_x, int(round(tdy * alpha)) + motion_y, w_a)

    w_b = alpha
    if bd_b.layout == "blend":
        _gpu_composite_blend_portrait(out, bd_b, cur_x, cur_y, cur_w, cur_h, w_b)
    elif bd_b._card_img_t is not None:
        pad_b = int(round(bd_b.card_pad * (cur_w / max(1, bw))))
        c_nchw = bd_b._card_img_t.permute(2, 0, 1).unsqueeze(0)
        card_b = F.interpolate(c_nchw, size=(cur_h + pad_b * 2, cur_w + pad_b * 2), mode="bilinear", align_corners=False).squeeze(0).permute(1, 2, 0)
        _gpu_composite_rgba(out, card_b, cur_x - pad_b, cur_y - pad_b, w_b)
        _gpu_composite_rgba(
            out,
            bd_b._text_ov_t,
            int(round(-tdx * (1.0 - alpha))) + motion_x,
            int(round(-tdy * (1.0 - alpha))) + motion_y,
            w_b,
        )

    return out


def _render_layout_transition(
    bg_rgb_arr: np.ndarray,
    bd_a: "AnimatedBackdrop",
    bd_b: "AnimatedBackdrop",
    alpha: float,
    motion_offset: Tuple[float, float] = (0.0, 0.0),
) -> np.ndarray:
    """Morph/transform photo, card, and title/speaker smoothly between any two layouts."""
    out = bg_rgb_arr.astype(np.float32).copy()
    ax, ay, aw, ah = bd_a.photo_rect
    bx, by, bw, bh = bd_b.photo_rect

    # Interpolated shared photo/card rect so every layout morphs & glides smoothly
    motion_x, motion_y = transition_motion_shift(alpha, motion_offset)
    cur_x = int(round(ax + (bx - ax) * alpha)) + motion_x
    cur_y = int(round(ay + (by - ay) * alpha)) + motion_y
    cur_w = max(16, int(round(aw + (bw - aw) * alpha)))
    cur_h = max(16, int(round(ah + (bh - ah) * alpha)))

    tax, tay = bd_a.text_anchor
    tbx, tby = bd_b.text_anchor
    tdx = tbx - tax
    tdy = tby - tay

    # Layer A (fading out while transforming toward B's position/size)
    w_a = 1.0 - alpha
    if bd_a.layout == "blend":
        _composite_blend_portrait(out, bd_a, cur_x, cur_y, cur_w, cur_h, w_a)
    elif bd_a.card_img is not None:
        pad_a = int(round(bd_a.card_pad * (cur_w / max(1, aw))))
        card_a = bd_a.card_img.resize((cur_w + pad_a * 2, cur_h + pad_a * 2), Image.Resampling.BILINEAR)
        _composite_rgba_onto_rgb(out, card_a, cur_x - pad_a, cur_y - pad_a, w_a)
        if bd_a.text_overlay is not None:
            _composite_rgba_onto_rgb(out, bd_a.text_overlay, int(round(tdx * alpha)) + motion_x, int(round(tdy * alpha)) + motion_y, w_a)

    # Layer B (fading in while arriving from A's position/size into B's position/size)
    w_b = alpha
    if bd_b.layout == "blend":
        _composite_blend_portrait(out, bd_b, cur_x, cur_y, cur_w, cur_h, w_b)
    elif bd_b.card_img is not None:
        pad_b = int(round(bd_b.card_pad * (cur_w / max(1, bw))))
        card_b = bd_b.card_img.resize((cur_w + pad_b * 2, cur_h + pad_b * 2), Image.Resampling.BILINEAR)
        _composite_rgba_onto_rgb(out, card_b, cur_x - pad_b, cur_y - pad_b, w_b)
        if bd_b.text_overlay is not None:
            _composite_rgba_onto_rgb(
                out,
                bd_b.text_overlay,
                int(round(-tdx * (1.0 - alpha)) + motion_x),
                int(round(-tdy * (1.0 - alpha)) + motion_y),
                w_b,
            )

    return np.clip(out, 0, 255).astype(np.uint8)


def gpu_rgb_to_yuv420p_bytes(frame) -> bytes:
    if torch is None or F is None or not frame.is_cuda:
        raise RuntimeError("GPU RGB-to-YUV conversion requires a CUDA frame")
    height, width, channels = frame.shape
    if channels != 3 or width % 2 or height % 2:
        raise ValueError(f"YUV420p requires an even-sized RGB frame, got {width}x{height}")

    rgb = frame.to(dtype=torch.float32).clamp(0.0, 255.0)
    red, green, blue = rgb.unbind(dim=2)
    y = 16.0 + 0.182586 * red + 0.614231 * green + 0.062007 * blue
    u = 128.0 - 0.100644 * red - 0.338572 * green + 0.439216 * blue
    v = 128.0 + 0.439216 * red - 0.398942 * green - 0.040274 * blue
    u = F.avg_pool2d(u[None, None], kernel_size=2, stride=2).squeeze(0).squeeze(0)
    v = F.avg_pool2d(v[None, None], kernel_size=2, stride=2).squeeze(0).squeeze(0)
    planes = torch.cat(
        (
            y.round().clamp(16, 235).to(torch.uint8).reshape(-1),
            u.round().clamp(16, 240).to(torch.uint8).reshape(-1),
            v.round().clamp(16, 240).to(torch.uint8).reshape(-1),
        )
    )
    return planes.cpu().numpy().tobytes()


def generate_video(
    audio_path: Path,
    photo_path: Path,
    srt_path: Path,
    output_path: Path,
    mode: str,
    theme_name: str,
    font_path: str,
    font_size: Optional[int] = None,
    layout: str = "blend",
    title: Optional[str] = None,
    speaker: Optional[str] = None,
    fps: int = 30,
    cycle_secs: float = 45.0,
    encoder: str = "auto",
    active_color: str = "#ffffff",
    active_opacity: float = 0.72,
    inactive_color: str = "#605e60",
    inactive_opacity: float = 0.78,
    portrait_opacity: Optional[float] = None,
    intro_card: bool = False,
    intro_cue: int = 1,
    photo_paths: Optional[List[Path]] = None,
):
    global _GPU_LAYOUT_ASSET_CACHE_LIMIT
    _clear_cpu_layout_asset_cache()
    _clear_gpu_layout_asset_cache()
    _GPU_LAYOUT_ASSET_CACHE_LIMIT = 512 * 1024 * 1024
    raw_photos = photo_paths if photo_paths else [photo_path]
    first_photo = raw_photos[0]
    photos_list = list(raw_photos)
    parts = [p.strip() for p in layout.split(",") if p.strip()]
    if len(parts) > 1:
        layout_pool = parts
    elif layout == "cycle":
        layout_pool = ["blend", "card-left", "card-right"] if mode == "long" else ["blend", "card-top", "mini-top"]
    elif layout == "card":
        layout_pool = ["card-left" if mode == "long" else "card-top"]
    else:
        layout_pool = [parts[0] if parts else "blend"]
    layout_pool = order_transition_layouts(layout_pool)

    width, height, _, _, _, _, _ = layout_geometry(mode, layout_pool[0])
    base_pane_w = min(layout_geometry(mode, lay)[4] for lay in layout_pool)
    f_size = font_size or 72
    line_spacing = 12
    cue_gap = 52 if mode == "long" else 50

    print(f"[{mode}] Loading SRT: {srt_path.name}")
    cues = parse_srt(srt_path)
    duration, meta_title, meta_artist = get_audio_metadata(audio_path)
    final_title = title if title is not None else meta_title
    final_speaker = speaker if speaker is not None else meta_artist
    total_frames = int(math.ceil(duration * fps))
    print(f"[{mode}] Duration: {duration:.2f}s ({total_frames} frames @ {fps}fps), Cues: {len(cues)}, Layouts: {layout_pool}")

    theme = resolve_theme(theme_name, first_photo)
    if RANDOMIZE_THEME_TIMING:
        theme["cycle_starts"] = build_theme_cycle_starts(theme, duration)
    print(f"[{mode}] Initializing animated fluid backdrop (theme={theme['label']}, font={Path(font_path).name}, photos={len(photos_list)})...")
    slot_count = max(len(layout_pool), len(photos_list))
    slots = []
    for idx in range(slot_count):
        lay_name = layout_pool[idx % len(layout_pool)]
        cur_photo = photos_list[idx % len(photos_list)]
        _, _, px, py, pw, ph, fy = layout_geometry(mode, lay_name)
        bd = AnimatedBackdrop(
            width, height, cur_photo,
            mode=mode, theme=theme, layout=lay_name,
            title=final_title, speaker=final_speaker, font_path=font_path,
            portrait_opacity=portrait_opacity,
        )
        slots.append((lay_name, bd, px, py, pw, ph, fy))

    transition_motions = [random_transition_motion(width, height) for _ in slots]
    intro_motion = random_transition_motion(width, height)

    # The first photo is the cover; move to the next photo when the intro reaches its cue.
    intro_slot_idx = 1 if len(photos_list) > 1 else 0
    intro_bd: Optional[AnimatedBackdrop] = None
    intro_end = 0.0
    intro_trans_start = 0.0
    cue_idx = max(0, min(2, intro_cue - 1))
    if intro_card and len(cues) > cue_idx:
        target_start = cues[cue_idx].start
        if target_start > 0.4:
            intro_end = target_start
        elif cue_idx == 0:
            intro_end = min(3.0, max(0.8, cues[0].end))
    if intro_end > 0.4:
        trans_dur = min(1.0, max(0.35, intro_end * 0.25))
        intro_trans_start = max(0.0, intro_end - trans_dur)
        intro_bd = AnimatedBackdrop(
            width, height, first_photo,
            mode=mode, theme=theme, layout="intro-card",
            title=final_title, speaker=final_speaker, font_path=font_path,
            portrait_opacity=portrait_opacity,
        )
        print(f"[{mode}] Intro card enabled (cue #{cue_idx + 1}): 0.00s -> {intro_end:.2f}s (morph starts at {intro_trans_start:.2f}s)")

    print(f"[{mode}] Preparing layout metadata for {len(cues)} subtitle cues...")
    distinct_widths = sorted({s[4] for s in slots})
    layouts_by_w: Dict[int, List[RenderedCueLayout]] = {}
    for pw in distinct_widths:
        layouts_by_w[pw] = build_cue_layouts(
            cues,
            font_path,
            f_size,
            pw,
            line_spacing,
            cue_gap,
            active_rgb=parse_hex_rgb(active_color, (255, 255, 255)),
            active_opacity=max(0.1, min(1.0, active_opacity)),
            inactive_rgb=parse_hex_rgb(inactive_color, (96, 94, 96)),
            use_gpu=False,
            lazy_cpu=True,
        )
    layouts = layouts_by_w[distinct_widths[0]]

    low_cuda_memory = False
    use_gpu_render = (
        HAS_CUDA_TORCH
        and all(s[1].gpu_ready for s in slots)
        and (intro_bd is None or intro_bd.gpu_ready)
    )
    if use_gpu_render:
        free_bytes, _ = torch.cuda.mem_get_info(0)
        render_reserve = max(192 * 1024**2, width * height * 3 * 4 * 8)
        minimum_cache = 16 * 1024**2
        required_bytes = render_reserve + minimum_cache
        if free_bytes < required_bytes:
            low_cuda_memory = True
            use_gpu_render = False
        else:
            _GPU_LAYOUT_ASSET_CACHE_LIMIT = min(
                512 * 1024 * 1024,
                free_bytes - render_reserve,
            )
    if HAS_CUDA_TORCH and not use_gpu_render:
        if low_cuda_memory:
            print(
                f"[{mode}] Low CUDA memory ({free_bytes / 1024**2:.0f} MiB free; "
                f"{required_bytes / 1024**2:.0f} MiB needed); using NumPy CPU rendering."
            )
        else:
            print(f"[{mode}] CUDA assets unavailable; falling back to NumPy CPU rendering.")
        backdrops = {id(s[1]): s[1] for s in slots}
        if intro_bd is not None:
            backdrops[id(intro_bd)] = intro_bd
        for backdrop in backdrops.values():
            for attr in tuple(vars(backdrop)):
                if attr.endswith("_t"):
                    setattr(backdrop, attr, None)
            backdrop.gpu_ready = False
        _clear_gpu_layout_asset_cache()
        _SHARED_GPU_GRID_CACHE.clear()
        _GAUSSIAN_KERNEL_CACHE.clear()
        _clear_cpu_layout_asset_cache()
        torch.cuda.empty_cache()
    use_nvenc = encoder == "nvenc" or (
        encoder == "auto" and use_gpu_render and has_nvenc()
    )
    print(f"[{mode}] Frame renderer: {'PyTorch CUDA (' + torch.cuda.get_device_name(0) + ')' if use_gpu_render else 'NumPy CPU'}")
    if use_gpu_render:
        print(
            f"[{mode}] Lazy GPU subtitle cache: "
            f"{_GPU_LAYOUT_ASSET_CACHE_LIMIT / 1024**2:.0f} MiB maximum."
        )
    vcodec_args = (
        ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "19"]
        if use_nvenc
        else ["-c:v", "libx264", "-preset", "fast", "-crf", "18"]
    )
    print(f"[{mode}] Video encoder: {'NVIDIA h264_nvenc' if use_nvenc else 'CPU libx264 (fast)'}")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    input_pix_fmt = "yuv420p" if use_gpu_render else "rgb24"
    ffmpeg_cmd = [
        "ffmpeg", "-y",
        "-f", "rawvideo", "-vcodec", "rawvideo", "-pix_fmt", input_pix_fmt,
        "-s", f"{width}x{height}", "-r", str(fps), "-i", "-",
        "-i", str(audio_path),
        *vcodec_args,
        "-pix_fmt", "yuv420p",
        "-colorspace", "bt709",
        "-color_primaries", "bt709",
        "-color_trc", "bt709",
        "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart",
        str(output_path),
    ]

    proc = subprocess.Popen(ffmpeg_cmd, stdin=subprocess.PIPE)
    assert proc.stdin is not None
    frame_queue = Queue(maxsize=3)
    writer_errors: List[Exception] = []

    def write_frames():
        try:
            while True:
                frame_bytes = frame_queue.get()
                try:
                    if frame_bytes is None:
                        return
                    if not writer_errors:
                        proc.stdin.write(frame_bytes)
                except Exception as exc:
                    writer_errors.append(exc)
                finally:
                    frame_queue.task_done()
        finally:
            try:
                proc.stdin.close()
            except Exception as exc:
                writer_errors.append(exc)

    writer = Thread(target=write_frames, name="ffmpeg-frame-writer", daemon=True)
    writer.start()
    period = max(5.0, cycle_secs)
    fade_secs = min(2.4, period * 0.28)
    cycle_start = intro_end if intro_bd is not None else 0.0
    first_slot_idx = intro_slot_idx if intro_bd is not None else 0

    last_gpu_slot_idx: Optional[int] = None
    intro_released = False
    try:
        for f_idx in range(total_frames):
            t = f_idx / fps
            if intro_bd is not None and t < intro_end:
                _, bd_target, px_t, py_t, pw_t, ph_t, fy_t = slots[intro_slot_idx]
                if t < intro_trans_start:
                    if use_gpu_render and intro_bd.gpu_ready:
                        frame_t = intro_bd.render_bg_gpu(t, cycle_secs)
                        frame_bytes = frame_t
                    else:
                        frame_arr = intro_bd.render_bg_arr(t, cycle_secs)
                        frame_bytes = frame_arr.tobytes()
                else:
                    trans_span = max(0.01, intro_end - intro_trans_start)
                    alpha = (t - intro_trans_start) / trans_span
                    alpha = alpha * alpha * (3.0 - 2.0 * alpha)
                    if use_gpu_render and intro_bd.gpu_ready:
                        bg_t = intro_bd.render_bg_gpu(t, cycle_secs, apply_overlay=False)
                        morphed_t = _render_layout_transition_gpu(
                            bg_t, intro_bd, bd_target, alpha, intro_motion,
                        )
                        sub_t = composite_lyrics_gpu(
                            morphed_t.clone(),
                            layouts_by_w[pw_t], t, px_t, py_t, pw_t, ph_t, fy_t,
                            inactive_base_alpha=inactive_opacity,
                        )
                        blended_t = (morphed_t * (1.0 - alpha) + sub_t * alpha).clamp(0.0, 255.0)
                        frame_bytes = blended_t
                    else:
                        bg_only_arr = intro_bd.render_bg_arr(t, cycle_secs, apply_overlay=False)
                        morphed_bg = _render_layout_transition(
                            bg_only_arr, intro_bd, bd_target, alpha, intro_motion,
                        )
                        sub_arr = composite_lyrics_arr(
                            morphed_bg.copy(),
                            layouts_by_w[pw_t], t, px_t, py_t, pw_t, ph_t, fy_t,
                            inactive_base_alpha=inactive_opacity,
                        )
                        blended = morphed_bg.astype(np.float32) * (1.0 - alpha) + sub_arr.astype(np.float32) * alpha
                        frame_bytes = np.clip(blended, 0, 255).astype(np.uint8).tobytes()
            elif len(slots) > 1:
                if intro_bd is not None and not intro_released:
                    intro_bd.release_gpu_overlay()
                    intro_released = True
                cycle_elapsed = max(0.0, t - cycle_start)
                cycle_idx = int(cycle_elapsed // period)
                slot_idx = (first_slot_idx + cycle_idx) % len(slots)
                if last_gpu_slot_idx is not None and last_gpu_slot_idx != slot_idx:
                    slots[last_gpu_slot_idx][1].release_gpu_overlay()
                last_gpu_slot_idx = slot_idx
                within = cycle_elapsed - cycle_idx * period
                lay_a, bd_a, px_a, py_a, pw_a, ph_a, fy_a = slots[slot_idx]
                if within >= period - fade_secs and t + fade_secs < duration:
                    alpha = (within - (period - fade_secs)) / fade_secs
                    alpha = alpha * alpha * (3.0 - 2.0 * alpha)
                    next_idx = (slot_idx + 1) % len(slots)
                    lay_b, bd_b, px_b, py_b, pw_b, ph_b, fy_b = slots[next_idx]
                    cur_px = int(round(px_a + (px_b - px_a) * alpha))
                    cur_py = int(round(py_a + (py_b - py_a) * alpha))
                    cur_pw = int(round(pw_a + (pw_b - pw_a) * alpha))
                    cur_ph = int(round(ph_a + (ph_b - ph_a) * alpha))
                    cur_fy = fy_a + (fy_b - fy_a) * alpha
                    cur_layouts = layouts_by_w[pw_a if alpha < 0.5 else pw_b]
                    if use_gpu_render:
                        bg_t = bd_a.render_bg_gpu(t, cycle_secs, apply_overlay=False)
                        morphed_t = _render_layout_transition_gpu(
                            bg_t, bd_a, bd_b, alpha, transition_motions[slot_idx],
                        )
                        frame_t = composite_lyrics_gpu(
                            morphed_t,
                            cur_layouts, t, cur_px, cur_py, cur_pw, cur_ph, cur_fy,
                            inactive_base_alpha=inactive_opacity,
                        )
                        frame_bytes = frame_t
                    else:
                        bg_only_arr = bd_a.render_bg_arr(t, cycle_secs, apply_overlay=False)
                        morphed_bg = _render_layout_transition(
                            bg_only_arr, bd_a, bd_b, alpha, transition_motions[slot_idx],
                        )
                        frame_arr = composite_lyrics_arr(
                            morphed_bg,
                            cur_layouts, t, cur_px, cur_py, cur_pw, cur_ph, cur_fy,
                            inactive_base_alpha=inactive_opacity,
                        )
                        frame_bytes = frame_arr.tobytes()
                else:
                    slot_layouts = layouts_by_w[pw_a]
                    if use_gpu_render:
                        frame_t = composite_lyrics_gpu(
                            bd_a.render_bg_gpu(t, cycle_secs),
                            slot_layouts, t, px_a, py_a, pw_a, ph_a, fy_a,
                            inactive_base_alpha=inactive_opacity,
                        )
                        frame_bytes = frame_t
                    else:
                        frame_arr = composite_lyrics_arr(
                            bd_a.render_bg_arr(t, cycle_secs),
                            slot_layouts, t, px_a, py_a, pw_a, ph_a, fy_a,
                            inactive_base_alpha=inactive_opacity,
                        )
                        frame_bytes = frame_arr.tobytes()
            else:
                _, bd, px, py, pw, ph, fy = slots[0]
                if use_gpu_render:
                    frame_t = composite_lyrics_gpu(
                        bd.render_bg_gpu(t, cycle_secs),
                        layouts, t, px, py, pw, ph, fy,
                        inactive_base_alpha=inactive_opacity,
                    )
                    frame_bytes = frame_t
                else:
                    frame_arr = composite_lyrics_arr(
                        bd.render_bg_arr(t, cycle_secs),
                        layouts, t, px, py, pw, ph, fy,
                        inactive_base_alpha=inactive_opacity,
                    )
                    frame_bytes = frame_arr.tobytes()

            if use_gpu_render:
                frame_bytes = gpu_rgb_to_yuv420p_bytes(frame_bytes)
            frame_queue.put(frame_bytes)

            if (f_idx + 1) % (fps * 5) == 0 or f_idx + 1 == total_frames:
                pct = (f_idx + 1) * 100.0 / total_frames
                print(f"[{mode}] Progress: {f_idx + 1}/{total_frames} ({pct:.1f}%)")
    finally:
        frame_queue.put(None)
        writer.join()
        ret = proc.wait()
        if writer_errors:
            raise RuntimeError(f"ffmpeg frame writer failed: {writer_errors[0]}")
        if ret != 0:
            raise RuntimeError(f"ffmpeg exited with code {ret}")

    print(f"[{mode}] Done! Saved to: {output_path}")


def main():
    parser = argparse.ArgumentParser(description="Generate dhamma-player style ambient lyrics video")
    parser.add_argument("--audio", required=True, help="Path to audio file (.mp3, .wav, .m4a)")
    parser.add_argument("--photo", help="Path to photo (if omitted, picks randomly from 02_luangpu_photos)")
    parser.add_argument("--srt", help="Path to .srt file (if omitted, matches audio stem in 03_srt_sub)")
    parser.add_argument("--out-dir", default=str(SCRIPT_DIR / "04_vdo_outputs"))
    parser.add_argument("--mode", choices=["long", "short", "vertical", "both"], default="both")
    parser.add_argument(
        "--theme",
        default="auto",
        help="auto (from photo), random, or one of: " + ", ".join(THEMES.keys()),
    )
    parser.add_argument("--font", help="Path to .ttf font file")
    parser.add_argument("--font-family", default="sarabun", choices=["sarabun", "ibm-plex"])
    parser.add_argument("--font-size", type=int, help="Override font size in px (default: 72)")
    parser.add_argument(
        "--layout",
        default="blend",
        help="Visual layout or comma-separated list of layouts",
    )
    parser.add_argument("--active-color", default="#ffffff")
    parser.add_argument("--active-opacity", type=float, default=0.72)
    parser.add_argument("--inactive-color", default="#605e60")
    parser.add_argument("--inactive-opacity", type=float, default=0.78)
    parser.add_argument("--portrait-opacity", type=float, default=None)
    parser.add_argument("--title", help="Episode title shown on card layouts (default: audio title/filename)")
    parser.add_argument("--speaker", help="Speaker name shown on card layouts (default: audio artist)")
    parser.add_argument("--fps", type=int, default=30)
    parser.add_argument("--cycle-secs", type=float, default=45.0, help="Seconds per theme/layout cycle")
    parser.add_argument("--encoder", choices=["auto", "nvenc", "cpu"], default="auto")
    parser.add_argument("--out-name", default="", help="Custom output filename stem (without extension)")
    parser.add_argument("--suffix", default="", help="Optional filename suffix (e.g. _v3)")
    parser.add_argument("--intro-card", action="store_true", help="Show centered intro title card before target cue, then morph into content layout")
    parser.add_argument("--intro-cue", type=int, default=1, choices=[1, 2, 3], help="Cue number (1, 2, or 3) to transition from intro card into content")
    args = parser.parse_args()

    audio_path = Path(args.audio)
    base_dir = SCRIPT_DIR

    if args.photo:
        photo_paths = [Path(p.strip()) for p in args.photo.split("|") if p.strip()]
        photo_path = photo_paths[0]
    else:
        photos = sorted(
            p for p in (base_dir / "02_luangpu_photos").iterdir()
            if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}
        )
        if not photos:
            raise FileNotFoundError("No photos found in 02_luangpu_photos")
        photo_path = random.choice(photos)
        photo_paths = [photo_path]
    photo_paths = order_photos_for_video(photo_paths)
    photo_path = photo_paths[0]

    if args.srt:
        srt_path = Path(args.srt)
    else:
        srt_path = base_dir / "03_srt_sub" / f"{audio_path.stem}.srt"
        if not srt_path.exists():
            raise FileNotFoundError(f"Matching SRT not found: {srt_path}")

    font_path = find_thai_font(args.font, args.font_family)
    out_dir = Path(args.out_dir)

    out_stem = args.out_name.strip() or audio_path.stem
    modes = ["long", "short"] if args.mode == "both" else [args.mode]
    for m in modes:
        aspect = {"long": "16x9", "short": "1x1", "vertical": "9x16"}[m]
        out_path = out_dir / f"{out_stem}{args.suffix}_{aspect}.mp4"
        generate_video(
            audio_path=audio_path,
            photo_path=photo_path,
            srt_path=srt_path,
            output_path=out_path,
            mode=m,
            theme_name=args.theme,
            font_path=font_path,
            font_size=args.font_size,
            layout=args.layout,
            title=args.title,
            speaker=args.speaker,
            fps=args.fps,
            cycle_secs=args.cycle_secs,
            encoder=args.encoder,
            active_color=args.active_color,
            active_opacity=args.active_opacity,
            inactive_color=args.inactive_color,
            inactive_opacity=args.inactive_opacity,
            portrait_opacity=args.portrait_opacity,
            intro_card=args.intro_card,
            intro_cue=args.intro_cue,
            photo_paths=photo_paths,
        )


if __name__ == "__main__":
    main()
