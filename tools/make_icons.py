"""Make the Android app icons and splash screens from icon-512.png.

The version 1 icon (icon-512.png) has its four letters in left-to-right order,
so it reads בשיו instead of וישב. This script cuts the four letters apart and
puts them back right to left (ב at the left, ו at the right), keeping the font,
colours and underline, then writes every size Android needs.

Run from the repository root:  python tools/make_icons.py   (needs Pillow and numpy)
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
RES = ROOT / "app" / "android" / "app" / "src" / "main" / "res"
BLUE = (29, 74, 135)  # #1D4A87

src = Image.open(ROOT / "icon-512.png").convert("RGB")
a = np.asarray(src.convert("L"))

# The letters sit in rows 150-340; the underline is below that, around row 380.
band = a[150:340] > 128
cols = band.sum(0) > 0
glyphs, start = [], None
for x, on in enumerate(cols):
    if on and start is None:
        start = x
    if not on and start is not None:
        glyphs.append((start, x))
        start = None
assert len(glyphs) == 4, f"expected 4 letters, found {glyphs}"

# Left to right in the old icon: vav, yud, shin, beis. Reverse the order.
left = glyphs[0][0]
gaps = [glyphs[i + 1][0] - glyphs[i][1] for i in range(3)]
fixed = Image.new("RGB", src.size, BLUE)
fixed.paste(src.crop((0, 340, 512, 512)), (0, 340))  # underline and bottom margin
x = left
order = list(reversed(glyphs))
for i, (g0, g1) in enumerate(order):
    fixed.paste(src.crop((g0, 150, g1, 340)), (x, 150))
    x += (g1 - g0) + (gaps[::-1][i] if i < 3 else 0)
fixed.save(ROOT / "app" / "icon-512.png")

# White-on-transparent version of the artwork, for the adaptive icon's foreground.
f = np.asarray(fixed).astype(float)
bl = np.array(BLUE, float)
alpha = np.clip((f - bl).max(axis=2) / (255 - bl.min()), 0, 1)
fg = np.zeros((512, 512, 4), np.uint8)
fg[..., :3] = 255
fg[..., 3] = (alpha * 255).round().astype(np.uint8)
fg_img = Image.fromarray(fg, "RGBA")

DENSITY = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
for name, k in DENSITY.items():
    d = RES / f"mipmap-{name}"
    d.mkdir(parents=True, exist_ok=True)
    s = round(48 * k)
    sq = fixed.resize((s, s), Image.LANCZOS)
    sq.save(d / "ic_launcher.png")
    mask = Image.new("L", (s * 4, s * 4), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, s * 4 - 1, s * 4 - 1), fill=255)
    rnd = sq.convert("RGBA")
    rnd.putalpha(mask.resize((s, s), Image.LANCZOS))
    rnd.save(d / "ic_launcher_round.png")
    # Adaptive foreground: 108dp canvas, artwork drawn into the central 72dp.
    c = round(108 * k)
    inner = round(72 * k)
    canvas = Image.new("RGBA", (c, c), (0, 0, 0, 0))
    canvas.paste(fg_img.resize((inner, inner), Image.LANCZOS), ((c - inner) // 2, (c - inner) // 2))
    canvas.save(d / "ic_launcher_foreground.png")

# Splash screens: same size as the ones Capacitor generated, blue with the artwork centred.
for p in RES.glob("drawable*/splash.png"):
    w, h = Image.open(p).size
    s = round(min(w, h) * 0.6)
    img = Image.new("RGB", (w, h), BLUE)
    img.paste(fixed.resize((s, s), Image.LANCZOS), ((w - s) // 2, (h - s) // 2))
    img.save(p)

(RES / "values" / "ic_launcher_background.xml").write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
    '    <color name="ic_launcher_background">#1D4A87</color>\n</resources>\n',
    encoding="utf-8",
)
print("letters found at", glyphs, "-> icons written")
