// Waterfront models (src/render/shore.js): the promenade and the pier.
//
// The models are built through buildModel (the route drawBuilding takes,
// with the shore mask and the parity the scene hands over) and painted
// into a recording context, so the tests see the faces the player sees:
// palette colours only, a walk that is a solid slab, a deck that stands in
// open water on posts, lamps that light up at night on every other tile,
// and sensible defaults for the hover preview (shore 0, parity 0).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILDINGS } from '../src/sim/core.js';
import { C, PALETTE_COLORS } from '../src/render/palette.js';
import { buildModel, compile, drawBuilding, drawBuildingGlow } from '../src/render/buildings.js';
import { BRIDGE_DECK_Z } from '../src/render/tiles.js';
import { promenadeModel, pierModel, WALK_Z, PIER_DECK_Z, LAMP_TOP, PLANTER_TOP } from '../src/render/shore.js';

const P = (x, y, z) => ({ x, y, z });

function recordingCtx() {
  const fills = [];
  let current = null;
  const ctx = {
    fills, fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1,
    beginPath() { current = { pts: [] }; },
    moveTo(x, y) { current.pts.push([x, y]); },
    lineTo(x, y) { current.pts.push([x, y]); },
    closePath() {},
    fill() { fills.push({ colour: ctx.fillStyle, pts: current.pts }); },
    stroke() {},
    fillRect(x, y, w, h) { fills.push({ colour: ctx.fillStyle, rect: [x, y, w, h] }); },
    arc() {}, drawImage() {},
  };
  return ctx;
}

// A promenade or pier record as the sim stores it (1x1 park buildings).
function record(type, x = 1, y = 1) {
  return { id: 3, type, x, y, w: 1, h: 1, era: 0, density: 0, powered: true };
}

// Paint a building with the given options; the polygon fills only.
function paint(type, opts = {}, x = 1, y = 1) {
  const ctx = recordingCtx();
  const top = drawBuilding(ctx, 0, 0, record(type, x, y), { time: 0, zoom: 2, detail: true, powered: true, ...opts });
  return { ctx, top, polys: ctx.fills.filter((f) => f.pts && f.pts.length >= 3) };
}

// Compiled faces of the model for the given shore and parity.
const faces = (type, shore, parity) => compile(buildModel(record(type), { variant: 0, detail: true, time: 0, joined: 0, shore, parity }).mesh);

// The 3D points of a model's faces, and its bounds.
function mesh(type, shore, parity) {
  return buildModel(record(type), { variant: 0, detail: true, time: 0, joined: 0, shore, parity }).mesh.faces;
}
function bounds(fs) {
  const xs = fs.flatMap((f) => f.points.map((p) => p.x)), ys = fs.flatMap((f) => f.points.map((p) => p.y)), zs = fs.flatMap((f) => f.points.map((p) => p.z));
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), z0: Math.min(...zs), z1: Math.max(...zs) };
}

// Is a painted colour a palette colour or a shade of one (the kit's face
// shading darkens a palette colour by its tone)?
const isShadeOfPalette = (colour) => {
  if (!colour || colour.startsWith('rgba')) return true;
  const n = parseInt(colour.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >>  8) & 255, b = n & 255;
  for (const hex of PALETTE_COLORS) {
    const m = parseInt(hex.slice(1), 16);
    const pr = (m >> 16) & 255, pg = (m >> 8) & 255, pb = m & 255;
    const k = (r + g + b) / (pr + pg + pb);
    if (k > 0 && Math.abs(r - pr * k) <= 14 && Math.abs(g - pg * k) <= 14 && Math.abs(b - pb * k) <= 14) return true;
  }
  return false;
};

