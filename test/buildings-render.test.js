// Render tests for the building and vehicle models: every model is solid
// (no holes in its silhouette) in every direction and era, the eras and
// landmarks differ, windows follow the night rules, and the models stay
// cheap. Uses the recording context and rasterizer from draw.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILDINGS } from '../src/sim/core.js';
import { C, PALETTE_COLORS, CAR_COLORS, PED_COLORS } from '../src/render/palette.js';
import { drawBuilding, drawBuildingGlow } from '../src/render/buildings.js';
import { drawVehicle, drawVehicleGlow } from '../src/render/vehicles.js';

function recordingCtx() {
  const fills = [];
  let current = null;
  const ctx = {
    fills, get calls() { return fills.length; },
    fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt', globalAlpha: 1,
    beginPath() { current = { pts: [] }; },
    moveTo(x, y) { current.pts.push([x, y]); },
    lineTo(x, y) { current.pts.push([x, y]); },
    closePath() {},
    fill() { current.colour = ctx.fillStyle; fills.push(current); },
    stroke() { fills.push({ colour: ctx.strokeStyle, pts: current ? current.pts : [], stroke: true }); },
    fillRect(x, y, w, h) { fills.push({ colour: ctx.fillStyle, rect: [x, y, w, h] }); },
    arc() {}, drawImage() {},
  };
  return ctx;
}

// Paint the polygon fills into a grid (step px per cell), later fills win.
function raster(ctx, { x0 = -60, x1 = 60, y0 = -120, y1 = 40, step = 1 } = {}) {
  const inside = (pts, x, y) => {
    let hit = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  };
  const cols = Math.ceil((x1 - x0) / step), rows = Math.ceil((y1 - y0) / step);
  const grid = Array.from({ length: rows }, () => new Array(cols).fill(null));
  for (const f of ctx.fills) {
    if (!f.pts || f.pts.length || f.stroke) continue;
    if (!f.rect) continue;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const x = x0 + (c + 0.5) * step, y = y0 + (r + 0.5) * step;
      if (x >= f.rect[0] && x < f.rect[0] + f.rect[2] && y >= f.rect[1] && y < f.rect[1] + f.rect[3]) grid[r][c] = f.colour;
    }
  }
  for (const f of ctx.fills) {
    if (!f.pts || f.pts.length < 3 || f.stroke) continue;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const x = x0 + (c + 0.5) * step, y = y0 + (r + 0.5) * step;
      if (inside(f.pts, x, y)) grid[r][c] = f.colour;
    }
  }
  return { grid, x0, y0, step };
}

// Solid: every row between the top and the bottom is one run of painted
// cells (no background hole inside the hull).
// Solid: no enclosed background cell inside the painted shape. Background
// cells are flood-filled from the grid border; any unpainted cell that is
// not reachable from outside is a hole (a concave silhouette, a chimney
// beside a roof peak, a car's ground clearance, is fine).
function assertSolid(r, label, maxHoleCells = 0) {
  const rows = r.grid.length, cols = r.grid[0].length;
  const painted = r.grid.map((row) => row.map((v) => v !== null));
  assert.ok(painted.some((row) => row.some(Boolean)), `${label}: nothing painted`);
  const outside = Array.from({ length: rows }, () => new Array(cols).fill(false));
  const stack = [];
  const push = (i, j) => { if (i >= 0 && i < rows && j >= 0 && j < cols && !painted[i][j] && !outside[i][j]) { outside[i][j] = true; stack.push([i, j]); } };
  for (let i = 0; i < rows; i++) { push(i, 0); push(i, cols - 1); }
  for (let j = 0; j < cols; j++) { push(0, j); push(rows - 1, j); }
  while (stack.length) { const [i, j] = stack.pop(); push(i - 1, j); push(i + 1, j); push(i, j - 1); push(i, j + 1); }
  // label the enclosed regions and allow tiny ones (a seam of a few
  // cells where two faces meet at a grazing angle)
  const seen = Array.from({ length: rows }, () => new Array(cols).fill(false));
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    if (painted[i][j] || outside[i][j] || seen[i][j]) continue;
    const region = [[i, j]]; seen[i][j] = true;
    for (let k = 0; k < region.length; k++) for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = region[k][0] + di, b = region[k][1] + dj;
      if (a >= 0 && a < rows && b >= 0 && b < cols && !painted[a][b] && !outside[a][b] && !seen[a][b]) { seen[a][b] = true; region.push([a, b]); }
    }
    assert.ok(region.length <= maxHoleCells, `${label}: hole of ${region.length} cells at row ${region[0][0]}, col ${region[0][1]}`);
  }
  return { first: 0, last: rows - 1, width: cols };
}

