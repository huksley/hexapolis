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
//   setDetail(on)                              tufts, flowers, contact shadows
//   setMap(city)                               optional live view of the city
//          grid (terrain, zone, footprint) so a tile knows its neighbours:
//          shore bands and sand rims, sidewalks next to zoned lots, lone trees.
//
// How it is drawn. Everything that does not move is baked once per kind, never
// per position: trees, rocks, zone strips and pipes are built as meshes with
// the kit (lowpoly.js), culled against the fixed camera and stored as
// screen-relative polygons with their final shaded colours (bakeMesh), so a
// tile costs one path fill per visible face and no per-frame projection,
// normal or sorting work. Flat ground detail (grass mottling, tufts, shore
// bands, curbs, lane dashes, waves) is a handful of small polygons per tile.
// Per-tile variation comes from a deterministic hash of the tile position.
//
// Small ground detail (tufts, flowers, speckles, mottling, extra waves) is
// drawn at the high detail level only and when the camera scale is at least
// 0.75 device px per world px, so a zoomed-out map stays a clean diorama and
// stays fast.

import { TILE_W, TILE_H, TILE, ZONE, MAP_W, MAP_H } from '../sim/core.js';
import { C, ZONE_TINT, normalizeZone, SHADE } from './palette.js';
import { Mesh, hash01, shade, project, faceColour } from './lowpoly.js';

const HW = TILE_W / 2; // 32
const HH = TILE_H / 2; // 16

let animTime = 0;
export function setAnimTime(t) { animTime = Number.isFinite(t) ? t : 0; }

let gridVisible = false;
export function setGridVisible(on) { gridVisible = !!on; }

// Detail level: tufts, flowers, speckles and contact shadows. Off keeps the
// baked shapes without their shadows (rebuildBakes is defined below).
let detailOn = true;
export function setDetail(on) {
  const next = on !== false;
  if (next === detailOn) return;
  detailOn = next;
  rebuildBakes();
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
export function fillDiamond(ctx, sx, sy, colour, g = 0) {
  diamondPath(ctx, sx, sy, g);
  ctx.fillStyle = colour;
  ctx.fill();
}

// Polygon given in tile units relative to the tile centre: [[x, y, z], ...].
// z is in tile heights (0.5 = the tile's half height on screen).
function groundPoly(ctx, sx, sy, colour, pts) {
  ctx.fillStyle = colour;
  ctx.beginPath();
  let p = pts[0];
  ctx.moveTo(sx + (p[0] - p[1]) * HW, sy + (p[0] + p[1]) * HH - p[2] * HH * 2);
  for (let i = 1; i < pts.length; i++) {
    p = pts[i];
    ctx.lineTo(sx + (p[0] - p[1]) * HW, sy + (p[0] + p[1]) * HH - p[2] * HH * 2);
  }
  ctx.closePath();
  ctx.fill();
}

// Axis aligned rectangle on the ground: x0..x1 by y0..y1 in tile units.
function groundQuad(ctx, sx, sy, colour, x0, y0, x1, y1, z = 0) {
  ctx.fillStyle = colour;
  ctx.beginPath();
  ctx.moveTo(sx + (x0 - y0) * HW, sy + (x0 + y0) * HH - z * HH * 2);
  ctx.lineTo(sx + (x1 - y0) * HW, sy + (x1 + y0) * HH - z * HH * 2);
  ctx.lineTo(sx + (x1 - y1) * HW, sy + (x1 + y1) * HH - z * HH * 2);
  ctx.lineTo(sx + (x0 - y1) * HW, sy + (x0 + y1) * HH - z * HH * 2);
  ctx.closePath();
  ctx.fill();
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

// Direction from the scene toward the camera (lowpoly.js VIEW).
const CAM = { x: -1, y: -1, z: 1.2 };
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
  for (let i = 3; i >= 1; i--) {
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

// Device px per world px of the current frame's world transform, read once
// per frame (the scene calls setAnimTime before the tiles of a frame).
let lodCtx = null, lodTime = NaN, lodScale = 1;
function deviceScale(ctx) {
  if (ctx !== lodCtx || animTime !== lodTime) {
    lodCtx = ctx; lodTime = animTime;
    let s = 1;
    try { if (typeof ctx.getTransform === 'function') s = ctx.getTransform().a || 1; } catch { s = 1; }
    lodScale = s;
  }
  return lodScale;
}
// Small ground detail shows at this scale and above.
const FINE_SCALE = 0.75;

// ---------- ground: grass, flowers, sand ----------

// Per-tile grass tone: two close greens most of the time, a lighter or darker
// one now and then, all from the tile hash (no visible pattern).
function grassTone(tx, ty) {
  const h = hash01(seedOf(tx, ty));
  if (h < 0.1) return C.grassLight;
  if (h > 0.9) return C.grassDark;
  return h < 0.5 ? C.grass : C.grassAlt;
}

// A soft irregular patch of a neighbouring tone, so the lawn is never flat.
function mottling(ctx, sx, sy, seed, tone) {
  const light = tone === C.grassDark || tone === C.grassAlt;
  const colour = light ? C.grassLight : C.grassDark;
  const h = hash01(seed + 21);
  const cx = (hash01(seed + 22) - 0.5) * 0.4, cy = (hash01(seed + 23) - 0.5) * 0.4;
  const r = 0.08 + hash01(seed + 24) * 0.08;
  const pts = [];
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + h * 1.5;
    const rr = r * (0.7 + 0.5 * hash01(seed + 25 + k));
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 0.002]);
  }
  groundPoly(ctx, sx, sy, colour, pts);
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
  const tone = grassTone(tx, ty);
  fillDiamond(ctx, sx, sy, tone);
  const fine = deviceScale(ctx) >= FINE_SCALE;
  if (fine && hash01(seed + 20) < 0.45) mottling(ctx, sx, sy, seed, tone);
  const water = mapTerrain ? waterMask(tx, ty) : 0;
  if (water) {
    // A sandy bank toward the water.
    for (let s = 0; s < 4; s++) if (water & (1 << s)) edgeBand(ctx, sx, sy, C.sand, s, 0, 0.12);
  }
}

