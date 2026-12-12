// Buildings and landmarks as flat-shaded low poly volumes, built with the
// kit in lowpoly.js. Art direction: .agents/skills/lowpoly-iso/SKILL.md
//
//   drawBuilding(ctx, sx, sy, b, opts)
//          (sx, sy) = centre of the footprint's base diamond:
//          isoToScreen(b.x + (w-1)/2, b.y + (h-1)/2). b = { type, era (0..5),
//          density (1..3), w, h, abandoned?, powered? } and opts = { night
//          (0..1), powered, hovered, zone, abandoned, time }.
//   drawBuildingGlow(ctx, sx, sy, b, opts)   only the lit windows (above the
//          night tint), same contract.
//
// Every building is composed of a few volumes (box, gable, pyramid,
// cylinder) whose faces the kit shades from one light, plus soft contact
// shadows. Windows are small flat quads on the two visible facades. The
// facade materials follow the era: 1890/1922 brick and plaster with pitched
// roofs and small windows, 1940/1980 concrete slabs with flat roofs and
// ribbon windows, 2000/2026 glass towers with setbacks. Density sets the
// number of floors and the footprint.

import { BUILDINGS } from '../sim/core.js';
import { C, normalizeZone } from './palette.js';
import { Mesh, contactShadow, hash01, shade } from './lowpoly.js';

const HW = 32, HH = 16;

// Era style table: wall, roof, window colour, window width/height (in tile
// units), floors per density, pitched roof or flat, glass curtain wall.
const ERA = [
  { wall: C.brick, roof: C.roofRed, win: C.windowDark, ww: 0.1, wh: 0.16, pitched: true, floors: [2, 2, 3] },
  { wall: C.wallCream, roof: C.roofBlue, win: C.windowDark, ww: 0.12, wh: 0.18, pitched: true, floors: [2, 3, 4] },
  { wall: C.wallWhite, roof: C.roofBlueDark, win: C.glassDark, ww: 0.16, wh: 0.16, pitched: false, floors: [3, 4, 5] },
  { wall: C.wallCreamMid, roof: C.steel, win: C.glassDim, ww: 0.2, wh: 0.14, pitched: false, floors: [4, 6, 8] },
  { wall: C.glass, roof: C.steel, win: C.glassDark, ww: 0.22, wh: 0.3, pitched: false, floors: [6, 9, 12], glass: true },
  { wall: C.glass, roof: C.wallWhite, win: C.glassDark, ww: 0.24, wh: 0.34, pitched: false, floors: [8, 12, 16], glass: true },
];

// Floor height in tile units (z): 0.22.
const FLOOR = 0.22;

// Deterministic per-building variation.
function variantOf(b) {
  return hash01(Math.imul((b.x || 0) + 11, 73856093) ^ Math.imul((b.y || 0) + 7, 19349663) ^ (b.era || 0) * 97);
}

// Add a window grid to a mesh on the facade y = y0 (facing -y, lit) and the
// facade x = x1 (facing +x, shaded). Windows are flat quads slightly in
// front of the wall (z-fighting avoided by drawing them after the wall:
// the mesh sorts faces by depth, so equal-depth faces keep insertion order).
function addWindows(m, x0, y0, x1, y1, z0, z1, st, lit, seed) {
  const rows = Math.max(1, Math.floor((z1 - z0) / FLOOR));
  const colsX = Math.max(1, Math.floor((x1 - x0) / (st.ww * 2.6)));
  const colsY = Math.max(1, Math.floor((y1 - y0) / (st.ww * 2.6)));
  const e = 0.004; // push the window slightly out of the wall
  for (let r = 0; r < rows; r++) {
    const z = z0 + r * FLOOR + FLOOR * 0.28;
    for (let c = 0; c < colsX; c++) {
      const x = x0 + (c + 0.5) * (x1 - x0) / colsX - st.ww / 2;
      if (lit && hash01(seed + r * 31 + c * 7) < 0.55) continue; // unlit window
      m.poly([{ x, y: y0 - e, z }, { x: x + st.ww, y: y0 - e, z }, { x: x + st.ww, y: y0 - e, z: z + st.wh }, { x, y: y0 - e, z: z + st.wh }], st.win, { flat: true });
    }
    for (let c = 0; c < colsY; c++) {
      const y = y0 + (c + 0.5) * (y1 - y0) / colsY - st.ww / 2;
      if (lit && hash01(seed + r * 17 + c * 11 + 3) < 0.55) continue;
      m.poly([{ x: x1 + e, y, z }, { x: x1 + e, y: y + st.ww, z }, { x: x1 + e, y: y + st.ww, z: z + st.wh }, { x: x1 + e, y, z: z + st.wh }], st.win, { flat: true });
    }
  }
}

