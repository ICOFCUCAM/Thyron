#!/usr/bin/env python3
"""Writes THYRON's PROVISIONAL application icons (packages/ui/brand/icons/).

The owner has not chosen the logo or palette yet (docs/BRAND.md). Until then
the icon is a plain mark on the provisional theme's accent: a tall,
door-shaped shield (the thyreos the name echoes). Replace the files when the
brand is decided; the web app manifest (pwa.mjs) lists them.

Run: python3 -I packages/ui/brand/make-icons.py   (needs Pillow)
"""
import os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "icons")
ACCENT = "#1f4f8f"   # --thy-color-accent (light) of src/themes/provisional.css
MARK = "#ffffff"     # --thy-color-on-accent (light)


def shield(draw, size, scale):
    """The shield: a rectangle with a rounded top, centred, `scale` of the icon's height."""
    h = size * scale
    w = h * 0.62
    x0, y0 = (size - w) / 2, (size - h) / 2
    r = w / 2
    draw.ellipse([x0, y0, x0 + w, y0 + 2 * r], fill=MARK)
    draw.rectangle([x0, y0 + r, x0 + w, y0 + h], fill=MARK)
    # The boss: a ring in the accent colour, two fifths down.
    cx, cy, br = size / 2, y0 + h * 0.42, w * 0.16
    draw.ellipse([cx - br, cy - br, cx + br, cy + br], fill=ACCENT)


def png(name, size, scale, rounded):
    big = size * 4  # drawn large, then reduced: smooth edges without anti-aliasing support
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if rounded:
        d.rounded_rectangle([0, 0, big - 1, big - 1], radius=big * 0.22, fill=ACCENT)
    else:
        d.rectangle([0, 0, big, big], fill=ACCENT)  # maskable and Apple icons: the platform shapes the corners
    shield(d, big, scale)
    img.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, name), optimize=True)


SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <!-- THYRON provisional icon (packages/ui/brand/make-icons.py): replace when the brand is decided. -->
  <rect width="512" height="512" rx="112.64" fill="{ACCENT}"/>
  <path d="M256 102.4a95.23 95.23 0 0 1 95.23 95.23V409.6H160.77V197.63A95.23 95.23 0 0 1 256 102.4z" fill="{MARK}"/>
  <circle cx="256" cy="231.42" r="30.47" fill="{ACCENT}"/>
</svg>
"""

if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    png("icon-192.png", 192, 0.60, True)
    png("icon-512.png", 512, 0.60, True)
    png("icon-maskable-512.png", 512, 0.50, False)  # the mark inside the 80 % safe zone
    png("apple-touch-icon.png", 180, 0.55, False)
    with open(os.path.join(OUT, "icon.svg"), "w") as f:
        f.write(SVG)
    print("wrote", ", ".join(sorted(os.listdir(OUT))))
