// Cars, trucks and pedestrians as small low poly models on the road grid.
// Art direction: .agents/skills/lowpoly-iso/SKILL.md
//
//   drawVehicle(ctx, sx, sy, agent, opts)
//          (sx, sy) = the agent's position in world px (isoToScreen of its
//          x, y). agent = { kind: 'car' | 'truck' | 'ped', dir: 0..3 }
//          (0 = -y, 1 = +x, 2 = +y, 3 = -x). opts = { time (s), night (0..1) }.
//   drawVehicleGlow(ctx, sx, sy, agent, opts)
//          headlights, taillights and the pedestrian's lamp: drawn after the
//          night tint (see scene._drawWindowGlow), only when opts.night > 0.
//
// Models are described in local coordinates with forward along +x (a car
// 0.46 tiles long, 0.22 wide, 0.3 tall) as a list of axis-aligned boxes
// with their centre and half-extents, plus cylinders for the wheels. They
// are rebuilt per direction in world space, not rotated: a rotated box
// would show its hidden walls to the camera. Each box is added with the
// two walls the camera sees (y = y1 lit, x = x1 shaded) and a top, so the
// shading and the painter order hold for every direction.
// Models are cached per (kind, colour, dir, phase, glow).

import { CAR_COLORS, PED_COLORS, C } from './palette.js';
import { Mesh, contactShadow, shade, TILE_W, TILE_H } from './lowpoly.js';
import { tone } from './buildings.js';

const SOUTH = { x: 0, y: 1, z: 0 }, EAST = { x: 1, y: 0, z: 0 }, UP = { x: 0, y: 0, z: 1 };
const P = (x, y, z) => ({ x, y, z });

// Local forward axis for each dir: 0 = -y, 1 = +x, 2 = +y, 3 = -x.
const FWD = [[0, -1], [1, 0], [0, 1], [-1, 0]];

// Facets around a wheel: enough that the rim reads round at playing zoom.
export const WHEEL_FACETS = 12;

// Map a local point (forward along +x, left along +y) to world for dir.
function toWorld(dir, x, y) {
  const [fx, fy] = FWD[dir];
  return [x * fx - y * fy, x * fy + y * fx];
}