const isShadeOfPalette = (colour) => {
  if (!colour || colour.startsWith('rgba')) return true;
  const n = parseInt(colour.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  for (const hex of PALETTE_COLORS) {
    const m = parseInt(hex.slice(1), 16);
    const pr = (m >> 16) & 255, pg = (m >> 8) & 255, pb = m & 255;
    const k = (r + g + b) / (pr + pg + pb);
    if (k > 0 && Math.abs(r - pr * k) <= 14 && Math.abs(g - pg * k) <= 14 && Math.abs(b - pb * k) <= 14) return true;
  }
  return false;
};

const ZONES = ['house', 'shop', 'warehouse', 'apartment', 'office', 'factory', 'tower', 'mall', 'refinery', 'condo'];
const CIVIC = ['power', 'water', 'school', 'hospital', 'police', 'fire', 'park', 'stadium'];
const LANDMARKS = ['coit', 'transamerica', 'ferry', 'paintedladies', 'palace', 'salesforce'];
const known = (list) => list.filter((t) => BUILDINGS[t]);

function draw(type, era, density, extra = {}) {
  const def = BUILDINGS[type];
  const ctx = recordingCtx();
  const b = { id: 3, type, x: 1, y: 1, w: def.w, h: def.h, era, density, powered: true, ...extra };
  const top = drawBuilding(ctx, 0, 0, b, { night: 0, powered: true });
  return { ctx, top, b };
}

// The set of colours a draw used, as a signature.
const sig = (ctx) => [...new Set(ctx.fills.map((f) => f.colour))].sort().join(',');

test('every zone building is solid in every era, density and variant', () => {
  for (const type of known(ZONES)) {
    for (let era = 0; era < 6; era++) for (let density = 1; density <= 3; density++) {
      const { ctx } = draw(type, era, density);
      assert.ok(ctx.fills.length > 3, `${type} e${era} d${density}: draws faces`);
      for (const f of ctx.fills) assert.ok(isShadeOfPalette(f.colour), `${type} e${era}: ${f.colour}`);
      assertSolid(raster(ctx, { step: 2 }), `${type} e${era} d${density}`, 2);
    }
  }
});

test('every civic building is solid', () => {
  for (const type of known(CIVIC)) {
    const { ctx } = draw(type, 2, 1);
    assert.ok(ctx.fills.length > 3, `${type}: draws faces`);
    assertSolid(raster(ctx, { step: 2 }), type, 2);
  }
});

test('the six landmarks are solid and each has its own silhouette', () => {
  const shapes = new Map();
  for (const type of LANDMARKS) {
    const def = BUILDINGS[type];
    assert.ok(def, `${type} is a landmark`);
    const { ctx, top } = draw(type, 2, 1);
    assert.ok(top > 0.5, `${type}: taller than a house (${top})`);
    assertSolid(raster(ctx, { x0: -140, x1: 140, y0: -160, y1: 60, step: 2 }), type, 2);
    for (const f of ctx.fills) assert.ok(isShadeOfPalette(f.colour), `${type}: ${f.colour}`);
    // silhouette signature: painted cells per row, downsampled
    const r = raster(ctx, { x0: -140, x1: 140, y0: -160, y1: 60, step: 4 });
    const shape = r.grid.map((row) => row.map((v) => (v ? '1' : '0')).join('')).join('|');
    shapes.set(type, shape);
  }
  const all = [...shapes.values()];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) assert.notEqual(all[i], all[j], 'landmarks share a silhouette');
});

