"""Render the Quitsies «Донат» sign into the static icon files (Ф1 §1).

    python scripts/gen_brand_icons.py          # from frontend/

Rebuilds public/{icon.svg, favicon.ico, apple-touch-icon.png, icon-192.png, icon-512.png,
icon-maskable-512.png}. Committed alongside the binaries it produces so the next brand change is
an edit here rather than an afternoon in a raster editor — the PNGs are build output that happens
to live in git because the app ships them unhashed.

Why hand-rolled rasterising rather than a library: this host has Pillow and numpy and nothing that
speaks SVG (no cairosvg, no resvg, no sharp), and pulling a renderer in for six files is a heavier
dependency than the ~80 lines of geometry below. The only SVG feature the mark uses beyond lines
is the elliptical arc, and its endpoint→centre parameterisation is fully specified (SVG 1.1
Appendix F.6.5), so the arcs are exact rather than eyeballed.

Antialiasing is 8x supersampling of the coverage masks, downsampled with a box filter. The coral
tile gradient is computed at final size (it has no edges to alias).

Everything below reads its values from the SAME places the app does — the paths from
src/components/BrandMark.tsx, the colours from tokens.build.json — so a token edit cannot leave
the icons behind.
"""

from __future__ import annotations

import json
import math
import re
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
FRONTEND = HERE.parent
PUBLIC = FRONTEND / "public"

# --------------------------------------------------------------------------- #
# Inputs: the paths and the colours, read from the files the app itself reads.
# --------------------------------------------------------------------------- #
BRAND_MARK_TSX = FRONTEND / "src" / "components" / "BrandMark.tsx"
TOKENS_JSON = FRONTEND / "tokens.build.json"

VIEWBOX = 48.0


def read_paths() -> dict[str, str]:
    """RING / WEDGE / KNIFE, lifted from BrandMark.tsx so there is one copy of the geometry."""
    source = BRAND_MARK_TSX.read_text(encoding="utf-8")
    out: dict[str, str] = {}
    for name in ("RING", "WEDGE", "KNIFE"):
        match = re.search(rf'^const {name} =\s*\n?\s*"([^"]+)";', source, re.M)
        if not match:
            raise SystemExit(f"could not find the {name} path in {BRAND_MARK_TSX.name}")
        out[name] = match.group(1)
    return out


def read_brand_colors() -> dict[str, tuple[int, int, int]]:
    """--brand-* from the token source, converted OKLCH -> sRGB."""
    tokens = json.loads(TOKENS_JSON.read_text(encoding="utf-8"))["brand"]
    return {
        key: oklch_to_srgb(tokens[key]["$value"])
        for key in ("from", "to", "on", "segment")
    }


def oklch_to_srgb(value: str) -> tuple[int, int, int]:
    """`oklch(64% 0.170 34)` -> (224, 93, 64). Verified against the two hexes already in the repo."""
    match = re.fullmatch(r"oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+)\s*\)", value.strip())
    if not match:
        raise SystemExit(f"cannot parse colour {value!r}")
    lightness = float(match.group(1)) / 100.0
    chroma = float(match.group(2))
    hue = math.radians(float(match.group(3)))

    a = chroma * math.cos(hue)
    b = chroma * math.sin(hue)
    l_ = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
    m_ = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
    s_ = (lightness - 0.0894841775 * a - 1.2914855480 * b) ** 3

    linear = (
        4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
        -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
        -0.0041960863 * l_ - 0.7034186147 * m_ + 1.7076147010 * s_,
    )

    def encode(x: float) -> int:
        x = min(1.0, max(0.0, x))
        srgb = 12.92 * x if x <= 0.0031308 else 1.055 * x ** (1 / 2.4) - 0.055
        return round(srgb * 255)

    return tuple(encode(c) for c in linear)  # type: ignore[return-value]


# --------------------------------------------------------------------------- #
# SVG path -> polygon. Supports exactly what the mark uses: M, L, A, Z — ABSOLUTE only.
#
# Absolute-only is enforced, not assumed. The lowercase (relative) commands mean something
# genuinely different, and reading them as absolute would not fail — it would rasterise a
# different shape, quietly, into six committed binaries. Since read_paths() lifts the geometry
# straight out of BrandMark.tsx, that is one careless `m` away from shipping a wrong icon.
# --------------------------------------------------------------------------- #
TOKEN = re.compile(r"([A-Za-z])|(-?\d*\.?\d+)")
ABSOLUTE = {"M", "L", "A", "Z"}


