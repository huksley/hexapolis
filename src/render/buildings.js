// Buildings and landmarks as flat-shaded low poly volumes.
// Art direction: .agents/skills/lowpoly-iso/SKILL.md
//
//   drawBuilding(ctx, sx, sy, b, opts)
//          (sx, sy) = centre of the footprint's base diamond:
//          isoToScreen(b.x + (w-1)/2, b.y + (h-1)/2). b = { id, type, era (0..5),
//          density (1..3), w, h, abandoned?, powered? } and opts = { night
//          (0..1), powered, hovered, zone, abandoned, time, zoom }.
//          Returns the height of the model in tile units.
//   drawBuildingGlow(ctx, sx, sy, b, opts)   only the lit windows (drawn by
//          the scene above the night tint), same contract.
//
// Every model is composed of a few volumes (box, slab, hip or gable roof,
// cylinder) whose faces are flat-shaded from one light: the top face is the
// lightest, the wall facing the lower left of the screen (south, +y) is lit,
// the wall facing the lower right (east, +x) is in shade. With this
// projection the camera sits toward +x, +y, so those two walls and the top
// are the only faces a closed volume shows; the primitives below add exactly
// those, in painter order.
//
// Eras (San Francisco 1890 / 1922 / 1940 / 1980 / 2000 / 2026) are told
// apart by silhouette and materials: brick boxes with pitched roofs,
// cornices and bay windows; plaster with hip tile roofs, arched openings
// and paired casement windows; white streamline blocks with ribbon windows
// and rounded corners; concrete slabs with dark glass bands and rooftop
// plants; glass curtain walls with setbacks; slender glass towers with
// white slab balconies, roof gardens and crowns. Density sets the floors.
//
// Sprite cache: each model is built once per (type, era, density, footprint,
// variant, detail level) as a kit Mesh, then compiled once into local screen
// polygons with their shaded colours. Drawing is a run of moveTo/lineTo and
// one fill per run of equal colour, so a tower with 200 windows costs a
// handful of fill calls. `node tools/eye/view.mjs <type>,era=N` shows a
// model as text.

import { BUILDINGS, ZONE } from '../sim/core.js';
import { C, normalizeZone } from './palette.js';
import { Mesh, contactShadow, hash01, shade } from './lowpoly.js';
import { project, faceNormal, faceColour } from './lowpoly.js';
import { promenadeModel, pierModel } from './shore.js';

// ---------------------------------------------------------------- primitives

// Shade factor of a face from its true outward unit normal, for one light
// from the upper left of the screen: surfaces that turn toward screen left
// and up are lit.   left = (ny - nx) / sqrt(2)
// Anchors: top 1.0, south wall 0.93, east wall 0.72.
export function tone(n) {
  const left = (n.y - n.x) * 0.70710678;
  const k = 0.825 + 0.148 * left + 0.175 * n.z;
  return k > 1 ? 1 : k < 0.72 ? 0.72 : k;
}

const P = (x, y, z) => ({ x, y, z });
const SOUTH = { x: 0, y: 1, z: 0 }, EAST = { x: 1, y: 0, z: 0 }, UP = { x: 0, y: 0, z: 1 }, DOWN = { x: 0, y: 0, z: -1 };
function norm(x, y, z) { const l = Math.hypot(x, y, z) || 1; return { x: x / l, y: y / l, z: z / l }; }

// Model builder on top of the kit's Mesh: adds the visible faces of simple
// volumes, shaded by tone(), in the order they must be painted.
export class V {
  // glow: add only the windows that are lit at night (in windowLit).
  constructor(o = {}) { this.m = new Mesh(); this.glow = !!o.glow; this.detail = o.detail === undefined ? 1 : o.detail; this.winIndex = 0; this.lit = o.lit || (() => true); this.seed = o.seed || 0; this.joined = o.joined | 0; }
  // A window: dark by day, windowLit at night when lit(index). Returns whether
  // the window is lit (so callers may add a frame around it).
  winS(x0, x1, y, z0, z1, colour = C.windowDark) {
    const on = this.lit(this.winIndex++, z0);
    if (this.glow) { if (on) this.m.poly([P(x0, y, z0), P(x1, y, z0), P(x1, y, z1), P(x0, y, z1)], C.windowLit, { flat: true }); }
    else this.quadS(x0, x1, y, z0, z1, colour);
    return on;
  }
  winE(y0, y1, x, z0, z1, colour = C.windowDark) {
    const on = this.lit(this.winIndex++, z0);
    if (this.glow) { if (on) this.m.poly([P(x, y0, z0), P(x, y1, z0), P(x, y1, z1), P(x, y0, z1)], C.windowLit, { flat: true }); }
    else this.quadE(y0, y1, x, z0, z1, colour);
    return on;
  }
  face(points, colour, normal) { if (this.glow) return this; this.m.poly(points, shade(colour, tone(normal)), { flat: true }); return this; }
  // A flat detail drawn in its own colour (signs, doors).
  flat(points, colour) { if (this.glow) return this; this.m.poly(points, colour, { flat: true }); return this; }
  // Horizontal face at height z.
  top(x0, y0, x1, y1, z, colour) { return this.face([P(x0, y0, z), P(x1, y0, z), P(x1, y1, z), P(x0, y1, z)], colour, UP); }
  // The two visible walls of a footprint: south (y = y1) and east (x = x1).
  wallS(x0, x1, y, z0, z1, colour) { return this.face([P(x0, y, z0), P(x1, y, z0), P(x1, y, z1), P(x0, y, z1)], colour, SOUTH); }
  wallE(y0, y1, x, z0, z1, colour) { return this.face([P(x, y0, z0), P(x, y1, z0), P(x, y1, z1), P(x, y0, z1)], colour, EAST); }
  // Closed box from z0 to z1. o = { top, south, east } override colours,
  // o.top === false adds the walls only.
  box(x0, y0, x1, y1, z0, z1, colour, o = {}) {
    this.wallS(x0, x1, y1, z0, z1, o.south || colour);
    this.wallE(y0, y1, x1, z0, z1, o.east || colour);
    if (o.top !== false) this.top(x0, y0, x1, y1, z1, o.top || colour);
    return this;
  }
  // Window quads on the two walls.
  quadS(x0, x1, y, z0, z1, colour) { return this.flat([P(x0, y, z0), P(x1, y, z0), P(x1, y, z1), P(x0, y, z1)], colour); }
  quadE(y0, y1, x, z0, z1, colour) { return this.flat([P(x, y0, z0), P(x, y1, z0), P(x, y1, z1), P(x, y0, z1)], colour); }

  // Hip roof over a footprint, eaves at z, ridge at z + rise. The ridge runs
  // along x and is `ridge` long (0 = a pyramid). Near slopes first, then the
  // far slopes, which show above the ridge.
  hip(x0, y0, x1, y1, z, rise, colour, ridge = 0, o = {}) {
    const xm = (x0 + x1) / 2, ym = (y0 + y1) / 2, zt = z + rise, r = ridge / 2;
    const dx = (x1 - x0) / 2 - r, dy = (y1 - y0) / 2;
    const a = P(xm - r, ym, zt), b = P(xm + r, ym, zt);
    this.face([P(x0, y1, z), P(x1, y1, z), b, a], o.south || colour, norm(0, dy, rise));
    this.face([P(x1, y1, z), P(x1, y0, z), b], o.east || colour, norm(rise, 0, dx));
    this.face([P(x1, y0, z), P(x0, y0, z), a, b], colour, norm(0, -dy, rise));
    this.face([P(x0, y0, z), P(x0, y1, z), a], colour, norm(-rise, 0, dx));
    return this;
  }

  // Gable roof, ridge along x: slopes face south and north, the gable
  // triangles face east (visible) and west.
  gableX(x0, y0, x1, y1, z, rise, colour, gableColour) {
    const ym = (y0 + y1) / 2, zt = z + rise, d = (y1 - y0) / 2;
    this.face([P(x0, y1, z), P(x1, y1, z), P(x1, ym, zt), P(x0, ym, zt)], colour, norm(0, d, rise));
    this.face([P(x1, y0, z), P(x0, y0, z), P(x0, ym, zt), P(x1, ym, zt)], colour, norm(0, -d, rise));
    this.face([P(x1, y0, z), P(x1, y1, z), P(x1, ym, zt)], gableColour || colour, EAST);
    return this;
  }
  // Gable roof, ridge along y: slopes face east and west, the south gable
  // triangle is visible.
  gableY(x0, y0, x1, y1, z, rise, colour, gableColour) {
    const xm = (x0 + x1) / 2, zt = z + rise, d = (x1 - x0) / 2;
    this.face([P(x1, y1, z), P(x1, y0, z), P(xm, y0, zt), P(xm, y1, zt)], colour, norm(d, 0, rise));
    this.face([P(x0, y0, z), P(x0, y1, z), P(xm, y1, zt), P(xm, y0, zt)], colour, norm(-d, 0, rise));
    this.face([P(x0, y1, z), P(x1, y1, z), P(xm, y1, zt)], gableColour || colour, SOUTH);
    return this;
  }

  // Faceted cylinder or cone standing on (cx, cy): radius r0 at z0 and r1 at
  // z1 (r1 = 0 is a cone). Only the facets facing the camera are added, back
  // to front, then the cap.
  cyl(cx, cy, r0, z0, r1, z1, n, colour, o = {}) {
    const sides = [], slope = (r0 - r1) / Math.max(0.01, z1 - z0), phase = o.phase || 0;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2 + phase, a1 = ((i + 1) / n) * Math.PI * 2 + phase, am = (a0 + a1) / 2;
      const facing = Math.cos(am) + Math.sin(am);
      if (facing <= 0.02) continue;
      sides.push({ facing, a0, a1, am });
    }
    sides.sort((p, q) => p.facing - q.facing);
    // An overhanging ring (wider than what it sits on) shows its underside
    // to the camera: draw it first so no sky shows through the gap.
    if (o.under) {
      const ring = [];
      for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2 + phase; ring.push(P(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0, z0)); }
      this.face(ring, o.under === true ? shade(colour, 0.6) : o.under, DOWN);
    }
    for (const s of sides) {
      const hl = Math.hypot(1, slope);
      this.face([P(cx + Math.cos(s.a0) * r0, cy + Math.sin(s.a0) * r0, z0), P(cx + Math.cos(s.a1) * r0, cy + Math.sin(s.a1) * r0, z0), P(cx + Math.cos(s.a1) * r1, cy + Math.sin(s.a1) * r1, z1), P(cx + Math.cos(s.a0) * r1, cy + Math.sin(s.a0) * r1, z1)], o.side || colour, norm(Math.cos(s.am) / hl, Math.sin(s.am) / hl, slope / hl));
    }
    if (r1 > 0 && o.cap !== false) {
      const ring = [];
      for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2 + phase; ring.push(P(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1, z1)); }
      this.face(ring, o.capColour || colour, UP);
    }
    return this;
  }

  // A small tree: a trunk and a faceted canopy cone.
  tree(x, y, size, colour) {
    this.box(x - 0.022 * size, y - 0.022 * size, x + 0.022 * size, y + 0.022 * size, 0, 0.14 * size, C.trunk);
    return this.cyl(x, y, 0.19 * size, 0.1 * size, 0.02 * size, 0.5 * size, 6, colour, { cap: false, phase: 0.3 });
  }
}

// ------------------------------------------------------------- compiled draw

// Compile a kit mesh into local screen polygons (relative to the mesh
// origin) with their final colours, in paint order.
export function compile(mesh) {
  const faces = [];
  for (const f of mesh.faces) {
    const n = f.points.length, xs = new Float64Array(n), ys = new Float64Array(n);
    for (let i = 0; i < n; i++) { const p = project(f.points[i], 0, 0); xs[i] = p.x; ys[i] = p.y; }
    faces.push({ xs, ys, colour: f.flat ? f.colour : faceColour(f.colour, f.normal || faceNormal(f.points)) });
  }
  return faces;
}

function subPath(ctx, f, sx, sy) {
  const { xs, ys } = f;
  ctx.moveTo(sx + xs[0], sy + ys[0]);
  for (let i = 1; i < xs.length; i++) ctx.lineTo(sx + xs[i], sy + ys[i]);
  ctx.closePath();
}

// Paint compiled faces at (sx, sy). Consecutive faces of one colour share a
// path, so a facade of sixty windows is one fill call. `colours`, when
// given, replaces the compiled colours (unpowered and abandoned buildings).
export function paint(ctx, faces, sx, sy, colours) {
  for (let i = 0; i < faces.length; i++) {
    const colour = colours ? colours[i] : faces[i].colour;
    ctx.fillStyle = colour;
    ctx.beginPath();
    let j = i;
    for (; j < faces.length; j++) {
      if ((colours ? colours[j] : faces[j].colour) !== colour) break;
      subPath(ctx, faces[j], sx, sy);
    }
    ctx.fill();
    i = j - 1;
  }
}

// ------------------------------------------------------------------- styles

// Storey height in tile units (1 tile unit = 32 world px).
const FLOOR = 0.2;
// Margin between the footprint edge and the walls.
const INSET = 0.07;

// Wall colours by era and variant (index = variant).
const WALLS = [
  [C.brick, C.wallCream, C.brickDark, C.wallWhite, C.brick, C.wallCreamMid],
  [C.wallCream, C.wallCreamMid, C.wallWhite, C.brick, C.sand, C.wallCream],
  [C.wallWhite, C.wallWhiteMid, C.wallCream, C.wallWhite, C.wallCreamMid, C.wallWhite],
  [C.wallCreamMid, C.pavement, C.brickDark, C.wallCreamShade, C.steelDark, C.pavementDark],
  [C.glass, C.glassDim, C.steel, C.glass, C.wallWhite, C.glassDim],
  [C.glass, C.wallWhite, C.glassDim, C.glass, C.wallWhiteMid, C.glass],
];
// Roof colours by era and variant.
const ROOFS = [
  [C.roofRed, C.roofRedDark, C.roofBlue, C.roofRed],
  [C.roofRed, C.roofRedDark, C.copper, C.roofRed],
  [C.roofBlueDark, C.steelDark, C.pavementDark, C.roofBlueDark],
  [C.steelDark, C.pavementDark, C.roofBlueDark, C.steelDark],
  [C.steel, C.wallWhite, C.steelDark, C.wallWhiteMid],
  [C.wallWhite, C.steel, C.wallWhiteMid, C.wallWhite],
];

// Window layout of a storey per era: punched windows (1890, 1922), ribbons
// (1940, 1980) or a curtain wall (2000, 2026). Sizes in tile units.
//   pitch   centre-to-centre distance of the windows along the wall; a wall
//           gets round(span / pitch) windows, so a long wall has more of them
//   w, h    glass width and height
//   sill    a light sill line under the row, this far below the glass
//   spandrel, base   wall below the glass in the top storey / the ground one
//   margin  wall kept free outside the outermost window (plus the caller's)
const FACADE = [
  { colour: C.windowDark, w: 0.075, h: 0.1, pitch: 0.15, sill: 0.014, spandrel: 0.07, base: 0.05 },
  { colour: C.windowDark, w: 0.08, h: 0.095, pitch: 0.15, pair: true, sill: 0.014, spandrel: 0.075, base: 0.05 },
  { colour: C.glassDark, ribbon: true, h: 0.07, pitch: 0.16, mullion: 0.03, spandrel: 0.09, base: 0.05 },
  { colour: C.glassDark, ribbon: true, h: 0.085, pitch: 0.16, mullion: 0.034, spandrel: 0.075, base: 0.045 },
  { curtain: true, wall: C.glassDim, band: C.glassDark },
  { curtain: true, wall: C.glass, band: C.wallWhiteMid, slab: C.wallWhite },
];

// Floors by building type and era.
const FLOORS = {
  house: [2, 1, 2, 2, 3, 4],
  apartment: [3, 4, 5, 7, 10, 13],
  tower: [4, 6, 8, 12, 16, 20],
  shop: [2, 2, 2, 2, 3, 4],
  office: [4, 6, 8, 11, 15, 19],
  mall: [3, 4, 5, 5, 7, 9],
  warehouse: [2, 2, 1, 1, 1, 2],
  factory: [2, 2, 2, 2, 3, 3],
  refinery: [1, 1, 1, 1, 1, 2],
};

// ------------------------------------------------------------ detail pieces

// A horizontal ledge that overhangs the walls by `o` (cornice, floor slab,
// balcony): its top and the two visible sides.
function ledge(v, x0, y0, x1, y1, z, t, colour, o = 0.025) {
  v.box(x0 - o, y0 - o, x1 + o, y1 + o, z, z + t, colour);
}

// Flat roof: the deck, then a low rim along the two near edges.
function flatRoof(v, x0, y0, x1, y1, z, deck, rim, rimH = 0.05) {
  v.top(x0, y0, x1, y1, z, deck);
  if (rim) {
    v.box(x0 - 0.02, y1 - 0.05, x1 + 0.03, y1 + 0.03, z, z + rimH, rim);
    v.box(x1 - 0.05, y0 - 0.02, x1 + 0.03, y1 + 0.03, z, z + rimH, rim);
  }
}

// Chimney standing on a ridge: it starts just below the ridge line, so the
// roof slopes never have to cover it.
function chimney(v, x, y, z, height, colour) {
  if (!v.detail) return;
  v.box(x - 0.035, y - 0.035, x + 0.035, y + 0.035, z, z + height, colour);
  v.box(x - 0.045, y - 0.045, x + 0.045, y + 0.045, z + height, z + height + 0.025, C.pavementDark);
}

