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
