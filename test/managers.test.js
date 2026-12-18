// City managers (docs/managers-plan.md, docs/managers-contract.md,
// docs/managers-sim.md): the engine, Moolah's plan, the game's side (appoint,
// dismiss, cadence, salary, resignation) and saving. Pure Node, no DOM: a
// fake localStorage stands in for the browser's (see save.test.js).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAP_W, MAP_H, TILE, BUILDINGS, TICKS_PER_DAY, EventBus, MANAGERS, MANAGER_IDS, START_FUNDS,
} from '../src/sim/core.js';
import { lotProblem, monthlyBudget, ZONE_IDS } from '../src/sim/city.js';
import { Game } from '../src/sim/game.js';
import { MANAGER_STEP_DAYS, managerStep, managerSalary, noteUnpaidMonth, createManagerState, STYLES } from '../src/sim/managers.js';
import { saveGame, loadGame, clearSave, SAVE_KEY } from '../src/sim/save.js';

const idx = (x, y) => y * MAP_W + x;
const runDays = (game, days) => { for (let d = 0; d < days; d++) game.update(TICKS_PER_DAY * 250); };
const RESERVE = 3000;
const REFUSED = new Set(['park', 'plaza', 'tree', 'promenade', 'pier', ...Object.keys(BUILDINGS).filter((t) => BUILDINGS[t].kind === 'landmark')]);

// What a manager changed during a run: the 'manager' events, split by kind.
function recorder(bus) {
  const out = { changes: [], toasts: [] };
  bus.on('manager', (c) => out.changes.push(c));
  bus.on('toast', (t) => out.toasts.push(t.text));
  return out;
}

// A starter-town game with the funds set and Moolah appointed on day 0.
function moolahGame(funds, seed = 1) {
  const bus = new EventBus();
  const game = new Game({ seed, bus });
  game.city.funds = funds;
  const rec = recorder(bus);
  assert.equal(game.appointManager('moolah'), true);
  return { game, bus, rec };
}

// The snapshot of everything a player could have made: the road and pipe
// grids and the buildings that are not grown zone lots (houses and shops
// grow on the player's lots by themselves; that is not the manager). With
// no manager in office there is no protected set: every tile is the player's.
function playerWork(city) {
  const n = MAP_W * MAP_H;
  const protectedNow = city.managerProtected || new Uint8Array(n).fill(1);
  const out = { road: [], water: [], buildings: [] };
  for (let i = 0; i < n; i++) {
    if (!protectedNow[i]) continue;
    out.road.push(city.road[i]); out.water.push(city.water[i]);
  }
  for (const b of city.buildings) {
    if (b.kind === 'zone') continue;
    out.buildings.push(`${b.type}@${b.x},${b.y}`);
  }
  return JSON.stringify(out);
}

function countTypes(city) {
  const types = {};
  for (const b of city.buildings) types[b.type] = (types[b.type] || 0) + 1;
  return types;
}

function shortOfUtilities(city) {
  return city.power.supply - city.power.demand < 1 || city.waterSupply.supply - city.waterSupply.demand < 1;
}