// Rooftop plant: a steel box with a lighter cap.
function plant(v, x0, y0, x1, y1, z, height = 0.1) {
  v.box(x0, y0, x1, y1, z, z + height, C.steelDark);
  v.top(x0 - 0.01, y0 - 0.01, x1 + 0.01, y1 + 0.01, z + height, C.steel);
}

// Antenna mast with a short cross bar.
function mast(v, x, y, z, height) {
  v.box(x - 0.012, y - 0.012, x + 0.012, y + 0.012, z, z + height, C.steel);
  if (v.detail) v.box(x - 0.05, y - 0.01, x + 0.05, y + 0.01, z + height * 0.72, z + height * 0.72 + 0.02, C.steel);
}

// Centre positions of the windows of one row along the wall from a0 to a1:
// the row is centred on the wall and the windows sit on a fixed pitch, so
// every storey of a wall has the same columns and a longer wall gets more
// windows instead of wider gaps. Whatever is left over is the margin at
// the wall corners; it is never smaller than `margin`.
function windowCols(a0, a1, pitch, w, margin) {
  const span = a1 - a0;
  const fit = Math.floor((span - 2 * margin + 1e-9) / pitch);
  if (fit < 1) return span >= w + 2 * margin ? { cols: [(a0 + a1) / 2], w, pitch } : null;
  const cols = [];
  const start = (a0 + a1) / 2 - ((fit - 1) * pitch) / 2;
  for (let c = 0; c < fit; c++) cols.push(start + c * pitch);
  return { cols, w, pitch };
}

// Sill line under a row of windows: a thin light band from the first to the
// last window, a little wider than the glass.
function sillLine(v, side, at, p0, p1, z, colour) {
  if (side === 'S') v.quadS(p0 - 0.006, p1 + 0.006, at, z, z + 0.012, colour);
  else v.quadE(p0 - 0.006, p1 + 0.006, at, z, z + 0.012, colour);
}

// Windows of `floors` storeys above z0 along a wall. side 'S': the wall is
// the plane y = at and the windows run from a0 to a1 along x; side 'E': the
// plane x = at, from a0 to a1 along y. Every storey has one row of windows
// on the same columns. `block` is a list of [from, to] spans along the wall
// that the ground storey keeps free (a door with its step); `open` is a span
// the upper storeys keep free (a bay window or a balcony door).
function facade(v, side, at, a0, a1, z0, floors, spec, block = null, open = null) {
  if (floors < 1 || a1 - a0 < 0.08) return;
  const win = windowCols(a0, a1, spec.pitch || 0.15, spec.w || 0.08, spec.margin === undefined ? 0.05 : spec.margin);
  if (!win) return;
  const h = spec.h || 0.1, w = win.w, pitch = win.pitch;
  const sp = spec.spandrel === undefined ? 0.07 : spec.spandrel, base = spec.base || 0;
  const free = (spans, p0, p1) => spans && spans.some(([b0, b1]) => p0 < b1 && p1 > b0);
  const place = (p0, p1, zb, zt, r) => {
    if (side === 'S') v.winS(p0, p1, at, zb, zt, spec.colour);
    else v.winE(p0, p1, at, zb, zt, spec.colour);
  };
  for (let r = 0; r < floors; r++) {
    const zt = z0 + r * FLOOR + base + FLOOR - sp, zb = zt - h;
    const row = [];
    if (spec.ribbon) {
      // one strip of glass from the first to the last column, split into
      // panes by mullions on the columns' edges, so each pane is lit on
      // its own at night
      const first = win.cols[0] - pitch / 2;
      const skip = (p0, p1) => (r === 0 && free(block, p0, p1)) || (r > 0 && free(open, p0, p1));
      const m = spec.mullion || 0.02;
      for (let c = 0; c < win.cols.length; c++) {
        const p0 = first + c * pitch + (c === 0 ? 0 : m / 2), p1 = first + (c + 1) * pitch - (c === win.cols.length - 1 ? 0 : m / 2);
        if (skip(p0, p1)) continue;
        row.push([p0, p1]);
        place(p0, p1, zb, zt, r);
      }
    } else {
      for (const mid of win.cols) {
        let p0 = mid - w / 2, p1 = mid + w / 2;
        if (spec.pair && win.cols.length > 1) {
          // paired casements: a window meets its neighbour halfway with a
          // slim mullion between them, like a wider double window
          const k = win.cols.indexOf(mid);
          if (k % 2 === 0 && k + 1 < win.cols.length) p1 = mid + pitch / 2 - 0.008;
          else if (k % 2 === 1) p0 = mid - pitch / 2 + 0.008;
        }
        if ((r === 0 && free(block, p0, p1)) || (r > 0 && free(open, p0, p1))) continue;
        row.push([p0, p1]);
        place(p0, p1, zb, zt, r);
      }
    }
    if (spec.sill && row.length && v.detail) sillLine(v, side, at, row[0][0], row[row.length - 1][1], zb - spec.sill, spec.sillColour || C.wallWhite);
  }
}

// Curtain wall: a spandrel band on every floor line and glass panels
// between, one glass colour by day; the lit panes are drawn by the glow
// pass only. Panels are as wide as the punched windows' pitch.
function curtain(v, side, at, a0, a1, z0, floors, spec, block = null) {
  if (floors < 1 || a1 - a0 < 0.08) return;
  const band = spec.band, gap = v.detail ? 0.008 : 0.004;
  const win = windowCols(a0, a1, spec.pitch || 0.15, 0.1, 0);
  if (!win) return;
  for (let r = 0; r < floors; r++) {
    const zb = z0 + r * FLOOR, zt = zb + FLOOR;
    if (side === 'S') v.quadS(a0, a1, at, zb, zb + 0.04, band);
    else v.quadE(a0, a1, at, zb, zb + 0.04, band);
    for (let c = 0; c < win.cols.length; c++) {
      const p0 = win.cols[c] - win.pitch / 2 + gap, p1 = win.cols[c] + win.pitch / 2 - gap;
      if (r === 0 && block && block.some(([b0, b1]) => p0 < b1 && p1 > b0)) continue;
      if (side === 'S') v.winS(p0, p1, at, zb + 0.045, zt - 0.006, C.glass);
      else v.winE(p0, p1, at, zb + 0.045, zt - 0.006, C.glass);
    }
  }
}

// Windows on both visible walls of a box from z0 up. `skipGroundS` leaves
// the south wall's ground storey to the caller (a shopfront, a garage).
// `block` is passed to both walls' ground storey (the door and its step),
// `openS` to the south wall's upper storeys (a bay window).
function facades(v, x0, y0, x1, y1, z0, floors, spec, skipGroundS = 0, block = null, openS = null) {
  const e0 = y0 + 0.03, e1 = y1 - 0.03, s0 = x0 + 0.03, s1 = x1 - 0.03;
  if (spec.curtain) {
    curtain(v, 'S', y1, s0, s1, z0, floors, spec);
    curtain(v, 'E', x1, e0, e1, z0, floors, spec);
    return;
  }
  facade(v, 'S', y1, s0, s1, z0 + skipGroundS * FLOOR, floors - skipGroundS, spec, block, openS);
  facade(v, 'E', x1, e0, e1, z0, floors, spec, block);
}

// The span a door and its step occupy along the south wall at x, so the
// facade can keep the ground storey free there.
function doorSpan(xa, xb) { return [[xa - 0.03, xb + 0.03]]; }

// Shop front on the south wall: a wide window, a door and a sign band.
// `glass` is the facade's glass colour, so a building keeps one glass colour.
function shopfront(v, x0, x1, y, z, sign = C.gold, canopy = null, glass = C.glassDark) {
  const w = x1 - x0;
  const doorW = Math.min(0.11, w * 0.22);
  v.quadS(x0 + w * 0.08, x1 - doorW - w * 0.1, y, z + 0.03, z + 0.15, glass);
  v.quadS(x1 - doorW - w * 0.06, x1 - w * 0.06, y, z, z + 0.15, glass);
  v.quadS(x0 + w * 0.04, x1 - w * 0.04, y, z + 0.165, z + 0.2, sign);
  if (canopy) {
    // sloped awning over the window
    v.face([P(x0 + 0.02, y, z + 0.21), P(x1 - 0.02, y, z + 0.21), P(x1 - 0.02, y + 0.09, z + 0.15), P(x0 + 0.02, y + 0.09, z + 0.15)], canopy, norm(0, 0.06, 0.09));
  }
}

// ---------------------------------------------------------------- residential

// A bay window on the south wall: a box that sticks out, glazed on its two
// visible sides.
function bay(v, xa, xb, y, z0, z1, wall, spec, floors) {
  v.box(xa, y - 0.02, xb, y + 0.07, z0, z1, wall);
  facade(v, 'S', y + 0.07, xa + 0.02, xb - 0.02, z0, floors, spec);
  facade(v, 'E', xb, y + 0.01, y + 0.05, z0, floors, { ...spec, perTile: 1.4 });
}

// Balcony slab with a thin rail along the south wall.
function balcony(v, xa, xb, y, z, colour) {
  v.box(xa, y - 0.01, xb, y + 0.08, z, z + 0.022, colour);
  if (v.detail) v.box(xa, y + 0.068, xb, y + 0.08, z + 0.022, z + 0.07, C.steelDark);
}

// Door with a lintel on the south wall.
function door(v, xa, xb, y, z, height = 0.13, colour = C.windowDark) {
  v.quadS(xa, xb, y, z, z + height, colour);
  v.quadS(xa - 0.012, xb + 0.012, y, z + height, z + height + 0.02, C.wallWhite);
}

// The two visible walls of a box whose south-east corner is cut at 45
// degrees (`c` = the cut), from z0 to z1; the top is added separately.
function chamferWalls(v, x0, y0, x1, y1, z0, z1, c, colour) {
  v.wallS(x0, x1 - c, y1, z0, z1, colour);
  v.wallE(y0, y1 - c, x1, z0, z1, colour);
  v.face([P(x1 - c, y1, z0), P(x1, y1 - c, z0), P(x1, y1 - c, z1), P(x1 - c, y1, z1)], colour, norm(1, 1, 0));
}
// Top face of a footprint with a chamfered south-east corner.
function chamferTop(v, x0, y0, x1, y1, z, c, colour) {
  v.face([P(x0, y0, z), P(x1, y0, z), P(x1, y1 - c, z), P(x1 - c, y1, z), P(x0, y1, z)], colour, UP);
}