// Build the mesh of a zoned building (house, shop, warehouse ...) from its
// era and density. Returns { mesh, top } where top is the roof height.
function zoneMesh(b, st, seed, glow) {
  const w = b.w || 1, h = b.h || 1;
  const d = Math.max(1, Math.min(3, b.density || 1)) - 1;
  const floors = st.floors[d] + (seed > 0.7 ? 1 : 0);
  const m = new Mesh();
  const inset = 0.08;
  const x0 = -w / 2 + inset, x1 = w / 2 - inset, y0 = -h / 2 + inset, y1 = h / 2 - inset;
  const floorsZ = floors * FLOOR;
  const win = glow ? C.windowLit : st.win;
  const wall = glow ? st.wall : st.wall;

  if (st.pitched && w === 1 && h === 1) {
    // A house: one storey box with a gable roof, ridge along x.
    const z1 = Math.min(floorsZ, FLOOR * 2);
    m.box(x0, y0, x1, y1, 0, z1, wall);
    if (!glow) m.gable(x0 - 0.04, y0 - 0.04, x1 + 0.04, y1 + 0.04, z1, 0.3, st.roof, shade(st.wall, 0.9));
    else {
      // Glow pass: windows only.
      m.poly([{ x: x0 + 0.2, y: y0 - 0.004, z: 0.12 }, { x: x0 + 0.36, y: y0 - 0.004, z: 0.12 }, { x: x0 + 0.36, y: y0 - 0.004, z: 0.34 }, { x: x0 + 0.2, y: y0 - 0.004, z: 0.34 }], win, { flat: true });
    }
    return { mesh: m, top: z1 + 0.3 };
  }

  // Slab: a box with the facade's window grid, optional setbacks for the
  // glass eras (a smaller box on top). The glow pass draws windows only.
  if (!glow) m.box(x0, y0, x1, y1, 0, floorsZ, wall);
  if (!glow) {
    addWindows(m, x0, y0, x1, y1, 0, floorsZ, st, false, seed);
    if (st.glass && d >= 1) {
      const sx0 = x0 + 0.15, sx1 = x1 - 0.15, sy0 = y0 + 0.15, sy1 = y1 - 0.15;
      m.box(sx0, sy0, sx1, sy1, floorsZ, floorsZ + FLOOR * 2, wall);
      addWindows(m, sx0, sy0, sx1, sy1, floorsZ, floorsZ + FLOOR * 2, st, false, seed + 5);
      m.box(sx0 + 0.1, sy0 + 0.1, sx1 - 0.1, sy1 - 0.1, floorsZ + FLOOR * 2, floorsZ + FLOOR * 2 + 0.08, C.steel);
      return { mesh: m, top: floorsZ + FLOOR * 2 + 0.08 };
    }
    // Flat roof: a rim and a rooftop unit.
    m.box(x0, y0, x1, y1, floorsZ, floorsZ + 0.05, st.roof);
    if ((w >= 2 || h >= 2) && seed > 0.3) m.box(-0.12 + seed * 0.2, -0.12, 0.12 + seed * 0.2, 0.12, floorsZ + 0.05, floorsZ + 0.2, C.steel);
  } else {
    addWindows(m, x0, y0, x1, y1, 0, floorsZ, { ...st, win }, true, seed);
  }
  return { mesh: m, top: floorsZ + 0.25 };
}