def flatten_path(d: str, steps_per_arc: int = 240) -> list[tuple[float, float]]:
    tokens = [t[0] or t[1] for t in TOKEN.findall(d)]
    points: list[tuple[float, float]] = []
    i = 0
    cur = (0.0, 0.0)
    command = None
    while i < len(tokens):
        token = tokens[i]
        if token.isalpha():
            if token not in ABSOLUTE:
                raise SystemExit(
                    f"path command {token!r} in {d!r} is not supported: this renderer handles "
                    f"absolute M/L/A/Z only, and would read a relative command as absolute"
                )
            command = token
            i += 1
            if command == "Z":
                continue
        if command is None:
            # `""` used to sit here as the initial value, and `"" in "Mm"` is True in Python — so
            # a path starting with a number was silently parsed as an implicit moveto.
            raise SystemExit(f"path {d!r} starts with data before any command")
        if command == "M":
            cur = (float(tokens[i]), float(tokens[i + 1]))
            points.append(cur)
            i += 2
        elif command == "L":
            cur = (float(tokens[i]), float(tokens[i + 1]))
            points.append(cur)
            i += 2
        elif command == "A":
            rx, ry = float(tokens[i]), float(tokens[i + 1])
            rotation = float(tokens[i + 2])
            large_arc = bool(int(float(tokens[i + 3])))
            sweep = bool(int(float(tokens[i + 4])))
            end = (float(tokens[i + 5]), float(tokens[i + 6]))
            points.extend(arc_points(cur, rx, ry, rotation, large_arc, sweep, end, steps_per_arc))
            cur = end
            i += 7
    return points


def arc_points(
    start: tuple[float, float],
    rx: float,
    ry: float,
    rotation_deg: float,
    large_arc: bool,
    sweep: bool,
    end: tuple[float, float],
    steps: int,
) -> list[tuple[float, float]]:
    """SVG 1.1 F.6.5 endpoint -> centre parameterisation, then sampled."""
    x1, y1 = start
    x2, y2 = end
    if (x1, y1) == (x2, y2):
        return []

    phi = math.radians(rotation_deg)
    cos_phi, sin_phi = math.cos(phi), math.sin(phi)

    dx2, dy2 = (x1 - x2) / 2.0, (y1 - y2) / 2.0
    x1p = cos_phi * dx2 + sin_phi * dy2
    y1p = -sin_phi * dx2 + cos_phi * dy2

    rx, ry = abs(rx), abs(ry)
    # F.6.6: scale the radii up if they cannot span the chord. The mark relies on this — its
    # radii are a hair small for the chords, which is what fixes the centres.
    lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
    if lam > 1:
        scale = math.sqrt(lam)
        rx *= scale
        ry *= scale

    num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
    den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
    factor = math.sqrt(max(0.0, num / den))
    if large_arc == sweep:
        factor = -factor
    cxp = factor * rx * y1p / ry
    cyp = -factor * ry * x1p / rx

    cx = cos_phi * cxp - sin_phi * cyp + (x1 + x2) / 2.0
    cy = sin_phi * cxp + cos_phi * cyp + (y1 + y2) / 2.0

    def angle(ux: float, uy: float, vx: float, vy: float) -> float:
        dot = ux * vx + uy * vy
        norm = math.hypot(ux, uy) * math.hypot(vx, vy)
        value = max(-1.0, min(1.0, dot / norm))
        sign = -1.0 if (ux * vy - uy * vx) < 0 else 1.0
        return sign * math.acos(value)

    theta1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry)
    delta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry)
    if not sweep and delta > 0:
        delta -= 2 * math.pi
    elif sweep and delta < 0:
        delta += 2 * math.pi

    out = []
    for step in range(1, steps + 1):
        theta = theta1 + delta * (step / steps)
        px = cos_phi * rx * math.cos(theta) - sin_phi * ry * math.sin(theta) + cx
        py = sin_phi * rx * math.cos(theta) + cos_phi * ry * math.sin(theta) + cy
        out.append((px, py))
    return out


# --------------------------------------------------------------------------- #
# Rasterising
# --------------------------------------------------------------------------- #
SS = 8  # supersampling factor


def coverage(polys: list[list[tuple[float, float]]], size: int, outline_width: float = 0.0) -> Image.Image:
    """An antialiased L-mode coverage mask of `polys`, given in viewBox units."""
    big = size * SS
    scale = big / VIEWBOX
    mask = Image.new("L", (big, big), 0)
    draw = ImageDraw.Draw(mask)
    for poly in polys:
        pts = [(x * scale, y * scale) for x, y in poly]
        draw.polygon(pts, fill=255)
        if outline_width:
            # Round joins so the knife's point does not square off.
            draw.line(pts + [pts[0]], fill=255, width=max(1, round(outline_width * scale)), joint="curve")
    return mask.resize((size, size), Image.LANCZOS)


def tile_gradient(size: int, start: tuple[int, int, int], end: tuple[int, int, int]) -> Image.Image:
    """CSS `linear-gradient(150deg, start, end)`: 0deg points up, angles run clockwise."""
    angle = math.radians(150.0)
    dx, dy = math.sin(angle), -math.cos(angle)  # 150deg -> right and down
    xs = (np.arange(size) + 0.5) / size
    grid_x, grid_y = np.meshgrid(xs, xs)
    t = grid_x * dx + grid_y * dy
    t = (t - t.min()) / (t.max() - t.min())
    channels = [
        (start[c] + (end[c] - start[c]) * t).clip(0, 255).astype(np.uint8) for c in range(3)
    ]
    return Image.fromarray(np.dstack(channels), "RGB")


