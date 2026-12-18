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
  MAP_W, MAP_H, BUILDINGS, ZONE, ZONE_COST, ROAD_COST, PIPE_COST,
  MANAGERS,
} from './core.js';
import { roadAccess, ZONE_IDS } from './city.js';
import {
  protectedTiles, roadMayCross, free, lotReady, zoneTiles, roadLine, lineBetween, pipeLine,
  pipeAlong, nearestLivePipe, placeAt, siteFree, say, readyTiles, centreDist, buildingAt,
  ownEmptyLot, runEnd, newStreet, utilitySite, serviceSite,
} from './managers-kit.js';
import { moneyGoals } from './manager-moolah.js';
import { beautyGoals } from './manager-blossom.js';
import { gridGoals } from './manager-boris.js';
import { prepperGoals } from './manager-pat.js';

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



// The zone id for a ZONE name or id.
const zoneNum = (z) => (typeof z === 'number' ? z : ZONE_IDS[z]);









// The unbuilt styles: one goal that waits, so the game and the HUD can be
// built and tested now. The second bee replaces these with real plans.
function waiting() {
  return (ctx) => ({ kind: 'wait', text: `${ctx.who}: still drawing up plans.` });
}

// ---------------------------------------------------------------------------
// Styles. Each entry: `goals` in order, and the optional `reserve` the style
// keeps in the bank. The goal functions are defined below.

const STYLES = {
  money: { reserve: 3000, goals: moneyGoals },
  beauty: { goals: beautyGoals },
  grid: { goals: gridGoals },
  prepper: { goals: prepperGoals },
};

// ---------------------------------------------------------------------------
