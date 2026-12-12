// Terrain tiles, buildings and vehicles for Hexapolis, drawn procedurally
// with Canvas 2D: no images, no dependencies, works offline.
//
// Contracts (PLAN.md §Renderer). All functions draw in the scene's world
// space: the scene has already applied the camera transform (pan + zoom) to
// ctx, so coordinates are unscaled pixels at zoom 1 and sprites scale with
// the camera.
//
//   drawTile(ctx, sx, sy, tile, zone, road, neighbors?)
//          (sx, sy) = center of the tile diamond. tile = TILE.*; zone = 0 |
//          1/2/3 | ZONE string; road = truthy -> road surface; neighbors is
//          an optional bitmask of connected road tiles (1 = -ty north,
//          2 = +tx east, 4 = +ty south, 8 = -tx west) used to orient the
//          lane dashes. Without it a tileable center dot is drawn instead.
//   drawBuilding(ctx, sx, sy, b, opts)
//          (sx, sy) = center of the WHOLE footprint's base diamond, i.e.
//          isoToScreen(b.x + (w - 1) / 2, b.y + (h - 1) / 2). The footprint
//          spans w tiles along +tx and h tiles along +ty from the back tile.
//          opts = { time (s), powered (bool), night (0..1), hovered, zone,
//                   abandoned (bool) }
//          - powered === false dims the sprite (and darkens windows at night)
//          - night > 0.4 lights windows of powered buildings
//          - hovered draws a highlight around the footprint
//          - abandoned (opts or b.abandoned) boards the windows up, stops the
//            smoke and greys the sprite out; abandoned lots never glow at night
//   drawVehicle(ctx, sx, sy, agent, opts)   agent = { id, kind, dir }
//          kind 'car' | 'truck' | 'ped'; dir 0=N(-ty) 1=E(+tx) 2=S(+ty) 3=W(-tx)
//   drawTileShade(ctx, sx, sy, darkness)    darkens one tile by 0..1
//   setAnimTime(t)                          optional: animates water waves
//
// Performance: a 64x64 map is ~4000 drawTile calls per frame, so tiles use a
// handful of solid fills plus one outline stroke, and nothing here allocates
// gradients or patterns per call. Colors derived from a base color are cached
// by (color, factor); per-tile detail is jittered with a position hash so no
// per-tile state is stored.

import { TILE_W, TILE_H, TILE, ZONE, ZONE_COLOR, BUILDINGS } from '../sim/core.js';

const HALF_W = TILE_W / 2; // 32
const HALF_H = TILE_H / 2; // 16
const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------

const C = {
  water: '#3f7fc4',
  wave: '#9ccdee',
  grass: '#6db04e',
  grassAlt: '#63a447',
  forest: '#4b8c3d',
  forestDark: '#2f6e2c',
  forestLight: '#5aa34a',
  sand: '#e3d39a',
  sandDark: '#cdbb80',
  rock: '#9aa0a8',
  rockLight: '#bcc1c7',
  rockDark: '#6f767e',
  flowers: ['#f26d7d', '#ffd84a', '#ffffff', '#f79a3e', '#c77dff'],
  outline: 'rgba(0,0,0,0.18)',
  curb: '#8f949b',
  asphalt: '#4a4d55',
  lane: '#f2d14b',
  shadow: 'rgba(20,30,20,0.28)',
  glass: '#a9cfe6',
  glassDim: '#8ea3b1',
  windowLit: '#ffd97a',
  windowDark: '#2a3140',
  trunk: '#6b4a2b',
};
const SIGN_COLORS = ['#d8433b', '#2f8f5b', '#e0a52d', '#3a7bd5'];
const CAR_COLORS = ['#d93a2b', '#2f6fd0', '#f2c230', '#f2f2f2', '#8c949c', '#3fae5a', '#1f2a36'];
const PED_COLORS = ['#e04a3a', '#3a7bd5', '#f0b429', '#8e44ad', '#2e8b57', '#f2f2f2'];
const SMOKE = ['rgba(120,125,130,0.55)', 'rgba(140,145,150,0.42)', 'rgba(160,165,170,0.3)', 'rgba(180,185,190,0.18)'];
const STEAM = ['rgba(245,248,250,0.75)', 'rgba(245,248,250,0.6)', 'rgba(245,248,250,0.42)', 'rgba(245,248,250,0.22)'];

// Zone id (1 residential, 2 commercial, 3 industrial) -> zone string.
const ZONE_BY_ID = { 1: ZONE.RESIDENTIAL, 2: ZONE.COMMERCIAL, 3: ZONE.INDUSTRIAL };

// Translucent zone tints, derived from ZONE_COLOR at load time.
const ZONE_TINT = {};
for (const z of Object.values(ZONE)) {
  if (ZONE_COLOR[z]) ZONE_TINT[z] = hexToRgba(ZONE_COLOR[z], 0.3);
}

// Night tile shades, quantized so no color string is built per tile.
const SHADE = [];
for (let i = 0; i <= 20; i++) SHADE.push('rgba(8,12,36,' + (i / 20 * 0.62).toFixed(3) + ')');

function hexToRgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
}

// Resolve the `zone` argument: 0 / null / undefined / ZONE.NONE -> null;
// 1|2|3 -> the matching ZONE string; a known ZONE string is returned as-is.
export function normalizeZone(zone) {
  if (!zone || zone === ZONE.NONE) return null;
  if (typeof zone === 'number') return ZONE_BY_ID[zone] || null;
  if (typeof zone === 'string' && ZONE_COLOR[zone]) return zone;
  return null;
}

// ---------------------------------------------------------------------------
// Geometry helpers (tile space: a along +tx = down-right, b along +ty = down-left)
// ---------------------------------------------------------------------------

const px = (cx, a, b) => cx + (a - b) * HALF_W;
const py = (cy, a, b, z) => cy + (a + b) * HALF_H - z;

// Filled quadrilateral given four screen points.
function quad(ctx, x1, y1, x2, y2, x3, y3, x4, y4, fill) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x3, y3);
  ctx.lineTo(x4, y4);
  ctx.closePath();
  ctx.fill();
}

// Filled triangle.
function tri(ctx, x1, y1, x2, y2, x3, y3, fill) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x3, y3);
  ctx.closePath();
  ctx.fill();
}

// Vertical wall between ground edge (a0,b0)->(a1,b1), from height z0 to z1.
function wall(ctx, cx, cy, a0, b0, a1, b1, z0, z1, fill) {
  const x0 = px(cx, a0, b0), y0 = py(cy, a0, b0, 0);
  const x1 = px(cx, a1, b1), y1 = py(cy, a1, b1, 0);
  quad(ctx, x0, y0 - z0, x1, y1 - z0, x1, y1 - z1, x0, y0 - z1, fill);
}

// Horizontal parallelogram at height z with opposite corners (a0,b0),(a1,b1).
function slab(ctx, cx, cy, a0, b0, a1, b1, z, fill) {
  quad(ctx, px(cx, a0, b0), py(cy, a0, b0, z), px(cx, a1, b0), py(cy, a1, b0, z),
    px(cx, a1, b1), py(cy, a1, b1, z), px(cx, a0, b1), py(cy, a0, b1, z), fill);
}

// Extruded box centered at tile offset (ca,cb), w x h tiles, from height z0
// to z1. Draws the lit lower-left face, the shaded lower-right face and the
// top. col = { left, right, top }.
let _maxZ = 0; // highest wall top drawn by the current sprite (derelict wash)

function boxAt(ctx, cx, cy, ca, cb, w, h, z0, z1, col, withTop = true) {
  if (z1 > _maxZ) _maxZ = z1;
  const a0 = ca - w / 2, a1 = ca + w / 2, b0 = cb - h / 2, b1 = cb + h / 2;
  wall(ctx, cx, cy, a0, b1, a1, b1, z0, z1, col.left);
  wall(ctx, cx, cy, a1, b1, a1, b0, z0, z1, col.right);
  if (withTop) slab(ctx, cx, cy, a0, b0, a1, b1, z1, col.top);
}

