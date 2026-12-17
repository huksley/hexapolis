// Ground tiles for the low poly renderer: grass, forest, sand, rock, water,
// roads with curbs, sidewalks and lane markings, water pipes and zone strips,
// in the smooth isometric camera.
// Art direction: .agents/skills/lowpoly-iso/SKILL.md
//
//   drawTile(ctx, sx, sy, tile, zone, road, neighbors)
//          (sx, sy) = centre of the tile diamond in world px. tile = TILE.*;
//          zone = 0 | 1|2|3 | ZONE string; road = truthy; neighbors is the
//          bitmask of connected road tiles (1 = -ty, 2 = +tx, 4 = +ty, 8 = -tx).
//   drawTileShade(ctx, sx, sy, darkness)       night tint of one tile
//   setAnimTime(t)                             clock for the water waves
//   setGridVisible(on)                         faint tile outlines
//   drawBridge(ctx, sx, sy, neighbors)           a bridge deck over water (city.bridge)
//   drawPipe(ctx, sx, sy, neighbors)            water pipe toward each connected
//          neighbour (same bitmask as roads: 1 = -ty, 2 = +tx, 4 = +ty, 8 = -tx)
//   setDetail(on)                              ground detail (meadow patches, tufts,
//          flowers, sand speckles) and contact shadows
//   setMap(city)                               optional live view of the city
//          grid (terrain, zone, footprint) so a tile knows its neighbours:
//          shore bands and sand rims, sidewalks next to zoned lots, lone trees.
//
// How it is drawn. Everything that does not move is baked once per kind, never
// per position: trees, rocks, zone strips and pipes are built as meshes with
// the kit (lowpoly.js), culled against the fixed camera and stored as
// screen-relative polygons with their final shaded colours (bakeMesh), so a
// tile costs one path fill per visible face and no per-frame projection,
// normal or sorting work. Flat ground detail (grass meadow, tufts, shore
// bands, curbs, lane dashes, waves) is a handful of small polygons per tile.
// Per-tile variation comes from a deterministic hash of the tile position.
//
// Small ground detail (meadow patches, tufts, flowers, speckles, extra waves) is
// drawn at the high detail level only and when the camera scale is at least
// 0.75 device px per world px, so a zoomed-out map stays a clean diorama and
// stays fast.

import { TILE_W, TILE_H, TILE, ZONE, MAP_W, MAP_H } from '../sim/core.js';
import { C, ZONE_TINT, normalizeZone, SHADE, hexToRgba } from './palette.js';
import { Mesh, hash01, shade, project, faceColour } from './lowpoly.js';

const HW = TILE_W / 2; // 32
const HH = TILE_H / 2; // 16

let animTime = 0;
export function setAnimTime(t) { animTime = Number.isFinite(t) ? t : 0; }

let gridVisible = false;
export function setGridVisible(on) { gridVisible = !!on; }

// Detail level ("shadows and highlights" of the player settings): ground
// detail (meadow patches, tufts, flowers, speckles) and the contact shadows of the
// baked shapes. Off keeps the baked shapes without their shadows.
let detailOn = true;
export function setDetail(on) {
  const next = on !== false;
  if (next === detailOn) return;
  detailOn = next;
  rebuildBakes();
  rebuildPipes();
}
export function detailEnabled() { return detailOn; }

// ---------- flat ground polygons ----------

// Path of a filled diamond centred at (sx, sy), grown by g world px.
export function diamondPath(ctx, sx, sy, g = 0) {
  ctx.beginPath();
  ctx.moveTo(sx, sy - HH - g / 2);
  ctx.lineTo(sx + HW + g, sy);
  ctx.lineTo(sx, sy + HH + g / 2);
  ctx.lineTo(sx - HW - g, sy);
  ctx.closePath();
}
// Fills at once: callers may change globalAlpha or the transform between
// calls (the scene's overlay tints do), so this one is never batched.
export function fillDiamond(ctx, sx, sy, colour, g = 0) {
  flushGround();
  const h = 0.5 + g;
  ctx.fillStyle = colour;
  ctx.beginPath();
  ctx.moveTo(sx, sy - h * HH * 2);
  ctx.lineTo(sx + h * HW * 2, sy);
  ctx.lineTo(sx, sy + h * HH * 2);
  ctx.lineTo(sx - h * HW * 2, sy);
  ctx.closePath();
  ctx.fill();
}

// Flat ground polygons of one colour that follow each other inside one tile
// are collected into a single path and filled once (flushGround), which
// cuts the fill calls for roads, shore lines and grass detail by a third.
let batch = null; // { ctx, colour }

export function flushGround() {
  if (!batch) return;
  batch.ctx.fill();
  batch = null;
}

function groundLoop(ctx, sx, sy, colour, pts) {
  if (batch && (batch.ctx !== ctx || batch.colour !== colour)) flushGround();
  if (!batch) {
    ctx.fillStyle = colour;
    ctx.beginPath();
    batch = { ctx, colour };
  }
  let p = pts[0];
  ctx.moveTo(sx + (p[0] - p[1]) * HW, sy + (p[0] + p[1]) * HH - p[2] * HH * 2);
  for (let i = 1; i < pts.length; i++) {
    p = pts[i];
    ctx.lineTo(sx + (p[0] - p[1]) * HW, sy + (p[0] + p[1]) * HH - p[2] * HH * 2);
  }
  ctx.closePath();
}

// Polygon given in tile units relative to the tile centre: [[x, y, z], ...].
// z is in tile heights (0.5 = the tile's half height on screen).
function groundPoly(ctx, sx, sy, colour, pts) {
  groundLoop(ctx, sx, sy, colour, pts);
}

// Axis aligned rectangle on the ground: x0..x1 by y0..y1 in tile units.
function groundQuad(ctx, sx, sy, colour, x0, y0, x1, y1, z = 0) {
  groundLoop(ctx, sx, sy, colour, [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]]);
}

// Band along one tile edge (side 0..3 = N, E, S, W), between `outer` and
// `inner` tile units inside that edge, spanning `lo`..`hi` along the edge
// (default the whole edge).
function edgeBand(ctx, sx, sy, colour, side, outer, inner, lo = -0.5, hi = 0.5) {
  const e = 0.5;
  switch (side) {
    case 0: groundQuad(ctx, sx, sy, colour, lo, -e + outer, hi, -e + inner); break;
    case 1: groundQuad(ctx, sx, sy, colour, e - inner, lo, e - outer, hi); break;
    case 2: groundQuad(ctx, sx, sy, colour, lo, e - inner, hi, e - outer); break;
    default: groundQuad(ctx, sx, sy, colour, -e + outer, lo, -e + inner, hi); break;
  }
}

// Deterministic per-tile randomness.
function seedOf(tx, ty) { return Math.imul(tx + 7, 73856093) ^ Math.imul(ty + 13, 19349663); }

// ---------- baking: meshes -> screen-relative polygons ----------

// Direction from the scene toward the camera. project() puts the (1, 1)
// corner of a unit square lowest on screen, so the camera sits at +x, +y,
// above: the walls it sees are y = y1 (lit, the light comes from -x... see
// LIGHT) and x = x1 (shaded).
const CAM = { x: 1, y: 1, z: 1.2 };
const CAM_LEN = Math.hypot(CAM.x, CAM.y, CAM.z);
const UP = { x: 0, y: 0, z: 1 };

// Unit normal of a planar polygon (Newell), turned to point along `hint`.
function outwardNormal(pts, hint) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  }
  const l = Math.hypot(nx, ny, nz) || 1;
  const n = { x: nx / l, y: ny / l, z: nz / l };
  return n.x * hint.x + n.y * hint.y + n.z * hint.z >= 0 ? n : { x: -n.x, y: -n.y, z: -n.z };
}

