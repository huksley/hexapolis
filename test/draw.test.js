import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TILE, ZONE, BUILDINGS, TILE_W, TILE_H, isoToScreen } from '../src/sim/core.js';
import { C, ZONE_TINT, PALETTE_COLORS, SMOKE, TRANSLUCENT } from '../src/render/palette.js';
import {
  drawTile, drawBuilding, drawVehicle, drawTileShade, normalizeZone, setAnimTime,
  setGridVisible, setDetail,
} from '../src/render/draw.js';
import { setSprites, spriteCount, paintedSprites } from '../src/render/buildings.js';

// Mock 2D context: records every call and every property assignment
// (fillStyle, lineWidth, globalAlpha...) in order.
function mockCtx() {
  const calls = [];
  const state = {};
  const ctx = new Proxy(state, {
    get(target, key) {
      if (key in target) return target[key];
      return (...args) => { calls.push([key, args]); };
    },
    set(target, key, value) {
      target[key] = value;
      calls.push(['=' + String(key), [value]]);
      return true;
    },
  });
  ctx.globalAlpha = 1;
  return {
    ctx,
    calls,
    count(name) { return calls.filter(([k]) => k === name).length; },
    paints() { return this.count('fillRect') + this.count('fill') + this.count('stroke'); },
    // Values assigned to a property, in order.
    styles(name = 'fillStyle') { return calls.filter(([k]) => k === '=' + name).map(([, a]) => a[0]); },
  };
}

const ALL_TILES = Object.values(TILE);
const ALL_TYPES = Object.keys(BUILDINGS);

// Tiles are scanline diamonds: integer-aligned fillRects in even world
// units only (no paths, nothing anti-aliased). 16 rows of 2, 6, ... 30 px.
function rects(m) {
  const out = [];
  let style = null;
  for (const [k, a] of m.calls) {
    if (k === '=fillStyle') style = a[0];
    else if (k === 'fillRect') out.push({ x: a[0], y: a[1], w: a[2], h: a[3], style });
  }
  return out;
}
function laneDots(mask) {
  const m = mockCtx();
  drawTile(m.ctx, 0, 0, TILE.GRASS, 0, true, mask);
  return rects(m).filter((r) => r.style === C.lane).map((r) => [r.x / 2, r.y / 2]);
}

test('every TILE value draws a tile without throwing', () => {
  setGridVisible(true); // ground rows + outline; the outline is a player setting
  for (const tile of ALL_TILES) {
    const m = mockCtx();
    drawTile(m.ctx, 100.5, 50.5, tile, 0, false);
    const r = rects(m);
    assert.ok(r.length >= 15 + 15, `${tile}: diamond rows + grid outline`);
    // Nothing but whole-pixel rects: even world units (= whole art pixels).
    for (const q of r) {
      for (const v of [q.x, q.y, q.w, q.h]) assert.equal(v % 2, 0, `${tile}: ${JSON.stringify(q)} on the pixel grid`);
    }
  }
  // Unknown tile strings fall back to grass instead of throwing.
  const m = mockCtx();
  assert.doesNotThrow(() => drawTile(m.ctx, 0, 0, 'lava', 0, false));
  assert.ok(rects(m).length >= 15);
});

test('drawTile checkerboard makes the grid read', () => {
  const colorAt = (tx, ty) => {
    const m = mockCtx();
    const p = isoToScreen(tx, ty);
    drawTile(m.ctx, p.x, p.y, TILE.GRASS, 0, false);
    return m.styles()[0];
  };
  assert.notEqual(colorAt(0, 0), colorAt(1, 0), 'neighbouring rows differ');
  assert.equal(colorAt(0, 0), colorAt(0, 2), 'rows two apart match');
  // The sparse tufts repeat every 2 x 2 tiles and differ inside that block.
  const tufts = (tx, ty) => {
    const m = mockCtx();
    const p = isoToScreen(tx, ty);
    drawTile(m.ctx, p.x, p.y, TILE.GRASS, 0, false);
    // single pixels, relative to the tile centre
    return rects(m).filter((q) => q.w === 2 && q.h === 2).map((q) => `${q.x - p.x},${q.y - p.y},${q.style}`).sort().join('|');
  };
  assert.equal(tufts(0, 0), tufts(2, 0), 'texture repeats every 2 tiles');
  assert.equal(tufts(0, 0), tufts(0, 2), 'texture repeats every 2 rows');
  assert.notEqual(tufts(0, 0), tufts(1, 1), 'neighbouring tiles are textured differently');
});