// Adds a rectangle on a wall face to the current path (no fill).
//   alongA  true: on the lower-left face (b = fixed), u runs along a
//           false: on the lower-right face (a = fixed), u runs along b
function faceRect(ctx, cx, cy, alongA, fixed, u0, u1, z0, z1) {
  const x0 = alongA ? px(cx, u0, fixed) : px(cx, fixed, u0);
  const y0 = alongA ? py(cy, u0, fixed, 0) : py(cy, fixed, u0, 0);
  const x1 = alongA ? px(cx, u1, fixed) : px(cx, fixed, u1);
  const y1 = alongA ? py(cy, u1, fixed, 0) : py(cy, fixed, u1, 0);
  ctx.moveTo(x0, y0 - z0);
  ctx.lineTo(x1, y1 - z0);
  ctx.lineTo(x1, y1 - z1);
  ctx.lineTo(x0, y0 - z1);
  ctx.closePath();
}

// Grid of windows in ONE fill. pick(i, j) may exclude cells.
function windowGrid(ctx, cx, cy, alongA, fixed, uMin, uMax, cols, rows, zBase, zTop, color, pick) {
  const du = (uMax - uMin) / cols, dz = (zTop - zBase) / rows;
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      if (pick && !pick(i, j)) continue;
      const u0 = uMin + i * du + du * 0.25, u1 = uMin + (i + 1) * du - du * 0.25;
      const z0 = zBase + j * dz + dz * 0.2, z1 = zBase + (j + 1) * dz - dz * 0.2;
      faceRect(ctx, cx, cy, alongA, fixed, u0, u1, z0, z1);
    }
  }
  ctx.fill();
}

// Pitched roof over a box top at height z, ridge along the a (+tx) axis
// through (ca, cb), rising `rise` pixels above the wall top.
// col = { slope, back, gable, ridge }.
function pitchedRoof(ctx, cx, cy, ca, cb, w, h, z, rise, col) {
  const aw = w / 2, bh = h / 2;
  const X = (a, b) => px(cx, ca + a, cb + b);
  const Y = (a, b, zz) => py(cy, ca + a, cb + b, zz);
  // Back slope: mostly hidden behind the ridge, but peeks above it on
  // shallow footprints, so draw it first.
  quad(ctx, X(-aw, -bh), Y(-aw, -bh, z), X(aw, -bh), Y(aw, -bh, z),
    X(aw, 0), Y(aw, 0, z + rise), X(-aw, 0), Y(-aw, 0, z + rise), col.back);
  // Front slope (faces +ty, toward the viewer's lower left).
  quad(ctx, X(-aw, bh), Y(-aw, bh, z), X(aw, bh), Y(aw, bh, z),
    X(aw, 0), Y(aw, 0, z + rise), X(-aw, 0), Y(-aw, 0, z + rise), col.slope);
  // Gable end (faces +tx, lower right).
  tri(ctx, X(aw, -bh), Y(aw, -bh, z), X(aw, bh), Y(aw, bh, z), X(aw, 0), Y(aw, 0, z + rise), col.gable);
  ctx.strokeStyle = col.ridge;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(X(-aw, 0), Y(-aw, 0, z + rise));
  ctx.lineTo(X(aw, 0), Y(aw, 0, z + rise));
  ctx.stroke();
}

// Vertical cylinder standing on ground point (x, y), radius r, z0..z1 high.
function cylinder(ctx, x, y, r, z0, z1, body, top) {
  const yb = y - z0, yt = y - z1;
  ctx.fillStyle = body;
  ctx.fillRect(x - r, yt, r * 2, yb - yt);
  ctx.beginPath();
  ctx.ellipse(x, yb, r, r * 0.5, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = top;
  ctx.beginPath();
  ctx.ellipse(x, yt, r, r * 0.5, 0, 0, TAU);
  ctx.fill();
}

// Rounded tree canopy (hexagon is cheaper than an arc and reads as round
// at this size). fillStyle must be set by the caller.
function blob(ctx, x, y, r) {
  ctx.beginPath();
  blobPath(ctx, x, y, r);
  ctx.fill();
}

// Adds a hexagon to the current path (no fill).
function blobPath(ctx, x, y, r) {
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + r * 0.5, y - r * 0.6);
  ctx.lineTo(x - r * 0.5, y - r * 0.6);
  ctx.lineTo(x - r, y);
  ctx.lineTo(x - r * 0.5, y + r * 0.6);
  ctx.lineTo(x + r * 0.5, y + r * 0.6);
  ctx.closePath();
}

