// The managers' minds (docs/managers-plan.md, docs/managers-contract.md,
// docs/managers-sim.md).
//
// A manager is a list of goals; every MANAGER_STEP_DAYS in-game days the Game
// calls managerStep() after the day's growth, and the step works on the first
// goal that can make progress. A goal is a function
//
//     goal(ctx) -> change | null
//
// that acts only through the game's commands (game.buildRoadLine,
// game.layPipeLine, game.zoneRect, game.placeBuilding, game.bulldozeRect), so
// every rule of the game applies to it as to the player: cost, placement,
// power and water. A new manager is a new entry in STYLES, not a rewrite.
//
// The rules every manager keeps (see the helpers below):
//   * never zone a lot that lotProblem() reports as stuck for road, power or
//     water; the missing utility is built first;
//   * never touch a tile the player zoned, roaded, piped or built on (the
//     protected set the Game records at appointment, plus whatever changed
//     while no manager was in office), except Boris, who asks before he
//     straightens a crooked road of the player's;
//   * no step may take the funds below zero (a style may keep a reserve).
import {
  MAP_W, MAP_H, BUILDINGS, ZONE, ZONE_COST, ROAD_COST, PIPE_COST, BULLDOZE_COST,
  MANAGERS, LANDMARKS, UNLOCKS, START_FUNDS,
} from './core.js';
import {
  lotProblem, roadAccess, lockedReason, hasLandmark, ZONE_IDS,
} from './city.js';

export const MANAGER_STEP_DAYS = 3;

// ---------------------------------------------------------------------------
// State

// The manager in office: `since` is the absolute day (game.totalDays) it was
// appointed, `step` counts its steps, `plan` is a small JSON-friendly record
// the style uses to remember what it is doing (a road being laid, a landmark
// it saves for), `unpaid` the months of unpaid salary in a row, `lastStep`
// the day of its last step (the HUD shows the portrait busy for three days).
export function createManagerState(id, day) {
  const now = day || 0;
  return { id, since: now, step: 0, plan: {}, unpaid: 0, lastStep: null };
}

// The salary line of the monthly budget: the catalog salary of the manager in
// office, 0 without one. `city.manager` is the state the Game keeps on the
// city (see Game.appointManager); it travels with the save.
export function managerSalary(city) {
  const id = city?.manager?.id;
  const spec = id ? MANAGERS.find((m) => m.id === id) : null;
  return spec ? spec.salary : 0;
}

export const MANAGER_UNPAID_MONTHS = 3;

// Called by the Game at the month rollover, after the budget was applied.
// Funds below zero count as an unpaid month; three in a row and the manager
// resigns (the Game clears the office and toasts). Returns true when it
// resigned. Nothing is demolished.
export function noteUnpaidMonth(city) {
  const m = city?.manager;
  if (!m) return false;
  if (city.funds < 0) m.unpaid = (m.unpaid || 0) + 1;
  else m.unpaid = 0;
  return m.unpaid >= MANAGER_UNPAID_MONTHS;
}

// ---------------------------------------------------------------------------
// The step

// One step of the manager in office. Returns the change
//   { kind: 'road' | 'pipe' | 'zone' | 'place' | 'bulldoze' | 'skip' | 'wait',
//     text, x, y, w?, h?, count?, id }
// or null when there is nothing useful to do. `text` is the notifications line.
export function managerStep(city, game, state) {
  const spec = MANAGERS.find((m) => m.id === state?.id);
  const style = spec && STYLES[spec.style];
  if (!style) return null;
  state.plan = state.plan || {};
  state.step = (state.step || 0) + 1;
  const ctx = makeContext(city, game, state, spec, style);
  const change = runGoals(ctx, style.goals);
  state.lastStep = game.totalDays;
  if (change) {
    change.id = spec.id;
    if (change.kind !== 'wait' && change.kind !== 'skip') state.plan.lastKind = change.kind;
    return change;
  }
  return null;
}

// The first goal that makes progress wins. A goal that returns a change ends
// the step; one that returns null hands over to the next.
function runGoals(ctx, goals) {
  for (let g = 0; g < goals.length; g++) {
    const change = goals[g](ctx);
    if (change) return change;
  }
  return null;
}

