"""The extension's icons, in the same shape as the rest of the app suite.

A #3b5bdb tile filling the whole square with its corners rounded to 42/192 of
the width, and one white mark in the middle: a play triangle up against a bar,
"skip ahead". The blue is a constant, never the system accent, so the icon is
the same whatever Windows' accent was on the day it was drawn.

    python make_icons.py     # rewrite icons/icon-*.png

Pillow draws hard pixel edges, so each size is drawn four times larger and
scaled down. Sizes are drawn one by one rather than shrunk from the biggest:
at toolbar size the bar is widened and pulled away from the triangle, or the
two run together into a blob.
"""

from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
ICONS = HERE / "icons"

BLUE = (59, 91, 219, 255)      # #3b5bdb
WHITE = (255, 255, 255, 255)
VIEWBOX = 192
TILE_CORNER = 42               # of VIEWBOX

# The toolbar button (16, and 32 on high-DPI screens), the extensions page (48)
# and the install dialog and web store (128).
SIZES = (16, 32, 48, 128)


def rounded_triangle(draw, points, radius, fill):
    """Fill a triangle whose corners are rounded by `radius`.

    Pillow has no rounded polygon, so this shrinks the triangle towards its
    incentre by `radius`, fills that, and traces it with a round pen
    2 * `radius` wide, which grows it back to full size with round corners.
    """
    a = math.dist(points[1], points[2])
    b = math.dist(points[0], points[2])
    c = math.dist(points[0], points[1])
    perimeter = a + b + c
    cx = (a * points[0][0] + b * points[1][0] + c * points[2][0]) / perimeter
    cy = (a * points[0][1] + b * points[1][1] + c * points[2][1]) / perimeter
    (x0, y0), (x1, y1), (x2, y2) = points
    area = abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)) / 2
    scale = 1 - radius / (2 * area / perimeter)

    inner = [(cx + (x - cx) * scale, cy + (y - cy) * scale) for x, y in points]
    draw.polygon(inner, fill=fill)
    draw.line(inner + inner[:1], fill=fill, width=round(2 * radius), joint="curve")
    for x, y in inner:
        draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=fill)


def render_icon(size: int):
    """The icon as a square RGBA Pillow image, `size` pixels across."""
    supersample = 4
    big = size * supersample
    k = big / VIEWBOX

    image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((0, 0, big - 1, big - 1), radius=round(TILE_CORNER * k), fill=BLUE)

    # Both marks span about 55-60% of the tile, and sit a little right of
    # centre so the triangle's weight, not its bounding box, is centred.
    if size <= 24:
        triangle = [(44, 50), (44, 142), (122, 96)]
        bar = (134, 50, 158, 142)
        corner = 6
    else:
        triangle = [(48, 52), (48, 140), (128, 96)]
        bar = (134, 52, 152, 140)
        corner = 8

    rounded_triangle(draw, [(x * k, y * k) for x, y in triangle], corner * k, WHITE)
    draw.rounded_rectangle(tuple(v * k for v in bar), radius=round(corner * k), fill=WHITE)

    resample = getattr(Image, "Resampling", Image).LANCZOS
    return image.resize((size, size), resample)


def write_icons(folder: Path = ICONS) -> list[Path]:
    folder.mkdir(parents=True, exist_ok=True)
    written = []
    for size in SIZES:
        target = folder / f"icon-{size}.png"
        render_icon(size).save(target, format="PNG", optimize=True)
        written.append(target)
    return written


if __name__ == "__main__":
    for written in write_icons():
        print(f"wrote {written.relative_to(HERE)}")