// A tree with shadow and trunk, for parks and the tree building.
function tree(ctx, x, y, r, seed) {
  if (detail) {
    ctx.fillStyle = C.shadow;
    ctx.beginPath();
    ctx.ellipse(x + 2, y + 1, r * 0.9, r * 0.4, 0, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = C.trunk;
  ctx.fillRect(x - 1, y - r * 1.3, 2, r * 1.3);
  const cy = y - r * 1.6;
  ctx.fillStyle = (seed * 7 | 0) % 2 ? '#2f7d36' : '#368a3b';
  blob(ctx, x, cy, r);
  ctx.fillStyle = '#4fa347';
  blob(ctx, x - r * 0.35, cy - r * 0.3, r * 0.6);
}

// Rising smoke / steam puffs; `time` in seconds drives the animation.
function puffs(ctx, x, y, time, n, colors, rise, r0, seed) {
  for (let k = 0; k < n; k++) {
    const ph = (time * 0.3 + k / n + seed) % 1;
    const qx = x + ph * 7 + Math.sin(ph * 5 + k * 2.1) * 2;
    const qy = y - ph * rise;
    const r = r0 + ph * r0 * 1.6;
    ctx.fillStyle = colors[Math.min(colors.length - 1, (ph * colors.length) | 0)];
    ctx.beginPath();
    ctx.arc(qx, qy, r, 0, TAU);
    ctx.fill();
  }
}

// ---------------------------------------------------------------------------
// Deterministic jitter and color helpers
// ---------------------------------------------------------------------------

// Position hash in [0, 1). Keeps per-tile detail stable between frames.
function hash01(n) {
  let x = (n | 0) * 374761393 + 668265263;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  x = x ^ (x >>> 16);
  return (x >>> 0) / 4294967296;
}

// Shade a '#rrggbb' color by factor (>1 lighter, <1 darker). Cached.
const _shadeCache = new Map();
function shade(hex, f) {
  const key = hex + '|' + f;
  let v = _shadeCache.get(key);
  if (v) return v;
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  v = '#';
  for (const c of ch) {
    const s = Math.max(0, Math.min(255, Math.round(c * f))).toString(16);
    v += s.length < 2 ? '0' + s : s;
  }
  _shadeCache.set(key, v);
  return v;
}

// Face colors for an extruded box from a base color. Cached per color.
const _faceCache = new Map();
function F(base) {
  let f = _faceCache.get(base);
  if (!f) {
    f = { left: shade(base, 0.86), right: shade(base, 0.64), top: shade(base, 1.08) };
    _faceCache.set(base, f);
  }
  return f;
}

// ---------------------------------------------------------------------------
// Tiles
// ---------------------------------------------------------------------------

let animTime = 0;

// Optional: call once per frame with the scene time (seconds) to animate
// water ripples. Without it the ripples are static.
export function setAnimTime(t) {
  if (typeof t === 'number' && isFinite(t)) animTime = t;
}

function diamondPath(ctx, sx, sy) {
  ctx.beginPath();
  ctx.moveTo(sx, sy - HALF_H);
  ctx.lineTo(sx + HALF_W, sy);
  ctx.lineTo(sx, sy + HALF_H);
  ctx.lineTo(sx - HALF_W, sy);
  ctx.closePath();
}

function fillDiamond(ctx, sx, sy, fill) {
  ctx.fillStyle = fill;
  diamondPath(ctx, sx, sy);
  ctx.fill();
}

// Ground shadow under a w x h footprint, offset toward the lower right.
function groundShadow(ctx, cx, cy, w, h) {
  if (!detail) return;
  const aw = w / 2 + 0.1, bh = h / 2 + 0.1;
  quad(ctx, px(cx + 3, -aw, -aw), py(cy + 2, -aw, -aw, 0), px(cx + 3, aw, -bh), py(cy + 2, aw, -bh, 0),
    px(cx + 3, aw, bh), py(cy + 2, aw, bh, 0), px(cx + 3, -aw, bh), py(cy + 2, -aw, bh, 0), C.shadow);
}

// Draw one ground tile. See the header for the arguments.
export function drawTile(ctx, sx, sy, tile, zone, road, neighbors) {
  const key = Math.imul(Math.round(sx), 73856093) ^ Math.imul(Math.round(sy), 19349663);
  let base;
  switch (tile) {
    case TILE.WATER: base = C.water; break;
    case TILE.FOREST: base = C.forest; break;
    case TILE.SAND: base = C.sand; break;
    case TILE.ROCK: base = C.rock; break;
    case TILE.FLOWERS: base = C.grass; break;
    default: base = (Math.round(sy / HALF_H) & 1) ? C.grassAlt : C.grass; break; // checker
  }
  fillDiamond(ctx, sx, sy, base);

  switch (tile) {
    case TILE.WATER: {
      // Two light ripples per tile, jittered per tile and drifting slowly.
      const j = hash01(key) * 16 - 8;
      const drift = Math.sin(animTime * 1.3 + hash01(key + 1) * TAU) * 2;
      ctx.fillStyle = C.wave;
      ctx.fillRect(sx - 13 + j + drift, sy - 4, 9, 1);
      ctx.fillRect(sx + 1 - j * 0.5 - drift, sy + 3, 6, 1);
      break;
    }
    case TILE.FOREST: {
      // Three small canopies per tile: a dark blob plus a lighter highlight.
      const j0 = hash01(key) * 6, j1 = hash01(key + 1) * 6, j2 = hash01(key + 2) * 6;
      // Both layers are single paths with three hexagons each: two fills.
      ctx.fillStyle = C.forestDark;
      ctx.beginPath();
      blobPath(ctx, sx - 12 + j0, sy - 6, 5.5);
      blobPath(ctx, sx + 5 + j1, sy - 10, 5.5);
      blobPath(ctx, sx - 4 + j2, sy + 2, 5.5);
      ctx.fill();
      ctx.fillStyle = C.forestLight;
      ctx.beginPath();
      blobPath(ctx, sx - 13.5 + j0, sy - 7.5, 3);
      blobPath(ctx, sx + 3.5 + j1, sy - 11.5, 3);
      blobPath(ctx, sx - 5.5 + j2, sy + 0.5, 3);
      ctx.fill();
      break;
    }
    case TILE.SAND: {
      const j0 = hash01(key) * 30 - 15, j1 = hash01(key + 1) * 30 - 15;
      ctx.fillStyle = C.sandDark;
      ctx.fillRect(sx + j0, sy + hash01(key + 2) * 10 - 5, 2, 1);
      ctx.fillRect(sx + j1, sy + hash01(key + 3) * 10 - 5, 2, 1);
      break;
    }
    case TILE.ROCK: {
      // Two facets: a lit top-left plane and a dark lower-right one.
      tri(ctx, sx, sy - HALF_H, sx + HALF_W, sy, sx + 6, sy - 2, C.rockLight);
      tri(ctx, sx + HALF_W, sy, sx, sy + HALF_H, sx + 2, sy + 3, C.rockDark);
      break;
    }
    case TILE.FLOWERS: {
      // Four colored dots inside the diamond.
      for (let i = 0; i < 4; i++) {
        const dx = (hash01(key + i * 2) - 0.5) * 36;
        const dy = (hash01(key + i * 2 + 1) - 0.5) * 16;
        if (Math.abs(dx) / HALF_W + Math.abs(dy) / HALF_H > 0.85) continue;
        ctx.fillStyle = C.flowers[(hash01(key + 9 + i) * C.flowers.length) | 0];
        ctx.fillRect(sx + dx, sy + dy, 2, 2);
      }
      break;
    }
    default: break;
  }

  // Zoning: translucent tint plus four small squares along the edges.
  const z = normalizeZone(zone);
  if (z) {
    fillDiamond(ctx, sx, sy, ZONE_TINT[z]);
    ctx.fillStyle = ZONE_COLOR[z];
    ctx.fillRect(sx - 13, sy - 8, 3, 3);
    ctx.fillRect(sx + 10, sy - 8, 3, 3);
    ctx.fillRect(sx - 13, sy + 5, 3, 3);
    ctx.fillRect(sx + 10, sy + 5, 3, 3);
  }

  if (road) {
    // Curb (full diamond) + inset asphalt.
    fillDiamond(ctx, sx, sy, C.curb);
    quad(ctx, sx, sy - 13, sx + 26, sy, sx, sy + 13, sx - 26, sy, C.asphalt);
    ctx.fillStyle = C.lane;
    if (neighbors) {
      ctx.beginPath();
      if (neighbors & 10) { // east or west: dash along the a (+tx) axis
        quadPath(ctx, px(sx, -0.3, -0.04), py(sy, -0.3, -0.04, 0), px(sx, 0.3, -0.04), py(sy, 0.3, -0.04, 0),
          px(sx, 0.3, 0.04), py(sy, 0.3, 0.04, 0), px(sx, -0.3, 0.04), py(sy, -0.3, 0.04, 0));
      }
      if (neighbors & 5) { // north or south: dash along the b (+ty) axis
        quadPath(ctx, px(sx, -0.04, -0.3), py(sy, -0.04, -0.3, 0), px(sx, -0.04, 0.3), py(sy, -0.04, 0.3, 0),
          px(sx, 0.04, 0.3), py(sy, 0.04, 0.3, 0), px(sx, 0.04, -0.3), py(sy, 0.04, -0.3, 0));
      }
      ctx.fill();
    } else {
      // No neighbor info: a center dot tiles as a dashed line in any direction.
      ctx.fillRect(sx - 2, sy - 1, 4, 2);
    }
  }

  // Tile outline so the grid reads (optional: see setGridVisible).
  if (gridVisible) {
    ctx.strokeStyle = C.outline;
    ctx.lineWidth = 1;
    diamondPath(ctx, sx, sy);
    ctx.stroke();
  }
}

// Faint tile outlines on/off (player setting "Tile grid"). Off by default;
// the checkerboard already separates the tiles.
let gridVisible = false;
export function setGridVisible(on) {
  gridVisible = !!on;
}

// Ground shadows and tree shadows on/off (player setting "Detailed shadows
// and highlights"); off saves fill work on slow computers.
let detail = true;
export function setDetail(on) {
  detail = on !== false;
}

// Adds a quadrilateral to the current path (no fill).
function quadPath(ctx, x1, y1, x2, y2, x3, y3, x4, y4) {
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x3, y3);
  ctx.lineTo(x4, y4);
  ctx.closePath();
}

// Darken one tile diamond by darkness 0..1 (day/night helper for the scene).
export function drawTileShade(ctx, sx, sy, darkness) {
  if (!(darkness > 0)) return;
  const i = darkness >= 1 ? 20 : Math.round(darkness * 20);
  fillDiamond(ctx, sx, sy, SHADE[i]);
}

// ---------------------------------------------------------------------------
// Buildings
// ---------------------------------------------------------------------------

// Base pad under a building (lawn, concrete...), slightly inset.
function pad(ctx, cx, cy, w, h, fill) {
  slab(ctx, cx, cy, -w / 2 + 0.06, -h / 2 + 0.06, w / 2 - 0.06, h / 2 - 0.06, 0, fill);
}

// Window colors for the current light state.
function glassColor(o) {
  if (o.abandoned) return '#7a6a52'; // boarded up
  if (!o.night) return o.powered ? C.glass : C.glassDim;
  return o.powered ? C.windowLit : C.windowDark;
}

// Window grid on a face, handling day / night lighting: at night a stable
// random subset of windows is lit when powered, all dark otherwise.
function windowsOn(ctx, cx, cy, alongA, fixed, uMin, uMax, cols, rows, zb, zt, o, salt) {
  if (!o.night) {
    windowGrid(ctx, cx, cy, alongA, fixed, uMin, uMax, cols, rows, zb, zt, glassColor(o), null);
    return;
  }
  if (o.abandoned) {
    windowGrid(ctx, cx, cy, alongA, fixed, uMin, uMax, cols, rows, zb, zt, glassColor(o), null);
    return;
  }
  const key = o.key + salt + (alongA ? 0 : 1013);
  if (o.powered) {
    windowGrid(ctx, cx, cy, alongA, fixed, uMin, uMax, cols, rows, zb, zt, C.windowLit,
      (i, j) => hash01(key + i * 7 + j * 13) < 0.62);
  }
  // Everything that is not lit reads as dark glass.
  windowGrid(ctx, cx, cy, alongA, fixed, uMin, uMax, cols, rows, zb, zt, C.windowDark,
    (i, j) => !o.powered || hash01(key + i * 7 + j * 13) >= 0.62);
}

// Horizontal colored band around both visible faces, z0..z1.
function band(ctx, cx, cy, a1, b1, z0, z1, fill) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  faceRect(ctx, cx, cy, true, b1, -a1, a1, z0, z1);
  faceRect(ctx, cx, cy, false, a1, -b1, b1, z0, z1);
  ctx.fill();
}

