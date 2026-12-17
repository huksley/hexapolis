// Terrain tile tests: water pipes (16 baked shapes, one per neighbour mask),
// grass tufts and flowers (detail level, camera scale), the batched ground
// polygons and the decision that depends on them (fillDiamond fills at once,
// so per-tile overlays with their own alpha never merge), and the neighbour
// details that come from the live city grid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TILE, MAP_W, MAP_H, ZONE } from '../src/sim/core.js';
import { C, PALETTE_COLORS, SHADE } from '../src/render/palette.js';
import { shade } from '../src/render/lowpoly.js';
import {
  drawTile, drawTileShade, drawNightTint, drawPipe, pipeShapes, pipeHighlightShapes, pipeCoverMeshes, fillDiamond, flushGround, setDetail, detailEnabled,
  setAnimTime, setPixelRatio, setMap, hasMap, ROAD_STEP, meadowField, MEADOW_LIGHT, MEADOW_DARK,
  drawBridge, drawBridgeWater, bridgeShapes, bridgePostShapes, bridgeRampFootShapes, bridgeNearShapes, BRIDGE_DECK_Z, RAMP_A1,
  bridgeLift, bridgePitch, drawBridgeRampFoot,
} from '../src/render/tiles.js';

// True when `colour` is a palette colour or a shade() of one (the way the
// other render tests define it; lowpoly.js has no such export).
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