// Builder: adds the visible faces of volumes in painter order.
class B {
  constructor(glow) { this.m = new Mesh(); this.glow = glow; }
  face(points, colour, normal) { if (!this.glow) this.m.poly(points, shade(colour, tone(normal)), { flat: true }); return this; }
  flat(points, colour) { this.m.poly(points, colour, { flat: true }); return this; }
  // Axis-aligned world box with both visible walls and the top.
  box(x0, y0, x1, y1, z0, z1, colour, o = {}) {
    this.face([P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1)], o.south || colour, SOUTH);
    this.face([P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), P(x1, y0, z1)], o.east || colour, EAST);
    if (o.top !== false) this.face([P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1)], o.top || colour, UP);
    return this;
  }
  // A box given in local coordinates (centre, half-extents) for a dir.
  lbox(dir, cx, cy, hx, hy, z0, z1, colour, o = {}) {
    const [ax, ay] = toWorld(dir, cx - hx, cy - hy), [bx, by] = toWorld(dir, cx + hx, cy + hy);
    return this.box(Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by), z0, z1, colour, o);
  }
  // Flat quad on a world wall (south: y fixed; east: x fixed).
  quadS(x0, x1, y, z0, z1, colour) { return this.flat([P(x0, y, z0), P(x1, y, z0), P(x1, y, z1), P(x0, y, z1)], colour); }
  quadE(y0, y1, x, z0, z1, colour) { return this.flat([P(x, y0, z0), P(x, y1, z0), P(x, y1, z1), P(x, y0, z1)], colour); }
  // A flat quad on a local wall at height z0..z1. side = 'F' (front, +x
  // local), 'B' (back), 'L' (left, +y local), 'R' (right, -y local).
  //   along  centre along the forward axis (for F/B: the wall's position;
  //           for L/R: the quad's centre, extent +/- ha)
  //   across centre across the axis (for F/B: the quad's centre, extent
  //           +/- hc; for L/R: the wall's position)
  // The quad is drawn on the world wall it lies in, only when that wall
  // faces the camera (south y = y1 or east x = x1); otherwise skipped.
  lquad(dir, side, along, across, ha, hc, z0, z1, colour) {
    const alongX = !!FWD[dir][0]; // forward runs along world x
    if (side === 'F' || side === 'B') {
      // A wall perpendicular to the forward axis: an x-plane when forward
      // runs along x (visible only on the +x side, as the east wall), a
      // y-plane when forward runs along y (visible only on the +y side, as
      // the south wall).
      const [e0x, e0y] = toWorld(dir, along, across - hc), [e1x, e1y] = toWorld(dir, along, across + hc);
      const facing = (side === 'F' ? 1 : -1); // +1: toward the forward direction
      if (alongX) {
        if (FWD[dir][0] * facing < 0) return this; // on the -x side: hidden
        return this.quadE(Math.min(e0y, e1y), Math.max(e0y, e1y), e0x, z0, z1, colour);
      }
      if (FWD[dir][1] * facing < 0) return this; // on the -y side: hidden
      return this.quadS(Math.min(e0x, e1x), Math.max(e0x, e1x), e0y, z0, z1, colour);
    }
    // A wall parallel to the forward axis (the sides): a y-plane when
    // forward runs along x (visible only on the +y side, as the south
    // wall), an x-plane when forward runs along y (visible only on the +x
    // side, as the east wall).
    const [e0x, e0y] = toWorld(dir, along - ha, across), [e1x, e1y] = toWorld(dir, along + ha, across);
    const lateral = (side === 'L' ? 1 : -1); // +1: local +y (left)
    if (alongX) {
      // local +y maps to world +y for dir 1 and to -y for dir 3
      const wy = e0y;
      if (wy < 0) return this; // hidden side
      return this.quadS(Math.min(e0x, e1x), Math.max(e0x, e1x), wy, z0, z1, colour);
    }
    const wx = e0x;
    if (wx < 0) return this; // hidden side
    return this.quadE(Math.min(e0y, e1y), Math.max(e0y, e1y), wx, z0, z1, colour);
  }
  // Small vertical faceted cylinder (head, lamp): the facets facing the
  // camera (+x, +y, up), shaded by tone, then the top.
  dome(cx, cy, r0, z0, r1, z1, colour) {
    const n = 6;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2, am = (a0 + a1) / 2;
      const nx = Math.cos(am), ny = Math.sin(am);
      if (nx + ny < 0.2) continue; // facing away from the camera
      this.face([P(cx + Math.cos(a0) * r0, cy + Math.sin(a0) * r0, z0), P(cx + Math.cos(a1) * r0, cy + Math.sin(a1) * r0, z0), P(cx + Math.cos(a1) * r1, cy + Math.sin(a1) * r1, z1), P(cx + Math.cos(a0) * r1, cy + Math.sin(a0) * r1, z1)], colour, { x: nx, y: ny, z: 0.15 });
    }
    this.face([P(cx - r1, cy - r1, z1), P(cx + r1, cy - r1, z1), P(cx + r1, cy + r1, z1), P(cx - r1, cy + r1, z1)], colour, UP);
    return this;
  }
  // Faceted wheel: a short cylinder with its axis along the local left/right
  // axis (world x or y depending on dir), standing on the ground. WHEEL_FACETS
  // facets around, so the rim reads as a round wheel rather than a diamond;
  // the facets that face away from the camera are culled. A hub cap (dark
  // steel, darker centre) closes the end toward the camera.
  wheel(dir, cx, cy, r, half, colour) {
    const [wx, wy] = toWorld(dir, cx, cy);
    const alongX = !FWD[dir][0]; // dir along y: the axle runs along x
    const n = WHEEL_FACETS;
    const p = (a, h) => {
      const t = Math.cos(a) * r, z = r + Math.sin(a) * r;
      const [ax, ay] = alongX ? [wx + h, wy + t] : [wx + t, wy + h];
      return P(ax, ay, z);
    };
    // +h is the end of the axle toward the camera (+x or +y in world), so
    // the hub cap goes there; the rim points are kept for the cap. Only the
    // facets facing the camera (+x, +y, up) are drawn.
    const rim = [];
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2, am = (a0 + a1) / 2;
      // facet normal (perpendicular to the axle): in the plane (axle-perp, z)
      const nz = Math.sin(am), nt = Math.cos(am);
      // Keep facets whose normal faces the camera: dot with VIEW-ish (1,1,1)
      const nx = alongX ? 0 : nt, ny = alongX ? nt : 0;
      rim.push([a0, p(a0, half)]);
      if (nx + ny + nz * 1.2 <= 0.05) continue;
      const q = [p(a0, -half), p(a1, -half), p(a1, half), p(a0, half)];
      // the facet's outward normal for shading
      const nrm = alongX ? { x: 0, y: nt, z: nz } : { x: nt, y: 0, z: nz };
      this.face(q, colour, nrm);
    }
    // Hub cap: a faceted disc closing the camera-side end of the cylinder,
    // shaded like the end face (normal along the axle), with a small dark
    // centre so it reads as a hub. Drawn after the rim (it is in front).
    const h = half;
    const cap = [];
    for (const [a] of rim) cap.push(p(a, h));
    // Fan around the axle centre; the polygon is convex on screen (a circle
    // seen obliquely), so one face is enough.
    const cn = alongX ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    this.face(cap, C.steelDark, cn);
    // Hub: a smaller, darker disc slightly proud of the cap.
    const hub = rim.map(([a]) => {
      const t = Math.cos(a) * r * 0.45, z = r + Math.sin(a) * r * 0.45;
      const hh = h + 0.004;
      return alongX ? P(wx + hh, wy + t, z) : P(wx + t, wy + hh, z);
    });
    this.face(hub, C.windowDark, cn);
    return this;
  }
}

