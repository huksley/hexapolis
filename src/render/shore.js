// Waterfront models: the promenade (a paved walk with a railing along the
// water) and the pier (a wooden deck on posts over the water). Both are
// 1x1 park buildings from the catalog (kind 'park', see the Waterfront
// contract in PLAN.md) and are drawn from the buildings list like the
// other buildings: buildings.js routes their types here.
//
// The scene hands each of them a `shore` mask (bits 1 N, 2 E, 4 S, 8 W:
// water next to the tile; bit 16: a pier on the west or east neighbour,
// bit 32: a pier on the north or south neighbour, so a row of piers joins
// up and the promenade leaves a gap in its railing where a pier lands)
// and a `parity` ((x + y) & 1), so a row of promenades alternates its
// lamps and the pier knows where the land is. The pier bits are optional:
// without them a pier in open water runs along x.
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
// Optional bits of the shore mask: a pier neighbour along x (16) or y (32).
const PIER_X = 16, PIER_Y = 32;
const GAP = [-0.26, 0.26]; // the railing opening where a pier's stair lands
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
export const LAMP_TOP = LAMP_H + 0.012; // the cap: the walk's highest point
const BENCH_H = 0.05;
const BENCH_TOP = BENCH_H + 0.05; // the backrest
export const PLANTER_TOP = 0.19;        // the shrub on the planter

// The pier's deck: the same height as a bridge deck, so the two read as
// one construction (the pier is a footway version of the bridge).
export const PIER_DECK_Z = BRIDGE_DECK_Z;
const DECK_T = 0.05;    // plank thickness: the deck's side shows above the water
const DECK_HALF = 0.35; // half width of the deck (about 0.7 wide)
const POST_R = 0.035;   // deck posts
const PIER_RAIL_H = 0.1;
const PIER_RAIL_T = 0.016;
const CLEAT = 0.03;
const STEPS = 3;        // steps down from the deck to the bank at its land end
const STEP_HALF = 0.2;  // half width of the stair (narrower than the deck)
const STEP_RUN = 0.1;   // depth of one step along the deck
const PIER_TOP = PIER_DECK_Z + PIER_RAIL_H + 0.02; // the posts crown the rails

// Colours: the palette's dark metal for the railings and lamps, warm
// pavement for the walk, muted browns for the pier (trunk and the dark
// planks use the palette's warm browns; the posts use the bridge's pier
// grey for what stands in the water).
const RAIL = C.roofBlueDark;
const RAIL_LIGHT = C.steelDark;
const LAMP = C.roofBlueDark;
const WOOD = C.wood;      // planks: the same wood as the decks and docks
const WOOD_LIGHT = C.wood;
const WOOD_SIDE = C.trunk; // the deck's side, in shade
const WOOD_PALE = C.wallCreamMid;
const WOOD_LINE = C.brickShade; // plank lines, cleats, bench backs
const POST_IN_WATER = C.bridgePier; // posts standing in the water, like a bridge's piers
const POST_CAP = C.bridgeWallDark;
const HULL = C.wallWhite;       // the hull's camera side
const HULL_FAR = C.wallWhiteShade; // the hull's far side
const HULL_PALE = C.wallWhiteMid;  // the gunwale
const HULL_INNER = C.roofBlueDark; // the inside of the boat

// ------------------------------------------------------------- small helpers