function residential(v, era, d, w, h, wall, roof, vr) {
  const x0 = -w / 2 + INSET, x1 = w / 2 - INSET, y0 = -h / 2 + INSET, y1 = h / 2 - INSET;
  const type = d === 1 ? 'house' : d === 2 ? 'apartment' : 'tower';
  const spec = FACADE[era];
  let floors = FLOORS[type][era];
  if (d === 1 && vr % 4 === 1) floors += era === 1 ? 1 : 0;
  let z = floors * FLOOR;
  let top = z;

  if (d === 1) {
    // ------------------------------------------------------------- houses
    if (era <= 1) {
      // 1890 Victorian / Italianate, 1922 Spanish bungalow.
      const old = era === 0;
      v.box(x0, y0, x1, y1, 0, z, wall);
      const dx = old ? x0 + 0.08 : x0 + 0.12;
      const hasBay = old && vr >= 3 && w >= 1;
      // the ground storey keeps the door and its step free, the upper ones
      // the bay window's place on the wall
      facades(v, x0, y0, x1, y1, 0, floors, spec, 0, doorSpan(dx, dx + 0.1), hasBay ? [[x1 - 0.44, x1 - 0.08]] : null);
      door(v, dx, dx + 0.1, y1, 0, 0.13);
      v.box(dx - 0.02, y1, dx + 0.12, y1 + 0.07, 0, 0.018, C.pavement);
      ledge(v, x0, y0, x1, y1, z, 0.03, C.wallCream, 0.03);
      // Roof overhang: none on a side that touches another house, so two
      // roofs in a row do not share an eave and read as one roof. The gap
      // between the walls (2 x INSET) then shows as the party wall.
      const rx0 = x0 - (v.joined & 2 ? 0 : 0.04), rx1 = x1 + (v.joined & 4 ? 0 : 0.04);
      const ry0 = y0 - (v.joined & 1 ? 0 : 0.04), ry1 = y1 + (v.joined & 8 ? 0 : 0.05);
      if (old) {
        if (vr % 2) v.gableY(rx0, ry0, rx1, ry1, z + 0.03, 0.2, roof, wall);
        else v.gableX(rx0, ry0, rx1, ry1, z + 0.03, 0.19, roof, wall);
        top = z + 0.23;
        // the chimney sits on the ridge (so its base is inside the roof)
        if (vr % 3) chimney(v, (vr % 2 ? (rx0 + rx1) / 2 + 0.12 : x1 - 0.16), (vr % 2 ? y0 + 0.18 : (ry0 + ry1) / 2), z + 0.03, top - z + 0.02, C.brickDark);
        if (hasBay) bay(v, x1 - 0.42, x1 - 0.1, y1, 0.2, z, wall, spec, floors - 1);
      } else {
        v.hip(rx0, ry0, rx1, ry1, z + 0.03, 0.2, roof, 0.2);
        top = z + 0.24;
        chimney(v, x0 + 0.16, (y0 + y1) / 2, z + 0.03, top - z + 0.02, C.brickDark);
        // garden wall along the street
        if (!(v.joined & 8)) {
          v.box(x0 - 0.04, y1 + 0.11, x1 + 0.04, y1 + 0.14, 0, 0.045, C.pavement);
          v.box(dx - 0.03, y1 + 0.1, dx + 0.13, y1 + 0.15, 0, 0.03, C.pavement);
        }
      }
    } else if (era === 2) {
      // 1940 streamline: white, flat roof, a corner window.
      const c = 0.12;
      chamferWalls(v, x0, y0, x1, y1, 0, z, c, wall);
      chamferTop(v, x0, y0, x1, y1, z, c, C.pavementDark);
      flatRoof(v, x0, y0, x1, y1, z, C.pavementDark, C.wallWhiteMid, 0.035);
      facade(v, 'S', y1, x0 + 0.03, x1 - c - 0.02, 0, floors, spec, doorSpan(x0 + 0.1, x0 + 0.2));
      facade(v, 'E', x1, y0 + 0.03, y1 - c - 0.02, 0, floors, spec);
      v.face([P(x1 - c, y1, 0.2), P(x1, y1 - c, 0.2), P(x1, y1 - c, 0.3), P(x1 - c, y1, 0.3)], C.glassDark, norm(1, 1, 0));
      door(v, x0 + 0.1, x0 + 0.2, y1, 0, 0.13, C.glassDark);
      v.box(x0 + 0.08, y1, x0 + 0.22, y1 + 0.1, 0.13, 0.145, C.wallWhiteMid);
      top = z + 0.07;
    } else if (era === 3) {
      // 1980: stucco box, fascia band, garage on the east side.
      v.box(x0, y0, x1, y1, 0, z, wall);
      // the garage door takes the east wall's ground storey, the entrance
      // the south wall's
      facade(v, 'S', y1, x0 + 0.03, x1 - 0.03, 0, floors, spec, doorSpan(x1 - 0.3, x1 - 0.2));
      facade(v, 'E', x1, y0 + 0.03, y1 - 0.03, FLOOR, floors - 1, spec);
      v.quadE(y0 + 0.12, y1 - 0.1, x1, 0, 0.14, C.wallWhiteMid);
      for (let i = 1; i < 3; i++) v.quadE(y0 + 0.12, y1 - 0.1, x1, 0.14 * i / 3, 0.14 * i / 3 + 0.008, C.pavementDark);
      door(v, x1 - 0.3, x1 - 0.2, y1, 0, 0.13);
      ledge(v, x0, y0, x1, y1, z, 0.045, C.roofBlueDark, 0.035);
      flatRoof(v, x0, y0, x1, y1, z + 0.045, C.pavementDark, null);
      top = z + 0.05;
    } else if (era === 4) {
      // 2000 infill: glass upper storey set back over a solid base.
      const zb = 2 * FLOOR;
      v.box(x0, y0, x1, y1, 0, zb, C.wallCreamMid);
      // the shopfront takes the ground storey of the south wall
      facade(v, 'S', y1, x0 + 0.03, x1 - 0.03, FLOOR, 1, FACADE[2]);
      facade(v, 'E', x1, y0 + 0.03, y1 - 0.03, 0, 2, FACADE[2]);
      shopfront(v, x0 + 0.02, x1 - 0.02, y1, 0, C.steelDark, null);
      ledge(v, x0, y0, x1, y1, zb, 0.03, C.wallWhite, 0.02);
      const ux0 = x0 + 0.18, uy0 = y0 + 0.1, ux1 = x1 - 0.04, uy1 = y1 - 0.2;
      v.box(ux0, uy0, ux1, uy1, zb + 0.03, z, spec.wall || C.glassDim);
      curtain(v, 'S', uy1, ux0 + 0.03, ux1 - 0.03, zb + 0.03, floors - 2, FACADE[4]);
      curtain(v, 'E', ux1, uy0 + 0.03, uy1 - 0.03, zb + 0.03, floors - 2, FACADE[4]);
      flatRoof(v, ux0, uy0, ux1, uy1, z, C.pavementDark, C.steel, 0.04);
      top = z + 0.04;
    } else {
      // 2026: slender glass box with white slab balconies and a penthouse.
      v.box(x0 + 0.04, y0, x1 - 0.04, y1 - 0.06, 0, z, FACADE[5].wall);
      // the entrance hall keeps the ground storey's south wall free
      curtain(v, 'S', y1 - 0.06, x0 + 0.07, x1 - 0.07, 0, floors, FACADE[5], doorSpan(-0.1, 0.1));
      curtain(v, 'E', x1 - 0.04, y0 + 0.03, y1 - 0.09, 0, floors, FACADE[5]);
      door(v, -0.1, 0.1, y1 - 0.06, 0, 0.14, C.glassDark);
      for (let r = 2; r < floors; r += 2) ledge(v, x0 + 0.04, y0, x1 - 0.04, y1 - 0.06, r * FLOOR, 0.016, C.wallWhite, 0.04);
      const px0 = x0 + 0.22, py0 = y0 + 0.14, px1 = x1 - 0.22, py1 = y1 - 0.3;
      v.box(px0, py0, px1, py1, z, z + 0.18, C.wallWhite);
      curtain(v, 'S', py1, px0 + 0.03, px1 - 0.03, z, 1, { ...FACADE[2], band: C.wallWhiteMid });
      flatRoof(v, px0, py0, px1, py1, z + 0.18, C.pavementDark, null);
      top = z + 0.2;
    }
    return top;
  }

  if (d === 2) {
    // -------------------------------------------------------- apartments
    if (era === 0) {
      // 1890 brick block: bay windows, a heavy cornice, a parapet.
      v.box(x0, y0, x1, y1, 0, z, wall);
      const bw = 0.36;
      // two bays on the upper storeys, the door between them on the ground
      facades(v, x0, y0, x1, y1, 0, floors, spec, 1, doorSpan(-0.07, 0.07), [[x0 + 0.1, x0 + 0.12 + bw + 0.02], [x1 - 0.12 - bw - 0.02, x1 - 0.1]]);
      facade(v, 'S', y1, x0 + 0.03, x1 - 0.03, 0, 1, spec, doorSpan(-0.07, 0.07));
      bay(v, x0 + 0.12, x0 + 0.12 + bw, y1, 0.2, z, wall, spec, floors - 1);
      bay(v, x1 - 0.12 - bw, x1 - 0.12, y1, 0.2, z, wall, spec, floors - 1);
      door(v, -0.07, 0.07, y1, 0, 0.14);
      ledge(v, x0, y0, x1, y1, z, 0.04, C.wallCream, 0.04);
      flatRoof(v, x0, y0, x1, y1, z + 0.04, C.pavementDark, C.wallCream, 0.07);
      if (v.detail) chimney(v, x0 + 0.3, y0 + 0.3, z + 0.11, 0.12, C.brickDark);
      top = z + 0.23;
    } else if (era === 1) {
      // 1922 stucco block: paired windows, balconies, a hip tile roof.
      v.box(x0, y0, x1, y1, 0, z, wall);
      facades(v, x0, y0, x1, y1, 0, floors, spec, 1, doorSpan(-0.08, 0.08));
      facade(v, 'S', y1, x0 + 0.24, x1 - 0.24, 0, 1, spec, doorSpan(-0.08, 0.08));
      door(v, -0.08, 0.08, y1, 0, 0.15);
      // arched entry: a lighter surround with a dark arch top
      v.face([P(-0.11, y1, 0.15), P(0.11, y1, 0.15), P(0.08, y1, 0.2), P(-0.08, y1, 0.2)], C.wallWhite, SOUTH);
      balcony(v, x0 + 0.12, x0 + 0.62, y1, 1 * FLOOR + 0.03, C.wallWhite);
      balcony(v, x1 - 0.62, x1 - 0.12, y1, 1 * FLOOR + 0.03, C.wallWhite);
      balcony(v, x0 + 0.12, x0 + 0.62, y1, 2 * FLOOR + 0.03, C.wallWhite);
      balcony(v, x1 - 0.62, x1 - 0.12, y1, 2 * FLOOR + 0.03, C.wallWhite);
      ledge(v, x0, y0, x1, y1, z, 0.035, C.wallWhite, 0.035);
      v.hip(x0 - 0.07, y0 - 0.07, x1 + 0.07, y1 + 0.07, z + 0.035, 0.17, roof, 0.5);
      top = z + 0.22;
      chimney(v, x0 + 0.25, y0 + 0.22, top - 0.03, 0.1, C.brickDark);
    } else if (era === 2) {
      // 1940 white streamline block with a rounded corner.
      const c = 0.2;
      chamferWalls(v, x0, y0, x1, y1, 0, z, c, wall);
      chamferTop(v, x0, y0, x1, y1, z, c, C.pavementDark);
      flatRoof(v, x0, y0, x1, y1, z, C.pavementDark, C.wallWhiteMid, 0.04);
      facade(v, 'S', y1, x0 + 0.04, x1 - c - 0.03, 0, floors, spec, doorSpan(-0.08, 0.08));
      facade(v, 'E', x1, y0 + 0.04, y1 - c - 0.03, 0, floors, spec);
      // corner windows stack
      for (let r = 1; r < floors; r++) v.face([P(x1 - c, y1, r * FLOOR + 0.05), P(x1, y1 - c, r * FLOOR + 0.05), P(x1, y1 - c, r * FLOOR + 0.13), P(x1 - c, y1, r * FLOOR + 0.13)], C.glassDark, norm(1, 1, 0));
      door(v, -0.08, 0.08, y1, 0, 0.14, C.glassDark);
      v.box(-0.12, y1, 0.12, y1 + 0.12, 0.14, 0.155, C.wallWhiteMid);
      plant(v, x0 + 0.2, y0 + 0.2, x0 + 0.46, y0 + 0.44, z, 0.12);
      top = z + 0.12;
    } else if (era === 3) {
      // 1980 concrete condos: dark glass bands and balcony slabs.
      v.box(x0, y0, x1, y1, 0, z, wall);
      facades(v, x0, y0, x1, y1, 0, floors, spec);
      for (let r = 1; r < floors; r += 2) {
        balcony(v, x0 + 0.1, x0 + 0.8, y1, r * FLOOR + 0.005, C.wallCreamShade);
        balcony(v, x1 - 0.8, x1 - 0.1, y1, r * FLOOR + 0.005, C.wallCreamShade);
      }
      flatRoof(v, x0, y0, x1, y1, z, C.pavementDark, C.wallCreamShade, 0.05);
      plant(v, x0 + 0.3, y0 + 0.25, x0 + 0.62, y0 + 0.55, z + 0.05, 0.14);
      top = z + 0.2;
    } else if (era === 4) {
      // 2000 glass block with a setback top.
      const split = Math.max(2, floors - 3), zs = split * FLOOR;
      v.box(x0, y0, x1, y1, 0, zs, FACADE[4].wall);
      curtain(v, 'S', y1, x0 + 0.03, x1 - 0.03, 0, split, FACADE[4]);
      curtain(v, 'E', x1, y0 + 0.03, y1 - 0.03, 0, split, FACADE[4]);
      ledge(v, x0, y0, x1, y1, zs, 0.03, C.steel, 0.03);
      const ux0 = x0 + 0.3, uy0 = y0 + 0.12, ux1 = x1 - 0.3, uy1 = y1 - 0.3;
      v.box(ux0, uy0, ux1, uy1, zs + 0.03, z, FACADE[4].wall);
      curtain(v, 'S', uy1, ux0 + 0.03, ux1 - 0.03, zs + 0.03, floors - split, FACADE[4]);
      curtain(v, 'E', ux1, uy0 + 0.03, uy1 - 0.03, zs + 0.03, floors - split, FACADE[4]);
      flatRoof(v, ux0, uy0, ux1, uy1, z, C.pavementDark, C.steel, 0.04);
      mast(v, (ux0 + ux1) / 2, (uy0 + uy1) / 2, z + 0.04, 0.35);
      top = z + 0.4;
    } else {
      // 2026 glass tower over a podium: white slabs, a roof garden.
      const podium = 2 * FLOOR;
      v.box(x0 - 0.04, y0, x1, y1 + 0.04, 0, podium, C.wallWhiteMid);
      shopfront(v, x0, x1 - 0.06, y1 + 0.04, 0, C.gold);
      v.box(x0 + 0.1, y0 + 0.06, x1 - 0.1, y1 - 0.1, podium, z, FACADE[5].wall);
      curtain(v, 'S', y1 - 0.1, x0 + 0.13, x1 - 0.13, podium, floors - 2, FACADE[5]);
      curtain(v, 'E', x1 - 0.1, y0 + 0.09, y1 - 0.13, podium, floors - 2, FACADE[5]);
      for (let r = 2; r < floors; r += 2) ledge(v, x0 + 0.1, y0 + 0.06, x1 - 0.1, y1 - 0.1, podium + (r - 2) * FLOOR, 0.02, C.wallWhite, 0.05);
      flatRoof(v, x0 + 0.1, y0 + 0.06, x1 - 0.1, y1 - 0.1, z, C.foliageDark, C.wallWhite, 0.05);
      v.tree(x0 + 0.32, y0 + 0.3, 0.5, C.foliage);
      v.tree(x1 - 0.35, y1 - 0.35, 0.42, C.foliageLight);
      top = z + 0.3;
    }
    return top;
  }

  // -------------------------------------------------------------- towers
  if (era === 0) {
    // 1890 hotel: brick block, corner turret, heavy cornice.
    v.box(x0, y0, x1, y1, 0, z, wall);
    facades(v, x0, y0, x1, y1, 0, floors, spec, 1, doorSpan(-0.08, 0.08));
    facade(v, 'S', y1, x0 + 0.2, x1 - 0.2, 0, 1, spec, doorSpan(-0.08, 0.08));
    door(v, -0.08, 0.08, y1, 0, 0.15);
    v.box(-0.12, y1, 0.12, y1 + 0.1, 0.15, 0.17, C.wallCream);
    ledge(v, x0, y0, x1, y1, z, 0.05, C.wallCream, 0.045);
    flatRoof(v, x0, y0, x1, y1, z + 0.05, C.pavementDark, C.wallCream, 0.06);
    // corner turret at the near corner
    const r = 0.17, cx = x1 - 0.04, cy = y1 - 0.04;
    v.cyl(cx, cy, r, 0, r, z + 0.34, 8, wall);
    for (let f = 1; f < floors + 1; f++) v.quadS(cx - 0.025, cx + 0.025, cy + r - 0.005, f * FLOOR + 0.03, f * FLOOR + 0.11, C.windowDark);
    v.cyl(cx, cy, r + 0.03, z + 0.34, 0, z + 0.52, 8, roof);
    top = z + 0.52;
  } else if (era === 1) {
    // 1922 hotel: plaster, paired windows, a copper hip roof.
    v.box(x0, y0, x1, y1, 0, z, wall);
    facades(v, x0, y0, x1, y1, 0, floors, spec, 1, doorSpan(-0.09, 0.09));
    facade(v, 'S', y1, x0 + 0.26, x1 - 0.26, 0, 1, spec, doorSpan(-0.09, 0.09));
    door(v, -0.09, 0.09, y1, 0, 0.16);
    v.face([P(-0.13, y1, 0.16), P(0.13, y1, 0.16), P(0.09, y1, 0.22), P(-0.09, y1, 0.22)], C.wallWhite, SOUTH);
    ledge(v, x0, y0, x1, y1, z, 0.045, C.wallWhite, 0.04);
    v.hip(x0 - 0.08, y0 - 0.08, x1 + 0.08, y1 + 0.08, z + 0.045, 0.2, roof, 0.6);
    top = z + 0.26;
    chimney(v, x0 + 0.3, y0 + 0.25, top - 0.04, 0.12, C.brickDark);
  } else if (era === 2) {
    // 1940 Art Deco wedding cake: three setback tiers.
    const t1 = Math.ceil(floors * 0.5), t2 = Math.ceil(floors * 0.3), t3 = floors - t1 - t2;
    const i1 = 0.14, i2 = 0.3;
    const tiers = [[0, t1, x0, y0, x1, y1], [t1, t2, x0 + i1, y0 + i1, x1 - i1, y1 - i1], [t1 + t2, t3, x0 + i2, y0 + i2, x1 - i2, y1 - i2]];
    for (const [f0, n, ax0, ay0, ax1, ay1] of tiers) {
      const zb = f0 * FLOOR;
      v.box(ax0, ay0, ax1, ay1, zb, zb + n * FLOOR, wall);
      facades(v, ax0, ay0, ax1, ay1, zb, n, spec, 0, f0 === 0 ? doorSpan(-0.09, 0.09) : null);
      ledge(v, ax0, ay0, ax1, ay1, zb + n * FLOOR, 0.025, C.wallWhite, 0.03);
      if (f0 === 0) door(v, -0.09, 0.09, y1, 0, 0.15, C.glassDark);
    }
    const tz = floors * FLOOR + 0.025;
    v.box(-0.05, -0.05, 0.05, 0.05, tz, tz + 0.2, C.steel);
    top = tz + 0.2;
  } else if (era === 3) {
    // 1980 office tower: concrete frame, dark glass, rooftop plant.
    v.box(x0, y0, x1, y1, 0, z, wall);
    facades(v, x0, y0, x1, y1, 0, floors, spec, 1, doorSpan(-0.09, 0.09));
    facade(v, 'S', y1, x0 + 0.2, x1 - 0.2, 0, 1, spec, doorSpan(-0.09, 0.09));
    door(v, -0.09, 0.09, y1, 0, 0.15, C.glassDark);
    ledge(v, x0, y0, x1, y1, z, 0.04, C.steelDark, 0.03);
    flatRoof(v, x0, y0, x1, y1, z + 0.04, C.pavementDark, null);
    plant(v, x0 + 0.2, y0 + 0.2, x1 - 0.4, y1 - 0.6, z + 0.04, 0.16);
    top = z + 0.2;
  } else if (era === 4) {
    // 2000 glass tower with a setback and a mast.
    const split = Math.max(3, floors - 4), zs = split * FLOOR;
    v.box(x0, y0, x1, y1, 0, zs, FACADE[4].wall);
    curtain(v, 'S', y1, x0 + 0.03, x1 - 0.03, 0, split, FACADE[4]);
    curtain(v, 'E', x1, y0 + 0.03, y1 - 0.03, 0, split, FACADE[4]);
    ledge(v, x0, y0, x1, y1, zs, 0.03, C.steel, 0.03);
    const ux0 = x0 + 0.26, uy0 = y0 + 0.14, ux1 = x1 - 0.26, uy1 = y1 - 0.26;
    v.box(ux0, uy0, ux1, uy1, zs + 0.03, z, FACADE[4].wall);
    curtain(v, 'S', uy1, ux0 + 0.03, ux1 - 0.03, zs + 0.03, floors - split, FACADE[4]);
    curtain(v, 'E', ux1, uy0 + 0.03, uy1 - 0.03, zs + 0.03, floors - split, FACADE[4]);
    flatRoof(v, ux0, uy0, ux1, uy1, z, C.pavementDark, C.steel, 0.04);
    mast(v, (ux0 + ux1) / 2, (uy0 + uy1) / 2, z + 0.04, 0.45);
    top = z + 0.5;
  } else {
    // 2026: slender glass tower on a podium, white slabs, a lit crown.
    const podium = 2 * FLOOR;
    v.box(x0 - 0.05, y0, x1, y1 + 0.05, 0, podium, C.wallWhiteMid);
    shopfront(v, x0, x1 - 0.08, y1 + 0.05, 0, C.gold);
    const tx0 = x0 + 0.12, ty0 = y0 + 0.08, tx1 = x1 - 0.12, ty1 = y1 - 0.14;
    const split = floors - 5, zs = podium + split * FLOOR;
    v.box(tx0, ty0, tx1, ty1, podium, zs, FACADE[5].wall);
    curtain(v, 'S', ty1, tx0 + 0.03, tx1 - 0.03, podium, split, FACADE[5]);
    curtain(v, 'E', tx1, ty0 + 0.03, ty1 - 0.03, podium, split, FACADE[5]);
    for (let r = 2; r < split; r += 2) ledge(v, tx0, ty0, tx1, ty1, podium + r * FLOOR, 0.02, C.wallWhite, 0.045);
    const ux0 = tx0 + 0.2, uy0 = ty0 + 0.1, ux1 = tx1 - 0.2, uy1 = ty1 - 0.2;
    ledge(v, tx0, ty0, tx1, ty1, zs, 0.025, C.wallWhite, 0.04);
    v.box(ux0, uy0, ux1, uy1, zs + 0.025, z, FACADE[5].wall);
    curtain(v, 'S', uy1, ux0 + 0.03, ux1 - 0.03, zs + 0.025, 5, FACADE[5]);
    curtain(v, 'E', ux1, uy0 + 0.03, uy1 - 0.03, zs + 0.025, 5, FACADE[5]);
    // crown: a lit lantern band under a white cap
    const zc = z + 0.01;
    v.box(ux0 + 0.03, uy0 + 0.03, ux1 - 0.03, uy1 - 0.03, z, zc + 0.07, C.steelDark);
    v.quadS(ux0 + 0.05, ux1 - 0.05, uy1 - 0.025, zc, zc + 0.055, C.windowDark);
    v.quadE(uy0 + 0.05, uy1 - 0.035, ux1 - 0.025, zc, zc + 0.055, C.windowDark);
    v.top(ux0 + 0.01, uy0 + 0.01, ux1 - 0.01, uy1 - 0.01, zc + 0.07, C.wallWhite);
    mast(v, (ux0 + ux1) / 2, (uy0 + uy1) / 2, zc + 0.07, 0.3);
    top = zc + 0.37;
  }
  return top;
}