test('eras change the look of a zone building', () => {
  for (const type of ['apartment', 'office', 'shop']) {
    const seen = new Set();
    for (let era = 0; era < 6; era++) seen.add(sig(draw(type, era, 2).ctx));
    assert.ok(seen.size >= 5, `${type}: ${seen.size} distinct eras`);
  }
});

test('density changes a zone building: residential grows taller, the others bulkier', () => {
  const tops = [1, 2, 3].map((d) => draw('apartment', 3, d).top);
  assert.ok(tops[0] < tops[1] && tops[1] < tops[2], `apartment heights ${tops}`);
  // office (d2) -> mall (d3): a different, wider model (silhouette differs)
  for (const type of ['office', 'warehouse']) {
    const s2 = sig(draw(type, 3, 2).ctx), s3 = sig(draw(type, 3, 3).ctx);
    assert.notEqual(s2, s3, `${type}: d2 and d3 differ`);
  }
});

test('window glow only at night, only lit windows, never unpowered or abandoned', () => {
  const b = { id: 3, type: 'apartment', x: 1, y: 1, w: 1, h: 1, era: 3, density: 2, powered: true };
  const glow = (opts) => { const ctx = recordingCtx(); drawBuildingGlow(ctx, 0, 0, { ...b, ...opts }, { night: opts.night ?? 1, time: 0 }); return ctx.fills; };
  assert.equal(glow({ night: 0 }).length, 0, 'day: no glow');
  assert.equal(glow({ night: 0.3 }).length, 0, 'dusk below the threshold: no glow');
  assert.ok(glow({ night: 1 }).length > 0, 'night: lit windows');
  assert.equal(glow({ night: 1, powered: false }).length, 0, 'unpowered: dark');
  assert.equal(glow({ night: 1, abandoned: true }).length, 0, 'abandoned: dark');
  for (const f of glow({ night: 1 })) assert.equal(f.colour, C.windowLit, 'glow uses windowLit only');
});

test('hover outline draws a closed stroke around the footprint', () => {
  const ctx = recordingCtx();
  const def = BUILDINGS.house;
  drawBuilding(ctx, 0, 0, { id: 1, type: 'house', x: 1, y: 1, w: 1, h: 1, era: 0, density: 1 }, { hovered: true });
  const strokes = ctx.fills.filter((f) => f.stroke);
  assert.ok(strokes.length >= 1, 'outline drawn');
  assert.ok(strokes.every((s) => s.pts.length >= 4), 'closed polygon');
});

// ------------------------------------------------------------ facade layout

// A flat fill is a quad on a south wall (the plane y = at) or an east wall
// (x = at) when its four points are the projection of a rectangle in that
// plane. Returns the rectangle in tile units, or null. Projection:
// sx = (x - y) * 32, sy = (x + y) * 16 - z * 32, so on a south wall
// x = at + sx / 32 and z = at + sx / 64 - sy / 32; on an east wall
// y = at - sx / 32 and z = at - sx / 64 - sy / 32.
function wallRect(f, colour, at, from = 0) {
  if (f.colour !== colour || f.stroke || !f.pts || f.pts.length < 4 || f.pts.length % 4) return null;
  const eq = (a, b) => Math.abs(a - b) < 1e-3;
  const [p0, p1, p2, p3] = f.pts.slice(from, from + 4);
  // a rectangle in a wall plane: two vertical edges (same sx) joined by two
  // 2:1 edges; on a south wall those run down-right (+x), on an east wall
  // down-left (+y)
  const vert = (a, b) => eq(a[0], b[0]) && !eq(a[1], b[1]);
  if (!(vert(p0, p3) && vert(p1, p2))) return null;
  const d = [p1[0] - p0[0], p1[1] - p0[1]];
  const side = Math.abs(d[1] * 2 - d[0]) < 1e-6 ? 'S' : Math.abs(d[1] * 2 + d[0]) < 1e-6 ? 'E' : null;
  if (!side) return null;
  const q = f.pts.slice(from, from + 4).map(([sx, sy]) => (side === 'S'
    ? { a: at + sx / 32, z: at + sx / 64 - sy / 32 }
    : { a: at - sx / 32, z: at - sx / 64 - sy / 32 }));
  const as = q.map((p) => p.a), zs = q.map((p) => p.z);
  const a0 = Math.min(...as), a1 = Math.max(...as), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const corners = q.every((p) => (eq(p.a, a0) || eq(p.a, a1)) && (eq(p.z, z0) || eq(p.z, z1)));
  return corners ? { side, at, a0, a1, z0, z1 } : null;
}

