// Pat, the prepper (style `prepper`). Ready for anything, money no object,
// but a city that works. She builds with the shared block planner
// (docs/managers-blocks.md):
//   * utilities first and doubled: before the first block, and whenever the
//     spare power or water falls below the demand (the city then has less
//     than twice what it needs), a wind turbine and a water tower, placed so
//     that the cover grows toward the next block;
//   * blocks of homes (the mix six homes), and a jobs block (three shops,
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
// `patBroke` (the steps a wanted thing could not be paid for), `patStuck`
// (the steps the current block could not move).
import { MAP_W, MAP_H, BUILDINGS, LANDMARKS, ROAD_COST } from './core.js';
import { ZONE_IDS, lockedReason, roadAccess } from './city.js';
import { say, placeAt, siteFree, inMap } from './managers-kit.js';
import { developBlock, nextBlock, blockNeeds, blockLots, blockMid, BLOCK_DEPTH, cx, cy } from './managers-blocks.js';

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
const STUCK_STEPS = 3;           // steps a cut-off block is given before it is given up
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
//
// The block's own water comes first when its lots are dry although its
// streets are piped (blockWater): the planner would then build its tower
// beside any piped street tile, and a pipe that is live from another tower
// does not carry the new tower's water onward (a flood never passes through
// pipes another tower already made live), so the block would be given up.
function patUtilities(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  const water = blockWater(ctx);
  if (water) return water;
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
  return patTower(ctx, towerSites(ctx), 'a water tower');
}

// A tower on the first of the sites (best first), with the loan when the
// money is not there. `line` is her line for it.
function patTower(ctx, sites, line) {
  const loan = patLoan(ctx, 'watertower', BUILDINGS.watertower.cost, line);
  if (loan) return loan;
  const at = placeAt(ctx, 'watertower', sites);
  if (!at) return null;
  const n = count(ctx.city, 'watertower');
  return say(ctx, 'place', `built a${n === 2 ? ' second' : 'nother'} water tower. You never know.`, { x: at[0], y: at[1] });
}

// The block's water: its streets are piped, its lots are dry, and the
// planner is about to bring water (blockNeeds says so). A tower beside a
// dry pipe of the block's streets, inside the power cover, floods the
// block's pipes from the day it stands. Sites off the block's own lots come
// first (a tower on a lot costs the block a home). Null when the block does
// not need this.
function blockWater(ctx) {
  const b = ctx.state.plan.block;
  if (!b || b.tower || b.unservable || b.next < b.streets.length) return null;
  const c = ctx.city;
  if (blockNeeds(ctx) !== 'water') return null;
  const lots = blockLots(b);
  const dry = lots.filter(([x, y]) => !c.waterLive[idx(x, y)] && !c.footprint[idx(x, y)]);
  if (!dry.length) return null;
  // Every lot must have its pipe beside it: until then the planner is still
  // laying the block's pipes.
  for (const [x, y] of lots) {
    if (!(c.water[idx(x, y - 1)] || c.water[idx(x, y + 1)] || c.water[idx(x - 1, y)] || c.water[idx(x + 1, y)])) return null;
  }
  const mid = blockMid(b);
  const sites = [];
  for (const [x0, y0, x1, y1] of b.streets) {
    const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
    for (let x = x0, y = y0; ; x += dx, y += dy) {
      const i = idx(x, y);
      if (c.water[i] && !c.waterLive[i]) {
        for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
          if (!c.powerCover[idx(nx, ny)] || !siteFree(ctx, nx, ny, 1, 1)) continue;
          const onLot = lots.some(([lx, ly]) => lx === nx && ly === ny) ? 100 : 0;
          sites.push([nx, ny, onLot + Math.abs(nx - mid[0]) + Math.abs(ny - mid[1])]);
        }
      }
      if (x === x1 && y === y1) break;
    }
  }
  if (!sites.length) return null;
  sites.sort((p, q) => p[2] - q[2]);
  return patTower(ctx, sites.map(([x, y]) => [x, y]), 'a water tower for the new block');
}