// ---------------------------------------------------------------- models

// Car: a low body with a shorter cabin on top; glass on the cabin's visible
// walls and between the body's "bonnet" and "boot"; wheels at the corners.
function carModel(dir, colour, glow) {
  const b = new B(glow);
  const L = 0.46, W = 0.21, z0 = 0.07, z1 = 0.2;
  // contact shadow is drawn by drawVehicle (before the model)
  if (!glow) {
    // wheels first (behind the body from the camera where they overlap)
    for (const [fx, fy] of [[-0.15, -1], [0.15, -1], [-0.15, 1], [0.15, 1]]) b.wheel(dir, fx, fy * (W / 2 + 0.012), 0.06, 0.03, C.windowDark);
    // body
    b.lbox(dir, 0, 0, L / 2, W / 2, z0, z1, colour);
    // cabin: narrower and set back, glass on the two visible walls
    b.lbox(dir, -0.03, 0, 0.13, W / 2 - 0.025, z1, z1 + 0.1, colour, { top: colour });
    // glass: on the front and back of the cabin and on its sides (each
    // drawn only when that wall faces the camera)
    for (const side of ['F', 'B', 'L', 'R']) {
      const along = side === 'F' ? 0.1 : side === 'B' ? -0.16 : -0.03;
      const across = side === 'L' ? W / 2 - 0.025 : side === 'R' ? -W / 2 + 0.025 : 0;
      b.lquad(dir, side, along, across, side === 'L' || side === 'R' ? 0.1 : 0, side === 'L' || side === 'R' ? 0 : W / 2 - 0.045, z1 + 0.02, z1 + 0.085, C.glassDark);
    }
    // door line on the visible side
    return b.m;
  }
  // glow: headlights (front, windowLit) and taillights (back, roofRed)
  for (const across of [-0.07, 0.07]) {
    b.lquad(dir, 'F', L / 2, across, 0, 0.025, z1 - 0.06, z1 - 0.015, C.windowLit);
    b.lquad(dir, 'B', -L / 2, across, 0, 0.02, z1 - 0.06, z1 - 0.02, C.roofRed);
  }
  return b.m;
}

