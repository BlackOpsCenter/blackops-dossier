#!/usr/bin/env python3
"""Renders the BlackOps brand mark for the extension: lucide's SatelliteDish
(ISC), white on the amber 500 to orange 600 tile, the same mark BlackOps
Center uses in its header and app icons. Needs cairosvg.

    python3 scripts/make-icons.py
"""
import os
import cairosvg

HERE = os.path.dirname(os.path.abspath(__file__))
MEDIA = os.path.join(HERE, "..", "media")

PATHS = [
    "M4 10a7.31 7.31 0 0 0 10 10Z",
    "m9 15 3-3",
    "M17 13a6 6 0 0 0-6-6",
    "M21 13A10 10 0 0 0 11 3",
]
AMBER_500 = "#F59E0B"
ORANGE_600 = "#EA580C"
GLYPH = 0.72


def glyph(color, width=2):
    body = "".join(f'<path d="{d}"/>' for d in PATHS)
    return (f'<g fill="none" stroke="{color}" stroke-width="{width}" '
            f'stroke-linecap="round" stroke-linejoin="round">{body}</g>')


def tile(size, radius):
    g = size * GLYPH
    off = (size - g) / 2
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="{AMBER_500}"/><stop offset="1" stop-color="{ORANGE_600}"/>
</linearGradient></defs>
<rect width="{size}" height="{size}" rx="{radius}" fill="url(#g)"/>
<g transform="translate({off} {off}) scale({g / 24})">{glyph('#FFFFFF')}</g>
</svg>"""


def write(name, text):
    with open(os.path.join(MEDIA, name), "w") as f:
        f.write(text)


if __name__ == "__main__":
    svg = tile(256, 56)
    write("logo.svg", svg + "\n")
    cairosvg.svg2png(bytestring=svg.encode(), write_to=os.path.join(MEDIA, "icon.png"),
                     output_width=256, output_height=256)
    # Title-bar button glyphs, 16 px, tinted for light and dark themes.
    for theme, color in (("light", "#424242"), ("dark", "#C5C5C5")):
        write(f"dossier-{theme}.svg",
              f'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24">{glyph(color)}</svg>\n')
    print("wrote media/icon.png, logo.svg and title-bar glyphs")