function signedArea(loop) {
  let a = 0;
  for (let i = 0, n = loop.length; i < n; i++) {
    const p = loop[i], q = loop[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a;
}

// Bake a mesh: the faces the camera sees, in painter order, projected around
// the mesh origin and coloured once. Consecutive faces of one colour merge
// into one fill. Flat (unlit) faces such as shadows keep their colour.
export function bakeMesh(mesh) {
  const faces = mesh.faces.slice().sort((a, b) => (a.layer || 0) - (b.layer || 0));
  const out = [];
  for (const f of faces) {
    const n = f.normal || faceNormalOf(f.points);
    const facing = n.x * CAM.x + n.y * CAM.y + n.z * CAM.z;
    if (!f.flat && facing <= 0.02 * CAM_LEN) continue; // back face
    const colour = f.flat ? f.colour : faceColour(f.colour, n);
    const loop = [];
    for (const p of f.points) {
      const q = project(p, 0, 0);
      loop.push([q.x, q.y]);
    }
    if (signedArea(loop) < 0) loop.reverse(); // one winding, so merged loops never cancel
    const last = out[out.length - 1];
    if (last && last.colour === colour) last.loops.push(loop);
    else out.push({ colour, loops: [loop] });
  }
  return out;
}

// Normal without the camera flip (bakeMesh culls on its own).
function faceNormalOf(points) {
  return outwardNormal(points, UP);
}

// Paint a baked shape at (sx, sy), the projection of its origin.
export function drawBaked(ctx, shape, sx, sy) {
  flushGround();
  for (let k = 0; k < shape.length; k++) {
    const f = shape[k];
    ctx.fillStyle = f.colour;
    ctx.beginPath();
    for (let j = 0; j < f.loops.length; j++) {
      const loop = f.loops[j];
      ctx.moveTo(sx + loop[0][0], sy + loop[0][1]);
      for (let i = 1; i < loop.length; i++) ctx.lineTo(sx + loop[i][0], sy + loop[i][1]);
      ctx.closePath();
    }
    ctx.fill();
  }
}

// Soft contact shadow of the kit (three nested translucent diamonds), added
// to a mesh as flat faces so it bakes with the shape it belongs to.
function addShadow(m, x0, y0, x1, y1, strength = 1) {
  for (let i = 3; i >= 1; i--) addShadowLayer(m, x0, y0, x1, y1, strength, i);
}

// One layer of the soft contact shadow (i = 3 the widest and faintest).
function addShadowLayer(m, x0, y0, x1, y1, strength, i) {
  {
    const grow = 0.06 * i, ox = 0.05 + 0.03 * i, oy = 0.03 + 0.02 * i;
    const a = (0.06 * strength) / i;
    m.poly([
      { x: x0 - grow + ox, y: y0 - grow + oy, z: 0 }, { x: x1 + grow + ox, y: y0 - grow + oy, z: 0 },
      { x: x1 + grow + ox, y: y1 + grow + oy, z: 0 }, { x: x0 - grow + ox, y: y1 + grow + oy, z: 0 },
    ], `rgba(20,30,50,${a.toFixed(3)})`, { flat: true, layer: -1 });
  }
}

// ---------- optional live view of the city grid ----------

// Set by the scene (draw.setMap(city)) once per frame or on a new game. The
// arrays are read live, never copied. Without it the terrain draws the same,
// minus the neighbour-dependent details (shore bands, sand rims, sidewalks).
let mapTerrain = null, mapZone = null, mapFootprint = null;
export function setMap(city) {
  const n = MAP_W * MAP_H;
  const ok = (a) => !!a && a.length >= n;
  mapTerrain = ok(city && city.terrain) ? city.terrain : null;
  mapZone = ok(city && city.zone) ? city.zone : null;
  mapFootprint = ok(city && city.footprint) ? city.footprint : null;
}
export function hasMap() { return !!mapTerrain; }

function inMap(tx, ty) { return tx >= 0 && ty >= 0 && tx < MAP_W && ty < MAP_H; }
function terrainAt(tx, ty) {
  if (!mapTerrain || !inMap(tx, ty)) return null;
  return mapTerrain[ty * MAP_W + tx];
}
// True on a zoned lot or a building footprint (lots lose their zone flag once
// built, but still get a sidewalk).
function zonedAt(tx, ty) {
  if (!mapZone || !inMap(tx, ty)) return false;
  const i = ty * MAP_W + tx;
  return mapZone[i] > 0 || (mapFootprint ? mapFootprint[i] > 0 : false);
}

// The four sides, in the road bitmask order: N (-ty), E (+tx), S (+ty), W (-tx).
const SIDE_DX = [0, 1, 0, -1];
const SIDE_DY = [-1, 0, 1, 0];

// Sides whose neighbour is land (for a water tile).
function shoreMask(tx, ty) {
  let m = 0;
  for (let s = 0; s < 4; s++) {
    const t = terrainAt(tx + SIDE_DX[s], ty + SIDE_DY[s]);
    if (t !== null && t !== TILE.WATER) m |= 1 << s;
  }
  return m;
}
// Sides whose neighbour is water (for a land tile).
function waterMask(tx, ty) {
  let m = 0;
  for (let s = 0; s < 4; s++) if (terrainAt(tx + SIDE_DX[s], ty + SIDE_DY[s]) === TILE.WATER) m |= 1 << s;
  return m;
}
function forestNeighbours(tx, ty) {
  let n = 0;
  for (let s = 0; s < 4; s++) if (terrainAt(tx + SIDE_DX[s], ty + SIDE_DY[s]) === TILE.FOREST) n++;
  return n;
}

// ---------- camera scale (level of detail) ----------

// Scale of the current frame's world transform in CSS px per world px, read
// once per frame (the scene calls setAnimTime before the tiles of a frame).
let lodCtx = null, lodTime = NaN, lodScale = 1;
// The display's pixel ratio (backing-store px per CSS px) for the frame, set
// by the scene. The level of detail follows the zoom in CSS px, so a Retina
// display draws the same detail as a standard one at the same zoom.
let pixelRatio = 1;
export function setPixelRatio(dpr) {
  const next = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  if (next === pixelRatio) return;
  pixelRatio = next;
  lodCtx = null; // read the scale again for the next frame
}
// CSS px per world px of the current frame's world transform.
function deviceScale(ctx) {
  if (ctx !== lodCtx || animTime !== lodTime) {
    lodCtx = ctx; lodTime = animTime;
    let s = 1;
    try { if (typeof ctx.getTransform === 'function') s = ctx.getTransform().a || 1; } catch { s = 1; }
    lodScale = s / pixelRatio;
  }
  return lodScale;
}
// Small ground detail (meadow patches, tufts, flowers, speckles) shows at this
// scale and above, and only while the detail level is on.
const FINE_SCALE = 0.75;
function fineDetail(ctx) { return detailOn && deviceScale(ctx) >= FINE_SCALE; }

// ---------- ground: grass, flowers, sand ----------

// The lawn is one green. Its variation comes from a smooth noise field over
// world coordinates, sampled on a lattice that does not line up with the tile
// edges, so light and dark patches straddle tile borders and the eye never
// reads a tile-sized checker. (A per-tile tone made every diamond one flat
// colour, and neighbouring diamonds a full step apart.)
const MEADOW_STEP = 0.125; // lattice spacing, tile units
export const MEADOW_LIGHT = 0.66, MEADOW_DARK = 0.34; // field thresholds (~20% each way)

// Smooth value noise over the plane, in [0, 1]: a lattice of hashed corners,
// interpolated with a smoothstep. Low frequency (one bump per ~3 tiles).
function meadowNoise(x, y) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const corner = (i, j) => hash01(seedOf(i, j)) ;
  const a = corner(x0, y0), b = corner(x0 + 1, y0), c = corner(x0, y0 + 1), d = corner(x0 + 1, y0 + 1);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}
// Two octaves: broad patches with a little break-up inside them.
export function meadowField(x, y) {
  return 0.68 * meadowNoise(x / 3.1 + 11.3, y / 3.1 + 7.7) + 0.32 * meadowNoise(x / 1.3 + 3.7, y / 1.3 + 19.1);
}

// Light and dark patches of the meadow inside one tile, as squares of the
// lattice clipped to the tile. Neighbouring tiles sample the same field, so
// the patches continue across the border.
function meadowPatches(ctx, sx, sy, tx, ty) {
  const e = 0.5;
  const lo = Math.floor((tx - e) / MEADOW_STEP), hi = Math.ceil((tx + e) / MEADOW_STEP);
  const loY = Math.floor((ty - e) / MEADOW_STEP), hiY = Math.ceil((ty + e) / MEADOW_STEP);
  for (let i = lo; i < hi; i++) {
    for (let j = loY; j < hiY; j++) {
      const x0 = Math.max(i * MEADOW_STEP, tx - e), x1 = Math.min((i + 1) * MEADOW_STEP, tx + e);
      const y0 = Math.max(j * MEADOW_STEP, ty - e), y1 = Math.min((j + 1) * MEADOW_STEP, ty + e);
      if (x1 <= x0 || y1 <= y0) continue;
      const v = meadowField(i * MEADOW_STEP, j * MEADOW_STEP);
      if (v >= MEADOW_LIGHT) groundQuad(ctx, sx, sy, C.grassLight, x0 - tx, y0 - ty, x1 - tx, y1 - ty);
      else if (v <= MEADOW_DARK) groundQuad(ctx, sx, sy, C.grassDark, x0 - tx, y0 - ty, x1 - tx, y1 - ty);
    }
  }
}

// Three blades of grass, a few pixels tall.
function tuft(ctx, sx, sy, x, y, seed) {
  for (let k = 0; k < 3; k++) {
    const h = hash01(seed + k * 3);
    const bx = x + (k - 1) * 0.045, by = y + (h - 0.5) * 0.05;
    const lean = (h - 0.5) * 0.06, hgt = 0.11 + h * 0.07;
    const colour = k === 1 ? C.foliage : C.grassDark;
    groundPoly(ctx, sx, sy, colour, [[bx - 0.016, by, 0], [bx + 0.016, by, 0], [bx + lean, by, hgt]]);
  }
}

// Flower heads on short stems.
function flowers(ctx, sx, sy, seed) {
  for (let k = 0; k < 5; k++) {
    const a = hash01(seed + 40 + k * 5), b = hash01(seed + 41 + k * 5);
    const x = (a - 0.5) * 0.6, y = (b - 0.5) * 0.6;
    const colour = C.flowers[(hash01(seed + 42 + k * 5) * C.flowers.length) | 0];
    groundQuad(ctx, sx, sy, C.foliageDark, x - 0.008, y - 0.008, x + 0.008, y + 0.008, 0.05);
    groundQuad(ctx, sx, sy, colour, x - 0.025, y - 0.025, x + 0.025, y + 0.025, 0.1);
  }
}

// Sand next to water: a wet, darker band along the shore.
function sandRim(ctx, sx, sy, mask) {
  for (let s = 0; s < 4; s++) {
    if (!(mask & (1 << s))) continue;
    edgeBand(ctx, sx, sy, C.sandDark, s, 0, 0.1);
  }
}

function drawGrass(ctx, sx, sy, tx, ty) {
  const seed = seedOf(tx, ty);
  fillDiamond(ctx, sx, sy, C.grass);
  const fine = fineDetail(ctx);
  if (fine) meadowPatches(ctx, sx, sy, tx, ty);
  // Tufts on about a third of the tiles, kept off the tile edges and the
  // centre so roads, zones and pipes drawn later stay clean.
  if (fine && hash01(seed + 26) < 0.34) {
    const t = hash01(seed + 27);
    tuft(ctx, sx, sy, (hash01(seed + 28) - 0.5) * 0.5, (hash01(seed + 29) - 0.5) * 0.5, seed + 30);
    if (t < 0.35) tuft(ctx, sx, sy, (hash01(seed + 31) - 0.5) * 0.55, (hash01(seed + 32) - 0.5) * 0.55, seed + 33);
  }
  const water = mapTerrain ? waterMask(tx, ty) : 0;
  if (water) {
    // A sandy bank toward the water.
    for (let s = 0; s < 4; s++) if (water & (1 << s)) edgeBand(ctx, sx, sy, C.sand, s, 0, 0.12);
  }
}

function drawSand(ctx, sx, sy, tx, ty) {
  const seed = seedOf(tx, ty);
  const fine = fineDetail(ctx);
  fillDiamond(ctx, sx, sy, hash01(seed + 50) < 0.5 ? C.sand : C.sandDark);
  if (fine && hash01(seed + 51) < 0.5) {
    const a = hash01(seed + 52), b = hash01(seed + 53);
    groundPoly(ctx, sx, sy, C.sand, [
      [(a - 0.5) * 0.4 - 0.14, (b - 0.5) * 0.4, 0.002], [(a - 0.5) * 0.4, (b - 0.5) * 0.4 - 0.1, 0.002],
      [(a - 0.5) * 0.4 + 0.16, (b - 0.5) * 0.4, 0.002], [(a - 0.5) * 0.4, (b - 0.5) * 0.4 + 0.1, 0.002],
    ]);
  }
  if (mapTerrain) sandRim(ctx, sx, sy, waterMask(tx, ty));
}

// ---------- water ----------

function drawWater(ctx, sx, sy, tx, ty) {
  const seed = seedOf(tx, ty);
  const fine = fineDetail(ctx);
  // Two close blues in soft 2 x 2 blocks.
  fillDiamond(ctx, sx, sy, hash01(seedOf(tx >> 1, ty >> 1) + 77) < 0.3 ? C.waterDark : C.water);
  if (mapTerrain) {
    const shore = shoreMask(tx, ty);
    if (shore) {
      for (let s = 0; s < 4; s++) {
        if (!(shore & (1 << s))) continue;
        edgeBand(ctx, sx, sy, C.waterDeep, s, 0.035, 0.17); // darker shallow band
        edgeBand(ctx, sx, sy, C.wave, s, 0, 0.035); // foam line on the shore
      }
    }
  }
  // Moving water, three layers, each drifting on its own phase:
  //  - light crests (C.wave) sliding slowly across the tile,
  //  - a darker ripple (C.waterDark) drifting the other way,
  //  - sparkles: small glints (C.wave and C.waterLight) that swell and
  //    vanish, so the surface shimmers without leaving marks.
  // At the coarse level of detail the crests are fewer and there are no
  // sparkles: a far camera sees a calm blue with a few moving streaks.
  const t = animTime;
  const crests = fine ? 4 : 2;
  for (let i = 0; i < crests; i++) {
    const h1 = hash01(seed + 61 + i * 7), h2 = hash01(seed + 62 + i * 7), h3 = hash01(seed + 63 + i * 7);
    const ph = h3 * 6.283;
    // Each crest slides back and forth along x (a third of a tile at most)
    // and a little along y; its length breathes a little too.
    const x = (h1 - 0.5) * 0.36 + Math.sin(t * 0.55 + ph) * 0.12;
    const y = (h2 - 0.5) * 0.2 + Math.cos(t * 0.37 + ph) * 0.04;
    const len = 0.09 + h3 * 0.07 + Math.sin(t * 0.8 + ph) * 0.02;
    groundPoly(ctx, sx, sy, C.wave, [[x - len, y, 0.004], [x, y - 0.035, 0.004], [x + len, y, 0.004], [x, y + 0.035, 0.004]]);
  }
  {
    const h1 = hash01(seed + 71), h2 = hash01(seed + 72), h3 = hash01(seed + 73);
    const ph = h3 * 6.283;
    const x = (h1 - 0.5) * 0.36 + Math.cos(t * 0.4 + ph) * 0.12;
    const y = (h2 - 0.5) * 0.24 + Math.sin(t * 0.31 + ph) * 0.05;
    const len = 0.12 + Math.sin(t * 0.6 + ph) * 0.03;
    groundPoly(ctx, sx, sy, C.waterDark, [[x - len, y, 0.003], [x, y - 0.028, 0.003], [x + len, y, 0.003], [x, y + 0.028, 0.003]]);
  }
  if (fine) {
    // Sparkles: six per tile on a jittered grid, each one a little diamond
    // that grows from nothing and shrinks back over about two seconds,
    // staggered so a few are always visible. They drift with the crests.
    for (let i = 0; i < 6; i++) {
      const h1 = hash01(seed + 81 + i * 3), h2 = hash01(seed + 82 + i * 3), h3 = hash01(seed + 83 + i * 3);
      const gx = (i % 3 - 1) * 0.3, gy = (Math.floor(i / 3) - 0.5) * 0.34;
      const x = gx + (h1 - 0.5) * 0.16 + Math.sin(t * 0.3 + h3 * 6.283) * 0.05;
      const y = gy + (h2 - 0.5) * 0.12 + Math.cos(t * 0.23 + h1 * 6.283) * 0.03;
      // A sharp pulse: visible for a third of its cycle.
      const pulse = Math.max(0, Math.sin(t * (1.1 + h3 * 0.6) + h3 * 6.283) - 0.55) / 0.45;
      if (pulse <= 0) continue;
      const r = 0.012 + pulse * 0.022;
      groundPoly(ctx, sx, sy, i % 2 ? C.wave : C.waterLight, [[x - r * 1.6, y, 0.005], [x, y - r, 0.005], [x + r * 1.6, y, 0.005], [x, y + r, 0.005]]);
    }
  }
}

// ---------- the tile ----------

export function drawTile(ctx, sx, sy, tile, zone, road, neighbors) {
  const tx = Math.round((sx / HW + sy / HH) / 2), ty = Math.round((sy / HH - sx / HW) / 2);
  if (road) {
    drawRoad(ctx, sx, sy, neighbors || 0, mapZone ? sidewalkMask(tx, ty) : 0);
  } else {
    switch (tile) {
      case TILE.WATER: drawWater(ctx, sx, sy, tx, ty); break;
      case TILE.FOREST: drawForest(ctx, sx, sy, tx, ty); break;
      case TILE.SAND: drawSand(ctx, sx, sy, tx, ty); break;
      case TILE.ROCK: drawRock(ctx, sx, sy, tx, ty); break;
      case TILE.FLOWERS:
        drawGrass(ctx, sx, sy, tx, ty);
        if (fineDetail(ctx)) flowers(ctx, sx, sy, seedOf(tx, ty));
        break;
      default: drawGrass(ctx, sx, sy, tx, ty);
    }
  }
  const z = normalizeZone(zone);
  if (z) drawZoneStrips(ctx, sx, sy, z, tx, ty);
  flushGround();
  if (gridVisible) {
    ctx.strokeStyle = C.grid;
    ctx.lineWidth = 1;
    diamondPath(ctx, sx, sy);
    ctx.stroke();
  }
}

// Night tint of one tile (darkness 0..1).
export function drawTileShade(ctx, sx, sy, darkness) {
  if (!(darkness > 0)) return;
  const q = Math.max(1, Math.min(20, Math.round(darkness * 20)));
  // Exactly one tile, grown by a hair so the diamonds meet without seams; the
  // ground under a tile is flat colour, so no detail is lost at the seams.
  fillDiamond(ctx, sx, sy, SHADE[q], 0.02);
  flushGround();
}

// Night tint over a whole rectangle (screen space), the same shade as
// drawTileShade. One layer over everything: tinting tile by tile stacks the
// translucent shade along every tile edge, which shows as a dark grid at
// night now that the lawn is one continuous green.
export function drawNightTint(ctx, x, y, w, h, darkness) {
  if (!(darkness > 0) || !(w > 0) || !(h > 0)) return;
  const q = Math.max(1, Math.min(20, Math.round(darkness * 20)));
  ctx.fillStyle = SHADE[q];
  ctx.fillRect(x, y, w, h);
}

// Zone strips: a low curb along the border of a zoned lot, in the zone colour,
// with its lit top and shaded side. A tile draws a strip only on the sides
// that face an unzoned neighbour, so the curb runs once around the lot, not
// along every tile: an empty lot reads as one marked parcel. Without a live
// map (no neighbour information) every zoned tile gets the two upper edges.
export const ZONE_CURB = 0.14; // strip width, tile units
const ZONE_CURB_H = 0.07; // strip height, tile heights
function zoneBorderMask(tx, ty) {
  if (!mapZone) return 3; // N and W edges
  let m = 0;
  for (let s = 0; s < 4; s++) if (!zonedAt(tx + SIDE_DX[s], ty + SIDE_DY[s])) m |= 1 << s;
  return m;
}
// The zone wash: the lot's ground tinted in the zone colour, so a zoned
// area reads as one coloured parcel and not only as a line around it. The
// tint is the zone colour lightened toward white first (a plain translucent
// layer of the zone colour would only darken the lawn), then laid over the
// ground: the lawn's texture stays visible through it.
export const ZONE_WASH_ALPHA = 0.42;
export const ZONE_WASH_LIGHTEN = 0.45; // toward white
export function zoneWashColour(key) {
  const n = parseInt(ZONE_TINT[key].slice(1), 16);
  const mix = (shift) => Math.round(((n >> shift) & 255) * (1 - ZONE_WASH_LIGHTEN) + 255 * ZONE_WASH_LIGHTEN);
  return hexToRgba(`#${((1 << 24) | (mix(16) << 16) | (mix(8) << 8) | mix(0)).toString(16).slice(1)}`, ZONE_WASH_ALPHA);
}
function drawZoneStrips(ctx, sx, sy, key, tx, ty) {
  const colour = ZONE_TINT[key];
  // The wash covers the whole tile: neighbouring zoned tiles meet without a
  // seam, and the strips at the lot's border are drawn over it.
  groundQuad(ctx, sx, sy, zoneWashColour(key), -0.5, -0.5, 0.5, 0.5);
  const w = ZONE_CURB, e = 0.5, h = ZONE_CURB_H;
  const border = zoneBorderMask(tx, ty);
  for (let s = 0; s < 4; s++) {
    if (!(border & (1 << s))) continue;
    // Top of the strip, inside this tile's edge.
    edgeBand(ctx, sx, sy, colour, s, 0, w);
    // The side face the camera sees: the N strip shows its +y face, the W
    // strip its +x face (both toward the camera, lit and shaded by the kit's
    // rule); the S and E strips are hidden behind the neighbouring tile.
    if (s === 0) groundPoly(ctx, sx, sy, shade(colour, 0.9), [[-e, -e + w, 0], [e, -e + w, 0], [e, -e + w, h], [-e, -e + w, h]]);
    if (s === 3) groundPoly(ctx, sx, sy, shade(colour, 0.72), [[-e + w, -e, 0], [-e + w, e, 0], [-e + w, e, h], [-e + w, -e, h]]);
  }
}

// ---------- roads ----------

// Step (in tile units, x and y) toward the neighbour of a road bitmask bit.
export const ROAD_STEP = Object.freeze({ 1: [0, -1], 2: [1, 0], 4: [0, 1], 8: [-1, 0] });

// Curb band width, sidewalk width and the sidewalk's own curb (tile units
// inside the tile edge).
const CURB = 0.1, WALK = 0.2, WALK_CURB = 0.05, LANE_W = 0.025;

// Sides of a road tile whose neighbour is a zoned lot: these get a sidewalk.
function sidewalkMask(tx, ty) {
  let m = 0;
  for (let s = 0; s < 4; s++) if (zonedAt(tx + SIDE_DX[s], ty + SIDE_DY[s])) m |= 1 << s;
  return m;
}

export function drawRoad(ctx, sx, sy, neighbors = 0, sidewalks = 0) {
  neighbors &= 15;
  sidewalks &= ~neighbors & 15;
  // Asphalt fills the whole diamond; the bands of the closed edges cover the
  // rest, so two road tiles meet across an open edge without a seam.
  fillDiamond(ctx, sx, sy, C.road);
  // Inset of the asphalt per side: a closed edge has a curb or a sidewalk.
  const ins = [0, 0, 0, 0];
  for (let s = 0; s < 4; s++) {
    if (neighbors & (1 << s)) continue;
    ins[s] = sidewalks & (1 << s) ? WALK + WALK_CURB : CURB;
  }
  for (let s = 0; s < 4; s++) {
    if (neighbors & (1 << s)) continue;
    if (sidewalks & (1 << s)) {
      // Sidewalk along the whole edge, a paving joint and its curb on the
      // inner side; the pavement turns the corner into the next side.
      edgeBand(ctx, sx, sy, C.pavement, s, 0, WALK, -0.5, 0.5);
      edgeBand(ctx, sx, sy, C.pavementDark, s, WALK - 0.012, WALK, -0.5, 0.5);
      edgeBand(ctx, sx, sy, C.curb, s, WALK, WALK + WALK_CURB, -0.5, 0.5);
      continue;
    }
    // A plain curb stops short of a closed neighbouring edge, whose own band
    // (curb, or a sidewalk that wraps around the corner) covers the corner.
    const lo = -0.5 + ins[(s + 3) & 3], hi = 0.5 - ins[(s + 1) & 3];
    edgeBand(ctx, sx, sy, C.curb, s, 0, CURB, lo, hi);
  }
  // Corners between two plain curbs.
  for (let s = 0; s < 4; s++) {
    const n = (s + 1) & 3;
    if ((neighbors & (1 << s)) || (neighbors & (1 << n))) continue;
    if ((sidewalks & ((1 << s) | (1 << n)))) continue;
    const xs = s === 0 || s === 3 ? [-0.5, -0.5 + CURB] : [0.5 - CURB, 0.5];
    const ys = s === 0 ? [-0.5, -0.5 + CURB] : [0.5 - CURB, 0.5];
    groundQuad(ctx, sx, sy, C.curb, xs[0], ys[0], xs[1], ys[1]);
  }
  drawRoadMarks(ctx, sx, sy, neighbors);
}

// Lane markings of a road tile: the centre dash of a dead end, the dashes
// toward each connected neighbour and the crosswalks of a junction. Drawn
// apart from the asphalt so they can be repainted above a pipe cover.
export function drawRoadMarks(ctx, sx, sy, neighbors = 0) {
  neighbors &= 15;
  if (!neighbors) {
    groundQuad(ctx, sx, sy, C.lane, -0.14, -LANE_W, 0.14, LANE_W, 0.004);
    return;
  }
  let count = 0;
  for (let s = 0; s < 4; s++) if (neighbors & (1 << s)) count++;
  const a0 = count >= 3 ? 0.3 : count === 1 ? -0.1 : 0.1, a1 = count >= 3 ? 0.46 : 0.38;
  if (count >= 3) {
    // Crosswalk: light bars across the mouth of every arm of a junction.
    for (let s = 0; s < 4; s++) {
      if (!(neighbors & (1 << s))) continue;
      for (let k = -3; k <= 3; k++) {
        const c = k * 0.12;
        switch (s) {
          case 0: groundQuad(ctx, sx, sy, C.curb, c - 0.03, -a1, c + 0.03, -a1 + 0.1, 0.004); break;
          case 1: groundQuad(ctx, sx, sy, C.curb, a1 - 0.1, c - 0.03, a1, c + 0.03, 0.004); break;
          case 2: groundQuad(ctx, sx, sy, C.curb, c - 0.03, a1 - 0.1, c + 0.03, a1, 0.004); break;
          default: groundQuad(ctx, sx, sy, C.curb, -a1, c - 0.03, -a1 + 0.1, c + 0.03, 0.004); break;
        }
      }
    }
  }
  for (let s = 0; s < 4; s++) {
    if (!(neighbors & (1 << s))) continue;
    switch (s) {
      case 0: groundQuad(ctx, sx, sy, C.lane, -LANE_W, -a1, LANE_W, -a0, 0.004); break;
      case 1: groundQuad(ctx, sx, sy, C.lane, a0, -LANE_W, a1, LANE_W, 0.004); break;
      case 2: groundQuad(ctx, sx, sy, C.lane, -LANE_W, a0, LANE_W, a1, 0.004); break;
      default: groundQuad(ctx, sx, sy, C.lane, -a1, -LANE_W, -a0, LANE_W, 0.004); break;
    }
  }
  flushGround();
}

// ---------- bridges ----------

// A bridge tile: water, then a deck slab the width of a land road, railings
// along both sides, a pier in the water under it and, on an end tile (the
// next tile along the run is land), a ramp that brings the deck down to the
// road. Sixteen shapes are baked, one per neighbour mask (the same bitmask as
// roads: 1 N, 2 E, 4 S, 8 W; a bridge is straight, so 2|8 or 1|4).
//
// Deck height above the water in tile heights (the kit's z unit: 1 = a tile's
// half height, 16 world px). The scene lifts vehicles on a bridge by it.
export const BRIDGE_DECK_Z = 0.5;
// Half width of the asphalt (a land road's drivable width inside its curbs).
export const BRIDGE_HALF = 0.4;
const DECK_T = 0.14; // slab thickness: its side wall shows above the water
const RAIL_H = 0.14, RAIL_T = 0.03; // railing wall standing on the deck's edge
const PIER_R = 0.11;
const RAMP_A0 = 0.08; // the ramp starts this far behind the end tile's centre
// and lands on the bank tile (the road the bridge joins), this far past the
// end tile's centre, at the bank tile's centre: the climb is spread over
// 0.92 of a tile (about 1 in 1.8) instead of a steep half tile, and the
// drawn slope is the height function of the deck (bridgeLift), so a car
// rides the ramp instead of stepping on and off it.
export const RAMP_A1 = 1.0;
const RAMP_END_Z = 0; // the ramp's foot sits on the road: no step onto it
const RAMP_RAIL_H = 0.1; // railing height at the foot

// Height of the ramp surface this far past the end tile's centre toward the
// bank (0 = the tile centre, RAMP_A1 = the foot): full deck height up to
// RAMP_A0, then a straight slope down to the road.
function rampZ(d) {
  const t = (d - RAMP_A0) / (RAMP_A1 - RAMP_A0);
  return BRIDGE_DECK_Z + (RAMP_END_Z - BRIDGE_DECK_Z) * Math.max(0, Math.min(1, t));
}

// Height of the road surface above the ground at a map point (x, y in tile
// units), in tile heights: the deck on a bridge tile, the slope on a ramp,
// 0 on land. Vehicles and pedestrians are lifted by it, so they ride up the
// ramps and stand on the deck. The ramps are those of the drawn deck: a ramp
// leaves every open end of a run, down onto the bank tile.
export function bridgeLift(city, x, y) {
  if (!city || !city.bridge) return 0;
  const tx = Math.floor(x), ty = Math.floor(y);
  if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return 0;
  const at = ty * MAP_W + tx;
  const on = (qx, qy) => qx >= 0 && qy >= 0 && qx < MAP_W && qy < MAP_H && city.bridge[qy * MAP_W + qx];
  if (city.bridge[at]) {
    // On an end tile: over the ramp when the point is past RAMP_A0 toward
    // the open end. A crossing (bridge tiles on both axes) is flat.
    const ew = on(tx + 1, ty) || on(tx - 1, ty), ns = on(tx, ty + 1) || on(tx, ty - 1);
    if (ew && ns) return BRIDGE_DECK_Z;
    // An open end (no bridge tile beyond it) has a ramp from RAMP_A0 past
    // this tile's centre toward that end. A tile with neighbours on both
    // sides along the run is flat deck.
    for (const s of [1, -1]) {
      if (ew ? on(tx + s, ty) : on(tx, ty + s)) continue;
      const d = ((ew ? x - tx : y - ty) - 0.5) * s;
      if (d > RAMP_A0) return rampZ(d);
    }
    return BRIDGE_DECK_Z;
  }
  // On land next to a bridge end: the ramp's foot when it reaches this far.
  const R = RAMP_A1 - 0.5; // how far the ramp runs past the tile edge
  if (on(tx + 1, ty)) { const d = 1.5 - (x - tx); if (d < RAMP_A1) return rampZ(d); }
  if (on(tx - 1, ty)) { const d = 0.5 + (x - tx); if (d < RAMP_A1) return rampZ(d); }
  if (on(tx, ty + 1)) { const d = 1.5 - (y - ty); if (d < RAMP_A1) return rampZ(d); }
  if (on(tx, ty - 1)) { const d = 0.5 + (y - ty); if (d < RAMP_A1) return rampZ(d); }
  return 0;
}

// The slope a vehicle stands on at (x, y), as a shear along the run's
// axis: { ax, ay, k } with z rising by k per tile unit along (ax, ay), or
// null on level ground (a land road, the flat deck, the crossing). This is
// the derivative of bridgeLift: the same ramps, so a car tilts exactly
// where it rises.
export function bridgePitch(city, x, y) {
  if (!city || !city.bridge) return null;
  const tx = Math.floor(x), ty = Math.floor(y);
  if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return null;
  const at = ty * MAP_W + tx;
  const on = (qx, qy) => qx >= 0 && qy >= 0 && qx < MAP_W && qy < MAP_H && city.bridge[qy * MAP_W + qx];
  // The ramp's gradient: it drops BRIDGE_DECK_Z over (RAMP_A1 - RAMP_A0).
  const k = BRIDGE_DECK_Z / (RAMP_A1 - RAMP_A0);
  // Moving toward the open end (direction s) the ramp descends, so z
  // falls by k per tile unit along s: the gradient along s is -k.
  const along = (ax, ay) => (ax ? { ax: -Math.sign(ax), ay: 0, k } : { ax: 0, ay: -Math.sign(ay), k });
  if (city.bridge[at]) {
    const ew = on(tx + 1, ty) || on(tx - 1, ty), ns = on(tx, ty + 1) || on(tx, ty - 1);
    if (ew && ns) return null; // a crossing is flat
    // An open end: the ramp leaves toward it, dropping away from the deck.
    for (const s of [1, -1]) {
      if (ew ? on(tx + s, ty) : on(tx, ty + s)) continue;
      const d = ((ew ? x - tx : y - ty) - 0.5) * s;
      if (d > RAMP_A0) return ew ? along(s, 0) : along(0, s);
    }
    return null;
  }
  // On the bank tile next to a bridge end: the ramp's foot, sloping down
  // toward the far side of this tile (away from the bridge).
  if (on(tx + 1, ty) || on(tx - 1, ty)) {
    const s = on(tx + 1, ty) ? 1 : -1; // the bridge lies toward +x (-1: -x)
    const d = s > 0 ? 1.5 - (x - tx) : 0.5 + (x - tx);
    // d grows away from the bridge, so z falls along -s: gradient +k along s.
    if (d < RAMP_A1) return { ax: s, ay: 0, k };
  }
  if (on(tx, ty + 1) || on(tx, ty - 1)) {
    const s = on(tx, ty + 1) ? 1 : -1;
    const d = s > 0 ? 1.5 - (y - ty) : 0.5 + (y - ty);
    if (d < RAMP_A1) return { ax: 0, ay: s, k };
  }
  return null;
}

// The run's axes: `a` along it, `p` across it, as unit steps in tile units.
function bridgeAxes(mask) {
  return (mask & 10) ? { ax: 1, ay: 0, px: 0, py: 1 } : { ax: 0, ay: 1, px: 1, py: 0 }; // E-W : N-S
}
const bat = (v, a, c, z) => ({ x: v.ax * a + v.px * c, y: v.ay * a + v.py * c, z });
// Box in run coordinates (a0..a1 along, c0..c1 across) seen from all four
// sides: the kit's box() draws the two walls toward the camera, the other two
// are added (a pier stands in open water; a deck end faces the bank).
function runBox(m, v, a0, c0, a1, c1, z0, z1, colour, sides) {
  const p = [bat(v, a0, c0, 0), bat(v, a1, c1, 0)];
  m.box(Math.min(p[0].x, p[1].x), Math.min(p[0].y, p[1].y), Math.max(p[0].x, p[1].x), Math.max(p[0].y, p[1].y), z0, z1, colour, sides);
  m.face([bat(v, a0, c0, z0), bat(v, a1, c0, z0), bat(v, a1, c0, z1), bat(v, a0, c0, z1)], sides?.left || colour, { x: -v.px, y: -v.py, z: 0 });
  m.face([bat(v, a0, c0, z0), bat(v, a0, c1, z0), bat(v, a0, c1, z1), bat(v, a0, c0, z1)], colour, { x: -v.ax, y: -v.ay, z: 0 });
}

// A crossing: bridge tiles on both axes meet here (two runs share a tile).
function bridgeCrossing(mask) { return (mask & 10) !== 0 && (mask & 5) !== 0; }

// Open ends of the run (the next tile along the axis is not a bridge):
// [toward +a, toward -a].
function openEnds(mask) {
  const ew = (mask & 10) !== 0;
  return [!(mask & (ew ? 2 : 4)), !(mask & (ew ? 8 : 1))];
}

// Centre-line dashes along a stretch of the run whose surface slopes from
// z(a0) to z(a1) (the ramps): the same width and colour as the deck's and
// the land road's line, a thin quad floating 0.006 above the surface, in
// the dash rhythm of the road (about half dash, half gap). The dashes are
// laid from a0 toward a1 so they join the deck's own dashes at a0.
function rampLaneDashes(m, v, a0, a1, z0, z1) {
  const len = a1 - a0;
  const n = Math.max(1, Math.round(Math.abs(len) / 0.28));
  const step = len / n;
  const za = (t) => z0 + (z1 - z0) * ((t - a0) / len) + 0.006;
  for (let i = 0; i < n; i++) {
    const d0 = a0 + step * i, d1 = d0 + step * 0.5;
    m.poly([bat(v, d0, -LANE_W, za(d0)), bat(v, d1, -LANE_W, za(d1)), bat(v, d1, LANE_W, za(d1)), bat(v, d0, LANE_W, za(d0))], C.lane);
  }
}

// The deck, railings, pier and ramps of one mask (no posts: those are baked
// apart for the far zoom). With `near`, the near side of the railings and
// the near ramp walls go into that mesh instead (see buildBridge).
function buildBridge(mask, near = null) {
  const m = new Mesh();
  const v = bridgeAxes(mask);
  const z = BRIDGE_DECK_Z, zb = z - DECK_T, H = BRIDGE_HALF;
  const ends = openEnds(mask), crossing = bridgeCrossing(mask);
  // The near side (c > 0: +y on an east-west run, +x on a north-south one,
  // toward the camera) of the railings goes into `near` when given: the
  // scene paints that mesh after the ground tiles and before the sorted
  // sprites, so a car behind the deck is covered by it and a car in front
  // covers it. The far side stays here, under everything.
  const side = (sgn) => (near && sgn > 0 ? near : m);
  // Soft shadow of the deck on the water, toward the lower right.
  if (detailOn) {
    const q0 = bat(v, -0.5, -H, 0), q1 = bat(v, 0.5, H, 0);
    addShadow(m, q0.x, q0.y, q1.x, q1.y, 1.6);
  }
  // Pier: two concrete columns standing on the river bed under the deck's
  // edges (seen beside the slab along the near side), a cross beam under the
  // slab tying them, and a lighter cap on each column just under the beam.
  for (const sgn of [-1, 1]) {
    const c = sgn * (H - PIER_R - 0.02);
    runBox(m, v, -PIER_R, c - PIER_R, PIER_R, c + PIER_R, 0, zb - 0.05, C.bridgePier);
    runBox(m, v, -PIER_R - 0.03, c - PIER_R - 0.03, PIER_R + 0.03, c + PIER_R + 0.03, zb - 0.055, zb - 0.02, C.bridgeWall);
  }
  runBox(m, v, -PIER_R * 0.8, -H + 0.03, PIER_R * 0.8, H - 0.03, zb - 0.025, zb + 0.005, C.bridgeWallDark);
  // Deck slab between the ramps (the full tile when neither end is open). A
  // crossing is a full square of deck, open on all four sides.
  const a0 = ends[1] ? -RAMP_A0 : -0.5, a1 = ends[0] ? RAMP_A0 : 0.5;
  if (crossing) {
    m.box(-0.5, -0.5, 0.5, 0.5, zb, z, C.bridgeDeck, { top: C.bridgeDeck, left: C.bridgeWall, right: C.bridgeWallDark });
  } else {
    runBox(m, v, a0, -H, a1, H, zb, z, C.bridgeDeck, { top: C.bridgeDeck, left: C.bridgeWall, right: C.bridgeWallDark });
  }
  // Ramp on an end tile: the deck stays flat over the river half of the
  // tile, then slopes down onto the bank tile, where an abutment (a concrete
  // block just above the road) carries its foot. Sloped asphalt top, concrete
  // sides that taper with it, railings following the slope. The part of the
  // ramp past the tile's edge is drawn apart (buildBridgeRampFoot), after
  // the bank tile.
  for (const end of [0, 1]) {
    if (!ends[end] || crossing) continue;
    const s = end === 0 ? 1 : -1; // toward +a or -a
    const ar = -RAMP_A0 * s, ae = 0.5 * s; // from the deck (full height) to the tile edge
    const za = z, ze = rampZ(0.5);
    m.poly([bat(v, ar, -H, za), bat(v, ae, -H, ze), bat(v, ae, H, ze), bat(v, ar, H, za)], C.bridgeDeck);
    rampLaneDashes(m, v, ar, ae, za, ze);
    // The slab's side wall tapers from the deck's thickness to the abutment.
    for (const sgn of [-1, 1]) {
      const c = H * sgn;
      m.face([bat(v, ar, c, za), bat(v, ae, c, ze), bat(v, ae, c, 0), bat(v, ar, c, zb)], sgn < 0 ? C.bridgeWall : C.bridgeWallDark, { x: v.px * sgn, y: v.py * sgn, z: 0 });
    }
    // The near side wall of the ramp (toward the camera) is painted with the
    // near railing, so a car below the deck on this ramp is behind it.
    for (const sgn of [-1, 1]) {
      const c = H * sgn;
      side(sgn).face([bat(v, ar, c, za), bat(v, ae, c, ze), bat(v, ae, c, 0), bat(v, ar, c, zb)], sgn < 0 ? C.bridgeWall : C.bridgeWallDark, { x: v.px * sgn, y: v.py * sgn, z: 0 });
    }
    // Railing down the ramp: the same solid wall as on the deck (RAIL_T
    // thick, RAIL_H above the ramp surface), following the slope and ending
    // in a post at the foot (buildBridgeRampFoot). It used to be a thin
    // line of a wall that read as a stroke running past the ramp.
    for (const sgn of [-1, 1]) {
      const c = H * sgn, ci = c - sgn * RAIL_T;
      const t = side(sgn);
      t.poly([bat(v, ar, c, za + RAIL_H), bat(v, ae, c, ze + RAIL_H), bat(v, ae, ci, ze + RAIL_H), bat(v, ar, ci, za + RAIL_H)], C.bridgeRailLight);
      t.face([bat(v, ar, c, za), bat(v, ae, c, ze), bat(v, ae, c, ze + RAIL_H), bat(v, ar, c, za + RAIL_H)], sgn > 0 ? C.bridgeRailDark : C.bridgeRail, { x: v.px * sgn, y: v.py * sgn, z: 0 });
      t.face([bat(v, ar, ci, za), bat(v, ae, ci, ze), bat(v, ae, ci, ze + RAIL_H), bat(v, ar, ci, za + RAIL_H)], sgn > 0 ? C.bridgeRail : C.bridgeRailDark, { x: -v.px * sgn, y: -v.py * sgn, z: 0 });
      // The wall's end at the tile edge is closed by the foot's first face.
    }
  }
  // Railings: a low wall with a lighter cap along both sides of the deck.
  for (const sgn of crossing ? [] : [-1, 1]) {
    const ci = sgn * (H - RAIL_T), ce = sgn * H;
    const lo = Math.min(ci, ce), hi = Math.max(ci, ce);
    const r0 = bat(v, -0.5, lo, 0), r1 = bat(v, 0.5, hi, 0);
    const t = side(sgn);
    t.box(Math.min(r0.x, r1.x), Math.min(r0.y, r1.y), Math.max(r0.x, r1.x), Math.max(r0.y, r1.y), z, z + RAIL_H, C.bridgeRail,
      { top: C.bridgeRailLight, left: C.bridgeRail, right: C.bridgeRailDark });
    // The wall facing away from the camera (the far railing's back) is seen
    // over the deck: a shaded face.
    t.face([bat(v, -0.5, ce, z), bat(v, 0.5, ce, z), bat(v, 0.5, ce, z + RAIL_H), bat(v, -0.5, ce, z + RAIL_H)], C.bridgeRailDark, { x: v.px * sgn, y: v.py * sgn, z: 0 });
  }
  return m;
}

// Railing posts (fine detail only): a block a little taller than the wall at
// both ends and the middle of each railing.
function buildBridgePosts(mask) {
  const m = new Mesh();
  const v = bridgeAxes(mask);
  const z = BRIDGE_DECK_Z + RAIL_H, H = BRIDGE_HALF;
  if (bridgeCrossing(mask)) return bakeMesh(m);
  for (const sgn of [-1, 1]) {
    const lo = Math.min(sgn * (H - RAIL_T), sgn * H), hi = Math.max(sgn * (H - RAIL_T), sgn * H);
    for (const a of [-0.46, 0, 0.46]) {
      runBox(m, v, a - 0.02, lo, a + 0.02, hi, z - 0.01, z + 0.02, C.bridgeRailDark, { top: C.bridgeRailLight });
    }
  }
  return bakeMesh(m);
}

// The foot of each ramp: the part past the end tile's edge, lying on the
// bank tile (the road the bridge joins). Baked apart and painted after that
// tile (the scene's second loop), so the road there does not cover it.
function buildBridgeRampFoot(mask) {
  const m = new Mesh();
  const v = bridgeAxes(mask);
  const z = BRIDGE_DECK_Z, zb = z - DECK_T, H = BRIDGE_HALF;
  const ends = openEnds(mask);
  const crossing = bridgeCrossing(mask);
  for (const end of [0, 1]) {
    if (!ends[end] || crossing) continue;
    const s = end === 0 ? 1 : -1; // toward +a or -a
    const ar = 0.5 * s, ae = RAMP_A1 * s; // from the tile edge to the foot
    const za = rampZ(0.5), ze = RAMP_END_Z;
    m.poly([bat(v, ar, -H, za), bat(v, ae, -H, ze), bat(v, ae, H, ze), bat(v, ar, H, za)], C.bridgeDeck);
    rampLaneDashes(m, v, ar, ae, za, ze);
    // Abutment: the slab's wall, a low concrete block from the road up to
    // the ramp, ending in a face at the foot.
    for (const sgn of [-1, 1]) {
      const c = H * sgn;
      m.face([bat(v, ar, c, za), bat(v, ae, c, ze), bat(v, ae, c, 0), bat(v, ar, c, zb)], sgn < 0 ? C.bridgeWall : C.bridgeWallDark, { x: v.px * sgn, y: v.py * sgn, z: 0 });
    }
    m.face([bat(v, ae, -H, 0), bat(v, ae, H, 0), bat(v, ae, H, ze), bat(v, ae, -H, ze)], C.bridgeWallDark, { x: v.ax * s, y: v.ay * s, z: 0 });
    // Railing down to the foot: a sloped wall on each side.
    for (const sgn of [-1, 1]) {
      const c = H * sgn, ci = c - sgn * RAIL_T;
      m.poly([bat(v, ar, c, za + RAIL_H), bat(v, ae, c, ze + RAIL_H), bat(v, ae, ci, ze + RAIL_H), bat(v, ar, ci, za + RAIL_H)], C.bridgeRailLight);
      m.face([bat(v, ar, c, za), bat(v, ae, c, ze), bat(v, ae, c, ze + RAIL_H), bat(v, ar, c, za + RAIL_H)], sgn > 0 ? C.bridgeRailDark : C.bridgeRail, { x: v.px * sgn, y: v.py * sgn, z: 0 });
      m.face([bat(v, ar, ci, za), bat(v, ae, ci, ze), bat(v, ae, ci, ze + RAIL_H), bat(v, ar, ci, za + RAIL_H)], sgn > 0 ? C.bridgeRail : C.bridgeRailDark, { x: -v.px * sgn, y: -v.py * sgn, z: 0 });
      // A post at the foot.
      const c0 = Math.min(ci, c), c1 = Math.max(ci, c);
      runBox(m, v, ae - 0.02 * s, c0 - 0.01, ae + 0.02 * s, c1 + 0.01, ze, ze + RAIL_H + 0.03, C.bridgeRailDark, { top: C.bridgeRailLight });
    }
  }
  return bakeMesh(m);
}

const BRIDGES = [], BRIDGE_POSTS = [], BRIDGE_RAMP_FEET = [], BRIDGE_NEAR = [];
function rebuildBridges() {
  BRIDGES.length = 0;
  BRIDGE_POSTS.length = 0;
  BRIDGE_RAMP_FEET.length = 0;
  BRIDGE_NEAR.length = 0;
  for (let mask = 0; mask < 16; mask++) {
    const near = new Mesh();
    BRIDGES.push(bakeMesh(buildBridge(mask, near)));
    BRIDGE_NEAR.push(bakeMesh(near));
    BRIDGE_POSTS.push(buildBridgePosts(mask));
    BRIDGE_RAMP_FEET.push(buildBridgeRampFoot(mask));
  }
}
// The ramp feet of every mask (tests, specimen tools).
export function bridgeRampFootShapes() { return BRIDGE_RAMP_FEET; }

// Paint the ramp feet of a bridge tile: the parts of its ramps that lie on
// the bank tiles. Called by the scene after every tile is drawn.
export function drawBridgeRampFoot(ctx, sx, sy, neighbors = 0) {
  drawBaked(ctx, BRIDGE_RAMP_FEET[neighbors & 15], sx, sy);
  // The near railings and ramp walls, painted with the feet (the scene's
  // second loop, before buildings and vehicles): what stands behind them
  // was painted before, what stands in front is painted after.
  drawBaked(ctx, BRIDGE_NEAR[neighbors & 15], sx, sy);
}
// The near-side meshes of every mask (tests).
export function bridgeNearShapes() { return BRIDGE_NEAR; }
// The 16 baked bridge shapes, one per neighbour mask (tests, specimen tools).
export function bridgeShapes() { return BRIDGES; }
// The railing posts of every mask, drawn at the fine detail level only.
export function bridgePostShapes() { return BRIDGE_POSTS; }

// Paint a bridge tile: the water, the deck of its neighbour mask, the lane
// markings on the deck and the tile grid. The scene calls this instead of
// drawTile for a tile with city.bridge set.
export function drawBridge(ctx, sx, sy, neighbors = 0) {
  const mask = neighbors & 15;
  const tx = Math.round((sx / HW + sy / HH) / 2), ty = Math.round((sy / HH - sx / HW) / 2);
  drawWater(ctx, sx, sy, tx, ty);
  flushGround();
  drawBaked(ctx, BRIDGES[mask], sx, sy);
  if (fineDetail(ctx)) drawBaked(ctx, BRIDGE_POSTS[mask], sx, sy);
  // Centre line on the deck, like a land road's: dashes toward each end,
  // kept on the flat part when the tile ends in a ramp (the ramp's own
  // dashes are baked into the meshes, so the line runs unbroken from one
  // bank's road over the deck and down to the other).
  const v = bridgeAxes(mask), z = BRIDGE_DECK_Z + 0.006;
  const ends = openEnds(mask);
  for (const s of [-1, 1]) {
    const open = s > 0 ? ends[0] : ends[1];
    const far = open ? RAMP_A0 - 0.02 : 0.38;
    if (far <= 0.14) continue;
    const p0 = bat(v, 0.1 * s, -LANE_W, 0), p1 = bat(v, far * s, LANE_W, 0);
    groundQuad(ctx, sx, sy, C.lane, Math.min(p0.x, p1.x), Math.min(p0.y, p1.y), Math.max(p0.x, p1.x), Math.max(p0.y, p1.y), z);
  }
  flushGround();
  if (gridVisible) {
    ctx.strokeStyle = C.grid;
    ctx.lineWidth = 1;
    diamondPath(ctx, sx, sy);
    ctx.stroke();
  }
}

// The water around a bridge, painted after every tile of the ground pass (the
// scene's second loop), so the deck's reflection may reach into the next tile
// without being covered by its water: a pale streak along the deck's near
// side (the sky seen in the water under the bridge) and shallows around the
// near pier's foot. Nothing on a tile without a bridge.
export function drawBridgeWater(ctx, sx, sy, neighbors = 0) {
  const mask = neighbors & 15;
  const v = bridgeAxes(mask);
  const H = BRIDGE_HALF;
  // The deck's reflection fades with distance from the deck.
  for (let k = 0; k < 3; k++) {
    const c0 = H + 0.01 + k * 0.1, c1 = c0 + 0.11;
    const e0 = bat(v, -0.5, c0, 0), e1 = bat(v, 0.5, c1, 0);
    groundQuad(ctx, sx, sy, hexToRgba(C.waterLight, 0.42 - k * 0.12), Math.min(e0.x, e1.x), Math.min(e0.y, e1.y), Math.max(e0.x, e1.x), Math.max(e0.y, e1.y), 0.002);
  }
  if (!bridgeCrossing(mask)) {
    // Shallows around the near pier's foot.
    const r = PIER_R + 0.1;
    const q0 = bat(v, -r, H - 0.04, 0), q1 = bat(v, r, H + r, 0);
    groundQuad(ctx, sx, sy, C.waterLight, Math.min(q0.x, q1.x), Math.min(q0.y, q1.y), Math.max(q0.x, q1.x), Math.max(q0.y, q1.y), 0.002);
  }
  flushGround();
}

// ---------- water pipes ----------

// A water pipe tile: a low capped conduit toward every connected neighbour
// (a steel-blue run with a pale skirt at the ground, so it reads on grass and
// on asphalt alike) and a round valve plate at the junction. Sixteen shapes
// are baked once per neighbour mask.

const PIPE_R = 0.075, PIPE_Z = 0.09;

// One conduit from the tile centre toward a neighbour: a chamfered box run,
// built as the faces the camera can see.
function addPipeRun(m, dx, dy, length) {
  // Perpendicular (on the ground) to the run.
  const px = -dy, py = dx;
  const L = length, w = PIPE_R, t = PIPE_R * 0.5, h = PIPE_Z;
  const at = (along, across, z) => ({ x: dx * along + px * across, y: dy * along + py * across, z });
  const body = C.waterDark, rim = C.curb, top = C.water;
  for (const sgn of [1, -1]) {
    const side = { x: px * sgn, y: py * sgn, z: 0 };
    // Pale skirt on the ground, a little wider than the body (unlit, so it
    // stays a pale rim whatever the run's direction).
    m.face([at(0, w * 1.2 * sgn, 0), at(L, w * 1.2 * sgn, 0), at(L, w * 1.2 * sgn, t * 0.5), at(0, w * 1.2 * sgn, t * 0.5)], rim, side, { flat: true });
    // Body wall.
    m.face([at(0, w * sgn, 0), at(L, w * sgn, 0), at(L, w * sgn, h - t), at(0, w * sgn, h - t)], body, side);
    // Chamfer up to the flat top.
    m.face([at(0, w * sgn, h - t), at(L, w * sgn, h - t), at(L, (w - t) * sgn, h), at(0, (w - t) * sgn, h)], body, { x: side.x * 0.7, y: side.y * 0.7, z: 0.7 });
  }
  // Flat top.
  m.face([at(0, -(w - t), h), at(L, -(w - t), h), at(L, w - t, h), at(0, w - t, h)], top, UP);
  // End cap toward the neighbour, when the run stops inside the tile.
  if (L < 0.5) {
    m.face([at(L, -w * 1.2, 0), at(L, w * 1.2, 0), at(L, w * 1.2, t * 0.5), at(L, w, t * 0.5), at(L, w, h - t), at(L, w - t, h), at(L, -(w - t), h), at(L, -w, h - t), at(L, -w, t * 0.5), at(L, -w * 1.2, t * 0.5)], body, { x: dx, y: dy, z: 0 });
  }
}

// The tool highlight of one run: a flat band a little wider than the conduit
// top, lying on it (and on its cover), pale with a lighter core. `glow` and
// `edge` are its two colours: blue for a pipe that carries water, warm for
// a dry one.
function addHighlightRun(m, dx, dy, length, glow, edge) {
  const px = -dy, py = dx, w = PIPE_R * 0.9, z = PIPE_Z + 0.012, zc = PIPE_Z + 0.016;
  const at = (along, across, zz) => ({ x: dx * along + px * across, y: dy * along + py * across, z: zz });
  m.face([at(0, -w, z), at(length, -w, z), at(length, w, z), at(0, w, z)], glow, UP, { flat: true });
  m.face([at(0, -w * 0.45, zc), at(length, -w * 0.45, zc), at(length, w * 0.45, zc), at(0, w * 0.45, zc)], edge, UP, { flat: true });
}

// The tool highlight at a junction: a pale ring with a lighter one inside.
function addHighlightJunction(m, glow, edge) {
  // Slightly wider than the valve plate: a ring, not a disc, so the plate
  // and the cover under it stay visible.
  const r = PIPE_R * 1.95, z = PIPE_Z + 0.03;
  m.cylinder(0, 0, r, z, r, z + 0.004, 10, glow, glow);
  m.cylinder(0, 0, r * 0.7, z + 0.004, r * 0.7, z + 0.008, 10, edge, edge);
}

// Junction: a faceted round valve plate, a little wider than the conduits,
// with a pale top and a darker centre bolt.
function addPipeJunction(m) {
  const r = PIPE_R * 1.7, z = PIPE_Z + 0.02;
  m.cylinder(0, 0, r, 0, r, z, 6, C.waterDeep, C.curb);
  m.cylinder(0, 0, r * 0.45, z, r * 0.45, z + 0.035, 6, C.steelDark, C.steel);
}

const PIPES = [];
// The same sixteen shapes for a pipe under a road: a flush steel strip along
// the run and a round manhole cover at the junction, flat on the asphalt, so
// the street reads as a street and the lane markings stay visible.
const COVERS = [];
// The pipe tool's highlight: the same sixteen shapes as a flat bright band
// along every run and a ring at the junction, drawn over the pipe and over
// its cover while the pipe tool is selected, so the whole network reads as
// one connected line, including the parts under the streets. A pipe that
// carries no water (no powered tower pumps into its network, or it lies
// beyond a tower's reach) gets the same shapes in warm colours, so the
// player sees where the water stops.
const HIGHLIGHT = [];
const DRY_HIGHLIGHT = [];
const PIPE_GLOW = C.pipeGlow, PIPE_GLOW_EDGE = C.pipeGlowEdge;
const PIPE_DRY = C.pipeDry, PIPE_DRY_EDGE = C.pipeDryEdge;
// The unbaked meshes of the covers, for the tests (a cover must be flat).
let COVER_MESHES = [];
function rebuildPipes() {
  PIPES.length = 0;
  COVERS.length = 0;
  HIGHLIGHT.length = 0;
  DRY_HIGHLIGHT.length = 0;
  COVER_MESHES = [];
  for (let mask = 0; mask < 16; mask++) {
    const m = new Mesh();
    const c = new Mesh();
    const h = new Mesh();
    const d = new Mesh();
    const dirs = [];
    for (let b = 1; b < 16; b <<= 1) if (mask & b) { const [dx, dy] = ROAD_STEP[b]; dirs.push([dx, dy]); }
    if (detailOn) {
      for (const [dx, dy] of dirs) addShadow(m, Math.min(0, dx * 0.5) - PIPE_R, Math.min(0, dy * 0.5) - PIPE_R, Math.max(0, dx * 0.5) + PIPE_R, Math.max(0, dy * 0.5) + PIPE_R, 0.6);
      addShadow(m, -PIPE_R * 1.9, -PIPE_R * 1.9, PIPE_R * 1.9, PIPE_R * 1.9, 0.7);
    }
    if (!dirs.length) {
      // An isolated pipe: a short stub across the tile with capped ends.
      addPipeRun(m, 1, 0, 0.3); addPipeRun(m, -1, 0, 0.3);
      addCoverRun(c, 1, 0, 0.3); addCoverRun(c, -1, 0, 0.3);
      addHighlightRun(h, 1, 0, 0.3, PIPE_GLOW, PIPE_GLOW_EDGE); addHighlightRun(h, -1, 0, 0.3, PIPE_GLOW, PIPE_GLOW_EDGE);
      addHighlightRun(d, 1, 0, 0.3, PIPE_DRY, PIPE_DRY_EDGE); addHighlightRun(d, -1, 0, 0.3, PIPE_DRY, PIPE_DRY_EDGE);
    } else {
      dirs.sort((a, b) => (a[0] + a[1]) - (b[0] + b[1]));
      for (const [dx, dy] of dirs) {
        addPipeRun(m, dx, dy, 0.5); addCoverRun(c, dx, dy, 0.5);
        addHighlightRun(h, dx, dy, 0.5, PIPE_GLOW, PIPE_GLOW_EDGE);
        addHighlightRun(d, dx, dy, 0.5, PIPE_DRY, PIPE_DRY_EDGE);
      }
    }
    addPipeJunction(m);
    addCoverJunction(c);
    addHighlightJunction(h, PIPE_GLOW, PIPE_GLOW_EDGE);
    addHighlightJunction(d, PIPE_DRY, PIPE_DRY_EDGE);
    PIPES.push(bakeMesh(m));
    COVERS.push(bakeMesh(c));
    HIGHLIGHT.push(bakeMesh(h));
    DRY_HIGHLIGHT.push(bakeMesh(d));
    COVER_MESHES.push(c);
  }
}

// Paint the water pipe of a tile: neighbors is the bitmask of connected
// pipe tiles (1 = -ty, 2 = +tx, 4 = +ty, 8 = -tx). Called after drawTile.
// On a road the pipe runs under the street and shows as a flush cover.
// `live` says whether the tile carries water (city.waterLive); a dry pipe
// gets the warm outline.
export function drawPipe(ctx, sx, sy, neighbors = 0, underRoad = false, highlight = false, live = true) {
  drawBaked(ctx, (underRoad ? COVERS : PIPES)[neighbors & 15], sx, sy);
  // While the pipe tool is selected the network is outlined, so a pipe under
  // a street shows through its cover.
  if (highlight) drawBaked(ctx, (live ? HIGHLIGHT : DRY_HIGHLIGHT)[neighbors & 15], sx, sy);
}
// The sixteen highlight shapes (tests, the specimen tools): of a pipe that
// carries water, or with `live` false of a dry one.
export function pipeHighlightShapes(live = true) { return live ? HIGHLIGHT : DRY_HIGHLIGHT; }
// The 16 baked pipe shapes, and the 16 flush covers for pipes under roads
// (tests and the specimen tools).
export function pipeShapes(underRoad = false) { return underRoad ? COVERS : PIPES; }
// The 3D meshes behind the covers (tests): every face lies on the ground.
export function pipeCoverMeshes() { return COVER_MESHES; }

// ---------- pipe covers (a pipe under a road) ----------

// A flat strip from the tile centre toward a neighbour, a little narrower
// than the conduit and a shade darker than the asphalt, with a pale rim on
// each side so it reads as a seam in the street.
function addCoverRun(m, dx, dy, length) {
  const px = -dy, py = dx;
  const w = PIPE_R * 0.8, rim = 0.012, z = 0.002;
  const quad = (across0, across1, colour) => m.face([
    { x: dx * 0 + px * across0, y: dy * 0 + py * across0, z }, { x: dx * length + px * across0, y: dy * length + py * across0, z },
    { x: dx * length + px * across1, y: dy * length + py * across1, z }, { x: dx * 0 + px * across1, y: dy * 0 + py * across1, z },
  ], colour, UP, { flat: true });
  quad(w + rim, w, C.steelDark);
  quad(-w, -(w + rim), C.steelDark);
  quad(-w, w, shade(C.road, 1.16));
}

// Junction: a round manhole cover, flat, with a steel ring and a plate one
// step lighter than the asphalt.
function addCoverJunction(m) {
  const r = PIPE_R * 1.5;
  m.cylinder(0, 0, r, 0, r, 0.003, 10, C.steelDark, C.steelDark);
  m.cylinder(0, 0, r * 0.82, 0.003, r * 0.82, 0.004, 10, shade(C.road, 1.16), shade(C.road, 1.3));
}

// ---------- low poly plants and rocks ----------

// Two visible sides of a trunk box (the top hides under the canopy): the
// wall toward +y and the wall toward +x, both seen by the camera.
function addTrunk(m, x, y, w, z0, z1) {
  m.face([{ x: x - w, y: y + w, z: z0 }, { x: x + w, y: y + w, z: z0 }, { x: x + w, y: y + w, z: z1 }, { x: x - w, y: y + w, z: z1 }], C.trunk, { x: 0, y: 1, z: 0 });
  m.face([{ x: x + w, y: y + w, z: z0 }, { x: x + w, y: y - w, z: z0 }, { x: x + w, y: y - w, z: z1 }, { x: x + w, y: y + w, z: z1 }], C.trunk, { x: 1, y: 0, z: 0 });
}

// Faceted cone (a conifer tier) with its apex at z1. Each side face gets its
// outward normal so it is lit by its direction and culled when it faces away.
function addCone(m, cx, cy, r, z0, z1, colour, sides = 6) {
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
    const p0 = { x: cx + Math.cos(a0) * r, y: cy + Math.sin(a0) * r, z: z0 };
    const p1 = { x: cx + Math.cos(a1) * r, y: cy + Math.sin(a1) * r, z: z0 };
    const apex = { x: cx, y: cy, z: z1 };
    const mid = (a0 + a1) / 2;
    m.face([p0, p1, apex], colour, outwardNormal([p0, p1, apex], { x: Math.cos(mid), y: Math.sin(mid), z: 0.3 }));
  }
}