test('zoning accepts numbers and zone strings, and draws a strip along the upper edges', () => {
  setGridVisible(false);
  for (const zone of [1, 2, 3, ZONE.RESIDENTIAL, ZONE.COMMERCIAL, ZONE.INDUSTRIAL]) {
    const m = mockCtx();
    drawTile(m.ctx, 0, 0, TILE.GRASS, zone, false);
    const strip = rects(m).filter((q) => q.style === ZONE_TINT[normalizeZone(zone)]);
    // Top row (2 px) + 7 rows x (left 2 px, right 2 px), all above the middle.
    assert.equal(strip.length, 15, `${zone}: strip rects`);
    assert.ok(strip.every((q) => q.y <= 0 && q.h === 2 && q.w === 4), `${zone}: 2 px strip on the upper edges`);
    assert.ok(!rects(m).some((q) => typeof q.style === 'string' && q.style.startsWith('rgba(')), `${zone}: opaque palette colours only`);
  }
  assert.equal(normalizeZone(1), ZONE.RESIDENTIAL);
  assert.equal(normalizeZone(2), ZONE.COMMERCIAL);
  assert.equal(normalizeZone(3), ZONE.INDUSTRIAL);
  assert.equal(normalizeZone(ZONE.INDUSTRIAL), ZONE.INDUSTRIAL);
  assert.equal(normalizeZone(0), null);
  assert.equal(normalizeZone(ZONE.NONE), null);
  assert.equal(normalizeZone(undefined), null);
  assert.equal(normalizeZone('bogus'), null);
  assert.equal(normalizeZone(7), null);
});

test('tile grid and shadows are player settings (grid off, shadows on by default)', () => {
  // Outline = a 1 px rgba(0,0,0,0.18) diamond: off by default, on when switched on.
  const outline = () => { const m = mockCtx(); drawTile(m.ctx, 0, 0, TILE.GRASS, 0, false); return rects(m).filter((q) => q.style === C.grid).length; };
  setGridVisible(false);
  assert.equal(outline(), 0, 'no outline by default');
  setGridVisible(true);
  assert.equal(outline(), 30, 'outline drawn with the grid on: 2 px top + 2 x 14 side pixels + 2 px bottom');
  setGridVisible(false);
  // Shadows: a building paints a ground shadow when detail is on, none when off.
  const shadowFills = () => {
    const m = mockCtx();
    drawBuilding(m.ctx, 100, 100, { type: 'house', density: 1 }, { time: 0, powered: true });
    return m.styles().filter((c) => c === C.shadow).length;
  };
  // (The shadow is part of the cached sprite; the key includes the detail flag.)
  setDetail(true);
  const withDetail = shadowFills();
  setDetail(false);
  const without = shadowFills();
  setDetail(true);
  assert.ok(withDetail >= 1, 'shadow painted with detail on');
  assert.ok(without < withDetail, 'shadow skipped with detail off');
});

