// Pat, the prepper (style `prepper`). Ready for anything, money no object,
// but a city that works. She builds with the shared block planner
// (docs/managers-blocks.md):
//   * utilities first and doubled: before the first block, and whenever the
//     spare power or water falls below the demand (the city then has less
//     than twice what it needs), a wind turbine and a water tower, placed so
//     that the cover grows toward the next block;
//   * blocks of homes (six home lots a block), and a jobs block (three shops,
//     four industry) for every two homes blocks while the jobs are below the
//     workforce, so the homes have work;
//   * a ring of industry around the homes: the jobs blocks go six to twelve
//     tiles from the centre, a different side of town each time;
//   * a landmark whenever one is unlocked, for the view;
//   * no streets of her own: the planner's blocks have connectors at both
//     ends, so no street of hers is a dead end.
// She keeps no reserve (the style has none) and takes the loan when a step
// cannot be paid for (game.takeLoan: false while one is running).
//
// A goal is `(ctx) => change | null`; it acts only through the game's
// commands (docs/managers-sim.md, "Adding a manager"). What she remembers
// lives in ctx.state.plan: `patStart` (the first pair stands), `patMix` (the
// mix of the block being started), `patHomes` (the homes blocks since the
// last jobs block), `patBlocks` (the blocks started, for the side of town),
// `patBroke` (the steps a wanted thing could not be paid for).
import { MAP_W, MAP_H, BUILDINGS, LANDMARKS, ROAD_COST } from './core.js';
import { ZONE_IDS, lockedReason, roadAccess } from './city.js';
import { say, placeAt, siteFree } from './managers-kit.js';
import { developBlock, nextBlock, blockMid, cx, cy } from './managers-blocks.js';

const BLOCK_LEN = 8;             // tiles: two rows of six lots between the streets
const HOMES_MIX = [[ZONE_IDS.residential, 6]];
const JOBS_MIX = [[ZONE_IDS.commercial, 3], [ZONE_IDS.industrial, 4]];
const HOMES_PER_JOBS = 2;        // homes blocks for every jobs block
const JOBS_PER_RESIDENT = 0.6;   // the workforce; jobs blocks while jobs are below it
const RING_MIN = 6;              // the ring of industry: jobs blocks six to
const RING_MAX = 12;             // twelve tiles from the centre
const HOMES_R = 3;               // homes blocks start this far from the centre
const SIDES = 8;                 // sides of town tried for a block that joins
const GOLDEN = 2.4;              // radians between one block's side and the next
const LOAN_STEPS = 3;            // steps without the money for a wanted thing before the loan
const STREET_SAFE = ROAD_COST * BLOCK_LEN; // the price of the longest street of a block
const idx = (x, y) => y * MAP_W + x;
const sparePower = (c) => c.power.supply - c.power.demand;
const spareWater = (c) => c.waterSupply.supply - c.waterSupply.demand;
const count = (c, type) => c.buildings.filter((b) => b.type === type && !b.abandoned).length;

// ---------------------------------------------------------------------------
// Money. Pat keeps nothing back: ctx.afford lets her spend to the last dollar
// (no reserve in STYLES.prepper). When a wanted thing cannot be paid for she
// counts the steps she stood wanting it and, after LOAN_STEPS of them, takes
// the loan (game.takeLoan: false while one is running, and then she keeps
// building what she can pay for). `key` keeps a count per thing, so the lots
// she pays for meanwhile do not reset the count for a landmark.
// Returns a `skip` change on the step the loan is taken, else null.
function patLoan(ctx, key, cost, what) {
  const plan = ctx.state.plan;
  const broke = plan.patBroke || (plan.patBroke = {});
  if (ctx.afford(cost)) { broke[key] = 0; return null; }
  broke[key] = (broke[key] || 0) + 1;
  if (broke[key] < LOAN_STEPS) return null;
  // One loan at a time: while one runs she cannot borrow again and keeps
  // building what she can pay for.
  broke[key] = 0;
  if (!ctx.game.takeLoan()) return null;
  return say(ctx, 'skip', `took the loan: ${what} cannot wait, and savings are for people who are not prepared.`, {});
}