// What a goal sees of the city. Everything here is derived from the city and
// the game; nothing is mutated except through the actions. Exported so a
// style's helpers can be tried on a game in a test.
export function makeContext(city, game, state, spec = managerSpecOf(state), style = STYLES[spec?.style]) {
  const reserve = style.reserve || 0;
  // The reserve is dropped only when the city is short of power or water:
  // a blackout outranks thrift.
  const emergency = city.power.supply - city.power.demand < 1 || city.waterSupply.supply - city.waterSupply.demand < 1;
  const ctx = {
    city, game, state, spec, style,
    // Money the manager may still spend in this step.
    budget: Math.max(0, city.funds - (emergency ? 0 : reserve)),
    reserve,
    emergency,
    // The name for the notifications line.
    who: spec.name,
    // Tiles the player owns: zoned, roaded, piped or built at the moment of
    // appointment (and everything the starter town planted), plus anything
    // that changed while no manager was in office.
    protected: protectedTiles(city),
    acted: false,
  };
  ctx.afford = (cost) => city.funds - cost >= (ctx.emergency ? 0 : reserve);
  ctx.free = (x, y) => free(ctx, x, y);
  ctx.lotReady = (x, y) => lotReady(ctx, x, y);
  return ctx;
}

function managerSpecOf(state) {
  return MANAGERS.find((m) => m.id === state?.id) || null;
}

// The tiles the player made. The Game records at appointment, in
// city.managerProtected, every tile that was zoned, roaded, piped or built
// while no manager was in office; it also keeps city.managerTiles, the tiles
// the managers themselves changed. A tile the player owns is protected for
// good (it is only dropped when the player bulldozes it himself); a tile a
// manager changed is free for the next manager.
function protectedTiles(city) {
  const n = MAP_W * MAP_H;
  if (!city.managerTiles || city.managerTiles.length !== n) city.managerTiles = new Uint8Array(n);
  if (!city.managerProtected || city.managerProtected.length !== n) city.managerProtected = new Uint8Array(n);
  const owned = new Uint8Array(n);
  owned.set(city.managerProtected);
  for (let i = 0; i < n; i++) {
    if (city.managerTiles[i]) continue;
    if (city.zone[i] || city.road[i] || city.water[i] || city.footprint[i]) owned[i] = 1;
  }
  return owned;
}

// The one narrow exception to the protected rule: a road may be laid over a
// tile that holds nothing but the player's pipe. The pipe stays (the game
// lets a road and a pipe share a tile, as the starter street does), so
// nothing of the player's is lost, and without it a street whose ends are
// the starter's pipe stubs could never be extended. Zones, roads and
// buildings are never built over.
function roadMayCross(ctx, x, y) {
  if (!inMap(x, y)) return false;
  const c = ctx.city, i = idx(x, y);
  if (!ctx.protected[i] || c.road[i] || c.zone[i] || c.footprint[i]) return false;
  return c.terrain[i] !== 'water' && c.water[i] === 1;
}

// The tiles the player made (kept for the second bee's tests and tools).
export function playerTiles(city) {
  return protectedTiles(city);
}

export { STYLES };

// ---------------------------------------------------------------------------
// Shared helpers. A goal uses these to find sites and to act; none of them
// touches the city except through the game's commands.
//
//   ctx.protected[i]   1 on a tile the player owns: never build there
//   free(ctx, x, y)    a land tile, in the map, with nothing on it and not the player's
//   lotReady(ctx, x, y, zone)   the lot can be zoned: road, power and water in reach
//   zoneTiles(ctx, tiles, zone) zone a list of [x, y] through game.zoneRect, one
//                            tile at a time so the player's tiles and costs
//                            are checked per tile; returns the count zoned

const inMap = (x, y) => x >= 0 && y >= 0 && x < MAP_W && y < MAP_H;
const idx = (x, y) => y * MAP_W + x;

// A tile the manager may build on: land inside the map, no road, pipe,
// zone or building on it, and not the player's.
function free(ctx, x, y) {
  if (!inMap(x, y)) return false;
  const c = ctx.city, i = idx(x, y);
  if (c.terrain[i] === 'water') return false;
  if (c.road[i] || c.water[i] || c.zone[i] || c.footprint[i]) return false;
  return !ctx.protected[i];
}

// Can a one-tile lot here be zoned so that it may grow: a road touches it,
// power reaches it with a unit to spare, and live water reaches it with a
// unit to spare. The same tests as lotProblem(), before the zoning.
function lotReady(ctx, x, y) {
  const c = ctx.city, i = idx(x, y);
  if (!roadAccess(c, x, y, 1, 1)) return false;
  if (!c.powerCover[i] || c.power.supply - c.power.demand < 1) return false;
  if (!c.waterLive[i] || c.waterSupply.supply - c.waterSupply.demand < 1) return false;
  return true;
}

// Why an empty zoned lot is stuck ('road' | 'power' | 'water' | 'demand'),
// for the managers: the rule is never to zone a lot that would be stuck.
function lotStuck(ctx, x, y) {
  return lotProblem(ctx.city, x, y);
}

// The zone id for a ZONE name or id.
const zoneNum = (z) => (typeof z === 'number' ? z : ZONE_IDS[z]);