test('roads draw asphalt, a curb on open edges and lane dashes toward each neighbour', () => {
  setGridVisible(true);
  const plain = mockCtx();
  drawTile(plain.ctx, 0, 0, TILE.GRASS, 0, true);
  const r = rects(plain);
  assert.ok(r.some((q) => q.style === C.road), 'asphalt');
  assert.ok(r.some((q) => q.style === C.curb), 'curb');
  assert.ok(!r.some((q) => q.style === C.lane), 'isolated tile: plain asphalt, no marking');

  // Closed tile: the outermost pixel of every row is curb (1 px lighter ring).
  const ring = r.filter((q) => q.style === C.curb);
  assert.ok(ring.length >= 15, 'curb on every row');
  // An east-west road (mask 10) is open on its lower-right and upper-left
  // edges: rows 0-7 have no left curb pixel, rows 8-15 no right curb pixel.
  const ew = rects((() => { const m = mockCtx(); drawTile(m.ctx, 0, 0, TILE.GRASS, 0, true, 10); return m; })());
  const row = (y) => ew.filter((q) => q.y === y);
  // Top row (2 px, world x -2..2): open on the left -> asphalt from x=-2,
  // but it stops one pixel short of the closed right edge (that pixel is curb).
  const top = row(-16).find((q) => q.style === C.road);
  assert.equal(top.x, -2, 'top row asphalt reaches the open (left) edge');
  assert.equal(top.x + top.w, 0, 'top row keeps a 1 px curb on the closed (right) edge');
  const bottom = row(14).find((q) => q.style === C.road);
  assert.equal(bottom.x + bottom.w, 2, 'bottom row asphalt reaches the open (right) edge');
  assert.equal(bottom.x, 0, 'bottom row keeps a 1 px curb on the closed (left) edge');

  // Lane dashes: one pixel per connected neighbour plus the centre, laid
  // out as 2:1 step lines; junctions of three or more roads stay plain.
  for (let mask = 1; mask < 16; mask++) {
    const dots = laneDots(mask);
    const bits = [1, 2, 4, 8].filter((b) => mask & b).length;
    if (bits >= 3) assert.equal(dots.length, 0, `mask ${mask}: junction is plain`);
    else assert.equal(dots.length, bits + 1, `mask ${mask}: centre + one pixel per neighbour`);
  }
  assert.deepEqual(laneDots(2), [[0, 0], [2, 1]], 'east: dash steps down-right');
  assert.deepEqual(laneDots(8), [[0, 0], [-2, -1]], 'west: dash steps up-left');
  assert.deepEqual(laneDots(10), [[0, 0], [2, 1], [-2, -1]], 'straight east-west: a 2:1 line through the centre');
  assert.deepEqual(laneDots(5), [[0, 0], [2, -1], [-2, 1]], 'straight north-south: a 2:1 line through the centre');
  assert.deepEqual(laneDots(3), [[0, 0], [2, -1], [2, 1]], 'north-east corner bends around the centre');
  // Without neighbour info the tile is plain asphalt.
  const m0 = mockCtx();
  drawTile(m0.ctx, 0, 0, TILE.GRASS, 0, true);
  assert.ok(!rects(m0).some((q) => q.style === C.lane), 'no neighbours: no marking');
  setGridVisible(false); // back to the shipped default for the tests below
});

test('drawTileShade darkens a tile by 0..1', () => {
  const none = mockCtx();
  drawTileShade(none.ctx, 0, 0, 0);
  assert.equal(none.count('fillRect'), 0, 'no shade at darkness 0');
  const half = mockCtx();
  drawTileShade(half.ctx, 0, 0, 0.5);
  const dark = mockCtx();
  drawTileShade(dark.ctx, 0, 0, 1);
  // The shade covers exactly the tile rows (15 rects, like the diamond).
  assert.equal(half.count('fillRect'), 15);
  assert.equal(dark.count('fillRect'), 15);
  const alphaOf = (m) => Number(/rgba\(20,30,60,([\d.]+)\)/.exec(m.styles()[0])[1]);
  assert.ok(alphaOf(half) < alphaOf(dark), 'darker at darkness 1');
});

// Rasterize the fillRects of a mock into a map of colour -> pixel count
// (1 art px = a 2x2 world fillRect; anything else is a pixel-discipline bug).
function pixelCounts(m) {
  const counts = new Map();
  for (const q of rects(m)) {
    assert.ok(q.x % 2 === 0, `fillRect x ${q.x} is even (whole art px)`);
    assert.ok(q.y % 2 === 0, `fillRect y ${q.y} is even`);
    assert.ok(q.w % 2 === 0, `fillRect w ${q.w} is even`);
    assert.equal(q.h, 2, 'fillRect is one art px tall');
    counts.set(q.style, (counts.get(q.style) || 0) + q.w / 2);
  }
  return counts;
}