// The palette colour a shaded face colour comes from (the kit darkens a
// palette colour by its tone; pick the nearest palette colour by hue ratio).
function paletteOf(colour) {
  if (!colour || colour.startsWith('rgba')) return colour;
  const n = parseInt(colour.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  let best = null, bestD = Infinity;
  for (const [name, hex] of Object.entries(C)) {
    if (typeof hex !== 'string' || !hex.startsWith('#') || hex.length !== 7) continue;
    const m = parseInt(hex.slice(1), 16);
    const pr = (m >> 16) & 255, pg = (m >> 8) & 255, pb = m & 255;
    // compare chromaticity (ratios), so a shade of X is nearest to X
    const s0 = r + g + b, s1 = pr + pg + pb;
    const d = Math.hypot(r / s0 - pr / s1, g / s0 - pg / s1, b / s0 - pb / s1);
    if (d < bestD) { bestD = d; best = name; }
  }
  return best;
}
const isColour = (f, name) => paletteOf(f.colour) === name;

// Flood fill a rasterised picture from its border; return the regions of
// unpainted cells that are enclosed by painted ones (holes).
function raster(polys, { x0 = -40, x1 = 40, y0 = -80, y1 = 16, step = 1 } = {}) {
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
  for (const f of polys) {
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const x = x0 + (c + 0.5) * step, y = y0 + (r + 0.5) * step;
      if (inside(f.pts, x, y)) grid[r][c] = f.colour;
    }
  }
  const outside = Array.from({ length: rows }, () => new Array(cols).fill(false));
  const stack = [];
  const push = (i, j) => { if (i >= 0 && i < rows && j >= 0 && j < cols && grid[i][j] === null && !outside[i][j]) { outside[i][j] = true; stack.push([i, j]); } };
  for (let i = 0; i < rows; i++) { push(i, 0); push(i, cols - 1); }
  for (let j = 0; j < cols; j++) { push(0, j); push(rows - 1, j); }
  while (stack.length) { const [i, j] = stack.pop(); push(i - 1, j); push(i + 1, j); push(i, j - 1); push(i, j + 1); }
  const holes = [];
  const seen = Array.from({ length: rows }, () => new Array(cols).fill(false));
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    if (grid[i][j] !== null || outside[i][j] || seen[i][j]) continue;
    const region = [[i, j]]; seen[i][j] = true;
    for (let k = 0; k < region.length; k++) for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = region[k][0] + di, b = region[k][1] + dj;
      if (a >= 0 && a < rows && b >= 0 && b < cols && grid[a][b] === null && !outside[a][b] && !seen[a][b]) { seen[a][b] = true; region.push([a, b]); }
    }
    holes.push(region);
  }
  return { grid, holes, painted: grid.flat().filter((v) => v !== null).length };
}

const SHORES = [1, 2, 4, 8, 3, 5, 6, 9, 10, 12, 7, 11, 13, 14, 15];

// ---------------------------------------------------------------- catalogue

test('promenade and pier are 1x1 park buildings with shore rules', () => {
  for (const type of ['promenade', 'pier']) {
    const def = BUILDINGS[type];
    assert.equal(def.kind, 'park', type);
    assert.equal(def.w, 1); assert.equal(def.h, 1);
    assert.ok(def.shore, type + ' follows the WATER RULES');
  }
  assert.equal(BUILDINGS.promenade.shore, 'land');
  assert.equal(BUILDINGS.pier.shore, 'water');
});

test('the pier deck is at the bridge deck height, the walk stays low', () => {
  assert.equal(PIER_DECK_Z, BRIDGE_DECK_Z);
  assert.ok(WALK_Z <= 0.2, 'the walk is a low slab');
  for (const shore of SHORES) {
    for (const parity of [0, 1]) {
      const walk = bounds(mesh('promenade', shore, parity));
      assert.ok(walk.z1 <= 0.56, `promenade ${shore}/${parity}: nothing above the lamp (${walk.z1})`);
      const deck = bounds(mesh('pier', shore, parity));
      // the deck slab top is at the bridge height: a face at that height spans most of the tile
      const deckTop = mesh('pier', shore, parity).find((f) => f.points.every((p) => Math.abs(p.z - BRIDGE_DECK_Z) < 1e-9) && Math.max(...f.points.map((p) => p.x)) - Math.min(...f.points.map((p) => p.x)) > 0.3);
      assert.ok(deckTop, `pier ${shore}/${parity}: a deck top at the bridge deck height`);
      assert.ok(deck.z1 <= BRIDGE_DECK_Z + 0.15, `pier ${shore}/${parity}: only a low railing above the deck (${deck.z1})`);
    }
  }
});