// Conifer: a short trunk under two stacked tiers, about s tall (tile units).
function addConifer(m, x, y, s, colour, sides = 6) {
  addTrunk(m, x, y, 0.035 * s, 0, 0.32 * s);
  addCone(m, x, y, 0.27 * s, 0.2 * s, 0.62 * s, colour, sides);
  addCone(m, x, y, 0.2 * s, 0.46 * s, 0.96 * s, shade(colour, 1.06), sides);
}

// Broadleaf tree: a trunk and a faceted canopy (a flattened six-sided
// bipyramid), about 0.9 * s tall.
function addBroadleaf(m, x, y, s, colour, sides = 6) {
  addTrunk(m, x, y, 0.04 * s, 0, 0.52 * s);
  const r = 0.3 * s, ze = 0.58 * s, zt = 0.92 * s, zb = 0.36 * s;
  const ring = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    ring.push({ x: x + Math.cos(a) * r, y: y + Math.sin(a) * r, z: ze });
  }
  const top = { x, y, z: zt }, bottom = { x, y, z: zb };
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides, a = ((i + 0.5) / sides) * Math.PI * 2;
    const hint = { x: Math.cos(a), y: Math.sin(a), z: 0 };
    m.face([ring[i], ring[j], top], colour, outwardNormal([ring[i], ring[j], top], { x: hint.x, y: hint.y, z: 1 }));
    m.face([ring[j], ring[i], bottom], shade(colour, 0.94), outwardNormal([ring[j], ring[i], bottom], { x: hint.x, y: hint.y, z: -1 }));
  }
}