// Every quad of a fill (consecutive faces of one colour share a path).
function quads(f, colour, at) {
  const out = [];
  for (let i = 0; i + 4 <= f.pts.length; i += 4) { const r = wallRect(f, colour, at, i); if (r) out.push(r); }
  return out;
}

// The glass rectangles of a model by wall (both walls of a 1-tile-deep house
// sit at 0.43), sorted along the wall.
function windows(ctx, colour, at = 0.43) {
  const out = { S: [], E: [] };
  for (const f of ctx.fills) for (const r of quads(f, colour, at)) out[r.side].push(r);
  for (const side of ['S', 'E']) out[side].sort((p, q) => p.a0 - q.a0 || p.z0 - q.z0);
  return out;
}

// The windows of a storey grid: glass of the row height whose bottom sits
// at the storey pitch (the door and a bay's own glass are not on it).
function storeyWindows(list, h, base = 0) {
  return list.filter((x) => Math.abs(x.z1 - x.z0 - h) < 1e-6 && Math.abs(((x.z0 - base) / FLOOR) - Math.round((x.z0 - base) / FLOOR)) < 1e-6 && x.z0 >= base - 1e-6);
}

// Group a wall's windows into rows by their bottom edge.
function rows(list) {
  const out = [];
  for (const w of list) {
    const row = out.find((r) => Math.abs(r.z0 - w.z0) < 1e-6 && Math.abs(r.z1 - w.z1) < 1e-6);
    if (row) row.a.push(w); else out.push({ z0: w.z0, z1: w.z1, a: [w] });
  }
  return out.sort((p, q) => p.z0 - q.z0);
}

const FLOOR = 0.2;
const house = (era, id = 3, extra = {}) => {
  const ctx = recordingCtx();
  drawBuilding(ctx, 0, 0, { id, type: 'house', x: 1, y: 1, w: 1, h: 1, era, density: 1, powered: true, ...extra }, { night: 0, powered: true, zoom: 1 });
  return ctx;
};

test('facade: every storey has one row of windows on the same columns', () => {
  for (const [era, colour, h, base] of [[0, C.windowDark, 0.1, 0.08], [2, C.glassDark, 0.07, 0.09], [3, C.glassDark, 0.085, 0.085]]) {
    for (const side of ['S', 'E']) {
      const w = storeyWindows(windows(house(era), colour)[side], h, base);
      assert.ok(w.length >= 2, `era ${era} ${side}: windows drawn`);
      const rs = rows(w);
      // (the east wall of the 1980 house gives its ground storey to the garage)
      assert.ok(rs.length >= (era === 3 && side === 'E' ? 1 : 2), `era ${era} ${side}: ${rs.length} rows`);
      // one row per storey, at the storey pitch
      for (let i = 1; i < rs.length; i++) assert.ok(Math.abs((rs[i].z0 - rs[i - 1].z0) - FLOOR) < 1e-6, `era ${era} ${side}: rows one storey apart`);
      // every row's windows sit on one column grid for the whole wall: the
      // centres of all rows' windows, taken together, are a run of columns
      // one pitch apart (a door or a bay may take a column of a storey, but
      // no storey gets a column of its own)
      if (era === 0) {
        // punched windows: the centres of all rows' windows, taken together,
        // are a run of columns one pitch apart
        const centres = [...new Set(w.map((x) => ((x.a0 + x.a1) / 2).toFixed(4)))].map(Number).sort((p, q) => p - q);
        for (let i = 1; i < centres.length; i++) assert.ok(Math.abs(centres[i] - centres[i - 1] - 0.15) < 1e-3, `${side}: columns ${centres[i - 1]} and ${centres[i]} are not one pitch apart`);
      } else {
        // ribbons: every storey shows the same panes as the top storey, less
        // the ones a door or a bay takes
        const top = rs[rs.length - 1].a.map((x) => `${x.a0.toFixed(4)}..${x.a1.toFixed(4)}`);
        for (const r of rs) for (const x of r.a) assert.ok(top.includes(`${x.a0.toFixed(4)}..${x.a1.toFixed(4)}`), `era ${era} ${side}: pane ${x.a0.toFixed(3)} of row ${r.z0.toFixed(2)} is not in the top row`);
      }
    }
  }
});

