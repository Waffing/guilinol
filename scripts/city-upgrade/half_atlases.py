#!/usr/bin/env python3
"""Half-size fascia atlases for phones (IDOK-481): 6x16 cells, 640x160 -> 320x80.

Each cell is resampled on its own, so a Lanczos kernel never mixes two neighbouring shops.
Run after generate_sign_atlases.py (which calls it) or alone to rebuild from the committed atlases.
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image

COLS, ROWS = 6, 16


def half(source: Image.Image) -> Image.Image:
    w, h = source.width // COLS, source.height // ROWS
    out = Image.new("RGB", (source.width // 2, source.height // 2))
    for row in range(ROWS):
        for col in range(COLS):
            cell = source.crop((col * w, row * h, (col + 1) * w, (row + 1) * h))
            out.paste(cell.resize((w // 2, h // 2), Image.Resampling.LANCZOS), (col * w // 2, row * h // 2))
    return out


def write(out_dir: Path) -> None:
    for name, quality in (("shop-fascias", 93), ("shop-fascias-emit", 88)):
        half(Image.open(out_dir / f"{name}.webp").convert("RGB")).save(out_dir / f"{name}-half.webp", quality=quality, method=6)


if __name__ == "__main__":
    write(Path(__file__).resolve().parents[2] / "public/city-upgrade")
