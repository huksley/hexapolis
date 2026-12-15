// Low poly kit: small procedural meshes projected with the fixed isometric
// camera and flat-shaded from one light. Art direction:
// .agents/skills/lowpoly-iso/SKILL.md
//
// World space: x and y on the ground (tile units, 1 tile = 1), z up (1 = one
// tile's half height, 16 world px). The scene has already applied the camera
// transform, so this module draws in world pixels at zoom 1: a tile diamond
// is 64x32 and its centre is at ((x - y) * 32, (x + y) * 16).
//
//   const m = new Mesh(colour);           // faces collected in 3D
//   m.box(cx, cy, 0, 0, w, h, z0, z1);    // axis aligned box on the ground
//   m.gable(cx, cy, 0, 0, w, h, z, rise); // pitched roof, ridge along x
//   m.cylinder(cx, cy, r, z0, z1, n);     // faceted cylinder / cone (n sides)
//   m.quad(p1, p2, p3, p4);               // any planar face (3D points)
//   m.draw(ctx, { x: sx, y: sy, light: 1 }); // project, sort and paint
//
// Faces are sorted back to front by their average depth ((x + y) of their
// points, then z), so a convex volume draws correctly and several volumes in
// one mesh overlap correctly. Shading is per face from its normal against a
// light from the upper left-front, with three tones per colour (base, light,
// dark) mixed continuously; the result is a clean, readable low poly look
// with no outlines.

import { C } from './palette.js';

export const TILE_W = 64;
export const TILE_H = 32;
const HW = TILE_W / 2; // 32
const HH = TILE_H / 2; // 16

// Light direction (from the surface toward the light). The camera is on
// the +x, +y side, so the two visible walls of a box are y = y1 (lower
// left on screen) and x = x1 (lower right). The light comes from the upper
// left front: the left wall (normal +y) is lit, the right wall (normal +x)
// is in shade, the top is brightest.
const LIGHT = normalise({ x: -0.2, y: 0.45, z: 0.9 });

function normalise(v) {
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / l, y: v.y / l, z: v.z / l };
}

// Screen position of a 3D point relative to the mesh origin (sx, sy).
export function project(p, sx, sy) {
  return { x: sx + (p.x - p.y) * HW, y: sy + (p.x + p.y) * HH - p.z * HH * 2 };
}

// Colour of a face: the base colour darkened by how far the face normal
// turns away from the light. A face straight at the light keeps the base
// colour (k = 1); ambient floor 0.58.
export function faceColour(base, normal) {
  const d = Math.max(0, normal.x * LIGHT.x + normal.y * LIGHT.y + normal.z * LIGHT.z);
  const k = 0.58 + 0.42 * (d / LIGHT.z);
  return k >= 1 ? base : shade(base, k);
}

// View direction (from the scene toward the camera): with this projection
// (x = (px - py) * HW, y = (px + py) * HH) the camera sits on the +x, +y
// side, above the scene.
const VIEW = normalise({ x: 1, y: 1, z: 1.2 });

// Normal of a planar polygon (Newell's method), normalised and flipped to
// point toward the camera, so a face is lit the same whatever its winding.
export function faceNormal(points) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  }
  const n = normalise({ x: nx, y: ny, z: nz });
  return n.x * VIEW.x + n.y * VIEW.y + n.z * VIEW.z >= 0 ? n : { x: -n.x, y: -n.y, z: -n.z };
}

// A mesh is a list of faces in tile units around an origin. Faces are added
// in any order; draw() sorts them.
export class Mesh {
  constructor() {
    this.faces = [];
  }

  // A flat polygon from 3D points [{x, y, z}], with a colour. `force` draws
  // the face even when it faces away from the camera (back faces of open
  // shapes); by default a face is kept whatever its orientation, since the
  // fixed camera sees only the top and the two front sides of a box, and
  // builders below skip the hidden ones themselves.
  poly(points, colour, opts = {}) {
    this.faces.push({ points, colour, ...opts });
    return this;
  }

  // Same as poly(), with the face normal given (unit vector): the builders
  // use it so shading never depends on the polygon's winding.
  face(points, colour, normal, opts = {}) {
    this.faces.push({ points, colour, normal, ...opts });
    return this;
  }