test('every BUILDINGS type draws something for day, night, unpowered, hovered', () => {
  for (const type of ALL_TYPES) {
    const spec = BUILDINGS[type];
    const b = { id: 1, type, x: 3, y: 4, w: spec.w, h: spec.h, density: spec.density || 1, powered: true, watered: true };
    const p = isoToScreen(b.x + (b.w - 1) / 2, b.y + (b.h - 1) / 2);
    for (const opts of [
      {},
      { time: 1.5, powered: true },
      { time: 3, powered: false },
      { time: 2, powered: true, night: 0.8 },
      { time: 2, powered: false, night: 0.8 },
      { time: 2, powered: true, hovered: true, zone: ZONE.RESIDENTIAL },
    ]) {
      const m = mockCtx();
      assert.doesNotThrow(() => drawBuilding(m.ctx, p.x, p.y, b, opts), `${type} ${JSON.stringify(opts)}`);
      assert.ok(m.paints() >= 4, `${type}: draws a structure (got ${m.paints()} paints)`);
      assert.equal(m.count('save'), 1, `${type}: save/restore balanced`);
      assert.equal(m.count('restore'), 1, `${type}: save/restore balanced`);
      assert.equal(m.count('fill'), 0, `${type}: no paths, only whole-pixel rects`);
      assert.equal(m.count('arc'), 0, `${type}: no arcs`);
    }
  }
});

test('building sprites use palette colours on whole art pixels', () => {
  for (const type of ALL_TYPES) {
    const spec = BUILDINGS[type];
    for (const era of [0, 2, 5]) {
      const b = { id: 1, type, x: 3, y: 4, w: spec.w, h: spec.h, density: spec.density || 1, era, powered: true };
      const m = mockCtx();
      drawBuilding(m.ctx, 0, 0, b, { time: 1, powered: true, night: 1 });
      for (const [colour, n] of pixelCounts(m)) {
        assert.ok(PALETTE_COLORS.has(colour) || TRANSLUCENT.has(colour), `${type} era ${era}: ${colour} (${n} px) is a palette colour`);
      }
    }
  }
});

test('drawBuilding tolerates odd records', () => {
  const m = mockCtx();
  assert.doesNotThrow(() => drawBuilding(m.ctx, 0, 0, null, {}), 'null building');
  assert.equal(m.count('save'), 0);
  const m2 = mockCtx();
  drawBuilding(m2.ctx, 0, 0, { type: 'volcano', x: 0, y: 0 }, {});
  assert.ok(m2.paints() >= 4, 'unknown type falls back to a generic building');
  const m3 = mockCtx();
  drawBuilding(m3.ctx, 0, 0, { type: 'house' }, { powered: false });
  // Unpowered consumer: the facade is one step darker (dim map) and nothing glows.
  const dimmed = pixelCounts(m3);
  const m4 = mockCtx();
  drawBuilding(m4.ctx, 0, 0, { type: 'house' }, { powered: true });
  const live = pixelCounts(m4);
  assert.ok(dimmed.get(C.wallCreamMid) > 0, 'unpowered house uses the dim plaster tone');
  assert.equal(live.get(C.wallCreamMid) || 0, 0, 'powered house does not');
  assert.equal(dimmed.get(C.windowLit) || 0, 0, 'no lit windows');
  assert.doesNotThrow(() => drawBuilding(mockCtx().ctx, 0, 0, { type: 'tower', x: 0, y: 0, w: NaN, h: -3, era: 99, density: 7 }, { time: NaN }));
});

test('types are visually distinct', () => {
  const seen = new Map();
  for (const type of ALL_TYPES) {
    const spec = BUILDINGS[type];
    const b = { type, x: 2, y: 2, w: spec.w, h: spec.h, density: spec.density || 1, powered: true };
    const p = isoToScreen(b.x + (b.w - 1) / 2, b.y + (b.h - 1) / 2);
    const m = mockCtx();
    drawBuilding(m.ctx, p.x, p.y, b, { time: 0, powered: true });
    // Signature: colors used and number of paint calls.
    const sig = m.styles().join('|') + '#' + m.paints();
    assert.ok(!seen.has(sig), `${type} looks identical to ${seen.get(sig)}`);
    seen.set(sig, type);
  }
});

