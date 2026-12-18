// Pat, the prepper (style `prepper`). Ready for anything, money no object:
// power and water to twice the demand before all, a second turbine and a
// second tower in the first days, homes, a landmark the day it unlocks, and
// a ring of industry around the homes. She keeps no reserve and takes the
// loan when a step cannot be paid for.
//
// A goal is `(ctx) => change | null`; it acts only through the game's
// commands (docs/managers-sim.md, "Adding a manager"). What she remembers
// lives in ctx.state.plan: `patStreet` (the street being laid),
// `patNeeds` (its far end, waiting for the utilities), `patBroke` (the steps
// she stood without the money for what she wanted).
import { MAP_W, MAP_H, BUILDINGS, ZONE, LANDMARKS, ROAD_COST, PIPE_COST, ZONE_COST } from './core.js';
import { lockedReason } from './city.js';
import { say, readyTiles, zoneTiles, roadLine, placeAt, siteFree, newStreet, runEnd, inMap } from './managers-kit.js';

const HOMES_TILES = 6;        // home lots per step
const INDUSTRY_TILES = 6;     // industrial lots per step
const RING_MIN = 3;           // industry stands 3..6 tiles from the nearest home
const RING_MAX = 6;
const EARLY_DAYS = 20;        // the second turbine and tower stand by this day
const LOAN_STEPS = 3;         // steps without the money for a step before the loan
const JOBS_PER_RESIDENT = 0.6; // homes only when the jobs are there for the people         // steps without the money for a step before the loan
const ROAD_RUN = 8;           // road tiles per step while a street is laid
const STREET_LONG = 12;       // a street this long gets its utilities at the end
const LOAN_WORDS = { wind: 'a wind turbine', watertower: 'a water tower' };
const idx = (x, y) => y * MAP_W + x;
const sparePower = (c) => c.power.supply - c.power.demand;
const spareWater = (c) => c.waterSupply.supply - c.waterSupply.demand;
const count = (c, type) => c.buildings.filter((b) => b.type === type && !b.abandoned).length;

// ---------------------------------------------------------------------------
// Money. Pat keeps nothing back: ctx.afford lets her spend to the last dollar
// (no reserve in STYLES.prepper). When a step cannot be paid for she counts
// the steps she stood broke and, after LOAN_STEPS of them, takes the loan
// (game.takeLoan: false while one is running, and then she keeps saving).
// Returns a `skip` change on the step the loan is taken, else null.
function patLoan(ctx, cost, what) {
  const plan = ctx.state.plan;
  if (ctx.afford(cost)) { plan.patBroke = 0; return null; }
  if (plan.patSaving && plan.patSaving !== what) plan.patBroke = 0; // a new want
  plan.patSaving = what;
  const broke = (plan.patBroke || 0) + 1;
  plan.patBroke = broke;
  if (broke < LOAN_STEPS) return null;
  // One loan at a time: while one runs she keeps saving for it.
  if (!ctx.game.takeLoan()) return null;
  plan.patBroke = 0;
  delete plan.patSaving;
  return say(ctx, 'skip', `took the loan. ${what} cannot wait, and savings are for people who are not prepared.`, { cost });
}

function paid(ctx) { ctx.state.plan.patBroke = 0; }

// Is Pat saving for something she could not pay for? While she is, the
// goals that would spend money on something else step aside (patBroke is
// counted by patLoan and cleared when the thing is paid for or given up).
function saving(ctx) { return (ctx.state.plan.patBroke || 0) > 0; }