test('facade: a clear margin at every wall corner', () => {
  // the walls of a 1x1 house run from -0.43 to 0.43
  for (const [era, colour, h, base] of [[0, C.windowDark, 0.1, 0.08], [2, C.glassDark, 0.07, 0.09], [3, C.glassDark, 0.085, 0.085]]) {
    const all = windows(house(era), colour);
    const w = { S: storeyWindows(all.S, h, base), E: storeyWindows(all.E, h, base) };
    for (const [side, list] of Object.entries(w)) {
      assert.ok(list.length, `${side}: windows`);
      const a0 = Math.min(...list.map((x) => x.a0)), a1 = Math.max(...list.map((x) => x.a1));
      assert.ok(a0 >= -0.43 + 0.05 - 1e-6, `era ${era} ${side}: left margin ${a0 + 0.43}`);
      assert.ok(a1 <= 0.43 - 0.05 + 1e-6, `era ${era} ${side}: right margin ${0.43 - a1}`);
    }
  }
});

test('facade: no window over the door or its step', () => {
  // era 0: door at x -0.35..-0.25, step to -0.37..-0.23, ground storey z 0..0.2
  for (const era of [0, 1, 2, 3]) {
    const ctx = house(era);
    const colour = era <= 1 ? C.windowDark : C.glassDark;
    const door = ctx.fills.flatMap((f) => [...quads(f, C.windowDark, 0.43), ...quads(f, C.glassDark, 0.43)]).find((r) => r && r.side === 'S' && Math.abs(r.z0) < 1e-6 && r.z1 < 0.2);
    assert.ok(door, `era ${era}: door drawn`);
    const w = windows(ctx, colour).S.filter((x) => x.z0 < 0.2 && x.z0 > 0);
    assert.ok(w.length, `era ${era}: a ground-storey window`);
    for (const x of w) assert.ok(x.a1 <= door.a0 || x.a0 >= door.a1, `era ${era}: window ${x.a0.toFixed(3)}..${x.a1.toFixed(3)} over the door ${door.a0.toFixed(3)}..${door.a1.toFixed(3)}`);
  }
});

test('facade: a sill line under every row', () => {
  for (const era of [0, 1]) {
    const ctx = house(era);
    const all = windows(ctx, C.windowDark);
    const w = { S: storeyWindows(all.S, 0.1, 0.08), E: storeyWindows(all.E, 0.1, 0.08) };
    for (const side of ['S', 'E']) {
      const sills = ctx.fills.flatMap((f) => quads(f, C.wallWhite, 0.43)).filter((r) => r && r.side === side && r.z1 - r.z0 < 0.02);
      for (const r of rows(w[side])) {
        // the sill is a thin light band whose top sits just under the glass,
        // from the first window to the last
        const under = sills.find((s) => s.z1 <= r.z0 + 1e-6 && s.z1 > r.z0 - 0.016 && s.a0 <= r.a[0].a0 + 1e-6 && s.a1 >= r.a[r.a.length - 1].a1 - 1e-6);
        assert.ok(under, `era ${era} ${side}: sill under the row at ${r.z0}`);
      }
    }
  }
});