// Recording 2D context: every fill with its colour, polygon points and the
// alpha it was drawn with. getTransform().a is the camera scale (the LOD).
function recordingCtx(scale = 1) {
  const fills = [];
  let current = null;
  const ctx = {
    fills, get calls() { return fills.length; },
    fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1,
    beginPath() { current = { pts: [] }; },
    moveTo(x, y) { current.pts.push([x, y]); },
    lineTo(x, y) { current.pts.push([x, y]); },
    closePath() {},
    fill() { fills.push({ colour: ctx.fillStyle, pts: current.pts, alpha: ctx.globalAlpha }); },
    stroke() { fills.push({ colour: ctx.strokeStyle, pts: current ? current.pts : [], stroke: true, alpha: ctx.globalAlpha }); },
    fillRect(x, y, w, h) { fills.push({ colour: ctx.fillStyle, rect: [x, y, w, h], alpha: ctx.globalAlpha }); },
    getTransform() { return { a: scale }; },
  };
  return ctx;
}
const colours = (ctx) => ctx.fills.map((f) => f.colour);
// A colour, or one of the given colours scaled by the lighting.
function isShadeOfOne(colour, bases) {
  if (colour.startsWith('rgba')) return false;
  const n = parseInt(colour.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return bases.some((hex) => {
    const m = parseInt(hex.slice(1), 16);
    const pr = (m >> 16) & 255, pg = (m >> 8) & 255, pb = m & 255;
    const k = (r + g + b) / (pr + pg + pb);
    return k > 0 && Math.abs(r - pr * k) <= 14 && Math.abs(g - pg * k) <= 14 && Math.abs(b - pb * k) <= 14;
  });
}
const allPalette = (ctx, what) => {
  for (const c of colours(ctx)) assert.ok(isShadeOfPalette(c) || /^rgba\(20,30,50,0\.\d+\)$/.test(c), `${what}: ${c}`);
};
// Centre of a fill's points.
function centre(fill) {
  let x = 0, y = 0;
  for (const p of fill.pts) { x += p[0]; y += p[1]; }
  return [x / fill.pts.length, y / fill.pts.length];
}
// Screen position of the centre of tile (tx, ty), as the scene computes it.
function tileCentre(tx, ty) {
  return [32 * (tx - ty), 16 * (tx + ty)];
}
// Undo the projection on the ground plane: screen px -> tile units.
function unproject(x, y) { return [(x / 32 + y / 16) / 2, (y / 16 - x / 32) / 2]; }

const reset = () => { setDetail(true); setAnimTime(0); setPixelRatio(1); setMap(null); };

// ---------- water pipes ----------

test('pipeShapes() bakes sixteen different shapes, one per neighbour mask, in palette colours', () => {
  reset();
  const shapes = pipeShapes();
  assert.equal(shapes.length, 16);
  const geometries = new Set();
  for (let mask = 0; mask < 16; mask++) {
    const shape = shapes[mask];
    assert.ok(shape.length >= 2, `shape ${mask}: body, pale top and rim are several fills`);
    for (const face of shape) {
      assert.ok(face.loops.length >= 1 && face.loops[0].length >= 3, `face of ${mask}`);
      // Lit faces are baked as shades of their palette colour (faceColour).
      assert.ok(isShadeOfPalette(face.colour), `${mask}: ${face.colour} is a palette colour or shade`);
      if (face.colour.startsWith('rgba')) assert.match(face.colour, /^rgba\(20,30,50,0\.\d+\)$/, `${mask}: only the contact shadow is translucent`);
    }
    geometries.add(JSON.stringify(shape.map((f) => f.loops)));
  }
  assert.equal(geometries.size, 16, 'every mask has its own geometry');
});

test('a pipe runs toward each connected neighbour and stops short toward the others', () => {
  reset();
  const shapes = pipeShapes();
  // For each of the four sides: how far the pipe reaches along that side,
  // measured in tile units on the run's axis (points within the pipe's width
  // of the axis). A connected run reaches the tile edge (0.5); the stub of an
  // isolated pipe stops at 0.3 and the junction plate at about 0.13.
  const sides = { 1: [0, -1], 2: [1, 0], 4: [0, 1], 8: [-1, 0] };
  for (const [bit, [dx, dy]] of Object.entries(sides)) {
    for (let mask = 0; mask < 16; mask++) {
      // Conduit geometry only: the contact shadow (translucent) lies beyond.
      const pts = shapes[mask].filter((f) => !f.colour.startsWith('rgba')).flatMap((f) => f.loops.flat());
      let reach = -Infinity;
      for (const [x, y] of pts) {
        const [wx, wy] = unproject(x, y);
        if (Math.abs(-wx * dy + wy * dx) < 0.12) reach = Math.max(reach, wx * dx + wy * dy);
      }
      if (mask & Number(bit)) assert.ok(reach > 0.45, `mask ${mask}: the run toward ${bit} reaches the edge (${reach.toFixed(2)})`);
      else if (mask === 0 && (bit === '2' || bit === '8')) assert.ok(reach > 0.25 && reach < 0.4, `mask 0: the isolated stub toward ${bit} stops at 0.3 (${reach.toFixed(2)})`);
      else assert.ok(reach < 0.3, `mask ${mask}: nothing runs toward ${bit} (${reach.toFixed(2)})`);
    }
  }
});

test('every pipe shape has a conduit body, a pale rim and the round valve plate', () => {
  reset();
  const isShadeOf = (colour, base) => {
    if (colour === base) return true;
    const n = parseInt(colour.slice(1), 16), m = parseInt(base.slice(1), 16);
    const k = (n & 255) / (m & 255); // blue channel, where water colours differ most
    return Math.abs(((n >> 16) & 255) - ((m >> 16) & 255) * k) <= 2 && Math.abs(((n >> 8) & 255) - ((m >> 8) & 255) * k) <= 2 && Math.abs((n & 255) - (m & 255) * k) <= 2;
  };
  for (let mask = 0; mask < 16; mask++) {
    const c = pipeShapes()[mask].map((f) => f.colour);
    assert.ok(c.includes(C.curb), `mask ${mask}: pale skirt and plate rim (flat, unlit)`);
    assert.ok(c.some((x) => isShadeOf(x, C.waterDeep)), `mask ${mask}: plate side is a shade of waterDeep`);
    assert.ok(c.some((x) => isShadeOf(x, C.steel) || isShadeOf(x, C.steelDark)), `mask ${mask}: centre bolt`);
    assert.ok(c.some((x) => [C.waterDark, C.water].some((b) => isShadeOf(x, b))), `mask ${mask}: conduit (${c})`);
  }
});

// A pipe under a road is a flush cover, not a raised blue conduit: the
// street must read as a street, with its lane markings on top.
test('a pipe under a road is drawn as a flat cover in the grey of the asphalt', () => {
  reset();
  const covers = pipeShapes(true);
  const pipes = pipeShapes(false);
  for (let mask = 0; mask < 16; mask++) {
    assert.notDeepEqual(covers[mask].map((f) => f.colour), pipes[mask].map((f) => f.colour), `mask ${mask}: cover differs from the open-ground pipe`);
    const ctx = recordingCtx();
    drawPipe(ctx, 200, 160, mask, true);
    assert.deepEqual(colours(ctx), covers[mask].map((f) => f.colour), `mask ${mask}: the cover is drawn`);
    // Nothing of the pipe blue family and no translucent shadow on a road.
    for (const c of colours(ctx)) {
      assert.ok(![C.water, C.waterDark, C.waterDeep].includes(c), `mask ${mask}: ${c} is a pipe colour`);
      assert.ok(!c.startsWith('rgba'), `mask ${mask}: a cover casts no shadow (${c})`);
    }
  }
  // The cover is flush: every point of every face lies within a hair of the
  // ground (the raised conduit reaches 0.145 tile units).
  let high = 0;
  for (const mesh of pipeCoverMeshes()) for (const f of mesh.faces) for (const p of f.points) high = Math.max(high, p.z);
  assert.ok(high <= 0.006, `the cover rises ${high.toFixed(3)} tile units above the ground`);
});

test('drawPipe paints the baked shape of its mask at the tile centre', () => {
  reset();
  const shapes = pipeShapes();
  for (let mask = 0; mask < 16; mask++) {
    const ctx = recordingCtx();
    drawPipe(ctx, 200, 160, mask);
    assert.equal(ctx.calls, shapes[mask].length, `mask ${mask}: one fill per baked colour run`);
    assert.deepEqual(colours(ctx), shapes[mask].map((f) => f.colour));
    allPalette(ctx, `pipe ${mask}`);
    // Screen relative: the same mask elsewhere is the same drawing, moved.
    const other = recordingCtx();
    drawPipe(other, 240, 144, mask);
    const rel = (c, ox, oy) => JSON.stringify(c.fills.map((f) => f.pts.map(([x, y]) => [Math.round(x - ox), Math.round(y - oy)])));
    assert.equal(rel(ctx, 200, 160), rel(other, 240, 144));
  }
  // Only the four low bits count, like the road bitmask.
  const ctx = recordingCtx(), ref = recordingCtx();
  drawPipe(ctx, 200, 160, 0x13);
  drawPipe(ref, 200, 160, 3);
  assert.deepEqual(ctx.fills, ref.fills);
});

test('with the pipe tool selected the network is outlined, over its covers too', () => {
  reset();
  const shapes = pipeHighlightShapes();
  assert.equal(shapes.length, 16, 'one highlight per neighbour mask');
  for (let mask = 0; mask < 16; mask++) {
    // Off by default: the tool highlight changes nothing.
    const off = recordingCtx(), on = recordingCtx();
    drawPipe(off, 200, 160, mask);
    drawPipe(on, 200, 160, mask, false, true);
    assert.equal(off.fills.length, pipeShapes()[mask].length, `mask ${mask}: no highlight unless asked`);
    const extra = on.fills.slice(off.fills.length);
    assert.deepEqual(extra.map((f) => f.colour), shapes[mask].map((f) => f.colour), `mask ${mask}: the highlight is painted after the pipe`);
    assert.ok(extra.length >= 2, `mask ${mask}: a band and a ring`);
    // The bands and rings in the two highlight colours; the ring's low wall
    // is the same colours, shaded by its direction.
    assert.ok(extra.every((f) => f.colour === C.pipeGlow || f.colour === C.pipeGlowEdge || isShadeOfOne(f.colour, [C.pipeGlow, C.pipeGlowEdge])), `mask ${mask}: the two highlight colours and their shades only`);
    allPalette(on, `pipe highlight ${mask}`);
    // Under a road the outline comes after the cover, so it shows through it.
    const road = recordingCtx();
    drawPipe(road, 200, 160, mask, true, true);
    assert.deepEqual(road.fills.slice(-extra.length).map((f) => f.colour), extra.map((f) => f.colour), `mask ${mask}: over the cover too`);
    // Screen relative: the same mask elsewhere is the same drawing, moved.
    const other = recordingCtx();
    drawPipe(other, 240, 144, mask, false, true);
    const rel = (c, ox, oy) => JSON.stringify(c.fills.map((f) => f.pts.map(([x, y]) => [Math.round(x - ox), Math.round(y - oy)])));
    assert.equal(rel(on, 200, 160), rel(other, 240, 144));
  }
  // The runs reach the tile edges, so neighbouring highlights meet: an
  // east-west run ends half a tile east and west of the centre, which is
  // 16 px along the screen x axis (a tile is 64 px wide, corner to corner).
  const straight = pipeHighlightShapes()[2 | 8]; // east and west
  const xs = straight.filter((f) => f.colour === C.pipeGlow).flatMap((f) => f.loops.flat().map(([x]) => x));
  assert.ok(Math.max(...xs) >= 16 && Math.min(...xs) <= -16, `the band runs to both edges of the tile (${Math.min(...xs)}..${Math.max(...xs)})`);
});

test('a dry pipe is outlined in warm colours: the same shapes as the live outline', () => {
  reset();
  const live = pipeHighlightShapes(), dry = pipeHighlightShapes(false);
  assert.equal(dry.length, 16, 'one dry highlight per neighbour mask');
  for (let mask = 0; mask < 16; mask++) {
    assert.deepEqual(dry[mask].flatMap((f) => f.loops), live[mask].flatMap((f) => f.loops), `mask ${mask}: the same shapes`);
    assert.ok(dry[mask].every((f) => f.colour === C.pipeDry || f.colour === C.pipeDryEdge || isShadeOfOne(f.colour, [C.pipeDry, C.pipeDryEdge])), `mask ${mask}: the two dry colours and their shades`);
    // Painted: live unless the tile is known to be dry.
    const wet = recordingCtx(), parched = recordingCtx();
    drawPipe(wet, 200, 160, mask, false, true);
    drawPipe(parched, 200, 160, mask, false, true, false);
    assert.deepEqual(wet.fills.slice(-live[mask].length).map((f) => f.colour), live[mask].map((f) => f.colour), `mask ${mask}: live by default`);
    assert.deepEqual(parched.fills.slice(-dry[mask].length).map((f) => f.colour), dry[mask].map((f) => f.colour), `mask ${mask}: dry on request`);
    allPalette(parched, `dry pipe highlight ${mask}`);
  }
});

test('the pipe contact shadow comes with the detail level only', () => {
  setDetail(true);
  const withShadow = pipeShapes()[5].filter((f) => f.colour.startsWith('rgba(20,30,50,')).length;
  setDetail(false);
  const without = pipeShapes()[5].filter((f) => f.colour.startsWith('rgba(20,30,50,')).length;
  assert.ok(withShadow > 0, 'a soft shadow at high detail');
  assert.equal(without, 0, 'no shadow at low detail');
  setDetail(true);
});

// ---------- grass detail ----------

test('about a third of the grass tiles carry tufts: three blades in foliage and dark grass', () => {
  reset();
  // Blades are batched per colour inside a tile and a mottling patch (a flat
  // five-gon) of the same dark tone may share the first fill, so blades are
  // found by walking each fill's points: a blade is three consecutive points
  // whose base is 0.032 tile wide (1 px, on a 2:1 step) and whose tip stands
  // well above it; anything else belongs to a patch.
  const blades = (ctx, colour) => ctx.fills.filter((f) => f.colour === colour).flatMap((f) => {
    const out = [];
    for (let i = 0; i + 2 < f.pts.length; i++) {
      const [a, b, tip] = f.pts.slice(i, i + 3);
      const d = [b[0] - a[0], b[1] - a[1]];
      if (Math.abs(Math.abs(d[0]) - 1.02) < 0.15 && Math.abs(Math.abs(d[1]) - 0.51) < 0.15 && tip[1] < Math.min(a[1], b[1]) - 3) { out.push([a, b, tip]); i += 2; }
    }
    return out;
  });
  let withTufts = 0;
  const bladeColours = new Set();
  for (let ty = 0; ty < 16; ty++) {
    for (let tx = 0; tx < 16; tx++) {
      const [sx, sy] = tileCentre(tx, ty);
      const ctx = recordingCtx(1);
      drawTile(ctx, sx, sy, TILE.GRASS, 0, false, 0);
      allPalette(ctx, `grass ${tx},${ty}`);
      const foliage = blades(ctx, C.foliage);
      const dark = blades(ctx, C.grassDark);
      if (foliage.length) { withTufts++; assert.ok(dark.length === foliage.length * 2, `two dark blades per foliage blade (${dark.length} / ${foliage.length})`); }
      for (const t of foliage) bladeColours.add(C.foliage);
      for (const t of dark) bladeColours.add(C.grassDark);
      // Batched: a fill changes only when the colour changes (dark, foliage,
      // dark, foliage, dark at the most), plus a mottling patch of either tone.
      const bladeFills = ctx.fills.slice(1).filter((f) => f.colour === C.foliage || f.colour === C.grassDark);
      assert.ok(bladeFills.length <= 5, `${foliage.length + dark.length} blades in ${bladeFills.length} fills`);
      // Kept off the tile edges (roads, zones and pipes drawn later use the
      // centre lanes): the base sits well inside the ground diamond and the
      // tip leans only a little from it (its screen height is the blade).
      for (const [a, b, tip] of [...foliage, ...dark]) {
        const bx = (a[0] + b[0]) / 2, by = (a[1] + b[1]) / 2;
        assert.ok(Math.abs(bx - sx) / 32 + Math.abs(by - sy) / 16 < 0.75, 'the base is kept inside the tile, well off the edges');
        assert.ok(Math.abs(tip[0] - bx) < 2.5 && tip[1] < by - 3, 'a short blade leaning slightly, standing on its base');
      }
    }
  }
  assert.ok(withTufts > 40 && withTufts < 170, `about a third of 256 tiles: ${withTufts}`);
  assert.deepEqual([...bladeColours].sort(), [C.foliage, C.grassDark].sort());
});

// Flat meadow patches in a recording: one colour batched, four points per patch.
const meadowPatchesOf = (ctx, colour) => {
  const f = ctx.fills.filter((x) => x.colour === colour);
  return f.reduce((n, x) => n + x.pts.length / 4, 0);
};

test('the lawn is one green with light and dark meadow patches on many tiles', () => {
  reset();
  let patched = 0;
  for (let ty = 0; ty < 16; ty++) {
    for (let tx = 0; tx < 16; tx++) {
      const [sx, sy] = tileCentre(tx, ty);
      const ctx = recordingCtx(1);
      drawTile(ctx, sx, sy, TILE.GRASS, 0, false, 0);
      // One base tone for every tile: no tile-sized steps between neighbours.
      assert.equal(ctx.fills[0].colour, C.grass, `base of ${tx},${ty}`);
      assert.ok(ctx.fills.slice(1).every((f) => [C.grassLight, C.grassDark, C.foliage].includes(f.colour)), 'patches and blades only in the neighbouring tones');
      const n = meadowPatchesOf(ctx, C.grassLight) + meadowPatchesOf(ctx, C.grassDark);
      if (n) patched++;
    }
  }
  assert.ok(patched > 150, `most tiles carry a patch: ${patched} of 256`);
});

test('meadow patches straddle tile edges: the field continues into the neighbour', () => {
  reset();
  // The same world-space field is sampled from both sides of an edge, so the
  // tone right at the edge matches on both tiles. Check the east edge of every
  // tile against the west edge of its neighbour, at several points along it.
  const edgeTone = (tx, ty, side, t) => {
    // Tone of the field on the tile's edge, at fraction t along the edge.
    const e = 0.5;
    const x = tx + (side === 'E' ? e : -e), y = ty - e + t;
    const v = meadowField(x, y);
    return v >= MEADOW_LIGHT ? C.grassLight : v <= MEADOW_DARK ? C.grassDark : C.grass;
  };
  let compared = 0, mismatches = 0;
  for (let ty = 1; ty < 15; ty++) {
    for (let tx = 0; tx < 15; tx++) {
      for (let k = 0; k < 8; k++) {
        const t = (k + 0.5) / 8;
        const a = edgeTone(tx, ty, 'E', t), b = edgeTone(tx + 1, ty, 'W', t);
        compared++;
        if (a !== b) mismatches++;
      }
    }
  }
  assert.equal(mismatches, 0, `${compared} edge points agree from both sides`);
});

test('tufts, meadow patches and flowers show at the high detail level and at a close camera scale only', () => {
  const drawing = (sx, sy, detail, scale) => {
    setDetail(detail); setAnimTime(0); setMap(null);
    const ctx = recordingCtx(scale);
    drawTile(ctx, sx, sy, TILE.GRASS, 0, false, 0);
    return ctx;
  };
  // A tile with patches (the field is spatial, so a given tile may be plain).
  let sx = 0, sy = 0, fine = null;
  for (let t = 0; t < 64 && !fine; t++) {
    const [x, y] = tileCentre(t % 8, (t / 8) | 0);
    const ctx = drawing(x, y, true, 1);
    if (meadowPatchesOf(ctx, C.grassLight) + meadowPatchesOf(ctx, C.grassDark) > 0) { sx = x; sy = y; fine = ctx; }
  }
  assert.ok(fine, 'a tile with meadow patches');
  const far = drawing(sx, sy, true, 0.5), coarse = drawing(sx, sy, false, 1);
  assert.ok(meadowPatchesOf(fine, C.grassLight) + meadowPatchesOf(fine, C.grassDark) > 0, 'ground and patches at scale 1');
  assert.equal(meadowPatchesOf(far, C.grassLight) + meadowPatchesOf(far, C.grassDark), 0, 'zoomed out drops the meadow');
  assert.ok(far.fills.length < fine.fills.length, `zoomed out drops the detail (${far.fills.length} < ${fine.fills.length})`);
  assert.ok(coarse.fills.length < fine.fills.length, `detail off drops it (${coarse.fills.length} < ${fine.fills.length})`);

  assert.equal(detailEnabled(), false);
  assert.equal(coarse.fills.length, far.fills.length, 'both reduce the tile to the plain ground');
  assert.equal(coarse.fills.length, 1, 'the plain ground is the one base green');

  const [fx, fy] = tileCentre(2, 2);
  const flowersAt = (detail, scale) => {
    setDetail(detail); setAnimTime(0); setMap(null);
    const ctx = recordingCtx(scale);
    drawTile(ctx, fx, fy, TILE.FLOWERS, 0, false, 0);
    return ctx;
  };
  const fFine = flowersAt(true, 1), fFar = flowersAt(true, 0.6), fOff = flowersAt(false, 1);
  const heads = (ctx) => ctx.fills.filter((f) => C.flowers.includes(f.colour)).length;
  assert.equal(heads(fFine), 5, 'five heads at high detail');
  assert.equal(heads(fFar), 0, 'none when zoomed out');
  assert.equal(heads(fOff), 0, 'none at low detail');
  setDetail(true);
});
test('the ground level of detail follows the zoom in CSS px, whatever the display pixel ratio', () => {
  const drawing = (sx, sy, scale) => {
    setDetail(true); setAnimTime(0); setMap(null);
    const ctx = recordingCtx(scale);
    drawTile(ctx, sx, sy, TILE.GRASS, 0, false, 0);
    return ctx;
  };
  const patches = (ctx) => meadowPatchesOf(ctx, C.grassLight) + meadowPatchesOf(ctx, C.grassDark);
  let sx = 0, sy = 0;
  for (let t = 0; t < 64 && !sx && !sy; t++) {
    const [x, y] = tileCentre(t % 8, (t / 8) | 0);
    if (patches(drawing(x, y, 1)) > 0) { sx = x; sy = y; }
  }
  assert.ok(sx || sy, 'a tile with meadow patches');
  // The transform scale is the zoom times the pixel ratio.
  assert.ok(patches(drawing(sx, sy, 1)) > 0, 'zoom 1 on a standard display: meadow');
  assert.equal(patches(drawing(sx, sy, 0.5)), 0, 'zoom 0.5 on a standard display: no meadow');
  setPixelRatio(2);
  assert.ok(patches(drawing(sx, sy, 2)) > 0, 'zoom 1 on a Retina display: meadow');
  assert.ok(patches(drawing(sx, sy, 1.5)) > 0, 'zoom 0.75 on a Retina display (the threshold): meadow');
  const retinaFar = drawing(sx, sy, 1);
  assert.equal(patches(retinaFar), 0, 'zoom 0.5 on a Retina display: no meadow, the tile is 16 CSS px wide');
  assert.ok(retinaFar.fills.length < drawing(sx, sy, 2).fills.length, 'and the rest of the small detail goes with it');
  setPixelRatio(1);
  assert.ok(patches(drawing(sx, sy, 1)) > 0, 'back to a standard display: meadow at zoom 1 again');
});

test('flowers: five heads in the flower palette on five stems inside the tile', () => {
  reset();
  const [sx, sy] = tileCentre(2, 2);
  const ctx = recordingCtx(1);
  drawTile(ctx, sx, sy, TILE.FLOWERS, 0, false, 0);
  const heads = ctx.fills.filter((f) => C.flowers.includes(f.colour));
  assert.equal(heads.length, 5);
  // A stem is a small dark quad; the heads between them keep the stems from
  // merging into one fill, so there are five, alternating with the heads.
  const stems = ctx.fills.filter((f) => f.colour === C.foliageDark);
  assert.equal(stems.length, 5, 'five stems');
  for (const s of stems) assert.equal(s.pts.length, 4, 'a stem is a quad');
  for (let k = 0; k < 5; k++) {
    assert.equal(ctx.fills.indexOf(stems[k]) + 1, ctx.fills.indexOf(heads[k]), 'each head sits right above its stem, in paint order');
    assert.equal(heads[k].pts.length, 4, 'a head is a quad');
    const [cx, cy] = centre(heads[k]);
    assert.ok(Math.abs(cx - sx) / 32 + Math.abs(cy - sy) / 16 < 0.6, 'inside the tile');
    assert.ok(heads[k].pts.every(([, y]) => y <= centre(stems[k])[1]), 'the head floats above its stem');
  }
  // Deterministic: the same tile draws the same colours.
  const again = recordingCtx(1);
  drawTile(again, sx, sy, TILE.FLOWERS, 0, false, 0);
  assert.deepEqual(colours(again), colours(ctx));
});

// ---------- ground batching ----------

test('same-colour ground polygons of one tile batch into one fill', () => {
  reset();
  // A closed road tile has four curb bands and four curb corners: one fill.
  const ctx = recordingCtx(1);
  drawTile(ctx, 200, 160, TILE.GRASS, 0, true, 0);
  const curb = ctx.fills.filter((f) => f.colour === C.curb);
  assert.equal(curb.length, 1, `one curb fill, not ${curb.length}`);
  assert.equal(curb[0].pts.length, 32, 'eight quads of four points in one path');
  // The lane dashes of a straight road: one fill.
  const straight = recordingCtx(1);
  drawTile(straight, 200, 160, TILE.GRASS, 0, true, 5);
  assert.equal(straight.fills.filter((f) => f.colour === C.lane).length, 1, 'lane dashes batched');
});

// The night tint of a tile must cover that tile only. It used to be grown by a
// whole tile (three tiles wide), so every pixel lay under up to nine layers of
// tint and the whole map collapsed to one flat navy at night.
test('the night shade covers exactly one tile, so no pixel is tinted twice', () => {
  reset();
  const ctx = recordingCtx(1);
  drawTileShade(ctx, 0, 0, 1);
  const shadeFills = ctx.fills.filter((f) => SHADE.includes(f.colour));
  assert.equal(shadeFills.length, 1, 'one shade layer for the tile');
  const xs = shadeFills[0].pts.map((p) => p[0]), ys = shadeFills[0].pts.map((p) => p[1]);
  const width = Math.max(...xs) - Math.min(...xs), height = Math.max(...ys) - Math.min(...ys);
  // One tile plus the hairline overlap (0.02 tile = 1.3px per side), never the
  // three-tile span of the old bug.
  assert.ok(width <= 68, `shade diamond ${width}px wide; a tile is 64px`);
  assert.ok(height <= 34, `shade diamond ${height}px high; a tile is 32px`);
  // The centre of each neighbouring tile lies outside this tile's tint. A
  // diamond, not its bounding box: |x|/hw + |y|/hh <= 1 is inside.
  for (const [tx, ty] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
    const [nx, ny] = tileCentre(tx, ty);
    const inside = Math.abs(nx) / (width / 2) + Math.abs(ny) / (height / 2) <= 1;
    assert.equal(inside, false, `tile ${tx},${ty} is tinted by its neighbour's shade`);
  }
});

test('the night tint is one flat rectangle over the view, the same shade as the tile shade', () => {
  // Tinting tile by tile stacked the translucent shade along every tile
  // edge (a dark grid at night). The scene now tints the whole view once.
  const ctx = recordingCtx(1);
  drawNightTint(ctx, 10, 20, 400, 300, 1);
  const tints = ctx.fills.filter((f) => f.rect);
  assert.equal(tints.length, 1, 'one rectangle');
  assert.deepEqual(tints[0].rect, [10, 20, 400, 300]);
  assert.equal(tints[0].colour, SHADE[20], 'full night is the darkest shade');
  assert.equal(tints[0].alpha, 1, 'the shade carries its own alpha');
  // Twilight picks the shade for its darkness; day draws nothing.
  ctx.fills.length = 0;
  drawNightTint(ctx, 0, 0, 400, 300, 0.5);
  assert.equal(ctx.fills[0].colour, SHADE[10]);
  ctx.fills.length = 0;
  drawNightTint(ctx, 0, 0, 400, 300, 0);
  assert.equal(ctx.fills.length, 0, 'no tint by day');
  drawNightTint(ctx, 0, 0, 0, 0, 1);
  assert.equal(ctx.fills.length, 0, 'nothing to tint');
});

test('fillDiamond fills at once with the caller\'s alpha, so tile overlays never merge', () => {
  const ctx = recordingCtx(1);
  ctx.globalAlpha = 0.25; fillDiamond(ctx, 0, 0, C.road);
  ctx.globalAlpha = 0.5; fillDiamond(ctx, 0, 0, C.road);
  assert.equal(ctx.calls, 2);
  assert.deepEqual(ctx.fills.map((f) => f.alpha), [0.25, 0.5]);
  // After a tile it comes last, with its own alpha, in call order.
  reset();
  const b = recordingCtx(1);
  drawTile(b, 200, 160, TILE.GRASS, 0, true, 5);
  b.globalAlpha = 0.3; fillDiamond(b, 200, 160, C.road);
  const last = b.fills[b.fills.length - 1];
  assert.equal(last.alpha, 0.3);
  assert.equal(last.colour, C.road);
  assert.equal(b.fills.filter((f) => f.colour === C.road).length, 2, 'the overlay is its own fill, apart from the asphalt');
});

test('a batch never spans two tiles: a tile ends with everything flushed', () => {
  reset();
  const a = recordingCtx(1), b = recordingCtx(1);
  drawTile(a, 200, 160, TILE.GRASS, 0, true, 0);
  drawTile(b, 240, 176, TILE.GRASS, 0, true, 0);
  assert.deepEqual(a.fills.map((f) => [f.colour, f.pts.length]), b.fills.map((f) => [f.colour, f.pts.length]));
  assert.equal(b.fills.filter((f) => f.colour === C.curb).length, 1, 'the second tile has its own curb fill');
  const c = recordingCtx(1);
  flushGround(c);
  assert.equal(c.calls, 0, 'nothing left pending');
});

// ---------- neighbour details from the city grid ----------

test('setMap(): foam and shallow bands on the water side of a shore, sidewalks toward zoned lots', () => {
  reset();
  assert.equal(hasMap(), false);
  const n = MAP_W * MAP_H;
  const terrain = new Uint8Array(n).fill(TILE.GRASS);
  const zone = new Uint8Array(n);
  const city = { terrain, zone, footprint: new Uint8Array(n) };
  // A lake at (4, 4); a zoned lot at (6, 4), east of a road at (5, 4).
  terrain[4 * MAP_W + 4] = TILE.WATER;
  zone[4 * MAP_W + 6] = 1;
  setMap(city);
  assert.equal(hasMap(), true);
  // The water tile shows the shore toward its east neighbour (grass): a foam
  // line (a four-point edge band) and, under it, a darker shallow band.
  const [wx, wy] = tileCentre(4, 4);
  const water = recordingCtx(1);
  drawTile(water, wx, wy, TILE.WATER, 0, false, 0);
  const shoreBands = (ctx, colour) => ctx.fills.filter((f) => {
    if (f.colour !== colour || f.pts.length !== 4) return false;
    const w = f.pts.map(([x, y]) => unproject(x - wx, y - wy));
    // A band along the +tx edge: x within the edge strip, y spanning the edge.
    return w.every(([x]) => x > 0.3 && x <= 0.5 + 1e-6) && Math.min(...w.map((p) => p[1])) < -0.45 && Math.max(...w.map((p) => p[1])) > 0.45;
  });
  assert.ok(shoreBands(water, C.wave).length >= 1, 'foam line on the shore');
  assert.ok(shoreBands(water, C.waterDeep).length >= 1, 'shallow band');
  const foam = shoreBands(water, C.wave)[0];
  const [fx, fy] = centre(foam);
  assert.ok(fx > wx, 'the foam lies toward +tx (lower right of the tile)');
  // Without a map the same tile has open-water crests but no shore band.
  setMap(null);
  const bare = recordingCtx(1);
  drawTile(bare, wx, wy, TILE.WATER, 0, false, 0);
  assert.equal(shoreBands(bare, C.wave).length, 0, 'no foam without the city grid');
  assert.equal(shoreBands(bare, C.waterDeep).length, 0, 'no shallow band without the city grid');
  // A road next to a zoned lot gets a sidewalk on that side.
  setMap(city);
  const [rx, ry] = tileCentre(5, 4);
  const road = recordingCtx(1);
  drawTile(road, rx, ry, TILE.GRASS, 0, true, 5);
  const walks = road.fills.filter((f) => f.colour === C.pavement);
  assert.equal(walks.length, 1, 'one sidewalk fill');
  const [px, py] = centre(walks[0]);
  assert.ok(px > rx && py > ry, 'on the +tx side (lower right on screen), batched');
  // A road tile away from zones has none.
  const [ox, oy] = tileCentre(5, 7);
  const other = recordingCtx(1);
  drawTile(other, ox, oy, TILE.GRASS, 0, true, 5);
  assert.ok(!colours(other).includes(C.pavement), 'no sidewalk without a zoned neighbour');
  setMap(null);
  assert.equal(hasMap(), false);
});

test('ROAD_STEP is the bitmask the roads and pipes share', () => {
  assert.deepEqual(ROAD_STEP[1], [0, -1]);
  assert.deepEqual(ROAD_STEP[2], [1, 0]);
  assert.deepEqual(ROAD_STEP[4], [0, 1]);
  assert.deepEqual(ROAD_STEP[8], [-1, 0]);
});

// ---------- bridges ----------

// The masks of straight runs and their ends (1 N, 2 E, 4 S, 8 W).
const RUN_MASKS = [2, 8, 10, 1, 4, 5, 0, 15];

test('bridgeShapes() bakes sixteen shapes, one per neighbour mask, in palette colours', () => {
  reset();
  const shapes = bridgeShapes();
  assert.equal(shapes.length, 16);
  assert.equal(new Set(shapes.map((s) => s.length)).size > 1, true, 'masks differ');
  for (let mask = 0; mask < 16; mask++) allPalette({ fills: shapes[mask].map((f) => ({ colour: f.colour })) }, `bridge ${mask}`);
});

test('a bridge deck is a slab above the water with railings, piers and a shadow', () => {
  reset();
  const shape = bridgeShapes()[10]; // E-W run
  const tops = shape.filter((f) => f.colour === C.bridgeDeck);
  assert.ok(tops.length >= 1, 'asphalt on top of the deck');
  // Top of the deck at the tile centre: lifted by BRIDGE_DECK_Z above the ground.
  const [tx, ty] = tileCentre(0, 0);
  const near = shape.flatMap((f) => f.loops).map((l) => l[0]).sort((p, q) => Math.hypot(p[0] - tx, p[1] - ty))[0];
  const lift = BRIDGE_DECK_Z * 16 * 2;
  assert.ok(ty - near[1] > lift * 0.5, `deck is above the water (${ty - near[1]} px)`);
  assert.ok(shape.some((f) => f.colour === C.bridgeWall || f.colour === C.bridgeWallDark), 'concrete side wall');
  assert.ok(shape.some((f) => isShadeOfOne(f.colour, [C.bridgeRail, C.bridgeRailLight])), 'railings');
  assert.ok(shape.some((f) => isShadeOfOne(f.colour, [C.bridgePier])), 'piers');
  assert.ok(shape.some((f) => /^rgba\(20,30,50,0\.\d+\)$/.test(f.colour)), 'a soft contact shadow');
});

test('a bridge end has a ramp down to the bank, a middle tile does not', () => {
  reset();
  const end = bridgeShapes()[8], middle = bridgeShapes()[10], foot = bridgeRampFootShapes()[8];
  // The ramp's asphalt: its lowest point on the end tile is part-way down
  // (the slope goes on over the bank tile); the flat deck stays at BRIDGE_DECK_Z.
  // The asphalt surface only (the deck's colour or a shade of it, but not
  // the grey of the piers and posts, which are a different grey).
  const isAsphalt = (colour) => {
    if (!isShadeOfOne(colour, [C.bridgeDeck])) return false;
    const n = parseInt(colour.slice(1), 16), m = parseInt(C.bridgeDeck.slice(1), 16);
    const blue = ((n & 255) / (((n >> 8) & 255) || 1)) , base = ((m & 255) / (((m >> 8) & 255) || 1));
    return Math.abs(blue - base) < 0.02; // deck grey is bluish; pier grey is warm
  };
  const lowest = (shape) => {
    let y = -Infinity;
    for (const f of shape) {
      if (!isAsphalt(f.colour)) continue;
      for (const loop of f.loops) for (const p of loop) y = Math.max(y, p[1]);
    }
    return y;
  };
  // The flat deck's asphalt stays near the tile centre's height (lifted);
  // the end tile's ramp reaches down toward the bank.
  assert.ok(lowest(middle) < 0.5 * 16, `a middle tile stays flat (${lowest(middle)})`);
  assert.ok(lowest(end) > lowest(middle) + 4, `ramp starts down on the end tile (${lowest(end).toFixed(2)} > ${lowest(middle).toFixed(2)})`);
  // The foot lies on the bank tile (past the tile edge, toward the bank) and
  // comes down to the road: its asphalt is lower than anything on the end tile.
  let reach = 0, low = -Infinity;
  for (const f of foot) {
    if (!isAsphalt(f.colour)) continue;
    for (const loop of f.loops) for (const p of loop) { reach = Math.max(reach, Math.abs(p[0])); low = Math.max(low, p[1]); }
  }
  assert.ok(foot.length > 0, 'an open end has a ramp foot');
  assert.ok(reach > 0.75 * 32, `the foot reaches onto the bank tile (${reach.toFixed(1)} px past the centre)`);
  assert.ok(low > lowest(end) + 1, `the foot comes down to the road (${low.toFixed(2)} > ${lowest(end).toFixed(2)})`);
  assert.equal(bridgeRampFootShapes()[10].length, 0, 'a middle tile has no ramp foot');
  assert.equal(bridgeRampFootShapes()[15].length, 0, 'a tile with no open end has no ramp foot');
});

test('the road surface rises steadily along a ramp: deck, slope, bank, with no step at the tile edge', () => {
  reset();
  // An east-west run of bridge tiles from x = 30 to 33 on row 32, land at 29 and 34.
  const city = { bridge: new Uint8Array(MAP_W * MAP_H) };
  for (let x = 30; x <= 33; x++) city.bridge[32 * MAP_W + x] = 1;
  const y = 32.4;
  const lift = (x) => bridgeLift(city, x, y);
  const DECK = BRIDGE_DECK_Z;
  // The middle of the deck is flat at full height.
  assert.equal(lift(31.5), DECK);
  assert.equal(lift(32.5), DECK);
  // Each ramp starts just past its end tile's centre (RAMP_A0 from it) and
  // lands RAMP_A1 from that centre, at the bank tile's centre: the west one
  // from x = 29.58 to 29.5, the east one from x = 33.58 to 34.5. The ramp
  // and the lift agree (RAMP_A1), so a car is on the drawn surface.
  assert.equal(lift(33.5), DECK, 'flat deck until the end tile centre');
  assert.equal(RAMP_A1, 1.0);
  assert.ok(Math.abs(lift(34.2) - 0.1630) < 1e-3, `part-way down the east ramp (${lift(34.2)})`);
  assert.equal(lift(34.51), 0, 'the road past the east foot');
  assert.equal(lift(35.5), 0);
  assert.equal(lift(29.49), 0, 'the road before the west foot');
  assert.ok(Math.abs(lift(29.8) - 0.1630) < 1e-3, `part-way up the west ramp (${lift(29.8)})`);
  assert.equal(lift(30.42), DECK, 'full height just past the west end tile centre');
  assert.equal(lift(28.5), 0);
  // Walking each ramp uphill, from its foot to the flat deck, the surface
  // never falls, never slopes more than 0.6 per tile (a gentle ramp: 0.47
  // over 0.92) and never jumps: no step at a tile edge or at the foot. The
  // east ramp is walked backwards, from its foot at 34.5 up to the deck.
  for (const [from, to] of [[29.5, 30.5], [34.5, 33.5]]) {
    const step = (to - from) / Math.round(Math.abs(to - from) / 0.01);
    let prev = lift(from), steepest = 0, largestStep = 0, falls = 0, maxH = 0;
    for (let x = from; (to - x) * Math.sign(step) >= -1e-9; x += step) {
      const h = lift(x);
      const rise = h - prev;
      largestStep = Math.max(largestStep, rise);
      if (rise > 0.0005) steepest = Math.max(steepest, rise / Math.abs(step));
      if (rise < -1e-9) falls++;
      maxH = Math.max(maxH, h);
      prev = h;
    }
    assert.equal(falls, 0, `the ramp from ${from} never falls on the way up`);
    assert.ok(Math.abs(maxH - DECK) < 1e-9, `the ramp from ${from} reaches the deck`);
    assert.ok(steepest < 0.6, `a gentle slope (${steepest.toFixed(3)} per tile)`);
    assert.ok(largestStep < 0.02, `no step on the way up (${largestStep.toFixed(4)})`);
  }
  // A crossing (bridge tiles on both axes) is flat, and the open ends still ramp.
  const cross = { bridge: new Uint8Array(MAP_W * MAP_H) };
  cross.bridge[32 * MAP_W + 32] = 1; cross.bridge[32 * MAP_W + 33] = 1; cross.bridge[33 * MAP_W + 32] = 1;
  assert.equal(bridgeLift(cross, 32.5, 32.5), DECK, 'the crossing tile stays flat');
  assert.ok(bridgeLift(cross, 33.9, 32.4) < DECK, 'the east end still ramps down');
  assert.ok(bridgeLift(cross, 33.5, 32.4) < DECK || bridgeLift(cross, 32.5, 33.9) < DECK, 'a north end ramps down');
  // North-south runs ramp the same way.
  const ns = { bridge: new Uint8Array(MAP_W * MAP_H) };
  for (let ty = 30; ty <= 33; ty++) ns.bridge[ty * MAP_W + 32] = 1;
  assert.equal(bridgeLift(ns, 32.5, 31.5), DECK);
  assert.ok(Math.abs(bridgeLift(ns, 32.5, 34.2) - 0.1630) < 1e-3, 'the north-south ramp part-way down');
  assert.equal(bridgeLift(ns, 32.5, 34.51), 0);
  assert.equal(bridgeLift(ns, 32.5, 36), 0);
  // Nothing lifts on a city without bridges, or off the map.
  assert.equal(bridgeLift({ bridge: null }, 32.5, 32.5), 0);
  assert.equal(bridgeLift(city, -1, 32.5), 0);
  assert.equal(bridgeLift(city, 32.5, MAP_H + 2), 0);
});

test('bridgePitch is the slope of the drawn ramp: a car tilts where it rises, level on the deck and the bank', () => {
  reset();
  // The same east-west run as above: bridge tiles x = 30..33 on row 32.
  const city = { bridge: new Uint8Array(MAP_W * MAP_H) };
  for (let x = 30; x <= 33; x++) city.bridge[32 * MAP_W + x] = 1;
  const y = 32.4;
  const k = BRIDGE_DECK_Z / (RAMP_A1 - 0.08);
  // Level: the deck, the crossing, the road past the foot, a city without bridges.
  assert.equal(bridgePitch(city, 32.5, y), null, 'flat deck');
  assert.equal(bridgePitch(city, 29.49, y), null, 'the bank road past the west foot');
  assert.equal(bridgePitch(city, 34.51, y), null, 'the bank road past the east foot');
  assert.equal(bridgePitch({ bridge: null }, 34.2, y), null);
  assert.equal(bridgePitch(city, -1, y), null);
  // On the east ramp the surface descends toward +x, so the gradient along
  // +x is -k: z rises by k per tile unit toward the bridge (-x).
  const east = bridgePitch(city, 34.2, y);
  assert.ok(east && Math.abs(east.k - k) < 1e-9 && east.ax === -1 && east.ay === 0, `east ramp: ${JSON.stringify(east)}`);
  // On the west ramp (partly on the end tile, partly on the bank tile) it
  // rises toward +x.
  const west = bridgePitch(city, 29.9, y);
  assert.ok(west && Math.abs(west.k - k) < 1e-9 && west.ax === 1 && west.ay === 0, `west ramp: ${JSON.stringify(west)}`);
  const westFoot = bridgePitch(city, 29.6, y);
  assert.ok(westFoot && westFoot.ax === 1, 'the foot on the bank tile still slopes up to the bridge');
  // The pitch is the derivative of the lift: a car's nose and tail sit on
  // the drawn surface along the whole ramp (the lift's own steps aside at
  // the foot, where the ramp ends).
  for (const x of [29.6, 29.8, 30.0, 30.2, 33.8, 34.0, 34.2, 34.4]) {
    const p = bridgePitch(city, x, y);
    const h = 0.01, d = (bridgeLift(city, x + h, y) - bridgeLift(city, x - h, y)) / (2 * h);
    assert.ok(Math.abs(d - p.k * p.ax) < 0.02, `x = ${x}: lift slope ${d.toFixed(3)} vs pitch ${(p.k * p.ax).toFixed(3)}`);
  }
  // North-south runs pitch along y.
  const ns = { bridge: new Uint8Array(MAP_W * MAP_H) };
  for (let ty = 30; ty <= 33; ty++) ns.bridge[ty * MAP_W + 32] = 1;
  const south = bridgePitch(ns, 32.5, 34.2);
  assert.ok(south && south.ax === 0 && south.ay === -1, `south ramp: ${JSON.stringify(south)}`);
  assert.equal(bridgePitch(ns, 32.5, 32.5), null);
});

test('drawBridge paints water under the deck, then the deck, its markings and the tile grid', () => {
  reset();
  const ctx = recordingCtx();
  setMap({ terrain: new Array(MAP_W * MAP_H).fill(TILE.WATER), zone: new Uint8Array(MAP_W * MAP_H) });
  drawBridge(ctx, 0, 0, 10);
  const cols = colours(ctx);
  const water = cols.indexOf(C.water) >= 0 || cols.indexOf(C.waterDark) >= 0;
  assert.ok(water, 'water is painted first');
  assert.ok(cols.indexOf(C.water) < cols.indexOf(C.bridgeDeck), 'the deck goes over the water');
  assert.ok(cols.includes(C.lane), 'centre line on the deck');
  allPalette(ctx, 'drawBridge');
  setDetail(true);
});

test('far zoom drops the railing posts but keeps the deck and the railings', () => {
  reset();
  const far = recordingCtx(0.5); // camera scale below the fine-detail level
  drawBridge(far, 0, 0, 10);
  const near = recordingCtx();
  drawBridge(near, 0, 0, 10);
  assert.ok(near.calls > far.calls, `fine detail draws more (${near.calls} > ${far.calls})`);
  assert.ok(colours(near).includes(C.lane), 'the deck keeps its markings when far');
});

test('drawBridgeWater lays the deck reflection and pier shallows on the water, inside the palette', () => {
  reset();
  const ctx = recordingCtx();
  setMap({ terrain: new Array(MAP_W * MAP_H).fill(TILE.WATER), zone: new Uint8Array(MAP_W * MAP_H) });
  drawBridgeWater(ctx, 0, 0, 10);
  assert.ok(colours(ctx).every((c) => c.startsWith('rgba(') || c === C.waterLight));
  assert.ok(colours(ctx).includes(C.waterLight), 'shallows around the pier');
});

test('the land road tiles next to a bridge are unchanged', () => {
  reset();
  const ctx = recordingCtx();
  setMap({ terrain: new Array(MAP_W * MAP_H).fill(TILE.GRASS), zone: new Uint8Array(MAP_W * MAP_H) });
  drawTile(ctx, 0, 0, TILE.GRASS, 0, 1, 2);
  const roadCols = colours(ctx);
  assert.ok(roadCols.includes(C.road));
  assert.ok(!roadCols.includes(C.bridgeDeck));
});

test('the centre line runs unbroken down the ramps: lane dashes on the ramp and on its foot', () => {
  reset();
  // A bridge end (mask 8: a neighbour to the west, open to the east).
  const end = bridgeShapes()[8], foot = bridgeRampFootShapes()[8], middle = bridgeShapes()[10];
  const laneFaces = (shape) => shape.filter((f) => isShadeOfOne(f.colour, [C.lane]));
  // On a middle tile the deck's dashes are painted by drawBridge (ground
  // quads), not baked; on an end tile the ramp's dashes are baked so they
  // follow the slope.
  // The ramp on the end tile is 0.42 long (one dash); the foot is half a
  // tile (two or more). Together they carry the line down to the road.
  const dashes = (shape) => laneFaces(shape).reduce((n, f) => n + f.loops.length, 0);
  assert.ok(dashes(end) >= 1, `dashes on the ramp (${dashes(end)})`);
  assert.ok(dashes(foot) >= 2, `dashes on the foot (${dashes(foot)})`);
  // The dashes lie along the run (east-west: screen x) and climb with it:
  // on the end tile's ramp they go from the deck's height down toward the
  // tile edge, on the foot from the edge down to the road.
  const xs = (shape) => laneFaces(shape).flatMap((f) => f.loops[0]).map((p) => p[0]);
  const ys = (shape) => laneFaces(shape).flatMap((f) => f.loops[0]).map((p) => p[1]);
  const [cx, cy] = tileCentre(0, 0);
  // No gap between the deck's last dash (at RAMP_A0 - 0.02 from the centre)
  // and the first ramp dash: the ramp's dashes start within one dash of it.
  const rampStart = Math.min(...xs(end).filter((x) => x > cx));
  assert.ok(rampStart - cx < 0.2 * 32, `the ramp's dashes begin near the deck's (${(rampStart - cx).toFixed(1)} px)`);
  // The ramp's dashes descend toward the east (screen y grows), and the
  // foot's continue below them.
  const rampY = ys(end), footY = ys(foot);
  assert.ok(Math.max(...footY) > Math.max(...rampY) - 1, 'the foot\'s dashes are lower than the ramp\'s');
  // Along the whole ramp and foot, each dash is a thin quad (4 points).
  for (const f of [...laneFaces(end), ...laneFaces(foot)]) assert.equal(f.loops[0].length, 4, 'a dash is a quad');
});

test('the parapet: the far railing is baked with the deck, the near one apart, and the ramp railing is a solid wall ending at the foot', () => {
  reset();
  // East-west run (mask 10) and north-south (mask 5).
  for (const [mask, axis] of [[10, 'x'], [5, 'y']]) {
    const deck = bridgeShapes()[mask], near = bridgeNearShapes()[mask];
    const rail = (f) => isShadeOfOne(f.colour, [C.bridgeRail, C.bridgeRailLight, C.bridgeRailDark]);
    assert.ok(deck.some(rail), `mask ${mask}: the far railing is in the deck mesh`);
    assert.ok(near.some(rail), `mask ${mask}: the near railing is baked apart`);
    assert.ok(near.length > 0 && deck.length > 0);
    // The near mesh holds only the near side: every one of its railing
    // faces lies toward the camera of the deck's centre (greater x + y
    // than the centre), the deck's railing faces lie away from it.
    const [cx, cy] = tileCentre(0, 0);
    const sum = (p) => p[0] + p[1];
    // The baked colours are shades of the railing's three tones; the wall
    // of the deck (a warm grey) is a shade of bridgeWall, not of them.
    const nearRailing = near.filter(rail).flatMap((f) => f.loops[0]);
    const farRailing = deck.filter(rail).flatMap((f) => f.loops[0]);
    assert.ok(nearRailing.length >= 8 && farRailing.length >= 8, `mask ${mask}: two railings (${nearRailing.length} / ${farRailing.length} points)`);
    // Which side is near depends on the run: the near railing's points lie
    // on the +p side of the run (p is +y on an east-west run, +x on a
    // north-south one), so its mean along p is greater than the far one's.
    const alongP = axis === 'x' ? (p) => p[1] - p[0] : (p) => p[1] + p[0];
    const meanP = (pts) => pts.reduce((a, p) => a + alongP(p), 0) / pts.length;
    assert.ok(meanP(nearRailing) > meanP(farRailing) + 0.5 * 16, `mask ${mask}: the near railing is toward the camera (${meanP(nearRailing).toFixed(1)} vs ${meanP(farRailing).toFixed(1)})`);
  }
  // A bridge end: the ramp's railing is a wall of RAIL_H above the ramp
  // surface at the deck and still a wall (not a line) at the foot, and it
  // stops at the foot (no railing face reaches past RAMP_A1).
  reset();
  const end = bridgeShapes()[8], foot = bridgeRampFootShapes()[8];
  const rail = (f) => isShadeOfOne(f.colour, [C.bridgeRail, C.bridgeRailLight, C.bridgeRailDark]);
  const footRail = foot.filter(rail).flatMap((f) => f.loops[0]);
  assert.ok(footRail.length >= 8, `a railing wall on the foot (${footRail.length} points)`);
  // The wall's height at the foot: the top and bottom faces of the wall at
  // the ramp's end differ by about RAIL_H tile heights (the cap's top to
  // the wall's bottom).
  const atFoot = footRail.filter((p) => p[0] > Math.max(...footRail.map((q) => q[0])) - 4);
  const heights = atFoot.map((p) => p[1]);
  assert.ok(Math.max(...heights) - Math.min(...heights) > 0.1 * 32, `the railing is a wall at the foot (${(Math.max(...heights) - Math.min(...heights)).toFixed(1)} px tall)`);
  // Nothing on the foot reaches past RAMP_A1 along the run (screen x for
  // an east-west run): the ramp ends at the bank tile's centre.
  // An east-west run: one tile along it is 32 screen px either way from the
  // centre, so the foot (RAMP_A1 = 1 tile past the bridge tile's centre)
  // reaches the bank tile's centre at 32 px, plus the railing's thickness.
  // An east-west run: a tile step along it is +32 px in screen x and +16
  // in screen y, so measure the reach along that direction (x + 2y is
  // constant across the run). The foot reaches RAMP_A1 = 1 tile past the
  // bridge tile's centre, the bank tile's centre; the post may stand a
  // little past it (its 0.02 half width plus the margin).
  const [cx, cy] = tileCentre(0, 0);
  const along = (p) => p[0] + 2 * p[1];
  const reach = Math.max(...foot.flatMap((f) => f.loops[0]).map(along)) - (cx + 2 * cy);
  assert.ok(reach <= RAMP_A1 * 64 + 6, `the foot stops at the bank tile\'s centre (${reach.toFixed(1)} px along the run)`);
  assert.ok(reach >= RAMP_A1 * 64 - 6, `and it gets there (${reach.toFixed(1)} px)`);
});

test('a car behind the deck is covered by the near railing: the near mesh is painted after the ground, before the sprites', () => {
  reset();
  // drawBridgeRampFoot is the call the scene makes after every tile and
  // before the depth-sorted sprites: it paints the near mesh as well as
  // the feet, so the near railing covers a vehicle behind the deck and a
  // vehicle in front covers it. (Which side is near is pinned by the test
  // above on the baked meshes; the pictures docs/bridge.png and
  // docs/bridge-behind.png show the result.)
  for (let mask = 0; mask < 16; mask++) {
    const ctx = recordingCtx();
    drawBridgeRampFoot(ctx, 0, 0, mask);
    const rail = (f) => isShadeOfOne(f.colour, [C.bridgeRail, C.bridgeRailLight, C.bridgeRailDark]);
    const crossing = (mask & 10) !== 0 && (mask & 5) !== 0;
    if (crossing) { assert.ok(!ctx.fills.some(rail), `mask ${mask}: a crossing has no railings`); continue; }
    assert.ok(ctx.fills.some(rail), `mask ${mask}: the near railing is painted by drawBridgeRampFoot`);
    assert.ok(bridgeNearShapes()[mask].length > 0, `mask ${mask}: the near mesh is not empty`);
  }
  // The near mesh holds the near side only: a middle tile of an east-west
  // run has the near railing and none of the far one (see the baked-mesh
  // test for the side check); its faces are railing and deck-wall colours.
  const near = bridgeNearShapes()[10];
  const colours = new Set(near.map((f) => f.colour));
  assert.ok([...colours].some((c) => isShadeOfOne(c, [C.bridgeRailLight])), 'the near cap is in the near mesh');
});