// A railing along the edge at y = at (running along x from a0 to a1) or at
// x = at (running along y): a post at each end and every ~0.22, two rails
// as thin boxes. `h` is the height of the top rail above the deck z.
// Railing along `axis` at the cross coordinate `at`, from a0 to a1,
// standing on z, with rails at h and 0.55 h. Posts every ~0.22 carry two
// rails. An optional gap [gap0, gap1] (along the axis) leaves an
// opening: a post at each side of the gap, no rail across it.
function railing(v, axis, at, a0, a1, z, h = RAIL_H, t = RAIL_T, gap = null) {
  const gap0 = gap ? gap[0] : null, gap1 = gap ? gap[1] : null;
  const box = (p0, p1, q0, q1, z0, z1) => (axis === 'x' ? v.box(p0, q0, p1, q1, z0, z1, RAIL, { top: RAIL_LIGHT }) : v.box(q0, p0, q1, p1, z0, z1, RAIL, { top: RAIL_LIGHT }));
  const n = Math.max(1, Math.round((a1 - a0) / 0.22));
  const posts = [];
  for (let i = 0; i <= n; i++) posts.push(a0 + ((a1 - a0) * i) / n);
  if (gap0 !== null && gap1 !== null) {
    // the opening: the posts nearest to it move to its edges
    posts.push(gap0, gap1);
  }
  for (const a of posts) {
    if (gap0 !== null && a > gap0 + POST && a < gap1 - POST) continue;
    box(a - POST / 2, a + POST / 2, at - POST / 2, at + POST / 2, z, z + h + 0.02);
  }
  const runs = gap0 !== null && gap1 !== null ? [[a0, gap0], [gap1, a1]] : [[a0, a1]];
  for (const hh of [h, h * 0.55]) {
    const z0 = z + hh, z1 = z0 + t;
    for (const [r0, r1] of runs) box(r0, r1, at - t / 2, at + t / 2, z0, z1);
  }
}

// A lamp post standing on the walk at (x, y): a slim post, a head with a
// pale glass pane by day and the same pane lit at night (drawn with the
// window helper, so it lands in the glow pass above the night tint), and a
// small cap above it.
function lamp(v, x, y, z) {
  const h = 0.045; // half width of the head
  v.box(x - 0.012, y - 0.012, x + 0.012, y + 0.012, z, z + LAMP_H - 0.05, LAMP);
  v.box(x - h, y - h, x + h, y + h, z + LAMP_H - 0.05, z + LAMP_H, LAMP);
  // The pane faces the camera (south and east): pale glass by day, and
  // the lit pane added to the glow mesh (drawn above the night tint). A
  // street lamp is always lit, so it does not go through the builder's
  // random window lighting.
  const z0 = z + LAMP_H - 0.044, z1 = z + LAMP_H - 0.008, w = h - 0.008;
  const panes = [
    [P(x - w, y + h, z0), P(x + w, y + h, z0), P(x + w, y + h, z1), P(x - w, y + h, z1)],
    [P(x + h, y - w, z0), P(x + h, y + w, z0), P(x + h, y + w, z1), P(x + h, y - w, z1)],
  ];
  for (const pane of panes) {
    if (v.glow) v.m.poly(pane, C.windowLit, { flat: true });
    else v.flat(pane, C.glass);
  }
  v.box(x - h - 0.006, y - h - 0.006, x + h + 0.006, y + h + 0.006, z + LAMP_H, z + LAMP_H + 0.012, RAIL, { top: RAIL_LIGHT });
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
    v.box(x - s, yb - 0.014, x + s, yb, z + BENCH_H, z + BENCH_H + 0.05, WOOD_LINE, { top: WOOD });
    for (const sx of [-1, 1]) v.box(x + sx * (s - 0.02) - leg, yb + 0.004, x + sx * (s - 0.02) + leg, yf - 0.004, z, z + BENCH_H - 0.014, RAIL);
  } else {
    const sgn = face.nx;
    const xb = x - sgn * d, xf = x + sgn * d;
    v.box(xb, y - s, xf, y + s, z + BENCH_H - 0.014, z + BENCH_H, WOOD, { top: WOOD_LIGHT });
    v.box(xb - 0.014, y - s, xb, y + s, z + BENCH_H, z + BENCH_H + 0.05, WOOD_LINE, { top: WOOD });
    for (const sy of [-1, 1]) v.box(xb + 0.004, y + sy * (s - 0.02) - leg, xf - 0.004, y + sy * (s - 0.02) + leg, z, z + BENCH_H - 0.014, RAIL);
  }
}

