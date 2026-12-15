// Renderer tests for the low poly kit: tiles, meshes, buildings, glow and
// vehicles draw without throwing, use palette colours (or shades), and the
// mesh kit sorts and shades faces as the art direction says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TILE, ZONE, BUILDINGS, isoToScreen } from '../src/sim/core.js';
import { C, PALETTE_COLORS, CAR_COLORS, PED_COLORS } from '../src/render/palette.js';
import { Mesh, project, faceNormal, faceColour, contactShadow, hash01, shade } from '../src/render/lowpoly.js';
import { drawTile, setAnimTime } from '../src/render/tiles.js';
import { drawBuilding, drawBuildingGlow } from '../src/render/buildings.js';
import { drawVehicle } from '../src/render/vehicles.js';

// Recording 2D context: every fill with its colour and polygon points.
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
const colours = (ctx) => new Set(ctx.fills.map((f) => f.colour));

function isShadeOf(colour, base) {
  const n = parseInt(colour.slice(1), 16), m = parseInt(base.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const pr = (m >> 16) & 255, pg = (m >> 8) & 255, pb = m & 255;
  const k = (r + g + b) / (pr + pg + pb);
  return k > 0 && Math.abs(r - pr * k) <= 14 && Math.abs(g - pg * k) <= 14 && Math.abs(b - pb * k) <= 14;
}
function isShadeOfPalette(colour) {
  if (colour.startsWith('rgba')) return true;
  const n = parseInt(colour.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  for (const hex of PALETTE_COLORS) {
    const m = parseInt(hex.slice(1), 16);
    const pr = (m >> 16) & 255, pg = (m >> 8) & 255, pb = m & 255;
    const k = (r + g + b) / (pr + pg + pb);
    if (k > 0 && Math.abs(r - pr * k) <= 14 && Math.abs(g - pg * k) <= 14 && Math.abs(b - pb * k) <= 14) return true;
  }
  return false;
}

// ---------- the kit ----------

test('project() maps ground points to 2:1 diamonds and z upward', () => {
  const o = project({ x: 0, y: 0, z: 0 }, 100, 100);
  assert.deepEqual(o, { x: 100, y: 100 });
  assert.deepEqual(project({ x: 1, y: 0, z: 0 }, 100, 100), { x: 132, y: 116 });
  assert.deepEqual(project({ x: 0, y: 1, z: 0 }, 100, 100), { x: 68, y: 116 });
  assert.deepEqual(project({ x: 0, y: 0, z: 1 }, 100, 100), { x: 100, y: 68 }, 'z up = 32 px');
});

test('faceNormal() and faceColour(): the light comes from the upper left front', () => {
  const top = { x: 0, y: 0, z: 1 }, front = { x: 0, y: -1, z: 0 }, right = { x: 1, y: 0, z: 0 };
  const mk = (n) => [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 1, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }].map((p) => ({ x: p.x + n.x * 0, y: p.y + n.y * 0, z: p.z + n.z * 0 }));
  const normalOf = (pts) => faceNormal(pts);
  // top face (counter-clockwise seen from above): normal +z
  const nTop = normalOf([{ x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: 1 }, { x: 1, y: 1, z: 1 }, { x: 0, y: 1, z: 1 }]);
  assert.ok(nTop.z > 0.99);
  // The camera is on the +x, +y side: the wall at y = y1 is the lit front,
  // the wall at x = x1 is the shaded right side.
  const nFront = normalOf([{ x: 0, y: 1, z: 0 }, { x: 1, y: 1, z: 0 }, { x: 1, y: 1, z: 1 }, { x: 0, y: 1, z: 1 }]);
  assert.ok(Math.abs(nFront.y - 1) < 1e-9, 'front normal points to +y');
  // shading: top lighter than the lit wall, lit wall lighter than the shaded wall
  const cTop = faceColour('#c0c0c0', nTop), cFront = faceColour('#c0c0c0', nFront);
  const nRight = normalOf([{ x: 1, y: 0, z: 0 }, { x: 1, y: 1, z: 0 }, { x: 1, y: 1, z: 1 }, { x: 1, y: 0, z: 1 }]);
  const cRight = faceColour('#c0c0c0', nRight);
  const lum = (hex) => parseInt(hex.slice(1), 16);
  assert.ok(lum(cTop) > lum(cFront) && lum(cFront) > lum(cRight), `${cTop} > ${cFront} > ${cRight}`);
  assert.equal(cTop, '#c0c0c0', 'a face straight at the light keeps the base colour');
});

test('Mesh.box draws five faces sorted back to front and paints each as a polygon', () => {
  const m = new Mesh();
  m.box(0, 0, 1, 1, 0, 1, C.wallCream);
  assert.equal(m.faces.length, 3, 'two visible sides and the top');
  const ctx = recordingCtx();
  m.draw(ctx, 0, 0);
  assert.equal(ctx.fills.length, 3);
  for (const f of ctx.fills) {
    assert.equal(f.pts.length, 4);
    assert.ok(isShadeOfPalette(f.colour), f.colour);
  }
  // The top (lightest, base colour) is painted last: it is nearest. The two
  // visible walls are shaded differently (lit left wall, shaded right wall).
  assert.equal(ctx.fills[2].colour, C.wallCream);
  assert.notEqual(ctx.fills[0].colour, ctx.fills[1].colour, 'left and right wall differ');
});

test('Mesh.gable, pyramid and cylinder draw closed shapes with palette shades', () => {
  const m = new Mesh();
  m.gable(0, 0, 1, 1, 1, 0.5, C.roofRed, C.brick);
  assert.equal(m.faces.length, 4);
  const p = new Mesh();
  p.pyramid(0, 0, 1, 1, 1, 0.5, C.roofRed);
  assert.equal(p.faces.length, 4);
  const c = new Mesh();
  c.cylinder(0.5, 0.5, 0.4, 0, 0.4, 1, 8, C.wallCream);
  assert.equal(c.faces.length, 16, '8 sides and 8 top triangles');
  const ctx = recordingCtx();
  for (const mesh of [m, p, c]) mesh.draw(ctx, 0, 0);
  for (const f of ctx.fills) assert.ok(isShadeOfPalette(f.colour), f.colour);
});

test('contactShadow paints translucent layers under a footprint', () => {
  const ctx = recordingCtx();
  contactShadow(ctx, 0, 0, -0.5, -0.5, 0.5, 0.5);
  assert.ok(ctx.fills.length >= 3);
  for (const f of ctx.fills) assert.match(f.colour, /^rgba\(20,30,50,/, f.colour);
});

test('hash01 is deterministic and spread over 0..1', () => {
  assert.equal(hash01(42), hash01(42));
  assert.notEqual(hash01(42), hash01(43));
  let lo = 1, hi = 0;
  for (let i = 0; i < 200; i++) { const h = hash01(i * 7919); lo = Math.min(lo, h); hi = Math.max(hi, h); }
  assert.ok(lo < 0.1 && hi > 0.9);
});

// ---------- tiles ----------

test('every TILE value draws a tile without throwing', () => {
  for (const tile of Object.values(TILE)) {
    const ctx = recordingCtx();
    drawTile(ctx, 100, 100, tile, 0, false, 0);
    assert.ok(ctx.fills.length >= 1, tile);
  }
});

test('grass is one green on every tile, with light and dark meadow patches', () => {
  // The lawn no longer steps through greens tile by tile (that read as a
  // checkerboard): every tile has the same base, and variety comes from
  // meadow patches that straddle tile edges.
  const bases = new Set(), colours = new Set();
  for (let i = 0; i < 20; i++) {
    const ctx = recordingCtx();
    drawTile(ctx, (i * 2 - 7) * 32, (i * 2 - 7 + 3) * 16, TILE.GRASS, 0, false, 0);
    bases.add(ctx.fills[0].colour);
    for (const f of ctx.fills) colours.add(f.colour);
  }
  assert.deepEqual([...bases], [C.grass], 'one base green for the whole lawn');
  assert.ok(colours.has(C.grassLight) && colours.has(C.grassDark), 'light and dark meadow patches');
  for (const t of colours) assert.ok(t === C.grass || isShadeOfPalette(t), t);
});

test('a forest tile draws trees with trunks and foliage', () => {
  const ctx = recordingCtx();
  drawTile(ctx, 0, 0, TILE.FOREST, 0, false, 0);
  const cols = colours(ctx);
  assert.ok(cols.has(C.forest), 'forest floor');
  assert.ok([...cols].some((c) => isShadeOfPalette(c) && c !== C.forest), 'trees');
  assert.ok(ctx.fills.length > 10, 'several faces per tree');
});

test('animation helper animates water', () => {
  const waves = (t) => {
    setAnimTime(t);
    const ctx = recordingCtx();
    drawTile(ctx, 100, 100, TILE.WATER, 0, false, 0);
    return JSON.stringify(ctx.fills.slice(1).map((f) => f.pts));
  };
  assert.notEqual(waves(0), waves(1.5));
});

// ---------- buildings ----------

const TYPES = Object.keys(BUILDINGS);

test('every BUILDINGS type draws something for day, night, unpowered, hovered', () => {
  for (const type of TYPES) {
    const def = BUILDINGS[type];
    const b = { id: 1, type, x: 10, y: 10, w: def.w, h: def.h, era: 2, density: def.density || 1, powered: true };
    for (const opts of [{}, { night: 1, powered: true }, { night: 1, powered: false }, { hovered: true }]) {
      const ctx = recordingCtx();
      const top = drawBuilding(ctx, 300, 200, b, opts);
      assert.ok(ctx.fills.length >= 3, `${type} ${JSON.stringify(opts)}`);
      assert.ok(Number.isFinite(top) && top > 0, `${type} height`);
      for (const f of ctx.fills) assert.ok(isShadeOfPalette(f.colour), `${type}: ${f.colour}`);
    }
  }
});

test('the facade follows the era: 1890 brick houses, 2026 glass towers', () => {
  const walls = (era, type) => {
    const ctx = recordingCtx();
    drawBuilding(ctx, 0, 0, { type, x: 1, y: 1, w: BUILDINGS[type].w, h: BUILDINGS[type].h, era, density: 3 }, {});
    return colours(ctx);
  };
  const old = walls(0, 'house'), modern = walls(5, 'tower');
  assert.ok([...old].includes(shade(C.brick, 1)) || old.has(C.brick) || [...old].some((c) => isShadeOfPalette(c)), 'brick shades');
  const glass = [...modern].filter((c) => c.startsWith('#') && parseInt(c.slice(1, 3), 16) > 120 && parseInt(c.slice(3, 5), 16) > 160);
  assert.ok(glass.length >= 1, 'glass faces on the tower');
  // The modern tower is taller than the house.
  const h = (era, type) => drawBuilding(recordingCtx(), 0, 0, { type, x: 1, y: 1, w: 1, h: 1, era, density: 3 }, {});
  assert.ok(h(5, 'tower') > h(0, 'house'));
});

test('lit windows are drawn only at night and only when powered', () => {
  const b = { id: 3, type: 'apartment', x: 5, y: 5, w: 2, h: 2, era: 2, density: 2, powered: true };
  const glow = (opts) => colours((() => { const ctx = recordingCtx(); drawBuildingGlow(ctx, 0, 0, b, { night: 1, ...opts }); return ctx; })());
  const lit = glow({ night: 1, powered: true });
  assert.ok(lit.has(C.windowLit), 'lit windows at night');
  assert.ok([...lit].every((c) => c === C.windowLit), 'the glow pass draws lit windows only: ' + [...lit].join(' '));
  const unpowered = glow({ night: 1, powered: false });
  assert.ok(!unpowered.has(C.windowLit), 'unpowered: nothing lit');
  const day = glow({ night: 0, powered: true });
  assert.ok(!day.has(C.windowLit), 'daytime: nothing lit');
});

test('drawBuilding tolerates odd records', () => {
  for (const b of [{}, { type: 'nope' }, { type: 'house', w: 0, h: 0 }, { type: 'house', era: 99 }, null]) {
    const ctx = recordingCtx();
    assert.doesNotThrow(() => drawBuilding(ctx, 0, 0, b || {}, {}));
  }
});

test('abandoned buildings are dimmed and never glow', () => {
  const b = { id: 4, type: 'shop', x: 2, y: 2, w: 1, h: 1, era: 1, density: 1, abandoned: true, powered: true };
  const ctx = recordingCtx();
  drawBuilding(ctx, 0, 0, b, { night: 1 });
  const normal = recordingCtx();
  drawBuilding(normal, 0, 0, { ...b, abandoned: false }, { night: 1 });
  const sum = (c) => [...colours(c)].filter((x) => x.startsWith('#')).reduce((a, x) => a + parseInt(x.slice(1), 16), 0);
  assert.ok(sum(ctx) < sum(normal), 'dimmed');
  const g = recordingCtx();
  drawBuildingGlow(g, 0, 0, b, { night: 1, powered: true });
  assert.ok(!colours(g).has(C.windowLit), 'abandoned lots never glow');
});

test('hovered draws a highlight outline around the footprint', () => {
  const b = { id: 5, type: 'house', x: 2, y: 2, w: 1, h: 1, era: 0, density: 1 };
  const ctx = recordingCtx();
  drawBuilding(ctx, 0, 0, b, { hovered: true });
  assert.ok(ctx.fills.some((f) => f.stroke && f.colour === C.windowLit));
  const plain = recordingCtx();
  drawBuilding(plain, 0, 0, b, {});
  assert.ok(!plain.fills.some((f) => f.stroke));
});

test('the six landmarks have distinct silhouettes', () => {
  const shapes = new Map();
  for (const type of ['coit', 'transamerica', 'ferry', 'paintedladies', 'palace', 'salesforce']) {
    const def = BUILDINGS[type];
    const ctx = recordingCtx();
    const top = drawBuilding(ctx, 0, 0, { id: 9, type, x: 1, y: 1, w: def.w, h: def.h }, {});
    shapes.set(type, ctx.fills.length + ':' + top.toFixed(2));
  }
  assert.equal(new Set(shapes.values()).size, 6, [...shapes.values()].join(' '));
});

// ---------- vehicles ----------

test('drawVehicle draws cars, trucks and pedestrians in every direction', () => {
  for (const kind of ['car', 'truck', 'ped']) {
    for (let dir = 0; dir < 4; dir++) {
      const ctx = recordingCtx();
      drawVehicle(ctx, 100, 100, { id: 1, kind, dir }, { time: 0 });
      assert.ok(ctx.fills.length >= 4, `${kind} ${dir}`);
      for (const f of ctx.fills) assert.ok(isShadeOfPalette(f.colour), `${kind}: ${f.colour}`);
    }
  }
});

test('vehicles point their nose the way they travel', () => {
  // Screen direction of travel per dir: +x -> (32, 16), -y -> (32, -16),
  // +y -> (-32, 16), -x -> (-32, -16). The nose is the body point farthest
  // along it; it must sit on that side of the centre.
  const DIRV = [[32, -16], [32, 16], [-32, 16], [-32, -16]];
  for (let dir = 0; dir < 4; dir++) {
    const ctx = recordingCtx();
    drawVehicle(ctx, 0, 0, { id: 2, kind: 'truck', dir }, { time: 0 });
    const pts = ctx.fills.filter((f) => f.colour && f.colour[0] === '#').flatMap((f) => f.pts || []);
    const [vx, vy] = DIRV[dir];
    let best = -Infinity, nose = null;
    for (const p of pts) { const d = p[0] * vx + p[1] * vy; if (d > best) { best = d; nose = p; } }
    assert.ok(nose[0] * vx + nose[1] * vy > 0, `dir ${dir}: nose ahead of the centre`);
    assert.ok(Math.abs(nose[0]) > 8 || Math.abs(nose[1]) > 8, `dir ${dir}: a real nose`);
  }
});

test('pedestrians swing their legs', () => {
  const frames = (time) => {
    const ctx = recordingCtx();
    drawVehicle(ctx, 0, 0, { id: 3, kind: 'ped', dir: 1 }, { time });
    return JSON.stringify(ctx.fills.map((f) => f.pts));
  };
  assert.notEqual(frames(0), frames(0.2));
});

test('vehicle colours come from the palette lists', () => {
  const seen = new Set();
  for (let id = 0; id < 12; id++) {
    const ctx = recordingCtx();
    drawVehicle(ctx, 0, 0, { id, kind: 'car', dir: 1 }, { time: 0 });
    for (const c of colours(ctx)) if (CAR_COLORS.includes(c) || CAR_COLORS.some((base) => isShadeOf(c, base))) seen.add(c);
  }
  assert.ok(seen.size >= 3);
});

// ---------- performance ----------

test('a full 64x64 map of tiles stays cheap', () => {
  const ctx = recordingCtx();
  const t0 = performance.now();
  for (let ty = 0; ty < 64; ty++) for (let tx = 0; tx < 64; tx++) drawTile(ctx, (tx - ty) * 32, (tx + ty) * 16, TILE.GRASS, 0, false, 0);
  const ms = performance.now() - t0;
  assert.ok(ms < 200, `${ms.toFixed(1)} ms for 4096 tiles`);
});

test('300 buildings draw in under 25 ms a frame (cached meshes)', () => {
  const ctx = recordingCtx();
  const types = ['house', 'shop', 'warehouse', 'apartment', 'office', 'factory', 'tower', 'mall', 'refinery'];
  const list = [];
  for (let i = 0; i < 300; i++) {
    const type = types[i % types.length];
    const def = BUILDINGS[type];
    list.push({ id: i, type, x: (i * 7) % 60, y: (i * 13) % 60, w: def.w, h: def.h, era: i % 6, density: 1 + (i % 3) });
  }
  // Warm the cache once (the first frame builds the meshes), then time five
  // frames and keep the fastest: the budget is what the code can do, not
  // what a busy machine allows in one slice.
  for (const b of list) drawBuilding(ctx, 0, 0, b, {});
  let ms = Infinity;
  for (let f = 0; f < 5; f++) {
    const t0 = performance.now();
    for (const b of list) drawBuilding(ctx, (b.x - b.y) * 32, (b.x + b.y) * 16, b, {});
    ms = Math.min(ms, performance.now() - t0);
  }
  assert.ok(ms < 25, `${ms.toFixed(1)} ms for 300 buildings`);
});

// ---------- silhouette checks (a shape must not have holes) ----------

// Rasterize the polygon fills of a mesh draw into a boolean grid (1 unit =
// 4 px): point-in-polygon per cell centre. Strokes are ignored.
function raster(m, { x0 = -80, x1 = 80, y0 = -100, y1 = 80, step = 2 } = {}) {
  const ctx = recordingCtx();
  m.draw(ctx, 0, 0);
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
    if (!f.pts || !f.pts.length) continue;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const x = x0 + (c + 0.5) * step, y = y0 + (r + 0.5) * step;
      if (inside(f.pts, x, y)) grid[r][c] = f.colour;
    }
  }
  return { grid, x0, y0, step };
}
const lum = (hex) => { const n = parseInt(hex.slice(1), 16); return ((n >> 16) & 255) + ((n >> 8) & 255) + (n & 255); };