// Zone tiles through the game's command, one tile at a time, skipping the
// tiles that are not free and ready. Returns how many were zoned.
function zoneTiles(ctx, tiles, zone) {
  const z = zoneNum(zone);
  let n = 0;
  for (const [x, y] of tiles) {
    if (!free(ctx, x, y) || !lotReady(ctx, x, y)) continue;
    if (!ctx.afford(ZONE_COST[zoneNameOf(z)])) break;
    if (ctx.game.zoneRect(x, y, 1, 1, z)) n++;
  }
  return n;
}

function zoneNameOf(z) {
  return z === ZONE_IDS.residential ? ZONE.RESIDENTIAL : z === ZONE_IDS.commercial ? ZONE.COMMERCIAL : ZONE.INDUSTRIAL;
}

// Build a road along a straight line from (x0, y0) to (x1, y1) through the
// game's command, stopping at the first tile that is not free (so a road
// never runs over the player's work). Returns the number of tiles laid.
function roadLine(ctx, x0, y0, x1, y1) {
  const tiles = lineBetween(x0, y0, x1, y1);
  let end = 0, cost = 0;
  for (const [x, y] of tiles) {
    const c = ctx.city, i = idx(x, y);
    // A road that is already there (the street the run starts from) is kept:
    // a road over a road changes nothing, so the player's street may be
    // joined. A pipe-only tile of the player's may carry the road
    // (roadMayCross); anything else that is not free ends the run.
    if (c.road[i] && !c.footprint[i]) { end++; continue; }
    if (!free(ctx, x, y) && !roadMayCross(ctx, x, y) && !ownEmptyLot(ctx, x, y)) break;
    cost += ROAD_COST;
    if (!ctx.afford(cost)) break;
    end++;
  }
  // The run must lay at least one new tile beyond the road it starts from.
  const fresh = tiles.slice(0, end).filter(([x, y]) => !ctx.city.road[idx(x, y)]).length;
  if (!fresh) return 0;
  const [ex, ey] = tiles[end - 1];
  return ctx.game.buildRoadLine(x0, y0, ex, ey) ? fresh : 0;
}

// Tiles of a straight horizontal or vertical line, inclusive.
function lineBetween(x0, y0, x1, y1) {
  const out = [];
  const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
  let x = x0, y = y0;
  for (let guard = 0; guard <= MAP_W + MAP_H; guard++) {
    out.push([x, y]);
    if (x === x1 && y === y1) break;
    x += dx; y += dy;
  }
  return out;
}

// Lay a pipe along a straight line through the game's command, skipping the
// tiles that are not free (a pipe may share a road tile: that tile is left
// to layPipeLine, which allows a road). Returns the number of tiles laid.
function pipeLine(ctx, x0, y0, x1, y1) {
  const tiles = lineBetween(x0, y0, x1, y1);
  let end = 0, cost = 0;
  for (const [x, y] of tiles) {
    const c = ctx.city, i = idx(x, y);
    if (c.water[i]) { end++; continue; }
    if (c.terrain[i] === 'water' || c.footprint[i] || ctx.protected[i]) break;
    cost += PIPE_COST;
    if (!ctx.afford(cost)) break;
    end++;
  }
  if (!end) return 0;
  const [ex, ey] = tiles[end - 1];
  if (!ctx.game.layPipeLine(x0, y0, ex, ey)) return 0;
  let n = 0;
  for (let k = 0; k < end; k++) if (ctx.city.water[idx(tiles[k][0], tiles[k][1])]) n++;
  return n;
}

// Place a catalog building on the first free w x h site in `sites` (a list of
// [x, y] origins, best first). Returns [x, y] or null.
function placeAt(ctx, type, sites) {
  const spec = BUILDINGS[type];
  if (!spec || !ctx.afford(spec.cost)) return null;
  for (const [x, y] of sites) {
    if (!siteFree(ctx, x, y, spec.w, spec.h)) continue;
    if (ctx.game.placeBuilding(type, x, y)) return [x, y];
  }
  return null;
}

// Is a w x h footprint at (x, y) entirely free for the manager (land, no
// road, pipe, zone or building, none of it the player's)?
function siteFree(ctx, x, y, w, h) {
  for (let ty = y; ty < y + h; ty++) {
    for (let tx = x; tx < x + w; tx++) {
      if (!free(ctx, tx, ty)) return false;
    }
  }
  return true;
}

// The footprint tiles of a building record.
function footprintTiles(b) {
  const out = [];
  for (let ty = b.y; ty < b.y + b.h; ty++) for (let tx = b.x; tx < b.x + b.w; tx++) out.push([tx, ty]);
  return out;
}

// Mark a tile as the manager's (city.managerTiles), so a later appointment
// does not protect it. Called by the Game after each manager action.
function noteManagerTile(city, i) {
  if (!city.managerTiles || city.managerTiles.length !== MAP_W * MAP_H) city.managerTiles = new Uint8Array(MAP_W * MAP_H);
  city.managerTiles[i] = 1;
}