// Service, power and park buildings by type.
function civicMesh(b, seed, glow) {
  const t = b.type;
  const m = new Mesh();
  const w = b.w || 1, h = b.h || 1;
  const x0 = -w / 2 + 0.1, x1 = w / 2 - 0.1, y0 = -h / 2 + 0.1, y1 = h / 2 - 0.1;
  switch (t) {
    case 'park': case 'plaza': {
      m.ground(-0.5, -0.5, 0.5, 0.5, 0.01, C.forestLight);
      if (!glow) {
        m.tree(-0.2, -0.15, 0.8, C.foliage);
        m.tree(0.22, 0.2, 0.65, C.foliageLight);
        if (t === 'park') m.tree(0.25, -0.25, 0.7, C.foliageDark);
      }
      return { mesh: m, top: 0.8 };
    }
    case 'tree': {
      if (!glow) m.tree(0, 0, 1, C.foliage);
      return { mesh: m, top: 1 };
    }
    case 'wind': {
      if (glow) return { mesh: m, top: 0 };
      m.cylinder(0, 0, 0.06, 0, 0.03, 1.1, 6, C.wallWhite);
      // three blades
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2 + seed * 3;
        const bx = Math.cos(a) * 0.42, by = Math.sin(a) * 0.42;
        m.poly([{ x: 0, y: -0.02, z: 1.1 }, { x: bx, y: by - 0.02, z: 1.1 + 0.03 }, { x: bx, y: by + 0.02, z: 1.1 - 0.03 }, { x: 0, y: 0.02, z: 1.1 }], C.wallWhite, { flat: true });
      }
      return { mesh: m, top: 1.5 };
    }
    case 'solar': {
      m.box(x0, y0, x1, y1, 0, 0.05, C.pavement);
      if (!glow) for (let i = 0; i < 3; i++) m.box(x0 + 0.1 + i * 0.3, y0 + 0.1, x0 + 0.32 + i * 0.3, y1 - 0.1, 0.05, 0.22, C.glassDark);
      return { mesh: m, top: 0.3 };
    }
    case 'watertower': {
      if (glow) return { mesh: m, top: 0 };
      for (const [dx, dy] of [[-0.15, -0.15], [0.15, -0.15], [0.15, 0.15], [-0.15, 0.15]]) m.box(dx - 0.03, dy - 0.03, dx + 0.03, dy + 0.03, 0, 0.6, C.steel);
      m.cylinder(0, 0, 0.3, 0.6, 0.3, 1.05, 8, C.wallCream, C.wallCream);
      m.cylinder(0, 0, 0.32, 1.05, 0.0, 1.3, 8, C.roofRed);
      return { mesh: m, top: 1.3 };
    }
    case 'coal': {
      m.box(x0, y0, x1, y1, 0, 0.5, C.wallCreamMid);
      if (!glow) {
        m.box(x0 + 0.1, y0 + 0.1, x0 + 0.45, y0 + 0.45, 0.5, 1.1, C.brickDark);
        m.box(x1 - 0.4, y1 - 0.4, x1 - 0.1, y1 - 0.1, 0.5, 0.9, C.brickDark);
      }
      return { mesh: m, top: 1.1 };
    }
    case 'fire': case 'police': case 'school': case 'hospital': {
      const wall = t === 'hospital' ? C.wallWhite : t === 'fire' ? C.brick : C.wallCream;
      const floors = t === 'hospital' ? 4 : 2;
      const z = floors * FLOOR;
      m.box(x0, y0, x1, y1, 0, z, wall);
      if (!glow) {
        addWindows(m, x0, y0, x1, y1, 0, z, ERA[2], false, seed);
        m.box(x0, y0, x1, y1, z, z + 0.05, t === 'fire' ? C.roofRed : C.roofBlueDark);
        if (t === 'fire') m.box(x0 + 0.2, y0 + 0.2, x0 + 0.5, y0 + 0.5, z + 0.05, z + 0.5, C.brickDark); // hose tower
        if (t === 'hospital') m.poly([{ x: -0.1, y: y0 - 0.01, z: z - 0.1 }, { x: 0.1, y: y0 - 0.01, z: z - 0.1 }, { x: 0.1, y: y0 - 0.01, z: z - 0.3 }, { x: -0.1, y: y0 - 0.01, z: z - 0.3 }], C.roofRed, { flat: true });
      } else addWindows(m, x0, y0, x1, y1, 0, z, { ...ERA[2], win: C.windowLit }, true, seed);
      return { mesh: m, top: z + 0.5 };
    }
    default: {
      // Generic fallback: a plaster box.
      m.box(x0, y0, x1, y1, 0, 0.5, C.wallCream);
      return { mesh: m, top: 0.5 };
    }
  }
}

