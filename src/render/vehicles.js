// Cars, trucks and pedestrians as small low poly models on the road grid.
// Art direction: .agents/skills/lowpoly-iso/SKILL.md
//
//   drawVehicle(ctx, sx, sy, agent, opts)
//          (sx, sy) = the agent's position in world px (isoToScreen of its
//          x, y). agent = { kind: 'car' | 'truck' | 'ped', dir: 0..3 }
//          (0 = -y, 1 = +x, 2 = +y, 3 = -x). opts = { night (0..1) }.
//
// A car is a low box with a cabin box and four wheel cylinders, a truck a
// cab and a container, a pedestrian a capsule body with a head sphere and
// a two-frame walk swing. Models are built once per (kind, colour, dir) in
// the mesh cache and re-projected every frame.

import { CAR_COLORS, PED_COLORS, C } from './palette.js';
import { Mesh, contactShadow, hash01 } from './lowpoly.js';

const HW = 32, HH = 16;

// Model space: +x is "forward". dir rotates it onto the grid.
const DIR_ANGLE = [-Math.PI / 2, 0, Math.PI / 2, Math.PI]; // 0: -y, 1: +x, 2: +y, 3: -x

function rot(p, a) {
  const c = Math.cos(a), s = Math.sin(a);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c, z: p.z };
}

// Build the model with forward along +x, then rotate every point.
function oriented(m, angle) {
  for (const f of m.faces) f.points = f.points.map((p) => rot(p, angle));
  return m;
}

function carMesh(colour) {
  const m = new Mesh();
  const L = 0.42, W = 0.2, z0 = 0.05, z1 = 0.17;
  m.box(-L / 2, -W / 2, L / 2, W / 2, z0, z1, colour); // body
  m.box(-L * 0.28, -W / 2 + 0.02, L * 0.22, W / 2 - 0.02, z1, z1 + 0.1, C.glassDark); // cabin
  m.box(-L * 0.3, -W / 2 + 0.03, L * 0.24, W / 2 - 0.03, z1 + 0.1, z1 + 0.12, colour); // roof
  for (const [dx, dy] of [[-L * 0.3, -W / 2], [L * 0.3, -W / 2], [L * 0.3, W / 2], [-L * 0.3, W / 2]]) {
    // wheels: short cylinders along y (axis sideways)
    const wx = dx, wy = dy;
    const r = 0.06, n = 6;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      const p = (a, yy) => ({ x: wx + Math.cos(a) * r, y: yy, z: 0.06 + Math.sin(a) * r });
      m.poly([p(a0, wy - 0.02), p(a1, wy - 0.02), p(a1, wy + 0.02), p(a0, wy + 0.02)], C.windowDark, { flat: true });
    }
  }
  return m;
}

function truckMesh(colour) {
  const m = new Mesh();
  const L = 0.6, W = 0.24;
  m.box(-L / 2, -W / 2, L / 2 - 0.2, W / 2, 0.06, 0.26, C.wallWhite); // container
  m.box(L / 2 - 0.2, -W / 2 + 0.01, L / 2 - 0.02, W / 2 - 0.01, 0.06, 0.2, colour); // cab
  m.box(L / 2 - 0.19, -W / 2 + 0.03, L / 2 - 0.06, W / 2 - 0.03, 0.2, 0.3, C.glassDark); // cab glass
  for (const dx of [-L * 0.35, L * 0.05, L * 0.38]) {
    for (const wy of [-W / 2, W / 2]) {
      const r = 0.07, n = 6;
      for (let i = 0; i < n; i++) {
        const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
        const p = (a, yy) => ({ x: dx + Math.cos(a) * r, y: yy, z: 0.07 + Math.sin(a) * r });
        m.poly([p(a0, wy - 0.025), p(a1, wy - 0.025), p(a1, wy + 0.025), p(a0, wy + 0.025)], C.windowDark, { flat: true });
      }
    }
  }
  return m;
}

function pedMesh(colour, phase) {
  const m = new Mesh();
  const swing = phase ? 0.06 : -0.06;
  // legs
  m.box(-0.03, -0.05 + swing, 0.03, -0.01 + swing, 0, 0.14, C.steelDark);
  m.box(-0.03, 0.01 - swing, 0.03, 0.05 - swing, 0, 0.14, C.steelDark);
  // body (a small capsule-ish box), head
  m.box(-0.05, -0.06, 0.05, 0.06, 0.14, 0.34, colour);
  m.cylinder(0, 0, 0.06, 0.34, 0.05, 0.44, 6, C.wallCream);
  return m;
}

const cache = new Map();
function modelFor(agent, opts) {
  const kind = agent.kind || 'car';
  const dir = ((agent.dir | 0) % 4 + 4) % 4;
  const id = typeof agent.id === 'number' ? agent.id : (agent.id || '').length || 0;
  const colour = kind === 'ped' ? PED_COLORS[id % PED_COLORS.length] : CAR_COLORS[(id * 7 + 3) % CAR_COLORS.length];
  const phase = kind === 'ped' ? Math.floor((opts.time || 0) * 6 + id) % 2 : 0;
  const key = kind + '|' + colour + '|' + dir + '|' + phase;
  let m = cache.get(key);
  if (!m) {
    if (kind === 'truck') m = truckMesh(colour);
    else if (kind === 'ped') m = pedMesh(colour, phase);
    else m = carMesh(colour);
    oriented(m, DIR_ANGLE[dir]);
    if (cache.size > 512) cache.clear();
    cache.set(key, m);
  }
  return m;
}

export function drawVehicle(ctx, sx, sy, agent, opts = {}) {
  const m = modelFor(agent, opts);
  contactShadow(ctx, sx, sy, -0.18, -0.12, 0.18, 0.12, 0.7);
  m.draw(ctx, sx, sy, { dim: 0 });
}