const DRAW = {};

DRAW.house = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#8cc862');
  const wallH = 12 + o.density * 2;
  const walls = F(o.seed < 0.5 ? '#efe3c8' : '#e4d1b1');
  const roof = ['#b9483c', '#8a5a3c', '#5f7f9a'][(o.seed * 3) | 0];
  boxAt(ctx, cx, cy, 0, 0.05, 0.72, 0.62, 0, wallH, walls);
  pitchedRoof(ctx, cx, cy, 0, 0.05, 0.72, 0.62, wallH, 9, {
    slope: shade(roof, 1), back: shade(roof, 0.7), gable: shade(walls.right, 0.95), ridge: shade(roof, 0.55),
  });
  // Door on the lit face, window on the shaded face, chimney.
  ctx.fillStyle = C.trunk;
  ctx.beginPath();
  faceRect(ctx, cx, cy, true, 0.36, -0.22, -0.04, 0, 8);
  ctx.fill();
  ctx.fillStyle = glassColor(o);
  ctx.beginPath();
  faceRect(ctx, cx, cy, false, 0.36, 0.0, 0.2, 4, 9);
  ctx.fill();
  boxAt(ctx, cx, cy, -0.2, -0.16, 0.12, 0.12, wallH + 3, wallH + 13, F('#8d6b5a'));
};

DRAW.apartment = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b6afa2');
  const H = 30 + (o.density - 2) * 6;
  const base = o.seed < 0.5 ? '#c8744e' : '#b8694a';
  boxAt(ctx, cx, cy, 0, 0, 1.7, 1.7, 0, H, F(base));
  band(ctx, cx, cy, 0.85, 0.85, H / 2 - 1, H / 2 + 1, shade(base, 0.8));
  band(ctx, cx, cy, 0.85, 0.85, H - 2.5, H, shade(base, 1.15));
  windowsOn(ctx, cx, cy, true, 0.85, -0.75, 0.75, 3, 2, 3, H - 4, o, 1);
  windowsOn(ctx, cx, cy, false, 0.85, -0.75, 0.75, 3, 2, 3, H - 4, o, 2);
  boxAt(ctx, cx, cy, 0.45, -0.45, 0.5, 0.5, H, H + 5, F('#9a9a9a'));
};

DRAW.tower = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#aab1ba');
  const H = 58 + (o.density - 3) * 8;
  boxAt(ctx, cx, cy, 0, 0, 1.6, 1.6, 0, H, F('#7fb5d6'));
  windowsOn(ctx, cx, cy, true, 0.8, -0.72, 0.72, 4, 7, 3, H - 3, o, 3);
  windowsOn(ctx, cx, cy, false, 0.8, -0.72, 0.72, 4, 7, 3, H - 3, o, 4);
  boxAt(ctx, cx, cy, 0, 0, 1.1, 1.1, H, H + 14, F('#a9cfe6'));
  ctx.strokeStyle = '#8a9199';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, cy - H - 14);
  ctx.lineTo(cx, cy - H - 28);
  ctx.stroke();
  if (o.powered && !o.abandoned && Math.sin(o.time * 4 + o.seed * TAU) > 0) {
    ctx.fillStyle = '#ff5a4d';
    ctx.beginPath();
    ctx.arc(cx, cy - H - 28, 1.6, 0, TAU);
    ctx.fill();
  }
};

DRAW.office = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b3bcc6');
  const H = 34 + (o.density - 2) * 6;
  boxAt(ctx, cx, cy, 0, 0, 1.8, 1.8, 0, H, F('#b4bdc7'));
  for (let k = 0; k < 3; k++) {
    const z0 = 5 + k * 10;
    const litBand = o.night && o.powered && !o.abandoned && hash01(o.key + k * 17) < 0.75;
    band(ctx, cx, cy, 0.9, 0.9, z0, z0 + 5, litBand ? C.windowLit : glassColor(o));
  }
  boxAt(ctx, cx, cy, 0.45, 0.3, 0.4, 0.4, H, H + 4, F('#8e979f'));
  boxAt(ctx, cx, cy, -0.45, -0.4, 0.35, 0.35, H, H + 3, F('#8e979f'));
};

DRAW.shop = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#bdb6a8');
  const sign = SIGN_COLORS[(o.seed * SIGN_COLORS.length) | 0];
  boxAt(ctx, cx, cy, 0, 0, 0.86, 0.8, 0, 14, F('#ece5d3'));
  band(ctx, cx, cy, 0.43, 0.4, 10.5, 14, sign);
  // Display window, door, awning.
  ctx.fillStyle = glassColor(o);
  ctx.beginPath();
  faceRect(ctx, cx, cy, true, 0.4, -0.34, 0.26, 2, 9);
  ctx.fill();
  ctx.fillStyle = '#5a4634';
  ctx.beginPath();
  faceRect(ctx, cx, cy, false, 0.43, -0.02, 0.24, 0, 9);
  ctx.fill();
  quad(ctx, px(cx, -0.4, 0.4), py(cy, -0.4, 0.4, 10), px(cx, 0.4, 0.4), py(cy, 0.4, 0.4, 10),
    px(cx, 0.4, 0.58), py(cy, 0.4, 0.58, 8), px(cx, -0.4, 0.58), py(cy, -0.4, 0.58, 8), shade(sign, 0.85));
};

DRAW.mall = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#c5beb0');
  boxAt(ctx, cx, cy, 0, 0, 2.8, 2.8, 0, 20, F('#ddd6c8'));
  band(ctx, cx, cy, 1.4, 1.4, 15, 19, '#c74d3b');
  boxAt(ctx, cx, cy, 0, 0, 2.4, 0.36, 20, 24, F('#a9d8ef'));
  // Entrance near the front corner of the lit face.
  ctx.fillStyle = glassColor(o);
  ctx.beginPath();
  faceRect(ctx, cx, cy, true, 1.4, 0.15, 1.1, 0, 12);
  ctx.fill();
  ctx.fillStyle = '#7d6a55';
  ctx.fillRect(px(cx, 0.6, 1.4) - 1, py(cy, 0.6, 1.4, 12), 2, 12);
};

DRAW.warehouse = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#a9aeb5');
  boxAt(ctx, cx, cy, 0, 0, 0.9, 0.8, 0, 12, F('#9ea6ae'));
  ctx.strokeStyle = shade('#9ea6ae', 1.25);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(px(cx, -0.45, -0.15), py(cy, -0.45, -0.15, 12));
  ctx.lineTo(px(cx, 0.45, -0.15), py(cy, 0.45, -0.15, 12));
  ctx.moveTo(px(cx, -0.45, 0.15), py(cy, -0.45, 0.15, 12));
  ctx.lineTo(px(cx, 0.45, 0.15), py(cy, 0.45, 0.15, 12));
  ctx.stroke();
  band(ctx, cx, cy, 0.45, 0.4, 9, 10.5, '#e09a2d');
  // Loading door on the shaded face.
  ctx.fillStyle = '#4b5058';
  ctx.beginPath();
  faceRect(ctx, cx, cy, false, 0.45, -0.3, 0.25, 0, 8);
  ctx.fill();
};

