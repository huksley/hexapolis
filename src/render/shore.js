// Waterfront models: the promenade (a paved walk with a railing along the
// water) and the pier (a wooden deck on posts over the water). Both are
// 1x1 park buildings from the catalog (kind 'park', see the Waterfront
// contract in PLAN.md) and are drawn from the buildings list like the
// other buildings: buildings.js routes their types here.
//
// The scene hands each of them a `shore` mask (bits 1 N, 2 E, 4 S, 8 W:
// water next to the tile) and a `parity` ((x + y) & 1), so a row of
// promenades alternates its lamps and the pier knows where the land is.
//
//   promenadeModel(v, x0, y0, x1, y1, shore, parity) -> height of the top
//   pierModel(v, x0, y0, x1, y1, shore, parity)      -> height of the top
//
// `v` is the model builder of buildings.js (top, box, cyl, face, flat...);
// coordinates are tile units with the tile spanning -0.5..0.5, z up, the
// water surface at z = 0. The faces are added back to front in the order
// the fixed camera sees them (the painter's order of the kit), so nothing
// inside a model shows through.
//
// Art direction: .agents/skills/lowpoly-iso/SKILL.md
import { C } from './palette.js';
import { BRIDGE_DECK_Z } from './tiles.js';

// Sides of the tile: bit -> outward normal.
const SIDES = [
  { bit: 1, nx: 0, ny: -1 }, // north (-y)
  { bit: 2, nx: 1, ny: 0 },  // east (+x)
  { bit: 4, nx: 0, ny: 1 },  // south (+y)
  { bit: 8, nx: -1, ny: 0 }, // west (-x)
];
const has = (shore, bit) => (shore & bit) !== 0;
const P = (x, y, z) => ({ x, y, z });

// ---------------------------------------------------------------- dimensions

// The walk's surface (tile units above the water); the pavement is a thin
// slab whose side shows as a kerb toward the water.
export const WALK_Z = 0.03;
const SLAB_Z = 0.012; // the ground tiles under a building draw at this height
const EDGE = 0.5;     // the tile edge
const BAND = 0.07;    // width of the edge band on the land sides
const RAIL_IN = 0.05; // the railing stands this far inside the water edge
const RAIL_H = 0.12;  // height of the top rail above the walk
const RAIL_T = 0.018; // thickness of a rail
const POST = 0.024;   // width of a railing post
const LAMP_H = 0.46;  // the lamp head's centre above the walk
const LAMP_TOP = LAMP_H + 0.012; // the cap: the walk's highest point
const BENCH_H = 0.05;
const BENCH_TOP = BENCH_H + 0.05; // the backrest

// The pier's deck: the same height as a bridge deck, so the two read as
// one construction (the pier is a footway version of the bridge).
export const PIER_DECK_Z = BRIDGE_DECK_Z;
const DECK_T = 0.05;    // plank thickness: the deck's side shows above the water
const DECK_HALF = 0.35; // half width of the deck (about 0.7 wide)
const POST_R = 0.045;   // deck posts
const PIER_RAIL_H = 0.1;
const PIER_RAIL_T = 0.016;
const CLEAT = 0.03;
const STEPS = 3;        // steps down from the deck to the bank at its land end
const STEP_RUN = 0.1;   // depth of one step along the deck
const PIER_TOP = PIER_DECK_Z + PIER_RAIL_H + PIER_RAIL_T;

// Colours: the palette's dark metal for the railings and lamps, warm
// pavement for the walk, muted browns for the pier (trunk and the dark
// planks use the palette's warm browns; the posts use the bridge's pier
// grey for what stands in the water).
const RAIL = C.roofBlueDark;
const RAIL_LIGHT = C.steelDark;
const LAMP = C.roofBlueDark;
const WOOD = C.trunk;
const WOOD_LIGHT = C.wallCreamShade; // sunlit plank tops
const WOOD_PALE = C.wallCreamMid;
const WOOD_DARK = C.brickShade;
const POST_IN_WATER = C.bridgeWallDark; // posts standing in the water, like a bridge's piers
const HULL = C.wallWhite;
const HULL_SHADE = C.wallWhiteShade;
const BOAT = C.wallWhite;

// ------------------------------------------------------------- small helpers

