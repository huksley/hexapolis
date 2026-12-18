// The managers' minds (docs/managers-plan.md, docs/managers-contract.md).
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
// power and water. A fifth manager is a new entry in STYLES, not a rewrite.
//
// The rules every manager keeps (see the helpers at the bottom):
//   * never zone a lot that lotProblem() reports as stuck for road, power or
//     water; the missing utility is built first;
//   * never touch a tile the player zoned, roaded, piped or built on (the
//     tiles that changed while no manager was in office), except Boris, who
//     asks before he straightens a crooked road of the player's;
//   * no step may take the funds below zero.
import {
  MAP_W, MAP_H, BUILDINGS, ZONE, ZONE_COST, ROAD_COST, PIPE_COST, BULLDOZE_COST,
  MANAGERS, LANDMARKS, UNLOCKS,
} from './core.js';
import {
  lotProblem, roadAccess, monthlyBudget, lockedReason, hasLandmark, ZONE_IDS,
} from './city.js';

export const MANAGER_STEP_DAYS = 3;

// ---------------------------------------------------------------------------
// State

// The manager in office: `since` is the absolute day (game.totalDays) it was
// appointed, `step` counts its steps (the planner's position in its plan, kept
// across a save), `plan` is a small JSON-friendly record the style uses to
// remember what it is doing (a road being laid, a landmark it saves for).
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

export const MANAGER_UNPAID_MONTHS = 3;

// ---------------------------------------------------------------------------
// The step

// One step of the manager in office. Returns the change
//   { kind: 'road' | 'pipe' | 'zone' | 'place' | 'bulldoze' | 'skip' | 'wait',
//     text, x, y, w?, h?, count? }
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
// the game; nothing is mutated except through the actions.
function makeContext(city, game, state, spec, style) {
  const reserve = style.reserve || 0;
  return {
    city, game, state, spec, style,
    // Money the manager may still spend in this step.
    budget: Math.max(0, city.funds - reserve),
    // The name for the notifications line.
    who: spec.name,
    // Tiles the player owns: zoned, roaded, piped or built while no manager
    // was in office, plus everything the starter town planted.
    owned: playerTiles(city),
    acted: false,
  };
}

// The tiles the player made: every tile that is zoned, roaded, piped or holds
// a building, minus what the managers themselves built. The Game records the
// tiles a manager touched (city.managerTiles), so what is left is the
// player's (and the starter town's, which is treated as the player's).
function playerTiles(city) {
  const n = MAP_W * MAP_H;
  if (!city.managerTiles || city.managerTiles.length !== n) city.managerTiles = new Uint8Array(n);
  const owned = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (city.managerTiles[i]) continue;
    if (city.zone[i] || city.road[i] || city.water[i] || city.footprint[i]) owned[i] = 1;
  }
  return owned;
}

export { STYLES };

// ---------------------------------------------------------------------------
// Styles. Each entry: `goals` in order, and the optional `reserve` the style
// keeps in the bank. The goal functions are defined below.

const STYLES = {
  money: { reserve: 3000, goals: [] },
  beauty: { goals: [] },
  grid: { goals: [] },
  prepper: { goals: [] },
};