DRAW.factory = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#9ea4ab');
  const X = (a, b) => px(cx, a, b);
  const Y = (a, b, z) => py(cy, a, b, z);
  // Chimney first so the hall hides its foot; smoke goes on top of all.
  boxAt(ctx, cx, cy, 0.6, -0.5, 0.22, 0.22, 0, 34, F('#6f7780'));
  boxAt(ctx, cx, cy, 0, 0.1, 1.8, 1.5, 0, 14, F('#8f9ba7'));
  // Sawtooth roof: three teeth along the a axis, glass on the vertical face.
  const b0 = -0.65, b1 = 0.85, tw = 1.8 / 3;
  for (let i = 0; i < 3; i++) {
    const a0 = -0.9 + i * tw, a1 = a0 + tw - 0.1;
    quad(ctx, X(a0, b0), Y(a0, b0, 14), X(a0, b1), Y(a0, b1, 14), X(a1, b1), Y(a1, b1, 22), X(a1, b0), Y(a1, b0, 22), '#c3cad1');
    wall(ctx, cx, cy, a1, b1, a1, b0, 14, 22, o.abandoned ? '#8d8378' : o.night && o.powered ? C.windowLit : '#bfe0f2');
  }
  if (o.powered && !o.abandoned) puffs(ctx, X(0.6, -0.5), Y(0.6, -0.5, 34), o.time, 3, SMOKE, 26, 3, o.seed);
};

DRAW.refinery = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b4b9bf');
  const X = (a, b) => px(cx, a, b);
  const Y = (a, b, z) => py(cy, a, b, z);
  cylinder(ctx, X(1.1, 0.6), Y(1.1, 0.6, 0), 3, 0, 30, '#8c949c', '#a9b1b8');
  // Pipes at the back, then tanks from back to front.
  ctx.strokeStyle = '#6f767d';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(X(-0.9, -0.9), Y(-0.9, -0.9, 10));
  ctx.lineTo(X(0.95, -0.9), Y(0.95, -0.9, 10));
  ctx.moveTo(X(-1.1, -0.9), Y(-1.1, -0.9, 6));
  ctx.lineTo(X(-1.1, 0.9), Y(-1.1, 0.9, 6));
  ctx.stroke();
  cylinder(ctx, X(-0.8, -0.6), Y(-0.8, -0.6, 0), 15, 0, 22, '#cfd6dc', '#e6ebef');
  cylinder(ctx, X(0.95, -0.55), Y(0.95, -0.55, 0), 11, 0, 15, '#c9d0d6', '#e0e6ea');
  cylinder(ctx, X(-0.5, 0.85), Y(-0.5, 0.85, 0), 9, 0, 12, '#d4dade', '#e9edf0');
  if (o.powered && !o.abandoned) puffs(ctx, X(1.1, 0.6), Y(1.1, 0.6, 30), o.time, 2, STEAM, 20, 2.5, o.seed);
};

// Cooling tower: tapered body, rim and dark opening.
function coolingTower(ctx, x, y, rb, rt, height, body, rim) {
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.moveTo(x - rb, y);
  ctx.lineTo(x - rt, y - height);
  ctx.lineTo(x + rt, y - height);
  ctx.lineTo(x + rb, y);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(x, y, rb, rb * 0.5, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = rim;
  ctx.beginPath();
  ctx.ellipse(x, y - height, rt, rt * 0.5, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#3a3f45';
  ctx.beginPath();
  ctx.ellipse(x, y - height, rt * 0.68, rt * 0.34, 0, 0, TAU);
  ctx.fill();
}

DRAW.coal = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#6e737a');
  const X = (a, b) => px(cx, a, b);
  const Y = (a, b, z) => py(cy, a, b, z);
  boxAt(ctx, cx, cy, 0.3, -0.5, 1.3, 0.9, 0, 14, F('#5c6168'));
  band(ctx, cx, cy, 0.95, -0.05, 11, 12.5, '#e09a2d');
  // Coal pile.
  ctx.fillStyle = '#2d2f33';
  ctx.beginPath();
  ctx.ellipse(X(-0.95, 0.75), Y(-0.95, 0.75, 0), 7, 3.5, 0, 0, TAU);
  ctx.fill();
  coolingTower(ctx, X(-0.45, 0.45), Y(-0.45, 0.45, 0), 12, 15, 28, '#b9c0c7', '#d4dade');
  coolingTower(ctx, X(0.65, 0.5), Y(0.65, 0.5, 0), 9, 11, 22, '#aeb5bc', '#c9cfd5');
  if (o.powered) {
    puffs(ctx, X(-0.45, 0.45), Y(-0.45, 0.45, 28), o.time, 3, STEAM, 26, 5, o.seed);
    puffs(ctx, X(0.65, 0.5), Y(0.65, 0.5, 22), o.time, 2, STEAM, 20, 4, o.seed + 0.5);
  }
};

DRAW.wind = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#9fa5ad');
  const H = 46;
  ctx.fillStyle = C.shadow;
  ctx.beginPath();
  ctx.ellipse(cx + 6, cy + 1, 10, 4, 0, 0, TAU);
  ctx.fill();
  quad(ctx, cx - 3.5, cy, cx - 1.5, cy - H, cx + 1.5, cy - H, cx + 3.5, cy, '#e8ecef');
  ctx.fillStyle = '#d5d9dd';
  ctx.fillRect(cx - 3, cy - H - 5, 9, 5);
  const hx = cx, hy = cy - H - 2.5;
  const ang = o.time * (o.powered ? 3 : 0.5) + o.seed * TAU;
  ctx.fillStyle = '#f7f9fa';
  ctx.beginPath();
  for (let k = 0; k < 3; k++) {
    const a = ang + (k * TAU) / 3;
    const c = Math.cos(a), s = Math.sin(a), len = 18;
    ctx.moveTo(hx - s * 2.2, hy + c * 2.2);
    ctx.lineTo(hx + c * len, hy + s * len);
    ctx.lineTo(hx + s * 2.2, hy - c * 2.2);
    ctx.closePath();
  }
  ctx.fill();
  ctx.fillStyle = '#9aa3ab';
  ctx.beginPath();
  ctx.arc(hx, hy, 2.6, 0, TAU);
  ctx.fill();
};

DRAW.solar = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b9bcb8');
  const X = (a, b) => px(cx, a, b);
  const Y = (a, b, z) => py(cy, a, b, z);
  ctx.strokeStyle = '#8fb6e8';
  ctx.lineWidth = 1;
  for (let row = 0; row < 3; row++) {
    const b = -0.62 + row * 0.62;
    // Legs.
    ctx.fillStyle = '#6b7078';
    ctx.fillRect(X(-0.6, b - 0.2) - 1, Y(-0.6, b - 0.2, 9), 2, 9);
    ctx.fillRect(X(0.6, b - 0.2) - 1, Y(0.6, b - 0.2, 9), 2, 9);
    // Tilted panel: low edge toward +b, high edge toward -b.
    quad(ctx, X(-0.85, b + 0.2), Y(-0.85, b + 0.2, 2), X(0.85, b + 0.2), Y(0.85, b + 0.2, 2),
      X(0.85, b - 0.2), Y(0.85, b - 0.2, 9), X(-0.85, b - 0.2), Y(-0.85, b - 0.2, 9), o.abandoned ? '#4a4a48' : o.powered ? '#2c4f8f' : '#3d4652');
    // Cell grid.
    ctx.beginPath();
    ctx.moveTo(X(-0.85, b), Y(-0.85, b, 5.5));
    ctx.lineTo(X(0.85, b), Y(0.85, b, 5.5));
    for (let i = 1; i < 4; i++) {
      const a = -0.85 + (1.7 * i) / 4;
      ctx.moveTo(X(a, b + 0.2), Y(a, b + 0.2, 2));
      ctx.lineTo(X(a, b - 0.2), Y(a, b - 0.2, 9));
    }
    ctx.stroke();
  }
};

