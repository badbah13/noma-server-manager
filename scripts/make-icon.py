#!/usr/bin/env python3
"""Draws the Noma app icon and writes the files the desktop build uses.

The mark is the app's own "status block" sign: a hollow square block with a
solid copper block inside, on a dark stone tile.

Outputs:
  apps/desktop/build/icon.ico          multi-size Windows icon (exe, window, installer)
  apps/desktop/build/icon.png          1024 px master
  apps/desktop/assets/icon.png         512 px copy packaged for the BrowserWindow icon

Run: python scripts/make-icon.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "apps" / "desktop" / "build"
ASSETS = ROOT / "apps" / "desktop" / "assets"

TILE = (20, 25, 23, 255)        # ink stone, same family as the app sidebar
EDGE = (52, 63, 59, 255)        # hairline tile edge
RING = (232, 236, 233, 255)     # off-white primary ink
COPPER = (208, 138, 74, 255)    # the one accent

MASTER = 1024


def draw(size: int) -> Image.Image:
    s = size
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # Tile: rounded square with a hairline edge.
    inset = round(s * 0.035)
    radius = round(s * 0.22)
    edge = max(1, round(s * 0.018))
    d.rounded_rectangle([inset, inset, s - inset - 1, s - inset - 1], radius=radius, fill=TILE, outline=EDGE, width=edge)

    # Hollow status block: a square ring in off-white.
    outer = round(s * 0.64)
    o0 = (s - outer) // 2
    o1 = o0 + outer
    r_out = round(s * 0.045)
    stroke = round(s * 0.092)
    d.rounded_rectangle([o0, o0, o1, o1], radius=r_out, fill=RING)

    # Punch the hollow centre with the tile colour.
    inner = outer - 2 * stroke
    i0 = o0 + stroke
    d.rounded_rectangle([i0, i0, i0 + inner, i0 + inner], radius=max(1, round(r_out * 0.35)), fill=TILE)

    # Solid copper block in the centre.
    copper = round(s * 0.30)
    c0 = (s - copper) // 2
    d.rounded_rectangle([c0, c0, c0 + copper, c0 + copper], radius=max(1, round(s * 0.03)), fill=COPPER)

    return img


def main() -> None:
    BUILD.mkdir(parents=True, exist_ok=True)
    ASSETS.mkdir(parents=True, exist_ok=True)

    master = draw(MASTER)
    master.save(BUILD / "icon.png")

    # Small sizes are drawn at 4x and reduced for clean edges.
    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    frames = []
    for n in sizes:
        hi = draw(n * 4).resize((n, n), Image.LANCZOS)
        frames.append(hi)

    # ICO with the 256 frame first so Windows shows the large icon in Explorer.
    frames_desc = list(reversed(frames))
    frames_desc[0].save(
        BUILD / "icon.ico",
        format="ICO",
        sizes=[(n, n) for n in reversed(sizes)],
        append_images=frames_desc[1:],
    )

    master.resize((512, 512), Image.LANCZOS).save(ASSETS / "icon.png")

    print("Wrote apps/desktop/build/icon.ico, apps/desktop/build/icon.png, apps/desktop/assets/icon.png")


if __name__ == "__main__":
    main()