// -------------------------------------------------------------- waterfront

// The side of a footprint that faces the water (b.waterSide, see
// docs/waterfront.md). A treatment is built in side coordinates: `a` runs
// along the water side, `o` runs outward from the footprint centre, so the
// wall on the water side is the plane o = wall and the footprint edge is
// o = edge. The camera sits toward +x, +y: the south and east walls are
// seen, and a facade can be put on them; on the north and west sides only
// what sticks out past the corners or rises above the roofline shows (a
// dock, a crane, a boat), which is what the far side of a real building
// does. Seen sides are added after the building's own volumes, hidden sides
// before them, so the painter's algorithm keeps the order right.
const SIDES = {
  n: { ox: 0, oy: -1, ax: 1, ay: 0, seen: false },
  s: { ox: 0, oy: 1, ax: 1, ay: 0, seen: true },
  e: { ox: 1, oy: 0, ax: 0, ay: 1, seen: true },
  w: { ox: -1, oy: 0, ax: 0, ay: 1, seen: false },
};
const waterSideOf = (b) => (b && SIDES[b.waterSide] ? b.waterSide : null);

function sideFrame(side, w, h) {
  const s = SIDES[side];
  const along = s.ax ? w : h, across = s.ax ? h : w;
  return { ...s, span: along / 2 - INSET, wall: across / 2 - INSET, edge: across / 2 };
}
const put = (f, a, o, z) => P(f.ax * a + f.ox * o, f.ay * a + f.oy * o, z);
// Axis aligned box given in side coordinates (the kit's box: the two walls
// toward the camera and the top).
function sideBox(v, f, a0, o0, a1, o1, z0, z1, colour, top = colour) {
  const p = put(f, a0, o0, 0), q = put(f, a1, o1, 0);
  v.box(Math.min(p.x, q.x), Math.min(p.y, q.y), Math.max(p.x, q.x), Math.max(p.y, q.y), z0, z1, colour, { top });
}
// Flat top in side coordinates (a deck's boards, a quay edge).
function sideTop(v, f, a0, o0, a1, o1, z, colour) {
  const p = put(f, a0, o0, z), q = put(f, a1, o1, z);
  v.top(Math.min(p.x, q.x), Math.min(p.y, q.y), Math.max(p.x, q.x), Math.max(p.y, q.y), z, colour);
}
// Flat quad on the water wall (o = wall) of a seen side.
function sideQuad(v, f, a0, a1, o, z0, z1, colour) {
  if (!f.seen) return;
  v.flat([put(f, a0, o, z0), put(f, a1, o, z0), put(f, a1, o, z1), put(f, a0, o, z1)], colour);
}
// Window on the water wall: dark glass by day, lit at night through the glow pass.
function sideWin(v, f, a0, a1, o, z0, z1, colour) {
  if (!f.seen) return;
  if (f.ax) v.winS(a0, a1, o, z0, z1, colour); else v.winE(a0, a1, o, z0, z1, colour);
}
// Facade of `floors` storeys on the water wall of a seen side.
function sideFacade(v, f, o, a0, a1, z0, floors, spec) {
  if (!f.seen || floors < 1) return;
  if (spec.curtain) curtain(v, f.ax ? 'S' : 'E', o, a0, a1, z0, floors, spec);
  else facade(v, f.ax ? 'S' : 'E', o, a0, a1, z0, floors, spec);
}

// A boat hull in side coordinates from (a0, o0) to (a1, o1): a box with a
// pointed bow toward the water (the +o end) and a darker well inside.
function boat(v, f, a0, o0, a1, o1, z, colour, well = C.windowDark) {
  const ob = o1 - Math.min(0.09, (o1 - o0) * 0.3), am = (a0 + a1) / 2;
  sideBox(v, f, a0, o0, a1, ob, 0, z, colour);
  v.face([put(f, a0, ob, z), put(f, a1, ob, z), put(f, am, o1, z)], colour, UP);
  // the side of the bow the camera sees: the one facing +a
  v.face([put(f, a1, ob, 0), put(f, a1, ob, z), put(f, am, o1, z), put(f, am, o1, 0)], colour, norm(f.ax, f.ay, 0.2));
  sideTop(v, f, a0 + 0.03, o0 + 0.06, a1 - 0.03, ob - 0.03, z + 0.001, well);
}

// House: a wooden deck with a railing on the water side and steps down to
// the bank; every third house has a small private dock with a rowing boat
// there instead of the lawn.
function houseWater(v, f, era, vr) {
  const { span, wall, edge } = f;
  if (vr % 3 === 0) {
    // landing at the door, a jetty on posts, a rowing boat alongside
    sideBox(v, f, -0.2, wall, 0.2, edge, 0, 0.05, C.wood);
    sideBox(v, f, -0.13, edge - 0.02, 0.13, edge + 0.78, 0.045, 0.07, C.wood);
    if (v.detail) {
      for (const o of [edge + 0.2, edge + 0.48, edge + 0.74]) for (const a of [-0.11, 0.11]) {
        const p = put(f, a, o, 0);
        v.cyl(p.x, p.y, 0.02, 0, 0.02, 0.05, 6, C.trunk);
      }
      for (let o = edge + 0.04; o < edge + 0.76; o += 0.07) sideTop(v, f, -0.12, o, 0.12, o + 0.006, 0.0705, C.trunk);
    }
    boat(v, f, 0.17, edge + 0.28, 0.31, edge + 0.76, 0.045, vr % 2 ? C.wallWhite : C.roofRed);
    if (v.detail) sideBox(v, f, 0.12, edge + 0.5, 0.36, edge + 0.515, 0.05, 0.056, C.trunk); // an oar
    return 0.16;
  }
  // the deck: boards across, a railing on the water and a step down in the middle
  sideBox(v, f, -span, wall, span, edge + 0.06, 0, 0.05, C.wood);
  if (v.detail) for (let o = wall + 0.05; o < edge + 0.05; o += 0.06) sideTop(v, f, -span + 0.01, o, span - 0.01, o + 0.006, 0.0505, C.trunk);
  for (const [a0, a1] of [[-span, -0.14], [0.14, span]]) {
    sideBox(v, f, a0, edge + 0.035, a1, edge + 0.055, 0.05, 0.11, C.trunk);
    sideTop(v, f, a0, edge + 0.03, a1, edge + 0.06, 0.11, C.wood);
  }
  for (const a of [-span, span - 0.02]) sideBox(v, f, a, wall, a + 0.02, edge + 0.055, 0.05, 0.11, C.trunk);
  if (v.detail) for (let a = -span + 0.07; a < span; a += 0.14) {
    if (Math.abs(a) < 0.14) continue;
    sideBox(v, f, a - 0.012, edge + 0.03, a + 0.012, edge + 0.06, 0.05, 0.125, C.trunk);
  }
  sideBox(v, f, -0.14, edge + 0.06, 0.14, edge + 0.17, 0, 0.028, C.pavement);
  sideBox(v, f, -0.14, edge + 0.17, 0.14, edge + 0.27, 0, 0.014, C.pavementDark);
  return 0.13;
}

// Apartment or tower: the balconies turn to the water side; in 2000 and
// 2026 the water side is a glass facade (the curtain wall of the model's
// own volumes, on the water wall of each). `blocks` are those volumes as
// world rects [x0, y0, x1, y1, z0, storeys] from glassBlocks().
function towerWater(v, f, era, floors, blocks) {
  const { span, wall } = f;
  if (era >= 4) {
    for (const [bx0, by0, bx1, by1, z0, n] of blocks) {
      sideFacade(v, f, f.ax ? by1 : bx1, (f.ax ? bx0 : by0) + 0.03, (f.ax ? bx1 : by1) - 0.03, z0, n, FACADE[era]);
    }
  }
  // Balconies in pairs on the odd storeys; the 2000 block has them on its
  // hidden sides only (its seen side is the curtain wall), behind glass.
  const rail = era === 4 ? C.glass : C.steelDark;
  const bw = Math.min(0.42, span * 0.46);
  for (let r = era === 4 ? 2 : 1; r < floors; r += 2) for (const sgn of [-1, 1]) {
    const c = sgn * span * 0.5, z = r * FLOOR + 0.005;
    sideBox(v, f, c - bw / 2, wall - 0.01, c + bw / 2, wall + 0.09, z, z + 0.022, C.wallWhite);
    sideBox(v, f, c - bw / 2, wall + 0.072, c + bw / 2, wall + 0.09, z + 0.022, z + 0.09, rail);
  }
  return 0;
}

// The volumes of the 2000 and 2026 apartment and tower models that carry
// a curtain wall (the same formulas as residential() above).
function glassBlocks(type, era, floors, x0, y0, x1, y1) {
  if (era === 4) {
    const split = type === 'tower' ? Math.max(3, floors - 4) : Math.max(2, floors - 3), zs = split * FLOOR;
    const i = type === 'tower' ? 0.26 : 0.3;
    return [[x0, y0, x1, y1, 0, split], [x0 + i, y0 + (type === 'tower' ? 0.14 : 0.12), x1 - i, y1 - i, zs + 0.03, floors - split]];
  }
  if (era !== 5) return [];
  if (type === 'tower') {
    const tx0 = x0 + 0.12, ty0 = y0 + 0.08, tx1 = x1 - 0.12, ty1 = y1 - 0.14, zs = 2 * FLOOR + (floors - 5) * FLOOR;
    return [[tx0, ty0, tx1, ty1, 2 * FLOOR, floors - 5], [tx0 + 0.2, ty0 + 0.1, tx1 - 0.2, ty1 - 0.2, zs + 0.025, 5]];
  }
  return [[x0 + 0.1, y0 + 0.06, x1 - 0.1, y1 - 0.1, 2 * FLOOR, floors - 2]];
}

// Shop, office or mall: a boardwalk café front on the water side: a wooden
// boardwalk, a café window lit through the glow pass, a sign and an awning
// facing the water, tables outside.
function cafeWater(v, f, era, vr) {
  const { span, wall, edge } = f;
  sideBox(v, f, -span - 0.03, wall, span + 0.03, edge + 0.05, 0, 0.035, C.wood);
  if (v.detail) for (let o = wall + 0.05; o < edge + 0.04; o += 0.07) sideTop(v, f, -span - 0.02, o, span + 0.02, o + 0.006, 0.0355, C.trunk);
  const a0 = -span + 0.03, a1 = span - 0.03;
  const awning = [C.roofRed, C.copper, C.roofBlue][vr % 3];
  if (f.seen) {
    const doorW = 0.11;
    sideWin(v, f, a0 + 0.02, a1 - doorW - 0.04, wall, 0.04, 0.16, era >= 4 ? C.glass : C.glassDark);
    sideQuad(v, f, a1 - doorW, a1 - 0.02, wall, 0, 0.16, C.glassDark);
    sideQuad(v, f, a0, a1, wall, 0.17, 0.21, vr % 2 ? C.gold : C.wallCream);
    // sloped awning over the window, out over the boardwalk: its front edge
    // drops a little, so it reads as a sloped cloth from above
    const a = a0 - 0.025, b = a1 + 0.025;
    v.face([put(f, a, wall, 0.235), put(f, b, wall, 0.235), put(f, b, wall + 0.17, 0.17), put(f, a, wall + 0.17, 0.17)], awning, norm(f.ox * 0.2, f.oy * 0.2, 0.2));
    v.face([put(f, a, wall + 0.17, 0.17), put(f, b, wall + 0.17, 0.17), put(f, b, wall + 0.17, 0.135), put(f, a, wall + 0.17, 0.135)], awning, norm(f.ox, f.oy, 0));
  } else {
    sideBox(v, f, a0 - 0.025, wall, a1 + 0.025, wall + 0.17, 0.135, 0.18, awning);
  }
  if (v.detail) {
    // tables with two chairs each, along the boardwalk
    const n = Math.max(2, Math.round(span * 2.5));
    for (let i = 0; i < n; i++) {
      const a = -span * 0.7 + (i + 0.5) * (span * 1.4 / n), o = edge - 0.16;
      const p = put(f, a, o, 0);
      v.cyl(p.x, p.y, 0.012, 0.035, 0.012, 0.06, 6, C.steelDark);
      v.cyl(p.x, p.y, 0.045, 0.06, 0.045, 0.072, 8, C.wallWhite);
      for (const s of [-1, 1]) {
        const c = put(f, a + s * 0.075, o, 0), d = put(f, a + s * 0.045, o, 0);
        v.box(Math.min(c.x, d.x), Math.min(c.y, d.y), Math.max(c.x, d.x), Math.max(c.y, d.y), 0.035, 0.07, C.steelDark);
      }
    }
  }
  return 0.22;
}

// Warehouse, factory or refinery: a loading dock on the water side: a quay
// with a light edge, mooring posts, a crane (a mast with a jib over the
// water and a crate on its cable) and, for one variant, a small moored
// cargo boat. Plain and industrial: concrete, steel, one dark hull.
function dockWater(v, f, vr) {
  const { span, wall, edge } = f;
  const quay = () => {
    sideBox(v, f, -span - 0.04, wall, span + 0.04, edge + 0.06, 0, 0.045, C.pavementDark, C.pavement);
    sideTop(v, f, -span - 0.04, edge + 0.005, span + 0.04, edge + 0.06, 0.0455, C.curb);
  };
  const posts = () => {
    const step = span > 0.6 ? span - 0.1 : span * 2;
    for (let a = -span + 0.1; a < span; a += step) {
      const p = put(f, a, edge + 0.03, 0);
      v.cyl(p.x, p.y, 0.03, 0.045, 0.03, 0.13, 6, C.trunk);
      if (v.detail) v.cyl(p.x, p.y, 0.035, 0.13, 0.035, 0.145, 6, C.wood);
    }
  };
  const crane = () => {
    const a = -span + 0.16, o = wall + 0.14;
    sideBox(v, f, a - 0.035, o - 0.035, a + 0.035, o + 0.035, 0.045, 0.92, C.steelDark);
    sideBox(v, f, a - 0.06, o - 0.22, a + 0.06, o - 0.1, 0.8, 0.88, C.steelDark);
    sideBox(v, f, a - 0.025, o - 0.22, a + 0.025, edge + 0.6, 0.88, 0.92, C.steel);
    sideBox(v, f, a - 0.005, edge + 0.5, a + 0.005, edge + 0.512, 0.56, 0.88, C.steelDark);
    sideBox(v, f, a - 0.07, edge + 0.44, a + 0.07, edge + 0.57, 0.46, 0.56, C.trunk);
  };
  const cargo = () => {
    const a0 = -Math.min(0.3, span * 0.6), a1 = -a0, o0 = edge + 0.12, o1 = Math.min(edge + 0.86, o0 + 0.75);
    boat(v, f, a0, o0, a1, o1, 0.09, C.roofBlueDark, C.trunk);
    // wheelhouse at the stern, a crate on the hold
    sideBox(v, f, a0 + 0.05, o0 + 0.02, a1 - 0.05, o0 + 0.15, 0.09, 0.2, C.wallWhite);
    if (f.seen) sideQuad(v, f, a0 + 0.08, a1 - 0.08, o0 + 0.15, 0.13, 0.17, C.glassDark);
    if (v.detail) sideBox(v, f, -0.06, o0 + 0.22, 0.06, o0 + 0.34, 0.09, 0.17, C.sand);
  };
  // painter order: far to near, so the hidden sides run the list backwards
  const parts = [quay, posts, crane];
  if (vr % 3 === 2) parts.push(cargo);
  for (const part of f.seen ? parts : [...parts].reverse()) part();
  return 0.92;
}

// -------------------------------------------------------------------- models

// Build the model of one building (o as in modelFor: variant, detail, time,
// joined, litSeed). Returns { mesh, top }; tests and tools read mesh.faces
// (3D points) and compile(mesh).
export function buildModel(b, o = {}) {
  const def = BUILDINGS[b.type] || {};
  const w = b.w || def.w || 1, h = b.h || def.h || 1;
  const era = Math.max(0, Math.min(5, b.era | 0));
  const d = Math.max(1, Math.min(3, b.density | 0 || def.density || 1));
  const variant = o.variant, vr = variant % 6;
  const litSeed = o.litSeed;
  // Lit windows: a stable pseudo random subset; upper floors and later eras
  // keep more lights on.
  const rate = [0.42, 0.45, 0.48, 0.5, 0.55, 0.58][era];
  const lit = (index, z) => hash01(Math.imul(index + 1, 73856093) ^ Math.imul(litSeed + 3, 19349663) ^ (z * 97 | 0)) < rate;
  const v = new V({ glow: o.glow, detail: o.detail, lit, seed: litSeed, joined: o.joined });
  const wall = WALLS[era][variant % WALLS[era].length];
  const roof = ROOFS[era][variant % ROOFS[era].length];
  let top = 0.5;
  // Waterfront: the side that faces the water gets its treatment, the
  // hidden sides before the building's own volumes, the seen ones after.
  const side = def.kind === 'zone' ? waterSideOf(b) : null;
  const water = () => {
    const f = sideFrame(side, w, h);
    const x0 = -w / 2 + INSET, x1 = w / 2 - INSET, y0 = -h / 2 + INSET, y1 = h / 2 - INSET;
    if (def.zone === ZONE.RESIDENTIAL) {
      const type = d === 1 ? 'house' : d === 2 ? 'apartment' : 'tower';
      return d === 1 ? houseWater(v, f, era, vr) : towerWater(v, f, era, FLOORS[type][era], glassBlocks(type, era, FLOORS[type][era], x0, y0, x1, y1));
    }
    if (def.zone === ZONE.COMMERCIAL) return cafeWater(v, f, era, vr);
    return dockWater(v, f, vr);
  };
  if (side && !SIDES[side].seen) top = Math.max(top, water());
  if (def.kind === 'landmark') top = landmark(v, b.type, w, h, vr);
  else if (def.kind === 'zone') {
    if (def.zone === ZONE.RESIDENTIAL) top = residential(v, era, d, w, h, wall, roof, vr);
    else if (def.zone === ZONE.COMMERCIAL) top = commercial(v, era, d, w, h, wall, roof, vr);
    else top = industrial(v, era, d, w, h, wall, roof, vr);
  } else top = civic(v, b.type, w, h, wall, roof, vr, o.time, o);
  if (side && SIDES[side].seen) top = Math.max(top, water());
  return { mesh: v.m, top };
}

