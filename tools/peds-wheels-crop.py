#!/usr/bin/env python3
"""Nearest-neighbour crop + integer upscale of a PNG (zlib only, no PIL).

    python3 tools/peds-wheels-crop.py in.png out.png x y w h scale

Crops the w x h px box with its top-left at (x, y) and scales it by the
integer `scale` with nearest-neighbour sampling (no smoothing), so a zoomed
crop shows the pixels the game actually drew.
"""
import struct, sys, zlib


def decode(path):
    data = open(path, 'rb').read()
    assert data[:8] == b'\x89PNG\r\n\x1a\n', 'not a PNG'
    pos, idat, w, h, ct = 8, b'', 0, 0, 0
    while pos < len(data):
        ln, typ = struct.unpack('>I4s', data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + ln]
        if typ == b'IHDR':
            w, h, depth, ct, _, _, il = struct.unpack('>IIBBBBB', body)
            assert depth == 8 and il == 0, '8-bit non-interlaced only'
        elif typ == b'IDAT':
            idat += body
        pos += 12 + ln
    bpp = {2: 3, 6: 4}[ct]
    raw = zlib.decompress(idat)
    stride = w * bpp
    rows, prev = [], bytearray(stride)
    i = 0
    for _ in range(h):
        f = raw[i]
        line = bytearray(raw[i + 1:i + 1 + stride])
        i += 1 + stride
        if f == 1:
            for x in range(bpp, stride):
                line[x] = (line[x] + line[x - bpp]) & 255
        elif f == 2:
            for x in range(stride):
                line[x] = (line[x] + prev[x]) & 255
        elif f == 3:
            for x in range(stride):
                a = line[x - bpp] if x >= bpp else 0
                line[x] = (line[x] + ((a + prev[x]) >> 1)) & 255
        elif f == 4:
            for x in range(stride):
                a = line[x - bpp] if x >= bpp else 0
                b = prev[x]
                c = prev[x - bpp] if x >= bpp else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        # (filter 4 is Paeth; nothing else is legal)
        rows.append(line)
        prev = line
    return w, h, bpp, rows


def encode(path, w, h, bpp, rows):
    raw = bytearray()
    for line in rows:
        raw.append(0)
        raw += line
    def chunk(typ, body):
        return struct.pack('>I', len(body)) + typ + body + struct.pack('>I', zlib.crc32(typ + body) & 0xffffffff)
    out = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, {3: 2, 4: 6}[bpp], 0, 0, 0))
    out += chunk(b'IDAT', zlib.compress(bytes(raw), 9)) + chunk(b'IEND', b'')
    open(path, 'wb').write(out)


def main():
    src, dst = sys.argv[1], sys.argv[2]
    x, y, w, h, scale = (int(v) for v in sys.argv[3:8])
    W, H, bpp, rows = decode(src)
    x = max(0, min(W - w, x))
    y = max(0, min(H - h, y))
    out = []
    for r in range(h):
        line = rows[y + r]
        row = bytearray()
        for c in range(w):
            row += line[(x + c) * bpp:(x + c) * bpp + bpp] * scale
        for _ in range(scale):
            out.append(row)
    encode(dst, w * scale, h * scale, bpp, out)
    print(f'wrote {dst}: {w}x{h} px at {x},{y} scaled {scale}x -> {w * scale}x{h * scale}')


if __name__ == '__main__':
    main()