// Mark every tile a command changed. The Game calls this after a manager
// step with the change's rectangle (x, y, w, h) or line.
export function noteManagerChange(city, change) {
  if (!change) return;
  const { x, y, w = 1, h = 1 } = change;
  for (let ty = y; ty < y + h; ty++) {
    for (let tx = x; tx < x + w; tx++) {
      if (inMap(tx, ty)) noteManagerTile(city, idx(tx, ty));
    }
  }
}

// A change line in the manager's voice: `${who}: ${text}`.
function say(ctx, kind, text, extra = {}) {
  return { kind, text: `${ctx.who}: ${text}`, ...extra };
}

// The unbuilt styles: one goal that waits, so the game and the HUD can be
// built and tested now. The second bee replaces these with real plans.
function waiting(name) {
  return (ctx) => ({ kind: 'wait', text: `${ctx.who}: still drawing up plans.` });
}

// ---------------------------------------------------------------------------
// Styles. Each entry: `goals` in order, and the optional `reserve` the style
// keeps in the bank. The goal functions are defined below.

const STYLES = {
  money: { reserve: 3000, goals: [] },
  beauty: { goals: [waiting('Blossom')] },
  grid: { goals: [waiting('Boris')] },
  prepper: { goals: [waiting('Pat')] },
};

// ---------------------------------------------------------------------------
// Moolah, the tycoon (style `money`)
//
// Order of business: shops along the existing streets, industry at the far
// edge of the map, a wind turbine when power is short, homes only when there
// are jobs for them (jobs >= 0.6 x population), a service building only when
// happiness drops below 50. Parks, trees, promenades and landmarks are
// statues, and statues do not pay rent: he says so and moves on. He keeps
// $3,000 in the bank (style.reserve); only a power or water shortage makes
// him dip into it.

const HIGH_STREET_TILES = 6;   // shop lots zoned per step
const INDUSTRY_TILES = 6;      // industrial lots zoned per step
const ROAD_RUN = 8;            // road tiles laid per step toward the far edge
const HOMES_TILES = 6;         // home lots zoned per step
const POWER_SPARE = 2;         // build a turbine below this spare power
const HAPPINESS_FLOOR = 50;    // build a service building below this
const JOBS_PER_RESIDENT = 0.6; // homes only when jobs >= this share of the population

// Every free, unprotected land tile with road, power and water in reach,
// sorted by `rank` (small is first). `needRoad` keeps the tiles that touch a
// road (a lot grows only with road access, see lotProblem).
function readyTiles(ctx, rank) {
  const out = [];
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      if (!free(ctx, x, y) || !lotReady(ctx, x, y)) continue;
      out.push([x, y, rank(x, y)]);
    }
  }
  out.sort((a, b) => a[2] - b[2]);
  return out;
}

// Distance from the map centre.
function centreDist(x, y) {
  const dx = x - (MAP_W - 1) / 2, dy = y - (MAP_H - 1) / 2;
  return Math.sqrt(dx * dx + dy * dy);
}

// Is a tile next to a zoned or built commercial lot (so a new shop joins the
// high street rather than starting one in a field)?
function nearShops(ctx, x, y) {
  const c = ctx.city;
  for (let ty = y - 2; ty <= y + 2; ty++) {
    for (let tx = x - 2; tx <= x + 2; tx++) {
      if (!inMap(tx, ty)) continue;
      const i = idx(tx, ty);
      if (c.zone[i] === ZONE_IDS.commercial) return true;
      const b = buildingAt(c, tx, ty);
      if (b && BUILDINGS[b.type]?.zone === ZONE.COMMERCIAL) return true;
    }
  }
  return false;
}

function buildingAt(c, x, y) {
  const id = c.footprint[idx(x, y)];
  if (!id) return null;
  return c.buildings.find((b) => b.id === id) || null;
}

// Goal: shops on the high street. The best tiles are those next to existing
// shops (the street stays one street), then those nearest the centre.
function moneyShops(ctx) {
  const tiles = readyTiles(ctx, (x, y) => centreDist(x, y)).filter(([x, y]) => nearShops(ctx, x, y));
  const n = zoneTiles(ctx, tiles, ZONE_IDS.commercial);
  if (!n) return null;
  return say(ctx, 'zone', `zoned ${n} shop${n === 1 ? '' : 's'} on the high street.`, { x: tiles[0][0], y: tiles[0][1], count: n });
}

// Is the tile inside both the power cover and the live water of the city
// (so a lot there may grow as soon as it is zoned)?
function covered(ctx, x, y) {
  const c = ctx.city, i = idx(x, y);
  return !!(c.powerCover[i] && c.waterLive[i]);
}