// A planter: a low wooden box with soil and a small shrub.
function planter(v, x, y, z) {
  v.box(x - 0.07, y - 0.07, x + 0.07, y + 0.07, z, z + 0.06, WOOD_LINE, { top: WOOD });
  v.box(x - 0.055, y - 0.055, x + 0.055, y + 0.055, z + 0.06, z + 0.07, C.foliageDark);
  v.cyl(x, y, 0.05, z + 0.07, 0.015, z + 0.16, 5, C.foliage);
}

// A litter bin: a dark steel drum with a lighter lid and a slot, small
// enough to stand by a bench.
function bin(v, x, y, z) {
  v.cyl(x, y, 0.05, z, 0.055, z + 0.11, 8, RAIL);
  v.cyl(x, y, 0.06, z + 0.11, 0.03, z + 0.135, 8, RAIL_LIGHT);
  v.box(x - 0.025, y + 0.045, x + 0.025, y + 0.06, z + 0.075, z + 0.095, C.windowDark);
}

// A dog sitting by the railing: a small brown body, a head, two ears and
// a tail. Tiny, so it reads as a silhouette at every zoom.
function dog(v, x, y, z, face) {
  const fur = C.brick, dark = C.brickShade;
  const nx = face.nx, ny = face.ny; // the dog looks at the water
  const along = (a) => (ny !== 0 ? [a, 0] : [0, a]); // along the railing
  const [ax, ay] = along(1);
  // body (sitting: taller than long), head above the water side, ears
  v.box(x - 0.03, y - 0.03, x + 0.03, y + 0.03, z, z + 0.06, fur, { top: dark });
  v.box(x + nx * 0.015 - 0.022, y + ny * 0.015 - 0.022, x + nx * 0.015 + 0.022, y + ny * 0.015 + 0.022, z + 0.06, z + 0.095, fur, { top: dark });
  for (const s of [-1, 1]) v.box(x + ax * s * 0.018 - 0.007, y + ay * s * 0.018 - 0.007, x + ax * s * 0.018 + 0.007, y + ay * s * 0.018 + 0.007, z + 0.095, z + 0.112, dark);
  // muzzle toward the water, tail up on the land side
  v.box(x + nx * 0.038 - 0.012, y + ny * 0.038 - 0.012, x + nx * 0.038 + 0.012, y + ny * 0.038 + 0.012, z + 0.065, z + 0.085, dark);
  v.box(x - nx * 0.04 - 0.008, y - ny * 0.04 - 0.008, x - nx * 0.04 + 0.008, y - ny * 0.04 + 0.008, z + 0.06, z + 0.1, fur);
}

// A bistro table with a parasol and two stools: a round top on a steel
// leg, a striped canopy on a pole.
function cafeTable(v, x, y, z) {
  v.cyl(x, y, 0.012, z, 0.012, z + 0.07, 6, RAIL);
  v.cyl(x, y, 0.075, z + 0.07, 0.075, z + 0.08, 10, C.wallWhite);
  for (const s of [-1, 1]) v.cyl(x + s * 0.12, y, 0.03, z, 0.035, z + 0.045, 6, RAIL, { top: WOOD });
  v.cyl(x, y, 0.008, z + 0.08, 0.008, z + 0.3, 5, RAIL);
  v.cyl(x, y, 0.02, z + 0.29, 0.17, z + 0.22, 8, C.roofRed, { top: C.wallCream });
}