  // Axis aligned box from (x0, y0) to (x1, y1) on the ground, from z0 to z1.
  // Draws the two walls the camera sees and the top: the left wall at
  // y = y1 (lit) and the right wall at x = x1 (shaded). `sides` may give a
  // colour per face: { top, left (y = y1, lit), right (x = x1, shaded) }.
  // The two hidden walls (y0 and x0) are never drawn.
  box(x0, y0, x1, y1, z0, z1, colour, sides = {}) {
    const c = sides;
    // left wall y = y1: lit
    this.face([{ x: x1, y: y1, z: z0 }, { x: x0, y: y1, z: z0 }, { x: x0, y: y1, z: z1 }, { x: x1, y: y1, z: z1 }], c.left || colour, { x: 0, y: 1, z: 0 });
    // right wall x = x1: shaded
    this.face([{ x: x1, y: y0, z: z0 }, { x: x1, y: y1, z: z0 }, { x: x1, y: y1, z: z1 }, { x: x1, y: y0, z: z1 }], c.right || colour, { x: 1, y: 0, z: 0 });
    // top
    this.face([{ x: x0, y: y0, z: z1 }, { x: x1, y: y0, z: z1 }, { x: x1, y: y1, z: z1 }, { x: x0, y: y1, z: z1 }], c.top || colour, { x: 0, y: 0, z: 1 });
    return this;
  }

  // Pitched (gable) roof over a box footprint, ridge along the x axis at
  // height z + rise, eaves at z. Two slopes and two gable triangles.
  gable(x0, y0, x1, y1, z, rise, colour, gableColour) {
    const ym = (y0 + y1) / 2;
    // front slope (toward -y), lit
    this.poly([{ x: x0, y: y0, z }, { x: x1, y: y0, z }, { x: x1, y: ym, z: z + rise }, { x: x0, y: ym, z: z + rise }], colour);
    // back slope (toward +y), darker
    this.poly([{ x: x1, y: y1, z }, { x: x0, y: y1, z }, { x: x0, y: ym, z: z + rise }, { x: x1, y: ym, z: z + rise }], colour);
    // gables
    this.poly([{ x: x1, y: y0, z }, { x: x1, y: y1, z }, { x: x1, y: ym, z: z + rise }], gableColour || colour);
    this.poly([{ x: x0, y: y1, z }, { x: x0, y: y0, z }, { x: x0, y: ym, z: z + rise }], gableColour || colour);
    return this;
  }

  // Pyramid roof (hip roof) over a box footprint, apex at the centre.
  pyramid(x0, y0, x1, y1, z, rise, colour) {
    const xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
    this.poly([{ x: x0, y: y0, z }, { x: x1, y: y0, z }, { x: xm, y: ym, z: z + rise }], colour);
    this.poly([{ x: x1, y: y0, z }, { x: x1, y: y1, z }, { x: xm, y: ym, z: z + rise }], colour);
    this.poly([{ x: x1, y: y1, z }, { x: x0, y: y1, z }, { x: xm, y: ym, z: z + rise }], colour);
    this.poly([{ x: x0, y: y1, z }, { x: x0, y: y0, z }, { x: xm, y: ym, z: z + rise }], colour);
    return this;
  }

