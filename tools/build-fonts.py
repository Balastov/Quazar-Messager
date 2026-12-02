#!/usr/bin/env python3
"""
Собирает фирменные шрифты Quazar из исходников Google Fonts (SIL OFL 1.1).

Исходники: скачать Michroma и Jura с fonts.google.com и распаковать в tools/fonts-src/x/
  (x/Michroma/Michroma-Regular.ttf, x/Jura/Jura-VariableFont_wght.ttf, x/Jura/static/Jura-*.ttf).

Результат:
  web/public/fonts/quazar-jura.woff, quazar-michroma.woff  — веб и десктоп (styles/fonts.css, unicode-range)
  mobile/android/app/src/main/res/font/quazar_*.ttf          — Android: один объединённый шрифт на вес
Требуется: pip install fonttools
"""
import shutil
import tempfile
from pathlib import Path
from fontTools import subset
from fontTools.merge import Merger
from fontTools.ttLib import TTFont
from fontTools.ttLib.scaleUpem import scale_upem

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "tools/fonts-src/x"
WEB = ROOT / "web/public/fonts"
AND = ROOT / "mobile/android/app/src/main/res/font"
MICHROMA_SCALE = 0.88  # как size-adjust в web/src/styles/fonts.css

LATIN = [*range(0x41, 0x5B), *range(0x61, 0x7B), *range(0xC0, 0xD7), *range(0xD8, 0xF7), *range(0xF8, 0x250)]
REST = [*range(0x20, 0x41), *range(0x5B, 0x61), *range(0x7B, 0xC0), 0xD7, 0xF7, *range(0x400, 0x460),
        0x490, 0x491, *range(0x2000, 0x2070), 0x20BD, 0x2116, 0x2122, *range(0x2190, 0x2200)]


def cut(path, unicodes, features, flavor=None, out=None):
    font = TTFont(path)
    opt = subset.Options()
    opt.layout_features = features
    opt.notdef_outline = True
    opt.name_IDs = ["*"]
    opt.flavor = flavor
    sub = subset.Subsetter(opt)
    sub.populate(unicodes=unicodes)
    sub.subset(font)
    if out:
        font.flavor = flavor
        font.save(out)
    return font


def web():
    WEB.mkdir(parents=True, exist_ok=True)
    cut(SRC / "Jura/Jura-VariableFont_wght.ttf", REST, ["*"], "woff", WEB / "quazar-jura.woff")
    cut(SRC / "Michroma/Michroma-Regular.ttf", LATIN, ["*"], "woff", WEB / "quazar-michroma.woff")
    shutil.copy(SRC / "Jura/OFL.txt", WEB / "OFL-Jura.txt")
    shutil.copy(SRC / "Michroma/OFL.txt", WEB / "OFL-Michroma.txt")


def strip_layout(font):
    for tag in ("GPOS", "GSUB", "GDEF"):
        if tag in font:
            del font[tag]


def android():
    AND.mkdir(parents=True, exist_ok=True)
    TMP = Path(tempfile.mkdtemp())
    mich = cut(SRC / "Michroma/Michroma-Regular.ttf", LATIN, ["kern"])
    scale_upem(mich, round(2000 * MICHROMA_SCALE))  # Jura: 2000 upem; уменьшаем латиницу
    mich["head"].unitsPerEm = 2000
    strip_layout(mich)
    mich.save(TMP / "mich.ttf")
    for weight, style in [(400, "Regular"), (500, "Medium"), (600, "SemiBold"), (700, "Bold")]:
        jura = cut(SRC / f"Jura/static/Jura-{style}.ttf", REST, [])
        strip_layout(jura)
        jura.save(TMP / "jura.ttf")
        merged = Merger().merge([str(TMP / "jura.ttf"), str(TMP / "mich.ttf")])
        names = merged["name"]
        for name_id in (1, 2, 4, 6, 16, 17):
            names.removeNames(nameID=name_id)
        names.setName("Quazar", 1, 3, 1, 0x409)
        names.setName("Bold" if style == "Bold" else "Regular", 2, 3, 1, 0x409)
        names.setName(f"Quazar {style}", 4, 3, 1, 0x409)
        names.setName(f"Quazar-{style}", 6, 3, 1, 0x409)
        names.setName("Quazar", 16, 3, 1, 0x409)
        names.setName(style, 17, 3, 1, 0x409)
        merged["OS/2"].usWeightClass = weight
        merged.save(AND / f"quazar_{style.lower()}.ttf")
    shutil.rmtree(TMP)


if __name__ == "__main__":
    web()
    android()
    print("ok")