DRAW.watertower = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#a7acb3');
  const H = 28;
  const X = (a, b) => px(cx, a, b);
  const Y = (a, b, z) => py(cy, a, b, z);
  ctx.strokeStyle = '#7b838b';
  ctx.lineWidth = 2;
  ctx.beginPath();
  // Four legs and two braces.
  ctx.moveTo(X(-0.32, -0.32), Y(-0.32, -0.32, 0)); ctx.lineTo(X(-0.2, -0.2), Y(-0.2, -0.2, H));
  ctx.moveTo(X(0.32, -0.32), Y(0.32, -0.32, 0)); ctx.lineTo(X(0.2, -0.2), Y(0.2, -0.2, H));
  ctx.moveTo(X(0.32, 0.32), Y(0.32, 0.32, 0)); ctx.lineTo(X(0.2, 0.2), Y(0.2, 0.2, H));
  ctx.moveTo(X(-0.32, 0.32), Y(-0.32, 0.32, 0)); ctx.lineTo(X(-0.2, 0.2), Y(-0.2, 0.2, H));
  ctx.moveTo(X(-0.29, -0.29), Y(-0.29, -0.29, 9)); ctx.lineTo(X(0.29, 0.29), Y(0.29, 0.29, 9));
  ctx.moveTo(X(0.29, -0.29), Y(0.29, -0.29, 9)); ctx.lineTo(X(-0.29, 0.29), Y(-0.29, 0.29, 9));
  ctx.stroke();
  const ty = cy - H;
  cylinder(ctx, cx, ty, 13, 0, 16, '#c4ccd2', '#d9e0e5');
  ctx.fillStyle = '#aeb7be';
  ctx.fillRect(cx - 13, ty - 8, 26, 1.5);
  tri(ctx, cx - 13, ty - 15.5, cx + 13, ty - 15.5, cx, ty - 24, '#7d6a55');
};

DRAW.fire = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b5aea1');
  // Hose tower behind the station block.
  boxAt(ctx, cx, cy, 0.55, -0.55, 0.6, 0.6, 0, 32, F('#a63b2a'));
  boxAt(ctx, cx, cy, 0, 0, 1.8, 1.8, 0, 18, F('#b8422f'));
  band(ctx, cx, cy, 0.9, 0.9, 14, 17, '#f1ebe0');
  // Two garage doors on the lit face.
  ctx.fillStyle = '#ece7dc';
  ctx.beginPath();
  faceRect(ctx, cx, cy, true, 0.9, -0.78, -0.12, 0, 11);
  faceRect(ctx, cx, cy, true, 0.9, 0.12, 0.78, 0, 11);
  ctx.fill();
  ctx.fillStyle = '#b9b2a4';
  ctx.beginPath();
  for (const u of [-0.78, 0.12]) {
    faceRect(ctx, cx, cy, true, 0.9, u, u + 0.66, 3.6, 4.2);
    faceRect(ctx, cx, cy, true, 0.9, u, u + 0.66, 7.2, 7.8);
  }
  ctx.fill();
};

DRAW.police = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b5aea1');
  boxAt(ctx, cx, cy, 0, 0, 1.8, 1.8, 0, 18, F('#e2e6ea'));
  band(ctx, cx, cy, 0.9, 0.9, 12, 15, '#2f6fd0');
  windowsOn(ctx, cx, cy, true, 0.9, -0.75, 0.75, 3, 1, 3, 10, o, 5);
  ctx.fillStyle = '#1f4f9c';
  ctx.beginPath();
  faceRect(ctx, cx, cy, false, 0.9, -0.2, 0.25, 0, 10);
  ctx.fill();
  boxAt(ctx, cx, cy, 0, -0.3, 0.9, 0.3, 18, 23, F('#2f6fd0'));
  if (o.powered && !o.abandoned && Math.sin(o.time * 6) > 0.3) {
    ctx.fillStyle = '#7fb0ff';
    ctx.beginPath();
    ctx.arc(cx, cy - 25, 2, 0, TAU);
    ctx.fill();
  }
};

DRAW.school = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b9b2a4');
  boxAt(ctx, cx, cy, 0, -0.1, 1.8, 1.5, 0, 15, F('#c99362'));
  pitchedRoof(ctx, cx, cy, 0, -0.1, 1.8, 1.5, 15, 9, { slope: '#7b5236', back: '#5e3f29', gable: '#a8764f', ridge: '#4a3121' });
  windowsOn(ctx, cx, cy, true, 0.65, -0.7, 0.7, 3, 1, 4, 11, o, 6);
  // Flag pole at the front corner with a waving flag.
  const fx = px(cx, 0.95, 0.95), fy = py(cy, 0.95, 0.95, 0);
  ctx.strokeStyle = '#8a9199';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(fx, fy);
  ctx.lineTo(fx, fy - 34);
  ctx.stroke();
  const wave = Math.sin(o.time * 5) * 1.5;
  quad(ctx, fx, fy - 34, fx + 9, fy - 32.5 + wave, fx + 9, fy - 28 + wave, fx, fy - 27, '#d94b3a');
};

DRAW.hospital = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#c3c6ca');
  boxAt(ctx, cx, cy, 0, 0, 2.8, 2.8, 0, 30, F('#eef1f4'));
  windowsOn(ctx, cx, cy, true, 1.4, -1.2, 1.2, 4, 3, 4, 27, o, 7);
  windowsOn(ctx, cx, cy, false, 1.4, -1.2, 1.2, 4, 3, 4, 27, o, 8);
  // Red cross on the shaded face.
  ctx.fillStyle = '#e23b31';
  ctx.beginPath();
  faceRect(ctx, cx, cy, false, 1.4, -0.18, 0.18, 12, 26);
  faceRect(ctx, cx, cy, false, 1.4, -0.6, 0.6, 16.5, 21.5);
  ctx.fill();
  slab(ctx, cx, cy, -0.55, -0.14, 0.55, 0.14, 30.5, '#e23b31');
  slab(ctx, cx, cy, -0.14, -0.55, 0.14, 0.55, 30.5, '#e23b31');
  // Entrance canopy.
  quad(ctx, px(cx, 0.1, 1.4), py(cy, 0.1, 1.4, 10), px(cx, 1.0, 1.4), py(cy, 1.0, 1.4, 10),
    px(cx, 1.0, 1.7), py(cy, 1.0, 1.7, 10), px(cx, 0.1, 1.7), py(cy, 0.1, 1.7, 10), '#cfd4d9');
};

DRAW.park = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#7fc75a');
  const X = (a, b) => px(cx, a, b);
  const Y = (a, b, z) => py(cy, a, b, z);
  // Path from the front corner toward the middle.
  slab(ctx, cx, cy, -0.3, 0.7, 0.95, 0.95, 0, '#d9cfae');
  // Pond.
  ctx.fillStyle = '#4f93d1';
  ctx.beginPath();
  ctx.ellipse(X(0.4, 0.3), Y(0.4, 0.3, 0), 13, 6.5, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#86bde8';
  ctx.beginPath();
  ctx.ellipse(X(0.3, 0.2), Y(0.3, 0.2, 0), 6, 2.5, 0, 0, TAU);
  ctx.fill();
  const spots = [[-0.65, -0.65], [0.65, -0.55], [-0.65, 0.1], [-0.1, -0.75], [0.75, 0.75]];
  for (let i = 0; i < spots.length; i++) {
    const [a, b] = spots[i];
    tree(ctx, X(a, b), Y(a, b, 0), 5.5, o.seed + i * 0.37);
  }
};