// A railing along the edge at y = at (running along x from a0 to a1) or at
// x = at (running along y): a post at each end and every ~0.22, two rails
// as thin boxes. `h` is the height of the top rail above the deck z.
function railing(v, axis, at, a0, a1, z, h = RAIL_H, t = RAIL_T) {
  const n = Math.max(1, Math.round((a1 - a0) / 0.22));
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    const p0 = a - POST / 2, p1 = a + POST / 2;
    if (axis === 'x') v.box(p0, at - POST / 2, p1, at + POST / 2, z, z + h + 0.02, RAIL, { top: RAIL_LIGHT });
    else v.box(at - POST / 2, p0, at + POST / 2, p1, z, z + h + 0.02, RAIL, { top: RAIL_LIGHT });
  }
  for (const hh of [h, h * 0.55]) {
    const z0 = z + hh, z1 = z0 + t;
    if (axis === 'x') v.box(a0, at - t / 2, a1, at + t / 2, z0, z1, RAIL, { top: RAIL_LIGHT });
    else v.box(at - t / 2, a0, at + t / 2, a1, z0, z1, RAIL, { top: RAIL_LIGHT });
  }
}

// A lamp post standing on the walk at (x, y): a slim post, a head with a
// pale glass pane by day and the same pane lit at night (drawn with the
// window helper, so it lands in the glow pass above the night tint), and a
// small cap above it.
function lamp(v, x, y, z) {
  v.box(x - 0.012, y - 0.012, x + 0.012, y + 0.012, z, z + LAMP_H - 0.05, LAMP);
  v.box(x - 0.035, y - 0.035, x + 0.035, y + 0.035, z + LAMP_H - 0.05, z + LAMP_H, LAMP);
  // The pane faces the camera (south and east); the lit one is drawn by
  // the glow pass, the pale glass by day.
  if (v.glow) {
    v.winS(x - 0.026, x + 0.026, y + 0.035, z + LAMP_H - 0.042, z + LAMP_H - 0.01);
    v.winE(y - 0.026, y + 0.026, x + 0.035, z + LAMP_H - 0.042, z + LAMP_H - 0.01);
  } else {
    v.flat([P(x - 0.026, y + 0.035, z + LAMP_H - 0.042), P(x + 0.026, y + 0.035, z + LAMP_H - 0.042), P(x + 0.026, y + 0.035, z + LAMP_H - 0.01), P(x - 0.026, y + 0.035, z + LAMP_H - 0.01)], C.glass);
    v.flat([P(x + 0.035, y - 0.026, z + LAMP_H - 0.042), P(x + 0.035, y + 0.026, z + LAMP_H - 0.042), P(x + 0.035, y + 0.026, z + LAMP_H - 0.01), P(x + 0.035, y - 0.026, z + LAMP_H - 0.01)], C.glass);
  }
  v.box(x - 0.04, y - 0.04, x + 0.04, y + 0.04, z + LAMP_H, z + LAMP_H + 0.012, RAIL, { top: RAIL_LIGHT });
}

// A bench facing the water: a wooden seat on two dark legs, with a low
// back toward the land. `face` is the outward normal of the water side,
// so the seat runs along the water's edge.
function bench(v, x, y, z, face) {
  const s = 0.11;  // half length of the seat
  const d = 0.035; // half depth of the seat
  const leg = 0.012;
  if (face.ny !== 0) {
    const sgn = face.ny; // the back is on the land side, -sgn
    const yb = y - sgn * d, yf = y + sgn * d; // back edge, front edge
    v.box(x - s, yb, x + s, yf, z + BENCH_H - 0.014, z + BENCH_H, WOOD, { top: WOOD_LIGHT });
    v.box(x - s, yb - 0.014, x + s, yb, z + BENCH_H, z + BENCH_H + 0.05, WOOD_DARK, { top: WOOD });
    for (const sx of [-1, 1]) v.box(x + sx * (s - 0.02) - leg, yb + 0.004, x + sx * (s - 0.02) + leg, yf - 0.004, z, z + BENCH_H - 0.014, RAIL);
  } else {
    const sgn = face.nx;
    const xb = x - sgn * d, xf = x + sgn * d;
    v.box(xb, y - s, xf, y + s, z + BENCH_H - 0.014, z + BENCH_H, WOOD, { top: WOOD_LIGHT });
    v.box(xb - 0.014, y - s, xb, y + s, z + BENCH_H, z + BENCH_H + 0.05, WOOD_DARK, { top: WOOD });
    for (const sy of [-1, 1]) v.box(xb + 0.004, y + sy * (s - 0.02) - leg, xf - 0.004, y + sy * (s - 0.02) + leg, z, z + BENCH_H - 0.014, RAIL);
  }
}