// A bicycle leaning on the railing: two wheels on the ground along the
// railing, a frame between them and a handlebar.
function bicycle(v, x, y, z, X) {
  const r = 0.05, wheel = (cx, cy) => {
    // a thin ring: an octagon of dark segments seen edge-on would vanish,
    // so each wheel is a slim disc
    v.cyl(cx, cy, r, z + r, r, z + r + 0.008, 10, C.windowDark, { phase: 0.3 });
  };
  const dx = X ? 0.13 : 0, dy = X ? 0 : 0.13;
  wheel(x - dx, y - dy); wheel(x + dx, y + dy);
  v.box(x - dx * 0.7 - 0.006, y - dy * 0.7 - 0.006, x + dx * 0.7 + 0.006, y + dy * 0.7 + 0.006, z + r + 0.012, z + r + 0.024, C.roofRed);
  v.box(x + dx - 0.03, y + dy - 0.03, x + dx + 0.03, y + dy + 0.03, z + r + 0.04, z + r + 0.05, RAIL);
}

// -------------------------------------------------------------- promenade

// The paved walk: the tile is a pavement slab with a darker edge band on
// the land sides (none on the water sides, where the railing stands), a
// railing along every water side, a lamp on tiles of parity 1, a bench
// facing the water and planters. The variant (0..5, hashed from the tile)
// adds a litter bin, a dog, a bicycle or a cafe table and moves them along
// the walk, so a row of promenades never repeats one picture. The paving
// reaches the tile edge uniformly, so a row reads as one walk. With no
// water side (the hover preview) the walk has its railing on the south side.
export function promenadeModel(v, x0, y0, x1, y1, shore = 0, parity = 0, variant = 0) {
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
  // Paving joints across the walk every quarter tile (a line in the
  // darker pavement), running from the land toward the water.
  for (const s of land.length ? land : water) {
    if (s.ny !== 0) { for (const j of [-0.25, 0, 0.25]) v.top(j - 0.004, -e, j + 0.004, e, z + 0.002, C.pavementDark); }
    else if (!land.some((t) => t.ny !== 0)) { for (const j of [-0.25, 0, 0.25]) v.top(-e, j - 0.004, e, j + 0.004, z + 0.002, C.pavementDark); }
  }
  // Railing along every water side, with a gap where a pier's steps land
  // on the walk (a pier neighbour on that side: the optional bits 16 and
  // 32 of the mask say on which axis).
  for (const s of water) {
    const joins = s.nx !== 0 ? has(shore, PIER_X) : has(shore, PIER_Y);
    const c = s.nx !== 0 ? s.nx * (e - RAIL_IN) : s.ny * (e - RAIL_IN);
    if (s.ny !== 0) railing(v, 'x', c, -e + RAIL_IN, e - RAIL_IN, z, RAIL_H, RAIL_T, joins ? GAP : null);
    else railing(v, 'y', c, -e + RAIL_IN, e - RAIL_IN, z, RAIL_H, RAIL_T, joins ? GAP : null);
  }
  // Furniture along the water. The parity keeps the rhythm of a row (a
  // lamp by the railing on odd tiles, benches at alternating ends) and the
  // variant (0..5, hashed from the tile) picks the extra piece and moves
  // the small things along the walk, so a row never repeats one picture:
  //   0 bench + planter        1 bench + litter bin
  //   2 bench + dog            3 bench + bicycle
  //   4 bench + cafe table     5 planter + cafe table (no bench)
  const face = water[0];
  const X = face.ny !== 0; // the water edge runs along x
  const place = (along, cross) => (X ? [along, cross * face.ny] : [cross * face.nx, along]);
  const vr = variant % 6;
  const end = parity ? 0.16 : -0.16; // the bench's end of the walk
  if (vr !== 5) {
    const [bx, by] = place(end, 0.14);
    bench(v, bx, by, z, face);
  }
  // The planter sits toward the land corner away from the camera; on the
  // benchless tile it stands where the bench would.
  const [px, py] = place(vr === 5 ? end : -0.3, -0.3);
  planter(v, px, py, z);
  const [ex, ey] = place(-end, 0.12); // the extra piece at the other end
  if (vr === 1) bin(v, ex, ey, z);
  else if (vr === 2) dog(v, ...place(-end * 0.6, 0.3), z, face);
  else if (vr === 3) bicycle(v, ...place(-end * 0.5, 0.2), z, X);
  else if (vr === 4 || vr === 5) cafeTable(v, ...place(-end * 0.7, -0.05), z);
  if (parity) {
    const [lx, ly] = place(-0.3, 0.3);
    lamp(v, lx, ly, z);
    return z + Math.max(LAMP_TOP, vr === 4 || vr === 5 ? 0.3 : PLANTER_TOP);
  }
  return z + (vr === 4 || vr === 5 ? 0.3 : PLANTER_TOP);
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
  const joinX = has(shore, PIER_X), joinY = has(shore, PIER_Y);
  // The deck runs along the normal of the one land side (a bank on one
  // side of the tile) or of the one water side; in open water along the
  // axis of a pier neighbour (bit 16 along x, bit 32 along y), else along
  // x like the preview. With two land sides it is rooted on the west or
  // east bank if there is one, else on the north or south bank.
  const X = joinX ? true
    : joinY ? false
      : land.length === 1 ? land[0].nx !== 0
        : water.length === 1 ? water[0].nx !== 0
          : land.length === 0 || land.some((s) => s.nx !== 0);
  // The sides at the two ends of the deck. An end that meets the bank
  // gets the steps down to it (the first end only: a deck between two
  // banks is a crossing); an end that continues into a pier neighbour
  // joins its deck seamlessly.
  const endSide = [X ? SIDES[3] : SIDES[0], X ? SIDES[1] : SIDES[2]];
  const joins = [X ? joinX && land.includes(endSide[0]) : joinY && land.includes(endSide[0]), X ? joinX && land.includes(endSide[1]) : joinY && land.includes(endSide[1])];
  const rooted = [0, 1].filter((i) => land.includes(endSide[i]) && !joins[i]);
  const stepEnd = rooted.length >= 1 ? rooted[0] : -1;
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
      box(Math.min(inner, outer), -STEP_HALF, Math.max(inner, outer), STEP_HALF, SLAB_Z, z - i * rise, WOOD_SIDE, { top: WOOD });
    }
  }
  // Posts under the deck: three pairs, standing in the water a little
  // below its surface. Their tops are hidden by the deck.
  for (const a of [d0 + 0.08, (d0 + d1) / 2, d1 - 0.08]) {
    for (const c of [-H + POST_R, H - POST_R]) {
      box(a - POST_R, c - POST_R, a + POST_R, c + POST_R, -0.02, zb - 0.03, POST_IN_WATER, { top: false });
      box(a - POST_R - 0.01, c - POST_R - 0.01, a + POST_R + 0.01, c + POST_R + 0.01, zb - 0.03, zb, POST_CAP, { top: false });
    }
  }
  // The deck: a slab of planks, its side showing above the water.
  box(d0, -H, d1, H, zb, z, WOOD_SIDE, { top: WOOD });
  // Plank lines across the deck.
  const planks = Math.round((d1 - d0) / 0.125);
  for (let i = 1; i < planks; i++) {
    const a = d0 + ((d1 - d0) * i) / planks;
    box(a - 0.006, -H, a + 0.006, H, z, z + 0.004, WOOD_LINE, { top: WOOD_LINE });
  }
  // A low railing along both long sides of the deck.
  for (const sgn of [-1, 1]) {
    const c = sgn * (H - 0.02);
    if (X) railing(v, 'x', c, d0 + 0.04, d1 - 0.04, z, PIER_RAIL_H, PIER_RAIL_T);
    else railing(v, 'y', c, d0 + 0.04, d1 - 0.04, z, PIER_RAIL_H, PIER_RAIL_T);
  }
  // Cleats at the far corners of the deck.
  for (const sc of [-1, 1]) box(d1 - 0.1 - CLEAT, sc * (H - 0.07) - CLEAT, d1 - 0.1 + CLEAT, sc * (H - 0.07) + CLEAT, z, z + 0.035, WOOD_LINE, { top: WOOD });
  // A rowing boat moored alongside, toward the far end of the deck on
  // tiles of parity 1 (inside the tile, so neighbours never cover it).
  if (parity) {
    const [bx, by] = rect(d1 - 0.26, 0.42);
    boat(v, bx, by, X);
  }
  return PIER_TOP;
}

  // A rowing boat moored alongside the deck: a white hull with a pointed