// Boulder: an irregular five-sided dome, h tall.
function addBoulder(m, x, y, r, h, colour) {
  const base = [], mid = [];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    const kj = 0.8 + 0.4 * hash01(i * 17 + Math.round(r * 100));
    base.push({ x: x + Math.cos(a) * r * kj, y: y + Math.sin(a) * r * kj, z: 0 });
    mid.push({ x: x + Math.cos(a + 0.25) * r * 0.7 * kj, y: y + Math.sin(a + 0.25) * r * 0.7 * kj, z: h * 0.55 });
  }
  const apex = { x: x + r * 0.15, y: y - r * 0.1, z: h };
  for (let i = 0; i < 5; i++) {
    const j = (i + 1) % 5, a = ((i + 0.5) / 5) * Math.PI * 2 + 0.3;
    const hint = { x: Math.cos(a), y: Math.sin(a), z: 0 };
    m.face([base[i], base[j], mid[j], mid[i]], colour, outwardNormal([base[i], base[j], mid[j], mid[i]], hint));
    m.face([mid[i], mid[j], apex], shade(colour, 1.05), outwardNormal([mid[i], mid[j], apex], { x: hint.x, y: hint.y, z: 1 }));
  }
}

// ---------- forest: tree clusters ----------

const FOLIAGE = [C.foliage, C.foliageLight, C.foliageDark];