// Landmarks: recognisable low poly silhouettes.
function landmarkMesh(b, seed, glow) {
  const t = b.type;
  const m = new Mesh();
  const w = b.w || 1, h = b.h || 1;
  const x0 = -w / 2 + 0.08, x1 = w / 2 - 0.08, y0 = -h / 2 + 0.08, y1 = h / 2 - 0.08;
  switch (t) {
    case 'coit': {
      if (glow) return { mesh: m, top: 0 };
      m.cylinder(0, 0, 0.34, 0, 0.3, 0.18, 8, C.rockLight); // hill plinth
      m.cylinder(0, 0, 0.2, 0.18, 0.16, 1.5, 10, C.wallCream);
      m.cylinder(0, 0, 0.22, 1.5, 0.22, 1.56, 10, C.wallWhite);
      m.cylinder(0, 0, 0.18, 1.56, 0.08, 1.75, 10, C.wallCream);
      return { mesh: m, top: 1.75 };
    }
    case 'transamerica': {
      if (glow) return { mesh: m, top: 0 };
      // A tall tapering pyramid with a spire, white.
      const base = 0.75, top = 0.12, z = 2.6;
      m.poly([{ x: -base, y: -base, z: 0 }, { x: base, y: -base, z: 0 }, { x: top, y: -top, z: z }], C.wallWhite);
      m.poly([{ x: base, y: -base, z: 0 }, { x: base, y: base, z: 0 }, { x: top, y: top, z: z }], shade(C.wallWhite, 0.82));
      m.poly([{ x: base, y: base, z: 0 }, { x: -base, y: base, z: 0 }, { x: -top, y: top, z: z }], shade(C.wallWhite, 0.7));
      m.poly([{ x: -base, y: base, z: 0 }, { x: -base, y: -base, z: 0 }, { x: -top, y: -top, z: z }], shade(C.wallWhite, 0.6));
      m.box(-0.04, -0.04, 0.04, 0.04, z, z + 0.6, C.steel);
      // Wings
      m.box(-base, -base + 0.05, -base + 0.2, base - 0.05, 0, 0.5, shade(C.wallWhite, 0.9));
      m.box(base - 0.2, -base + 0.05, base, base - 0.05, 0, 0.5, shade(C.wallWhite, 0.85));
      return { mesh: m, top: z + 0.6 };
    }
    case 'ferry': {
      m.box(x0, y0, x1, y1, 0, 0.55, C.brick);
      if (!glow) {
        addWindows(m, x0, y0, x1, y1, 0, 0.55, ERA[0], false, seed);
        m.gable(x0 - 0.03, y0 - 0.03, x1 + 0.03, y1 + 0.03, 0.55, 0.25, C.roofBlue, C.brickDark);
        // clock tower at the centre
        m.box(-0.18, -0.18, 0.18, 0.18, 0.55, 1.25, C.wallCream);
        m.pyramid(-0.22, -0.22, 0.22, 0.22, 1.25, 0.35, C.roofBlueDark);
        m.poly([{ x: -0.1, y: -0.185, z: 0.85 }, { x: 0.1, y: -0.185, z: 0.85 }, { x: 0.1, y: -0.185, z: 1.05 }, { x: -0.1, y: -0.185, z: 1.05 }], C.gold, { flat: true });
      } else addWindows(m, x0, y0, x1, y1, 0, 0.55, { ...ERA[0], win: C.windowLit }, true, seed);
      return { mesh: m, top: 1.6 };
    }
    case 'paintedladies': {
      const colours = [C.wallCream, C.roofRed, C.wallWhite, C.glassDim, C.wallCream, C.copper];
      const n = 6, sw = (x1 - x0) / n;
      for (let i = 0; i < n; i++) {
        const cx0 = x0 + i * sw + 0.01, cx1 = x0 + (i + 1) * sw - 0.01;
        const col = glow ? C.windowLit : colours[i % colours.length];
        if (glow) {
          m.poly([{ x: cx0 + 0.04, y: y0 - 0.004, z: 0.1 }, { x: cx1 - 0.04, y: y0 - 0.004, z: 0.1 }, { x: cx1 - 0.04, y: y0 - 0.004, z: 0.2 }, { x: cx0 + 0.04, y: y0 - 0.004, z: 0.2 }], col, { flat: true });
          continue;
        }
        m.box(cx0, y0, cx1, y1, 0, 0.5, col);
        m.gable(cx0, y0, cx1, y1, 0.5, 0.22, i % 2 ? C.roofBlueDark : C.roofRed, shade(col, 0.9));
        m.poly([{ x: cx0 + 0.05, y: y0 - 0.004, z: 0.12 }, { x: cx0 + 0.05, y: y0 - 0.004, z: 0.32 }, { x: cx1 - 0.05, y: y0 - 0.004, z: 0.32 }, { x: cx1 - 0.05, y: y0 - 0.004, z: 0.12 }], C.windowDark, { flat: true });
      }
      return { mesh: m, top: 0.72 };
    }
    case 'palace': {
      if (glow) return { mesh: m, top: 0 };
      // rotunda on a drum, columns around, a lagoon
      m.ground(-0.5, -0.5, 0.5, 0.5, 0.01, C.pavement);
      m.poly([{ x: 0.05, y: -0.5, z: 0.012 }, { x: 0.5, y: -0.5, z: 0.012 }, { x: 0.5, y: 0.5, z: 0.012 }, { x: 0.05, y: 0.5, z: 0.012 }], C.water, { flat: true });
      m.cylinder(-0.2, 0, 0.42, 0, 0.42, 0.12, 12, C.pavement);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        m.cylinder(-0.2 + Math.cos(a) * 0.34, Math.sin(a) * 0.34, 0.035, 0.12, 0.035, 0.6, 5, C.wallCream);
      }
      m.cylinder(-0.2, 0, 0.4, 0.6, 0.4, 0.66, 12, C.wallCream);
      m.cylinder(-0.2, 0, 0.36, 0.66, 0.12, 0.95, 12, C.copper); // dome
      m.cylinder(-0.2, 0, 0.12, 0.95, 0.0, 1.05, 8, C.copperDark);
      return { mesh: m, top: 1.05 };
    }
    case 'salesforce': {
      if (glow) return { mesh: m, top: 0 };
      // Tapering glass column with a rounded top and vertical fins.
      m.box(x0, y0, x1, y1, 0, 0.9, C.glass);
      const s0 = x0 + 0.12, s1 = x1 - 0.12, t0 = y0 + 0.12, t1 = y1 - 0.12;
      m.box(s0, t0, s1, t1, 0.9, 2.2, shade(C.glass, 0.96));
      m.box(s0 + 0.12, t0 + 0.12, s1 - 0.12, t1 - 0.12, 2.2, 3.1, shade(C.glass, 0.92));
      m.cylinder(0, 0, 0.3, 3.1, 0.22, 3.3, 8, C.glassDim);
      m.cylinder(0, 0, 0.22, 3.3, 0.0, 3.42, 8, C.wallWhite);
      addWindows(m, x0, y0, x1, y1, 0, 0.9, { ...ERA[5], ww: 0.06, wh: 0.18 }, false, seed);
      return { mesh: m, top: 3.4 };
    }
    default: return civicMesh(b, seed, glow);
  }
}