test('facade: a longer wall gets more windows, not wider gaps', () => {
  const count = (b) => { const ctx = recordingCtx(); drawBuilding(ctx, 0, 0, b, { night: 0, powered: true, zoom: 1 }); return windows(ctx, C.windowDark).S; };
  const one = storeyWindows(count({ id: 3, type: 'house', x: 1, y: 1, w: 1, h: 1, era: 0, density: 1 }), 0.1, 0.08);
  const two = storeyWindows(count({ id: 3, type: 'house', x: 1, y: 1, w: 2, h: 1, era: 0, density: 1 }), 0.1, 0.08);
  const width = (list) => list[0].a1 - list[0].a0;
  assert.ok(two.length > one.length, `2-wide house has more windows (${two.length} > ${one.length})`);
  assert.ok(Math.abs(width(two) - width(one)) < 1e-6, 'window width stays the same');
  // the pitch (centre to centre) stays the same too
  const r1 = rows(one)[rows(one).length - 1].a, r2 = rows(two)[rows(two).length - 1].a;
  assert.ok(Math.abs((r2[1].a0 - r2[0].a0) - (r1[1].a0 - r1[0].a0)) < 1e-6, 'pitch stays the same');
});

test('facade: one glass colour per building by day', () => {
  for (const era of [0, 1, 2, 3, 4, 5]) {
    for (const type of ['house', 'apartment', 'tower', 'office', 'shop', 'mall', 'warehouse', 'factory', 'refinery', 'school', 'hospital', 'fire', 'police']) {
      const def = BUILDINGS[type];
      const ctx = recordingCtx();
      drawBuilding(ctx, 0, 0, { id: 3, type, x: 1, y: 1, w: def.w, h: def.h, era, density: 2, powered: true }, { night: 0, powered: true, zoom: 1 });
      // the window glass of a building (punched windows, ribbons, the dark
      // spandrel bands of a curtain wall, a shopfront, a door) is one
      // colour; the light curtain panels (C.glass) and the glass wall
      // colours of the 2000/2026 styles are not window glass
      const kinds = [...new Set(ctx.fills.map((f) => f.colour).filter((c) => c === C.windowDark || c === C.glassDark))];
      assert.ok(kinds.length <= 1, `${type} era ${era}: window glass in ${kinds.length} colours: ${kinds}`);
    }
  }
});

test('facade: ribbon windows light one pane at a time at night', () => {
  for (const era of [2, 3]) {
    const b = { id: 3, type: 'house', x: 1, y: 1, w: 1, h: 1, era, density: 1, powered: true };
    const day = recordingCtx();
    drawBuilding(day, 0, 0, b, { night: 0, powered: true, zoom: 1 });
    const panes = windows(day, C.glassDark);
    const paneH0 = era === 2 ? 0.07 : 0.085;
    for (const side of ['S', 'E']) panes[side] = panes[side].filter((x) => Math.abs(x.z1 - x.z0 - paneH0) < 1e-6);
    const lit = recordingCtx();
    drawBuildingGlow(lit, 0, 0, b, { night: 1, zoom: 1 });
    const litRects = { S: [], E: [] };
    for (const f of lit.fills) for (const r of quads(f, C.windowLit, 0.43)) litRects[r.side].push(r);
    const total = panes.S.length + panes.E.length, on = litRects.S.length + litRects.E.length;
    assert.ok(on > 0 && on < total, `era ${era}: ${on} of ${total} panes lit`);
    // every lit pane is one pane: its width is one pane's, not the row's
    for (const side of ['S', 'E']) for (const l of litRects[side]) {
      if (Math.abs(l.z1 - l.z0 - paneH0) > 1e-6) continue; // a lit door or porch light
      const row = rows(panes[side]).find((r) => Math.abs(r.z0 - l.z0) < 1e-6);
      assert.ok(row, `era ${era} ${side}: lit pane is on a row`);
      const pane = row.a.find((p) => Math.abs(p.a0 - l.a0) < 1e-6 && Math.abs(p.a1 - l.a1) < 1e-6);
      assert.ok(pane, `era ${era} ${side}: lit ${l.a0.toFixed(3)}..${l.a1.toFixed(3)} is one pane`);
    }
  }
});


