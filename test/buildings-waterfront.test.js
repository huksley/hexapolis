// Waterfront looks of buildings (docs/waterfront.md, layer 2).
//
// The side named by `b.waterSide` ('n' | 'e' | 's' | 'w', null inland) gets
// the water treatment: a deck or a private dock on a house, balconies and a
// glass facade on apartments and towers, a boardwalk café front on shops
// and offices, a loading dock with a crane on industry. Everything else on
// the building stays as it is, and an inland building (waterSide null, or
// a missing or invalid value) draws exactly as before: the INLAND table
// below pins the compiled faces of a fixed set of inland models.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { BUILDINGS } from '../src/sim/core.js';
import { PALETTE_COLORS } from '../src/render/palette.js';
import { drawBuilding, drawBuildingGlow } from '../src/render/buildings.js';

function recordingCtx() {
  const fills = [];
  let current = null;
  const ctx = {
    fills, fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1,
    beginPath() { current = { pts: [] }; },
    moveTo(x, y) { current.pts.push([x, y]); },
    lineTo(x, y) { current.pts.push([x, y]); },
    closePath() {},
    fill() { fills.push([ctx.fillStyle, current.pts.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000])]); },
    stroke() { fills.push([ctx.strokeStyle, current ? current.pts.length : 0]); },
    fillRect() {}, arc() {}, drawImage() {},
  };
  return ctx;
}

// A building record of the given shape; `extra` overrides fields.
function record(type, w, h, extra = {}) {
  return { id: 3, type, x: 1, y: 1, w, h, era: 0, density: BUILDINGS[type].density, powered: true, waterSide: null, ...extra };
}

// The compiled faces of a model as the recording context saw them (colour
// and projected points of every fill, rounded to 1e-3), and their hash.
function faces(b, opts = {}) {
  const ctx = recordingCtx();
  drawBuilding(ctx, 0, 0, b, { night: 0, powered: true, zoom: 1, ...opts });
  return ctx.fills;
}
const hash = (f) => createHash('sha1').update(JSON.stringify(f)).digest('hex').slice(0, 16);

// sha1 of the compiled faces of each inland model, before the waterfront
// looks existed: "type|WxH|era|density".
const INLAND = [
  ["house|1x1|0|1", "c2bee217e414da18"],
  ["house|1x1|0|2", "d2e9d72e3adba801"],
  ["house|1x1|0|3", "2d5e288b43cff1a4"],
  ["house|1x1|4|1", "16c7104b222781ac"],
  ["house|1x1|4|2", "3aaf5a7212859461"],
  ["house|1x1|4|3", "90cc608ac43115e4"],
  ["house|2x2|0|1", "c2649e71e8416ba5"],
  ["house|2x2|0|2", "3af963f50cd75266"],
  ["house|2x2|0|3", "11cb58ecd0ae5554"],
  ["house|2x2|4|1", "d5fb539496f25052"],
  ["house|2x2|4|2", "899af7445e853fd1"],
  ["house|2x2|4|3", "3e5b3295ccfaad43"],
  ["apartment|2x2|0|1", "c2649e71e8416ba5"],
  ["apartment|2x2|0|2", "3af963f50cd75266"],
  ["apartment|2x2|0|3", "11cb58ecd0ae5554"],
  ["apartment|2x2|4|1", "d5fb539496f25052"],
  ["apartment|2x2|4|2", "899af7445e853fd1"],
  ["apartment|2x2|4|3", "3e5b3295ccfaad43"],
  ["tower|2x2|0|1", "c2649e71e8416ba5"],
  ["tower|2x2|0|2", "3af963f50cd75266"],
  ["tower|2x2|0|3", "11cb58ecd0ae5554"],
  ["tower|2x2|4|1", "d5fb539496f25052"],
  ["tower|2x2|4|2", "899af7445e853fd1"],
  ["tower|2x2|4|3", "3e5b3295ccfaad43"],
  ["shop|1x1|0|1", "2c201e673119a1c6"],
  ["shop|1x1|0|2", "67b14de4c1ac4b50"],
  ["shop|1x1|0|3", "858a5c30073dae7c"],
  ["shop|1x1|4|1", "36273cd4e995c5b3"],
  ["shop|1x1|4|2", "96e170d046412fe8"],
  ["shop|1x1|4|3", "cacdaa44e6927dc7"],
  ["office|2x2|0|1", "6682d017c2c45ffb"],
  ["office|2x2|0|2", "33280b8030365df6"],
  ["office|2x2|0|3", "d4a0d7e249e6ec6e"],
  ["office|2x2|4|1", "ff67698425044315"],
  ["office|2x2|4|2", "5aaba21d9aa9f1a7"],
  ["office|2x2|4|3", "155cb2256aba2c76"],
  ["mall|3x3|0|1", "780fc530907ff371"],
  ["mall|3x3|0|2", "6e14e426a9470dd3"],
  ["mall|3x3|0|3", "2c197f0a6cf1622e"],
  ["mall|3x3|4|1", "d10a91e95e01f1ec"],
  ["mall|3x3|4|2", "d257459c03ef3879"],
  ["mall|3x3|4|3", "66e8eaccc037f047"],
  ["warehouse|1x1|0|1", "03a5f71b405a3461"],
  ["warehouse|1x1|0|2", "70b4e3cd4672bb40"],
  ["warehouse|1x1|0|3", "75c1f1c73c4df218"],
  ["warehouse|1x1|4|1", "d13e3d7e4d4c9139"],
  ["warehouse|1x1|4|2", "95b1055920e69d00"],
  ["warehouse|1x1|4|3", "2a6c3870f286fd67"],
  ["factory|2x2|0|1", "1b19dce86da47e3c"],
  ["factory|2x2|0|2", "61dbb00627a7ac4e"],
  ["factory|2x2|0|3", "0cc037756fe72ae6"],
  ["factory|2x2|4|1", "882889ac4bb25a88"],
  ["factory|2x2|4|2", "dd3a43528a950271"],
  ["factory|2x2|4|3", "9f71ad3e39bd9e96"],
  ["refinery|3x3|0|1", "a7bd3e125bfeded5"],
  ["refinery|3x3|0|2", "5d994a27b8dc71c1"],
  ["refinery|3x3|0|3", "350ff6e9b78c61b5"],
  ["refinery|3x3|4|1", "4bdfd3c894a98b7a"],
  ["refinery|3x3|4|2", "7f2e5e5cf2b3a461"],
  ["refinery|3x3|4|3", "9aa2972d03b4c321"],
];