// A planter: a low wooden box with soil and a small shrub.
function planter(v, x, y, z) {
  v.box(x - 0.07, y - 0.07, x + 0.07, y + 0.07, z, z + 0.06, WOOD_DARK, { top: WOOD });
  v.box(x - 0.055, y - 0.055, x + 0.055, y + 0.055, z + 0.06, z + 0.07, C.foliageDark);
  v.cyl(x, y, 0.05, z + 0.07, 0.015, z + 0.16, 5, C.foliage);
}

// -------------------------------------------------------------- promenade

// The paved walk: the tile is a pavement slab with a darker edge band on
// the land sides (none on the water sides, where the railing stands), a
// railing along every water side, a lamp on tiles of parity 1, a bench
// facing the water and planters. The paving reaches the tile edge
// uniformly, so a row of promenades reads as one walk. With no water side
// (the hover preview) the walk has its railing on the south side.
export function promenadeModel(v, x0, y0, x1, y1, shore = 0, parity = 0) {
  const e = EDGE, z = WALK_Z;
  const water = shore ? SIDES.filter((s) => has(shore, s.bit)) : [SIDES[2]];
  const land = SIDES.filter((s) => !water.includes(s));
  // The walk itself: a warm pavement slab from the ground up to WALK_Z,
  // its kerb showing toward the water and the camera.
  v.box(-e, -e, e, e, SLAB_Z, z, C.pavementDark, { top: C.pavement });
  // Edge band on the land sides (a kerb of darker pavement, inset).
  for (const s of land) {
    if (s.ny === -1) v.top(-e, -e, e, -e + BAND, z + 0.002, C.pavementDark);
    if (s.ny === 1) v.top(-e, e - BAND, e, e, z + 0.002, C.pavementDark);
    if (s.nx === -1) v.top(-e, -e, -e + BAND, e, z + 0.002, C.pavementDark);
    if (s.nx === 1) v.top(e - BAND, -e, e, e, z + 0.002, C.pavementDark);
  }
  // Railing along every water side.
  for (const s of water) {
    if (s.ny !== 0) railing(v, 'x', s.ny * (e - RAIL_IN), -e + RAIL_IN, e - RAIL_IN, z);
    else railing(v, 'y', s.nx * (e - RAIL_IN), -e + RAIL_IN, e - RAIL_IN, z);
  }
  // Furniture along the water: a bench facing the water (at one end of
  // the walk on parity 0, at the other on parity 1), a lamp by the railing
  // on parity 1 and a planter toward the land corner away from the camera.
  const face = water[0];
  const X = face.ny !== 0; // the water edge runs along x
  const place = (along, cross) => (X ? [along, cross * face.ny] : [cross * face.nx, along]);
  const [bx, by] = place(parity ? 0.16 : -0.16, 0.14);
  bench(v, bx, by, z, face);
  const [px, py] = place(-0.3, -0.3);
  planter(v, px, py, z);
  if (parity) {
    const [lx, ly] = place(-0.3, 0.3);
    lamp(v, lx, ly, z);
    return LAMP_TOP;
  }
  return BENCH_TOP;
}

// ------------------------------------------------------------------- pier

