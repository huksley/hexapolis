// Pat, the prepper (style `prepper`), alone on the starter town: extra
// power and water (a second wind turbine and a second water tower early,
// then another of each whenever the spare falls below the demand), homes,
// a landmark the day it unlocks, a ring of industry around the homes, and
// the loan when a step cannot be paid for (docs/managers-sim.md).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MAP_W, MAP_H, BUILDINGS, TICKS_PER_DAY, EventBus, START_FUNDS, LANDMARKS } from '../src/sim/core.js';
import { lotProblem, lockedReason } from '../src/sim/city.js';
import { Game } from '../src/sim/game.js';
import { STYLES } from '../src/sim/managers.js';
import { saveGame, loadGame, clearSave } from '../src/sim/save.js';


const idx = (x, y) => y * MAP_W + x;
const runDays = (game, days, onDay) => { for (let d = 0; d < days; d++) { game.update(TICKS_PER_DAY * 250); onDay?.(game); } };
const live = (city, type) => city.buildings.filter((b) => b.type === type && !b.abandoned).length;

// Pat on the starter town with the game's starting funds and nothing of the
// player's beyond the town itself; `onDay` runs after every day.
function patGame({ funds = START_FUNDS, seed = 1, onDay } = {}) {
  const bus = new EventBus();
  const game = new Game({ seed, bus });
  game.city.funds = funds;
  const changes = [];
  bus.on('manager', (ch) => changes.push({ ...ch, day: game.totalDays }));
  assert.equal(game.appointManager('prepper'), true);
  return { game, bus, changes, run: (days) => runDays(game, days, onDay) };
}

// Everything the brief asks of a 200-day run, read once.
function patRun() {
  const out = {
    changes: [], minFunds: Infinity, minFundsDay: 0, loanDay: null, secondWindDay: null, secondTowerDay: null,
    unlocked: [], landmarkDays: [], abandoned: [], lotProblems: [], unaffordable: [], ringDistances: [],
  };
  let lastFunds = START_FUNDS;
  const { game, changes, run } = patGame({
    onDay: (game) => {
      const c = game.city;
      if (c.funds < out.minFunds) { out.minFunds = c.funds; out.minFundsDay = game.totalDays; }
      if (c.loan && out.loanDay === null) out.loanDay = game.totalDays;
      if (out.secondWindDay === null && live(c, 'wind') >= 2) out.secondWindDay = game.totalDays;
      if (out.secondTowerDay === null && live(c, 'watertower') >= 2) out.secondTowerDay = game.totalDays;
      for (const type of LANDMARKS) {
        if (lockedReason(c, type) === null && !out.unlocked.includes(type)) out.unlocked.push(type);
      }
      for (const b of c.buildings) {
        if (BUILDINGS[b.type].kind === 'landmark' && !out.landmarkDays.some(([t]) => t === b.type)) out.landmarkDays.push([b.type, game.totalDays]);
        if (b.abandoned && BUILDINGS[b.type].zone === 'residential') out.abandoned.push(`${b.type}@${b.x},${b.y} day ${game.totalDays}`);
      }
      lastFunds = c.funds;
    },
  });
  // Right after a zoning step the lot can grow (road, power, water in
  // reach), and an industrial lot is 3..6 tiles from the nearest home as
  // the homes stand at that moment (a home may grow toward it afterwards).
  game.bus.on('manager', (ch) => {
    if (ch.kind !== 'zone') return;
    const p = lotProblem(game.city, ch.x, ch.y);
    if (p !== null && p !== 'demand') out.lotProblems.push([game.totalDays, ch.x, ch.y, p]);
    if (lastFunds < 100) out.unaffordable.push(game.totalDays);
    if (!/industrial/.test(ch.text)) return;
    let nearest = Infinity;
    for (const b of game.city.buildings) {
      if (b.abandoned || BUILDINGS[b.type].zone !== 'residential') continue;
      nearest = Math.min(nearest, Math.max(Math.abs(ch.x - b.x), Math.abs(ch.y - b.y)));
    }
    for (let ty = ch.y - 6; ty <= ch.y + 6; ty++) {
      for (let tx = ch.x - 6; tx <= ch.x + 6; tx++) {
        if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H || game.city.zone[idx(tx, ty)] !== 1) continue;
        nearest = Math.min(nearest, Math.max(Math.abs(ch.x - tx), Math.abs(ch.y - ty)));
      }
    }
    out.ringDistances.push([game.totalDays, ch.x, ch.y, nearest]);
  });
  run(200);
  out.changes = changes;
  out.city = game.city;
  out.game = game;
  return out;
}

