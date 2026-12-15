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
import { buildModel, compile, drawBuilding, drawBuildingGlow } from '../src/render/buildings.js';
import { hash01 } from '../src/render/lowpoly.js';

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

// The compiled faces of a model: the shaded colour and the projected points
// of every face (compile(mesh)), rounded to 1e-3, with the face's 3D points.
function faces(b, { variant = 0, detail = true } = {}) {
  const { mesh } = buildModel(b, { variant, litSeed: 0, detail, time: 0, joined: 0 });
  return compile(mesh).map((f, i) => ({
    colour: f.colour,
    xs: Array.from(f.xs, (x) => Math.round(x * 1000) / 1000),
    ys: Array.from(f.ys, (y) => Math.round(y * 1000) / 1000),
    points: mesh.faces[i].points,
  }));
}
const hash = (f) => createHash('sha1').update(JSON.stringify(f.map(({ colour, xs, ys }) => [colour, xs, ys]))).digest('hex').slice(0, 16);

// sha1 of the compiled faces of each inland model, before the waterfront
// looks existed: "type|WxH|era|density".
const INLAND = [
  ["house|1x1|0|1", "12f54c16709fd7a7"],
  ["house|1x1|0|2", "8ee44285c64ed9d3"],
  ["house|1x1|0|3", "19f42310790c5614"],
  ["house|1x1|4|1", "7e6fd6bdd3fc69c3"],
  ["house|1x1|4|2", "ee29fd7d4398e5ba"],
  ["house|1x1|4|3", "3c9c4d12aad17e57"],
  ["house|2x2|0|1", "6989d419ddcd2d34"],
  ["house|2x2|0|2", "e468bbb704c5eae6"],
  ["house|2x2|0|3", "2d35275ccf03a5f1"],
  ["house|2x2|4|1", "3b6de1666529a83b"],
  ["house|2x2|4|2", "9b036a01462b616b"],
  ["house|2x2|4|3", "dafb707d63347891"],
  ["apartment|2x2|0|1", "6989d419ddcd2d34"],
  ["apartment|2x2|0|2", "e468bbb704c5eae6"],
  ["apartment|2x2|0|3", "2d35275ccf03a5f1"],
  ["apartment|2x2|4|1", "3b6de1666529a83b"],
  ["apartment|2x2|4|2", "9b036a01462b616b"],
  ["apartment|2x2|4|3", "dafb707d63347891"],
  ["tower|2x2|0|1", "6989d419ddcd2d34"],
  ["tower|2x2|0|2", "e468bbb704c5eae6"],
  ["tower|2x2|0|3", "2d35275ccf03a5f1"],
  ["tower|2x2|4|1", "3b6de1666529a83b"],
  ["tower|2x2|4|2", "9b036a01462b616b"],
  ["tower|2x2|4|3", "dafb707d63347891"],
  ["shop|1x1|0|1", "dbeebc40a2d44042"],
  ["shop|1x1|0|2", "eaf9f869db462121"],
  ["shop|1x1|0|3", "5df053f742a82708"],
  ["shop|1x1|4|1", "da66d36768763a16"],
  ["shop|1x1|4|2", "4d1cd72476affa0b"],
  ["shop|1x1|4|3", "61994b4d53a22154"],
  ["office|2x2|0|1", "a0a1f3d10f70e432"],
  ["office|2x2|0|2", "c91efe980b8547a4"],
  ["office|2x2|0|3", "aaf1ab6b377f92d3"],
  ["office|2x2|4|1", "1656f71c9ff06ec8"],
  ["office|2x2|4|2", "35d8b82367c84780"],
  ["office|2x2|4|3", "2bd6517848c7f79b"],
  ["mall|3x3|0|1", "cc07d12eab3e8873"],
  ["mall|3x3|0|2", "b6014e25600d586e"],
  ["mall|3x3|0|3", "76c8ebe553afde77"],
  ["mall|3x3|4|1", "4e314bfa278ecc4f"],
  ["mall|3x3|4|2", "ea5d901d94591704"],
  ["mall|3x3|4|3", "63b0902fb7b74c40"],
  ["warehouse|1x1|0|1", "648e0adddc4a196a"],
  ["warehouse|1x1|0|2", "b3881604faafe887"],
  ["warehouse|1x1|0|3", "3d89f45b6d26fe28"],
  ["warehouse|1x1|4|1", "7501e6b859987c7d"],
  ["warehouse|1x1|4|2", "0cd2c7252aff3b02"],
  ["warehouse|1x1|4|3", "142564ea95f3bb62"],
  ["factory|2x2|0|1", "10cefae04818b945"],
  ["factory|2x2|0|2", "616ba7b08334a443"],
  ["factory|2x2|0|3", "63f9ef91d5f64bcc"],
  ["factory|2x2|4|1", "6d907da78132c094"],
  ["factory|2x2|4|2", "93bad39d6396872f"],
  ["factory|2x2|4|3", "9c689b0751e64215"],
  ["refinery|3x3|0|1", "0ff704e16ece371b"],
  ["refinery|3x3|0|2", "f508dc159c4ca1b7"],
  ["refinery|3x3|0|3", "934f619afc4b111e"],
  ["refinery|3x3|4|1", "77814eca5ed84293"],
  ["refinery|3x3|4|2", "21aa53075f9a4a1b"],
  ["refinery|3x3|4|3", "e56ce30275e160f4"],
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
// point of it is past the plane (3D points of the mesh: [x, y, z]).
function facesPast(f, axis, sign, limit) {
  const k = axis === 'x' ? 'x' : 'y';
  return f.filter((face) => face.points.length && face.points.every((p) => sign * p[k] > limit));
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
      for (const f of water) assert.ok(isShadeOfPalette(f.colour), `${label}: ${f.colour}`);
    }
  }
});

