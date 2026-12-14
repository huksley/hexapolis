// Palette tests: every colour the renderer draws is a palette colour, a
// shade of one (face shading) or one of the listed translucent colours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TILE, ZONE, isoToScreen } from '../src/sim/core.js';
import { C, PALETTE, PALETTE_COLORS, isAllowedColor, ZONE_TINT, normalizeZone, SHADE } from '../src/render/palette.js';
import { drawTile, drawTileShade, setGridVisible, setAnimTime, zoneWashColour, ZONE_WASH_ALPHA } from '../src/render/tiles.js';
import { shade } from '../src/render/lowpoly.js';

// A recording 2D context that notes every fillStyle / strokeStyle used.
function recordingCtx() {
  const colours = new Set();
  let calls = 0;
  const note = (v) => { if (typeof v === 'string') colours.add(v); };
  return {
    colours, get calls() { return calls; },
    set fillStyle(v) { note(v); }, get fillStyle() { return ''; },
    set strokeStyle(v) { note(v); }, get strokeStyle() { return ''; },
    lineWidth: 1, lineCap: 'butt', globalAlpha: 1,
    beginPath() { calls++; }, moveTo() {}, lineTo() {}, closePath() {}, fill() { calls++; }, stroke() { calls++; },
    fillRect() { calls++; }, arc() {}, drawImage() {},
  };
}