// --------------------------------------------------------------------- cache

// Compiled models by key. A model is built once per (type, era, density,
// footprint, variant, detail); lit variants are kept per model.
const cache = new Map();
const MAX_CACHE = 4000;

function modelFor(b, o) {
  // shore (water sides of the tile) and parity ((x + y) & 1) matter for
  // the promenade and the pier only; they are 0 for everything else.
  // The water side (b.waterSide) is part of the key: a house facing east
  // and one facing west are different models.
  const key = [b.type, b.era | 0, b.density | 0, b.w, b.h, o.variant, o.detail, o.joined | 0, o.shore | 0, o.parity | 0, waterSideOf(b) || '-'].join('|');
  let m = cache.get(key);
  if (!m) {
    if (cache.size >= MAX_CACHE) cache.clear();
    const built = buildModel(b, { ...o, glow: false });
    m = { faces: compile(built.mesh), top: built.top, glows: new Map(), dims: null };
    cache.set(key, m);
  }
  return m;
}

function glowFor(b, o, m) {
  let g = m.glows.get(o.litSeed);
  if (!g) {
    const built = buildModel(b, { ...o, glow: true });
    g = compile(built.mesh);
    m.glows.set(o.litSeed, g);
  }
  return g;
}

// Variant of a building from its position: colour scheme and small shape
// differences stay stable while the city grows.
function variantOf(b) {
  const n = Math.imul((b.x | 0) + 11, 73856093) ^ Math.imul((b.y | 0) + 7, 19349663) ^ Math.imul((b.id | 0) + 1, 83492791);
  return { variant: Math.floor(hash01(n) * 6), litSeed: Math.floor(hash01(n ^ 0x5bd1) * 4) };
}

// 0 when zoomed out (fewer details), 1 otherwise.
function detailOf(opts) {
  const z = opts && opts.zoom;
  return z !== undefined && z < 0.8 ? 0 : 1;
}

// --------------------------------------------------------------- public draw

// Soft contact shadow of the footprint (the kit's, in tile units around
// the footprint centre), hugging the ground toward the lower right.
function footprintShadow(ctx, sx, sy, w, h, strength = 1) {
  contactShadow(ctx, sx, sy, -w / 2 + 0.06, -h / 2 + 0.06, w / 2 - 0.06, h / 2 - 0.06, strength);
}

// Darker, greyer colours for an unpowered or abandoned building: lit
// windows become dark glass and every colour drops toward grey.
function dimColours(faces) {
  return faces.map((f) => (f.colour === C.windowLit ? C.windowDark : shade(f.colour, 0.72)));
}

// Hover: a light outline around the footprint diamond (and the roofline of
// the model, so tall buildings read as selected too).
function paintOverlay(ctx, sx, sy, w, h, colour) {
  const x0 = -w / 2, x1 = w / 2, y0 = -h / 2, y1 = h / 2;
  const p = (x, y) => [sx + (x - y) * 32, sy + (x + y) * 16];
  const pts = [p(x0, y0), p(x1, y0), p(x1, y1), p(x0, y1)];
  ctx.strokeStyle = colour;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(...pts[0]);
  for (let i = 1; i < 4; i++) ctx.lineTo(...pts[i]);
  ctx.closePath();
  ctx.stroke();
}

export function drawBuilding(ctx, sx, sy, b, opts = {}) {
  if (!b) return 0;
  const def = BUILDINGS[b.type] || {};
  const w = Math.max(1, b.w || def.w || 1), h = Math.max(1, b.h || def.h || 1);
  const o = { ...variantOf(b), detail: detailOf(opts), time: opts.time || 0, joined: opts.joined | 0, shore: opts.shore | 0, parity: opts.parity | 0 };
  const m = modelFor(b, o);
  if (b.id === -1 || opts.preview) ctx.globalAlpha = 0.6;
  footprintShadow(ctx, sx, sy, w, h, opts.abandoned || b.abandoned ? 0.6 : 1);
  const dim = opts.powered === false || opts.abandoned || b.abandoned || b.powered === false;
  if (dim) {
    if (!m.dims) m.dims = dimColours(m.faces);
    paint(ctx, m.faces, sx, sy, m.dims);
  } else paint(ctx, m.faces, sx, sy);
  if (opts.hovered) paintOverlay(ctx, sx, sy, w, h, C.windowLit);
  if (b.id === -1 || opts.preview) ctx.globalAlpha = 1;
  return m.top;
}

// Lit windows, painted by the scene above the night tint. Nothing is lit
// by day, in an unpowered building or on an abandoned lot.
export function drawBuildingGlow(ctx, sx, sy, b, opts = {}) {
  if (!b || opts.abandoned || b.abandoned || opts.powered === false || b.powered === false) return;
  if (!((opts.night || 0) > 0.4)) return;
  const o = { ...variantOf(b), detail: detailOf(opts), time: opts.time || 0, joined: opts.joined | 0, shore: opts.shore | 0, parity: opts.parity | 0 };
  const m = modelFor(b, o);
  const g = glowFor(b, o, m);
  if (!g.length) return;
  paint(ctx, g, sx, sy);
}

export { contactShadow };

// -------------------------------------------------------------- commercial

// Rounded (chamfered) glass corner of a shop or lobby: the cut face glazed.
function glazedCorner(v, x1, y1, z0, z1, c, colour = C.glassDark) {
  v.face([P(x1 - c, y1, z0), P(x1, y1 - c, z0), P(x1, y1 - c, z1), P(x1 - c, y1, z1)], colour, norm(1, 1, 0));
}

function commercial(v, era, d, w, h, wall, roof, vr) {
  const x0 = -w / 2 + INSET, x1 = w / 2 - INSET, y0 = -h / 2 + INSET, y1 = h / 2 - INSET;
  const type = d === 1 ? 'shop' : d === 2 ? 'office' : 'mall';
  const spec = FACADE[era];
  const floors = FLOORS[type][era];
  const z = floors * FLOOR;
  let top = z;

  if (d === 1) {
    // --------------------------------------------------------------- shops
    if (era === 0) {
      // 1890 store: brick, an awning over the shop window, a cornice.
      v.box(x0, y0, x1, y1, 0, z, wall);
      shopfront(v, x0 + 0.02, x1 - 0.02, y1, 0, C.gold, vr % 2 ? C.roofRed : C.copper, C.windowDark);
      facade(v, 'S', y1, x0 + 0.03, x1 - 0.03, z - FLOOR, 1, spec);
      facade(v, 'E', x1, y0 + 0.03, y1 - 0.03, 0, floors, spec);
      ledge(v, x0, y0, x1, y1, z, 0.035, C.wallCream, 0.035);
      flatRoof(v, x0, y0, x1, y1, z + 0.035, C.pavementDark, C.wallCream, 0.06);
      top = z + 0.1;
    } else if (era === 1) {
      // 1922 corner store: plaster under a hip tile roof.
      v.box(x0, y0, x1, y1, 0, z, wall);
      shopfront(v, x0 + 0.02, x1 - 0.02, y1, 0, C.gold, null, C.windowDark);
      facade(v, 'S', y1, x0 + 0.03, x1 - 0.03, z - FLOOR, 1, spec);
      facade(v, 'E', x1, y0 + 0.03, y1 - 0.03, 0, floors, spec);
      ledge(v, x0, y0, x1, y1, z, 0.03, C.wallWhite, 0.03);
      v.hip(x0 - 0.06, y0 - 0.06, x1 + 0.06, y1 + 0.06, z + 0.03, 0.14, roof, 0.2);
      top = z + 0.18;
    } else if (era === 2) {
      // 1940 streamline shop: white, glass corner, a thin canopy.
      const c = 0.16;
      chamferWalls(v, x0, y0, x1, y1, 0, z, c, wall);
      chamferTop(v, x0, y0, x1, y1, z, c, C.pavementDark);
      flatRoof(v, x0, y0, x1, y1, z, C.pavementDark, C.wallWhiteMid, 0.035);
      facade(v, 'S', y1, x0 + 0.03, x1 - c - 0.02, 0, floors, spec);
      facade(v, 'E', x1, y0 + 0.03, y1 - c - 0.02, 0, floors, spec);
      glazedCorner(v, x1, y1, 0, 0.16, c);
      v.box(x0 + 0.02, y1, x1 - c, y1 + 0.07, 0.16, 0.175, C.steel);
      top = z + 0.07;
    } else if (era === 3) {
      // 1980 shop: concrete box, sign band, a rooftop billboard.
      v.box(x0, y0, x1, y1, 0, z, wall);
      shopfront(v, x0 + 0.02, x1 - 0.02, y1, 0, C.gold);
      facade(v, 'S', y1, x0 + 0.03, x1 - 0.03, z - FLOOR, 1, spec);
      facade(v, 'E', x1, y0 + 0.03, y1 - 0.03, 0, floors, spec);
      ledge(v, x0, y0, x1, y1, z, 0.035, C.steelDark, 0.02);
      flatRoof(v, x0, y0, x1, y1, z + 0.035, C.pavementDark, null);
      // billboard on two posts
      const bx0 = x0 + 0.12, bx1 = x1 - 0.12;
      v.box(bx0 + 0.04, y0 + 0.3, bx0 + 0.07, y0 + 0.33, z + 0.035, z + 0.16, C.steelDark);
      v.box(bx1 - 0.07, y0 + 0.3, bx1 - 0.04, y0 + 0.33, z + 0.035, z + 0.16, C.steelDark);
      v.box(bx0, y0 + 0.27, bx1, y0 + 0.36, z + 0.16, z + 0.36, C.wallWhite);
      v.quadS(bx0 + 0.03, bx1 - 0.03, y0 + 0.36, z + 0.19, z + 0.33, C.gold);
      top = z + 0.36;
    } else if (era === 4) {
      // 2000 glass shop: a steel canopy over a glass box.
      v.box(x0, y0, x1, y1, 0, z, FACADE[4].wall);
      curtain(v, 'S', y1, x0 + 0.03, x1 - 0.03, 0, floors, FACADE[4]);
      curtain(v, 'E', x1, y0 + 0.03, y1 - 0.03, 0, floors, FACADE[4]);
      v.box(x0 - 0.02, y1, x1 + 0.02, y1 + 0.1, 0.19, 0.205, C.steel);
      flatRoof(v, x0, y0, x1, y1, z, C.pavementDark, C.steel, 0.03);
      top = z + 0.03;
    } else {
      // 2026: glass box with white slabs and a green roof.
      v.box(x0 + 0.03, y0, x1 - 0.03, y1 - 0.04, 0, z, FACADE[5].wall);
      curtain(v, 'S', y1 - 0.04, x0 + 0.06, x1 - 0.06, 0, floors, FACADE[5]);
      curtain(v, 'E', x1 - 0.03, y0 + 0.03, y1 - 0.07, 0, floors, FACADE[5]);
      for (let r = 1; r < floors; r++) ledge(v, x0 + 0.03, y0, x1 - 0.03, y1 - 0.04, r * FLOOR, 0.018, C.wallWhite, 0.04);
      flatRoof(v, x0 + 0.03, y0, x1 - 0.03, y1 - 0.04, z, C.foliageDark, null);
      v.tree(x0 + 0.24, y0 + 0.26, 0.5, C.foliage);
      top = z + 0.24;
    }
    return top;
  }

  if (d === 2) {
    // ------------------------------------------------------------- offices
    if (era === 0) {
      // 1890 office block: brick, arched heads, a heavy cornice.
      v.box(x0, y0, x1, y1, 0, z, wall);
      facades(v, x0, y0, x1, y1, 0, floors, spec, 1);
      shopfront(v, x0 + 0.1, x1 - 0.1, y1, 0, C.wallCream, null, C.windowDark);
      ledge(v, x0, y0, x1, y1, z, 0.05, C.wallCream, 0.045);
      ledge(v, x0, y0, x1, y1, z - FLOOR - 0.01, 0.02, C.wallCream, 0.03);
      flatRoof(v, x0, y0, x1, y1, z + 0.05, C.pavementDark, C.wallCream, 0.07);
      top = z + 0.12;
    } else if (era === 1) {
      // 1922 Art Deco office: plaster, vertical piers, a stepped crown.
      v.box(x0, y0, x1, y1, 0, z, wall);
      facades(v, x0, y0, x1, y1, 0, floors, spec, 1);
      shopfront(v, x0 + 0.12, x1 - 0.12, y1, 0, C.gold, null, C.windowDark);
      // piers between the window bays
      const bays = 4, pitch = (x1 - x0 - 0.06) / bays;
      for (let i = 0; i <= bays; i++) {
        const px = x0 + 0.03 + i * pitch;
        v.box(px - 0.018, y1 - 0.02, px + 0.018, y1 + 0.03, 0.2, z, C.wallWhite);
      }
      for (let i = 0; i <= 3; i++) {
        const py = y0 + 0.03 + i * (y1 - y0 - 0.06) / 3;
        v.box(x1 - 0.02, py - 0.018, x1 + 0.03, py + 0.018, 0.2, z, C.wallWhite);
      }
      ledge(v, x0, y0, x1, y1, z, 0.04, C.wallWhite, 0.04);
      const t0 = x0 + 0.3, t1 = x1 - 0.3;
      v.box(t0, y0 + 0.3, t1, y1 - 0.3, z + 0.04, z + 0.16, wall);
      v.box(t0 + 0.15, y0 + 0.45, t1 - 0.15, y1 - 0.45, z + 0.16, z + 0.26, C.wallWhite);
      mast(v, 0, (y0 + y1) / 2, z + 0.26, 0.25);
      top = z + 0.51;
    } else if (era === 2) {
      // 1940 streamline office: white, ribbons, rounded corner, two steps.
      const c = 0.18;
      const n1 = Math.ceil(floors * 0.6);
      chamferWalls(v, x0, y0, x1, y1, 0, n1 * FLOOR, c, wall);
      chamferTop(v, x0, y0, x1, y1, n1 * FLOOR, c, C.pavementDark);
      facade(v, 'S', y1, x0 + 0.04, x1 - c - 0.02, 0, n1, spec);
      facade(v, 'E', x1, y0 + 0.04, y1 - c - 0.02, 0, n1, spec);
      glazedCorner(v, x1, y1, 0, 0.15, c);
      const ux0 = x0 + 0.2, uy0 = y0 + 0.2, ux1 = x1 - 0.2, uy1 = y1 - 0.2;
      v.box(ux0, uy0, ux1, uy1, n1 * FLOOR, z, wall);
      facades(v, ux0, uy0, ux1, uy1, n1 * FLOOR, floors - n1, spec);
      flatRoof(v, ux0, uy0, ux1, uy1, z, C.pavementDark, C.wallWhiteMid, 0.05);
      top = z + 0.05;
    } else if (era === 3) {
      // 1980 office slab: dark glass bands, a plain flat roof.
      v.box(x0, y0, x1, y1, 0, z, wall);
      facades(v, x0, y0, x1, y1, 0, floors, spec, 1);
      shopfront(v, x0 + 0.1, x1 - 0.1, y1, 0, C.steelDark);
      flatRoof(v, x0, y0, x1, y1, z, C.pavementDark, C.steelDark, 0.04);
      plant(v, x0 + 0.25, y0 + 0.2, x1 - 0.45, y1 - 0.7, z + 0.04, 0.14);
      top = z + 0.18;
    } else if (era === 4) {
      // 2000 glass office with a setback.
      const split = Math.max(3, floors - 3), zs = split * FLOOR;
      v.box(x0, y0, x1, y1, 0, zs, FACADE[4].wall);
      curtain(v, 'S', y1, x0 + 0.03, x1 - 0.03, 0, split, FACADE[4]);
      curtain(v, 'E', x1, y0 + 0.03, y1 - 0.03, 0, split, FACADE[4]);
      ledge(v, x0, y0, x1, y1, zs, 0.03, C.steel, 0.03);
      const ux0 = x0 + 0.3, uy0 = y0 + 0.2, ux1 = x1 - 0.3, uy1 = y1 - 0.3;
      v.box(ux0, uy0, ux1, uy1, zs + 0.03, z, FACADE[4].wall);
      curtain(v, 'S', uy1, ux0 + 0.03, ux1 - 0.03, zs + 0.03, floors - split, FACADE[4]);
      curtain(v, 'E', ux1, uy0 + 0.03, uy1 - 0.03, zs + 0.03, floors - split, FACADE[4]);
      flatRoof(v, ux0, uy0, ux1, uy1, z, C.pavementDark, C.steel, 0.04);
      mast(v, (ux0 + ux1) / 2, (uy0 + uy1) / 2, z + 0.04, 0.4);
      top = z + 0.45;
    } else {
      // 2026 office tower: glass over a lobby, white slabs, a lit crown.
      const lobby = 2 * FLOOR;
      v.box(x0 - 0.04, y0, x1, y1 + 0.04, 0, lobby, FACADE[5].wall);
      curtain(v, 'S', y1 + 0.04, x0, x1 - 0.03, 0, 2, FACADE[4]);
      const tx0 = x0 + 0.1, ty0 = y0 + 0.1, tx1 = x1 - 0.1, ty1 = y1 - 0.12;
      v.box(tx0, ty0, tx1, ty1, lobby, z, FACADE[5].wall);
      curtain(v, 'S', ty1, tx0 + 0.03, tx1 - 0.03, lobby, floors - 2, FACADE[5]);
      curtain(v, 'E', tx1, ty0 + 0.03, ty1 - 0.03, lobby, floors - 2, FACADE[5]);
      for (let r = 2; r < floors - 2; r += 2) ledge(v, tx0, ty0, tx1, ty1, lobby + r * FLOOR, 0.02, C.wallWhite, 0.045);
      ledge(v, tx0, ty0, tx1, ty1, z, 0.03, C.wallWhite, 0.05);
      const cz = z + 0.03;
      v.box(tx0 + 0.2, ty0 + 0.2, tx1 - 0.2, ty1 - 0.2, cz, cz + 0.1, C.steelDark);
      v.quadS(tx0 + 0.22, tx1 - 0.22, ty1 - 0.19, cz + 0.02, cz + 0.08, C.glassDark);
      v.quadE(ty0 + 0.22, ty1 - 0.22, tx1 - 0.19, cz + 0.02, cz + 0.08, C.glassDark);
      top = cz + 0.1;
    }
    return top;
  }

  // ----------------------------------------------------------------- malls
  if (era === 0) {
    // 1890 market hall: two pitched roofs along the long side.
    const z0 = 2 * FLOOR, ym = (y0 + y1) / 2;
    v.box(x0, y0, x1, y1, 0, z0, wall);
    facades(v, x0, y0, x1, y1, 0, 2, spec, 1);
    facade(v, 'S', y1, x0 + 0.05, x1 - 0.05, 0, 1, spec);
    ledge(v, x0, y0, x1, y1, z0, 0.03, C.wallCream, 0.03);
    v.gableX(x0 - 0.05, y0 - 0.05, x1 + 0.05, ym - 0.01, z0 + 0.03, 0.16, roof, wall);
    v.gableX(x0 - 0.05, ym + 0.01, x1 + 0.05, y1 + 0.05, z0 + 0.03, 0.16, roof, wall);
    // clerestory between the roofs
    v.box(x0 + 0.3, ym - 0.05, x1 - 0.3, ym + 0.05, z0 + 0.03, z0 + 0.16, C.glassDark);
    top = z0 + 0.19;
  } else if (era === 1) {
    // 1922 movie palace: plaster with a tall vertical sign tower.
    v.box(x0, y0, x1, y1, 0, z, wall);
    facades(v, x0, y0, x1, y1, 0, floors, spec, 1);
    facade(v, 'S', y1, x0 + 0.4, x1 - 0.4, 0, 1, spec);
    // marquee over the entrance
    v.box(x0 + 0.6, y1, x1 - 0.6, y1 + 0.14, 0.2, 0.23, C.wallWhite);
    v.quadS(x0 + 0.62, x1 - 0.62, y1 + 0.14, 0.2, 0.23, C.gold);
    ledge(v, x0, y0, x1, y1, z, 0.04, C.wallWhite, 0.04);
    v.hip(x0 - 0.07, y0 - 0.07, x1 + 0.07, y1 + 0.07, z + 0.04, 0.14, roof, 1.2);
    // sign tower at the east end
    const sx0 = x1 - 0.42, sx1 = x1 - 0.16;
    v.box(sx0, y0 + 0.3, sx1, y0 + 0.56, z + 0.04, z + 0.7, wall);
    v.quadS(sx0 + 0.03, sx1 - 0.03, y0 + 0.56, z + 0.14, z + 0.58, C.gold);
    v.quadE(y0 + 0.33, y0 + 0.53, sx1, z + 0.14, z + 0.58, C.goldDark);
    v.box(sx0 - 0.02, y0 + 0.28, sx1 + 0.02, y0 + 0.58, z + 0.7, z + 0.74, C.wallWhite);
    top = z + 0.74;
  } else if (era === 2) {
    // 1940 department store: white block, ribbons, a rounded corner.
    const c = 0.22;
    chamferWalls(v, x0, y0, x1, y1, 0, z, c, wall);
    chamferTop(v, x0, y0, x1, y1, z, c, C.pavementDark);
    flatRoof(v, x0, y0, x1, y1, z, C.pavementDark, C.wallWhiteMid, 0.08);
    facade(v, 'S', y1, x0 + 0.05, x1 - c - 0.03, 0, floors, spec);
    facade(v, 'E', x1, y0 + 0.05, y1 - c - 0.03, 0, floors, spec);
    glazedCorner(v, x1, y1, 0.2, 0.15, c);
    // name band along the top of the south wall
    v.quadS(x0 + 0.2, x1 - c - 0.2, y1, z - 0.05, z + 0.08, C.gold);
    top = z + 0.08;
  } else if (era === 3) {
    // 1980 shopping centre: a big flat box, a long sign, roof plants.
    v.box(x0, y0, x1, y1, 0, z, wall);
    facades(v, x0, y0, x1, y1, 0, floors, spec, 2);
    v.quadS(x0 + 0.1, x1 - 0.1, y1, z - 0.07, z + 0.07, C.gold);
    v.quadE(y0 + 0.1, y1 - 0.1, x1, z - 0.07, z + 0.07, C.gold);
    flatRoof(v, x0, y0, x1, y1, z + 0.07, C.pavementDark, null);
    plant(v, x0 + 0.3, y0 + 0.3, x0 + 0.8, y0 + 0.8, z + 0.07, 0.14);
    plant(v, x0 + 1.1, y0 + 0.5, x1 - 0.5, y0 + 1.0, z + 0.07, 0.12);
    // entrance canopy
    v.box(x0 + 0.9, y1, x1 - 0.9, y1 + 0.2, 0.2, 0.22, C.wallWhiteMid);
    top = z + 0.21;
  } else if (era === 4) {
    // 2000 mall: glass hall with a steel grid and an atrium corner.
    v.box(x0, y0, x1, y1, 0, z, FACADE[4].wall);
    curtain(v, 'S', y1, x0 + 0.03, x1 - 0.03, 0, floors, FACADE[4]);
    curtain(v, 'E', x1, y0 + 0.03, y1 - 0.03, 0, floors, FACADE[4]);
    for (let i = 0; i <= 6; i++) {
      const px = x0 + 0.03 + i * (x1 - x0 - 0.06) / 6;
      v.box(px - 0.015, y1 - 0.02, px + 0.015, y1 + 0.025, 0, z, C.steel);
    }
    for (let i = 0; i <= 6; i++) {
      const py = y0 + 0.03 + i * (y1 - y0 - 0.06) / 6;
      v.box(x1 - 0.02, py - 0.015, x1 + 0.025, py + 0.015, 0, z, C.steel);
    }
    flatRoof(v, x0, y0, x1, y1, z, C.pavementDark, C.steel, 0.04);
    top = z + 0.04;
  } else {
    // 2026 mall: glass with white slabs and a roof garden.
    v.box(x0, y0, x1, y1, 0, z, FACADE[5].wall);
    curtain(v, 'S', y1, x0 + 0.03, x1 - 0.03, 0, floors, FACADE[5]);
    curtain(v, 'E', x1, y0 + 0.03, y1 - 0.03, 0, floors, FACADE[5]);
    for (let r = 2; r < floors; r += 2) ledge(v, x0, y0, x1, y1, r * FLOOR, 0.02, C.wallWhite, 0.05);
    ledge(v, x0, y0, x1, y1, z, 0.03, C.wallWhite, 0.06);
    v.top(x0 + 0.06, y0 + 0.06, x1 - 0.06, y1 - 0.06, z + 0.03, C.foliageDark);
    v.tree(x0 + 0.4, y0 + 0.4, 0.6, C.foliage);
    v.tree(x0 + 0.9, y0 + 0.6, 0.5, C.foliageLight);
    v.tree(x1 - 0.6, y1 - 0.7, 0.55, C.foliageDark);
    top = z + 0.35;
  }
  return top;
}