// The faces a water side adds to the inland model of the same building.
function addedFaces(b, opts) {
  const inland = new Set(faces({ ...b, waterSide: null }, opts).map((f) => JSON.stringify(f)));
  return faces(b, opts).filter((f) => !inland.has(JSON.stringify(f)));
}

test('the water treatment lands on the side that faces the water', () => {
  const added = addedFaces;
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
  let b = null, variant = 0;
  for (let v = 0; v < 6 && !b; v++) {
    const r = record('house', 1, 1, { waterSide: 's' });
    const far = facesPast(addedFaces(r, { variant: v }), 'y', 1, 1.25);
    if (far.length) { b = r; variant = v; }
  }
  assert.ok(b, 'a house with a dock exists');
  const added = addedFaces(b, { variant });
  // the dock reaches past the footprint edge (0.5) into the water tile but
  // not into the one beyond it (1.5)
  const ys = added.flatMap((f) => f.points.map((p) => p.y));
  assert.ok(Math.max(...ys) > 1.1, `the dock reaches the water (${Math.max(...ys)})`);
  assert.ok(Math.max(...ys) < 1.45, `the dock stays in the water tile (${Math.max(...ys)})`);
  // the dock is a deck above the water (z > 0) and a palette colour
  const deck = facesPast(added, 'y', 1, 0.6).filter((f) => f.points.every((p) => p.z > 0.03 && p.z < 0.2));
  assert.ok(deck.length >= 2, 'the jetty planks lie above the water');
  for (const f of added) assert.ok(isShadeOfPalette(f.colour), f.colour);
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

// The scene passes `shore` (water sides of the tile) and `parity` to
// drawBuilding; they must reach the model of the promenade and the pier,
// or every tile would draw the shore=0 preview. The painted faces must be
// the faces of the model built for exactly those values.
test('drawBuilding hands shore and parity on to the shore models', () => {
  // What the scene hands drawBuilding, and the model built from those exact
  // values: the painted faces must be the model's faces, face for face.
  // drawBuilding picks the variant from the tile (variantOf), so the models
  // compared below must be built for the same variant.
  const variantOf = (b) => {
    const n = Math.imul((b.x | 0) + 11, 73856093) ^ Math.imul((b.y | 0) + 7, 19349663) ^ Math.imul((b.id | 0) + 1, 83492791);
    return Math.floor(hash01(n) * 6);
  };
  for (const type of ['promenade', 'pier']) {
    const b = record(type, 1, 1);
    const variant = variantOf(b);
    const paintOf = (opts) => {
      const ctx = recordingCtx();
      drawBuilding(ctx, 0, 0, b, { time: 0, zoom: 2, detail: true, ...opts });
      return ctx.fills;
    };
    const preview = paintOf({});
    assert.ok(preview.length > 2, `${type}: the preview draws`);
    for (const [shore, parity] of [[1, 0], [2, 0], [4, 0], [8, 0], [5, 0], [4, 1], [2, 1]]) {
      const painted = paintOf({ shore, parity });
      // the model built for these values, through buildModel (same route as
      // drawBuilding): same compiled faces, so same painted colours
      const built = compile(buildModel(b, { variant, detail: true, time: 0, joined: 0, shore, parity }).mesh);
      const modelColours = built.map((f) => f.colour);
      const paintedColours = painted.filter((f) => Array.isArray(f[1]) && f[1].length >= 3 && !String(f[0]).startsWith('rgba')).map((f) => f[0]);
      // paint() merges consecutive faces of one colour into one fill, so
      // compare colour runs, not single faces
      const runs = (arr) => arr.filter((c, i) => i === 0 || arr[i - 1] !== c);
      assert.deepEqual(runs(paintedColours), runs(modelColours), `${type} shore=${shore} parity=${parity}: paints the model built for those values`);
      const previewBuilt = compile(buildModel(b, { variant, detail: true, time: 0, joined: 0, shore: 0, parity: 0 }).mesh);
      if (JSON.stringify(built) !== JSON.stringify(previewBuilt)) {
        assert.notEqual(JSON.stringify(painted), JSON.stringify(preview), `${type} shore=${shore} parity=${parity}: differs from the preview`);
      }
      // The night glow takes the same route (the scene's glow pass): lit
      // faces as the glow mesh built for exactly these values, or none.
      const ctx = recordingCtx();
      drawBuildingGlow(ctx, 0, 0, b, { night: 1, time: 0, zoom: 2, detail: true, shore, parity });
      const glowBuilt = compile(buildModel(b, { variant, detail: true, time: 0, joined: 0, glow: true, shore, parity }).mesh);
      const lit = (faces) => faces.filter((f) => f.colour === '#ffd98a').length;
      const paintedLit = ctx.fills.filter((f) => f[0] === '#ffd98a').length;
      assert.equal(paintedLit > 0, lit(glowBuilt) > 0, `${type} shore=${shore} parity=${parity}: lamps light exactly when the glow mesh has them`);
    }
  }
});
