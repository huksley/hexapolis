// Geometry helpers — part of the renderer split out of draw.js (see draw.js for
// the public contracts). Tile space: a along +tx = down-right, b along +ty = down-left.

import { TILE_W, TILE_H } from '../sim/core.js';
import { C } from './palette.js';

const HALF_W = TILE_W / 2; // 32
const HALF_H = TILE_H / 2; // 16
const TAU = Math.PI * 2;
let _maxZ = 0; // highest wall top drawn by the current sprite (derelict wash)
// Geometry helpers (tile space: a along +tx = down-right, b along +ty = down-left)
// ---------------------------------------------------------------------------

export const px = (cx, a, b) => cx + (a - b) * HALF_W;
export const py = (cy, a, b, z) => cy + (a + b) * HALF_H - z;

// Pixel grid: the scene draws world units at half scale, so one art pixel
// is 2 world units. Round every sprite coordinate to a whole art pixel
// (an even world number) before filling, or the edge is anti-aliased.
export const snap = (v) => Math.round(v / 2) * 2;

// Filled quadrilateral given four screen points.
export function quad(ctx, x1, y1, x2, y2, x3, y3, x4, y4, fill) {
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
export function tri(ctx, x1, y1, x2, y2, x3, y3, fill) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x3, y3);
  ctx.closePath();
  ctx.fill();
}

// Vertical wall between ground edge (a0,b0)->(a1,b1), from height z0 to z1.
export function wall(ctx, cx, cy, a0, b0, a1, b1, z0, z1, fill) {
  const x0 = px(cx, a0, b0), y0 = py(cy, a0, b0, 0);
  const x1 = px(cx, a1, b1), y1 = py(cy, a1, b1, 0);
  quad(ctx, x0, y0 - z0, x1, y1 - z0, x1, y1 - z1, x0, y0 - z1, fill);
}

// Horizontal parallelogram at height z with opposite corners (a0,b0),(a1,b1).
export function slab(ctx, cx, cy, a0, b0, a1, b1, z, fill) {
  quad(ctx, px(cx, a0, b0), py(cy, a0, b0, z), px(cx, a1, b0), py(cy, a1, b0, z),
    px(cx, a1, b1), py(cy, a1, b1, z), px(cx, a0, b1), py(cy, a0, b1, z), fill);
}

// Extruded box centered at tile offset (ca,cb), w x h tiles, from height z0
// to z1. Draws the lit lower-left face, the shaded lower-right face and the
// top. col = { left, right, top }.

export function boxAt(ctx, cx, cy, ca, cb, w, h, z0, z1, col, withTop = true) {
  if (z1 > _maxZ) _maxZ = z1;
  const a0 = ca - w / 2, a1 = ca + w / 2, b0 = cb - h / 2, b1 = cb + h / 2;
  wall(ctx, cx, cy, a0, b1, a1, b1, z0, z1, col.left);
  wall(ctx, cx, cy, a1, b1, a1, b0, z0, z1, col.right);
  if (withTop) slab(ctx, cx, cy, a0, b0, a1, b1, z1, col.top);
}

// Adds a rectangle on a wall face to the current path (no fill).
//   alongA  true: on the lower-left face (b = fixed), u runs along a
//           false: on the lower-right face (a = fixed), u runs along b
export function faceRect(ctx, cx, cy, alongA, fixed, u0, u1, z0, z1) {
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
export function windowGrid(ctx, cx, cy, alongA, fixed, uMin, uMax, cols, rows, zBase, zTop, color, pick) {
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
export function pitchedRoof(ctx, cx, cy, ca, cb, w, h, z, rise, col) {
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
export function cylinder(ctx, x, y, r, z0, z1, body, top) {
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
export function blob(ctx, x, y, r) {
  ctx.beginPath();
  blobPath(ctx, x, y, r);
  ctx.fill();
}

// Adds a hexagon to the current path (no fill).
export function blobPath(ctx, x, y, r) {
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + r * 0.5, y - r * 0.6);
  ctx.lineTo(x - r * 0.5, y - r * 0.6);
  ctx.lineTo(x - r, y);
  ctx.lineTo(x - r * 0.5, y + r * 0.6);
  ctx.lineTo(x + r * 0.5, y + r * 0.6);
  ctx.closePath();
}

// A tree with shadow and trunk, for parks and the tree building.
export function tree(ctx, x, y, r, seed) {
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
export function puffs(ctx, x, y, time, n, colors, rise, r0, seed) {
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
export function hash01(n) {
  let x = (n | 0) * 374761393 + 668265263;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  x = x ^ (x >>> 16);
  return (x >>> 0) / 4294967296;
}

// Shade a '#rrggbb' color by factor (>1 lighter, <1 darker). Cached.
const _shadeCache = new Map();
export function shade(hex, f) {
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
export function F(base) {
  let f = _faceCache.get(base);
  if (!f) {
    f = { left: shade(base, 0.86), right: shade(base, 0.64), top: shade(base, 1.08) };
    _faceCache.set(base, f);
  }
  return f;
}

// ---------------------------------------------------------------------------
// Tiles
export function maxZ() { return _maxZ; }
export function resetMaxZ() { _maxZ = 0; }

// Ground shadows and tree shadows on/off (player setting "Detailed shadows
// and highlights"); off saves fill work on slow computers.
let detail = true;
export function setDetail(on) {
  detail = on !== false;
}

// Ground shadow under a w x h footprint, offset toward the lower right.
export function groundShadow(ctx, cx, cy, w, h) {
  if (!detail) return;
  const aw = w / 2 + 0.1, bh = h / 2 + 0.1;
  quad(ctx, px(cx + 3, -aw, -aw), py(cy + 2, -aw, -aw, 0), px(cx + 3, aw, -bh), py(cy + 2, aw, -bh, 0),
    px(cx + 3, aw, bh), py(cy + 2, aw, bh, 0), px(cx + 3, -aw, bh), py(cy + 2, -aw, bh, 0), C.shadow);
}