// Is (x, y) inside the block being laid (its streets and its lots)? Nothing
// is built there: a turbine on a street not yet laid would cut the street
// short, and a tower on a lot costs the block a home.
function inBlock(ctx, x, y) {
  const b = ctx.state.plan.block;
  if (!b) return false;
  // The block runs from its first street to its second (BLOCK_DEPTH rows of
  // lots and the two streets), along its length.
  const w = b.axis === 'x' ? b.len : BLOCK_DEPTH + 2, h = b.axis === 'x' ? BLOCK_DEPTH + 2 : b.len;
  return x >= b.x && x < b.x + w && y >= b.y && y < b.y + h;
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
      if (!c.powerCover[i] || !siteFree(ctx, x, y, 1, 1) || inBlock(ctx, x, y)) continue;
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
      if (!c.powerCover[i] || !siteFree(ctx, x, y, 1, 1) || inBlock(ctx, x, y)) continue;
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
      // Not on the block being laid: a landmark on a street not yet laid
      // would cut the street short and leave its lots without a road.
      let onBlock = false;
      for (let ty = y; ty < y + spec.h && !onBlock; ty++) for (let tx = x; tx < x + spec.w; tx++) if (inBlock(ctx, tx, ty)) { onBlock = true; break; }
      if (onBlock) continue;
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
  if (plan.patHomes === undefined) plan.patHomes = HOMES_PER_JOBS; // the first block is a jobs block: the starter town has work for two
  // Every block counts as a homes block unless it is the jobs block due;
  // the jobs block is due when the homes blocks since the last one reach
  // HOMES_PER_JOBS and the city has fewer jobs than workers.
  plan.patHomes += 1;
  if (plan.patHomes > HOMES_PER_JOBS && c.jobs < c.population * JOBS_PER_RESIDENT) {
    plan.patHomes = 0;
    return JOBS_MIX;
  }
  return HOMES_MIX;
}

// The tiles of a block's streets, along each street line.
function streetTiles(b) {
  const out = [];
  for (const [x0, y0, x1, y1] of b.streets) {
    const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
    for (let x = x0, y = y0; ; x += dx, y += dy) {
      out.push([x, y]);
      if (x === x1 && y === y1) break;
    }
  }
  return out;
}

// Can the planner's pipes reach the tiles (a block's streets, laid or to be
// laid)? Its pipe path walks roads and pipes, PIPE_REACH steps at most, to a
// live pipe (managers-blocks.js, pipePath); the same walk from the tiles
// says whether a way exists. A block beyond it gets no pipes, and its lots
// never grow.
const PIPE_REACH = 24;
function pipeReachable(ctx, tiles) {
  const c = ctx.city;
  const seen = new Uint8Array(MAP_W * MAP_H);
  let frontier = [];
  for (const [x, y] of tiles) {
    if (!inMap(x, y)) continue;
    const i = idx(x, y);
    if (c.terrain[i] === 'water' || c.footprint[i]) continue;
    seen[i] = 1;
    frontier.push(i);
    if (c.water[i] && c.waterLive[i]) return true;
  }
  for (let depth = 0; depth < PIPE_REACH && frontier.length; depth++) {
    const next = [];
    for (const i of frontier) {
      const x = i % MAP_W, y = (i - x) / MAP_W;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (!inMap(nx, ny)) continue;
        const j = idx(nx, ny);
        if (seen[j]) continue;
        if (!c.road[j] && !c.water[j]) continue;
        seen[j] = 1;
        if (c.water[j] && c.waterLive[j]) return true;
        next.push(j);
      }
    }
    frontier = next;
  }
  return false;
}

// The middle of the block the planner would lay for the point `prefer`, when
// that block joins the streets already there and its pipes can reach a live
// pipe: one of its streets is a road already, and a pipe path exists from
// its streets (an island of streets gets no pipes, and its lots never
// grow). Null when no block fits or the best one stands alone.
//
// The middle is what `prefer` returns, so that the planner lays that very
// block: with the middle as the point, the planner's own choice is checked
// to be the same block (a point attracts the block nearest to it, but the
// planner also weighs the centre and the roads).
function joinedMid(ctx, prefer) {
  const b = nextBlock(ctx, { len: BLOCK_LEN, prefer });
  if (!b) return null;
  const c = ctx.city;
  const tiles = streetTiles(b);
  if (!tiles.some(([x, y]) => c.road[idx(x, y)])) return null;
  if (!pipeReachable(ctx, tiles)) return null;
  const mid = blockMid(b);
  const again = nextBlock(ctx, { len: BLOCK_LEN, prefer: mid });
  if (!again || again.x !== b.x || again.y !== b.y || again.axis !== b.axis) return null;
  return mid;
}