// ------------------------------------------------------------------- colours

test('both models use palette colours only', () => {
  for (const type of ['promenade', 'pier']) {
    for (const shore of [0, ...SHORES]) {
      for (const parity of [0, 1]) {
        const { ctx } = paint(type, { shore, parity });
        const bad = ctx.fills.filter((f) => !isShadeOfPalette(f.colour)).map((f) => f.colour);
        assert.deepEqual([...new Set(bad)], [], `${type} ${shore}/${parity}: off-palette colours`);
      }
    }
  }
});

// ------------------------------------------------------------------- shape

test('the promenade paves its whole tile and keeps a railing on every water side', () => {
  for (const shore of [0, ...SHORES]) {
    const fs = mesh('promenade', shore, 0);
    const b = bounds(fs);
    assert.ok(Math.abs(b.x0 + 0.5) < 1e-9 && Math.abs(b.x1 - 0.5) < 1e-9 && Math.abs(b.y0 + 0.5) < 1e-9 && Math.abs(b.y1 - 0.5) < 1e-9, `shore ${shore}: the paving reaches the tile edge`);
    // the railing (the dark metal of the palette) stands along each water
    // side, inset a little from the edge, and nowhere on the land sides
    const rail = fs.filter((f) => isColour(f, 'roofBlueDark') && f.points.some((p) => p.z > WALK_Z + 0.05));
    assert.ok(rail.length > 0, `shore ${shore}: a railing`);
    // a railing run along a side: a rail face longer than 0.2 lying on
    // that side's line (a corner post alone is not a run)
    const near = (bit) => (p) => (bit === 1 ? Math.abs(p.y + 0.45) < 0.03 : bit === 2 ? Math.abs(p.x - 0.45) < 0.03 : bit === 4 ? Math.abs(p.y - 0.45) < 0.03 : Math.abs(p.x + 0.45) < 0.03);
    const runOn = (bit) => rail.some((f) => f.points.every(near(bit)) && (bit & 5 ? Math.max(...f.points.map((p) => p.x)) - Math.min(...f.points.map((p) => p.x)) : Math.max(...f.points.map((p) => p.y)) - Math.min(...f.points.map((p) => p.y))) > 0.2);
    const sides = shore === 0 ? [4] : [1, 2, 4, 8].filter((bit) => shore & bit);
    for (const bit of sides) assert.ok(runOn(bit), `shore ${shore}: the railing runs along water side ${bit}`);
    for (const bit of [1, 2, 4, 8].filter((bit) => !sides.includes(bit))) assert.ok(!runOn(bit), `shore ${shore}: no railing on land side ${bit}`);
  }
});

test('the preview (shore 0, parity 0) has its railing on the south and its deck rooted west', () => {
  const prom = mesh('promenade', 0, 0);
  const rail = prom.filter((f) => isColour(f, 'roofBlueDark') && f.points.some((p) => p.z > WALK_Z + 0.05));
  const runOn = (bit) => rail.some((f) => f.points.every((p) => (bit === 1 ? Math.abs(p.y + 0.45) < 0.03 : bit === 2 ? Math.abs(p.x - 0.45) < 0.03 : bit === 4 ? Math.abs(p.y - 0.45) < 0.03 : Math.abs(p.x + 0.45) < 0.03)) && (bit & 5 ? Math.max(...f.points.map((p) => p.x)) - Math.min(...f.points.map((p) => p.x)) : Math.max(...f.points.map((p) => p.y)) - Math.min(...f.points.map((p) => p.y))) > 0.2);
  assert.ok(runOn(4), 'railing along the south edge');
  assert.ok(!runOn(1) && !runOn(2) && !runOn(8), 'no railing elsewhere');
  const pier = mesh('pier', 0, 0);
  // steps at the west end (the bank), the deck running east over the water
  const steps = pier.filter((f) => f.points.every((p) => p.x < -0.1 && p.z < BRIDGE_DECK_Z - 0.05 && p.z > 0.02));
  assert.ok(steps.length >= 3, 'steps down to the bank on the west');
  assert.ok(!pier.some((f) => f.points.every((p) => p.x > 0.1 && p.z < BRIDGE_DECK_Z - 0.05 && p.z > 0.02)), 'no steps on the water side');
  // the whole pier (steps and deck) spans the tile along x, and is
  // narrower than the tile along y
  const above = bounds(pier.filter((f) => f.points.some((p) => p.z > WALK_Z + 0.02)));
  assert.ok(above.x1 - above.x0 > 0.95, 'the pier runs from the west edge to the east edge');
  assert.ok(above.y1 - above.y0 < 0.8, 'the deck is narrower than the tile');
});

