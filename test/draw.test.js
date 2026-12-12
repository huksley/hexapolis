import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TILE, ZONE, BUILDINGS, TILE_W, TILE_H, isoToScreen } from '../src/sim/core.js';
import {
  drawTile, drawBuilding, drawVehicle, drawTileShade, normalizeZone, setAnimTime,
  setGridVisible, setDetail,
} from '../src/render/draw.js';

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
    paints() { return this.count('fill') + this.count('stroke'); },
    // Values assigned to a property, in order.
    styles(name = 'fillStyle') { return calls.filter(([k]) => k === '=' + name).map(([, a]) => a[0]); },
  };
}

const ALL_TILES = Object.values(TILE);
const ALL_TYPES = Object.keys(BUILDINGS);

test('every TILE value draws a tile without throwing', () => {
  setGridVisible(true); // ground fill + outline; the outline is a player setting
  for (const tile of ALL_TILES) {
    const m = mockCtx();
    drawTile(m.ctx, 100.5, 50.5, tile, 0, false);
    assert.ok(m.paints() >= 2, `${tile}: ground fill + outline`);
    assert.equal(m.ctx.lineWidth, 1, `${tile}: outline stroke`);
  }
  // Unknown tile strings fall back to grass instead of throwing.
  const m = mockCtx();
  assert.doesNotThrow(() => drawTile(m.ctx, 0, 0, 'lava', 0, false));
  assert.ok(m.paints() >= 2);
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
});

test('zoning accepts numbers and zone strings, and tints the tile', () => {
  for (const zone of [1, 2, 3, ZONE.RESIDENTIAL, ZONE.COMMERCIAL, ZONE.INDUSTRIAL]) {
    const m = mockCtx();
    drawTile(m.ctx, 0, 0, TILE.GRASS, zone, false);
    const styles = m.styles();
    assert.ok(styles.some((s) => typeof s === 'string' && s.startsWith('rgba(')), `${zone}: translucent tint`);
    // Corner markers: small 3x3 squares in the zone color.
    const small = m.calls.filter(([k, a]) => k === 'fillRect' && a[2] === 3 && a[3] === 3);
    assert.ok(small.length >= 4, `${zone}: corner markers`);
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
  // Outline = stroke after the tile fill: off by default, on when switched on.
  const strokes = () => { const m = mockCtx(); drawTile(m.ctx, 0, 0, TILE.GRASS, 0, false); return m.count('stroke'); };
  setGridVisible(false);
  assert.equal(strokes(), 0, 'no outline by default');
  setGridVisible(true);
  assert.ok(strokes() >= 1, 'outline drawn with the grid on');
  setGridVisible(false);
  // Shadows: a building paints a ground shadow when detail is on, none when off.
  const shadowFills = () => {
    const m = mockCtx();
    drawBuilding(m.ctx, 100, 100, { type: 'house', density: 1 }, { time: 0, powered: true });
    return m.styles().filter((c) => c === 'rgba(20,30,20,0.28)').length;
  };
  setDetail(true);
  const withDetail = shadowFills();
  setDetail(false);
  const without = shadowFills();
  setDetail(true);
  assert.ok(withDetail >= 1, 'shadow painted with detail on');
  assert.ok(without < withDetail, 'shadow skipped with detail off');
});

test('roads draw asphalt and a lane marking; neighbors orient the dashes', () => {
  setGridVisible(true); // the helper below strips the outline from the path
  const plain = mockCtx();
  drawTile(plain.ctx, 0, 0, TILE.GRASS, 0, true);
  assert.ok(plain.count('fill') >= 3, 'curb, asphalt, lane');
  const styles = plain.styles();
  assert.ok(styles.includes('#4a4d55'), 'asphalt color');
  assert.ok(styles.includes('#f2d14b'), 'yellow lane');

  // Neighbor masks 0..15 all draw. A dash for an east-west road runs along
  // the +tx axis (down-right: x and y move together), one for a north-south
  // road along +ty (down-left: x and y move oppositely).
  const dash = (mask) => {
    const m = mockCtx();
    drawTile(m.ctx, 0, 0, TILE.GRASS, 0, true, mask);
    const at = m.calls.findIndex(([k, a]) => k === '=fillStyle' && a[0] === '#f2d14b');
    const pts = m.calls.slice(at).filter(([k]) => k === 'moveTo' || k === 'lineTo').map(([, a]) => a);
    return pts.slice(0, pts.length - 4); // drop the tile outline
  };
  for (let mask = 1; mask < 16; mask++) {
    const axes = ((mask & 10) ? 1 : 0) + ((mask & 5) ? 1 : 0);
    assert.equal(dash(mask).length, axes * 4, `mask ${mask}`);
  }
  const ew = dash(2), ns = dash(5);
  assert.equal(ew.length, 4, 'east-west road: one dash');
  assert.equal(ns.length, 4, 'north-south road: one dash');
  assert.equal(dash(10).length, 4, 'straight east-west: still one dash');
  assert.equal(dash(15).length, 8, 'junction: two dashes');
  // Without neighbor info the lane is a center dot that tiles as a dash.
  const m0 = mockCtx();
  drawTile(m0.ctx, 0, 0, TILE.GRASS, 0, true, 0);
  assert.ok(m0.calls.some(([k, a]) => k === 'fillRect' && a[2] === 4 && a[3] === 2), 'center dot');
  assert.ok(Math.sign(ew[1][0] - ew[0][0]) === Math.sign(ew[1][1] - ew[0][1]), 'ew dash runs down-right');
  assert.ok(Math.sign(ns[1][0] - ns[0][0]) !== Math.sign(ns[1][1] - ns[0][1]), 'ns dash runs down-left');
  setGridVisible(false); // back to the shipped default for the tests below
});

test('drawTileShade darkens a tile by 0..1', () => {
  const none = mockCtx();
  drawTileShade(none.ctx, 0, 0, 0);
  assert.equal(none.count('fill'), 0, 'no shade at darkness 0');
  const half = mockCtx();
  drawTileShade(half.ctx, 0, 0, 0.5);
  const dark = mockCtx();
  drawTileShade(dark.ctx, 0, 0, 1);
  assert.equal(half.count('fill'), 1);
  assert.equal(dark.count('fill'), 1);
  const alphaOf = (m) => Number(/rgba\(8,12,36,([\d.]+)\)/.exec(m.styles()[0])[1]);
  assert.ok(alphaOf(half) < alphaOf(dark), 'darker at darkness 1');
});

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
    }
  }
});