// bow, a flat transom, a dark interior with two thwarts, floating at the
// water line (its keel hidden under the surface). It lies along the deck
// (X: along x), toward the camera side so it is seen.
function boat(v, cx, cy, X) {
  const L = 0.2, W = 0.07; // half length, half width
  const rim = 0.055, floor = 0.015, keel = -0.01;
  const bow = 0.07;        // length of the bow's point
  const at = (a, c, zz) => (X ? P(cx + a, cy + c, zz) : P(cx + c, cy + a, zz));
  const side = (c, a0, a1, zz0, zz1, colour, n) => v.face([at(a0, c, zz0), at(a1, c, zz0), at(a1, c, zz1), at(a0, c, zz1)], colour, X ? { x: 0, y: n, z: 0 } : { x: n, y: 0, z: 0 });
  // The hull's two sides, upright, from the keel to the rim (the camera
  // side is the hull colour, the far side the shaded one).
  side(-W, -L, L - bow, keel, rim, HULL, -1);
  side(W, -L, L - bow, keel, rim, HULL_FAR, 1);
  // The transom at the stern.
  v.face([at(-L, -W, keel), at(-L, W, keel), at(-L, W, rim), at(-L, -W, rim)], HULL_FAR, X ? { x: -1, y: 0, z: 0 } : { x: 0, y: -1, z: 0 });
  // The bow: two sloped faces meeting at the point.
  v.face([at(L - bow, -W, keel), at(L, 0, rim * 0.8), at(L - bow, -W, rim)], HULL, X ? { x: 0.7, y: -0.7, z: 0 } : { x: -0.7, y: -0.7, z: 0 });
  v.face([at(L - bow, W, keel), at(L, 0, rim * 0.8), at(L - bow, W, rim)], HULL_FAR, X ? { x: 0.7, y: 0.7, z: 0 } : { x: 0, y: 0.7, z: 0.7 });
  // The rim (gunwale) all round and the dark interior below it.
  const rimPoly = [at(-L, -W, rim), at(L - bow, -W, rim), at(L, 0, rim), at(L - bow, W, rim), at(-L, W, rim)];
  v.flat(rimPoly, HULL_PALE);
  v.flat([at(-L + 0.015, -W + 0.012, rim - 0.004), at(L - bow, -W + 0.012, rim - 0.004), at(L - 0.03, 0, rim - 0.004), at(L - bow, W - 0.012, rim - 0.004), at(-L + 0.015, W - 0.012, rim - 0.004)], HULL_INNER);
  v.flat([at(-L + 0.03, -W * 0.55, floor), at(L - bow - 0.02, -W * 0.55, floor), at(L - 0.05, 0, floor), at(L - bow - 0.02, W * 0.55, floor), at(-L + 0.03, W * 0.55, floor)], HULL_INNER);
  // Two thwarts across the hull.
  for (const a of [-0.06, 0.08]) {
    const t = X ? [cx + a - 0.015, cy - W * 0.9, cx + a + 0.015, cy + W * 0.9] : [cx - W * 0.9, cy + a - 0.015, cx + W * 0.9, cy + a + 0.015];
    v.top(t[0], t[1], t[2], t[3], rim - 0.012, WOOD_PALE);
  }
  // A mooring rope from the bow to the deck's corner post area: a thin
  // dark line on the water surface.
  const r = X ? [cx + L - 0.01, cy - 0.004, cx + L + 0.07, cy + 0.004] : [cx - 0.004, cy + L - 0.01, cx + 0.004, cy + L + 0.07];
  v.top(r[0], r[1], r[2], r[3], 0.012, RAIL);
}