test('night lights windows only when powered', () => {
  const b = { type: 'apartment', x: 0, y: 0, w: 2, h: 2, density: 2, powered: true };
  const countColor = (opts, color) => {
    const m = mockCtx();
    drawBuilding(m.ctx, 0, 0, b, opts);
    return m.styles().filter((s) => s === color).length;
  };
  assert.ok(countColor({ night: 1, powered: true }, '#ffd97a') > 0, 'lit windows at night');
  assert.equal(countColor({ night: 1, powered: false }, '#ffd97a'), 0, 'no lit windows without power');
  assert.equal(countColor({ night: 0 }, '#ffd97a'), 0, 'no lit windows at day');
});

test('wind turbine blades rotate with time', () => {
  const b = { type: 'wind', x: 0, y: 0, w: 1, h: 1, powered: true };
  // Blades are white lines from the hub: the lit pixels at the far left and
  // right of the rotor change with time, and stop when abandoned.
  const bladePixels = (time, extra = {}) => {
    const m = mockCtx();
    drawBuilding(m.ctx, 0, 0, b, { time, powered: true, ...extra });
    const white = rects(m).filter((q) => q.style === C.wallWhite).map((q) => [q.x, q.y]);
    return white;
  };
  const t0 = bladePixels(0), t1 = bladePixels(0.35);
  assert.ok(t0.length > 4, 'blades drawn');
  assert.notDeepEqual(t0, t1, 'blade position changes');
  assert.notDeepEqual(t0, bladePixels(1), 'blade keeps rotating');
  // Unpowered turbines turn slowly but still move; abandoned ones freeze.
  assert.notDeepEqual(bladePixels(0, { powered: false }), bladePixels(2, { powered: false }), 'unpowered turbine still turns (slowly)');
  assert.deepEqual(bladePixels(0, { abandoned: true }), bladePixels(5, { abandoned: true }), 'abandoned turbine is frozen');
});

test('drawVehicle draws cars, trucks and pedestrians in every direction', () => {
  for (const kind of ['car', 'truck', 'ped']) {
    for (let dir = 0; dir < 4; dir++) {
      const m = mockCtx();
      const agent = { id: 3, kind, dir, x: 1.5, y: 2.5 };
      assert.doesNotThrow(() => drawVehicle(m.ctx, 10, 20, agent, { time: 1 }), `${kind} dir ${dir}`);
      assert.ok(m.count('fill') >= 2, `${kind} dir ${dir}: draws a body`);
      assert.equal(m.count('save'), m.count('restore'));
    }
  }
  // Cars heading east vs west point opposite ways: body is offset differently.
  const tipX = (dir) => {
    const m = mockCtx();
    drawVehicle(m.ctx, 0, 0, { id: 1, kind: 'car', dir }, {});
    return m.calls.filter(([k]) => k === 'moveTo').map(([, a]) => a[0]);
  };
  assert.notDeepEqual(tipX(1), tipX(3));
  assert.doesNotThrow(() => drawVehicle(mockCtx().ctx, 0, 0, null, {}));
});

test('animation helper animates water', () => {
  const waveX = (t) => {
    setAnimTime(t);
    const m = mockCtx();
    drawTile(m.ctx, 0, 0, TILE.WATER, 0, false);
    return rects(m).filter((q) => q.style === C.wave).map((q) => q.x);
  };
  assert.notDeepEqual(waveX(0), waveX(1.3));
  setAnimTime(0);
});