// A wooden pier: a plank deck at the bridge deck's height, running from
// the land out over the water on posts, with steps down to the bank, a low
// railing, cleats and a rowing boat moored alongside on tiles of parity 1.
// With no land side (the hover preview) the deck is rooted on the west
// side.
export function pierModel(v, x0, y0, x1, y1, shore = 0, parity = 0) {
  const z = PIER_DECK_Z, zb = z - DECK_T, H = DECK_HALF;
  const land = SIDES.filter((s) => !has(shore, s.bit));
  const water = SIDES.filter((s) => has(shore, s.bit));
  // The deck runs along the normal of the one land side (a bank on one
  // side of the tile) or of the one water side; when two sides are land it
  // is rooted on the west or east bank if there is one, else on the north
  // or south bank; in open water it runs along x, like the preview.
  const X = land.length === 1 ? land[0].nx !== 0
    : water.length === 1 ? water[0].nx !== 0
      : land.length === 0 || land.some((s) => s.nx !== 0);
  // The sides at the two ends of the deck, and the steps where an end
  // meets the bank (one end only: a deck between two banks is a crossing).
  const endSide = [X ? SIDES[3] : SIDES[0], X ? SIDES[1] : SIDES[2]];
  const rooted = [0, 1].filter((i) => land.includes(endSide[i]));
  const stepEnd = rooted.length === 1 ? rooted[0] : -1;
  const d0 = stepEnd === 0 ? -EDGE + STEPS * STEP_RUN : -EDGE;
  const d1 = stepEnd === 1 ? EDGE - STEPS * STEP_RUN : EDGE;
  const rect = (a0, c0, a1, c1) => (X ? [a0, c0, a1, c1] : [c0, a0, c1, a1]);
  const box = (a0, c0, a1, c1, z0, z1, colour, o) => { const [bx0, by0, bx1, by1] = rect(a0, c0, a1, c1); v.box(bx0, by0, bx1, by1, z0, z1, colour, o); };

  // Steps down to the bank: solid steps, the lowest (outermost) first.
  if (stepEnd >= 0) {
    const sgn = stepEnd === 0 ? -1 : 1, edge = sgn < 0 ? -EDGE : EDGE;
    const rise = (z - WALK_Z) / STEPS;
    for (let i = STEPS; i >= 1; i--) {
      const inner = edge - sgn * (i - 1) * STEP_RUN, outer = edge - sgn * i * STEP_RUN;
      box(Math.min(inner, outer), -H, Math.max(inner, outer), H, SLAB_Z, z - i * rise, WOOD_DARK, { top: WOOD });
    }
  }
  // Posts under the deck: three pairs, standing in the water a little
  // below its surface. Their tops are hidden by the deck.
  for (const a of [d0 + 0.08, (d0 + d1) / 2, d1 - 0.08]) {
    for (const c of [-H + POST_R, H - POST_R]) box(a - POST_R, c - POST_R, a + POST_R, c + POST_R, -0.02, zb, POST_IN_WATER, { top: false });
  }
  // The deck: a slab of planks, its side showing above the water.
  box(d0, -H, d1, H, zb, z, WOOD_DARK, { top: WOOD_LIGHT });
  // Plank lines across the deck.
  const planks = Math.round((d1 - d0) / 0.125);
  for (let i = 1; i < planks; i++) {
    const a = d0 + ((d1 - d0) * i) / planks;
    box(a - 0.006, -H, a + 0.006, H, z, z + 0.004, WOOD_DARK, { top: WOOD_DARK });
  }
  // A low railing along both long sides of the deck.
  for (const sgn of [-1, 1]) {
    const c = sgn * (H - 0.02);
    if (X) railing(v, 'x', c, d0 + 0.04, d1 - 0.04, z, PIER_RAIL_H, PIER_RAIL_T);
    else railing(v, 'y', c, d0 + 0.04, d1 - 0.04, z, PIER_RAIL_H, PIER_RAIL_T);
  }
  // Cleats at the far corners of the deck.
  for (const sc of [-1, 1]) box(d1 - 0.1 - CLEAT, sc * (H - 0.07) - CLEAT, d1 - 0.1 + CLEAT, sc * (H - 0.07) + CLEAT, z, z + 0.035, WOOD_DARK, { top: WOOD });
  // A rowing boat moored alongside, toward the far end of the deck on
  // tiles of parity 1 (inside the tile, so neighbours never cover it).
  if (parity) {
    const [bx, by] = rect(d1 - 0.24, H + 0.1);
    boat(v, bx, by, X);
  }
  return PIER_TOP;
}

// A small rowing boat lying along the deck's run (X) or across it: a hull
// with a flat rim, a sloped near side and a far side, and a thwart.
function boat(v, cx, cy, X) {
  const L = 0.22, W = 0.07; // half length, half width
  const rim = 0.05, keel = -0.01;
  const at = (a, c, zz) => (X ? P(cx + a, cy + c, zz) : P(cx + c, cy + a, zz));
  // The rim, seen from above, then the two sloped sides below it.
  v.face([at(-L, 0, rim), at(0, -W, rim), at(L, 0, rim), at(0, W, rim)], HULL, { x: 0, y: 0, z: 1 });
  v.face([at(-L, 0, rim), at(0, W, rim), at(L, 0, rim), at(0, W * 0.6, keel)], HULL_SHADE, { x: 0, y: 1, z: 0.2 });
  v.face([at(-L, 0, rim), at(0, -W, rim), at(L, 0, rim), at(0, -W * 0.6, keel)], HULL, { x: 0, y: -1, z: 0.2 });
  // A thwart across the hull.
  const t = X ? [cx - 0.02, cy - W * 0.8, cx + 0.02, cy + W * 0.8] : [cx - W * 0.8, cy - 0.02, cx + W * 0.8, cy + 0.02];
  v.top(t[0], t[1], t[2], t[3], rim - 0.015, WOOD_PALE);
}