test('the pier stands in open water on posts and keeps the water visible around the deck', () => {
  for (const shore of [0, ...SHORES]) {
    for (const parity of [0, 1]) {
      const fs = mesh('pier', shore, parity);
      const b = bounds(fs);
      assert.ok(b.z0 < 0 && b.z0 >= -0.05, `pier ${shore}/${parity}: the posts reach a little below the water surface (${b.z0})`);
      // only the posts go below the walk level: everything else is deck, railing or boat
      const low = fs.filter((f) => f.points.some((p) => p.z < 0));
      for (const f of low) assert.ok(['bridgePier', 'bridgeWallDark', 'wallWhite', 'wallWhiteShade', 'wallWhiteMid', 'wallCreamMid'].includes(paletteOf(f.colour)), `pier ${shore}/${parity}: ${f.colour} (${paletteOf(f.colour)}) below the water line is a post or the boat`);
      // the deck is narrower than the tile on its cross axis: no face
      // reaches both tile edges across the deck
      const top = fs.find((f) => f.points.every((p) => Math.abs(p.z - BRIDGE_DECK_Z) < 1e-9));
      const tb = bounds([top]);
      assert.ok(Math.min(tb.x1 - tb.x0, tb.y1 - tb.y0) < 0.8, `pier ${shore}/${parity}: the deck leaves water around it`);
      assert.ok(Math.max(tb.x1 - tb.x0, tb.y1 - tb.y0) > 0.6, `pier ${shore}/${parity}: the deck spans the tile`);
    }
  }
});

// The span of everything above the walk (steps, deck, railing) along x
// and along y: a pier runs along one axis (1.0) and is narrow on the other.
const span = (fs) => { const b = bounds(fs.filter((f) => f.points.some((p) => p.z > WALK_Z + 0.02))); return [b.x1 - b.x0, b.y1 - b.y0]; };

test('the deck runs from the land out over the water', () => {
  // water on one side only: the deck runs along the normal of that side
  for (const [shore, alongX] of [[1, false], [2, true], [4, false], [8, true]]) {
    const [sx, sy] = span(mesh('pier', shore, 0));
    assert.equal(sx > sy, alongX, `shore ${shore}: deck axis (${sx.toFixed(2)} x ${sy.toFixed(2)})`);
    assert.ok(Math.max(sx, sy) > 0.95, `shore ${shore}: the pier spans its tile`);
  }
  // land on one side only (the root of a pier row): rooted on that side
  for (const [land, alongX] of [[1, false], [2, true], [4, false], [8, true]]) {
    const [sx, sy] = span(mesh('pier', 15 & ~land, 0));
    assert.equal(sx > sy, alongX, `land ${land}: deck axis (${sx.toFixed(2)} x ${sy.toFixed(2)})`);
  }
  // open water with a pier neighbour: the decks join along that axis and
  // no steps land on the neighbour's deck
  for (const [shore, alongX] of [[15 | 16, true], [15 | 32, false], [7 | 16, true], [14 | 32, false], [11 | 16, true], [13 | 16, true]]) {
    const fs = mesh('pier', shore, 0);
    const [sx, sy] = span(fs);
    assert.equal(sx > sy, alongX, `shore ${shore}: deck axis (${sx.toFixed(2)} x ${sy.toFixed(2)})`);
    assert.ok(!fs.some((f) => f.points.every((p) => p.z < BRIDGE_DECK_Z - 0.05 && p.z > 0.02) && f.points.some((p) => Math.abs(p.z - BRIDGE_DECK_Z) < 0.2) && f.points.some((p) => p.z > 0.02 && p.z < 0.4)), `shore ${shore}: no steps onto a pier deck`);
  }
  // a pier neighbour on the far side only: the steps stay on the bank
  const [ex, ey] = span(mesh('pier', 7 | 2, 1));
  assert.ok(ex > ey, 'rooted on the west bank, open to the east');
});