// Goal: industry at the far edge of town. The free tiles with road access
// furthest from the centre (and inside the utilities' reach) are zoned
// first; when none is left, a road is laid toward the edge, and the
// utilities follow it (moneyUtilities).
function moneyIndustry(ctx) {
  const tiles = readyTiles(ctx, (x, y) => -centreDist(x, y));
  const n = zoneTiles(ctx, tiles, ZONE_IDS.industrial);
  if (n) return say(ctx, 'zone', `zoned ${n} industrial lot${n === 1 ? '' : 's'} at the edge of town.`, { x: tiles[0][0], y: tiles[0][1], count: n });
  return moneyRoadToEdge(ctx);
}

// Lay a street toward the far edge when no free tile with road access is
// left. One street at a time (plan.street = { start, dir, run, length }):
// a straight line away from the centre, ROAD_RUN tiles per step, until it
// is EDGE_STREET_LONG tiles long or meets the map edge or the player's
// work. Its far end gets the utilities (moneyUtilities: a turbine and a
// tower, so lots along it can grow); the next street then starts from the
// end of this one, or from the road tile nearest the centre that still has
// a free tile beside it. Streets never cross the player's tiles; a pipe-only
// tile may carry the road (roadMayCross).
const EDGE_STREET_LONG = 12;

function moneyRoadToEdge(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  let street = plan.street;
  if (!street) {
    street = newStreet(ctx);
    if (!street) return null;
    plan.street = street;
  }
  // The far end of the street needs the utilities before lots along it can
  // grow: hand over to moneyUtilities (which clears the flag when done).
  if (plan.needsUtilities) return null;
  const from = street.run;
  const step = Math.min(ROAD_RUN, EDGE_STREET_LONG - street.length);
  const to = [from[0] + street.dir[0] * step, from[1] + street.dir[1] * step];
  const n = roadLine(ctx, from[0], from[1], to[0], to[1]);
  // Nothing could be laid (the map edge or the player's work): this end is
  // a dead end; the next street starts elsewhere.
  if (!n) { plan.streetEnd = null; delete plan.street; return null; }
  street.length += n;
  // The run ends at the last tile actually laid (the map edge or the
  // player's work may have stopped it short of `to`).
  street.run = runEnd(from, to, n);
  // Street done (long enough, or the far end is beyond the utilities'
  // reach): the utilities follow at its end, then the next street starts
  // from there.
  if (street.length >= EDGE_STREET_LONG || !covered(ctx, street.run[0], street.run[1])) {
    plan.needsUtilities = street.run;
  }
  return say(ctx, 'road', `laid ${n} road tiles toward the edge of town.`, { x: from[0], y: from[1], count: n });
}

// An empty lot the manager zoned itself (city.managerTiles), with nothing
// built on it: the manager may run a road over it.
function ownEmptyLot(ctx, x, y) {
  if (!inMap(x, y)) return false;
  const c = ctx.city, i = idx(x, y);
  return !!(c.managerTiles[i] && !c.managerProtected[i] && c.zone[i] && !c.footprint[i] && !c.road[i] && c.terrain[i] !== 'water');
}

// The tile `n` steps from `from` toward `to` (both on one axis).
function runEnd(from, to, n) {
  const dx = Math.sign(to[0] - from[0]), dy = Math.sign(to[1] - from[1]);
  return [from[0] + dx * n, from[1] + dy * n];
}

// A new street. The road tiles are tried nearest the last street's end
// first (the town grows outward), or nearest the centre without one; the
// first with a free (or pipe-only) tile beside it starts the street, in
// the direction away from the centre when that side is open, else along
// the open side.
function newStreet(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  const end = plan.streetEnd;
  // A street may also leave through an empty lot the manager zoned itself
  // (the road takes the lot; the lot was his to give).
  const open = (x, y) => free(ctx, x, y) || roadMayCross(ctx, x, y) || ownEmptyLot(ctx, x, y);
  const tiles = [];
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      if (!c.road[idx(x, y)]) continue;
      tiles.push([x, y, end ? Math.abs(x - end[0]) + Math.abs(y - end[1]) : centreDist(x, y)]);
    }
  }
  tiles.sort((a, b) => a[2] - b[2]);
  for (const [x, y] of tiles) {
    const dx = x - (MAP_W - 1) / 2, dy = y - (MAP_H - 1) / 2;
    const awayX = Math.sign(dx) || 1, awayY = Math.sign(dy) || 1;
    const dirs = Math.abs(dx) >= Math.abs(dy)
      ? [[awayX, 0], [0, awayY], [0, -awayY], [-awayX, 0]]
      : [[0, awayY], [awayX, 0], [-awayX, 0], [0, -awayY]];
    for (const dir of dirs) {
      if (open(x + dir[0], y + dir[1])) return { start: [x, y], dir, run: [x, y], length: 0 };
    }
  }
  return null;
}

