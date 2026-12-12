// Palette discipline: every pixel a ground tile draws is a palette colour,
// and every rect is a whole number of art pixels (nothing anti-aliased).
//
// Node has no canvas, so the test replays the fillRect calls of drawTile into
// a small pixel buffer (1 cell = 1 art px = 2 world units) and checks the
// raster: all colours come from palette.js, the diamond is fully covered,
// nothing leaks outside the tile (the forest canopy may rise above it), and
// the 2:1 edges are 2:1 (every row of the diamond is 4 px wider than the one
// above until the middle).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TILE, ZONE, isoToScreen } from '../src/sim/core.js';
import { C, PALETTE, PALETTE_COLORS, isAllowedColor, ZONE_TINT, normalizeZone } from '../src/render/palette.js';
import { drawTile, drawTileShade, setGridVisible, setAnimTime, ROW_X, ROW_W } from '../src/render/tiles.js';

const ALL_TILES = [...Object.values(TILE), 'lava']; // unknown -> grass
const ZONES = [0, 1, 2, 3, ZONE.RESIDENTIAL, ZONE.COMMERCIAL, ZONE.INDUSTRIAL, ZONE.NONE, null, 'bogus'];

function recordingCtx() {
  const calls = [];
  const props = {};
  return {
    calls,
    ctx: new Proxy(props, {
      get(target, key) {
        if (key in target) return target[key];
        return (...args) => { calls.push([key, ...args]); };
      },
      set(target, key, value) { target[key] = value; calls.push(['=' + String(key), value]); return true; },
    }),
  };
}

// Replay the recorded calls into a pixel buffer keyed "x,y" (art px).
function rasterize(calls, ox = 0, oy = 0) {
  const pixels = new Map();
  let style = null, alpha = 1;
  for (const c of calls) {
    if (c[0] === '=fillStyle') { style = c[1]; continue; }
    if (c[0] === '=globalAlpha') { alpha = c[1]; continue; }
    if (c[0] !== 'fillRect') continue;
    for (const v of c.slice(1, 5)) assert.equal(Math.abs(v) % 2, 0, 'fillRect on the art grid: ' + c.slice(1));
    for (let y = c[2] / 2; y < (c[2] + c[4]) / 2; y++) {
      for (let x = c[1] / 2; x < (c[1] + c[3]) / 2; x++) {
        pixels.set(`${x - ox},${y - oy}`, { style, alpha });
      }
    }
  }
  return pixels;
}

function drawRaster(sx, sy, tile, zone, road, neighbors) {
  const r = recordingCtx();
  drawTile(r.ctx, sx, sy, tile, zone, road, neighbors);
  return rasterize(r.calls, sx / 2, sy / 2);
}

const inDiamond = (x, y) => {
  const row = y + 8;
  if (row < 0 || row > 15) return false;
  return x >= ROW_X[row] && x < ROW_X[row] + ROW_W[row];
};