// -------------------------------------------------------------- furniture

test('the promenade alternates: a lamp by the railing on odd tiles, benches face the water, planters on the land', () => {
  for (const shore of [4, 2, 1, 8, 6]) {
    const odd = mesh('promenade', shore, 1), even = mesh('promenade', shore, 0);
    const lampFaces = (fs) => fs.filter((f) => f.points.some((p) => p.z > WALK_Z + 0.3));
    assert.ok(lampFaces(odd).length > 0, `shore ${shore}: a lamp on parity 1`);
    assert.equal(lampFaces(even).length, 0, `shore ${shore}: no lamp on parity 0`);
    // the lamp stands near the water edge (the railing line), the planter
    // and the bench stay on the walk
    const lb = bounds(lampFaces(odd));
    const toward = shore === 4 ? (p) => p.y : shore === 1 ? (p) => -p.y : shore === 2 ? (p) => p.x : shore === 8 ? (p) => -p.x : shore === 6 ? (p) => Math.max(p.x, p.y) : (p) => Math.max(-p.x, p.y);
    const far = Math.max(...lampFaces(odd).flatMap((f) => f.points.map(toward)));
    assert.ok(far > 0.2, `shore ${shore}: the lamp stands toward the water (${far})`);
    // benches: a seat (wood) with a back, within the tile
    const bench = (fs) => fs.filter((f) => ['wood', 'brickShade', 'trunk'].includes(paletteOf(f.colour)) && f.points.some((p) => p.z > WALK_Z + 0.02));
    assert.ok(bench(odd).length > 0 && bench(even).length > 0, `shore ${shore}: a bench on both parities`);
    const bb = bounds(bench(odd));
    assert.ok(bb.x0 > -0.5 && bb.x1 < 0.5 && bb.y0 > -0.5 && bb.y1 < 0.5, `shore ${shore}: the bench stays on the tile`);
  }
  // the bench moves to the other end of the walk on the other parity
  const backrest = (parity) => mesh('promenade', 4, parity).filter((f) => paletteOf(f.colour) === 'trunk' && f.points.some((p) => p.z > WALK_Z + 0.06));
  const b0 = bounds(backrest(0)), b1 = bounds(backrest(1));
  assert.ok(Math.sign(b0.x0 + b0.x1) !== Math.sign(b1.x0 + b1.x1), 'benches at opposite ends');
});

test('the lamp lights up at night: the glow mesh holds the lit panes, by day they are glass', () => {
  for (const shore of [4, 2, 6]) {
    const glow = buildModel(record('promenade', 1, 0), { variant: 0, detail: true, time: 0, joined: 0, shore, parity: 1, glow: true }).mesh.faces;
    assert.ok(glow.length >= 2, 'lit panes in the glow mesh');
    assert.ok(glow.every((f) => f.colour === C.windowLit && f.flat), 'the panes are lit windows');
    const none = buildModel(record('promenade', 1, 1), { variant: 0, detail: true, time: 0, joined: 0, shore, parity: 0, glow: true }).mesh.faces;
    assert.equal(none.length, 0, 'nothing lit on parity 0');
    const day = mesh('promenade', shore, 1);
    assert.ok(day.some((f) => isColour(f, 'glass') && f.points.every((p) => p.z > WALK_Z + 0.3)), 'pale glass by day');
    assert.ok(!day.some((f) => isColour(f, 'windowLit')), 'no lit pane in the day model');
  }
  // through the renderer: the glow paints only at night
  const b = record('promenade', 48, 23);
  const night = recordingCtx();
  drawBuildingGlow(night, 0, 0, b, { time: 0, night: 1, zoom: 2, shore: 4, parity: 1 });
  assert.ok(night.fills.length >= 1, 'the lamp glows at night');
  const day = recordingCtx();
  drawBuildingGlow(day, 0, 0, b, { time: 0, night: 0, zoom: 2, shore: 4, parity: 1 });
  assert.equal(day.fills.length, 0, 'nothing glows by day');
});