test('drawBuilding tolerates odd records', () => {
  const m = mockCtx();
  assert.doesNotThrow(() => drawBuilding(m.ctx, 0, 0, null), 'null building');
  assert.equal(m.count('save'), 0);
  const m2 = mockCtx();
  drawBuilding(m2.ctx, 0, 0, { type: 'volcano', x: 0, y: 0 }, {});
  assert.ok(m2.paints() >= 4, 'unknown type falls back to a generic building');
  const m3 = mockCtx();
  drawBuilding(m3.ctx, 0, 0, { type: 'house' }, { powered: false });
  assert.ok(m3.ctx.globalAlpha < 1, 'unpowered consumer is dimmed');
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
  // The blades are the last filled path: three triangles of length 18 whose
  // tips sit on a circle around the hub, so the first tip encodes the angle.
  const firstTip = (time) => {
    const m = mockCtx();
    drawBuilding(m.ctx, 0, 0, b, { time, powered: true });
    const i = m.calls.map(([k]) => k).lastIndexOf('fill');
    // The blade path is 3 triangles = 9 points, right before the hub fill.
    const path = m.calls.slice(0, i).filter(([k]) => k === 'lineTo' || k === 'moveTo').slice(-9);
    assert.equal(path.length, 9, 'three blades');
    return path[1][1]; // second point of the first triangle = first blade tip
  };
  const t0 = firstTip(0);
  assert.ok(Math.abs(Math.hypot(t0[0], t0[1] + 48.5) - 18) < 1e-6, 'tip sits on the blade circle');
  assert.notDeepEqual(firstTip(0), firstTip(0.35), 'blade position changes');
  assert.notDeepEqual(firstTip(0), firstTip(1), 'blade keeps rotating');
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
    return m.calls.filter(([k]) => k === 'fillRect').map(([, a]) => a[0]);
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
    return m.styles().filter((s) => s === color).length;
  };
  assert.ok(countColor(b, { night: 1 }, '#7a6a52') > 0, 'boarded windows from b.abandoned');
  assert.equal(countColor(b, { night: 1 }, '#ffd97a'), 0, 'no lit windows');
  assert.equal(countColor({ ...b, abandoned: false }, { night: 1 }, '#ffd97a') > 0, true, 'control: lit when not abandoned');
  assert.equal(countColor({ ...b, abandoned: false }, { night: 1, abandoned: true }, '#ffd97a'), 0, 'opts.abandoned overrides');
  assert.equal(countColor(b, { night: 1, abandoned: false }, '#ffd97a') > 0, true, 'opts.abandoned=false overrides b.abandoned');
  // Factory smoke stops, and the grey wash is applied (translucent grey fills).
  const f = mockCtx();
  drawBuilding(f.ctx, 0, 0, { type: 'factory', x: 0, y: 0, w: 2, h: 2, density: 2, powered: true, abandoned: true }, { time: 3, powered: true });
  assert.equal(f.calls.filter(([k, a]) => k === 'arc' && a[2] < 8).length, 0, 'no smoke puffs');
  assert.ok(f.styles().filter((s) => s === 'rgba(96,92,84,0.42)').length >= 3, 'grey wash over walls and top');
  const live = mockCtx();
  drawBuilding(live.ctx, 0, 0, { type: 'factory', x: 0, y: 0, w: 2, h: 2, density: 2, powered: true }, { time: 3, powered: true });
  assert.ok(live.calls.filter(([k, a]) => k === 'arc' && a[2] < 8).length > 0, 'control: smoke when live');
});