// Truck: a cab at the front (colour) with a glass band, a long white
// container behind it, and six wheels.
function truckModel(dir, colour, glow) {
  const b = new B(glow);
  const L = 0.64, W = 0.25, z0 = 0.08, z1 = 0.3;
  if (!glow) {
    for (const [fx, fy] of [[0.22, -1], [0.22, 1], [-0.2, -1], [-0.2, 1], [-0.28, -1], [-0.28, 1]]) b.wheel(dir, fx, fy * W / 2, 0.065, 0.03, C.windowDark);
    // container (white) and cab (colour), cab first (it is behind from the camera when dir points away)
    b.lbox(dir, 0.21, 0, 0.11, W / 2 - 0.01, z0, 0.24, colour);
    b.lbox(dir, -0.1, 0, 0.22, W / 2, z0 + 0.02, z1, C.wallWhite, { top: C.wallWhiteMid });
    // cab glass on the front and sides
    b.lquad(dir, 'F', 0.32, 0, 0, W / 2 - 0.04, 0.15, 0.22, C.glassDark);
    for (const side of ['L', 'R']) b.lquad(dir, side, 0.24, side === 'L' ? W / 2 - 0.01 : -W / 2 + 0.01, 0.06, 0, 0.15, 0.22, C.glassDark);
    // container ribs: a few darker vertical strips on the visible sides
    for (let i = -2; i <= 2; i++) b.lquad(dir, 'L', -0.1 + i * 0.08, W / 2, 0.008, 0, z0 + 0.05, z1 - 0.03, C.wallWhiteShade);
    for (let i = -2; i <= 2; i++) b.lquad(dir, 'R', -0.1 + i * 0.08, -W / 2, 0.008, 0, z0 + 0.05, z1 - 0.03, C.wallWhiteShade);
    return b.m;
  }
  for (const across of [-0.08, 0.08]) {
    b.lquad(dir, 'F', 0.32, across, 0, 0.03, 0.11, 0.15, C.windowLit);
    b.lquad(dir, 'B', -0.32, across, 0, 0.02, 0.2, 0.24, C.roofRed);
  }
  return b.m;
}

