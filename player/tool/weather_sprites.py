#!/usr/bin/env python3
"""Картинки для виджета погоды: крупные цифры и два значка (assets/weather_*.png).

Запуск из папки player: python3 tool/weather_sprites.py (нужен Pillow).
Зачем картинки, а не текст — в комментарии к _Sprites в lib/src/weather_view.dart; размеры ячеек там те же.
"""
from math import cos, sin

from PIL import Image, ImageDraw, ImageFont

EM, W, H, LEFT, BASE = 400, 300, 340, 16, 310
SHEETS = {'Bold': '0123456789:', 'Regular': '0123456789+−°'}

for name, chars in SHEETS.items():
    font = ImageFont.truetype(f'fonts/GolosText-{name}.ttf', EM, layout_engine=ImageFont.Layout.BASIC)
    alpha = Image.new('L', (W * 7, H * 2))
    for i, c in enumerate(chars):
        cell = Image.new('L', (W, H))
        ImageDraw.Draw(cell).text((LEFT, BASE), c, 255, font, anchor='ls')
        x1, y1, x2, y2 = cell.getbbox()
        assert x1 > 0 and y1 > 0 and x2 < W and y2 < H, f'{name} {c}: не помещается в ячейку'
        alpha.paste(cell, (i % 7 * W, i // 7 * H))
    white = Image.new('L', alpha.size, 255)
    Image.merge('LA', (white, alpha)).save(f'assets/weather_{name.lower()}.png', optimize=True)

# Месяц (радиус 32) и молния в квадратах 100×100, как их координаты в _icon.
S, K = 2, 8


def icon(points, color):
    big = Image.new('L', (100 * S * K, 100 * S * K))
    ImageDraw.Draw(big).polygon([(x * S * K, y * S * K) for x, y in points], 255)
    out = Image.new('RGBA', (100 * S, 100 * S), color + (0,))
    out.putalpha(big.resize(out.size, Image.BOX))
    return out


r = 32
arc = [(50 + r * 1.15 * cos(a), 50 + r * 1.15 * sin(a)) for a in (0.35 + (4.36 - 0.35) * i / 200 for i in range(201))]
p0, p1, p2 = arc[-1], (50 - r * 0.35, 50 + r * 0.35), (50 + r * 1.08, 50 + r * 0.394)
curve = [tuple((1 - t) ** 2 * a + 2 * t * (1 - t) * b + t * t * c for a, b, c in zip(p0, p1, p2)) for t in (i / 100 for i in range(101))]
bolt = [(56, 60), (38, 82), (49, 82), (43, 99), (64, 75), (52, 75)]
sheet = Image.new('RGBA', (200 * S, 100 * S))
sheet.paste(icon(arc + curve, (0xF3, 0xEC, 0xD0)), (0, 0))
sheet.paste(icon(bolt, (0xFF, 0xD0, 0x4A)), (100 * S, 0))
sheet.save('assets/weather_icons.png', optimize=True)