// ---------------------------------------------------------------- vehicles

const DIRS = [0, 1, 2, 3];

test('cars, trucks and pedestrians are solid in every direction', () => {
  for (const kind of ['car', 'truck', 'ped']) for (const dir of DIRS) {
    const ctx = recordingCtx();
    drawVehicle(ctx, 0, 0, { id: 1, kind, dir }, { time: 0, shadow: false });
    assertSolid(raster(ctx, { x0: -40, x1: 40, y0: -60, y1: 20 }), `${kind} dir ${dir}`);
    for (const f of ctx.fills) assert.ok(isShadeOfPalette(f.colour), `${kind}: ${f.colour}`);
  }
});

test('vehicles are longer than they are wide, along their travel direction', () => {
  for (const kind of ['car', 'truck']) for (const dir of DIRS) {
    const ctx = recordingCtx();
    drawVehicle(ctx, 0, 0, { id: 1, kind, dir }, { time: 0, shadow: false });
    const r = raster(ctx, { x0: -40, x1: 40, y0: -60, y1: 20 });
    const cols = r.grid[0].length, rows = r.grid.length;
    // extent along the travel axis (screen (32,16) for +x, (32,-16) for -y)
    // versus across it
    const cells = [];
    r.grid.forEach((row, i) => row.forEach((v, j) => { if (v) cells.push([r.x0 + j, r.y0 + i]); }));
    // screen direction of travel: +x -> (32, 16), -y -> (32, -16), +y -> (-32, 16), -x -> (-32, -16)
    const [fx, fy] = dir === 1 ? [2, 1] : dir === 3 ? [-2, -1] : dir === 2 ? [-2, 1] : [2, -1];
    const L = Math.hypot(fx, fy), ux = fx / L, uy = fy / L;
    // extent along the travel axis versus across it
    const as = cells.map(([x, y]) => x * ux + y * uy), bs = cells.map(([x, y]) => -x * uy + y * ux);
    const extA = Math.max(...as) - Math.min(...as), extB = Math.max(...bs) - Math.min(...bs);
    assert.ok(extA > extB * 1.3, `${kind} dir ${dir}: along ${extA.toFixed(0)} vs across ${extB.toFixed(0)} (${cols}x${rows})`);
  }
});

test('car glass, wheels and the pedestrian head are drawn', () => {
  const ctx = recordingCtx();
  drawVehicle(ctx, 0, 0, { id: 0, kind: 'car', dir: 1 }, { time: 0, shadow: false });
  const cols = new Set(ctx.fills.map((f) => f.colour));
  assert.ok([...cols].some((c) => c === C.glassDark || c === C.glassDim), `glass: ${[...cols]}`);
  const p = recordingCtx();
  drawVehicle(p, 0, 0, { id: 0, kind: 'ped', dir: 1 }, { time: 0, shadow: false });
  const pc = new Set(p.fills.map((f) => f.colour));
  // skin is a shade of wallCream, hair a shade of brickDark
  const shadeOf = (c, base) => { if (!c || c[0] !== '#') return false; const n = parseInt(c.slice(1), 16), m = parseInt(base.slice(1), 16); const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255, pr = (m >> 16) & 255, pg = (m >> 8) & 255, pb = m & 255; const k = (r + g + b) / (pr + pg + pb); return k > 0 && Math.abs(r - pr * k) <= 14 && Math.abs(g - pg * k) <= 14 && Math.abs(b - pb * k) <= 14; };
  assert.ok([...pc].some((c) => shadeOf(c, C.wallCream)), `skin: ${[...pc]}`);
  assert.ok([...pc].some((c) => shadeOf(c, C.brickDark)), `hair: ${[...pc]}`);
});