// Pedestrian: a torso box (shirt colour), a head, two legs with a walk
// swing, and a darker hair cap. PED_HEIGHT tall: about three quarters of a
// car's height, so a person reads as a person next to a car.
export const PED_HEIGHT = 0.39;
// The model is designed 0.5 tall (the hair cap's top) and scaled by
// PED_SCALE to PED_HEIGHT.
const PED_SCALE = PED_HEIGHT / 0.5;
function pedModel(dir, colour, phase, glow) {
  const b = new B(glow);
  const swing = phase ? 0.045 : -0.045;
  if (!glow) {
    // Legs: two slim boxes side by side with a clear gap between them (a
    // gap at least a third of a leg's width, so they never merge into one
    // post at playing zoom), one forward one back with the walk swing. Each
    // leg reaches up into the torso, so the swing never detaches it.
    // The parts in the model's own frame (x along the walking direction,
    // y across it): { cx, cy, hx, hy, z0, z1 }, recorded for the tests.
    const parts = (b.m.parts = []);
    const k = PED_SCALE;
    // The near leg (the one on the camera side of the body) keeps the trouser
    // colour, the far leg is shaded darker, so the two read as a pair of legs
    // rather than one post.
    const leg = (cx, cy, dark) => { parts.push({ part: 'leg', cx: cx * k, cy: cy * k, hx: 0.028 * k, hy: 0.022 * k, z0: 0, z1: 0.24 * k }); return b.lbox(dir, cx * k, cy * k, 0.028 * k, 0.022 * k, 0, 0.24 * k, dark ? shade(C.windowDark, 0.8) : C.windowDark); };
    const arm = (cx, cy) => { parts.push({ part: 'arm', cx: cx * k, cy: cy * k, hx: 0.022 * k, hy: 0.016 * k, z0: 0.21 * k, z1: 0.34 * k }); return b.lbox(dir, cx * k, cy * k, 0.022 * k, 0.016 * k, 0.21 * k, 0.34 * k, shade(colour, 0.82)); };
    parts.push({ part: 'torso', cx: 0, cy: 0, hx: 0.05 * k, hy: 0.08 * k, z0: 0.2 * k, z1: 0.36 * k });
    leg(swing, -0.04, true); leg(-swing, 0.04, false);
    b.lbox(dir, 0, 0, 0.05 * k, 0.08 * k, 0.2 * k, 0.36 * k, colour);
    arm(-swing, -0.094); arm(swing, 0.094);
    // head: a small faceted cylinder (skin) with a hair cap, shaded like
    // the rest of the models (tone), visible facets only. Narrower than the
    // shoulders, so the figure reads as a head on a body, not a post.
    b.dome(0, 0, 0.046 * k, 0.36 * k, 0.044 * k, 0.45 * k, C.wallCream);
    b.dome(0, 0, 0.047 * k, 0.45 * k, 0.03 * k, 0.5 * k, C.brickDark);
    return b.m;
  }
  return b.m;
}

// The pedestrian's mesh for a direction and walk phase (tests and the
// specimen tools): the legs, torso, arms and head as 3D faces.
export function pedestrianMesh(dir = 0, phase = 0, colour = PED_COLORS[0]) {
  return pedModel(((dir | 0) % 4 + 4) % 4, colour, phase, false);
}

// ---------------------------------------------------------------- sidewalk

// Sides of the agent's road tile that carry a sidewalk (road bitmask order:
// 1 north, 2 east, 4 south, 8 west). The walkable centre of a sidewalk is
// WALK_OFFSET tile units in from the tile edge (tiles.js: a 0.2 band with a
// 0.05 curb inside it).
export const WALK_OFFSET = 0.35;
// Without a sidewalk the pedestrian keeps to the edge of the road: the same
// distance from the tile centre, so it never walks down the middle of a lane.
const EDGE_OFFSET = WALK_OFFSET;

// The side a pedestrian keeps to, as a sidewalk bit (1, 2, 4 or 8): a stable
// choice from the agent's id and direction, preferring a side that has a
// sidewalk. Walking on the right (relative to travel) is the default, like
// the traffic; ids flip it, so two pedestrians on one street pass each other.
//   dir 0 (-y): right = west (8), left = east (2)
//   dir 1 (+x): right = south (4), left = north (1)
//   dir 2 (+y): right = east (2), left = west (8)
//   dir 3 (-x): right = north (1), left = south (4)
const RIGHT = [8, 4, 2, 1];
const LEFT = [2, 1, 8, 4];
// World step (dx, dy) from the tile centre toward a sidewalk side.
const SIDE_STEP = { 1: [0, -1], 2: [1, 0], 4: [0, 1], 8: [-1, 0] };

export function pedestrianSide(agent) {
  const dir = ((agent.dir | 0) % 4 + 4) % 4;
  const id = typeof agent.id === 'number' ? agent.id : String(agent.id || '').length;
  const sidewalks = (agent.sidewalks | 0) & 15;
  const right = RIGHT[dir], left = LEFT[dir];
  // Prefer the side that has a sidewalk; with both or neither, odd ids keep
  // right and even ids keep left.
  const hasR = !!(sidewalks & right), hasL = !!(sidewalks & left);
  if (hasR && !hasL) return right;
  if (hasL && !hasR) return left;
  return (id & 1) ? right : left;
}