test('a full 64x64 map of tiles stays cheap', () => {
  const m = mockCtx();
  const tiles = Object.values(TILE);
  const started = process.hrtime.bigint();
  for (let i = 0; i < 64 * 64; i++) {
    drawTile(m.ctx, (i % 64) * 10, (i >> 6) * 10, tiles[i % tiles.length], (i % 4), i % 3 === 0);
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  // Mock records every call, so this is an upper bound; just guard against
  // accidental per-tile allocation blow-ups.
  assert.ok(ms < 500, `4096 tiles took ${ms.toFixed(1)} ms with a recording mock`);
});

test('abandoned buildings are boarded up and never glow', () => {
  const b = { type: 'apartment', x: 0, y: 0, w: 2, h: 2, density: 2, powered: true, abandoned: true };
  const countColor = (building, opts, color) => {
    const m = mockCtx();
    drawBuilding(m.ctx, 0, 0, building, opts);
    return pixelCounts(m).get(color) || 0;
  };
  assert.ok(countColor(b, { night: 1 }, C.trunk) > 0, 'boarded windows from b.abandoned');
  assert.equal(countColor(b, { night: 1 }, C.windowLit), 0, 'no lit windows');
  assert.equal(countColor({ ...b, abandoned: false }, { night: 1 }, C.windowLit) > 0, true, 'control: lit when not abandoned');
  assert.equal(countColor({ ...b, abandoned: false }, { night: 1, abandoned: true }, C.windowLit), 0, 'opts.abandoned overrides');
  assert.equal(countColor(b, { night: 1, abandoned: false }, C.windowLit) > 0, true, 'opts.abandoned=false overrides b.abandoned');
  // Factory smoke stops when abandoned: no translucent grey pixels.
  const f = mockCtx();
  drawBuilding(f.ctx, 0, 0, { type: 'factory', x: 0, y: 0, w: 2, h: 2, density: 2, powered: true, abandoned: true }, { time: 3, powered: true });
  assert.equal(pixelCounts(f).has(SMOKE[0]), false, 'no smoke puffs');
  const live = mockCtx();
  drawBuilding(live.ctx, 0, 0, { type: 'factory', x: 0, y: 0, w: 2, h: 2, density: 2, powered: true }, { time: 3, powered: true });
  assert.ok(pixelCounts(live).has(SMOKE[0]), 'control: smoke when live');
});

test('300 buildings draw in under 8 ms a frame (cached sprites)', () => {
  // Browser path: offscreen canvases per sprite key, blitted with drawImage.
  const canvases = [];
  const factory = () => { const cv = { width: 0, height: 0, ctx: mockCtx().ctx }; cv.getContext = () => cv.ctx; canvases.push(cv); return cv; };
  setSprites(true, factory);
  try {
    const m = mockCtx();
    const types = ['house', 'apartment', 'tower', 'shop', 'office', 'mall', 'warehouse', 'factory', 'refinery', 'coal', 'wind', 'solar', 'watertower', 'fire', 'police', 'school', 'hospital', 'park', 'plaza', 'tree', 'coit', 'transamerica', 'ferry', 'paintedladies', 'palace', 'salesforce'];
    const buildings = [];
    for (let i = 0; i < 300; i++) {
      const type = types[i % types.length];
      const spec = BUILDINGS[type];
      buildings.push({ id: i + 1, type, x: (i * 7) % 60, y: (i * 13) % 60, w: spec.w, h: spec.h, density: 1 + (i % 3), era: i % 6, powered: i % 5 !== 0 });
    }
    // Warm the cache, then time the steady state.
    for (const b of buildings) drawBuilding(m.ctx, b.x * TILE_W, b.y * TILE_H, b, { time: 1, powered: b.powered });
    const before = paintedSprites();
    const started = process.hrtime.bigint();
    for (let frame = 0; frame < 3; frame++) {
      for (const b of buildings) drawBuilding(m.ctx, b.x * TILE_W, b.y * TILE_H, b, { time: 1 + frame * 0.5, powered: b.powered });
    }
    const ms = Number(process.hrtime.bigint() - started) / 1e6 / 3;
    assert.ok(paintedSprites() > before, 'animated sprites repaint for a new phase');
    assert.ok(ms < 8, `300 buildings took ${ms.toFixed(2)} ms per frame`);
    assert.equal(m.count('drawImage'), 1200, 'one drawImage per building (warm-up + 3 frames)');
    assert.ok(spriteCount() > 0);
  } finally {
    setSprites(false);
  }
});