// -------------------------------------------------------------- industrial

// Sawtooth roof: `teeth` teeth along x, each a long slope rising away from
// the camera and a steep glazed face dropping toward it. Painted west to
// east so every tooth covers the one behind.
function sawtooth(v, x0, y0, x1, y1, z, teeth, rise, roofCol, glassCol) {
  const tw = (x1 - x0) / teeth, g = tw * 0.38;
  for (let i = 0; i < teeth; i++) {
    const xa = x0 + i * tw, xb = xa + tw;
    v.face([P(xa, y0, z), P(xa, y1, z), P(xb - g, y1, z + rise), P(xb - g, y0, z + rise)], roofCol, norm(-(rise), 0, tw - g));
    v.face([P(xb - g, y0, z + rise), P(xb - g, y1, z + rise), P(xb, y1, z), P(xb, y0, z)], glassCol, norm(rise, 0, g));
  }
}

// Roller shutter door on the south wall with horizontal ribs.
function shutter(v, xa, xb, y, z0, z1) {
  v.quadS(xa, xb, y, z0, z1, C.wallWhiteMid);
  for (let zz = z0 + 0.03; zz < z1 - 0.01; zz += 0.03) v.quadS(xa, xb, y, zz, zz + 0.006, C.pavementDark);
}

// Tilted solar panels in rows on a flat roof.
function solarPanels(v, x0, y0, x1, y1, z, rows) {
  const ry = (y1 - y0) / rows;
  for (let r = 0; r < rows; r++) {
    const ya = y0 + r * ry + ry * 0.15, yb = ya + ry * 0.6;
    // from west to east so the near rows and panels cover the far ones
    for (let x = x0; x + 0.3 <= x1 + 0.001; x += 0.34) {
      const xa = Math.min(x, x1 - 0.3), xb = xa + 0.3;
      v.box(xa, ya, xb, yb, z, z + 0.02, C.steelDark);
      v.face([P(xa, yb, z + 0.02), P(xb, yb, z + 0.02), P(xb, ya, z + 0.09), P(xa, ya, z + 0.09)], C.glassDark, norm(0, 0.07, yb - ya));
    }
  }
}

function industrial(v, era, d, w, h, wall, roof, vr) {
  const x0 = -w / 2 + INSET, x1 = w / 2 - INSET, y0 = -h / 2 + INSET, y1 = h / 2 - INSET;
  const type = d === 1 ? 'warehouse' : d === 2 ? 'factory' : 'refinery';
  let top = 0.5;

  if (type === 'refinery') {
    // Tanks, a distillation column and pipes on a paved yard. Later eras
    // paint the tanks white and add solar panels.
    const white = era >= 4, steelCol = white ? C.wallWhite : era < 2 ? C.brickDark : C.steel;
    v.box(x0 - 0.05, y0 - 0.05, x1 + 0.05, y1 + 0.05, 0, 0.03, C.pavementDark);
    v.box(x0 + 0.05, y0 + 0.05, x0 + 0.3, y0 + 0.3, 0.03, 0.5, C.steelDark);
    // far tank first, then the near ones
    v.cyl(x0 + 0.78, y0 + 0.42, 0.34, 0.03, 0.34, 0.52, 10, steelCol, { phase: 0.3 });
    v.cyl(x0 + 0.78, y0 + 0.42, 0.355, 0.52, 0.2, 0.6, 10, steelCol, { phase: 0.3, under: true });
    v.cyl(x0 + 0.45, y1 - 0.42, 0.36, 0.03, 0.36, 0.44, 10, steelCol, { phase: 0.3 });
    v.cyl(x0 + 0.45, y1 - 0.42, 0.375, 0.44, 0.2, 0.51, 10, roof, { phase: 0.3, under: true });
    // distillation column at the east, the tallest thing on the lot
    const cx = x1 - 0.42, cy = y1 - 0.5;
    v.cyl(cx, y0 + 0.45, 0.12, 0.03, 0.1, era >= 3 ? 1.25 : 1.05, 8, C.steel);
    v.cyl(cx, y0 + 0.45, 0.105, 0.5, 0.105, 0.56, 8, C.steelDark);
    v.cyl(cx, y0 + 0.45, 0.105, 0.9, 0.105, 0.96, 8, C.steelDark);
    v.cyl(cx, y0 + 0.45, 0.1, era >= 3 ? 1.25 : 1.05, 0.06, (era >= 3 ? 1.25 : 1.05) + 0.12, 8, C.steel);
    v.cyl(cx, cy, 0.2, 0.03, 0.2, 0.3, 10, steelCol, { phase: 0.3 });
    v.box(cx - 0.03, y0 + 0.45, cx + 0.03, cy + 0.08, 0.28, 0.34, C.steelDark);
    v.box(x0 + 0.1, y1 - 0.18, x1 - 0.1, y1 - 0.12, 0.3, 0.34, C.steelDark);
    if (era >= 2) {
      // flare stack and a pipe rack
      v.cyl(x1 - 0.3, y0 + 0.3, 0.035, 0.03, 0.03, 1.1, 6, C.steelDark);
      v.box(x0 + 0.1, (y0 + y1) / 2 - 0.03, x1 - 0.25, (y0 + y1) / 2 + 0.03, 0.2, 0.26, C.steel);
    }
    if (white) solarPanels(v, x1 - 0.9, y0 + 0.75, x1 - 0.2, y0 + 1.2, 0.03, 2);
    if (era >= 5) v.tree(x1 - 0.25, y1 - 0.25, 0.6, C.foliage);
    return (era >= 3 ? 1.25 : 1.05) + 0.14;
  }

  // Warehouses and factories: a tall shed (two storeys) with era details.
  const shed = 0.36;
  if (type === 'warehouse') {
    if (era === 0) {
      v.box(x0, y0, x1, y1, 0, shed, wall);
      v.quadS(x0 + 0.26, x0 + 0.44, y1, 0.2, 0.32, C.windowDark);
      facade(v, 'E', x1, y0 + 0.03, y1 - 0.03, 0.24, 1, FACADE[0]);
      door(v, x0 + 0.08, x0 + 0.19, y1, 0, 0.13);
      if (vr % 2) v.gableX(x0 - 0.04, y0 - 0.04, x1 + 0.04, y1 + 0.05, shed, 0.15, roof, wall);
      else v.gableY(x0 - 0.04, y0 - 0.04, x1 + 0.04, y1 + 0.05, shed, 0.15, roof, wall);
      top = shed + 0.15;
    } else if (era === 1) {
      v.box(x0, y0, x1, y1, 0, shed, wall);
      facade(v, 'S', y1, x0 + 0.03, x1 - 0.03, 0.24, 1, FACADE[1]);
      shutter(v, x0 + 0.3, x0 + 0.56, y1, 0, 0.18);
      sawtooth(v, x0 - 0.03, y0 - 0.03, x1 + 0.03, y1 + 0.03, shed, 3, 0.09, roof, C.glassDark);
      top = shed + 0.09;
    } else if (era === 2) {
      v.box(x0, y0, x1, y1, 0, shed, wall);
      facade(v, 'E', x1, y0 + 0.03, y1 - 0.03, 0.22, 1, FACADE[2]);
      shutter(v, x0 + 0.28, x0 + 0.6, y1, 0, 0.2);
      flatRoof(v, x0, y0, x1, y1, shed, C.pavementDark, C.wallWhiteMid, 0.03);
      top = shed + 0.03;
    } else if (era === 3) {
      v.box(x0, y0, x1, y1, 0, shed, C.steelDark);
      for (let x = x0 + 0.08; x < x1; x += 0.09) v.box(x - 0.008, y1 - 0.01, x + 0.008, y1 + 0.012, 0, shed, C.steel);
      shutter(v, x0 + 0.28, x0 + 0.6, y1, 0, 0.2);
      flatRoof(v, x0, y0, x1, y1, shed, C.steel, null);
      top = shed;
    } else {
      // 2000 / 2026 logistics shed: skylights or solar, a glass office corner.
      const modern = era === 5;
      v.box(x0, y0, x1 - 0.22, y1, 0, shed, modern ? C.wallWhite : C.wallCreamMid);
      v.box(x1 - 0.24, y0, x1, y1 - 0.1, 0, 0.2, FACADE[4].wall);
      curtain(v, 'S', y1 - 0.1, x1 - 0.22, x1 - 0.02, 0, 1, FACADE[4]);
      curtain(v, 'E', x1, y0 + 0.02, y1 - 0.12, 0, 1, FACADE[4]);
      shutter(v, x0 + 0.06, x0 + 0.36, y1, 0, 0.2);
      flatRoof(v, x0, y0, x1 - 0.22, y1, shed, C.pavementDark, null);
      if (modern) solarPanels(v, x0 + 0.04, y0 + 0.04, x1 - 0.3, y1 - 0.06, shed, 2);
      else for (let i = 0; i < 2; i++) v.top(x0 + 0.06 + i * 0.2, y0 + 0.12, x0 + 0.2 + i * 0.2, y1 - 0.12, shed + 0.004, C.glassDark);
      top = shed + 0.09;
    }
    return top;
  }

  // ------------------------------------------------------------- factories
  const hall = 0.4;
  if (era <= 1) {
    // Brick hall with a sawtooth roof and tall stacks.
    v.box(x0, y0, x1 - 0.42, y1, 0, hall, wall);
    facade(v, 'S', y1, x0 + 0.03, x1 - 0.45, 0.2, 1, FACADE[era]);
    shutter(v, x0 + 0.3, x0 + 0.62, y1, 0, 0.2);
    sawtooth(v, x0 - 0.03, y0 - 0.03, x1 - 0.39, y1 + 0.03, hall, 4, 0.1, roof, C.glassDark);
    // stacks at the back corner, the far one first
    v.cyl(x0 + 0.2, y0 + 0.22, 0.075, 0, 0.055, era ? 1.15 : 0.95, 8, C.brickDark);
    v.cyl(x0 + 0.2, y0 + 0.22, 0.065, (era ? 1.15 : 0.95) - 0.06, 0.065, (era ? 1.15 : 0.95), 8, C.brick);
    v.box(x1 - 0.4, y0 + 0.1, x1 - 0.06, y1 - 0.3, 0, 0.24, C.brick);
    top = era ? 1.15 : 0.95;
  } else if (era === 2) {
    // Concrete hall, steel stack, rooftop vents.
    v.box(x0, y0, x1, y1, 0, hall, wall);
    facade(v, 'S', y1, x0 + 0.03, x1 - 0.03, 0.22, 1, FACADE[2]);
    shutter(v, x0 + 0.3, x0 + 0.66, y1, 0, 0.2);
    flatRoof(v, x0, y0, x1, y1, hall, C.pavementDark, null);
    for (let i = 0; i < 3; i++) v.cyl(x0 + 0.35 + i * 0.5, y0 + 0.35, 0.07, hall, 0.07, hall + 0.1, 6, C.steelDark);
    v.cyl(x1 - 0.25, y0 + 0.25, 0.07, 0, 0.055, 1.05, 8, C.steel);
    v.cyl(x1 - 0.25, y0 + 0.25, 0.075, 0.9, 0.075, 1.0, 8, C.steelDark);
    top = 1.05;
  } else if (era === 3) {
    // Steel hall with tanks and a pipe rack.
    v.box(x0, y0, x1 - 0.5, y1, 0, hall, C.steelDark);
    for (let x = x0 + 0.08; x < x1 - 0.5; x += 0.1) v.box(x - 0.008, y1 - 0.01, x + 0.008, y1 + 0.012, 0, hall, C.steel);
    shutter(v, x0 + 0.3, x0 + 0.64, y1, 0, 0.2);
    flatRoof(v, x0, y0, x1 - 0.5, y1, hall, C.steel, null);
    v.cyl(x1 - 0.28, y1 - 0.3, 0.17, 0, 0.17, 0.42, 10, C.steel);
    v.cyl(x1 - 0.28, y1 - 0.3, 0.18, 0.42, 0.08, 0.5, 10, C.wallWhiteMid);
    v.cyl(x1 - 0.28, y0 + 0.3, 0.17, 0, 0.17, 0.42, 10, C.steel);
    v.cyl(x1 - 0.28, y0 + 0.3, 0.18, 0.42, 0.08, 0.5, 10, C.wallWhiteMid);
    v.box(x1 - 0.46, y0 + 0.3, x1 - 0.1, y1 - 0.3, 0.24, 0.28, C.steelDark);
    v.cyl(x0 + 0.25, y0 + 0.25, 0.06, hall, 0.05, hall + 0.5, 6, C.steelDark);
    top = hall + 0.5;
  } else {
    // 2000 / 2026 plant: a glass front office, solar roof, white stack.
    v.box(x0 + 0.3, y0, x1, y1 - 0.1, 0, hall, FACADE[4].wall);
    curtain(v, 'S', y1 - 0.1, x0 + 0.33, x1 - 0.03, 0, 2, FACADE[era - 2]);
    curtain(v, 'E', x1, y0 + 0.03, y1 - 0.13, 0, 2, FACADE[era - 2]);
    v.box(x0, y0 + 0.3, x0 + 0.28, y1, 0, 0.26, C.wallWhiteMid);
    flatRoof(v, x0, y0 + 0.3, x0 + 0.28, y1, 0.26, C.pavementDark, null);
    solarPanels(v, x0 + 0.03, y0 + 0.34, x0 + 0.25, y1 - 0.04, 0.26, 3);
    flatRoof(v, x0 + 0.3, y0, x1, y1 - 0.1, hall, C.pavementDark, C.wallWhite, 0.05);
    v.cyl(x1 - 0.3, y0 + 0.28, 0.06, hall, 0.05, hall + 0.45, 6, C.wallWhite);
    v.tree(x0 + 0.5, y0 + 0.3, 0.5, C.foliage);
    top = hall + 0.45;
  }
  return top;
}

