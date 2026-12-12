#!/usr/bin/env python3
"""Pixel row of a PNG: python3 tools/eye/row.py <png> y [x0] [x1] -> hex colours run-length coded."""
import sys
sys.path.insert(0, __import__('os').path.dirname(__file__))
from eye import decode, px
path = sys.argv[1]; y = int(sys.argv[2])
img = decode(path); W = img[0]
x0 = int(sys.argv[3]) if len(sys.argv) > 3 else 0
x1 = int(sys.argv[4]) if len(sys.argv) > 4 else W
runs = []
for x in range(x0, x1):
    c = '#%02x%02x%02x' % px(img, x, y)
    if runs and runs[-1][0] == c: runs[-1][1] += 1
    else: runs.append([c, 1])
print(' '.join(f'{c}x{n}' if n > 1 else c for c, n in runs))