test('the pier moors a boat on odd tiles, inside its own tile', () => {
  for (const shore of [2, 8, 4, 1, 0]) {
    const odd = mesh('pier', shore, 1), even = mesh('pier', shore, 0);
    const hull = (f) => ['wallWhite', 'wallWhiteShade', 'wallWhiteMid'].includes(paletteOf(f.colour)) && f.points.every((p) => p.z < 0.15);
    const boat = odd.filter(hull);
    assert.ok(boat.length >= 3, `shore ${shore}: a boat on parity 1`);
    assert.ok(!even.some(hull), `shore ${shore}: no boat on parity 0`);
    const bb = bounds(boat);
    assert.ok(bb.x0 >= -0.5 && bb.x1 <= 0.5 && bb.y0 >= -0.5 && bb.y1 <= 0.5, `shore ${shore}: the boat stays inside the tile`);
    assert.ok(bb.z1 < 0.15, `shore ${shore}: the boat floats on the water (${bb.z1})`);
  }
});

// -------------------------------------------------------------- picture

test('the painted promenade is a solid slab under its furniture', () => {
  for (const shore of [0, 4, 6, 2]) {
    for (const parity of [0, 1]) {
      const { polys } = paint('promenade', { shore, parity });
      const r = raster(polys);
      assert.ok(r.painted > 300, `promenade ${shore}/${parity}: paints the walk`);
      // the slab itself has no holes; the railing above it and the lamp
      // leave thin enclosed gaps between posts and rails
      const big = r.holes.filter((h) => h.length > 12);
      assert.equal(big.length, 0, `promenade ${shore}/${parity}: holes of ${big.map((h) => h.length).join(',')} cells`);
    }
  }
});

test('the painted pier shows water between its posts', () => {
  for (const shore of [0, 2, 8, 4]) {
    const { polys } = paint('pier', { shore, parity: 1 });
    const r = raster(polys, { y0: -90, y1: 30 });
    assert.ok(r.painted > 300, `pier ${shore}: paints the deck`);
    // open water under the deck, between the posts: the gaps reach the
    // border of the picture (the flood from outside gets there)
    const under = r.grid.flat().filter((v) => v === null).length;
    assert.ok(under > 0, `pier ${shore}: water visible around and under the deck`);
  }
});

test('the models stay cheap', () => {
  for (const type of ['promenade', 'pier']) {
    for (const shore of [0, 2, 4, 6, 15]) for (const parity of [0, 1]) {
      const n = mesh(type, shore, parity).length;
      assert.ok(n < 140, `${type} ${shore}/${parity}: ${n} faces`);
    }
  }
});