test('the palette is a flat list of #rrggbb colours', () => {
  assert.ok(Object.keys(PALETTE).length >= 30);
  for (const [name, hex] of Object.entries(PALETTE)) {
    assert.match(hex, /^#[0-9a-f]{6}$/, `${name}: ${hex}`);
    assert.ok(isAllowedColor(hex));
  }
  assert.equal(isAllowedColor('#123456'), false);
  assert.equal(isAllowedColor(C.grid), true, 'the grid is an allowed translucent colour');
  assert.equal(isAllowedColor('rgba(255,0,0,0.5)'), false);
});

test('every ground tile variant draws palette colours on whole art pixels, covering exactly the diamond', () => {
  const variants = [];
  for (let variant = 0; variant < 6; variant++) {
    const tx = variant * 2, ty = variant; // different tuft patterns / hashes
    const p = isoToScreen(tx, ty);
    for (const tile of ALL_TILES) {
      for (const zone of ZONES) {
        for (const grid of [false, true]) {
          setGridVisible(grid);
          setAnimTime(variant * 0.7);
          const px = drawRaster(p.x, p.y, tile, zone, false, 0);
          variants.push([tile, zone, grid, px]);
        }
      }
    }
  }
  assert.ok(variants.length > 500, 'many variants exercised');
  for (const [tile, zone, grid, px] of variants) {
    const label = `${tile} zone=${zone} grid=${grid}`;
    // 1. Only palette colours (opaque) plus the translucent grid.
    for (const { style, alpha } of px.values()) {
      assert.ok(isAllowedColor(style), `${label}: ${style} is not a palette colour`);
      assert.equal(alpha, 1, `${label}: tiles are drawn opaque`);
      if (!PALETTE_COLORS.has(style)) assert.equal(style, C.grid, `${label}: only the grid may be translucent`);
    }
    // 2. The diamond is completely covered, and nothing leaks below or
    //    beside it (a forest canopy may rise above the tile's top vertex).
    let covered = 0;
    for (const key of px.keys()) {
      const [x, y] = key.split(',').map(Number);
      if (inDiamond(x, y)) covered++;
      else {
        assert.ok(y < 0 && x >= -16 && x <= 15, `${label}: pixel ${key} outside the diamond`);
      }
    }
    assert.equal(covered, 256, `${label}: the whole diamond (256 px) is painted`);
    // 3. Sparse texture: the base colour dominates, so tiles stay readable.
    const counts = new Map();
    for (const { style } of px.values()) counts.set(style, (counts.get(style) || 0) + 1);
    const base = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    assert.ok(base[1] >= 150, `${label}: base colour ${base[0]} covers ${base[1]} px`);
    // 4. Zone strips only on zoned tiles, in the zone colour.
    const z = normalizeZone(zone);
    const stripColour = z ? ZONE_TINT[z] : null;
    const strip = [...px.values()].filter((p) => p.style === stripColour).length;
    if (z) assert.equal(strip, grid ? 14 : 30, `${label}: zone strip along the upper edges (30 px, 16 repainted by the grid outline)`);
    else assert.equal(strip, 0, `${label}: no strip without a zone`);
  }
});

test('every road variant draws palette colours with a curb ring and lane dashes on whole art pixels', () => {
  setGridVisible(false);
  for (let mask = 0; mask < 16; mask++) {
    for (const grid of [false, true]) {
      setGridVisible(grid);
      const px = drawRaster(0, 0, TILE.GRASS, 0, true, mask);
      const label = `road mask ${mask} grid ${grid}`;
      const counts = new Map();
      for (const [key, { style, alpha }] of px) {
        assert.ok(isAllowedColor(style), `${label}: ${style} is not a palette colour`);
        assert.equal(alpha, 1);
        const [x, y] = key.split(',').map(Number);
        assert.ok(inDiamond(x, y), `${label}: pixel ${key} outside the diamond`);
        counts.set(style, (counts.get(style) || 0) + 1);
      }
      assert.equal(px.size, 256, `${label}: the whole diamond (256 px) is painted`);
      assert.ok((counts.get(C.road) || 0) >= 150, `${label}: mostly asphalt`);
      const bits = [1, 2, 4, 8].filter((b) => mask & b).length;
      assert.equal(counts.get(C.lane) || 0, bits === 0 || bits >= 3 ? 0 : bits + 1, `${label}: lane dashes`);
      // A closed tile keeps a curb pixel on every row; every open edge
      // removes exactly the 8 edge pixels of that side (less at the corners).
      const curb = counts.get(C.curb) || 0;
      // Curb = the outermost pixel of every row on every closed edge; open
      // edges let the asphalt reach the tile edge (roads join seamlessly):
      // rows 0-7 border N (right) and W (left), rows 8-15 S (left) and E (right).
      if (!grid) {
        let expected = 0;
        for (let row = 0; row < 16; row++) {
          const upper = row < 8;
          const leftClosed = !(mask & (upper ? 8 : 4)), rightClosed = !(mask & (upper ? 1 : 2));
          if (leftClosed) expected++;
          if (rightClosed) expected++;
        }
        assert.equal(curb, expected, `${label}: curb pixels`);
        for (const [key, { style }] of px) {
          const [x, y] = key.split(',').map(Number);
          const row = y + 8, upper = row < 8;
          const atLeft = x === ROW_X[row], atRight = x === ROW_X[row] + ROW_W[row] - 1;
          if (atLeft && !(mask & (upper ? 8 : 4)) && ROW_W[row] > 2) assert.equal(style, C.curb, `${label}: left curb ${key}`);
          if (atRight && !(mask & (upper ? 1 : 2)) && ROW_W[row] > 2) assert.equal(style, C.curb, `${label}: right curb ${key}`);
          if (atLeft && (mask & (upper ? 8 : 4))) assert.equal(style, C.road, `${label}: open left edge ${key}`);
          if (atRight && (mask & (upper ? 1 : 2))) assert.equal(style, C.road, `${label}: open right edge ${key}`);
        }
      }
      if (grid) assert.equal(counts.get(C.grid) || 0, 32, `${label}: a 1 px grid outline`);
    }
  }
});

test('the diamond edges are 2:1 step lines: every row is 4 px wider until the middle', () => {
  setGridVisible(false);
  const px = drawRaster(0, 0, TILE.GRASS, 0, false, 0);
  const rows = new Map();
  for (const [key] of px) {
    const [x, y] = key.split(',').map(Number);
    rows.set(y, (rows.get(y) || 0) + 1);
  }
  const widths = [];
  for (let y = -8; y < 8; y++) widths.push(rows.get(y));
  assert.deepEqual(widths, [2, 6, 10, 14, 18, 22, 26, 30, 30, 26, 22, 18, 14, 10, 6, 2]);
});

test('night shade covers the tile rows with the translucent tint only', () => {
  for (const darkness of [0.2, 0.5, 1]) {
    const r = recordingCtx();
    drawTileShade(r.ctx, 0, 0, darkness);
    const px = rasterize(r.calls);
    assert.equal(px.size, 256);
    for (const { style } of px.values()) assert.ok(isAllowedColor(style), style);
  }
});

test('the palette keeps the names other renderer modules import', () => {
  for (const name of ['water', 'wave', 'grass', 'grassAlt', 'forest', 'forestDark', 'forestLight', 'sand', 'sandDark',
    'rock', 'rockLight', 'rockDark', 'flowers', 'outline', 'curb', 'asphalt', 'lane', 'shadow', 'glass', 'glassDim',
    'windowLit', 'windowDark', 'trunk']) {
    assert.ok(name in C, `C.${name}`);
  }
  assert.equal(C.flowers.length, 4);
  assert.equal(typeof isAllowedColor, 'function');
});