// -------------------------------------------------------------------- civic

// Service, power, water and park buildings. Timeless shapes with era hints.
function civic(v, type, w, h, wall, roof, vr, time, o = {}) {
  const x0 = -w / 2 + INSET, x1 = w / 2 - INSET, y0 = -h / 2 + INSET, y1 = h / 2 - INSET;
  const spec = FACADE[2];
  let top = 0.5;
  switch (type) {
    case 'park': {
      // lawn with a path, benches and trees
      v.top(x0 - 0.05, y0 - 0.05, x1 + 0.05, y1 + 0.05, 0.012, C.grassLight);
      v.top(-0.14, y0 - 0.05, 0.14, y1 + 0.05, 0.02, C.pavement);
      v.tree(x0 + 0.32, y0 + 0.3, 1, C.foliage);
      v.tree(x1 - 0.36, y0 + 0.42, 0.8, C.foliageLight);
      v.tree(x1 - 0.3, y1 - 0.3, 0.9, C.foliageDark);
      v.tree(x0 + 0.28, y1 - 0.34, 0.6, C.foliageLight);
      v.box(-0.05, -0.26, 0.05, -0.2, 0.02, 0.06, C.trunk);
      v.box(-0.05, 0.2, 0.05, 0.26, 0.02, 0.06, C.trunk);
      return 0.55;
    }
    case 'plaza': {
      v.top(x0 - 0.05, y0 - 0.05, x1 + 0.05, y1 + 0.05, 0.012, C.pavement);
      v.cyl(0, 0, 0.17, 0.012, 0.17, 0.05, 8, C.pavementDark);
      v.cyl(0, 0, 0.15, 0.05, 0.15, 0.06, 8, C.water);
      v.cyl(0, 0, 0.03, 0.06, 0.02, 0.2, 6, C.pavementDark);
      return 0.2;
    }
    case 'tree': {
      v.tree(0, 0, 1.25, [C.foliage, C.foliageLight, C.foliageDark][vr % 3]);
      return 0.65;
    }
    // Waterfront: the models live in shore.js (the shore bee's file).
    case 'promenade': return promenadeModel(v, x0, y0, x1, y1, o.shore | 0, o.parity | 0, o.variant | 0);
    case 'pier': return pierModel(v, x0, y0, x1, y1, o.shore | 0, o.parity | 0);
    case 'wind': {
      // turbine: the blades turn with time (one model per 1/12 turn)
      v.top(x0 + 0.1, y0 + 0.1, x1 - 0.1, y1 - 0.1, 0.03, C.pavement);
      v.cyl(0, 0, 0.05, 0.03, 0.028, 1.1, 6, C.wallWhite);
      v.box(-0.05, -0.05, 0.1, 0.05, 1.06, 1.14, C.wallWhite);
      const a0 = (time || 0) * 2.2;
      for (let i = 0; i < 3; i++) {
        const a = a0 + (i * Math.PI * 2) / 3;
        // blade in the plane x/z (facing the camera), thin along y
        const bx = Math.cos(a), bz = Math.sin(a), L = 0.46;
        const px = -bz * 0.028, pz = bx * 0.028;
        v.face([P(-0.02 + px, -0.05, 1.1 + pz), P(-0.02 - px, -0.05, 1.1 - pz), P(-0.02 + bx * L - px * 0.3, -0.05, 1.1 + bz * L - pz * 0.3), P(-0.02 + bx * L + px * 0.3, -0.05, 1.1 + bz * L + pz * 0.3)], C.wallWhite, SOUTH);
        v.face([P(-0.02 + px, -0.05, 1.1 + pz), P(-0.02 + px, -0.035, 1.1 + pz), P(-0.02 + bx * L + px * 0.3, -0.035, 1.1 + bz * L + pz * 0.3), P(-0.02 + bx * L + px * 0.3, -0.05, 1.1 + bz * L + pz * 0.3)], C.wallWhiteMid, UP);
      }
      v.cyl(-0.02, -0.02, 0.04, 0, 0.04, 0.06, 6, C.steel, { cap: true });
      // hub: a small disc facing the camera
      v.face([P(-0.02 + 0.045, -0.055, 1.1), P(-0.02, -0.055, 1.145), P(-0.02 - 0.045, -0.055, 1.1), P(-0.02, -0.055, 1.055)], C.steel, SOUTH);
      return 1.56;
    }
    case 'solar': {
      v.top(x0 - 0.05, y0 - 0.05, x1 + 0.05, y1 + 0.05, 0.012, C.grassAlt);
      for (let i = 0; i < 3; i++) {
        const px = x0 + 0.12 + i * 0.56;
        v.box(px, y0 + 0.14, px + 0.44, y1 - 0.14, 0.012, 0.06, C.steelDark);
        v.face([P(px, y1 - 0.14, 0.06), P(px + 0.44, y1 - 0.14, 0.06), P(px + 0.44, y0 + 0.14, 0.3), P(px, y0 + 0.14, 0.3)], C.glassDark, norm(0, 0.24, 0.56));
      }
      return 0.3;
    }
    case 'watertower': {
      for (const [dx, dy] of [[-0.2, -0.2], [0.2, -0.2], [0.2, 0.2], [-0.2, 0.2]]) v.box(dx - 0.025, dy - 0.025, dx + 0.025, dy + 0.025, 0, 0.62, C.steelDark);
      v.box(-0.22, -0.22, 0.22, 0.22, 0.6, 0.64, C.steelDark);
      v.cyl(0, 0, 0.32, 0.64, 0.32, 1.0, 10, C.wallCream);
      v.cyl(0, 0, 0.335, 0.7, 0.335, 0.73, 10, C.steelDark);
      v.cyl(0, 0, 0.36, 1.0, 0.05, 1.22, 10, roof);
      return 1.22;
    }
    case 'coal': {
      const z = 0.42;
      v.box(x0 - 0.05, y0 - 0.05, x1 + 0.05, y1 + 0.05, 0, 0.03, C.pavementDark);
      v.box(x0, y0, x1 - 0.5, y1, 0.03, z, C.brickDark);
      facade(v, 'S', y1, x0 + 0.04, x1 - 0.54, 0.03, 2, FACADE[3]);
      flatRoof(v, x0, y0, x1 - 0.5, y1, z, C.pavementDark, null);
      plant(v, x0 + 0.2, y0 + 0.25, x0 + 0.7, y0 + 0.7, z, 0.1);
      // two striped concrete stacks
      v.cyl(x1 - 0.3, y0 + 0.3, 0.1, 0.03, 0.075, 1.3, 8, C.wallWhiteMid);
      for (let i = 1; i < 4; i++) v.cyl(x1 - 0.3, y0 + 0.3, 0.098 - i * 0.007, 0.03 + i * 0.3, 0.09 - i * 0.007, 0.03 + i * 0.3 + 0.06, 8, C.brick);
      v.cyl(x1 - 0.3, y1 - 0.32, 0.1, 0.03, 0.075, 1.15, 8, C.wallWhiteMid);
      for (let i = 1; i < 3; i++) v.cyl(x1 - 0.3, y1 - 0.32, 0.098 - i * 0.007, 0.03 + i * 0.3, 0.09 - i * 0.007, 0.03 + i * 0.3 + 0.06, 8, C.brick);
      // coal pile
      v.cyl(x0 + 0.35, y1 - 0.4, 0.2, 0.03, 0.03, 0.24, 7, C.outline);
      return 1.3;
    }
    case 'fire': {
      const z = 2 * FLOOR;
      v.box(x0, y0, x1, y1, 0, z, C.brick);
      // two appliance doors
      shutter(v, x0 + 0.14, x0 + 0.62, y1, 0, 0.16);
      shutter(v, x0 + 0.76, x1 - 0.14, y1, 0, 0.16);
      facade(v, 'S', y1, x0 + 0.03, x1 - 0.03, z - FLOOR, 1, spec);
      facade(v, 'E', x1, y0 + 0.03, y1 - 0.03, 0, 2, spec);
      ledge(v, x0, y0, x1, y1, z, 0.035, C.wallCream, 0.03);
      flatRoof(v, x0, y0, x1, y1, z + 0.035, C.pavementDark, C.wallCream, 0.05);
      // hose drying tower at the back corner
      v.box(x0 + 0.14, y0 + 0.14, x0 + 0.44, y0 + 0.44, z + 0.035, z + 0.42, C.brick);
      v.quadS(x0 + 0.22, x0 + 0.36, y0 + 0.44, z + 0.2, z + 0.32, C.glassDark);
      v.box(x0 + 0.12, y0 + 0.12, x0 + 0.46, y0 + 0.46, z + 0.42, z + 0.45, C.wallCream);
      return z + 0.45;
    }
    case 'police': {
      const z = 2 * FLOOR;
      v.box(x0, y0, x1, y1, 0, z, C.wallCream);
      facades(v, x0, y0, x1, y1, 0, 2, FACADE[2]);
      door(v, -0.08, 0.08, y1, 0, 0.14, C.glassDark);
      v.quadS(x0 + 0.2, x1 - 0.2, y1, z - 0.06, z + 0.05, C.glassDark);
      v.quadE(y0 + 0.2, y1 - 0.2, x1, z - 0.06, z + 0.05, C.glassDark);
      flatRoof(v, x0, y0, x1, y1, z, C.pavementDark, C.wallWhiteMid, 0.04);
      mast(v, x1 - 0.3, y0 + 0.3, z + 0.04, 0.4);
      return z + 0.44;
    }
    case 'school': {
      const z = 2 * FLOOR;
      v.box(x0, y0, x1, y1 - 0.45, 0, z, C.wallCreamMid);
      facade(v, 'S', y1 - 0.45, x0 + 0.03, x1 - 0.03, 0, 2, FACADE[1]);
      facade(v, 'E', x1, y0 + 0.03, y1 - 0.48, 0, 2, FACADE[1]);
      ledge(v, x0, y0, x1, y1 - 0.45, z, 0.03, C.roofRed, 0.03);
      v.gableX(x0 - 0.03, y0 - 0.03, x1 + 0.03, y1 - 0.42, z + 0.03, 0.14, C.roofRed, C.wallCreamMid);
      // yard and flag pole
      v.top(x0 - 0.04, y1 - 0.46, x1 + 0.04, y1 + 0.04, 0.014, C.pavement);
      v.box(-0.012, y1 - 0.25, 0.012, y1 - 0.226, 0.014, 0.5, C.steel);
      v.quadS(0.012, 0.14, y1 - 0.24, 0.42, 0.48, C.gold);
      v.tree(x1 - 0.25, y1 - 0.2, 0.5, C.foliage);
      return z + 0.17;
    }
    case 'hospital': {
      const z = 4 * FLOOR;
      v.box(x0, y0, x1, y1, 0, z, C.wallWhite);
      facades(v, x0, y0, x1, y1, 0, 4, FACADE[2], 1);
      shopfront(v, x0 + 0.5, x1 - 0.5, y1, 0, C.glassDark);
      v.box(x0 + 0.4, y1, x1 - 0.4, y1 + 0.2, 0.17, 0.19, C.wallWhiteMid);
      flatRoof(v, x0, y0, x1, y1, z, C.pavementDark, C.wallWhiteMid, 0.05);
      plant(v, x0 + 0.3, y0 + 0.3, x1 - 1.0, y1 - 1.2, z, 0.14);
      // red cross on the roof
      v.box(-0.3, -0.05, 0.3, 0.05, z, z + 0.2, C.roofRed);
      v.box(-0.05, -0.3, 0.05, 0.3, z, z + 0.2, C.roofRed);
      return z + 0.2;
    }
    default: {
      v.box(x0, y0, x1, y1, 0, 0.4, wall);
      flatRoof(v, x0, y0, x1, y1, 0.4, C.pavementDark, null);
      return 0.4;
    }
  }
}

// ---------------------------------------------------------------- landmarks

// Visible facets of a tapered elliptic frustum (radii rx, ry scaled by k0 at
// z0 and k1 at z1), back to front. Each entry carries its angles.
function ellFacets(rx, ry, n, phase) {
  const faces = [];
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2 + phase, a1 = ((i + 1) / n) * Math.PI * 2 + phase, am = (a0 + a1) / 2;
    const facing = Math.cos(am) + Math.sin(am);
    if (facing <= 0.02) continue;
    faces.push({ facing, a0, a1, am });
  }
  return faces.sort((p, q) => p.facing - q.facing);
}

function ellPoint(rx, ry, a, k, z) { return P(rx * k * Math.cos(a), ry * k * Math.sin(a), z); }

// The skin of a tapered elliptic shaft.
function shaft(v, rx, ry, n, z0, z1, k0, k1, colour, phase = 0, o = {}) {
  for (const f of ellFacets(rx, ry, n, phase)) {
    const slope = ((rx + ry) / 2) * (k0 - k1) / Math.max(0.01, z1 - z0);
    v.face([ellPoint(rx, ry, f.a0, k0, z0), ellPoint(rx, ry, f.a1, k0, z0), ellPoint(rx, ry, f.a1, k1, z1), ellPoint(rx, ry, f.a0, k1, z1)], colour, norm(Math.cos(f.am), Math.sin(f.am), slope));
  }
  if (o.cap) {
    const ring = [];
    for (let i = 0; i < n; i++) ring.push(ellPoint(rx, ry, (i / n) * Math.PI * 2 + phase, k1, z1));
    v.face(ring, o.capColour || colour, UP);
  }
}