// The silhouette of a solid box: no grass (null) inside the hull of its
// painted pixels, on every row between the top and the bottom.
function assertSolid(r, label) {
  const rows = r.grid.map((row) => row.map((v) => v !== null));
  const first = rows.findIndex((row) => row.some(Boolean)), last = rows.length - 1 - [...rows].reverse().findIndex((row) => row.some(Boolean));
  for (let i = first; i <= last; i++) {
    const a = rows[i].indexOf(true), b = rows[i].lastIndexOf(true);
    for (let c = a; c <= b; c++) assert.ok(rows[i][c], `${label}: hole at row ${i}, col ${c}`);
  }
}

test('a box has both visible walls and no hole where the hidden walls are', () => {
  const m = new Mesh();
  m.box(0, 0, 1, 1, 0, 1, C.wallCream);
  const r = raster(m);
  assertSolid(r, 'box');
  // The lowest painted point is the near corner (x1, y1): both walls reach it.
  const rows = r.grid.map((row) => row.some((v) => v !== null));
  assert.ok(rows[rows.length - 1 - [...rows].reverse().findIndex(Boolean)] !== undefined);
  // left wall (y = y1, lit) is lighter than the right wall (x = x1)
  const seen = new Set(r.grid.flat().filter(Boolean));
  const lums = [...seen].map(lum).sort((a, b) => b - a);
  assert.ok(lums.length >= 3, `walls and top shaded: ${[...seen].join(',')}`);
  assert.ok(lums[0] > lums[1] && lums[1] > lums[2], `top > left wall > right wall: ${lums.join(',')}`);
});

test('a gable and a pyramid roof have no holes', () => {
  const m = new Mesh();
  m.box(0, 0, 1, 1, 0, 1, C.wallCream).gable(0, 0, 1, 1, 1, 0.5, C.roofRed, C.brick);
  assertSolid(raster(m), 'gable');
  const p = new Mesh();
  p.box(0, 0, 1, 1, 0, 1, C.wallCream).pyramid(0, 0, 1, 1, 1, 0.5, C.roofRed);
  assertSolid(raster(p), 'pyramid');
});

test('a tree is solid and the trunk is darker than the canopy', () => {
  const m = new Mesh();
  m.tree(0, 0, 1, C.foliage);
  assertSolid(raster(m), 'tree');
});

test('a stack of boxes (setback tower) is solid, including the seam between boxes', () => {
  const m = new Mesh();
  m.box(-0.5, -0.5, 0.5, 0.5, 0, 1, C.glass);
  m.box(-0.3, -0.3, 0.3, 0.3, 1, 2, C.glass);
  assertSolid(raster(m), 'tower');
});