function buildMesh(b, opts) {
  const glow = !!opts.glow;
  const seed = variantOf(b);
  const def = BUILDINGS[b.type] || {};
  if (def.kind === 'landmark') return landmarkMesh(b, seed, glow);
  if (def.kind !== 'zone') return civicMesh(b, seed, glow);
  const st = ERA[Math.max(0, Math.min(5, b.era || 0))];
  return zoneMesh(b, st, seed, glow);
}

// Mesh cache per building state (the meshes are re-projected every frame at
// the current zoom; building them is the expensive part).
const cache = new Map();
function meshFor(b, opts) {
  const key = [b.type, b.era, b.density, b.w, b.h, b.x, b.y, opts.glow ? 1 : 0].join('|');
  let m = cache.get(key);
  if (!m) {
    m = buildMesh(b, opts);
    if (cache.size > 3000) cache.clear();
    cache.set(key, m);
  }
  return m;
}

// Draw a building. See the header.
export function drawBuilding(ctx, sx, sy, b, opts = {}) {
  const def = BUILDINGS[b.type] || {};
  const w = b.w || 1, h = b.h || 1;
  const abandoned = opts.abandoned || b.abandoned;
  const dim = abandoned ? 1 : 0;
  const { mesh, top } = meshFor(b, { ...opts, glow: false });
  if (!opts.glowOnly) {
    contactShadow(ctx, sx, sy, -w / 2, -h / 2, w / 2, h / 2, abandoned ? 0.6 : 1);
    mesh.draw(ctx, sx, sy, { dim });
    if (opts.hovered) {
      ctx.strokeStyle = C.windowLit;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(sx, sy - HH);
      ctx.lineTo(sx + HW * w, sy - HH * (w - h));
      ctx.lineTo(sx + HW * (w - h), sy + HH * (w + h) - HH * h);
      ctx.lineTo(sx - HW * h, sy + HH * (h - w) + HH * h);
      ctx.closePath();
      ctx.stroke();
    }
  }
  return top;
}

// Lit windows only, drawn above the night tint.
export function drawBuildingGlow(ctx, sx, sy, b, opts = {}) {
  if (!b || opts.abandoned || b.abandoned || opts.powered === false) return;
  if (!((opts.night || 0) > 0.4)) return; // lit windows show at night only
  const { mesh } = meshFor(b, { ...opts, glow: true });
  mesh.draw(ctx, sx, sy);
}