// Goal: extend the utilities to the end of the street the manager just laid
// (plan.needsUtilities): a wind turbine and a water tower beside the new
// road, and a pipe from the existing network along the street to the tower.
// A tower pumps only with power of its own and a pipe beside its lot (see
// towerProblem in game.js), so the turbine comes first and the pipe is laid
// right up to the tower.
function moneyUtilities(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  const at = plan.needsUtilities;
  if (!at) return null;
  const [x, y] = at;
  // A turbine within reach of the end of the street, if the end is not
  // already inside a plant's cover, or when the city has no spare power
  // (a tower there would pump nothing: the pool serves the oldest
  // buildings first).
  if (!c.powerCover[idx(x, y)] || c.power.supply - c.power.demand < 2) {
    const site = utilitySite(ctx, 'wind', x, y);
    if (site && placeAt(ctx, 'wind', [site])) {
      return say(ctx, 'place', 'built a wind turbine at the end of the new street.', { x: site[0], y: site[1] });
    }
    return null;
  }
  // The tower is placed inside the cover, so it has power of its own.
  const towerSite = utilitySite(ctx, 'watertower', x, y);
  // A tower beside the street, inside the power cover, and a pipe from the
  // nearest live pipe along the road to it.
  const tower = c.buildings.find((b) => b.type === 'watertower' && !b.abandoned && Math.abs(b.x - x) + Math.abs(b.y - y) <= 4);
  if (!tower) {
    const site = towerSite;
    if (!site) { delete plan.needsUtilities; plan.streetEnd = plan.street?.run || null; delete plan.street; return null; }
    // The pipe first, from the live network at the street's end to the
    // tile beside the tower's lot (a tower pumps through a pipe next to its
    // footprint), so the tower pumps from the day it stands. The pipe must
    // not run over the site itself.
    const beside = pipeEndBeside(ctx, site[0], site[1], x, y);
    // No way to bring a pipe to the tower: this end of the street is a dead
    // end (a map corner, say); give it up and start the next street elsewhere.
    if (!beside) { delete plan.needsUtilities; plan.streetEnd = null; delete plan.street; return null; }
    const n = pipeAlong(ctx, x, y, beside[0], beside[1]);
    if (!n) return null;
    // The pipe must reach the tile beside the tower; the tower then floods
    // its own pipes (the flood starts at the tower and spreads through the
    // pipes within its reach). A pipe that stopped short (the player's work
    // in the way) leaves the tower dry: try another site next step.
    if (!c.water[idx(beside[0], beside[1])]) return say(ctx, 'pipe', `laid ${n} pipe tile${n === 1 ? '' : 's'} toward the new water tower.`, { x: beside[0], y: beside[1], count: n });
    if (!placeAt(ctx, 'watertower', [site])) return say(ctx, 'pipe', `laid ${n} pipe tile${n === 1 ? '' : 's'} for the new water tower.`, { x: site[0], y: site[1], count: n });
    return say(ctx, 'place', `built a water tower at the end of the new street${n ? ` and laid ${n} pipe tile${n === 1 ? '' : 's'} to it` : ''}.`, { x: site[0], y: site[1], count: n });
  }
  if (touchesLive(ctx, tower)) { delete plan.needsUtilities; plan.streetEnd = plan.street?.run || null; delete plan.street; return null; }
  const n = pipeAlong(ctx, x, y, tower.x, tower.y);
  if (!n) { delete plan.needsUtilities; return null; }
  return say(ctx, 'pipe', `laid ${n} pipe tiles to the water tower.`, { x: tower.x, y: tower.y, count: n });
}

// Does a pipe beside the tower's lot carry live water (the tower pumps)?
function touchesLive(ctx, tower) {
  const c = ctx.city;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const x = tower.x + dx, y = tower.y + dy;
    if (inMap(x, y) && c.waterLive[idx(x, y)]) return true;
  }
  return false;
}