test('the promenade varies along a row: six variants add a bin, a dog, a bicycle or a cafe table', () => {
  const facesOf = (variant, parity) => buildModel(record('promenade'), { variant, detail: true, time: 0, joined: 0, shore: 4, parity }).mesh.faces;
  // the sign of each extra piece: a colour or a height only it has
  const has = {
    bin: (fs) => fs.some((f) => paletteOf(f.colour) === 'windowDark' && f.points.every((p) => p.z > WALK_Z + 0.07 && p.z < WALK_Z + 0.1)),
    dog: (fs) => fs.some((f) => paletteOf(f.colour) === 'brick' && f.points.some((p) => p.z > WALK_Z + 0.09)),
    bicycle: (fs) => fs.some((f) => paletteOf(f.colour) === 'roofRed' && f.points.every((p) => p.z > WALK_Z + 0.06 && p.z < WALK_Z + 0.09)),
    cafe: (fs) => fs.some((f) => paletteOf(f.colour) === 'roofRed' && f.points.some((p) => p.z > WALK_Z + 0.2)),
    bench: (fs) => fs.some((f) => paletteOf(f.colour) === 'brickShade' && f.points.some((p) => p.z > WALK_Z + 0.09)), // the backrest
    planter: (fs) => fs.some((f) => paletteOf(f.colour) === 'foliage'),
  };
  const expect = [
    ['bench', 'planter'], ['bench', 'bin'], ['bench', 'dog'], ['bench', 'bicycle'], ['bench', 'cafe'], ['cafe'],
  ];
  for (const parity of [0, 1]) {
    const seen = new Set();
    for (let variant = 0; variant < 6; variant++) {
      const fs = facesOf(variant, parity);
      const found = Object.entries(has).filter(([, test]) => test(fs)).map(([name]) => name);
      for (const name of expect[variant]) assert.ok(found.includes(name), `variant ${variant} parity ${parity}: has a ${name} (${found})`);
      if (!expect[variant].includes('bench')) assert.ok(!found.includes('bench'), `variant ${variant} parity ${parity}: no bench`);
      seen.add(found.sort().join('+'));
      // every piece stays inside the tile
      const bb = bounds(fs.filter((f) => f.points.some((p) => p.z > WALK_Z + 0.02)));
      assert.ok(bb.x0 > -0.5 && bb.x1 < 0.5 && bb.y0 > -0.5 && bb.y1 < 0.5, `variant ${variant} parity ${parity}: inside the tile (${bb.x0}, ${bb.x1})`);
    }
    assert.equal(seen.size, 6, `parity ${parity}: six different pictures (${[...seen].join(' | ')})`);
  }
  // The lamp stays on the odd tiles whatever the variant.
  for (let variant = 0; variant < 6; variant++) {
    assert.ok(facesOf(variant, 1).some((f) => f.points.some((p) => p.z > WALK_Z + 0.3)), `variant ${variant}: a lamp on parity 1`);
    assert.ok(!facesOf(variant, 0).some((f) => f.points.some((p) => p.z > WALK_Z + 0.3)), `variant ${variant}: no lamp on parity 0`);
  }
  // Each variant is a different model (the cache keys on the variant).
  const shapes = new Set();
  for (let variant = 0; variant < 6; variant++) shapes.add(JSON.stringify(facesOf(variant, 0)));
  assert.equal(shapes.size, 6);
});

// --------------------------------------------------------- direct calls

test('the model functions build into a kit mesh and return their top', () => {
  // The contract of buildings.js: a builder with face/top/box/cyl and a
  // return value of the top height in tile units.
  const kit = () => {
    const faces = [];
    const v = {
      faces,
      face(points, colour, normal) { faces.push({ points, colour, normal }); return this; },
      flat(points, colour) { faces.push({ points, colour }); return this; },
      top(x0, y0, x1, y1, z, colour) { return this.face([P(x0, y0, z), P(x1, y0, z), P(x1, y1, z), P(x0, y1, z)], colour, { x: 0, y: 0, z: 1 }); },
      box(x0, y0, x1, y1, z0, z1, colour, o = {}) {
        this.face([P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1)], o.south || colour, { x: 0, y: 1, z: 0 });
        this.face([P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), P(x1, y0, z1)], o.east || colour, { x: 1, y: 0, z: 0 });
        if (o.top !== false) this.top(x0, y0, x1, y1, z1, o.top || colour);
        return this;
      },
      cyl() { return this; },
    };
    return v;
  };
  for (const parity of [0, 1]) {
    const v = kit();
    const top = promenadeModel(v, -0.5, -0.5, 0.5, 0.5, 4, parity);
    assert.ok(Number.isFinite(top) && top > WALK_Z, 'promenade returns its top');
    const zmax = Math.max(...v.faces.flatMap((f) => f.points.map((p) => p.z)), parity ? WALK_Z + LAMP_TOP : 0);
    assert.ok(top >= zmax - 1e-9, `promenade: the top (${top}) covers the model (${zmax})`);
    assert.ok(top <= 0.6, 'promenade: the top stays low');
  }
  for (const shore of [0, 2, 8, 15]) {
    const v = kit();
    const top = pierModel(v, -0.5, -0.5, 0.5, 0.5, shore, 1);
    const zmax = Math.max(...v.faces.flatMap((f) => f.points.map((p) => p.z)));
    assert.ok(top >= zmax - 1e-9 && top <= BRIDGE_DECK_Z + 0.2, `pier ${shore}: the top (${top}) covers the model (${zmax})`);
  }
});