// 24 baked clusters: 12 layouts (4 with two trees, 4 with three, 4 with four)
// and their mirrors. A forest tile picks one by hash; a lone tree tile (no
// forest neighbour) uses one of the two-tree layouts.
const CLUSTERS = [];
// The same clusters for small scales (under FINE_SCALE): no contact shadows
// and four-sided canopies, since a tile is then under 24 px wide.
const FAR_CLUSTERS = [];
// Six baked rock piles (two boulders each) and small lone pebbles.
const ROCKS = [];
const PEBBLES = [];

// The 12 tree layouts, built once from a fixed seed: trees apart from each
// other and inside the tile, sorted back to front (screen depth is x + y).
const LAYOUTS = (function buildLayouts() {
  let st = 0x2f6e2b1;
  const rnd = () => { st = (Math.imul(st, 1103515245) + 12345) & 0x7fffffff; return st / 0x7fffffff; };
  const sizes = [0.95, 0.8, 1.05, 0.75];
  const out = [];
  for (let v = 0; v < 12; v++) {
    const n = 2 + (v >> 2); // 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4
    const pts = [];
    for (let i = 0; i < n; i++) pts.push({ x: 0, y: 0, s: sizes[i], kind: rnd() < 0.5 ? 0 : 1, c: (rnd() * 3) | 0 });
    for (let i = 0; i < n; i++) {
      for (let tries = 0; tries < 40; tries++) {
        const px = (rnd() - 0.5) * 0.66, py = (rnd() - 0.5) * 0.66;
        const ok = pts.slice(0, i).every((q) => Math.hypot(px - q.x, py - q.y) >= 0.3);
        if (ok || tries === 39) { pts[i].x = px; pts[i].y = py; break; }
      }
    }
    pts.sort((a, b) => (a.x + a.y) - (b.x + b.y));
    out.push(pts);
  }
  return out;
})();

