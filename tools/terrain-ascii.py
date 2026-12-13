#!/usr/bin/env python3
"""ASCII view of a screenshot region for the terrain sheet: one character per
screen pixel row/col step, nearest palette colour name. Usage:

    python3 tools/terrain-ascii.py shot.png x0 y0 w h [step]

Colours are mapped to short codes (see CODES); anything else is '+'.
"""
import sys, os, importlib.util
here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('pm', os.path.join(here, 'pngmap.py'))
pm = importlib.util.module_from_spec(spec); spec.loader.exec_module(pm)
path, x0, y0, w, h = sys.argv[1], *map(int, sys.argv[2:6])
step = int(sys.argv[6]) if len(sys.argv) > 6 else 2
img = pm.decode(path)
CODES = {'grass': 'g', 'grassAlt': 'g', 'grassLight': 'G', 'grassDark': 'd', 'forest': 'f', 'forestDark': 'f',
         'sand': 's', 'sandDark': 's', 'rock': 'r', 'rockDark': 'r', 'rockLight': 'R', 'water': 'w', 'waterDark': 'w',
         'waterDeep': 'W', 'wave': '~', 'road': '#', 'curb': 'c', 'lane': '=', 'pavement': 'p', 'pavementDark': 'P',
         'foliage': 'T', 'foliageDark': 'T', 'foliageLight': 'T', 'trunk': 't', 'zoneResidential': 'z', 'zoneCommercial': 'z', 'zoneIndustrial': 'z'}
def rgb(c):
    return int(c[1:3], 16), int(c[3:5], 16), int(c[5:7], 16)
PAL = {n: rgb(hx) for hx, n in pm.NAME.items()}
BG = (0x20, 0x24, 0x2c)
def nearest(c):
    r, g, b = rgb(c)
    if abs(r - BG[0]) + abs(g - BG[1]) + abs(b - BG[2]) < 12: return ' '
    best, bd = '?', 1e9
    for n, (pr, pg, pb) in PAL.items():
        d = abs(r - pr) + abs(g - pg) + abs(b - pb)
        if d < bd: bd, best = d, n
    # A blend halfway between two colours is still shown as its nearest one,
    # in lowercase when it is not an exact hit.
    return CODES.get(best, '?')

def code(x, y):
    if x < 0 or y < 0 or x >= img[0] or y >= img[1]: return ' '
    c, _ = pm.pixel(img, x, y)
    n = pm.NAME.get(c.lower())
    if n: return CODES.get(n, '?')
    return nearest(c).lower() if nearest(c).isupper() else nearest(c)
for y in range(y0, y0 + h, step):
    print(''.join(code(x, y) for x in range(x0, x0 + w, step)))