function drawSand(ctx, sx, sy, tx, ty) {
  const seed = seedOf(tx, ty);
  const fine = deviceScale(ctx) >= FINE_SCALE;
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
  const fine = deviceScale(ctx) >= FINE_SCALE;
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
  // Two layers of gentle waves: light crests drifting one way, a darker
  // ripple the other, each on its own phase.
  const t = animTime;
  const crests = fine ? 3 : 1;
  for (let i = 0; i < crests; i++) {
    const h1 = hash01(seed + 61 + i * 7), h2 = hash01(seed + 62 + i * 7), h3 = hash01(seed + 63 + i *7);
    const ph = h3 * 6.283;
    const x = (h1 - 0.5) * 0.44 + Math.sin(t * 0.45 + ph) * 0.07;
    const y = (h2 - 0.5) * 0.22 + Math.cos(t * 0.33 + ph) * 0.03;
    const len = 0.06 + h3 * 0.05;
    groundPoly(ctx, sx, sy, C.wave, [[x - len, y, 0.004], [x, y - 0.03, 0.004], [x + len, y, 0.004], [x, y + 0.03, 0.004]]);
  }
  {
    const h1 = hash01(seed + 71), h2 = hash01(seed + 72), h3 = hash01(seed + 73);
    const ph = h3 * 6.283;
    const x = (h1 - 0.5) * 0.4 + Math.cos(t * 0.3 + ph) * 0.08;
    const y = (h2 - 0.5) * 0.26 + Math.sin(t * 0.27 + ph) * 0.04;
    groundPoly(ctx, sx, sy, C.waterDark, [[x - 0.11, y, 0.003], [x, y - 0.022, 0.003], [x + 0.11, y, 0.003], [x, y + 0.022, 0.003]]);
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
        if (deviceScale(ctx) >= FINE_SCALE) flowers(ctx, sx, sy, seedOf(tx, ty));
        break;
      default: drawGrass(ctx, sx, sy, tx, ty);
    }
  }
  const z = normalizeZone(zone);
  if (z) drawZoneStrips(ctx, sx, sy, z);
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
  fillDiamond(ctx, sx, sy, SHADE[q], 1);
}

// Zone strips: low flat strips along the two upper edges of a zoned lot, in
// the zone colour, with their lit front and shaded side.
function drawZoneStrips(ctx, sx, sy, key) {
  const colour = ZONE_TINT[key];
  const w = 0.08, e = 0.5;
  const h = 0.04;
  // Top faces.
  groundQuad(ctx, sx, sy, colour, -e, -e, -e + w, e);
  groundQuad(ctx, sx, sy, colour, -e + w, -e, e, -e + w);
  // West strip's visible side (toward +x).
  groundPoly(ctx, sx, sy, shade(colour, 0.72), [[-e + w, -e, 0], [-e + w, e, 0], [-e + w, e, h], [-e + w, -e, h]]);
  // North strip's visible side (toward -y).
  groundPoly(ctx, sx, sy, shade(colour, 0.9), [[-e, -e, 0], [e, -e, 0], [e, -e, h], [-e, -e, h]]);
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
  // Lane dashes from the centre toward each connected neighbour.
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
}

// ---------- stubs (replaced by the full sections below as they land) ----------
function drawForest() {}
function drawRock() {}
function rebuildBakes() {}
