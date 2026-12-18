// Tests for the manager portraits: every id and mood draws without throwing,
// in palette colours only; the four portraits differ (their painted pixels
// overlap by at most 85% pairwise); Moolah is the tallest and Blossom the
// widest; the mood changes the drawing; and the 32 px and 128 px drawings
// are the same shapes, scaled. Uses the recording context and rasterizer
// from vehicles-render.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PALETTE_COLORS } from '../src/render/palette.js';
import { MANAGER_IDS } from '../src/sim/core.js';
import { drawPortrait, portraitFaces, PORTRAIT_IDS, PORTRAIT_MOODS, portraitCanvas } from '../src/render/portraits.js';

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
    save() {}, restore() {}, rect() {}, clip() {},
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
    if (!f.pts || !f.pts.length || f.stroke) continue;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const x = x0 + (c + 0.5) * step, y = y0 + (r + 0.5) * step;
      if (inside(f.pts, x, y)) grid[r][c] = f.colour;
    }
  }
  return { grid, x0, y0, step, cols, rows };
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

// Paint a portrait at `size` into a 1 px grid covering the square, and
// return the grid plus the painted bounding box.
function paint(id, size, mood, t) {
  const ctx = recordingCtx();
  drawPortrait(ctx, id, size, mood, t);
  const r = raster(ctx, { x0: 0, x1: size, y0: 0, y1: size, step: 1 });
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, n = 0;
  r.grid.forEach((row, i) => row.forEach((v, j) => {
    if (!v) return;
    n++;
    x0 = Math.min(x0, j); x1 = Math.max(x1, j + 1);
    y0 = Math.min(y0, i); y1 = Math.max(y1, i + 1);
  }));
  return { grid: r.grid, x0, x1, y0, y1, n, size, ctx };
}

// Overlap of two painted sets: the cells both paint over the cells either
// paints (intersection over union). Two identical busts score 1, two busts
// that share nothing 0.
function overlap(a, b) {
  let both = 0, either = 0;
  for (let i = 0; i < a.grid.length; i++) for (let j = 0; j < a.grid[i].length; j++) {
    if (a.grid[i][j] && b.grid[i][j]) both++;
    if (a.grid[i][j] || b.grid[i][j]) either++;
  }
  return both / either;
}

test('portraits: every id and mood draws, in palette colours, 40 to 55 faces', () => {
  assert.deepEqual([...PORTRAIT_IDS], [...MANAGER_IDS]);
  for (const id of PORTRAIT_IDS) for (const mood of PORTRAIT_MOODS) {
    const ctx = recordingCtx();
    drawPortrait(ctx, id, 128, mood);
    assert.ok(ctx.fills.length > 0, `${id} ${mood}: something is drawn`);
    for (const f of ctx.fills) assert.ok(isShadeOfPalette(f.colour), `${id} ${mood}: ${f.colour}`);
    const faces = portraitFaces(id, mood).length;
    assert.ok(faces >= 40 && faces <= 55, `${id} ${mood}: ${faces} faces`);
    const p = paint(id, 128, mood);
    assert.ok(p.n > 128 * 128 * 0.2, `${id} ${mood}: ${p.n} painted px at 128`);
    assert.ok(p.n < 128 * 128 * 0.95, `${id} ${mood}: ${p.n} painted px at 128, too full`);
  }
  // The idle (t) draws the same shapes, a pixel lower for a moment, and blinks.
  const still = paint('moolah', 128, 'ok'), idle = paint('moolah', 128, 'ok', 0);
  assert.equal(still.n, idle.n, 't = 0 is a still frame');
  const bob = paint('moolah', 128, 'ok', 0.9);
  assert.ok(Math.abs(bob.n - still.n) <= 128, `the bob moves the bust by a pixel (${still.n} vs ${bob.n} px)`);
});

