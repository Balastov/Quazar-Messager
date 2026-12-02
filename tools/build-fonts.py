#!/usr/bin/env python3
"""
Собирает фирменный шрифт Quazar — Onest (Google Fonts, SIL OFL 1.1).

Исходники: скачать Onest с fonts.google.com и распаковать в tools/fonts-src/x/Onest/
  (Onest-VariableFont_wght.ttf, static/Onest-*.ttf, OFL.txt).

Результат:
  web/public/fonts/quazar-onest.woff               — веб и десктоп (web/src/styles/fonts.css)
  mobile/android/app/src/main/res/font/quazar_*.ttf — Android, по файлу на вес (res/font/quazar.xml)
Требуется: pip install fonttools
"""
import shutil
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "tools/fonts-src/x/Onest"
WEB = ROOT / "web/public/fonts"
AND = ROOT / "mobile/android/app/src/main/res/font"

# Латиница (+ Latin Extended-A), кириллица (+ Ґґ), типографика, ₽, €, №, стрелки.
UNICODES = [*range(0x20, 0x180), *range(0x400, 0x460), 0x490, 0x491, *range(0x2000, 0x2070), 0x20BD, 0x20AC,
            0x2116, 0x2122, *range(0x2190, 0x2200), 0x2212]


def cut(path, out, flavor=None):
    font = TTFont(path)
    opt = subset.Options()
    opt.layout_features = ["*"]
    opt.notdef_outline = True
    opt.name_IDs = ["*"]
    opt.flavor = flavor
    sub = subset.Subsetter(opt)
    sub.populate(unicodes=UNICODES)
    sub.subset(font)
    font.flavor = flavor
    return font


def web():
    WEB.mkdir(parents=True, exist_ok=True)
    font = cut(SRC / "Onest-VariableFont_wght.ttf", None, "woff")
    # Интерфейс использует жирность 400–700: остальной диапазон оси убираем, файл меньше.
    font = instantiateVariableFont(font, {"wght": (400, 700)})
    font.flavor = "woff"
    font.save(WEB / "quazar-onest.woff")
    shutil.copy(SRC / "OFL.txt", WEB / "OFL-Onest.txt")


def android():
    AND.mkdir(parents=True, exist_ok=True)
    for weight, style in [(400, "Regular"), (500, "Medium"), (600, "SemiBold"), (700, "Bold")]:
        font = cut(SRC / f"static/Onest-{style}.ttf", None)
        names = font["name"]
        for name_id in (1, 2, 4, 6, 16, 17):
            names.removeNames(nameID=name_id)
        names.setName("Quazar", 1, 3, 1, 0x409)
        names.setName("Bold" if style == "Bold" else "Regular", 2, 3, 1, 0x409)
        names.setName(f"Quazar {style}", 4, 3, 1, 0x409)
        names.setName(f"Quazar-{style}", 6, 3, 1, 0x409)
        names.setName("Quazar", 16, 3, 1, 0x409)
        names.setName(style, 17, 3, 1, 0x409)
        font["OS/2"].usWeightClass = weight
        font.save(AND / f"quazar_{style.lower()}.ttf")


if __name__ == "__main__":
    web()
    android()
    print("ok")