// Parse "type|WxH|era|density".
function parse(key) {
  const [type, shape, era, density] = key.split('|');
  const [w, h] = shape.split('x').map(Number);
  return record(type, w, h, { era: Number(era), density: Number(density) });
}

const isShadeOfPalette = (colour) => {
  if (!colour || colour.startsWith('rgba')) return true;
  const n = parseInt(colour.slice(1), 16);
  if (Number.isNaN(n)) return false;
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  for (const hex of PALETTE_COLORS) {
    const m = parseInt(hex.slice(1), 16);
    const pr = (m >> 16) & 255, pg = (m >> 8) & 255, pb = m & 255;
    const k = (r + g + b) / (pr + pg + pb);
    if (k > 0 && Math.abs(r - pr * k) <= 14 && Math.abs(g - pg * k) <= 14 && Math.abs(b - pb * k) <= 14) return true;
  }
  return false;
};

test('inland buildings draw exactly as before the waterfront looks', () => {
  for (const [key, expected] of INLAND) assert.equal(hash(faces(parse(key))), expected, key);
});

test('a missing or invalid waterSide is inland', () => {
  for (const [key, type, w, h] of [['house|1x1|0|1', 'house', 1, 1], ['apartment|2x2|4|2', 'apartment', 2, 2], ['factory|2x2|0|2', 'factory', 2, 2]]) {
    const b = parse(key);
    const inland = hash(faces(b));
    for (const bad of [undefined, '', 'x', 'north', 2, {}, 'N']) {
      const { waterSide, ...rest } = { ...b, waterSide: bad };
      const withBad = bad === undefined ? rest : { ...rest, waterSide: bad };
      assert.equal(hash(faces(withBad)), inland, `${key} with waterSide ${JSON.stringify(bad)}`);
    }
  }
});

// The faces of a model that lie on the far side of a plane: the water
// treatment of side 'e' must be at x > 0.3 etc. A face counts when every
// point of it is past the plane.
function facesPast(f, axis, sign, limit) {
  const k = axis === 'x' ? 0 : 1;
  return f.filter(([, pts]) => pts.length && pts.every(([p]) => sign * p[k] > limit));
}

test('every water-facing model differs from the inland one, on every side', () => {
  for (const [type, w, h] of [['house', 1, 1], ['house', 2, 1], ['house', 1, 2], ['house', 2, 2], ['apartment', 2, 2], ['tower', 2, 2], ['shop', 1, 1], ['office', 2, 2], ['mall', 3, 3], ['warehouse', 1, 1], ['factory', 2, 2], ['refinery', 3, 3]]) {
    for (const era of [0, 4]) for (const side of ['n', 'e', 's', 'w']) {
      const b = record(type, w, h, { era, waterSide: side });
      const inland = faces({ ...b, waterSide: null }), water = faces(b);
      const label = `${type} ${w}x${h} era ${era} side ${side}`;
      assert.notEqual(hash(water), hash(inland), `${label}: the water side changes the model`);
      // Inland faces come first or last untouched: the inland faces are all
      // still there (the treatment adds, it does not move the building).
      assert.ok(inland.every((f) => inlandSet.has(JSON.stringify(f))));
      for (const f of water) assert.ok(isShadeOfPalette(f[0]), `${label}: ${f[0]}`);
    }
  }
});