test('portraits: the four differ at 128 px (painted pixels overlap by at most 85% pairwise)', () => {
  const painted = Object.fromEntries(PORTRAIT_IDS.map((id) => [id, paint(id, 128, 'ok')]));
  for (let i = 0; i < PORTRAIT_IDS.length; i++) for (let j = i + 1; j < PORTRAIT_IDS.length; j++) {
    const o = overlap(painted[PORTRAIT_IDS[i]], painted[PORTRAIT_IDS[j]]);
    assert.ok(o <= 0.85, `${PORTRAIT_IDS[i]} vs ${PORTRAIT_IDS[j]}: ${o.toFixed(2)}`);
  }
});

test('portraits: Moolah is the tallest, Blossom the widest', () => {
  const painted = Object.fromEntries(PORTRAIT_IDS.map((id) => [id, paint(id, 128, 'ok')]));
  const height = (p) => p.y1 - p.y0, width = (p) => p.x1 - p.x0;
  for (const id of PORTRAIT_IDS) {
    if (id !== 'moolah') assert.ok(height(painted.moolah) > height(painted[id]), `moolah ${height(painted.moolah)} vs ${id} ${height(painted[id])}`);
    if (id !== 'blossom') assert.ok(width(painted.blossom) > width(painted[id]), `blossom ${width(painted.blossom)} vs ${id} ${width(painted[id])}`);
  }
});

test('portraits: the mood changes the drawing (broke differs from ok for every id)', () => {
  for (const id of PORTRAIT_IDS) {
    const ok = paint(id, 128, 'ok');
    for (const mood of ['happy', 'broke', 'busy']) {
      const other = paint(id, 128, mood);
      let diff = 0;
      for (let i = 0; i < ok.grid.length; i++) for (let j = 0; j < ok.grid[i].length; j++) if (ok.grid[i][j] !== other.grid[i][j]) diff++;
      // happy only turns the mouth up (a small change); broke and busy add
      // or move whole shapes.
      assert.ok(diff > (mood === 'happy' ? 12 : 30), `${id} ${mood}: ${diff} px differ from ok`);
    }
    // Broke: the hat sags or slides, so the bust's outline moves: its top
    // edge or its widest row is not where it was in ok.
    const broke = paint(id, 128, 'broke');
    assert.ok(broke.y0 !== ok.y0 || broke.x0 !== ok.x0 || broke.x1 !== ok.x1, `${id}: broke keeps the outline of ok`);
  }
});

test('portraits: the same shapes at 32 and 128 (painted proportion within 20%)', () => {
  for (const id of PORTRAIT_IDS) for (const mood of PORTRAIT_MOODS) {
    const big = paint(id, 128, mood), small = paint(id, 32, mood);
    const q = (small.n / (32 * 32)) / (big.n / (128 * 128));
    assert.ok(q > 0.8 && q < 1.2, `${id} ${mood}: ${q.toFixed(3)}`);
    // And the same proportions: the painted box has the same shape.
    const bw = (big.x1 - big.x0) / 128, bh = (big.y1 - big.y0) / 128, sw = (small.x1 - small.x0) / 32, sh = (small.y1 - small.y0) / 32;
    assert.ok(Math.abs(bw - sw) < 0.05 && Math.abs(bh - sh) < 0.05, `${id} ${mood}: box ${bw.toFixed(3)}x${bh.toFixed(3)} vs ${sw.toFixed(3)}x${sh.toFixed(3)}`);
  }
});

test('portraits: portraitCanvas renders once per (id, size, mood) and reuses the canvas', () => {
  // A minimal document stand-in: createElement('canvas') returns an object
  // with a recording context.
  const made = [];
  globalThis.document = { createElement: () => { const ctx = recordingCtx(); const c = { width: 0, height: 0, ctx, getContext: () => ctx }; made.push(c); return c; } };
  try {
    const a = portraitCanvas('boris', 32, 'ok');
    const b = portraitCanvas('boris', 32, 'ok');
    assert.equal(a, b, 'the same canvas is reused');
    assert.equal(made.length, 1);
    assert.equal(a.width, 32);
    const c = portraitCanvas('boris', 32, 'busy');
    assert.notEqual(a, c, 'another mood is another canvas');
    assert.equal(made.length, 2);
    assert.ok(a.ctx.fills.length > 0, 'the canvas was drawn into');
  } finally { delete globalThis.document; }
});