// Where the next block goes: a jobs block in the ring of industry, RING_MIN
// to RING_MAX tiles from the centre; a homes block near the centre. A new
// side of town for every block, all around the centre; the first side whose
// block joins the streets already there and can be piped wins (a point on
// the ring beyond the streets would be an island). The ring is tried all
// around first for a jobs block, then near the centre; the other way round
// for homes. Without any, the centre.
function prefer(ctx) {
  const plan = ctx.state.plan;
  plan.patMix = chooseMix(ctx);
  const jobs = plan.patMix === JOBS_MIX;
  plan.patBlocks = (plan.patBlocks || 0) + 1;
  const ring = (RING_MIN + RING_MAX) / 2;
  const radii = jobs ? [ring, HOMES_R] : [HOMES_R, ring];
  for (const r of radii) {
    for (let k = 0; k < SIDES; k++) {
      const a = (plan.patBlocks + k) * GOLDEN;
      const mid = joinedMid(ctx, [cx() + Math.cos(a) * r, cy() + Math.sin(a) * r]);
      if (mid) return mid;
    }
  }
  return [cx(), cy()];
}

// The mix of the block being zoned: the one chosen when the block was
// started (prefer). The state is the city's manager record, so the mix is
// read back from the plan.
function mix(city) {
  return city.manager?.plan?.patMix || HOMES_MIX;
}

// A block that cannot be finished: its streets are laid, but a free lot
// has no street beside it (a house of the town grew into the street the
// block was about to lay, so the street stopped short), or its lots are dry
// and no pipe path reaches its streets; nothing more can be done for it.
// The planner would wait for that lot for ever; after STUCK_STEPS steps
// the block is given up the way the planner gives up an unservable one,
// and the city grows somewhere else.
function stuckBlock(ctx) {
  const b = ctx.state.plan.block, plan = ctx.state.plan;
  if (!b || b.next < b.streets.length || b.unservable) { plan.patStuck = 0; return null; }
  const c = ctx.city;
  const lots = blockLots(b);
  const noRoad = lots.some(([x, y]) => {
    const i = idx(x, y);
    if (c.zone[i] || c.footprint[i] || !ctx.free(x, y)) return false;
    return !(c.road[idx(x, y - 1)] || c.road[idx(x, y + 1)] || c.road[idx(x - 1, y)] || c.road[idx(x + 1, y)]);
  });
  // Cut off from the pipes: dry lots, and no pipe path from the streets
  // (the streets were laid toward a live pipe that has not been reached).
  const dry = lots.some(([x, y]) => !c.waterLive[idx(x, y)] && !c.footprint[idx(x, y)]);
  const noPipe = dry && !pipeReachable(ctx, streetTiles(b));
  if (!noRoad && !noPipe) { plan.patStuck = 0; return null; }
  plan.patStuck = (plan.patStuck || 0) + 1;
  if (plan.patStuck < STUCK_STEPS) return null;
  plan.patStuck = 0;
  b.unservable = true;
  return say(ctx, 'skip', 'a street of the new block is cut off; building elsewhere.', {});
}

function develop(ctx) {
  const ch = stuckBlock(ctx);
  if (ch) return ch;
  // A street of a block is laid in one step; when the money for the whole
  // street is not there (the month's taxes are due), the step waits, so the
  // street is never laid short (a short street would end in a dead end).
  const b = ctx.state.plan.block;
  if ((!b || b.next < b.streets.length) && !ctx.afford(STREET_SAFE)) {
    return say(ctx, 'wait', 'waiting for the month\'s taxes: a street is laid whole or not at all.', {});
  }
  return developBlock(ctx, { mix, len: BLOCK_LEN, prefer, perStep: 6 });
}

// Goal order: the utilities to twice the demand, a landmark whenever one is
// unlocked, the blocks. The utilities come back on their own: every step
// starts with them.
export const prepperGoals = [patUtilities, patLandmark, develop];