  // Faceted vertical cylinder (or cone when r1 is 0) centred at (cx, cy)
  // from z0 to z1, with n sides, radius r0 at the bottom and r1 at the top.
  cylinder(cx, cy, r0, z0, r1, z1, n, colour, topColour) {
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      const p0 = { x: cx + Math.cos(a0) * r0, y: cy + Math.sin(a0) * r0, z: z0 };
      const p1 = { x: cx + Math.cos(a1) * r0, y: cy + Math.sin(a1) * r0, z: z0 };
      const p2 = { x: cx + Math.cos(a1) * r1, y: cy + Math.sin(a1) * r1, z: z1 };
      const p3 = { x: cx + Math.cos(a0) * r1, y: cy + Math.sin(a0) * r1, z: z1 };
      this.poly([p0, p1, p2, p3], colour);
      if (r1 > 0) this.poly([{ x: cx, y: cy, z: z1 }, p3, p2], topColour || colour);
      else this.poly([{ x: cx, y: cy, z: z1 }, p3, p2], topColour || colour);
    }
    return this;
  }

  // Low poly tree: a trunk box and a faceted canopy (a cone with 6 sides
  // and a small sphere-like cap) at (x, y), height ~ 1 tile.
  tree(x, y, size = 1, colour = C.foliage) {
    const s = size;
    this.box(x - 0.05 * s, y - 0.05 * s, x + 0.05 * s, y + 0.05 * s, 0, 0.28 * s, C.trunk);
    this.cylinder(x, y, 0.26 * s, 0.22 * s, 0.2 * s, 0.55 * s, 6, colour);
    this.cylinder(x, y, 0.2 * s, 0.55 * s, 0.08 * s, 0.78 * s, 6, shade(colour, 1.08));
    return this;
  }

  // Flat ground polygon (a tile diamond or part of it) at height z.
  ground(x0, y0, x1, y1, z, colour) {
    return this.poly([{ x: x0, y: y0, z }, { x: x1, y: y0, z }, { x: x1, y: y1, z }, { x: x0, y: y1, z }], colour);
  }

  // Draw the mesh at screen (sx, sy) (the projection of its origin). Faces
  // are sorted by depth (back to front) and painted as anti-aliased paths.
  // `dim` (0..1) darkens every colour (abandoned or unpowered buildings).
  // opts.shear = { ax, ay, k }: tilt the model along the (ax, ay) axis so
  // it sits on a slope of gradient k (z += k * (p.x * ax + p.y * ay)), the
  // way a vehicle rides up a bridge ramp. The faces keep the shading of
  // the level model (the ramps are gentle), only their shape tilts.
  draw(ctx, sx, sy, opts = {}) {
    const dim = opts.dim || 0;
    const sh = opts.shear;
    const lift = sh ? (p) => ({ x: p.x, y: p.y, z: p.z + sh.k * (p.x * sh.ax + p.y * sh.ay) }) : null;
    // Paint order is the order the builders added the faces (each primitive
    // adds its faces back to front and the builders add their volumes back
    // to front); an explicit `layer` groups faces before that.
    const faces = [...this.faces].sort((a, b) => (a.layer || 0) - (b.layer || 0));
    for (const f of faces) {
      const pts = f.points.map((p) => project(lift ? lift(p) : p, sx, sy));
      let fill = f.colour;
      if (!f.flat) {
        const n = f.normal || faceNormal(f.points);
        fill = faceColour(f.colour, n);
      }
      if (dim > 0) fill = shade(fill, 1 - 0.45 * dim);
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      ctx.fill();
    }
  }
}

// Lighten (f > 1) or darken (f < 1) a hex colour; cached per (hex, f).
const _shadeCache = new Map();
export function shade(hex, f) {
  const key = hex + '|' + f;
  let v = _shadeCache.get(key);
  if (v) return v;
  const n = parseInt(hex.slice(1), 16);
  v = '#';
  for (const shift of [16, 8, 0]) {
    const s = Math.max(0, Math.min(255, Math.round(((n >> shift) & 255) * f))).toString(16);
    v += s.length < 2 ? '0' + s : s;
  }
  _shadeCache.set(key, v);
  return v;
}

// Soft contact shadow under a footprint (x0, y0)-(x1, y1) on the ground,
// offset toward the lower right, drawn as a blurred-looking set of three
// nested translucent diamonds (no gradients, no filters).
export function contactShadow(ctx, sx, sy, x0, y0, x1, y1, strength = 1) {
  const layers = 3;
  for (let i = layers; i >= 1; i--) {
    const grow = 0.06 * i, ox = 0.05 + 0.03 * i, oy = 0.03 + 0.02 * i;
    const a = (0.06 * strength) / i;
    const pts = [
      { x: x0 - grow + ox, y: y0 - grow + oy }, { x: x1 + grow + ox, y: y0 - grow + oy },
      { x: x1 + grow + ox, y: y1 + grow + oy }, { x: x0 - grow + ox, y: y1 + grow + oy },
    ].map((p) => project({ x: p.x, y: p.y, z: 0 }, sx, sy));
    ctx.fillStyle = `rgba(20,30,50,${a.toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let k = 1; k < 4; k++) ctx.lineTo(pts[k].x, pts[k].y);
    ctx.closePath();
    ctx.fill();
  }
}

// Deterministic hash -> 0..1, for per-tile variation without state.
export function hash01(n) {
  let x = (n | 0) + 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
  x ^= x >>> 15;
  return (x >>> 0) / 4294967296;
}