// Offset (dx, dy) in tile units to add to the agent's position before the
// iso projection: toward the chosen sidewalk side, or toward the road edge
// when the street has no sidewalk. Null for anything but a pedestrian.
export function pedestrianOffset(agent) {
  if (!agent || agent.kind !== 'ped') return null;
  const side = pedestrianSide(agent);
  const [sx, sy] = SIDE_STEP[side];
  const d = ((agent.sidewalks | 0) & side) ? WALK_OFFSET : EDGE_OFFSET;
  return { dx: sx * d, dy: sy * d, side };
}

// ---------------------------------------------------------------- cache

const cache = new Map();
function modelFor(agent, opts, glow) {
  const kind = agent.kind === 'truck' || agent.kind === 'ped' ? agent.kind : 'car';
  const dir = ((agent.dir | 0) % 4 + 4) % 4;
  const id = typeof agent.id === 'number' ? agent.id : String(agent.id || '').length;
  const colours = kind === 'ped' ? PED_COLORS : CAR_COLORS;
  // spread colours over ids (odd step so neighbouring ids differ)
  const colour = colours[(id * 5 + 1) % colours.length];
  const phase = kind === 'ped' ? Math.floor((opts.time || 0) * 5 + id) % 2 : 0;
  const key = kind + '|' + colour + '|' + dir + '|' + phase + '|' + (glow ? 1 : 0);
  let m = cache.get(key);
  if (!m) {
    if (kind === 'truck') m = truckModel(dir, colour, glow);
    else if (kind === 'ped') m = pedModel(dir, colour, phase, glow);
    else m = carModel(dir, colour, glow);
    if (cache.size > 1024) cache.clear();
    cache.set(key, m);
  }
  return m;
}

// Footprint of the shadow per kind (local, forward along x): [x0, y0, x1, y1]
const SHADOW = { car: [-0.26, -0.12, 0.26, 0.12], truck: [-0.35, -0.14, 0.35, 0.14], ped: [-0.08, -0.08, 0.08, 0.08] };

export function drawVehicle(ctx, sx, sy, agent, opts = {}) {
  const m = modelFor(agent, opts, false);
  const kind = agent.kind === 'truck' || agent.kind === 'ped' ? agent.kind : 'car';
  const dir = ((agent.dir | 0) % 4 + 4) % 4;
  // A pedestrian stands on the sidewalk of its road tile (or near the edge
  // of a road without one), not in the middle of the lane: the offset is in
  // world tile units, across the road, before the iso projection. The depth
  // sort (a.x + a.y) stays the agent's own.
  const off = kind === 'ped' ? pedestrianOffset({ ...agent, sidewalks: opts.sidewalks }) : null;
  if (off) { sx += (off.dx - off.dy) * TILE_W / 2; sy += (off.dx + off.dy) * TILE_H / 2; }
  const draw = { dim: 0 };
  if (opts.shear) draw.shear = opts.shear; // on a bridge ramp: tilt with the slope
  if (opts.shadow === false) return m.draw(ctx, sx, sy, draw);
  const s = SHADOW[kind];
  const [ax, ay] = toWorld(dir, s[0], s[1]), [bx, by] = toWorld(dir, s[2], s[3]);
  contactShadow(ctx, sx, sy, Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by), kind === 'ped' ? 0.5 : 0.8);
  m.draw(ctx, sx, sy, draw);
}

// Headlights and taillights at night (windowLit / roofRed), after the tint.
export function drawVehicleGlow(ctx, sx, sy, agent, opts = {}) {
  if (!(opts.night > 0.4)) return;
  if (agent.kind === 'ped') return;
  modelFor(agent, opts, true).draw(ctx, sx, sy, opts.shear ? { dim: 0, shear: opts.shear } : { dim: 0 });
}
