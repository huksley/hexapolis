# Art rework 2: buildings, landmarks, vehicles and pedestrians

Screenshots: `docs/art-buildings.png` (day) and `docs/art-buildings-night.png`
(night), 1280x600, zoom 2, with the six landmarks and three zoned blocks
(residential, commercial, industrial) after 400 in-game days. Take your own
with:

    node tools/serve.js $PORT &
    node tools/shot.js http://localhost:$PORT/ shot.png "(() => { const g = window.citysim, s = g.scene, c = g.game.city; if (g.menu.isOpen) g.menu.close(); c.funds = 1e6; g.game.setSpeed(0); ['coit','transamerica','ferry','paintedladies','palace','salesforce'].forEach((t, i) => g.game.placeBuilding(t, 33 + (i % 3) * 5, 24 + Math.floor(i / 3) * 5)); g.game.zoneRect(36, 33, 6, 3, 1); g.game.zoneRect(44, 33, 5, 3, 2); g.game.zoneRect(36, 38, 5, 3, 3); for (let d = 0; d < 400; d++) for (let t = 0; t < 24; t++) g.game.step(); s.setZoom(2); s.centerOn(38, 27); s.nightOverride = 0; s.render(); return 'ok'; })()"

## What you see

Every building is an isometric pixel sprite on the 32x16 art-pixel tile
grid: a cuboid with the left wall lit, the right wall shaded, a one pixel
dark outline around the silhouette and a roof with a lighter rim. The facade
follows the building's era (`b.era`, 0..5): 1890 and 1922 are brick with
small windows, 1940 and 1980 plaster and concrete with ribbon windows, 2000
and 2026 glass and steel with large window grids; the density (`b.density`
1..3) sets the height tiers within the era. The six landmarks are
recognisable in silhouette: Salesforce Tower (tapering glass column with a
rounded top), Transamerica Pyramid (white spire with wings), the Ferry
Building (long brick hall with a clock tower), Coit Tower (plain concrete
cylinder on a hill), the Painted Ladies (a row of six pastel Victorians)
and the Palace of Fine Arts (rotunda with columns over its lagoon). Cars
(14x8 art px), trucks (18x10) and pedestrians (5x8, three-frame walk cycle)
drive on the right side of the road with their lit side toward the upper
left and shaded side toward the lower right.

At night the walls darken under the scene's night shade, but the lit
windows of powered, occupied buildings are painted again above the shade
(`drawBuildingGlow`, called by the scene after `_drawNight`), so the lights
stay warm and bright while unpowered buildings stay dark.

## Sprite conventions

* Sprites are painted into a `PixBuf` (whole art pixels, palette colours),
  cached per (type, era, density, night, powered, abandoned, hovered,
  variant, phase, detail, glow) and drawn with `drawImage` at even world
  coordinates (1 art px = 2 world units).
* `drawBuilding(ctx, sx, sy, b, opts)` draws the whole sprite;
  `drawBuildingGlow` draws only its `windowLit` pixels (every other pixel
  transparent) and is used for the pass above the night shade.
* `tools/pngmap.py <png> map x y w h` prints an ASCII map in which
  buildings and vehicles are shown by colour family (`#` walls and roofs,
  `b` glass, `o` outlines, `w` lit windows) next to the terrain letters.
* `tools/vehicles-preview.js` boots headless Chrome, grows a city with
  traffic and saves day, night and sprite-sheet screenshots.