DRAW.plaza = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#cfc8ba');
  ctx.strokeStyle = '#b8b0a0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - 28, cy);
  ctx.lineTo(cx + 28, cy);
  ctx.moveTo(cx, cy - 14);
  ctx.lineTo(cx, cy + 14);
  ctx.stroke();
  // Fountain.
  ctx.fillStyle = '#a9a396';
  ctx.beginPath();
  ctx.ellipse(cx, cy, 9, 4.5, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#5aa3e0';
  ctx.beginPath();
  ctx.ellipse(cx, cy, 7, 3.3, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#c9c2b4';
  ctx.fillRect(cx - 1.5, cy - 6, 3, 6);
  const jet = 9 + Math.sin(o.time * 3) * 1.5;
  ctx.strokeStyle = '#cfe9f8';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 6);
  ctx.lineTo(cx, cy - 6 - jet);
  ctx.stroke();
  ctx.fillStyle = '#e3f3fb';
  ctx.beginPath();
  ctx.arc(cx - 2.5, cy - 4 - jet * 0.6, 1.2, 0, TAU);
  ctx.arc(cx + 2.5, cy - 4 - jet * 0.6, 1.2, 0, TAU);
  ctx.fill();
};

DRAW.tree = (ctx, cx, cy, w, h, o) => {
  tree(ctx, cx, cy + 3, 8, o.seed);
};

const TYPE_INDEX = {};
Object.keys(BUILDINGS).forEach((k, i) => { TYPE_INDEX[k] = i + 1; });

// Draw a building. See the header for the arguments and conventions.

// ---- San Francisco landmarks (first silhouettes; see PLAN.md "Landmarks") ----
// Each is recognisable by its outline alone: a tapered spire, a round tower
// on a hill, a long arcade with a clock tower, a row of painted gables, a
// rotunda under a dome, a glass high-rise with a crown. Scale follows the
// footprint; `o.seed` varies small details only.

const LM_WHITE_HEX = '#f7f3ea', LM_STONE_HEX = '#d9cdb4';
const LM = {
  cream: F('#f1e6cf'),
  white: F('#f7f3ea'),
  stone: F('#d9cdb4'),
  stoneDark: F('#bfb096'),
  copper: '#5f9a8c',
  copperDark: '#3f7468',
  gold: '#d8b24a',
  glass: '#8fb8d8',
  glassDark: '#5d84a6',
  brickRed: '#a8453a',
  brickDark: '#7e332b',
  ink: '#2a3140',
};

DRAW.transamerica = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#cfc9bd');
  // A 2x2 tapering white tower: a tall slab that steps in four times to a
  // spire, with vertical window bands on both faces.
  const H = 96;
  const tiers = [[1.0, 0], [0.78, 0.22], [0.58, 0.46], [0.4, 0.68]];
  for (const [s, f] of tiers) {
    const z0 = H * f, z1 = H * (f + 0.24);
    boxAt(ctx, cx, cy, 0, 0, s, s, z0, z1, F(LM_WHITE_HEX));
    windowsOn(ctx, cx, cy, true, s / 2, -s / 2 + 0.08, s / 4, 6, Math.max(1, (z1 - z0) / 7) | 0, z0 + 2, z1 - 3, o, 11);
    windowsOn(ctx, cx, cy, false, s / 2, -s / 2 + 0.08, s / 4, 6, Math.max(1, (z1 - z0) / 7) | 0, z0 + 2, z1 - 3, o, 17);
  }
  boxAt(ctx, cx, cy, 0, 0, 0.26, 0.26, H * 0.92, H, LM.stone);
  ctx.fillStyle = LM.ink;
  ctx.fillRect(cx - 1, cy - H - 14, 2, 14);
};

DRAW.coit = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#9fbf74');
  // A 1x1 fluted concrete column with a wider crown on a stepped base.
  boxAt(ctx, cx, cy, 0, 0, 0.9, 0.9, 0, 4, LM.stone);
  cylinder(ctx, cx, cy, 8, 4, 40, '#efe6d6', '#e3d8c3');
  ctx.fillStyle = '#d6cbb5';
  for (let i = -3; i <= 3; i++) ctx.fillRect(cx + i * 2.2 - 0.5, cy - 40, 1, 36);
  // Windows: two narrow slits on each side.
  ctx.fillStyle = o.night && o.powered ? C.windowLit : C.glassDim;
  ctx.fillRect(cx - 5, cy - 30, 2, 8);
  ctx.fillRect(cx + 3, cy - 30, 2, 8);
  cylinder(ctx, cx, cy, 10, 40, 45, '#f4ecdd', '#e3d8c3');
  cylinder(ctx, cx, cy, 6.5, 45, 49, '#efe6d6', '#d6cbb5');
  ctx.fillStyle = LM.ink;
  ctx.fillRect(cx - 1, cy - 56, 2, 7);
};

DRAW.ferry = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#cfc9bd');
  // A 3x1 arcade in white stone with the clock tower rising from the middle.
  boxAt(ctx, cx, cy, 0, 0, 1.0, 0.86, 0, 22, F(LM_WHITE_HEX));
  windowsOn(ctx, cx, cy, true, 0.43, -0.42, 0.42, 8, 2, 3, 19, o, 23);
  windowsOn(ctx, cx, cy, false, 0.5, -0.38, 0.38, 2, 2, 3, 19, o, 29);
  boxAt(ctx, cx, cy, 0, -0.1, 0.34, 0.34, 22, 48, F(LM_WHITE_HEX));
  windowsOn(ctx, cx, cy, true, 0.07, -0.14, 0.14, 2, 3, 24, 45, o, 31);
  boxAt(ctx, cx, cy, 0, -0.1, 0.42, 0.42, 48, 52, LM.stone);
  // Clock face on the south-west face and the green pediment.
  ctx.fillStyle = '#f7f3ea';
  ctx.beginPath(); ctx.arc(px(cx, 0, 0.07), py(cy, 0, 0.07, 36), 3.5, 0, TAU); ctx.fill();
  ctx.strokeStyle = LM.ink; ctx.lineWidth = 0.8; ctx.stroke();
  ctx.fillStyle = '#3f7468';
  ctx.beginPath();
  ctx.moveTo(cx - 8, cy - 52); ctx.lineTo(cx, cy - 62); ctx.lineTo(cx + 8, cy - 52);
  ctx.closePath(); ctx.fill();
};

DRAW.paintedladies = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#9fbf74');
  // A row of four tall Victorian houses, each a cuboid with a pitched roof.
  const cols = ['#c94f6d', '#4f8fc9', '#e0a52d', '#5aa17f'];
  for (let i = 0; i < 4; i++) {
    const u = -0.36 + i * 0.24;
    boxAt(ctx, cx, cy, u, 0.05, 0.2, 0.5, 0, 18, F(cols[i]));
    windowsOn(ctx, cx, cy, true, 0.3, u - 0.08, u + 0.08, 1, 3, 2, 16, o, 37 + i);
    pitchedRoof(ctx, cx, cy, u, 0.05, 0.2, 0.5, 18, 6, { slope: F('#fff4e0').left, back: F('#fff4e0').right, gable: '#fff4e0', ridge: '#fff4e0' });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(px(cx, u, 0.3) - 1.5, cy - 9, 3, 8); // door
  }
};

DRAW.palace = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b7cf93');
  // Colonnades on each side of a rotunda under a dome.
  for (const s of [-1, 1]) {
    boxAt(ctx, cx, cy, s * 0.55, 0.2, 0.5, 0.14, 0, 14, F(LM_STONE_HEX), false);
    for (let k = -1; k <= 1; k++) {
      boxAt(ctx, cx, cy, s * 0.55 + k * 0.14, 0.2, 0.06, 0.16, 0, 14, F('#efe6d6'), false);
    }
    ctx.fillStyle = '#e3d8c3';
    ctx.fillRect(px(cx, s * 0.55, 0.27) - 6, cy - 14, 12, 2);
  }
  boxAt(ctx, cx, cy, 0, 0, 0.62, 0.62, 0, 6, LM.stone);
  cylinder(ctx, cx, cy, 9, 6, 24, '#efe6d6', '#e3d8c3');
  ctx.fillStyle = o.night && o.powered ? C.windowLit : C.glassDim;
  for (const dx of [-4, 0, 4]) ctx.fillRect(cx + dx, cy - 20, 2, 8);
  ctx.fillStyle = '#c9a24a';
  ctx.beginPath(); ctx.ellipse(cx, cy - 24, 10, 8, 0, Math.PI, 0); ctx.fill();
  ctx.fillStyle = '#8c7a3a';
  ctx.fillRect(cx - 1, cy - 40, 2, 8);
};