function clusterLayout(v, mirror) {
  const pts = LAYOUTS[v];
  if (!mirror) return pts;
  return pts.map((t) => ({ ...t, x: t.y, y: t.x })).sort((a, b) => (a.x + a.y) - (b.x + b.y));
}

// Bake every cluster, rock pile and pebble (done again when the detail level
// changes, since the contact shadows are part of the baked shapes).
function rebuildBakes() {
  CLUSTERS.length = 0;
  FAR_CLUSTERS.length = 0;
  for (let mirror = 0; mirror < 2; mirror++) {
    for (let v = 0; v < 12; v++) {
      const trees = clusterLayout(v, mirror);
      const m = new Mesh();
      // A soft shadow under each canopy, then the trees back to front. The
      // three shadow layers of all trees are grouped per layer (same colour
      // and order independent, as they are one dark colour at three alphas),
      // so they bake into three fills per tile instead of three per tree.
      if (detailOn) {
        for (let i = 3; i >= 1; i--) for (const t of trees) addShadowLayer(m, t.x - 0.2 * t.s, t.y - 0.2 * t.s, t.x + 0.2 * t.s, t.y + 0.2 * t.s, 0.8, i);
      }
      for (const t of trees) {
        if (t.kind === 0) addConifer(m, t.x, t.y, t.s, FOLIAGE[t.c]);
        else addBroadleaf(m, t.x, t.y, t.s, FOLIAGE[t.c]);
      }
      CLUSTERS.push(bakeMesh(m));
      const f = new Mesh();
      for (const t of trees) {
        if (t.kind === 0) addConifer(f, t.x, t.y, t.s, FOLIAGE[t.c], 4);
        else addBroadleaf(f, t.x, t.y, t.s, FOLIAGE[t.c], 4);
      }
      FAR_CLUSTERS.push(bakeMesh(f));
    }
  }
  ROCKS.length = 0;
  for (let v = 0; v < 6; v++) {
    const a = hash01(v * 31 + 7), b = hash01(v * 37 + 11), c = hash01(v * 41 + 13);
    const m = new Mesh();
    const x0 = -0.3 + a * 0.2, y0 = -0.2 + b * 0.2;
    if (detailOn) addShadow(m, x0 - 0.14, y0 - 0.14, x0 + 0.3, y0 + 0.3, 0.9);
    addBoulder(m, x0, y0, 0.14 + a * 0.04, 0.12 + a * 0.08, C.rock);
    addBoulder(m, x0 + 0.22 + c * 0.1, y0 + 0.18 + b * 0.1, 0.08 + c * 0.03, 0.07 + c * 0.05, C.rockLight);
    ROCKS.push(bakeMesh(m));
  }
  PEBBLES.length = 0;
  for (let v = 0; v < 4; v++) {
    const a = hash01(v * 53 + 3), b = hash01(v * 59 + 5);
    const m = new Mesh();
    if (detailOn) addShadow(m, -0.1, -0.1, 0.1, 0.1, 0.7);
    addBoulder(m, (a - 0.5) * 0.3, (b - 0.5) * 0.3, 0.06 + a * 0.03, 0.05 + a * 0.04, v % 2 ? C.rock : C.rockLight);
    PEBBLES.push(bakeMesh(m));
  }
}
rebuildBakes();
rebuildPipes();
rebuildBridges();