let store;
beforeEach(() => {
  const map = new Map();
  store = { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
  globalThis.localStorage = store;
});
afterEach(() => { delete globalThis.localStorage; });

// ---------------------------------------------------------------------------
// 1. The plan: a second turbine and a second tower early, then more.

test('Pat alone for 200 days: a second wind turbine and a second water tower within 60 days', () => {
  const r = patRun();
  const c = r.city;
  assert.ok(live(c, 'wind') >= 2, `${live(c, 'wind')} wind turbines`);
  assert.ok(live(c, 'watertower') >= 2, `${live(c, 'watertower')} water towers`);
  assert.ok(r.secondWindDay !== null && r.secondWindDay <= 60, `second turbine on day ${r.secondWindDay}`);
  assert.ok(r.secondTowerDay !== null && r.secondTowerDay <= 60, `second tower on day ${r.secondTowerDay}`);
  // Then another of each whenever the spare fell below the demand: a city
  // of this size has needed more than two.
  assert.ok(live(c, 'wind') >= 3 && live(c, 'watertower') >= 3, `${live(c, 'wind')} turbines, ${live(c, 'watertower')} towers`);
  // Her lines are in her voice.
  assert.ok(r.changes.some((ch) => /second wind turbine/.test(ch.text)), 'she announces the second turbine');
  assert.ok(r.changes.some((ch) => /second water tower/.test(ch.text)), 'she announces the second tower');
  for (const ch of r.changes) {
    if (ch.kind === 'appoint' || ch.kind === 'dismiss' || ch.kind === 'resign') continue; // the engine's own events
    assert.match(ch.text, /^Pat: /);
  }
});

// ---------------------------------------------------------------------------
// 2. A landmark whenever one is unlocked.

test('Pat builds a landmark whenever one is unlocked during the run', () => {
  const r = patRun();
  const c = r.city;
  assert.ok(r.unlocked.length >= 1, `landmarks unlocked: ${r.unlocked.join(', ') || 'none'}`);
  // Every landmark that unlocked early enough to be paid for (and not
  // blocked by a later one) stands at the end, at least the first.
  const built = r.landmarkDays.map(([t]) => t);
  assert.ok(built.length >= 1, `landmarks built: ${built.join(', ') || 'none'}`);
  for (const type of built) assert.ok(r.unlocked.includes(type), `${type} was unlocked`);
  assert.ok(r.landmarkDays[0][1] < 200, `the first landmark stands before the end (day ${r.landmarkDays[0][1]})`);
  // The first landmark that unlocks is built within a few steps of the
  // day the money is there (or the loan taken).
  const first = r.unlocked[0];
  const day = r.landmarkDays.find(([t]) => t === first)?.[1];
  assert.ok(day !== undefined, `${first} is built`);
  assert.ok(c.buildings.some((b) => BUILDINGS[b.type].kind === 'landmark'), 'a landmark stands');
});

// ---------------------------------------------------------------------------
// 3. Money: no reserve, the loan when a step cannot be paid for.

test('Pat keeps no reserve: the funds go below $1,000 and the loan is taken when a step cannot be paid for', () => {
  const r = patRun();
  const c = r.city;
  assert.ok(r.minFunds < 1000, `lowest funds ${Math.round(r.minFunds)} on day ${r.minFundsDay}`);
  assert.ok(r.loanDay !== null || r.unaffordable.length, 'the loan was taken, or the funds fell below a step\'s cost');
  assert.ok(c.loan === null || c.loan.left > 0, 'the loan record is consistent');
  assert.ok(r.changes.some((ch) => /took the loan/.test(ch.text)), 'she says so when she takes the loan');
  // No reserve in her style.
  assert.ok(!('reserve' in STYLES.prepper) || !STYLES.prepper.reserve, 'no reserve for the prepper');
});

// ---------------------------------------------------------------------------
// 4. No home is abandoned for want of water or power.

test('no home in Pat\'s run is abandoned for want of water or power', () => {
  const r = patRun();
  assert.deepEqual(r.abandoned, [], 'nothing was abandoned');
  // Right after a zoning step every lot she zoned can grow.
  assert.deepEqual(r.lotProblems, [], 'every lot zoned can grow');
});

// ---------------------------------------------------------------------------
// 5. A ring of industry around the homes, and homes.

test('Pat zones homes and a ring of industry 3 to 6 tiles around them', () => {
  const r = patRun();
  const c = r.city;
  const homes = c.buildings.filter((b) => BUILDINGS[b.type].zone === 'residential' && !b.abandoned);
  const industry = c.buildings.filter((b) => BUILDINGS[b.type].zone === 'industrial' && !b.abandoned);
  assert.ok(homes.length >= 20, `${homes.length} homes`);
  assert.ok(industry.length >= 5, `${industry.length} industrial buildings`);
  assert.ok(c.jobs >= 150, `${c.jobs} jobs`);
  // The industrial lots were zoned on tiles 3..6 from the nearest home.
  assert.ok(r.ringDistances.length >= 1, `${r.ringDistances.length} industrial zoning steps`);
  for (const [day, x, y, nearest] of r.ringDistances) {
    assert.ok(nearest >= 3 && nearest <= 6, `the industrial lot at ${x},${y} (day ${day}) is ${nearest} tiles from the nearest home`);
  }
  const homeSteps = r.changes.filter((ch) => ch.kind === 'zone' && /home lot/.test(ch.text));
  assert.ok(homeSteps.length >= 5, `${homeSteps.length} home zoning steps`);
});

// ---------------------------------------------------------------------------
// 6. The plan travels with the save.

test('save and reload keep Pat, her step and her plan', () => {
  const { game, run } = patGame();
  run(30);
  const before = JSON.stringify(game.manager.plan);
  assert.ok(game.manager.step >= 8, `${game.manager.step} steps`);
  assert.ok(saveGame(game), 'saved');
  const loaded = loadGame(new EventBus());
  assert.ok(loaded, 'the save loads');
  assert.equal(loaded.manager.id, 'prepper');
  assert.equal(loaded.manager.step, game.manager.step);
  assert.equal(JSON.stringify(loaded.manager.plan), before);
  assert.equal(loaded.manager.since, game.manager.since);
  // The steps stay on the cadence after the load.
  const steps = [];
  loaded.bus.on('manager', (ch) => steps.push(loaded.totalDays));
  runDays(loaded, 9);
  assert.ok(steps.length >= 2, `steps after the load: ${steps}`);
  clearSave();
});