// ---------------------------------------------------------------------------
// Goal 1: power and water to twice the demand. Before the first block a wind
// turbine and a water tower stand whatever the figures say; later, another
// turbine whenever the spare power falls below the demand (the city has less
// than twice what it needs), another tower when the spare water does. The
// turbine comes first (a tower pumps only with power of its own).
//
// Where they stand: the turbine inside the existing cover at the point
// nearest the next block (as the planner's serveBlock does), so the cover
// grows toward the block; without a block, nearest the centre. The tower
// beside a live pipe inside the power cover (a tower pumps only through a
// pipe that touches it), nearest the block.
function patUtilities(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  const first = !plan.patStart;
  const wantPower = first ? count(c, 'wind') < 2 : sparePower(c) < c.power.demand;
  const wantWater = first ? count(c, 'watertower') < 2 : spareWater(c) < c.waterSupply.demand;
  if (!wantPower && !wantWater) { plan.patStart = 1; return null; }
  if (wantPower) {
    const loan = patLoan(ctx, 'wind', BUILDINGS.wind.cost, 'a wind turbine');
    if (loan) return loan;
    const at = placeAt(ctx, 'wind', windSites(ctx));
    if (!at) return null;
    const n = count(c, 'wind');
    return say(ctx, 'place', `built a${n === 2 ? ' second' : 'nother'} wind turbine. ${n === 2 ? 'You never know.' : 'The wind is free.'}`, { x: at[0], y: at[1] });
  }
  const loan = patLoan(ctx, 'watertower', BUILDINGS.watertower.cost, 'a water tower');
  if (loan) return loan;
  const at = placeAt(ctx, 'watertower', towerSites(ctx));
  if (!at) return null;
  const n = count(c, 'watertower');
  return say(ctx, 'place', `built a${n === 2 ? ' second' : 'nother'} water tower. You never know.`, { x: at[0], y: at[1] });
}

// The point the city is growing toward: the middle of the block being laid,
// else the middle of the map.
function growToward(ctx) {
  const mid = blockMid(ctx.state.plan.block);
  return mid || [cx(), cy()];
}

