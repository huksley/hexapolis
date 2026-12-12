# Art rework 1: pixel grid, palette and terrain tiles

Screenshot: `docs/art-terrain.png` (1280x600, zoom 2, starter town, midday,
the coach panel hidden). Take your own with:

    node tools/serve.js $PORT &
    node tools/shot.js http://localhost:$PORT/ docs/art-terrain.png "(() => { const g=window.citysim, s=g.scene, c=g.game.city; if (g.menu.isOpen) g.menu.close(); g.game.setSpeed(0); s.nightOverride=0; s.setZoom(2); s.centerOn(c.starter.x+c.starter.w/2, c.starter.y+c.starter.h/2); s.render(); })()"
    python3 tools/pngmap.py docs/art-terrain.png histogram     # colour histogram, off-palette share
    python3 tools/pngmap.py docs/art-terrain.png map 440 200 400 200 2   # ASCII map of a region

## What you see

The map is now drawn on a pixel grid: every art pixel is a 2x2 square of CSS
pixels at zoom 2 (4x4 device pixels on a Retina screen), nothing is
anti-aliased and nothing shimmers when the camera pans. The ground is a
checkerboard of two greens (`#6ab04c` / `#5e9d42`) with a few single lighter
and darker pixels per tile, repeating every 2 x 2 tiles; the forest is a
darker green with one canopy per tile, lit from the upper left (highlight
rim on the upper-left, dark rim on the lower-right) and a trunk with its
shadow toward the lower right; sand and rock carry two or three speckles;
water is flat blue with two short light wave dashes per tile that drift
left and right with the clock, plus a darker ripple. Roads read as roads:
an asphalt diamond with a 1 px lighter curb on every edge that does not
connect to a neighbouring road tile, so a street is one continuous dark
band with a curb on its sides; the yellow centre line is a 2:1 staircase
of single pixels, one dash per tile toward each connected neighbour, and
crossings of three or more roads are plain asphalt. Water pipes are a dark
blue 2:1 stepped line with a light junction square. Zoned tiles carry a
2 px coloured strip along their two upper edges (green residential, blue
commercial, yellow industrial) instead of a full tint. Buildings and
vehicles are still the old sprites (soft edges, their own colours); they
are the next bee's work.

## How it works

- `src/render/scene.js`: the world is drawn into an offscreen backbuffer of
  `ceil(canvas / k)` art pixels, where `k = round(zoom * devicePixelRatio)`
  is the integer number of device pixels per art pixel. The world transform
  is `scale(0.5)` (1 art px = 2 world units, so a tile diamond is 32x16 art
  px) with a translation rounded to whole art pixels; the backbuffer is
  blitted with `imageSmoothingEnabled = false`. `camera.zoom` is the
  integer art scale 1, 2 or 3 (default 2 = the old look, 64x32 CSS tiles);
  the wheel and the +/- keys step one level at a time around the cursor.
  `scene.worldScale` is the CSS pixels per world unit (what `zoom` used to
  mean) and `scene.artScale` the device pixels per art pixel.
- `src/render/tiles.js`: diamonds are 16 scanline rows of 2, 6, ... 30
  pixels, drawn with integer-aligned `fillRect`s in even world units (a
  Canvas path fill is always anti-aliased, and a 2:1 edge would cut pixels
  at 25/75 %). In a browser each ground variant is rendered once into a
  32x20 px sprite and blitted (`setSprites(false)` switches it off); water
  animates and stays on the direct path.
- `src/render/palette.js`: the skill's palette as `PALETTE` (one flat list,
  `PALETTE_COLORS` for the tests) plus the names the buildings and vehicles
  modules import. Zone strips use the HUD's zone colours (signal colours).
- `test/palette.test.js` rasterizes every tile, zone, road mask and grid
  variant and asserts: palette colours only, whole art pixels, full diamond
  coverage, nothing outside the tile, 2:1 row widths, curb and lane rules.

## For the building and vehicle sprite bee

- Work in world units; the scene already applied `scale(0.5)`. Round every
  coordinate to an **even** number of world units (a whole art pixel) and
  use even sizes: `snap(v) = Math.round(v / 2) * 2`. Tile centres
  `(isoToScreen(tx, ty))` are always whole art pixels.
- Draw with `fillRect` and integer-aligned paths only; strokes, arcs and
  fractional fills are anti-aliased and break the pixel grid.
- A 1x1 building occupies the 32x16 diamond (64x32 world units); heights
  are in world units too (an 18 px wall is 36 world units). Sprites may rise
  above the tile's top vertex: tiles in front are drawn later.
- `opts.zoom` is the integer art scale (1..3); nothing should depend on it.
- Cache sprites per (type, era, density, night) as small canvases and
  `drawImage` them at even world coordinates, like `tiles.js` does.
