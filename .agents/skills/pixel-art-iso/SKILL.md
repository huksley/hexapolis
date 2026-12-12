---
name: pixel-art-iso
description: Art direction for Hexapolis: isometric pixel art on a 2:1 grid, 32x16 px tiles, fixed palette, nearest-neighbour scaling. Read before drawing anything in src/render.
---

# Isometric pixel art (Hexapolis art direction)

References: Slynyrd, "Pixelblog 41: Isometric pixel art"
(https://www.slynyrd.com/blog/2022/11/28/pixelblog-41-isometric-pixel-art);
Dennis Busch, "Isometric pixel art cheat sheet"
(https://www.dennisbusch.de/knowhow.php); Pedro Medeiros, "Pixel Logic" and
"Shading" (https://lospec.com/pixel-art-tutorials).

## The grid

- Everything is drawn on a **2:1 step-line grid**: a ground edge moves
  2 px across for every 1 px down (26.57°, not 30°). Never draw a
  30° line; it jitters. Count pixels, do not eyeball.
- A ground tile is a diamond **32 px wide and 16 px tall** (TILE_W 64
  and TILE_H 32 in `src/sim/core.js` are 2x this: the scene draws world
  units at half scale into the pixel canvas, see "Rendering" below).
- Vertical edges are perfectly vertical 1 px lines. Cuboids only (no
  slopes, no curves wider than a 2-step). Circles are drawn from a
  skewed square plus a cross, touching at the four arm ends.
- Every sprite is built from cuboids, sculpted piece by piece; keep a
  2:1 ruler line in the sprite while drawing.
- Sizes are even numbers. A 1x1 tile building occupies the 32x16
  diamond; a 2x2 building 64x32; 3x3 96x48.

## Palette

One shared palette in `src/render/palette.js` (named hex constants).
Limited, warm, readable; nothing saturated to the max except signal
colours. Light comes from the upper left.

    grass      #6ab04c  #5e9d42  (checker)   grass dark #4e8a37
    forest     #3d7a3a  #356b33  highlight #5a9a4f
    sand       #e8d5a3  #d9c28b
    rock       #9a9a9a  #7d7d7d  #b5b5b5
    water      #4a90d9  #3d7fc2  wave #9cc8ee  deep #2f6aa8
    road       #5b5b60  edge #77777c  lane #e9d56b
    pavement   #b9b4a8  #a8a397
    roof red   #b5453a  #8f342c    roof blue #4f6f8f #3d5a75
    wall cream #efe3c8  #d6c8a8  shade #b9ab8c
    wall white #f7f3ea  #ddd8cd  shade #bfbab0
    brick      #a8453a  #8a372e  shade #6b2a23
    glass day  #a9cfe6  #8ea3b1   glass dark #5d84a6
    glass lit  #ffd97a  (night, powered)  window dark #2a3140
    steel      #8d949c  #6b727a
    gold       #d8b24a  #b08c2e
    copper     #5f9a8c  #3f7468
    foliage    #3f8f3a  #2f6f2c  trunk #6b4a2b
    outline    #1f1f26 (sprite outline, used sparingly)

Rules: 3 tones per material (lit, mid, shade). The shade side is the
right (south-east) face of a cuboid; the lit face is the left (south-west)
face; the top is lightest. No gradients, no anti-aliasing, no blur. A
1 px darker outline closes a silhouette against the ground; never draw a
black outline around lit windows.

## Tiles and texture

- Each terrain tile is drawn as a 32x16 diamond of a flat mid tone with
  a sparse texture that **tiles seamlessly in all four directions**:
  grass gets 3-5 single lighter pixels and 1-2 darker pixels in a
  pattern that repeats every 2 tiles; water gets two 4-6 px light wave
  dashes that drift; sand and rock get 2-3 speckles. Texture density
  stays low so buildings read on top of it.
- Roads: 32x16 asphalt diamonds with a 1 px lighter curb on the
  outer edges and a dashed yellow centre line that follows the road
  neighbours; intersections are plain asphalt.
- Zone tint is a 2 px coloured strip along the tile's two upper edges,
  not a full fill.
- The tile grid outline is off by default; when the "Tile grid" setting
  is on, draw a 1 px `rgba(0,0,0,0.18)` diamond.

## Buildings

- 1 tile = 32x16 diamond. Wall height per density: 1x1 house 18 px,
  shop 16 px; 2x2 30-40 px; 3x3 50-70 px. Tall landmarks go to 150 px.
- A building is a cuboid with a roof (pitched roofs are two slanted
  2-step planes meeting on a ridge that runs along the long axis), a
  door, and windows in a regular grid on the two visible faces. Windows
  are 3x4 px with a 1 px sill, 2 px apart.
- Eras change materials, windows and roofs (see PLAN.md "Eras"):
  1890 pitched roof, plaster walls, small windows; 1922 Victorian
  colours, bay windows, white trim, cornice; 1940 art deco white with a
  vertical window band and stepped top; 1980 concrete with dark glass
  bands; 2000 pale panels and large glass; 2026 glass curtain wall,
  taper and a lit crown.
- Night: lit windows are scattered (about 70% of windows lit, stable per
  building via a hash) and only when powered; abandoned buildings have
  boarded (brown) windows and never light up.
- Sprites are drawn procedurally in code (no image files) into an
  offscreen canvas once per (type, era, density, night) and cached;
  the cache is invalidated when the palette or sprite code changes.

## Vehicles and people

Cars 14x8 px, trucks 18x10 px, pedestrians 4x8 px, drawn on the 2:1
grid along the road direction. Three frames of walk cycle for people.

## Rendering (scene.js)

- Draw into a low-resolution backbuffer: `ctx.imageSmoothingEnabled =
  false` on the display canvas; the backbuffer is 1 px = 1 art pixel at
  zoom 1, scaled by integer factors (1x, 2x, 3x) only. World units
  (TILE_W 64) map to art pixels at 1/2, so every coordinate passed to
  draw functions is rounded to whole art pixels after the scale.
- No sub-pixel positioning: sprites snap to the pixel grid; camera pan
  is rounded to whole pixels.
- Day/night tint is a flat `rgba(20,30,60,a)` overlay per tile as today.

## Checking the look without a screen

- Render a test scene to a canvas, `toDataURL('image/png')`, save it and
  sample pixels with python3 (zlib + struct can decode a PNG) or print
  an ASCII map of a sprite's rows (`#` for dark, `.` for light) to check
  that edges are 2:1 and no anti-aliasing colours exist: every pixel in
  a sprite must be one of the palette colours (test this in a unit test).
- A unit test asserts the palette discipline: after drawing each sprite
  on a transparent canvas, the set of colours used is a subset of the
  palette (allowing the alpha of shadows and the night overlay).