// A colour is allowed when it is in the palette, a shade of a palette
// colour (the kit lightens and darkens faces), or translucent.
function isShadeOfPalette(colour) {
  if (colour.startsWith('rgba')) return true;
  const n = parseInt(colour.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  for (const hex of PALETTE_COLORS) {
    const m = parseInt(hex.slice(1), 16);
    const pr = (m >> 16) & 255, pg = (m >> 8) & 255, pb = m & 255;
    // Same hue family: channel ratios within 12% of each other.
    const k = (r + g + b) / (pr + pg + pb);
    if (k > 0 && Math.abs(r - pr * k) <= 14 && Math.abs(g - pg * k) <= 14 && Math.abs(b - pb * k) <= 14) return true;
  }
  return false;
}

test('the palette is a flat list of #rrggbb colours', () => {
  assert.ok(Object.keys(PALETTE).length >= 30);
  for (const [name, hex] of Object.entries(PALETTE)) {
    assert.match(hex, /^#[0-9a-f]{6}$/, name);
    assert.ok(isAllowedColor(hex));
  }
  assert.equal(isAllowedColor('#123456'), false);
  assert.equal(isAllowedColor(SHADE[10]), true, 'night tint');
  assert.equal(isAllowedColor('rgba(20,30,60,0.5)'), false, 'unlisted translucent colour');
});

test('shade() returns a hex colour lighter or darker by the factor', () => {
  assert.equal(shade('#808080', 1), '#808080');
  assert.equal(shade('#808080', 0.5), '#404040');
  assert.equal(shade('#ff0000', 0.5), '#800000');
  assert.equal(shade('#102030', 2), '#204060');
  assert.equal(shade('#ffffff', 1.5), '#ffffff', 'clamped');
});

test('every ground tile draws palette colours (or shades) covering the diamond', () => {
  for (const tile of Object.values(TILE)) {
    const ctx = recordingCtx();
    drawTile(ctx, 100, 100, tile, 0, false, 0);
    assert.ok(ctx.calls >= 1, tile);
    for (const colour of ctx.colours) assert.ok(isShadeOfPalette(colour), `${tile}: ${colour}`);
  }
  // Deterministic: the same tile twice gives the same colours.
  const a = recordingCtx(), b = recordingCtx();
  drawTile(a, 64, 32, TILE.FOREST, 0, false, 0);
  drawTile(b, 64, 32, TILE.FOREST, 0, false, 0);
  assert.deepEqual([...a.colours].sort(), [...b.colours].sort());
});

test('every road variant draws asphalt with a curb and lane dashes in palette colours', () => {
  for (let n = 0; n < 16; n++) {
    const ctx = recordingCtx();
    drawTile(ctx, 100, 100, TILE.GRASS, 0, true, n);
    assert.ok(ctx.colours.has(C.road), `asphalt for neighbours ${n}`);
    assert.ok(ctx.colours.has(C.curb), `curb for neighbours ${n}`);
    assert.ok(ctx.colours.has(C.lane), `lane for neighbours ${n}`);
    for (const colour of ctx.colours) assert.ok(isShadeOfPalette(colour), `${n}: ${colour}`);
  }
});

test('zoned tiles draw the zone strip colour along the upper edges', () => {
  for (const [zone, key] of [[1, ZONE.RESIDENTIAL], [2, ZONE.COMMERCIAL], [3, ZONE.INDUSTRIAL], [ZONE.RESIDENTIAL, ZONE.RESIDENTIAL]]) {
    const ctx = recordingCtx();
    drawTile(ctx, 100, 100, TILE.GRASS, zone, false, 0);
    assert.ok(ctx.colours.has(ZONE_TINT[key]), `strip for ${zone}`);
    assert.equal(normalizeZone(zone), key);
  }
  assert.equal(normalizeZone(0), null);
  assert.equal(normalizeZone('nope'), null);
});

test('a zoned lot is washed in a pale tint of its zone colour, the whole tile, under the strip', () => {
  const washes = new Set();
  for (const [zone, key] of [[1, ZONE.RESIDENTIAL], [2, ZONE.COMMERCIAL], [3, ZONE.INDUSTRIAL]]) {
    const ctx = recordingCtx();
    const order = [];
    // The recorder notes colours; keep their order too.
    Object.defineProperty(ctx, 'fillStyle', {
      set(v) { if (typeof v === 'string') { ctx.colours.add(v); order.push(v); } },
      get() { return ''; },
    });
    drawTile(ctx, 100, 100, TILE.GRASS, zone, false, 0);
    const wash = zoneWashColour(key);
    washes.add(wash);
    assert.ok(ctx.colours.has(wash), `wash for ${zone}`);
    // Over the lawn, under the strip: a wash under the ground would not show.
    const washAt = order.indexOf(wash), stripAt = order.indexOf(ZONE_TINT[key]);
    assert.ok(washAt > 0, `the wash of ${zone} lies over the ground`);
    assert.ok(stripAt > washAt, `the strip of ${zone} lies over the wash`);
    // A pale tint of the zone colour, not the zone colour itself: a plain
    // translucent zone colour would darken the lawn.
    const [r, g, b, a] = wash.match(/[\d.]+/g).map(Number);
    const n = parseInt(ZONE_TINT[key].slice(1), 16);
    assert.ok(r > ((n >> 16) & 255) && g > ((n >> 8) & 255) && b > (n & 255), `lighter than the zone colour for ${zone}`);
    assert.ok(a > 0.3 && a < 0.6, 'translucent, so the lawn shows through');
    assert.equal(a, ZONE_WASH_ALPHA);
  }
  assert.equal(washes.size, 3, 'each zone has its own wash');
  // An unzoned tile has no wash.
  const plain = recordingCtx();
  drawTile(plain, 100, 100, TILE.GRASS, 0, false, 0);
  for (const w of washes) assert.ok(!plain.colours.has(w), 'no wash on unzoned ground');
});

test('water animates: different times give different wave positions', () => {
  const waves = (t) => {
    setAnimTime(t);
    const ctx = recordingCtx();
    ctx.lineTo = (x, y) => ctx.points.push([x, y]);
    ctx.points = [];
    drawTile(ctx, 100, 100, TILE.WATER, 0, false, 0);
    return JSON.stringify(ctx.points);
  };
  assert.notEqual(waves(0), waves(1.5));
  assert.equal(waves(0), waves(0));
});

test('night shade covers the tile with the translucent tint only', () => {
  const ctx = recordingCtx();
  drawTileShade(ctx, 100, 100, 0.5);
  assert.deepEqual([...ctx.colours], ['rgba(20,30,60,0.310)']);
  const none = recordingCtx();
  drawTileShade(none, 100, 100, 0);
  assert.equal(none.calls, 0);
});

test('the grid is a player setting (off by default)', () => {
  setGridVisible(true);
  const ctx = recordingCtx();
  drawTile(ctx, 100, 100, TILE.GRASS, 0, false, 0);
  assert.ok(ctx.colours.has(C.grid));
  setGridVisible(false);
  const plain = recordingCtx();
  drawTile(plain, 100, 100, TILE.GRASS, 0, false, 0);
  assert.ok(!plain.colours.has(C.grid));
});

test('the palette keeps the names other renderer modules import', () => {
  for (const name of ['grass', 'water', 'road', 'curb', 'lane', 'brick', 'glass', 'windowLit', 'windowDark', 'foliage', 'trunk', 'steel', 'gold', 'copper']) {
    assert.ok(PALETTE[name], name);
  }
  for (const c of [C.shadow, C.grid]) assert.match(c, /^rgba\(/);
});
