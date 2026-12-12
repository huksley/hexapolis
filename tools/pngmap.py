#!/usr/bin/env python3
"""Pixel dump of a screenshot: colour histogram, off-palette colours and an
ASCII map of a region. Usage:

    python3 tools/pngmap.py shot.png [histogram|map|edge x y w h|tiles]

Decodes the PNG with zlib+struct only (8-bit RGB/RGBA, non-interlaced).
`edge x y w h` counts the pixels of each colour along the rows of a region
(to check 2:1 diamond edges); `tiles` finds the dominant tile colours.
"""
import struct, sys, zlib
from collections import Counter

def _load_palette():
    """The renderer's palette, read from src/render/palette.js."""
    import os, re
    here = os.path.dirname(os.path.abspath(__file__))
    text = open(os.path.join(here, '..', 'src', 'render', 'palette.js')).read()
    body = text[text.index('export const PALETTE'):text.index('});', text.index('export const PALETTE'))]
    pal = {}
    for name, hexv in re.findall(r"(\w+):\s*'(#[0-9a-fA-F]{6})'", body):
        pal[name] = hexv.lower()
    return pal

PALETTE = _load_palette()
NAME = {v.lower(): k for k, v in PALETTE.items()}
PALETTE_COLORS = set(NAME)


def decode(path):
    data = open(path, 'rb').read()
    assert data[:8] == b'\x89PNG\r\n\x1a\n', 'not a PNG'
    pos, idat, w, h, ct, bd = 8, b'', 0, 0, 0, 0
    while pos < len(data):
        ln, = struct.unpack('>I', data[pos:pos + 4])
        typ = data[pos + 4:pos + 8]
        body = data[pos + 8:pos + 8 + ln]
        if typ == b'IHDR':
            w, h, bd, ct = struct.unpack('>IIBB', body[:10])
        elif typ == b'IDAT':
            idat += body
        pos += 12 + ln
    assert bd == 8 and ct in (2, 6), f'unsupported PNG: bit depth {bd}, colour type {ct}'
    bpp = 4 if ct == 6 else 3
    raw = zlib.decompress(idat)
    stride = w * bpp
    out = bytearray(h * stride)
    prev = bytearray(stride)
    p = 0
    for y in range(h):
        f = raw[p]; p += 1
        line = bytearray(raw[p:p + stride]); p += stride
        if f == 1:
            for i in range(bpp, stride):
                line[i] = (line[i] + line[i - bpp]) & 255
        elif f == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 255
        elif f == 3:
            for i in range(stride):
                a = line[i - bpp] if i >= bpp else 0
                line[i] = (line[i] + ((a + prev[i]) >> 1)) & 255
        elif f == 4:
            for i in range(stride):
                a = line[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pr) & 255
        out[y * stride:(y + 1) * stride] = line
        prev = line
    return w, h, bpp, bytes(out)


def pixel(img, x, y):
    w, h, bpp, data = img
    i = (y * w + x) * bpp
    return '#%02x%02x%02x' % (data[i], data[i + 1], data[i + 2]), data[i + 3] if bpp == 4 else 255


def main():
    cmd = sys.argv[2] if len(sys.argv) > 2 else 'histogram'
    img = decode(sys.argv[1])
    w, h = img[0], img[1]
    print(f'{w}x{h}')
    if cmd == 'histogram':
        c = Counter(pixel(img, x, y)[0] for y in range(0, h, 2) for x in range(0, w, 2))
        total = sum(c.values())
        off = 0
        for colour, n in c.most_common(40):
            name = NAME.get(colour, 'OFF-PALETTE' if colour not in ('#153350',) else 'sky')
            if name == 'OFF-PALETTE': off += n
            print(f'{colour} {name:14s} {100 * n / total:5.1f}%')
        print(f'off-palette: {100 * off / total:.1f}% of sampled pixels (shadows, night shade, anti-aliasing)')
    elif cmd == 'map':
        x0, y0, mw, mh = map(int, sys.argv[3:7])
        step = int(sys.argv[7]) if len(sys.argv) > 7 else 1
        # Ground letters by palette name; shaded faces and everything else
        # by colour family: walls/roofs #, glass/water-blue b, dark o, warm
        # (lit windows, sand, gold) w, roads/curbs =, foliage v.
        LETTER = {'grass': '.', 'grassAlt': ',', 'grassLight': ':', 'grassDark': ';', 'forest': 'f', 'forestDark': 'F', 'forestLight': 'L',
                  'sand': 's', 'sandDark': 'x', 'rock': 'r', 'rockDark': 'k', 'rockLight': 'K', 'water': '~', 'waterDark': 'v', 'waterDeep': 'p', 'wave': 'w',
                  'road': '#', 'curb': '=', 'lane': '-', 'trunk': 't'}
        FAM = {}
        def family(colour):
            if colour in FAM: return FAM[colour]
            r, g, b = int(colour[1:3], 16), int(colour[3:5], 16), int(colour[5:7], 16)
            if colour == '#153350': ch = ' '
            elif r > 200 and g > 180 and b < 140: ch = 'w'
            elif b > r + 30 and b > g + 30: ch = 'b'
            elif r < 70 and g < 90 and b < 100: ch = 'o'
            elif g > r + 30 and g > b + 30: ch = 'v'
            elif abs(r - g) < 14 and abs(g - b) < 14 and 70 < r < 110: ch = '='
            else: ch = '#'
            FAM[colour] = ch
            return ch
        def ch(colour):
            return LETTER.get(NAME.get(colour), family(colour))
        for y in range(y0, y0 + mh, step):
            print(''.join(ch(pixel(img, x, y)[0]) for x in range(x0, x0 + mw, step)))
    elif cmd == 'edge':
        x0, y0, ew, eh = map(int, sys.argv[3:7])
        for y in range(y0, y0 + eh):
            row = Counter(pixel(img, x, y)[0] for x in range(x0, x0 + ew))
            print(y, ' '.join(f'{NAME.get(c, c)}:{n}' for c, n in row.most_common(6)))


if __name__ == '__main__':
    main()