let store;
beforeEach(() => {
  const map = new Map();
  store = { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
  globalThis.localStorage = store;
});
afterEach(() => { delete globalThis.localStorage; });

// ---------------------------------------------------------------------------
// 1. No manager: nothing is ever built by itself.

test('no manager, 200 days: the player\'s roads, zones and buildings are untouched', () => {
  const game = new Game({ seed: 1 });
  const c = game.city;
  assert.equal(game.manager, null);
  const before = playerWork(c);
  const roads = c.road.reduce((a, b) => a + b, 0);
  const pipes = c.water.reduce((a, b) => a + b, 0);
  const zones = Array.from(c.zone);
  const buildings = c.buildings.map((b) => `${b.type}@${b.x},${b.y}`);
  runDays(game, 200);
  assert.equal(playerWork(c), before, 'the roads, pipes and buildings are unchanged');
  assert.equal(c.road.reduce((a, b) => a + b, 0), roads, 'no road was built');
  assert.equal(c.water.reduce((a, b) => a + b, 0), pipes, 'no pipe was laid');
  // Lots only lose their zone (a house grew on them); none is ever zoned.
  assert.ok(!Array.from(c.zone).some((z, i) => z && !zones[i]), 'no lot was zoned');
  for (const t of buildings) assert.ok(c.buildings.some((b) => `${b.type}@${b.x},${b.y}` === t), `${t} still stands`);
  // The only buildings are the ones that grew on the player's lots.
  for (const b of c.buildings) assert.ok(BUILDINGS[b.type].kind === 'zone' || b.type === 'wind' || b.type === 'watertower', b.type);
});

// ---------------------------------------------------------------------------
// 2. Moolah alone for 200 days.

test('Moolah alone for 200 days: the most jobs, nothing he refuses, funds kept above the reserve', () => {
  const { game, rec } = moolahGame(START_FUNDS + 10000);
  const c = game.city;
  let minFunds = Infinity, belowReserve = [];
  for (let d = 0; d < 200; d++) {
    game.update(TICKS_PER_DAY * 250);
    minFunds = Math.min(minFunds, c.funds);
    if (c.funds < RESERVE && !shortOfUtilities(c)) belowReserve.push([game.totalDays, Math.round(c.funds)]);
  }
  const types = countTypes(c);
  // More jobs than any other count: the city has more jobs than residents,
  // and the buildings that offer them are the largest group of buildings.
  const jobTypes = ['warehouse', 'shop', 'factory', 'office', 'mall', 'refinery'];
  const jobsBuildings = jobTypes.reduce((a, t) => a + (types[t] || 0), 0);
  assert.ok(jobsBuildings > 0, 'Moolah zoned jobs');
  assert.ok(c.jobs > c.population, `jobs ${c.jobs} for ${c.population} residents`);
  for (const t of ['wind', 'watertower', 'school', 'fire', 'police', 'hospital']) {
    assert.ok(jobsBuildings > (types[t] || 0), `jobs buildings (${jobsBuildings}) outnumber ${t} (${types[t] || 0})`);
  }
  for (const type of REFUSED) assert.equal(types[type] || 0, 0, `no ${type}`);
  assert.deepEqual(belowReserve, [], 'funds never fell below the reserve while the city had power and water');
  assert.ok(minFunds >= RESERVE, `lowest funds ${minFunds}`);
  assert.ok(rec.changes.length >= 40, `the manager acted ${rec.changes.length} times`);
});

// ---------------------------------------------------------------------------
// 3. No home is abandoned for want of water or power.

test('no home in Moolah\'s run is abandoned for want of water or power', () => {
  const { game, bus } = moolahGame(START_FUNDS + 10000);
  const c = game.city;
  const abandoned = [];
  bus.on('*', ({ type, payload }) => {
    if (type === 'month') return; // the day's changes come through 'built'/'demolished'
  });
  // growStep's changes are announced by the Game: an 'abandoned' change has
  // no event of its own, so read the buildings every day.
  for (let d = 0; d < 200; d++) {
    game.update(TICKS_PER_DAY * 250);
    for (const b of c.buildings) if (b.abandoned && BUILDINGS[b.type].zone === 'residential') abandoned.push(`${b.type}@${b.x},${b.y} day ${game.totalDays}`);
  }
  assert.deepEqual(abandoned, [], 'nothing was abandoned');
});

// ---------------------------------------------------------------------------
// 4. A player-zoned and player-roaded area is left alone.

test('a player-zoned and player-roaded area is left alone for 100 days', () => {
  const bus = new EventBus();
  const game = new Game({ seed: 1, bus });
  const c = game.city;
  c.funds = START_FUNDS + 10000;
  const s = c.starter;
  // West of the village: a road the player drags, with homes zoned beside it.
  const x0 = s.x - 6, y = s.y + 2;
  assert.equal(game.buildRoadLine(x0, y, s.x - 1, y), true);
  assert.equal(game.layPipeLine(x0, y, s.x - 1, y), true);
  assert.equal(game.zoneRect(x0, y - 1, 5, 1, 'residential'), true);
  assert.equal(game.zoneRect(x0, y + 1, 5, 1, 'commercial'), true);
  const rec = recorder(bus);
  assert.equal(game.appointManager('moolah'), true);
  const prot = c.managerProtected.slice();
  const road0 = c.road.slice(), water0 = c.water.slice(), zone0 = c.zone.slice(), fp0 = c.footprint.slice();
  const types0 = c.buildings.map((b) => `${b.type}@${b.x},${b.y}`);
  runDays(game, 100);
  // The player's pipes, zones and buildings stay; a road may be added only
  // over a tile that held nothing but a pipe (the pipe stays: roadMayCross).
  for (let i = 0; i < MAP_W * MAP_H; i++) {
    if (!prot[i]) continue;
    assert.equal(c.water[i], water0[i], `pipe kept at ${i % MAP_W},${Math.floor(i / MAP_W)}`);
    if (c.road[i] > road0[i]) assert.equal(water0[i], 1, `a road was added only over a pipe tile, at ${i % MAP_W},${Math.floor(i / MAP_W)}`);
    assert.equal(c.road[i] >= road0[i], true, `no road removed at ${i % MAP_W},${Math.floor(i / MAP_W)}`);
    // Zoned lots may grow (the zone is cleared by the building), but a lot
    // is never zoned over with another zone or cleared by the manager.
    if (zone0[i]) assert.ok(c.zone[i] === zone0[i] || c.footprint[i], `lot kept at ${i % MAP_W},${Math.floor(i / MAP_W)}`);
    assert.ok(fp0[i] === 0 || fp0[i] === c.footprint[i], `building kept at ${i % MAP_W},${Math.floor(i / MAP_W)}`);
  }
  for (const t of types0) assert.ok(c.buildings.some((b) => `${b.type}@${b.x},${b.y}` === t), `${t} still stands`);
  // And the manager did build elsewhere in the meantime.
  assert.ok(rec.changes.some((ch) => ch.kind === 'zone' || ch.kind === 'road'));
});

// ---------------------------------------------------------------------------
// 5. The salary, the resignation, appoint and dismiss.

test('the salary is in the budget; three unpaid months and the manager resigns with a toast', () => {
  const { game, bus, rec } = moolahGame(500);
  const c = game.city;
  const report = monthlyBudget(c);
  assert.equal(report.managerSalary, MANAGERS.find((m) => m.id === 'moolah').salary);
  assert.equal(report.expenses, report.upkeep + report.loanPayment + report.managerSalary);
  assert.equal(report.net, report.taxes - report.expenses);
  // Kept below zero: the funds stay negative through the month rollovers.
  let resigned = null;
  bus.on('manager', (ch) => { if (ch.kind === 'resign') resigned = ch; });
  // The month ends when game.tick hits a multiple of TICKS_PER_MONTH: keep
  // the funds far below zero on that day, whatever the day's growth brings.
  let rollovers = 0;
  while (rollovers < 3 && c.manager) {
    const target = (Math.floor(game.tick / (TICKS_PER_DAY * 30)) + 1) * TICKS_PER_DAY * 30;
    while (game.tick < target - TICKS_PER_DAY) game.update(250);
    c.funds = -5000;
    while (game.tick < target) game.update(250);
    rollovers++;
    if (c.manager) assert.equal(c.manager.unpaid, rollovers, `unpaid months after rollover ${rollovers}`);
  }
  assert.equal(rollovers, 3);
  assert.ok(c.funds < 0, 'the funds are still below zero');
  assert.equal(c.manager, null, 'the office is empty');
  assert.ok(resigned && /resigns/.test(resigned.text), 'a manager event says so');
  assert.ok(rec.toasts.some((t) => /resigns/.test(t)), 'a toast says so');
  assert.ok(c.buildings.length > 0, 'nothing was demolished');
});

test('appoint and dismiss return the right values and charge the fee once; a second manager replaces the first', () => {
  const bus = new EventBus();
  const game = new Game({ seed: 1, bus });
  const c = game.city;
  const rec = recorder(bus);
  const fee = (id) => MANAGERS.find((m) => m.id === id).fee;
  const funds0 = c.funds;
  assert.equal(game.dismissManager(), false, 'nothing to dismiss');
  assert.equal(game.appointManager('nobody'), false, 'unknown id');
  assert.ok(rec.toasts.some((t) => /no such manager/.test(t)));
  assert.equal(c.funds, funds0, 'no fee was charged');
  assert.equal(game.appointManager('moolah'), true);
  assert.equal(c.funds, funds0 - fee('moolah'), 'the fee was charged once');
  assert.equal(game.manager.id, 'moolah');
  assert.equal(game.appointManager('moolah'), false, 'already in office');
  assert.equal(c.funds, funds0 - fee('moolah'), 'and not charged again');
  // Pat's fee is nothing: the second appointment replaces Moolah.
  assert.equal(game.appointManager('prepper'), true);
  assert.equal(game.manager.id, 'prepper');
  assert.equal(c.funds, funds0 - fee('moolah') - fee('prepper'));
  assert.equal(game.dismissManager(), true);
  assert.equal(game.manager, null);
  assert.equal(game.dismissManager(), false);
  // Not affordable: refused with a toast, nothing charged.
  c.funds = 10;
  const before = c.funds;
  assert.equal(game.appointManager('moolah'), false);
  assert.equal(c.funds, before);
  assert.ok(rec.toasts.some((t) => /Not enough funds/.test(t)));
});

// ---------------------------------------------------------------------------
// 6. Saving.

test('save and reload keep the manager, its step and its plan; a save without one loads with none', () => {
  const { game } = moolahGame(START_FUNDS + 10000);
  const c = game.city;
  runDays(game, 20);
  assert.ok(c.manager.step >= 5, 'the manager has taken steps');
  assert.ok(saveGame(game), 'saved');
  const loaded = loadGame(new EventBus());
  assert.ok(loaded.manager, 'the manager is back');
  assert.equal(loaded.manager.id, 'moolah');
  assert.equal(loaded.manager.step, c.manager.step);
  assert.deepEqual(loaded.manager.plan, c.manager.plan);
  assert.equal(loaded.manager.since, c.manager.since);
  assert.equal(loaded.manager.unpaid, 0);
  // The protected tiles travelled too: the player's work is still protected.
  assert.equal(loaded.city.managerProtected[idx(c.starter.x, c.starter.y + 2)], 1);
  // The manager goes on stepping on the right days after the load.
  const steps = [];
  loaded.bus.on('manager', (ch) => steps.push(loaded.totalDays));
  runDays(loaded, 9);
  assert.ok(steps.length >= 2, `steps after the load: ${steps}`);
  for (const d of steps) assert.equal((d - loaded.manager.since) % MANAGER_STEP_DAYS, 0, `step on day ${d}`);
  // A save from before managers: no manager.
  const doc = JSON.parse(store.getItem(SAVE_KEY));
  delete doc.city.manager;
  store.setItem(SAVE_KEY, JSON.stringify(doc));
  const old = loadGame(new EventBus());
  assert.equal(old.manager, null);
  assert.equal(monthlyBudget(old.city).managerSalary, 0);
  clearSave();
});

// ---------------------------------------------------------------------------
// 7. The cadence.

test('a manager acts on days that are multiples of 3 from the appointment and not in between', () => {
  const bus = new EventBus();
  const game = new Game({ seed: 1, bus });
  game.city.funds = START_FUNDS + 10000;
  runDays(game, 4); // appointed on day 4, not on day 0
  assert.equal(game.appointManager('moolah'), true);
  assert.equal(game.manager.since, 4);
  const days = [];
  bus.on('manager', (ch) => { if (ch.kind !== 'resign' && ch.kind !== 'dismiss') days.push(game.totalDays); });
  runDays(game, 30);
  assert.ok(days.length >= 8, `steps: ${days.length}`);
  for (const d of days) assert.equal((d - 4) % MANAGER_STEP_DAYS, 0, `a step on day ${d}`);
  assert.deepEqual([...new Set(days)], days, 'at most one step a day');
  // The day after the appointment and the one after that are not step days;
  // the third day is.
  assert.ok(!days.includes(5) && !days.includes(6), 'no step on days 5 and 6');
  assert.ok(days.includes(7), 'a step on day 7 (since + 3)');
  // The step counter follows the cadence.
  assert.equal(game.manager.step, days.length);
});

// ---------------------------------------------------------------------------
// 8. The unbuilt styles wait and build nothing.

// The styles whose plan is not built yet. Each one leaves this list when
// its plan lands (its own test file then pins what it builds).
const UNBUILT_STYLES = ['blossom', 'boris', 'prepper'];

test('the unbuilt styles return a wait change and build nothing', () => {
  for (const id of UNBUILT_STYLES) {
    const bus = new EventBus();
    const game = new Game({ seed: 1, bus });
    const c = game.city;
    c.funds = START_FUNDS + 10000;
    assert.equal(game.appointManager(id), true, id);
    const before = JSON.stringify([Array.from(c.road), Array.from(c.water)]);
    const before2 = Array.from(c.zone);
    const fundsBefore = c.funds;
    const changes = [];
    bus.on('manager', (ch) => changes.push(ch));
    runDays(game, 12);
    assert.ok(changes.length >= 3, `${id} spoke ${changes.length} times`);
    for (const ch of changes) {
      assert.equal(ch.kind, 'wait');
      assert.match(ch.text, /^(\w+): still drawing up plans\.$/);
    }
    assert.equal(JSON.stringify([Array.from(c.road), Array.from(c.water)]), before, 'no road or pipe was laid');
    // Nothing was zoned by the manager: no step reported a zone, and a
    // tile is zoned now only if it was zoned before (a ruin that is razed
    // re-zones its lot, which is the sim's doing, not the manager's).
    assert.ok(!changes.some((ch) => ch.kind === 'zone'));
    assert.ok(!Array.from(c.zone).some((z, i) => z && !before2[i] && !c.managerTiles[i]), 'no lot was zoned');
    assert.equal(c.funds, fundsBefore, 'nothing was spent');
  }
  // managerStep itself, on a hand-made state.
  const game = new Game({ seed: 1 });
  const id = UNBUILT_STYLES[0];
  const state = createManagerState(id, 0);
  const ch = managerStep(game.city, game, state);
  if (id) {
    assert.equal(ch.kind, 'wait');
    assert.match(ch.text, /^\w+: still drawing up plans\.$/);
    assert.equal(state.step, 1);
  }
});

// ---------------------------------------------------------------------------
// The engine's rules, checked directly.

test('a goal never zones a lot that lotProblem reports as stuck for road, power or water', () => {
  const { game, bus } = moolahGame(START_FUNDS + 10000);
  const c = game.city;
  let zoned = 0;
  // Right after a zoning step, every empty lot on the manager's own tiles
  // must be able to grow: road, power and water in reach (demand is the one
  // thing a manager cannot give a lot; and lots zoned by an earlier step may
  // since have lost spare power to newer buildings, which moneyPower fixes).
  bus.on('manager', (ch) => {
    if (ch.kind !== 'zone') return;
    zoned++;
    const x = ch.x, y = ch.y;
    const p = lotProblem(c, x, y);
    assert.ok(p === null || p === 'demand', `the lot zoned at ${x},${y} is stuck for ${p} on day ${game.totalDays} (${ch.text})`);
  });
  runDays(game, 200);
  assert.ok(zoned > 5, `lots were zoned in ${zoned} steps`);
});

test('managerSalary and noteUnpaidMonth follow the state', () => {
  assert.equal(managerSalary({}), 0);
  assert.equal(managerSalary({ manager: { id: 'boris' } }), 40);
  assert.equal(noteUnpaidMonth({ funds: -5, manager: { unpaid: 2 } }), true);
  assert.equal(noteUnpaidMonth({ funds: -5, manager: { unpaid: 1 } }), false);
  assert.equal(noteUnpaidMonth({ funds: 1, manager: { unpaid: 2 } }), false);
  const m = { unpaid: 2 };
  noteUnpaidMonth({ funds: 10, manager: m });
  assert.equal(m.unpaid, 0, 'a paid month resets the count');
  assert.equal(noteUnpaidMonth({ funds: -1 }), false);
  assert.deepEqual([...MANAGER_IDS], ['moolah', 'blossom', 'boris', 'prepper']);
  for (const id of MANAGER_IDS) assert.ok(STYLES[MANAGERS.find((m) => m.id === id).style], `${id} has a style`);
});