test('vehicle glow: headlights and taillights only at night, not for pedestrians', () => {
  for (const kind of ['car', 'truck']) {
    // driving +x (dir 1): its front faces the camera -> headlights;
    // driving -x (dir 3): its back faces the camera -> taillights
    for (const [dir, light] of [[1, C.windowLit], [3, C.roofRed], [2, C.windowLit], [0, C.roofRed]]) {
      const night = recordingCtx();
      drawVehicleGlow(night, 0, 0, { id: 1, kind, dir }, { night: 1 });
      const cols = new Set(night.fills.map((f) => f.colour));
      assert.ok(cols.has(light), `${kind} dir ${dir}: ${light} lights (${[...cols]})`);
    }
    const day = recordingCtx();
    drawVehicleGlow(day, 0, 0, { id: 1, kind, dir: 1 }, { night: 0.2 });
    assert.equal(day.fills.length, 0, 'day: no lights');
  }
  const ped = recordingCtx();
  drawVehicleGlow(ped, 0, 0, { id: 1, kind: 'ped', dir: 1 }, { night: 1 });
  assert.equal(ped.fills.length, 0);
});

test('vehicle colours spread over the palette lists', () => {
  const cars = new Set(), peds = new Set();
  for (let id = 0; id < 10; id++) {
    const c = recordingCtx();
    drawVehicle(c, 0, 0, { id, kind: 'car', dir: 1 }, { time: 0, shadow: false });
    // the body colour is the unshaded top face of the body: look for a
    // fill that equals a palette colour exactly (shades are darker)
    for (const col of c.fills.map((f) => f.colour)) for (const base of CAR_COLORS) if (col === base) cars.add(base);
    const p = recordingCtx();
    drawVehicle(p, 0, 0, { id, kind: 'ped', dir: 1 }, { time: 0, shadow: false });
    for (const col of p.fills.map((f) => f.colour)) for (const base of PED_COLORS) if (col === base) peds.add(base);
  }
  assert.ok(cars.size >= 5, `car colours: ${[...cars]}`);
  assert.ok(peds.size >= 4, `ped colours: ${[...peds]}`);
});

// Party walls between houses that touch (Scene.joinedSides sets `joined`):
// the roof has no overhang on a joined side, so two roofs in a row do not
// share an eave and read as one wide roof.
test('houses: the roof overhangs a free side and stops at the wall on a joined side', () => {
  const draw = (joined) => {
    const ctx = recordingCtx();
    drawBuilding(ctx, 0, 0, { id: 5, type: 'house', x: 1, y: 1, w: 2, h: 1, era: 0, density: 1, powered: true }, { night: 0, powered: true, zoom: 1, joined });
    return ctx.fills.map((f) => ({ colour: f.colour, pts: f.pts ? f.pts.map((p) => p.map((v) => +v.toFixed(3))) : null }));
  };
  const changed = (a, b) => a.filter((f, i) => JSON.stringify(f) !== JSON.stringify(b[i])).length;
  const free = draw(0);
  // one joined side changes the roof slopes that reach it, and nothing else
  for (const [mask, name] of [[8, 'south'], [1, 'north'], [4, 'east'], [2, 'west']]) {
    const joined = draw(mask);
    assert.equal(joined.length, free.length, `joined ${name}: the same faces`);
    assert.ok(changed(free, joined) >= 1, `joined ${name}: the roof reaches the wall on that side`);
  }
  // a free house has its eave on every side: four different joins change
  // four different sets of faces
  const all = [8, 1, 4, 2].map((m) => changed(free, draw(m)));
  assert.ok(new Set(all).size >= 2, 'each side is trimmed on its own');
  // other buildings never change with the mask
  const plain = recordingCtx();
  drawBuilding(plain, 0, 0, { id: 6, type: 'apartment', x: 1, y: 1, w: 2, h: 2, era: 0, density: 2, powered: true }, { night: 0, powered: true, zoom: 1 });
  const masked = recordingCtx();
  drawBuilding(masked, 0, 0, { id: 6, type: 'apartment', x: 1, y: 1, w: 2, h: 2, era: 0, density: 2, powered: true }, { night: 0, powered: true, zoom: 1, joined: 15 });
  assert.deepEqual(masked.fills.map((f) => f.pts), plain.fills.map((f) => f.pts), 'an apartment ignores the joined mask');
});