// ---------------------------------------------------------------------------
// Pipes. A pipe from the live network to the tile (tx, ty): the shortest
// path over the tiles a pipe may take (free land, or a road of her own: a
// pipe may run under a street), never over water, a building, a zoned lot or
// the player's tiles. Laid one tile at a time through game.layPipeLine, so
// a run she cannot pay for stays connected. Returns the tiles laid, 0 when
// there is no way.
function patPipe(ctx, tx, ty, skip) {
  const c = ctx.city;
  if (!inMap(tx, ty)) return 0;
  const ok = (x, y) => {
    const i = idx(x, y);
    if (c.terrain[i] === 'water' || c.footprint[i] || ctx.protected[i] || c.zone[i]) return false;
    return c.road[i] || ctx.free(x, y);
  };
  const target = idx(tx, ty);
  if (c.water[target]) return 0;
  if (!ok(tx, ty)) return 0;
  // Breadth-first from every live pipe near the target.
  const seen = new Set();
  const queue = [];
  const from = (x, y) => {
    for (let ty2 = Math.max(0, y - 16); ty2 <= Math.min(MAP_H - 1, y + 16); ty2++) {
      for (let tx2 = Math.max(0, x - 16); tx2 <= Math.min(MAP_W - 1, x + 16); tx2++) {
        const i = idx(tx2, ty2);
        if (c.water[i] && c.waterLive[i]) { seen.add(i); queue.push([tx2, ty2, null]); }
      }
    }
  };
  from(tx, ty);
  const skipI = skip ? idx(skip[0], skip[1]) : -1;
  const prev = new Map();
  let found = -1;
  for (let q = 0; q < queue.length && found < 0; q++) {
    const [x, y] = queue[q];
    const i = idx(x, y);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (!inMap(nx, ny)) continue;
      const ni = idx(nx, ny);
      if (seen.has(ni) || ni === skipI) continue;
      if (ni !== target && !ok(nx, ny)) continue;
      seen.add(ni);
      prev.set(ni, i);
      if (ni === target) { found = ni; break; }
      queue.push([nx, ny]);
    }
  }
  if (found < 0) return 0;
  // The path from the live pipe to the target, laid in that order.
  const path = [];
  for (let i = found; i !== undefined && !c.water[i]; i = prev.get(i)) path.push(i);
  path.reverse();
  let n = 0, cost = 0;
  for (const i of path) {
    if (c.water[i]) continue;
    cost += PIPE_COST;
    if (!ctx.afford(cost)) break;
    if (ctx.game.layPipeLine(i % MAP_W, Math.floor(i / MAP_W), i % MAP_W, Math.floor(i / MAP_W))) n++;
  }
  return n;
}

// ---------------------------------------------------------------------------
// Goal 1: power and water to at least twice the demand. In the first
// EARLY_DAYS days she wants a second turbine and a second tower whatever the
// figures say; later, another of each whenever the spare power or water
// falls below the demand again. The turbine comes first (a tower pumps only
// with power of its own), and each gets its pipe. The far end of a street
// she just laid (plan.patNeeds) gets the same treatment first: a tower
// there brings the water to the lots along it.
function patUtilities(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  if (saving(ctx)) return null;
  const early = !plan.patEarly && gameDay(ctx) <= EARLY_DAYS;
  // The end of the last street: power first, then a pipe from the live
  // network to its end (a pipe brings the water of the towers there are);
  // a tower only when no pipe can reach it.
  const need = plan.patNeeds;
  if (need) {
    const end = idx(need[0], need[1]);
    if (!c.powerCover[end]) { const r = patWind(ctx, need); if (r) return r; }
    if (!c.waterLive[end] && !c.water[end]) {
      const n = patPipe(ctx, need[0], need[1]);
      if (n) return say(ctx, 'pipe', `laid ${n} pipe tile${n === 1 ? '' : 's'} down the new street. You never know.`, { x: need[0], y: need[1], count: n });
    }
    // The pipe is there but its water does not reach: a tower near the end
    // (inside the power cover) brings it. A dead end (no site, no pipe) is
    // given up: the lots along the street wait for the city to grow toward
    // them.
    if (!c.waterLive[end]) {
      const r = patTower(ctx, need);
      if (r) return r;
      if (!c.water[end] || !towerSites(ctx, need).length) delete plan.patNeeds;
    } else {
      delete plan.patNeeds;
    }
  }
  const wantPower = sparePower(c) < c.power.demand || (early && count(c, 'wind') < 2);
  const wantWater = spareWater(c) < c.waterSupply.demand || (early && count(c, 'watertower') < 2);
  if (!wantPower && !wantWater) { plan.patEarly = 1; return null; }
  if (wantPower) return patWind(ctx, null);
  return patTower(ctx, null);
}

