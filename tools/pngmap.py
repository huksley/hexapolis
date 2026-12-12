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

PALETTE = {
    'grass': '#6ab04c', 'grassLight': '#7bc35a', 'grassAlt': '#5e9d42', 'grassDark': '#4e8a37',
    'forest': '#3d7a3a', 'forestDark': '#356b33', 'forestLight': '#5a9a4f',
    'sand': '#e8d5a3', 'sandDark': '#d9c28b', 'rock': '#9a9a9a', 'rockDark': '#7d7d7d', 'rockLight': '#b5b5b5',
    'water': '#4a90d9', 'waterDark': '#3d7fc2', 'waterDeep': '#2f6aa8', 'wave': '#9cc8ee',
    'road': '#5b5b60', 'curb': '#77777c', 'lane': '#e9d56b',
    'pavement': '#b9b4a8', 'pavementDark': '#a8a397',
    'roofRed': '#b5453a', 'roofRedDark': '#8f342c', 'roofBlue': '#4f6f8f', 'roofBlueDark': '#3d5a75',
    'wallCream': '#efe3c8', 'wallCreamMid': '#d6c8a8', 'wallCreamShade': '#b9ab8c',
    'wallWhite': '#f7f3ea', 'wallWhiteMid': '#ddd8cd', 'wallWhiteShade': '#bfbab0',
    'brick': '#a8453a', 'brickDark': '#8a372e', 'brickShade': '#6b2a23',
    'glass': '#a9cfe6', 'glassDim': '#8ea3b1', 'glassDark': '#5d84a6', 'windowLit': '#ffd97a', 'windowDark': '#2a3140',
    'steel': '#8d949c', 'steelDark': '#6b727a', 'gold': '#d8b24a', 'goldDark': '#b08c2e',
    'copper': '#5f9a8c', 'copperDark': '#3f7468', 'foliage': '#3f8f3a', 'foliageDark': '#2f6f2c', 'trunk': '#6b4a2b',
    'outline': '#1f1f26', 'zoneResidential': '#3f9e4d', 'zoneCommercial': '#2f6fd0', 'zoneIndustrial': '#d2a018',
}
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
        chars = {'#6ab04c': '.', '#5e9d42': ',', '#4a90d9': '~', '#3d7a3a': 'f', '#356b33': 'F', '#e8d5a3': 's', '#9a9a9a': 'r',
                 '#5b5b60': '#', '#77777c': '=', '#e9d56b': '-', '#6b4a2b': 't', '#5a9a4f': 'L', '#356b33': 'D', '#9cc8ee': 'w', '#3d7fc2': 'v', '#2f6aa8': 'p', '#d9c28b': 'x', '#7d7d7d': 'k', '#b5b5b5': 'K', '#b5453a': 'r', '#d8b24a': 'g', '#f7f3ea': 'W', '#5f9a8c': 'c', '#153350': ' ', '#3f9e4d': 'R', '#2f6fd0': 'C', '#d2a018': 'I'}
        # Unknown palette colours are drawn as a letter by colour family, so
        # buildings, vehicles and zone strips are told apart in the map:
        # walls/roofs #, glass/water-blue b, outlines o, lit windows/warm w,
        # roads/curbs =, everything else ?.
        def family(colour):
            r, g, b = int(colour[1:3], 16), int(colour[3:5], 16), int(colour[5:7], 16)
            if r > 200 and g > 180 and b < 140: return 'w'
            if b > r + 30 and b > g + 30: return 'b'
            if r < 60 and g < 60 and b < 80: return 'o'
            return '#'
        for y in range(y0, y0 + mh, step):
            print(''.join(chars.get(pixel(img, x, y)[0]) or family(pixel(img, x, y)[0]) for x in range(x0, x0 + mw, step)))
    elif cmd == 'edge':
        x0, y0, ew, eh = map(int, sys.argv[3:7])
        for y in range(y0, y0 + eh):
            row = Counter(pixel(img, x, y)[0] for x in range(x0, x0 + ew))
            print(y, ' '.join(f'{NAME.get(c, c)}:{n}' for c, n in row.most_common(6)))


if __name__ == '__main__':
    main()