def rounded_mask(size: int, radius_ratio: float) -> Image.Image:
    big = size * SS
    mask = Image.new("L", (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, big - 1, big - 1), radius=round(big * radius_ratio), fill=255
    )
    return mask.resize((size, size), Image.LANCZOS)


def render(size: int, *, radius_ratio: float, glyph_scale: float, colors) -> Image.Image:
    """The tile with the mark centred on it. radius_ratio 0 -> a full-bleed square."""
    paths = read_paths()
    ink = [flatten_path(paths["RING"])]
    knife = [flatten_path(paths["KNIFE"])]
    wedge = [flatten_path(paths["WEDGE"])]

    glyph_px = round(size * glyph_scale)
    ink_mask = coverage(ink, glyph_px)
    knife_mask = coverage(knife, glyph_px, outline_width=1.5)
    wedge_mask = coverage(wedge, glyph_px)

    # Ring and knife share the ink colour and never overlap, so one mask carries both.
    ink_mask = Image.fromarray(
        np.maximum(np.asarray(ink_mask), np.asarray(knife_mask)), "L"
    )
    # The lifted wedge is drawn at 0.85, exactly as паттерн 18 specifies.
    wedge_mask = Image.fromarray((np.asarray(wedge_mask) * 0.85).astype(np.uint8), "L")

    tile = tile_gradient(size, colors["from"], colors["to"]).convert("RGBA")
    offset = ((size - glyph_px) // 2, (size - glyph_px) // 2)
    tile.paste(Image.new("RGBA", (glyph_px, glyph_px), colors["on"] + (255,)), offset, ink_mask)
    tile.paste(Image.new("RGBA", (glyph_px, glyph_px), colors["segment"] + (255,)), offset, wedge_mask)

    if radius_ratio > 0:
        tile.putalpha(rounded_mask(size, radius_ratio))
    return tile


SVG_TEMPLATE = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48" role="img" aria-label="Quitsies">
  <!-- The «Донат» sign on the brand tile (Ф1). Geometry: src/components/BrandMark.tsx.
       Colours: --brand-* in tokens.build.json, converted to sRGB — an SVG favicon has to be
       self-contained, so the values are baked, not var()-referenced. Regenerate both this file
       and the PNGs with `python scripts/gen_brand_icons.py`. -->
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="1" y2="1.732" gradientUnits="objectBoundingBox">
      <stop offset="0" stop-color="{from_hex}"/>
      <stop offset="1" stop-color="{to_hex}"/>
    </linearGradient>
  </defs>
  <rect width="48" height="48" rx="12.5" fill="url(#tile)"/>
  <g transform="translate(24 24) scale({glyph_scale}) translate(-24 -24)">
    <path d="{ring}" fill="{on_hex}"/>
    <path d="{wedge}" fill="{segment_hex}" fill-opacity="0.85"/>
    <path d="{knife}" fill="{on_hex}" stroke="{on_hex}" stroke-width="1.5" stroke-linejoin="round"/>
  </g>
</svg>
"""


def main() -> None:
    colors = read_brand_colors()
    paths = read_paths()
    as_hex = {k: "#%02X%02X%02X" % v for k, v in colors.items()}

    # --- vector -------------------------------------------------------------
    (PUBLIC / "icon.svg").write_text(
        SVG_TEMPLATE.format(
            from_hex=as_hex["from"],
            to_hex=as_hex["to"],
            on_hex=as_hex["on"],
            segment_hex=as_hex["segment"],
            glyph_scale=0.64,
            ring=paths["RING"],
            wedge=paths["WEDGE"],
            knife=paths["KNIFE"],
        ),
        encoding="utf-8",
    )

    # --- raster -------------------------------------------------------------
    # `any` icons and the favicon keep the rounded tile (transparent corners), matching what they
    # were before. `maskable` and the apple-touch icon are full-bleed squares: Android applies its
    # own mask to the first, iOS rounds the second itself, and a pre-rounded square inside either
    # gets clipped twice.
    #
    # The glyph is smaller on the maskable one: Android may crop to a circle inscribed in the
    # middle 80%, so the mark has to sit inside that safe zone rather than fill the square.
    for name, size, radius, glyph in [
        ("icon-192.png", 192, 12.5 / 48, 0.64),
        ("icon-512.png", 512, 12.5 / 48, 0.64),
        ("icon-maskable-512.png", 512, 0.0, 0.46),
        ("apple-touch-icon.png", 180, 0.0, 0.64),
    ]:
        image = render(size, radius_ratio=radius, glyph_scale=glyph, colors=colors)
        if name == "apple-touch-icon.png":
            image = image.convert("RGB")  # iOS composites onto black otherwise
        image.save(PUBLIC / name)
        print(f"wrote public/{name} ({size}x{size})")

    # .ico with the three sizes a browser actually asks for. 16px is the reason the mark is
    # filled rather than stroked — its counter has to survive down there.
    ico = render(64, radius_ratio=12.5 / 48, glyph_scale=0.64, colors=colors)
    ico.save(PUBLIC / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])
    print("wrote public/favicon.ico (16/32/48)")
    print("wrote public/icon.svg")


if __name__ == "__main__":
    main()