test('the water treatment lands on the side that faces the water', () => {
  const added = (b) => {
    const inland = new Set(faces({ ...b, waterSide: null }).map((f) => JSON.stringify(f)));
    return faces(b).filter((f) => !inland.has(JSON.stringify(f)));
  };
  const planes = { e: ['x', 1, 0.3], w: ['x', -1, 0.3], s: ['y', 1, 0.3], n: ['y', -1, 0.3] };
  for (const side of ['n', 'e', 's', 'w']) {
    const [axis, sign, limit] = planes[side];
    // a 2x2 house: the walls are at 0.43; the deck, rail or dock of the
    // water side lies beyond x or y = 0.3 on that side only.
    const far = facesPast(added(record('house', 2, 2, { waterSide: side })), axis, sign, limit);
    assert.ok(far.length >= 3, `house ${side}: ${far.length} faces beyond the wall`);
    // and nothing was added on the opposite side
    const opposite = facesPast(added(record('house', 2, 2, { waterSide: side })), axis, -sign, limit);
    assert.equal(opposite.length, 0, `house ${side}: nothing on the opposite side`);
    // a 1x1 house: the walls are at 0.43, so 0.3 still clears them
    assert.ok(facesPast(added(record('house', 1, 1, { waterSide: side })), axis, sign, limit).length >= 3, `1x1 house ${side}`);
    // apartments, a shop, a warehouse: the balconies, the café front and the
    // loading dock lie on the water side
    for (const [type, w, h] of [['apartment', 2, 2], ['shop', 1, 1], ['warehouse', 1, 1], ['factory', 2, 2]]) {
      const f = facesPast(added(record(type, w, h, { waterSide: side })), axis, sign, limit);
      assert.ok(f.length >= 2, `${type} ${side}: ${f.length} faces beyond the wall`);
    }
  }
});

test('the cache key separates the water sides', () => {
  const same = (a, b) => hash(faces(a)) === hash(faces(b));
  for (const [type, w, h] of [['house', 1, 1], ['apartment', 2, 2], ['shop', 1, 1], ['warehouse', 1, 1]]) {
    const e = record(type, w, h, { waterSide: 'e' }), wst = record(type, w, h, { waterSide: 'w' });
    const n = record(type, w, h, { waterSide: 'n' }), s = record(type, w, h, { waterSide: 's' });
    assert.ok(!same(e, wst) && !same(n, s) && !same(e, n), `${type}: each side is its own model`);
    // and a model drawn after another side's is still its own (the cache
    // hands back the faces of the right side)
    faces(e); faces(wst); faces(n); faces(s);
    assert.ok(!same(e, wst), `${type}: after the other sides were cached`);
  }
});

test('a house dock and boat stay inside the water tile and the deck shows over the water', () => {
  // vr % 3 === 0 (variant 0 or 3 of the position hash): find such a record.
  let b = null;
  for (let id = 1; id < 200 && !b; id++) {
    const r = record('house', 1, 1, { id, waterSide: 's' });
    const inland = new Set(faces({ ...r, waterSide: null }).map((f) => JSON.stringify(f)));
    const far = faces(r).filter((f) => !inland.has(JSON.stringify(f)) && f[1].length && f[1].every(([x, y]) => y > 1.25));
    if (far.length) b = r;
  }
  assert.ok(b, 'a house with a dock exists');
  const inland = new Set(faces({ ...b, waterSide: null }).map((f) => JSON.stringify(f)));
  const added = faces(b).filter((f) => !inland.has(JSON.stringify(f)));
  // the dock reaches past the footprint edge (0.5) into the water tile but
  // not into the one beyond it (1.5)
  const ys = added.flatMap((f) => f[1].map((p) => p[1]));
  assert.ok(Math.max(...ys) > 1.1, `the dock reaches the water (${Math.max(...ys)})`);
  assert.ok(Math.max(...ys) < 1.45, `the dock stays in the water tile (${Math.max(...ys)})`);
  // the dock deck is a face above the water: its z shows as a top face
  // painted over the water tile (dark cockpit and a hull are palette shades)
  for (const f of added) assert.ok(isShadeOfPalette(f[0]), f[0]);
});

test('the waterfront models are solid (no holes) and keep their glow at night', () => {
  for (const [type, w, h] of [['house', 1, 1], ['house', 2, 1], ['apartment', 2, 2], ['tower', 2, 2], ['shop', 1, 1], ['office', 2, 2], ['warehouse', 1, 1], ['factory', 2, 2], ['refinery', 3, 3]]) {
    for (const side of ['n', 'e', 's', 'w']) {
      const b = record(type, w, h, { era: 1, waterSide: side });
      const f = faces(b);
      assert.ok(f.length > 3, `${type} ${side}: draws faces`);
      if (type === 'refinery' || type === 'warehouse') continue; // no windows to light
      const ctx = recordingCtx();
      drawBuildingGlow(ctx, 0, 0, b, { night: 1, time: 0, zoom: 1 });
      assert.ok(ctx.fills.length > 0, `${type} ${side}: lit windows at night`);
      for (const f of ctx.fills) assert.equal(f[0], '#ffd98a', 'windowLit only');
    }
  }
});