// The day of the game (city.day is the day of the month).
function gameDay(ctx) {
  return ctx.game.totalDays ?? ctx.city.day;
}

// A wind turbine: beside the tile `near` (the street end that needs it) or,
// without one, on the free site that brings power to the most tiles that
// have none, nearest the centre. Placed through placeAt, so cost and site
// rules apply.
function patWind(ctx, near) {
  const spec = BUILDINGS.wind;
  const loan = patLoan(ctx, spec.cost, LOAN_WORDS.wind);
  if (loan) return loan;
  const at = near ? utilityAt(ctx, 'wind', near[0], near[1]) : bestWindSite(ctx);
  if (!at) return null;
  paid(ctx);
  const n = count(ctx.city, 'wind');
  return say(ctx, 'place', `built a${n === 2 ? ' second' : 'nother'} wind turbine. ${n === 2 ? 'You never know.' : 'The wind is free.'}`, { x: at[0], y: at[1] });
}

// A free site for a utility building of type `type` near (x, y), nearest
// first, inside the map (a tower inside the power cover).
function utilityAt(ctx, type, x, y) {
  const spec = BUILDINGS[type];
  const c = ctx.city;
  const sites = [];
  for (let ty = Math.max(1, y - 4); ty <= Math.min(MAP_H - 2, y + 4); ty++) {
    for (let tx = Math.max(1, x - 4); tx <= Math.min(MAP_W - 2, x + 4); tx++) {
      if (!siteFree(ctx, tx, ty, spec.w, spec.h)) continue;
      if (type === 'watertower' && !c.powerCover[idx(tx, ty)]) continue;
      sites.push([tx, ty, Math.abs(tx - x) + Math.abs(ty - y)]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  return placeAt(ctx, type, sites.map(([sx, sy]) => [sx, sy]));
}

// The free site for a turbine that covers the most tiles without power,
// ties nearest the centre of the map.
function bestWindSite(ctx) {
  const c = ctx.city;
  let best = null, bestRank = null;
  for (let y = 1; y < MAP_H - 2; y++) {
    for (let x = 1; x < MAP_W - 2; x++) {
      if (!siteFree(ctx, x, y, 1, 1)) continue;
      let bare = 0;
      for (let ty = Math.max(0, y - 10); ty <= Math.min(MAP_H - 1, y + 10); ty++) {
        for (let tx = Math.max(0, x - 10); tx <= Math.min(MAP_W - 1, x + 10); tx++) {
          const dx = tx - x, dy = ty - y;
          if (dx * dx + dy * dy <= 100 && !c.powerCover[idx(tx, ty)] && !c.footprint[idx(tx, ty)]) bare++;
        }
      }
      const rank = [-bare, Math.abs(x - 32) + Math.abs(y - 32)];
      if (!bestRank || rank[0] > bestRank[0] || (rank[0] === bestRank[0] && rank[1] < bestRank[1])) { bestRank = rank; best = [x, y]; }
    }
  }
  return best ? placeAt(ctx, 'wind', [best]) : null;
}

// A water tower near (x, y) (or near the middle of the live pipes without
// one), with a pipe from the live network to a tile beside its lot, laid
// first so the tower pumps from the day it stands. The pipe may take a few
// steps; a site with no way for the pipe is dropped.
function patTower(ctx, near) {
  const spec = BUILDINGS.watertower;
  const c = ctx.city;
  const loan = patLoan(ctx, spec.cost, LOAN_WORDS.watertower);
  if (loan) return loan;
  const sites = towerSites(ctx, near);
  for (const [x, y] of sites.slice(0, 4)) {
    const beside = pipeEndBeside(ctx, x, y);
    if (!beside) continue;
    const n = patPipe(ctx, beside[0], beside[1], [x, y]);
    if (!n) continue;
    if (!c.water[idx(beside[0], beside[1])]) {
      return say(ctx, 'pipe', `laid ${n} pipe tile${n === 1 ? '' : 's'} toward a new water tower. You never know.`, { x: beside[0], y: beside[1], count: n });
    }
    const at = placeAt(ctx, 'watertower', [[x, y]]);
    if (!at) return null;
    paid(ctx);
    const m = count(c, 'watertower');
    return say(ctx, 'place', `built a${m === 2 ? ' second' : 'nother'} water tower. You never know.`, { x, y, count: n });
  }
  return null;
}

// Free 1x1 sites inside the power cover, sorted: near `near` when given,
// else near the live pipes and the centre of the map.
function towerSites(ctx, near) {
  const c = ctx.city;
  const sites = [];
  for (let y = 1; y < MAP_H - 2; y++) {
    for (let x = 1; x < MAP_W - 2; x++) {
      if (!siteFree(ctx, x, y, 1, 1) || !c.powerCover[idx(x, y)]) continue;
      const r = near ? Math.abs(x - near[0]) + Math.abs(y - near[1]) : nearLive(ctx, x, y) * 4 + Math.abs(x - 32) + Math.abs(y - 32);
      sites.push([x, y, r]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  return sites;
}

// Distance from (x, y) to the nearest tile with live water, within 6 tiles.
function nearLive(ctx, x, y) {
  const c = ctx.city;
  let best = 6;
  for (let ty = Math.max(0, y - 6); ty <= Math.min(MAP_H - 1, y + 6); ty++) {
    for (let tx = Math.max(0, x - 6); tx <= Math.min(MAP_W - 1, x + 6); tx++) {
      if (!c.waterLive[idx(tx, ty)]) continue;
      const d = Math.abs(tx - x) + Math.abs(ty - y);
      if (d < best) best = d;
    }
  }
  return best;
}

// The free tile beside the 1x1 site (x, y) for the pipe to end on (a pipe
// touches the tower's lot side by side, not at a corner). Null when none.
function pipeEndBeside(ctx, x, y) {
  const c = ctx.city;
  for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
    const tx = x + dx, ty = y + dy;
    if (!inMap(tx, ty)) continue;
    if (c.water[idx(tx, ty)] || siteFree(ctx, tx, ty, 1, 1)) return [tx, ty];
  }
  return null;
}

// ---------------------------------------------------------------------------
// Goal 2: homes on the ready tiles, HOMES_TILES a step, nearest the homes
// there are (the quarter grows as one), else nearest the centre. When no
// ready tile is left, a street goes out from the town (patStreet); its far
// end asks for the utilities (plan.patNeeds), which goal 1 brings on a later
// step, and the lots along it are zoned once they are ready.
function patHomes(ctx) {
  // The homes keep to the middle of the ring: only the ready tiles less
  // than RING_MIN from a home, or with no home within RING_MAX (the far
  // side of a new street), are zoned; the ring itself (RING_MIN..RING_MAX
  // from a home) is left to the industry, which runs after this goal.
  // Homes need jobs: when the city has fewer jobs than JOBS_PER_RESIDENT
  // of its residents, the industry (the ring) goes first and the homes
  // wait for the work.
  if (ctx.city.jobs < JOBS_PER_RESIDENT * ctx.city.population) return null;
  if (saving(ctx)) return null;
  const tiles = readyTiles(ctx, (x, y) => Math.abs(x - 32) + Math.abs(y - 32))
    .filter(([x, y]) => { const d = homeDist(ctx, x, y); return d < RING_MIN || d > RING_MAX; });
  // No lot left beside the homes: the industry gets its turn (the ring),
  // and the street goal after it lays the next street.
  if (!tiles.length) return null;
  const loan = patLoan(ctx, ZONE_COST[ZONE.RESIDENTIAL], 'a home lot');
  if (loan) return loan;
  const n = zoneTiles(ctx, tiles, ZONE.RESIDENTIAL);
  if (!n) return null;
  paid(ctx);
  return say(ctx, 'zone', `zoned ${n} home lot${n === 1 ? '' : 's'}. A full pantry starts with a roof.`, { x: tiles[0][0], y: tiles[0][1], count: n });
}

function nearHomes(ctx, x, y) {
  return homeDist(ctx, x, y) <= 3;
}

// The distance (Chebyshev) from (x, y) to the nearest home, built or zoned;
// 99 when the city has none.
function homeDist(ctx, x, y) {
  const c = ctx.city;
  let best = 99;
  for (const b of c.buildings) {
    if (b.abandoned || BUILDINGS[b.type]?.zone !== ZONE.RESIDENTIAL) continue;
    const d = Math.max(Math.abs(x - b.x), Math.abs(y - b.y));
    if (d < best) best = d;
  }
  if (best > 2) {
    for (let ty = Math.max(0, y - 2); ty <= Math.min(MAP_H - 1, y + 2); ty++) {
      for (let tx = Math.max(0, x - 2); tx <= Math.min(MAP_W - 1, x + 2); tx++) {
        if (c.zone[idx(tx, ty)] === 1) { const d = Math.max(Math.abs(x - tx), Math.abs(y - ty)); if (d < best) best = d; }
      }
    }
  }
  return best;
}

// A new street when no ready tile is left: one straight street at a time
// (plan.patStreet = { start, dir, run, length }), ROAD_RUN tiles a step, away
// from the centre until it is STREET_LONG tiles long or its far end is
// beyond the utilities' reach; the end then asks for them (plan.patNeeds).
// A run that lays nothing (the map edge, the player's work) gives that
// street up and the next one starts elsewhere.
function patStreet(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  if (plan.patNeeds) return null; // the end of the last street waits for the utilities
  if (readyTiles(ctx, () => 0).length) return null; // a ready tile is left to the goals before
  let street = plan.patStreet;
  if (!street) {
    street = newStreet(ctx);
    if (!street) return null;
    plan.patStreet = street;
  }
  const from = street.run;
  const step = Math.max(1, Math.min(ROAD_RUN, STREET_LONG - street.length));
  const to = [from[0] + street.dir[0] * step, from[1] + street.dir[1] * step];
  const n = roadLine(ctx, from[0], from[1], to[0], to[1]);
  if (!n) { plan.patStreet = null; return null; }
  street.length += n;
  street.run = runEnd(from, to, n);
  const end = street.run;
  if (street.length >= STREET_LONG || !(c.powerCover[idx(end[0], end[1])] && c.waterLive[idx(end[0], end[1])])) {
    plan.patNeeds = end;
    plan.patStreet = null;
  }
  paid(ctx);
  return say(ctx, 'road', `laid ${n} road tiles: a street to be ready for.`, { x: from[0], y: from[1], count: n });
}

// ---------------------------------------------------------------------------
// Goal 3: a landmark whenever one is unlocked (lockedReason === null), for
// the view: the cheapest first (the one just unlocked), on a free site beside
// a road nearest the homes. She saves for it: the goal comes before the
// industry, and the loan is taken when the money is not there.
function patLandmark(ctx) {
  const c = ctx.city;
  for (const type of LANDMARKS) {
    const spec = BUILDINGS[type];
    if (lockedReason(c, type) !== null) continue;
    const loan = patLoan(ctx, spec.cost, spec.name);
    if (loan) return loan;
    if (!ctx.afford(spec.cost)) continue;
    const at = placeAt(ctx, type, landmarkSites(ctx, type));
    if (!at) continue;
    paid(ctx);
    return say(ctx, 'place', `built ${spec.name}. For the view, and for the day after.`, { x: at[0], y: at[1] });
  }
  return null;
}

// Free sites beside a road for the landmark, nearest the homes first.
function landmarkSites(ctx, type) {
  const spec = BUILDINGS[type];
  const c = ctx.city;
  const sites = [];
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      if (!siteFree(ctx, x, y, spec.w, spec.h)) continue;
      let road = false;
      for (let ty = y - 1; ty <= y + spec.h && !road; ty++) {
        for (let tx = x - 1; tx <= x + spec.w; tx++) {
          const edge = tx < x || tx >= x + spec.w || ty < y || ty >= y + spec.h;
          if (edge && inMap(tx, ty) && c.road[idx(tx, ty)]) { road = true; break; }
        }
      }
      if (!road) continue;
      sites.push([x, y, homeDist(ctx, x, y)]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  return sites.map(([x, y]) => [x, y]);
}

// ---------------------------------------------------------------------------
// Goal 4: a ring of industry around the homes: industrial lots on the ready
// tiles 3..6 tiles from the nearest home, all around them, ranked by that
// distance (the nearest first).
function patIndustry(ctx) {
  if (saving(ctx)) return null;
  const tiles = readyTiles(ctx, (x, y) => ringRank(ctx, x, y))
    .filter(([x, y, d]) => d >= RING_MIN && d <= RING_MAX);
  if (!tiles.length) return patRingRoad(ctx);
  const loan = patLoan(ctx, ZONE_COST[ZONE.INDUSTRIAL], 'an industrial lot');
  if (loan) return loan;
  const n = zoneTiles(ctx, tiles, ZONE.INDUSTRIAL);
  if (!n) return null;
  paid(ctx);
  return say(ctx, 'zone', `zoned ${n} industrial lot${n === 1 ? '' : 's'} around the homes. The walls go up.`, { x: tiles[0][0], y: tiles[0][1], count: n });
}

// The rank of a tile for the ring: its distance to the nearest home (built
// or zoned) when that is RING_MIN..RING_MAX, else far away.
function ringRank(ctx, x, y) {
  const d = homeDist(ctx, x, y);
  return d >= RING_MIN && d <= RING_MAX ? d : 99;
}

// A ring street when no ready tile lies RING_MIN..RING_MAX from a home:
// the streets are lined with homes, so the tiles beyond them have no road.
// One ring street at a time (plan.patRing = { at, dir, length, turned }):
// it starts like any street (newStreet: the road tile nearest the last
// street's end with a free tile beside it, a pipe-only stub may carry it),
// runs RING_SPUR tiles straight on, then turns 90 degrees and runs
// RING_RUN tiles along the quarter, so the lots beside the run are
// RING_MIN..RING_MAX from the nearest home. The homes goal leaves those
// tiles alone (it zones only next to a home or far from every home).
const RING_RUN = 10;
const RING_SPUR = RING_MIN + 1;

function patRingRoad(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  let ring = plan.patRing;
  if (!ring) {
    const start = newStreet(ctx);
    if (!start) return null;
    ring = plan.patRing = { at: start.run, dir: start.dir, length: 0, turned: false };
  }
  const from = ring.at;
  const left = (ring.turned ? RING_RUN : RING_SPUR) - ring.length;
  const step = Math.max(1, Math.min(ROAD_RUN, left));
  const to = [from[0] + ring.dir[0] * step, from[1] + ring.dir[1] * step];
  const n = roadLine(ctx, from[0], from[1], to[0], to[1]);
  if (!n) { plan.patRing = null; return null; }
  ring.length += n;
  ring.at = runEnd(from, to, n);
  // The far end of the ring needs the utilities before its lots can grow:
  // the spur's end (the turn) and the run's end both ask for them.
  plan.patNeeds = ring.at;
  if (ring.length >= (ring.turned ? RING_RUN : RING_SPUR)) {
    if (!ring.turned) {
      // The spur stands: turn 90 degrees, toward the side of the quarter
      // with the most homes.
      ring.turned = true;
      ring.length = 0;
      ring.dir = quarterSide(ctx, ring.at, ring.dir);
    } else {
      plan.patRing = null;
    }
  }
  paid(ctx);
  return say(ctx, 'road', `laid ${n} road tiles around the homes: the wall street.`, { x: from[0], y: from[1], count: n });
}

// The direction, perpendicular to `dir`, from `at` toward the side of the
// map where the homes are (the run passes them, not the fields).
function quarterSide(ctx, at, dir) {
  const c = ctx.city;
  let plus = 0, minus = 0;
  for (const b of c.buildings) {
    if (b.abandoned || BUILDINGS[b.type]?.zone !== ZONE.RESIDENTIAL) continue;
    const along = dir[0] ? b.y - at[1] : b.x - at[0];
    if (along > 0) plus++; else if (along < 0) minus++;
  }
  const sign = plus >= minus ? 1 : -1;
  return dir[0] ? [0, sign] : [sign, 0];
}

// Goal order: the utilities to twice the demand (and a second turbine and a
// second tower early), homes (a street when no ready tile is left), a
// landmark whenever one is unlocked, the ring of industry. The utilities
// come back on their own: every step starts with them.
export const prepperGoals = [patUtilities, patHomes, patLandmark, patIndustry, patStreet];
