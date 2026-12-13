#!/usr/bin/env python3
"""ASCII eye for a screenless bee: renders a crop of a PNG as text.

    python3 tools/eye/eye.py <png> x y w h [cols] [mode]

The crop (x, y, w, h in px) is resampled to `cols` characters; rows are
squashed 2:1 (a terminal cell is about twice as tall as wide). mode:
    hue    (default) one letter per colour family; upper case = light,
           lower case = dark. R red, O orange, Y yellow, G green, C cyan,
           B blue, P pink/purple, W light grey, N mid grey, K dark,
           '.' sky (#153350).
    lum    luminance ramp " .:-=+*#%@"
"""
import struct, sys, zlib

def decode(path):
    data = open(path, 'rb').read()
    pos, idat, w, h, ct = 8, b'', 0, 0, 0
    while pos < len(data):
        ln, = struct.unpack('>I', data[pos:pos + 4])
        typ = data[pos + 4:pos + 8]
        body = data[pos + 8:pos + 8 + ln]
        if typ == b'IHDR':
            w, h, bd, ct = struct.unpack('>IIBB', body[:10])
        elif typ == b'IDAT':
            idat += body
        pos += 12 + ln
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

def px(img, x, y):
    w, h, bpp, d = img
    i = (y * w + x) * bpp
    return d[i], d[i + 1], d[i + 2]

def hue_char(r, g, b):
    if abs(r - 21) < 6 and abs(g - 51) < 6 and abs(b - 80) < 6:
        return '.'
    mx, mn = max(r, g, b), min(r, g, b)
    l = (0.3 * r + 0.59 * g + 0.11 * b) / 255
    if mx - mn < 18:
        ch = 'W' if l > 0.72 else ('K' if l < 0.33 else 'N')
    else:
        if mx == r:
            ch = 'Y' if g > r * 0.72 else ('O' if g > r * 0.45 else 'R')
        elif mx == g:
            ch = 'G' if b < g * 0.8 else 'C'
        else:
            ch = 'P' if r > b * 0.75 and g < b * 0.6 else ('B' if r < g else 'C')
    return ch if l > 0.5 else ch.lower()

LUM = ' .:-=+*#%@'

def main():
    path = sys.argv[1]
    x, y, w, h = map(int, sys.argv[2:6])
    cols = int(sys.argv[6]) if len(sys.argv) > 6 else 120
    mode = sys.argv[7] if len(sys.argv) > 7 else 'hue'
    img = decode(path)
    W, H = img[0], img[1]
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(W, x + w), min(H, y + h)
    sx = max(1, (x1 - x0) / cols)
    sy = sx * 2
    rows = int((y1 - y0) / sy)
    for ry in range(rows):
        line = []
        for cx in range(cols):
            r = g = b = n = 0
            for yy in range(int(y0 + ry * sy), min(y1, int(y0 + (ry + 1) * sy)), 2):
                for xx in range(int(x0 + cx * sx), min(x1, int(x0 + (cx + 1) * sx)), 2):
                    p = px(img, xx, yy); r += p[0]; g += p[1]; b += p[2]; n += 1
            if not n:
                line.append(' '); continue
            r, g, b = r / n, g / n, b / n
            if mode == 'lum':
                l = (0.3 * r + 0.59 * g + 0.11 * b) / 255
                line.append(LUM[min(len(LUM) - 1, int(l * len(LUM)))])
            else:
                line.append(hue_char(r, g, b))
        print(''.join(line))

if __name__ == '__main__':
    main()
