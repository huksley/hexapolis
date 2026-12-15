// Render tests for the vehicle models: pedestrians walk on the sidewalk of
// their road tile (or near the edge of a road without one), keep a stable
// side, and are shorter than a car; wheels read round (many facets, culled
// backs, a hub cap on the camera side). Uses the recording context and
// rasterizer from buildings-render.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { C, PALETTE_COLORS, PED_COLORS, CAR_COLORS } from '../src/render/palette.js';
import { TILE_W, TILE_H } from '../src/render/lowpoly.js';
import { WALK_OFFSET, WHEEL_FACETS, PED_HEIGHT, drawVehicle, pedestrianMesh, pedestrianOffset, pedestrianSide } from '../src/render/vehicles.js';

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

// The bounding box of the painted cells (screen px).
function extent(ctx, box) {
  const r = raster(ctx, box);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, n = 0;
  r.grid.forEach((row, i) => row.forEach((v, j) => {
    if (!v) return;
    n++;
    x0 = Math.min(x0, r.x0 + j); x1 = Math.max(x1, r.x0 + j);
    y0 = Math.min(y0, r.y0 + i); y1 = Math.max(y1, r.y0 + i);
  }));
  return { x0, x1, y0, y1, n, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

// ---------------------------------------------------------------- sidewalk

test('pedestrian: walks on the sidewalk side of the road tile, off the lane centre', () => {
  // A sidewalk beside the lane (north or south of an east-west street):
  // the pedestrian moves 0.35 tile toward it, whatever its id.
  for (const dir of [1, 3]) for (const id of [1, 2, 3, 4]) {
    assert.deepEqual([pedestrianOffset({ id, kind: 'ped', dir, sidewalks: 1 }).dx, pedestrianOffset({ id, kind: 'ped', dir, sidewalks: 1 }).dy], [0, -WALK_OFFSET], `dir ${dir} id ${id}: north sidewalk`);
    assert.deepEqual([pedestrianOffset({ id, kind: 'ped', dir, sidewalks: 4 }).dx, pedestrianOffset({ id, kind: 'ped', dir, sidewalks: 4 }).dy], [0, WALK_OFFSET], `dir ${dir} id ${id}: south sidewalk`);
  }
  // A sidewalk beside a north-south street: east or west of the lane.
  for (const dir of [0, 2]) for (const id of [1, 2, 3, 4]) {
    assert.deepEqual([pedestrianOffset({ id, kind: 'ped', dir, sidewalks: 2 }).dx, pedestrianOffset({ id, kind: 'ped', dir, sidewalks: 2 }).dy], [WALK_OFFSET, 0], `dir ${dir} id ${id}: east sidewalk`);
    assert.deepEqual([pedestrianOffset({ id, kind: 'ped', dir, sidewalks: 8 }).dx, pedestrianOffset({ id, kind: 'ped', dir, sidewalks: 8 }).dy], [-WALK_OFFSET, 0], `dir ${dir} id ${id}: west sidewalk`);
  }
  // A sidewalk ahead of or behind the lane is not a side to walk on: the
  // pedestrian keeps to the lane edge, on its stable side.
  for (const dir of [1, 3]) for (const id of [1, 2]) {
    const off = pedestrianOffset({ id, kind: 'ped', dir, sidewalks: 2 | 8 });
    assert.equal(off.dx, 0, `dir ${dir} id ${id}: ahead/behind sidewalks do not pull the figure along the street`);
    assert.ok(Math.abs(off.dy) === WALK_OFFSET, `dir ${dir} id ${id}: keeps to the lane edge`);
  }
  // The offset is applied by drawVehicle before the iso projection: the
  // drawn figure sits WALK_OFFSET tile north of the un-offset position.
  const lane = recordingCtx();
  drawVehicle(lane, 0, 0, { id: 1, kind: 'ped', dir: 1 }, { time: 0, shadow: false });
  const walk = recordingCtx();
  drawVehicle(walk, 0, 0, { id: 1, kind: 'ped', dir: 1 }, { time: 0, shadow: false, sidewalks: 1 });
  const e0 = extent(lane), e1 = extent(walk);
  // Invert the iso projection of the shift: screen (sx, sy) = ((dx - dy) *
  // TILE_W / 2, (dx + dy) * TILE_H / 2).
  const sx = e1.cx - e0.cx, sy = e1.cy - e0.cy;
  const dx = (sx / TILE_W + sy / TILE_H) / 2, dy = (sy / TILE_H - sx / TILE_W) / 2;
  assert.ok(Math.abs(dx) < 0.02, `the figure moved ${dx.toFixed(3)} tiles sideways`);
  assert.ok(Math.abs(dy + WALK_OFFSET) < 0.02, `the figure moved ${dy.toFixed(3)} tiles in y, expected -0.35`);
});

test('pedestrian: a stable side from id and direction, preferring a sidewalk', () => {
  // Two sides with sidewalks: odd ids keep right, even ids keep left, and
  // the side does not change when the pedestrian leaves or enters the tile.
  for (const dir of [0, 1, 2, 3]) {
    const right = pedestrianSide({ id: 1, dir, sidewalks: 15 }), left = pedestrianSide({ id: 2, dir, sidewalks: 15 });
    assert.notEqual(right, left, `dir ${dir}: ids pick different sides`);
    // ... and the same id keeps the same side on the next tile.
    assert.equal(pedestrianSide({ id: 1, dir, sidewalks: 15 }), pedestrianSide({ id: 1, dir, sidewalks: 15, x: 9.4, y: 7.2 }));
  }
  // One sidewalk beside the lane: everyone walks on it, whichever side it
  // is on (north/south on an east-west street, east/west on a north-south
  // one).
  for (const dir of [1, 3]) for (const id of [1, 2, 3, 4]) {
    assert.equal(pedestrianSide({ id, dir, sidewalks: 1 }), 1, `dir ${dir} id ${id}: north sidewalk`);
    assert.equal(pedestrianSide({ id, dir, sidewalks: 4 }), 4, `dir ${dir} id ${id}: south sidewalk`);
  }
  for (const dir of [0, 2]) for (const id of [1, 2, 3, 4]) {
    assert.equal(pedestrianSide({ id, dir, sidewalks: 2 }), 2, `dir ${dir} id ${id}: east sidewalk`);
    assert.equal(pedestrianSide({ id, dir, sidewalks: 8 }), 8, `dir ${dir} id ${id}: west sidewalk`);
  }
  // No sidewalk: still off the lane centre, by the same distance, on the
  // stable side.
  for (const dir of [0, 1, 2, 3]) for (const id of [1, 2]) {
    const o = pedestrianOffset({ id, kind: 'ped', dir, sidewalks: 0 });
    assert.ok(Math.abs(Math.hypot(o.dx, o.dy) - WALK_OFFSET) < 1e-9, `dir ${dir} id ${id}: ${Math.hypot(o.dx, o.dy)}`);
  }
  // Cars and trucks are not offset.
  assert.equal(pedestrianOffset({ id: 1, kind: 'car', dir: 1, sidewalks: 15 }), null);
  assert.equal(pedestrianOffset({ id: 1, kind: 'truck', dir: 1, sidewalks: 15 }), null);
});

test('pedestrian: shorter than a car, two legs, arms and a head', () => {
  // 0.39 tall against the car's 0.285: a person reads smaller than a car.
  // (The old model was 0.52.)
  assert.ok(PED_HEIGHT < 0.45, `PED_HEIGHT is ${PED_HEIGHT}`);
  assert.ok(PED_HEIGHT > 0.3, `PED_HEIGHT is ${PED_HEIGHT}`);
  let top = 0;
  for (const f of pedestrianMesh(1, 0, PED_COLORS[0]).faces) for (const p of f.points) top = Math.max(top, p.z);
  assert.ok(Math.abs(top - PED_HEIGHT) < 1e-6, `the model is ${top.toFixed(3)} tall`);
  const parts = pedestrianMesh(1, 0, PED_COLORS[0]).parts.map((p) => p.part).sort();
  assert.deepEqual(parts, ['arm', 'arm', 'leg', 'leg', 'torso']);
  // Solid and palette-only in every direction and phase.
  for (const dir of [0, 1, 2, 3]) for (const phase of [0, 1]) {
    const ctx = recordingCtx();
    drawVehicle(ctx, 0, 0, { id: 1, kind: 'ped', dir, phase }, { time: phase * 0.5, shadow: false });
    for (const f of ctx.fills) assert.ok(isShadeOfPalette(f.colour), `ped dir ${dir}: ${f.colour}`);
  }
});

// ---------------------------------------------------------------- wheels

test('wheels: round (12 facets, culled backs, a hub cap), palette-only, on cars and trucks', () => {
  assert.equal(WHEEL_FACETS, 12);
  for (const kind of ['car', 'truck']) for (const dir of [0, 1, 2, 3]) {
    const ctx = recordingCtx();
    drawVehicle(ctx, 0, 0, { id: 1, kind, dir }, { time: 0, shadow: false });
    const fills = ctx.fills.filter((f) => f.pts && f.pts.length >= 3 && !f.stroke);
    for (const f of fills) assert.ok(isShadeOfPalette(f.colour), `${kind} dir ${dir}: ${f.colour}`);
    // Hub caps: a shade of steelDark closes each wheel toward the camera,
    // with a darker hub (windowDark) inside it: one of each per wheel.
    const dodecagons = fills.filter((f) => f.pts.length === WHEEL_FACETS);
    const wheels = kind === 'car' ? 4 : 6;
    assert.equal(dodecagons.length, wheels * 2, `${kind} dir ${dir}: ${dodecagons.length} caps and hubs, expected ${wheels * 2}`);
    const lum = (c) => { const n = parseInt(c.slice(1), 16); return ((n >> 16) & 255) + ((n >> 8) & 255) + (n & 255); };
    const sorted = [...dodecagons].sort((a, b) => lum(b.colour) - lum(a.colour));
    const caps = sorted.slice(0, wheels), hubs = sorted.slice(wheels);
    for (const cap of caps) assert.ok(isShade(cap.colour, C.steelDark), `${kind} dir ${dir}: cap ${cap.colour}`);
    for (const hub of hubs) assert.ok(isShade(hub.colour, C.windowDark), `${kind} dir ${dir}: hub ${hub.colour}`);
    // The cap is a closed 12-gon around the wheel's axle end; the hub is a
    // smaller 12-gon inside it (about 45% of the radius).
    for (let i = 0; i < wheels; i++) {
      const spread = (poly) => { const cx = poly.pts.reduce((s, p) => s + p[0], 0) / poly.pts.length, cy = poly.pts.reduce((s, p) => s + p[1], 0) / poly.pts.length; return Math.max(...poly.pts.map(([x, y]) => Math.hypot(x - cx, y - cy))); };
      const rc = spread(caps[i]), rh = spread(hubs[i]);
      assert.ok(rh < rc * 0.6 && rh > rc * 0.3, `${kind} dir ${dir}: hub radius ${rh.toFixed(2)} vs cap ${rc.toFixed(2)}`);
    }
  }
});

// A shade of a palette colour: the same hue at another brightness.
function isShade(colour, base) {
  if (!colour || colour[0] !== '#') return false;
  const n = parseInt(colour.slice(1), 16), m = parseInt(base.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255, pr = (m >> 16) & 255, pg = (m >> 8) & 255, pb = m & 255;
  const k = (r + g + b) / (pr + pg + pb);
  return k > 0 && Math.abs(r - pr * k) <= 14 && Math.abs(g - pg * k) <= 14 && Math.abs(b - pb * k) <= 14;
}

test('wheels: the rim reads round, not as a diamond', () => {
  // Project the hub cap of one wheel: the rim's points spread evenly around
  // the centre (a circle seen obliquely is an ellipse: the distances from
  // the centre vary smoothly, not between two values like a hexagon's).
  for (const dir of [1, 3]) {
    const ctx = recordingCtx();
    drawVehicle(ctx, 0, 0, { id: 1, kind: 'car', dir }, { time: 0, shadow: false });
    const cap = ctx.fills.find((f) => f.pts && f.pts.length === WHEEL_FACETS && isShade(f.colour, C.steelDark));
    assert.ok(cap, `dir ${dir}: hub cap drawn`);
    const cx = cap.pts.reduce((s, p) => s + p[0], 0) / cap.pts.length, cy = cap.pts.reduce((s, p) => s + p[1], 0) / cap.pts.length;
    const angles = cap.pts.map(([x, y]) => Math.atan2(y - cy, x - cx)).sort((a, b) => a - b);
    const steps = angles.slice(1).map((a, i) => a - angles[i]).concat([angles[0] + Math.PI * 2 - angles[angles.length - 1]]);
    // 12 evenly spaced points: every step close to 30 degrees.
    for (const s of steps) assert.ok(Math.abs(s - Math.PI / 6) < 0.35, `dir ${dir}: rim steps ${(steps.map((v) => (v * 180 / Math.PI).toFixed(0))).join(', ')} deg`);
  }
});

test('wheels: the away-facing facets are culled', () => {
  // A car seen along its axle (dir 0, the wheels' caps face +y): the wheel
  // facets that face away from the camera are not drawn, so the wheel is
  // fewer faces than a full cylinder would need.
  const ctx = recordingCtx();
  drawVehicle(ctx, 0, 0, { id: 1, kind: 'car', dir: 0 }, { time: 0, shadow: false });
  const wheelish = ctx.fills.filter((f) => f.pts && f.pts.length === 4 && !f.stroke);
  // four wheels x 12 facets = 48 quads if nothing were culled; with
  // culling each wheel draws about half.
  const quadsPerWheel = wheelish.length / 4;
  assert.ok(quadsPerWheel < 10, `dir 0: ${wheelish.length} quads for 4 wheels`);
});

test('a car on a ramp tilts with the slope: every point moves up or down by the shear, the nose above the tail', () => {
  // Draw the same car level and sheared along its direction of travel (a
  // car facing east on a ramp that climbs toward +x). The shear lifts each
  // model point by k * (x * ax + y * ay) tile heights before projecting, so
  // on screen every vertex of the tilted car sits exactly that much higher
  // (HH * 2 px per tile height) than the level one, and the front of the
  // body (toward +x) rises above its back.
  const level = recordingCtx(), ramp = recordingCtx(), down = recordingCtx();
  const k = 0.5;
  drawVehicle(level, 0, 0, { id: 1, kind: 'car', dir: 1 }, { time: 0, shadow: false });
  drawVehicle(ramp, 0, 0, { id: 1, kind: 'car', dir: 1 }, { time: 0, shadow: false, shear: { ax: 1, ay: 0, k } });
  drawVehicle(down, 0, 0, { id: 1, kind: 'car', dir: 1 }, { time: 0, shadow: false, shear: { ax: -1, ay: 0, k } });
  assert.equal(level.fills.length, ramp.fills.length, 'the shear moves the faces, it does not add or drop any');
  // The body's top face: the highest four-point fill of the level car (the
  // cabin's roof is smaller and a little higher, so take the widest one).
  const tops = (ctx) => ctx.fills.filter((f) => f.pts && f.pts.length === 4 && !f.stroke);
  const widest = (ctx) => tops(ctx).reduce((best, f) => (spanX(f) > spanX(best) ? f : best));
  const spanX = (f) => Math.max(...f.pts.map((p) => p[0])) - Math.min(...f.pts.map((p) => p[0]));
  const flat = widest(level), up = widest(ramp), downhill = widest(down);
  // Every vertex of the sheared top sits higher than the level one by
  // k * (its world x) * HH * 2; the world x is read back from the level
  // screen point (x = (sx + sy / 2) / HW at z = 0 ... so just check the
  // two ends: the +x end rises, the -x end drops, by the same amount).
  const meanY = (f, pick) => { const s = [...f.pts].sort((a, b) => a[0] - b[0]); return (s[pick][1] + s[pick + 1][1]) / 2; };
  const L = 0.46; // car length, tiles
  const rise = k * (L / 2) * (TILE_H / 2) * 2; // the nose is L/2 ahead of the centre
  assert.ok(Math.abs((meanY(flat, 2) - meanY(up, 2)) - rise) < 1.5, `uphill: the nose rises by k * L/2 tile heights (${(meanY(flat, 2) - meanY(up, 2)).toFixed(2)} vs ${rise.toFixed(2)})`);
  assert.ok(Math.abs((meanY(flat, 0) - meanY(up, 0)) + rise) < 1.5, `uphill: the tail drops by the same (${(meanY(flat, 0) - meanY(up, 0)).toFixed(2)} vs ${(-rise).toFixed(2)})`);
  // Downhill, the nose drops and the tail rises.
  assert.ok(Math.abs((meanY(flat, 2) - meanY(downhill, 2)) + rise) < 1.5, 'downhill: the nose drops');
  assert.ok(Math.abs((meanY(flat, 0) - meanY(downhill, 0)) - rise) < 1.5, 'downhill: the tail rises');
  // The x positions do not change: the car tilts, it does not slide.
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(flat.pts[i][0] - up.pts[i][0]) < 1e-9, 'no horizontal shift');
  // A shear reaches any model handed it (a pedestrian would tilt too, so
  // the scene only hands one to vehicles).
  const ped = recordingCtx(), pedTilt = recordingCtx();
  drawVehicle(ped, 0, 0, { id: 1, kind: 'ped', dir: 1 }, { time: 0, shadow: false });
  drawVehicle(pedTilt, 0, 0, { id: 1, kind: 'ped', dir: 1 }, { time: 0, shadow: false, shear: { ax: 1, ay: 0, k } });
  assert.ok(ped.fills.length > 0);
  assert.notDeepEqual(ped.fills.map((f) => f.pts), pedTilt.fills.map((f) => f.pts), 'a shear moves the model it is handed');
});