// A ring ledge on an elliptic shaft (a floor line): a thin band sticking out.
function ellRing(v, rx, ry, n, z, k, colour, phase = 0, t = 0.016, out = 0.006) {
  for (const f of ellFacets(rx, ry, n, phase)) {
    v.face([ellPoint(rx, ry, f.a0, k + out, z), ellPoint(rx, ry, f.a1, k + out, z), ellPoint(rx, ry, f.a1, k + out, z + t), ellPoint(rx, ry, f.a0, k + out, z + t)], colour, norm(Math.cos(f.am), Math.sin(f.am), 0.2));
    v.face([ellPoint(rx, ry, f.a0, k, z + t), ellPoint(rx, ry, f.a1, k, z + t), ellPoint(rx, ry, f.a1, k + out, z + t), ellPoint(rx, ry, f.a0, k + out, z + t)], shade(colour, 1.06), UP);
  }
}

// Window panels on the visible facets between angles a0..a1 (inset) and
// heights zb..zt of a shaft whose radius scale at z is k(z).
function ellPanels(v, rx, ry, n, z0, z1, k0, k1, zb, zt, colour, phase = 0, inset = 0.2) {
  const k = (z) => k0 + (k1 - k0) * (z - z0) / Math.max(0.01, z1 - z0);
  for (const f of ellFacets(rx, ry, n, phase)) {
    const da = (f.a1 - f.a0) * inset, a0 = f.a0 + da, a1 = f.a1 - da;
    const p = (a, z) => { const q = ellPoint(rx, ry, a, k(z) + 0.004, z); return q; };
    v.m.poly([p(a0, zb), p(a1, zb), p(a1, zt), p(a0, zt)], colour, { flat: true });
  }
}

function landmark(v, type, w, h, vr) {
  switch (type) {
    case 'salesforce': {
      // Rounded glass column that tapers to a lantern crown.
      const rx = w / 2 - 0.14, ry = h / 2 - 0.22, n = 14, ph = Math.PI / n;
      const body = 3.5, top = 4.25;
      v.top(-w / 2 + 0.02, -h / 2 + 0.02, w / 2 - 0.02, h / 2 - 0.02, 0.04, C.pavement);
      v.box(-0.9, -0.75, 0.9, 0.75, 0.04, 0.2, C.wallWhiteMid);
      shaft(v, rx, ry, n, 0.04, body, 1, 0.94, FACADE[5].wall, ph);
      for (let z = 0.44; z < body - 0.1; z += 0.4) ellRing(v, rx, ry, n, z, 1 - 0.06 * (z - 0.04) / (body - 0.04), C.wallWhiteMid, ph);
      // window panels per floor on the visible facets
      for (let z = 0.24, r = 0; z < body - 0.08; z += 0.2, r++) {
        const k = 1 - 0.06 * (z - 0.04) / (body - 0.04);
        ellPanels(v, rx, ry, n, 0.04, body, 1, 0.94, z + 0.01, z + 0.15, r % 2 ? C.glass : C.glassDim, ph, 0.16);
      }
      shaft(v, rx, ry, n, body, top, 0.94, 0.6, C.glassDim, ph, { cap: true, capColour: C.wallWhite });
      // the lantern: a lit band near the top of the crown
      ellPanels(v, rx, ry, n, body, top, 0.94, 0.6, top - 0.3, top - 0.12, C.windowDark, ph, 0.3);
      return top + 0.01;
    }
    case 'transamerica': {
      // A slender white pyramid with two elevator wings and a spire.
      // Vertical window strips climb the two near slopes.
      const b = 0.78, H = 3.0, z0 = 0.03;
      const s = (z) => b * (1 - z / H);
      v.top(-w / 2 + 0.02, -h / 2 + 0.02, w / 2 - 0.02, h / 2 - 0.02, z0, C.pavement);
      // wings on the east and west flanks (the elevator cores), far one first
      const wy = 0.26, wx = b + 0.16, wz = 1.1;
      for (const side of [-1, 1]) {
        const xa = side < 0 ? -wx : b - 0.02, xb = side < 0 ? -b + 0.02 : wx;
        v.box(xa, -wy, xb, wy, z0, wz, C.wallWhiteMid, { top: C.wallWhite });
        // a dark window band on each wing's south wall
        v.quadS(xa + 0.04, xb - 0.04, wy, wz - 0.16, wz - 0.06, C.glassDark);
      }
      // the pyramid: near slopes first, then the far ones (they show above
      // the ridge), then the window strips on the near slopes
      const near = [
        [[b, b, z0], [-b, b, z0], [0, 0, H]], // south slope (+y): lit
        [[b, -b, z0], [b, b, z0], [0, 0, H]], // east slope (+x): shaded
      ];
      const far = [
        [[-b, -b, z0], [b, -b, z0], [0, 0, H]],
        [[-b, b, z0], [-b, -b, z0], [0, 0, H]],
      ];
      const P3 = (q) => q.map((p) => P(p[0], p[1], p[2]));
      v.face(P3(far[0]), C.wallWhiteMid, norm(0, -H, b));
      v.face(P3(far[1]), C.wallWhiteMid, norm(-H, 0, b));
      v.face(P3(near[0]), C.wallWhite, norm(0, H, b));
      v.face(P3(near[1]), C.wallWhiteMid, norm(H, 0, b));
      // Window strips: each a thin ribbon climbing the slope; `f` is the
      // position across the face (-1..1), so the ribbon tapers with it.
      const strips = [-0.66, -0.22, 0.22, 0.66];
      const half = 0.03, za = z0 + 0.08, zb = H - 0.3;
      for (const [face, side] of [[0, 'S'], [1, 'E']]) {
        const at = (z, k) => {
          const r = s(z);
          return side === 'S' ? P(k * r, r + 0.004, z) : P(r + 0.004, k * r, z);
        };
        for (let i = 0; i < strips.length; i++) {
          const f = strips[i];
          // dashed: a dark ribbon by day with floor lines, lit segments at
          // night on a stable random subset
          for (let z = za; z < zb; z += 0.125) {
            const zt = Math.min(z + 0.1, zb);
            const litSeg = hash01(Math.imul(i + 5, 73856093) ^ Math.imul(face + 1, 19349663) ^ Math.imul((z * 40) | 0, 83492791) ^ Math.imul(v.seed + 1, 3)) < 0.5;
            if (v.glow) {
              if (litSeg) v.m.poly([at(z, f - half), at(z, f + half), at(zt, f + half), at(zt, f - half)], C.windowLit, { flat: true });
            } else if (!litSeg) v.m.poly([at(z, f - half), at(z, f + half), at(zt, f + half), at(zt, f - half)], C.windowDark, { flat: true });
            else v.m.poly([at(z, f - half), at(z, f + half), at(zt, f + half), at(zt, f - half)], C.glassDark, { flat: true });
          }
        }
      }
      // spire
      v.cyl(0, 0, 0.03, H, 0.012, H + 0.5, 4, C.steel, { cap: false });
      return H + 0.5;
    }
    case 'coit': {
      // A fluted concrete column on a plinth: slender, slightly tapered,
      // with vertical slits and a wider observation deck at the top.
      const r = 0.42, z1 = 2.3, n = 12;
      v.top(-w / 2 + 0.02, -h / 2 + 0.02, w / 2 - 0.02, h / 2 - 0.02, 0.03, C.grassAlt);
      v.box(-0.5, -0.5, 0.5, 0.5, 0.03, 0.09, C.pavementDark);
      v.box(-0.46, -0.46, 0.46, 0.46, 0.09, 0.14, C.pavement);
      // the shaft, fluted: alternating facets in two whites
      for (const f of ellFacets(r, r, n, 0)) {
        const col = Math.round(f.am / (Math.PI * 2 / n)) % 2 ? C.wallWhite : C.wallWhiteMid;
        v.face([ellPoint(r, r, f.a0, 1, 0.14), ellPoint(r, r, f.a1, 1, 0.14), ellPoint(r, r, f.a1, 0.92, z1), ellPoint(r, r, f.a0, 0.92, z1)], col, norm(Math.cos(f.am), Math.sin(f.am), 0.03));
      }
      // narrow vertical slits on the visible facets
      for (const f of ellFacets(r, r, n, 0)) {
        const a = f.am, k = 0.97;
        const p = (z) => ellPoint(r, r, a, k, z);
        v.m.poly([p(0.5), ellPoint(r, r, a + 0.05, k, 0.5), ellPoint(r, r, a + 0.05, k, 1.9), p(1.9)], C.windowDark, { flat: true });
      }
      // observation deck: a wider ring and a cap
      v.cyl(0, 0, r * 1.08, z1, r * 1.08, z1 + 0.1, n, C.wallWhiteMid, { cap: false, under: true });
      v.cyl(0, 0, r * 0.95, z1 + 0.1, r * 0.95, z1 + 0.16, n, C.wallWhite, { cap: true });
      v.cyl(0, 0, r * 0.6, z1 + 0.16, r * 0.3, z1 + 0.3, 8, C.wallWhiteMid, { cap: true });
      return z1 + 0.3;
    }
    case 'ferry': {
      // A long arcaded hall with a central clock tower.
      const x0 = -w / 2 + 0.06, x1 = w / 2 - 0.06, y0 = -h / 2 + 0.1, y1 = h / 2 - 0.1;
      v.top(x0 - 0.06, y0 - 0.06, x1 + 0.06, y1 + 0.06, 0.02, C.pavement);
      const zW = 0.42, rise = 0.2;
      // the hall: brick-ish cream walls, arched windows
      v.box(x0, y0, x1, y1, 0.02, zW, C.wallCream);
      const arch = (xa, xb, y, zb, zt) => {
        v.quadS(xa, xb, y, zb, zt - (xb - xa) / 2, C.windowDark);
        // a simple arch top: a half octagon of the window colour
        const xm = (xa + xb) / 2, r = (xb - xa) / 2, zc = zt - r;
        v.face([P(xa, y, zc), P(xm - r * 0.7, y, zt - r * 0.3), P(xm, y, zt), P(xm + r * 0.7, y, zt - r * 0.3), P(xb, y, zc)], C.windowDark, SOUTH);
      };
      const nArch = Math.max(3, Math.round((x1 - x0) / 0.42));
      const pitch = (x1 - x0) / nArch;
      for (let i = 0; i < nArch; i++) {
        const xa = x0 + i * pitch + pitch * 0.22, xb = x0 + (i + 1) * pitch - pitch * 0.22;
        arch(xa, xb, y1, 0.1, 0.36);
      }
      // the hipped roof runs along x
      v.hip(x0 - 0.04, y0 - 0.04, x1 + 0.0, y1 + 0.04, zW, rise, C.roofBlueDark, 1.0);
      // the clock tower rises at the centre, piercing the roof
      const t = 0.2, zT = 1.55;
      v.box(-t, -t, t, t, zW, zT, C.wallCream, { top: C.wallCream });
      v.box(-t - 0.02, -t - 0.02, t + 0.02, t + 0.2, zT, zT + 0.04, C.wallWhiteMid);
      for (let i = 0; i < 4; i++) {
        // arched openings on the south and east faces
        if (i < 2) v.quadS(-0.08, 0.08, t, zT - 0.42, zT - 0.08, C.windowDark);
        else v.quadE(-0.08, 0.08, t, zT - 0.42, zT - 0.08, C.windowDark);
      }
      // clock faces
      v.cyl(0, t + 0.004, 0.1, zT - 0.75, 0.1, zT - 0.73, 12, C.wallWhite, { cap: false });
      // the top: a stepped pediment and a lantern
      v.box(-0.13, -0.13, 0.13, 0.13, zT + 0.04, zT + 0.3, C.wallWhite, { top: C.wallWhite });
      v.cyl(0, 0, 0.1, zT + 0.3, 0.02, zT + 0.55, 8, C.wallWhiteMid, { cap: false });
      return zT + 0.55;
    }
    case 'paintedladies': {
      // A row of three tall narrow Victorian houses on a 2x1 lot, each a
      // different colour, with gables facing the street (+y), bay windows
      // and pitched roofs. The row runs along x.
      const cols = [C.wallCream, C.wallWhite, C.copper];
      const roofs = [C.roofRed, C.roofBlueDark, C.roofRedDark];
      const n = 3, span = w - 0.12, pw = span / n, gap = 0.04;
      const y0 = -h / 2 + 0.16, y1 = h / 2 - 0.1;
      v.top(-w / 2 + 0.02, -h / 2 + 0.02, w / 2 - 0.02, h / 2 - 0.02, 0.015, C.grassLight);
      // a garden strip and a path to each door
      v.top(-w / 2 + 0.04, y1, w / 2 - 0.04, h / 2 - 0.03, 0.02, C.grassAlt);
      for (let i = 0; i < n; i++) {
        const xa = -span / 2 + i * pw + gap / 2, xb = xa + pw - gap;
        const wall = cols[i], roof = roofs[i];
        const z = 0.8;
        v.box(xa, y0, xb, y1, 0.015, z, wall);
        // storey bands: a thin cornice between floors on both visible walls
        for (const zb of [0.3, 0.56]) { v.quadS(xa, xb, y1 + 0.004, zb, zb + 0.02, C.wallWhiteMid); v.quadE(y0, y1, xb + 0.004, zb, zb + 0.02, C.wallWhiteMid); }
        // bay window on the south wall, two storeys tall, with glass
        const bx0 = xa + 0.07, bx1 = xb - 0.07;
        v.box(bx0, y1, bx1, y1 + 0.09, 0.2, z - 0.06, wall, { top: C.wallWhiteMid });
        v.quadS(bx0 + 0.03, bx1 - 0.03, y1 + 0.09, 0.26, z - 0.12, C.windowDark);
        // windows: a column of sash windows on the upper floor on the east
        // wall, and the door below the bay
        v.quadS(xa + 0.1, xa + 0.24, y1, 0.02, 0.17, C.windowDark);
        v.quadE(y0 + 0.1, y0 + 0.3, xb, 0.3, 0.44, C.windowDark);
        v.quadE(y0 + 0.1, y0 + 0.3, xb, 0.52, 0.66, C.windowDark);
        // cornice and a steep gable roof, ridge along y (gable to the street)
        ledge(v, xa, y0, xb, y1, z, 0.03, C.wallWhite, 0.02);
        v.gableY(xa - 0.03, y0 - 0.03, xb + 0.03, y1 + 0.03, z + 0.03, 0.26, roof, wall);
        // a small window in the gable
        v.quadS((xa + xb) / 2 - 0.05, (xa + xb) / 2 + 0.05, y1 + 0.035, z + 0.1, z + 0.2, C.windowDark);
        // painted trim: a white band along the eaves of the gable
        v.quadS(xa - 0.03, xb + 0.03, y1 + 0.035, z + 0.03, z + 0.07, C.wallWhite);
        if (v.detail) chimney(v, xa + 0.14, y0 + 0.14, z + 0.03, 0.3, C.brickDark);
      }
      return 1.15;
    }
    case 'palace': {
      // A rotunda on a colonnade: a domed drum on eight columns, with a
      // long colonnade wing behind it and a lagoon in front.
      const rx = 0.62, ry = 0.62, n = 10;
      // lagoon / plaza
      v.top(-w / 2 + 0.02, -h / 2 + 0.02, w / 2 - 0.02, h / 2 - 0.02, 0.012, C.pavement);
      // colonnade wing at the back (west), far to near
      const cy = 0.1;
      for (let i = 0; i < 4; i++) {
        const x = -w / 2 + 0.3 + i * 0.4;
        v.cyl(x, cy, 0.06, 0.012, 0.05, 0.5, 6, C.wallWhiteMid, { cap: false });
        v.cyl(x, cy, 0.07, 0.5, 0.07, 0.54, 6, C.wallWhite, { cap: true });
      }
      // rotunda base ring
      v.cyl(0, 0.2, rx, 0.012, rx, 0.1, n, C.pavementDark, { cap: true });
      v.cyl(0, 0.2, rx * 0.85, 0.1, rx * 0.85, 0.16, 10, C.wallWhiteMid, { cap: true });
      // drum: columns around a solid core
      v.cyl(0, 0.2, rx * 0.55, 0.16, rx * 0.55, 0.9, 10, C.wallCream, { cap: false });
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        v.cyl(rx * Math.cos(a) * 0.78, 0.2 + ry * Math.sin(a) * 0.78, 0.045, 0.16, 0.04, 0.9, 6, C.wallWhite, { cap: false });
      }
      // entablature ring and dome
      v.cyl(0, 0.2, rx, 0.9, rx, 0.98, n, C.wallWhiteMid, { cap: true });
      v.cyl(0, 0.2, rx * 0.95, 0.98, rx * 0.5, 1.5, 10, C.wallCream, { cap: true });
      v.cyl(0, 0.2, rx * 0.5, 1.5, 0.06, 1.9, 8, C.wallWhite, { cap: true });
      // lantern on top
      v.cyl(0, 0.2, 0.1, 1.9, 0.1, 2.05, 6, C.wallWhiteMid, { cap: true });
      v.cyl(0, 0.2, 0.02, 2.05, 0.0, 2.3, 4, C.steel, { cap: false });
      return 2.3;
    }
    default: break;
  }
  return 0.5;
}