// Free sites for a turbine, best first: inside the existing cover (so the
// block to come lies within reach of the new cover), nearest the block being
// laid.
function windSites(ctx) {
  const c = ctx.city;
  const toward = growToward(ctx);
  const sites = [];
  for (let y = 1; y < MAP_H - 2; y++) {
    for (let x = 1; x < MAP_W - 2; x++) {
      const i = idx(x, y);
      if (!c.powerCover[i] || !siteFree(ctx, x, y, 1, 1)) continue;
      sites.push([x, y, Math.abs(x - toward[0]) + Math.abs(y - toward[1])]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  return sites.map(([x, y]) => [x, y]);
}

// Free sites for a tower, best first: beside a live pipe (the tower pumps
// into it from the day it stands), inside the power cover, nearest the block
// being laid.
function towerSites(ctx) {
  const c = ctx.city;
  const toward = growToward(ctx);
  const sites = [];
  for (let y = 1; y < MAP_H - 2; y++) {
    for (let x = 1; x < MAP_W - 2; x++) {
      const i = idx(x, y);
      if (!c.powerCover[i] || !siteFree(ctx, x, y, 1, 1)) continue;
      let pipe = false;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const j = idx(x + dx, y + dy);
        if (c.water[j] && c.waterLive[j]) { pipe = true; break; }
      }
      if (!pipe) continue;
      sites.push([x, y, Math.abs(x - toward[0]) + Math.abs(y - toward[1])]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  return sites.map(([x, y]) => [x, y]);
}

// ---------------------------------------------------------------------------
// Goal 2: a landmark whenever one is unlocked (lockedReason === null), for
// the view: the cheapest first (the one just unlocked), on a free site beside
// a road inside the power cover, nearest the homes. The loan is taken when
// the money is not there.
function patLandmark(ctx) {
  const c = ctx.city;
  for (const type of LANDMARKS) {
    const spec = BUILDINGS[type];
    if (lockedReason(c, type) !== null) continue;
    const loan = patLoan(ctx, 'landmark', spec.cost, spec.name);
    if (loan) return loan;
    if (!ctx.afford(spec.cost)) continue;
    const at = placeAt(ctx, type, landmarkSites(ctx, type));
    if (!at) continue;
    return say(ctx, 'place', `built ${spec.name}. For the view, and for the day after.`, { x: at[0], y: at[1] });
  }
  return null;
}

// Free sites beside a road for the landmark, nearest the homes first; sites
// inside the power cover come before the rest (a landmark without power is
// abandoned after a month).
function landmarkSites(ctx, type) {
  const spec = BUILDINGS[type];
  const c = ctx.city;
  const sites = [];
  for (let y = 1; y < MAP_H - spec.h; y++) {
    for (let x = 1; x < MAP_W - spec.w; x++) {
      if (!siteFree(ctx, x, y, spec.w, spec.h)) continue;
      if (!roadAccess(c, x, y, spec.w, spec.h)) continue;
      let homes = Infinity;
      for (const b of c.buildings) {
        if (BUILDINGS[b.type]?.zone !== 'residential' || b.abandoned) continue;
        homes = Math.min(homes, Math.max(Math.abs(x - b.x), Math.abs(y - b.y)));
      }
      if (homes === Infinity) homes = Math.abs(x - cx()) + Math.abs(y - cy());
      sites.push([x, y, (c.powerCover[idx(x, y)] ? 0 : 1000) + homes]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  return sites.map(([x, y]) => [x, y]);
}

// ---------------------------------------------------------------------------
// Goal 3: the blocks. The planner carries the current block from its streets
// to zoned lots (docs/managers-blocks.md); this decides what a block holds
// and where the next one goes.
//
// What a block holds: homes, and a jobs block (shops and industry) for every
// HOMES_PER_JOBS homes blocks while the city has fewer jobs than its
// workforce; once the jobs are ahead of the workforce, homes only. The mix
// is chosen when the block is started (prefer runs at that moment) and kept
// for the whole block, so the lots of a block do not change kind as the jobs
// of the last block grow.
function chooseMix(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  if (c.jobs >= c.population * JOBS_PER_RESIDENT) { plan.patHomes = 0; return HOMES_MIX; }
  plan.patHomes = (plan.patHomes || 0) + 1;
  if (plan.patHomes > HOMES_PER_JOBS) { plan.patHomes = 0; return JOBS_MIX; }
  return HOMES_MIX;
}

// The middle of the block the planner would lay for the point `prefer`, when
// that block joins the streets already there (one of its streets is a road
// already: an island of streets gets no pipes, and its lots never grow).
// Null when no block fits or the best one stands alone.
function joinedMid(ctx, prefer) {
  const b = nextBlock(ctx, { len: BLOCK_LEN, prefer });
  if (!b) return null;
  const c = ctx.city;
  for (const [x0, y0, x1, y1] of b.streets) {
    const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
    for (let x = x0, y = y0; ; x += dx, y += dy) {
      if (c.road[idx(x, y)]) return blockMid(b);
      if (x === x1 && y === y1) break;
    }
  }
  return null;
}

// Where the next block goes: a jobs block in the ring of industry, RING_MIN
// to RING_MAX tiles from the centre; a homes block near the centre. A new
// side of town for every block, all around the centre; the first side whose
// block joins the streets already there wins (a point on the ring beyond the
// streets would be an island). The point returned is the middle of that
// block, so the planner lays that very one.
function prefer(ctx) {
  const plan = ctx.state.plan;
  plan.patMix = chooseMix(ctx);
  const jobs = plan.patMix === JOBS_MIX;
  plan.patBlocks = (plan.patBlocks || 0) + 1;
  const r = jobs ? (RING_MIN + RING_MAX) / 2 : HOMES_R;
  for (let k = 0; k < SIDES; k++) {
    const a = (plan.patBlocks + k) * GOLDEN;
    const mid = joinedMid(ctx, [cx() + Math.cos(a) * r, cy() + Math.sin(a) * r]);
    if (mid) return mid;
  }
  return [cx(), cy()];
}

// The mix of the block being zoned: the one chosen when the block was
// started (prefer). The state is the city's manager record, so the mix is
// read back from the plan.
function mix(city) {
  return city.manager?.plan?.patMix || HOMES_MIX;
}

function develop(ctx) {
  // A street of a block is laid in one step; when the money for the whole
  // street is not there (the month's taxes are due), the step waits, so the
  // street is never laid short (a short street would end in a dead end).
  const b = ctx.state.plan.block;
  if ((!b || b.next < b.streets.length) && !ctx.afford(STREET_SAFE)) {
    return say(ctx, 'wait', 'waiting for the month\'s taxes: a street is laid whole or not at all.', {});
  }
  return developBlock(ctx, { mix, len: BLOCK_LEN, prefer, perStep: 5 });
}

// Goal order: the utilities to twice the demand, a landmark whenever one is
// unlocked, the blocks. The utilities come back on their own: every step
// starts with them.
export const prepperGoals = [patUtilities, patLandmark, develop];