// A free site for a utility building beside the tile (x, y), inside the
// power cover (a tower needs power), nearest to (x, y) first.
function utilitySite(ctx, type, x, y) {
  const spec = BUILDINGS[type];
  const c = ctx.city;
  const sites = [];
  for (let ty = Math.max(2, y - 3); ty <= Math.min(MAP_H - 2, y + 3); ty++) {
    for (let tx = Math.max(2, x - 3); tx <= Math.min(MAP_W - 2, x + 3); tx++) {
      if (!siteFree(ctx, tx, ty, spec.w, spec.h)) continue;
      if (type === 'watertower' && !c.powerCover[idx(tx, ty)]) continue;
      if (type === 'wind' && c.footprint[idx(tx, ty)]) continue;
      sites.push([tx, ty, Math.abs(tx - x) + Math.abs(ty - y)]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  return sites.length ? sites[0] : null;
}

// The tile beside the w x h site at (sx, sy) that a pipe from (x, y)
// should end on: a free tile (not the site) next to the site, nearest to
// (x, y). Null when there is none.
function pipeEndBeside(ctx, sx, sy, x, y) {
  const spec = BUILDINGS.watertower;
  let best = null, bestD = Infinity;
  for (let ty = sy - 1; ty <= sy + spec.h; ty++) {
    for (let tx = sx - 1; tx <= sx + spec.w; tx++) {
      const insideX = tx >= sx && tx < sx + spec.w, insideY = ty >= sy && ty < sy + spec.h;
      if (insideX && insideY) continue; // corner tiles are fine, the lot itself is not
      if (!free(ctx, tx, ty) && !ctx.city.road[idx(tx, ty)]) continue;
      const d = Math.abs(tx - x) + Math.abs(ty - y);
      if (d < bestD) { bestD = d; best = [tx, ty]; }
    }
  }
  return best;
}

// A pipe from the live network to the tile (bx, by): it starts at the live
// pipe nearest (x, y) (a pipe from a dry tile would carry nothing), runs
// along x then along y, through free tiles and under roads. Returns the
// tiles laid, 0 when no live pipe is near.
function pipeAlong(ctx, x, y, bx, by) {
  const from = nearestLivePipe(ctx, x, y);
  if (!from) return 0;
  const corner = [bx, from[1]];
  let n = pipeLine(ctx, from[0], from[1], corner[0], corner[1]);
  n += pipeLine(ctx, corner[0], corner[1], bx, by);
  return n;
}

// The pipe tile with live water nearest (x, y), within 16 tiles.
function nearestLivePipe(ctx, x, y) {
  const c = ctx.city;
  let best = null, bestD = Infinity;
  for (let ty = Math.max(0, y - 16); ty <= Math.min(MAP_H - 1, y + 16); ty++) {
    for (let tx = Math.max(0, x - 16); tx <= Math.min(MAP_W - 1, x + 16); tx++) {
      const i = idx(tx, ty);
      if (!c.water[i] || !c.waterLive[i]) continue;
      const d = Math.abs(tx - x) + Math.abs(ty - y);
      if (d < bestD) { bestD = d; best = [tx, ty]; }
    }
  }
  return best;
}

// The end of a straight run of at most `len` tiles from `start` toward
// `target`: along `axis` ('x' or 'y') while that coordinate differs, then
// along the other.
function runToward(start, target, len, axis) {
  const dx = target[0] - start[0], dy = target[1] - start[1];
  const xFirst = axis ? axis === 'x' : Math.abs(dx) >= Math.abs(dy);
  if (xFirst && dx !== 0) return [start[0] + Math.sign(dx) * Math.min(Math.abs(dx), len), start[1]];
  if (!xFirst && dy !== 0) return [start[0], start[1] + Math.sign(dy) * Math.min(Math.abs(dy), len)];
  if (dx !== 0) return [start[0] + Math.sign(dx) * Math.min(Math.abs(dx), len), start[1]];
  return [start[0], start[1] + Math.sign(dy) * Math.min(Math.abs(dy), len)];
}

// The road tile nearest the target that has a free tile beside it toward
// the target (either axis; the run then leaves along that axis). Roads the
// player made may be joined, never built over.
function roadStartToward(ctx, target) {
  const c = ctx.city;
  let best = null, bestD = Infinity;
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      if (!c.road[idx(x, y)]) continue;
      const d = Math.abs(x - target[0]) + Math.abs(y - target[1]);
      if (d >= bestD) continue;
      if (!leaveToward(ctx, [x, y], target)) continue;
      bestD = d; best = [x, y];
    }
  }
  return best;
}

// The first free tile of a run from `start` toward `target`: along the axis
// with the further to go first, else along the other. Null when both are
// blocked (the run would have to cross the player's work).
function leaveToward(ctx, start, target) {
  const dx = target[0] - start[0], dy = target[1] - start[1];
  const steps = [];
  if (Math.abs(dx) >= Math.abs(dy)) { steps.push([Math.sign(dx), 0], [0, Math.sign(dy)]); } else { steps.push([0, Math.sign(dy)], [Math.sign(dx), 0]); }
  for (const [sx, sy] of steps) {
    if (!sx && !sy) continue;
    if (free(ctx, start[0] + sx, start[1] + sy) || roadMayCross(ctx, start[0] + sx, start[1] + sy)) return [start[0] + sx, start[1] + sy];
  }
  return null;
}

// Goal: a wind turbine when the city is short of power.
function moneyPower(ctx) {
  const c = ctx.city;
  if (c.power.supply - c.power.demand >= POWER_SPARE) return null;
  const site = turbineSite(ctx);
  if (!site) return null;
  return say(ctx, 'place', 'built a wind turbine. The wind is free.', { x: site[0], y: site[1] });
}

// A free site for a wind turbine: inside the power cover of the existing
// plants where possible (so the new one serves the same lots), nearest the
// centre first; it needs no road, power or water.
function turbineSite(ctx) {
  const spec = BUILDINGS.wind;
  const c = ctx.city;
  const sites = [];
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      if (!siteFree(ctx, x, y, spec.w, spec.h)) continue;
      // The lots that need it most: those outside every plant's reach.
      const bare = !c.powerCover[idx(x, y)];
      sites.push([x, y, (bare ? 0 : 10) + centreDist(x, y)]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  const at = placeAt(ctx, 'wind', sites.map(([x, y]) => [x, y]));
  return at;
}

// Goal: homes, but only when the jobs are there for the people who move in.
function moneyHomes(ctx) {
  const c = ctx.city;
  if (c.jobs < JOBS_PER_RESIDENT * c.population) return null;
  // Near the homes first (the quarter grows as one), else the lots nearest
  // the centre: a home anywhere on a street with power and water will do.
  const tiles = readyTiles(ctx, (x, y) => (nearHomes(ctx, x, y) ? 0 : 1000) + centreDist(x, y));
  const n = zoneTiles(ctx, tiles, ZONE_IDS.residential);
  if (!n) return null;
  return say(ctx, 'zone', `zoned ${n} home lot${n === 1 ? '' : 's'}: the jobs are there.`, { x: tiles[0][0], y: tiles[0][1], count: n });
}

function nearHomes(ctx, x, y) {
  const c = ctx.city;
  for (const b of c.buildings) {
    if (b.abandoned || BUILDINGS[b.type]?.zone !== ZONE.RESIDENTIAL) continue;
    if (Math.max(Math.abs(x - b.x), Math.abs(y - b.y)) <= 3) return true;
  }
  for (let ty = y - 2; ty <= y + 2; ty++) {
    for (let tx = x - 2; tx <= x + 2; tx++) {
      if (inMap(tx, ty) && c.zone[idx(tx, ty)] === ZONE_IDS.residential) return true;
    }
  }
  return false;
}

// Goal: one service building when happiness is below the floor. The school
// first (it lifts happiness the most per dollar), then a fire station, then
// a police station; one of each.
function moneyService(ctx) {
  const c = ctx.city;
  if (c.happiness >= HAPPINESS_FLOOR) return null;
  for (const type of ['school', 'fire', 'police']) {
    if (c.buildings.some((b) => b.type === type && !b.abandoned)) continue;
    if (!ctx.afford(BUILDINGS[type].cost)) return null;
    const at = serviceSite(ctx, type);
    if (!at) continue;
    return say(ctx, 'place', `built a ${BUILDINGS[type].name.toLowerCase()}. Happy citizens pay their taxes.`, { x: at[0], y: at[1] });
  }
  return null;
}

// A free site for a service building next to a road, among the homes, nearest
// the centre of the residential quarter.
function serviceSite(ctx, type) {
  const spec = BUILDINGS[type];
  const c = ctx.city;
  const sites = [];
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      if (!siteFree(ctx, x, y, spec.w, spec.h)) continue;
      if (!roadAccess(c, x, y, spec.w, spec.h)) continue;
      sites.push([x, y, centreDist(x, y)]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  return placeAt(ctx, type, sites.map(([x, y]) => [x, y]));
}

// Goal: never a park. When the city wants one (the Problems panel says few
// homes are near a park) Moolah says so once a step and moves on.
function moneyNoParks(ctx) {
  const c = ctx.city;
  const wantsPark = (c.services?.parks ?? 1) < 0.2 && c.population > 0;
  if (!wantsPark) return null;
  if (ctx.state.plan.parked === c.month && ctx.state.plan.parkedYear === c.year) return null;
  ctx.state.plan.parked = c.month;
  ctx.state.plan.parkedYear = c.year;
  return { kind: 'skip', text: `${ctx.who}: skipped a park. Statues do not pay rent.` };
}

// Goal order. Shops first, then the utilities the last street asked for.
// Homes come before industry when jobs are plentiful (jobs at least 1.5 x
// the workforce: the warehouses stand empty otherwise) and after industry
// when they are not (Moolah zones homes only when the jobs exist: at least
// 0.6 x the population, see moneyHomes). Then power, a service building
// when happiness is low, and the monthly refusal of a park.
function moneyWorkforceFirst(ctx) {
  const plentiful = ctx.city.jobs >= WORKFORCE_RATIO * ctx.city.population * JOBS_PER_RESIDENT;
  return plentiful ? (moneyHomes(ctx) || moneyIndustry(ctx)) : (moneyIndustry(ctx) || moneyHomes(ctx));
}
const WORKFORCE_RATIO = 1.5;

STYLES.money.goals = [moneyShops, moneyUtilities, moneyWorkforceFirst, moneyPower, moneyHomes, moneyService, moneyNoParks];