function drawForest(ctx, sx, sy, tx, ty) {
  const seed = seedOf(tx, ty);
  fillDiamond(ctx, sx, sy, hash01(seed + 5) < 0.7 ? C.forest : C.forestDark);
  const lone = mapTerrain && forestNeighbours(tx, ty) === 0;
  const h = hash01(seed + 1);
  const v = lone ? (h * 4) | 0 : (h * 12) | 0; // lone trees: a two-tree layout
  const mirror = hash01(seed + 2) < 0.5 ? 0 : 12;
  const far = deviceScale(ctx) < FINE_SCALE;
  drawBaked(ctx, (far ? FAR_CLUSTERS : CLUSTERS)[mirror + v], sx, sy);
}

function drawRock(ctx, sx, sy, tx, ty) {
  const seed = seedOf(tx, ty);
  fillDiamond(ctx, sx, sy, C.grass);
  if (fineDetail(ctx)) meadowPatches(ctx, sx, sy, tx, ty);
  const a = hash01(seed + 3), b = hash01(seed + 4);
  // Bare rock plates on the ground around the boulders.
  groundPoly(ctx, sx, sy, C.rockDark, [
    [-0.42 + a * 0.1, -0.3 + b * 0.1, 0.004], [0.1 + a * 0.1, -0.42, 0.004], [0.44, -0.05 + b * 0.1, 0.004],
    [0.25 - a * 0.1, 0.2, 0.004], [-0.3, 0.12 - b * 0.1, 0.004],
  ]);
  if (fineDetail(ctx)) {
    groundPoly(ctx, sx, sy, C.rock, [
      [0.05 - a * 0.1, 0.2, 0.006], [0.4, 0.1 + b * 0.1, 0.006], [0.35, 0.38, 0.006], [-0.05, 0.42, 0.006],
    ]);
  }
  drawBaked(ctx, ROCKS[(hash01(seed + 1) * 6) | 0], sx, sy);
}