DRAW.salesforce = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#cfc9bd');
  // A 3x3 glass high-rise that tapers in five steps to a rounded, lit crown.
  const H = 128;
  const tiers = [[1.0, 0], [0.86, 0.3], [0.72, 0.52], [0.58, 0.7], [0.42, 0.84]];
  for (const [sc, f] of tiers) {
    const z0 = H * f, z1 = H * (f + 0.2);
    boxAt(ctx, cx, cy, 0, 0, sc, sc, z0, z1, F('#8fb8d8'));
    const rows = Math.max(1, ((z1 - z0) / 6) | 0);
    windowsOn(ctx, cx, cy, true, sc / 2, -sc / 2 + 0.1, sc / 2 - 0.1, 7, rows, z0 + 2, z1 - 3, o, 41);
    windowsOn(ctx, cx, cy, false, sc / 2, -sc / 2 + 0.1, sc / 2 - 0.1, 7, rows, z0 + 2, z1 - 3, o, 43);
  }
  ctx.fillStyle = o.night ? '#e9f1f6' : '#cfd9e2';
  ctx.beginPath(); ctx.ellipse(cx, cy - H, 15, 6, 0, Math.PI, 0); ctx.fill();
  ctx.strokeStyle = '#cfd9e2'; ctx.lineWidth = 1;
  for (let i = -2; i <= 2; i++) {
    ctx.beginPath(); ctx.moveTo(cx + i * 7, cy - 4); ctx.lineTo(cx + i * 3, cy - H + 2); ctx.stroke();
  }
};


export function drawBuilding(ctx, sx, sy, b, opts = {}) {
  if (!b) return;
  const type = b.type || 'house';
  const spec = BUILDINGS[type] || BUILDINGS.house;
  const w = b.w || spec.w || 1;
  const h = b.h || spec.h || 1;
  const powered = opts.powered !== undefined ? opts.powered !== false : b.powered !== false;
  const abandoned = opts.abandoned !== undefined ? opts.abandoned !== false : b.abandoned === true;
  const o = {
    time: typeof opts.time === 'number' ? opts.time : 0,
    powered,
    abandoned,
    night: !abandoned && typeof opts.night === 'number' ? opts.night > 0.4 : false,
    zone: normalizeZone(opts.zone),
    density: b.density || spec.density || 1,
    key: Math.imul((b.x | 0) + 1, 911) ^ Math.imul((b.y | 0) + 1, 373) ^ Math.imul(TYPE_INDEX[type] || 0, 83492791),
  };
  o.seed = hash01(o.key);

  ctx.save();
  if (!powered && spec.power < 0 && !abandoned) {
    // Unpowered consumer: dim the whole sprite (its owner is out of power).
    ctx.globalAlpha = (typeof ctx.globalAlpha === 'number' ? ctx.globalAlpha : 1) * 0.55;
  }

  if (opts.hovered) {
    slab(ctx, sx, sy, -w / 2, -h / 2, w / 2, h / 2, 0, 'rgba(255,255,255,0.22)');
    ctx.strokeStyle = '#fff6b0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px(sx, -w / 2, -h / 2), py(sy, -w / 2, -h / 2, 0));
    ctx.lineTo(px(sx, w / 2, -h / 2), py(sy, w / 2, -h / 2, 0));
    ctx.lineTo(px(sx, w / 2, h / 2), py(sy, w / 2, h / 2, 0));
    ctx.lineTo(px(sx, -w / 2, h / 2), py(sy, -w / 2, h / 2, 0));
    ctx.closePath();
    ctx.stroke();
  }
  groundShadow(ctx, sx, sy, w, h);
  _maxZ = 0;
  const fn = DRAW[type] || DRAW.house;
  fn(ctx, sx, sy, w, h, o);
  if (abandoned) derelictWash(ctx, sx, sy, w, h, _maxZ);
  ctx.restore();
}

// Greys out an abandoned building: a translucent grey prism over everything
// the sprite drew (footprint lifted to its tallest wall), so the colors read
// faded and boarded without per-type color tables.
function derelictWash(ctx, cx, cy, w, h, z) {
  const g = 'rgba(96,92,84,0.42)';
  const a0 = -w / 2 + 0.04, a1 = w / 2 - 0.04, b0 = -h / 2 + 0.04, b1 = h / 2 - 0.04;
  wall(ctx, cx, cy, a0, b1, a1, b1, 0, z, g);
  wall(ctx, cx, cy, a1, b1, a1, b0, 0, z, g);
  slab(ctx, cx, cy, a0, b0, a1, b1, z, g);
}

// ---------------------------------------------------------------------------
// Vehicles and pedestrians
// ---------------------------------------------------------------------------

// Draw a traffic agent at ground position (sx, sy). See the header.
export function drawVehicle(ctx, sx, sy, agent, opts = {}) {
  if (!agent) return;
  const kind = agent.kind || 'car';
  const dir = agent.dir | 0;
  const time = typeof opts.time === 'number' ? opts.time : 0;
  const id = agent.id | 0;
  const alongA = dir === 1 || dir === 3; // travelling along the a (+tx) axis
  const sign = dir === 1 || dir === 2 ? 1 : -1; // +1 toward +a / +b
  ctx.save();
  if (kind === 'ped') {
    const bob = Math.sin(time * 8 + id) * 0.6;
    const x = sx, y = sy + bob;
    ctx.fillStyle = C.shadow;
    ctx.beginPath();
    ctx.ellipse(x, sy + 1, 3, 1.5, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = PED_COLORS[Math.abs(id) % PED_COLORS.length];
    ctx.fillRect(x - 1.5, y - 6, 3, 5);
    ctx.fillStyle = '#f0c9a5';
    ctx.beginPath();
    ctx.arc(x, y - 7.5, 1.8, 0, TAU);
    ctx.fill();
  } else if (kind === 'truck') {
    const color = CAR_COLORS[Math.abs(id) % CAR_COLORS.length];
    ctx.fillStyle = C.shadow;
    ctx.beginPath();
    ctx.ellipse(sx + 2, sy + 1, alongA ? 11 : 6, alongA ? 6 : 11, 0, 0, TAU);
    ctx.fill();
    // Cab in front, container behind (swap the axes for b-axis travel).
    const place = (fwd, len, wid, z0, z1, col) => alongA
      ? boxAt(ctx, sx, sy, fwd, 0, len, wid, z0, z1, col)
      : boxAt(ctx, sx, sy, 0, fwd, wid, len, z0, z1, col);
    place(-sign * 0.08, 0.38, 0.26, 0, 9, F('#e8e8e8'));
    place(sign * 0.25, 0.22, 0.25, 0, 7, F(color));
    place(sign * 0.25, 0.14, 0.22, 7, 9, F(color));
  } else {
    const color = CAR_COLORS[Math.abs(id) % CAR_COLORS.length];
    ctx.fillStyle = C.shadow;
    ctx.beginPath();
    ctx.ellipse(sx + 2, sy + 1, alongA ? 9 : 5, alongA ? 5 : 9, 0, 0, TAU);
    ctx.fill();
    const faces = F(color);
    if (alongA) {
      boxAt(ctx, sx, sy, 0, 0, 0.44, 0.22, 0, 4.5, faces);
      boxAt(ctx, sx, sy, -sign * 0.03, 0, 0.24, 0.2, 4.5, 7.5, { left: shade(color, 0.75), right: shade(color, 0.55), top: '#c7e0ef' });
    } else {
      boxAt(ctx, sx, sy, 0, 0, 0.22, 0.44, 0, 4.5, faces);
      boxAt(ctx, sx, sy, 0, -sign * 0.03, 0.2, 0.24, 4.5, 7.5, { left: shade(color, 0.75), right: shade(color, 0.55), top: '#c7e0ef' });
    }
  }
  ctx.restore();
}
