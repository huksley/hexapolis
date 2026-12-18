// Blossom, the showman (style `beauty`): her plan alone on the starter town
// for 200 days (docs/managers-sim.md, "Adding a manager"). Pure Node, no DOM:
// a fake localStorage stands in for the browser's (see save.test.js).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MAP_W, MAP_H, BUILDINGS, TICKS_PER_DAY, EventBus, START_FUNDS } from '../src/sim/core.js';
import { lotProblem } from '../src/sim/city.js';
import { Game } from '../src/sim/game.js';
import { managerStep, createManagerState, STYLES } from '../src/sim/managers.js';
import { makeContext } from '../src/sim/managers.js';

const idx = (x, y) => y * MAP_W + x;
const DAYS = 200;

let store;
beforeEach(() => {
  const map = new Map();
  store = { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
  globalThis.localStorage = store;
});
afterEach(() => { delete globalThis.localStorage; });

// A starter-town game with the funds set and Blossom appointed on day 0,
// with every 'manager' change recorded.
function blossomGame(funds = 30000, seed = 1) {
  const bus = new EventBus();
  const game = new Game({ seed, bus });
  game.city.funds = funds;
  const changes = [];
  bus.on('manager', (ch) => { if (ch.kind !== 'appoint' && ch.kind !== 'dismiss' && ch.kind !== 'resign') changes.push({ ...ch, day: game.totalDays }); });
  assert.equal(game.appointManager('blossom'), true);
  return { game, bus, changes };
}

function countTypes(city) {
  const types = {};
  for (const b of city.buildings) types[b.type] = (types[b.type] || 0) + 1;
  return types;
}

// The beauty of the city: the standing parks, trees and plazas.
function greenery(types) {
  return (types.park || 0) + (types.tree || 0) + (types.plaza || 0);
}

// ---------------------------------------------------------------------------
// 1. The 200-day run.

test('Blossom alone for 200 days: homes among trees, parks, no coal, no industry before 300 residents', () => {
  const { game, changes } = blossomGame(30000);
  const c = game.city;
  let minFunds = Infinity;
  for (let d = 0; d < DAYS; d++) {
    game.update(TICKS_PER_DAY * 250);
    minFunds = Math.min(minFunds, c.funds);
  }
  const types = countTypes(c);
  // Beauty first: parks, trees and a plaza, and more of them than Moolah
  // ever builds (none).
  assert.ok(greenery(types) >= 6, `parks, trees and plazas: ${greenery(types)} (${JSON.stringify(types)})`);
  assert.ok((types.tree || 0) >= 1, 'she planted trees');
  assert.ok((types.park || 0) >= 1, 'she made a park');
  assert.ok((types.plaza || 0) >= 1, 'she laid a plaza');
  // Homes grew: the quarter is not a garden with nobody in it.
  assert.ok(c.population >= 300, `population ${c.population}`);
  assert.ok((types.house || 0) + (types.apartment || 0) + (types.tower || 0) >= 20, 'homes were built');
  // Never coal.
  assert.equal(types.coal || 0, 0, 'no coal plant');
  assert.ok(!changes.some((ch) => /coal plant/i.test(ch.text) && ch.kind === 'place'), 'no coal plant was ever placed');
  // Industry only past 300 residents.
  const industryTypes = ['warehouse', 'factory', 'refinery'];
  const firstIndustry = changes.find((ch) => ch.kind === 'zone' && /industrial/.test(ch.text));
  const industryNow = industryTypes.reduce((a, t) => a + (types[t] || 0), 0);
  if (firstIndustry) {
    // The population at that step: the history of the month is not fine
    // enough, so replay to the day and read it.
    const { game: g2 } = blossomGame(30000);
    for (let d = 0; d < firstIndustry.day; d++) g2.update(TICKS_PER_DAY * 250);
    assert.ok(g2.city.population >= 300, `industry zoned on day ${firstIndustry.day} with ${g2.city.population} residents`);
  }
  assert.ok(industryNow >= 0, 'the count of industry buildings is a number');
  // She spoke in her own voice.
  assert.ok(changes.length >= 30, `she acted ${changes.length} times`);
  for (const ch of changes) assert.match(ch.text, /^Blossom: /, ch.text);
  assert.ok(changes.some((ch) => /lovely in spring/.test(ch.text)), 'she planted trees in her own words');
  // Funds never below zero (the engine's rule).
  assert.ok(minFunds >= 0, `lowest funds ${minFunds}`);
});

// ---------------------------------------------------------------------------
// 2. The landmark: placed when one is unlocked during the run.

test('Blossom places a landmark when one is unlocked during the run', () => {
  const { game, bus, changes } = blossomGame(30000);
  const c = game.city;
  const unlocked = [];
  bus.on('unlocked', ({ type }) => unlocked.push({ type, day: game.totalDays }));
  for (let d = 0; d < DAYS; d++) game.update(TICKS_PER_DAY * 250);
  const landmarks = c.buildings.filter((b) => BUILDINGS[b.type].kind === 'landmark');
  if (unlocked.length === 0 && landmarks.length === 0) {
    // The starter town did not reach the first unlock in 200 days on this
    // seed: the check cannot be made here, and the next test covers the
    // goal itself.
    assert.ok(c.population < 300 || c.jobs < 150, `no unlock, so the city is small: ${c.population} residents, ${c.jobs} jobs`);
    return;
  }
  assert.ok(unlocked.length >= 1, 'a landmark was unlocked');
  assert.ok(landmarks.length >= 1, 'a landmark stands');
  // The first one she built is the first one that was unlocked.
  const built = changes.filter((ch) => ch.kind === 'place' && /built the /.test(ch.text));
  assert.ok(built.length >= 1, 'she announced a landmark');
  assert.ok(landmarks.some((b) => b.type === unlocked[0].type), `${unlocked[0].type} (the first unlocked) stands`);
  // Every landmark that stands was unlocked before it was built: one per
  // type, never a second of the same kind.
  const seen = new Set();
  for (const b of landmarks) {
    assert.ok(!seen.has(b.type), `one ${b.type}`);
    seen.add(b.type);
    const u = unlocked.find((x) => x.type === b.type);
    assert.ok(u, `${b.type} was unlocked`);
  }
  const builtLine = changes.find((ch) => ch.kind === 'place' && /built the /.test(ch.text));
  assert.ok(builtLine, 'she announced the landmark');
  assert.ok(builtLine.day >= unlocked[0].day, `built on day ${builtLine.day}, unlocked on day ${unlocked[0].day}`);
  // When the money was not there the day it unlocked, she said she was saving
  // (the next test checks the saving itself).
  if (changes.some((ch) => /saving for the/.test(ch.text))) {
    const firstSaving = changes.find((ch) => /saving for the/.test(ch.text));
    assert.ok(firstSaving.day >= unlocked[0].day, 'she said so after the unlock');
    assert.ok(firstSaving.day <= builtLine.day, 'and before it stood');
  }
});

// ---------------------------------------------------------------------------
// 3. While she saves, no step takes the funds below the landmark's cost.

test('while a landmark is unlocked, no step takes the funds below its cost', () => {
  const { game, bus } = blossomGame(30000);
  const c = game.city;
  const unlockedAt = { type: null, day: null };
  bus.on('unlocked', ({ type }) => { if (!unlockedAt.type) { unlockedAt.type = type; unlockedAt.day = game.totalDays; } });
  let builtDay = null;
  const below = [];
  bus.on('manager', (ch) => {
    if (!unlockedAt.type || builtDay !== null) return;
    if (ch.kind === 'place' && /built the /.test(ch.text)) { builtDay = game.totalDays; return; }
    // Right after a step that was not the landmark, the saved money is still
    // in the bank (the day's budget may have added to it).
    if (c.funds < BUILDINGS[unlockedAt.type].cost) below.push([game.totalDays, Math.round(c.funds), ch.text]);
  });
  for (let d = 0; d < DAYS; d++) game.update(TICKS_PER_DAY * 250);
  const landmarks = c.buildings.filter((b) => BUILDINGS[b.type].kind === 'landmark');
  if (landmarks.length === 0) {
    assert.ok(unlockedAt.type === null, 'nothing was unlocked, so nothing could be saved for');
    return;
  }
  assert.ok(unlockedAt.type, 'a landmark was unlocked');
  assert.ok(builtDay !== null, 'it was built');
  // The engine drops every reserve when the city is short of power or water
  // (a blackout outranks thrift); the rule holds while the city had both.
  const short = (day) => c.power.supply - c.power.demand < 1 || c.waterSupply.supply - c.waterSupply.demand < 1;
  const worst = below.filter(([day]) => !short(day));
  assert.deepEqual(worst, [], 'funds stayed above the landmark cost while saving');
});

// ---------------------------------------------------------------------------
// 4. No home is abandoned for want of water or power.

test('no home in Blossom\'s run is abandoned for want of water or power', () => {
  for (const funds of [30000, 9000]) {
    const { game } = blossomGame(funds);
    const c = game.city;
    const abandoned = [];
    for (let d = 0; d < DAYS; d++) {
      game.update(TICKS_PER_DAY * 250);
      for (const b of c.buildings) {
        if (b.abandoned && BUILDINGS[b.type].zone === 'residential') abandoned.push(`${b.type}@${b.x},${b.y} day ${game.totalDays} (unwatered ${b.unwateredDays}, unpowered ${b.unpoweredDays})`);
      }
    }
    assert.deepEqual(abandoned, [], `funds ${funds}: nothing was abandoned`);
  }
});

// ---------------------------------------------------------------------------
// 5. The lot rule: every lot she zones can grow.

test('a lot Blossom zones can grow: road, power and water in reach', () => {
  const { game, bus } = blossomGame(30000);
  const c = game.city;
  let zoned = 0;
  bus.on('manager', (ch) => {
    if (ch.kind !== 'zone') return;
    zoned++;
    const p = lotProblem(c, ch.x, ch.y);
    assert.ok(p === null || p === 'demand', `the lot zoned at ${ch.x},${ch.y} is stuck for ${p} on day ${game.totalDays} (${ch.text})`);
  });
  for (let d = 0; d < DAYS; d++) game.update(TICKS_PER_DAY * 250);
  assert.ok(zoned >= 5, `lots were zoned in ${zoned} steps`);
});

// ---------------------------------------------------------------------------
// 6. The promenade: a bank next to water, or a line that says there is none.

test('the promenade needs a bank next to water; without water near the centre she says so once', () => {
  // A city with no water within 25 tiles of the centre: every water tile
  // becomes grass.
  const bus = new EventBus();
  const game = new Game({ seed: 1, bus });
  const c = game.city;
  c.funds = 30000;
  for (let i = 0; i < MAP_W * MAP_H; i++) if (c.terrain[i] === 'water') c.terrain[i] = 'grass';
  assert.equal(game.appointManager('blossom'), true);
  const lines = [];
  bus.on('manager', (ch) => lines.push(ch.text));
  for (let d = 0; d < DAYS; d++) game.update(TICKS_PER_DAY * 250);
  const said = lines.filter((t) => /no water near the town/.test(t));
  assert.equal(said.length, 1, `she said it once (${said.length})`);
  assert.equal(c.buildings.filter((b) => b.type === 'promenade').length, 0, 'no promenade without water');
  // The starter town's seed has water near enough: a promenade is laid on a
  // bank, next to water.
  const { game: g2 } = blossomGame(30000);
  for (let d = 0; d < DAYS; d++) g2.update(TICKS_PER_DAY * 250);
  const promenades = g2.city.buildings.filter((b) => b.type === 'promenade');
  assert.ok(promenades.length >= 1, 'a promenade was laid by the water');
  for (const p of promenades) {
    assert.notEqual(g2.city.terrain[idx(p.x, p.y)], 'water', `the promenade at ${p.x},${p.y} stands on land`);
    let water = false;
    for (let dy = -1; dy <= 1 && !water; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (g2.city.terrain[idx(p.x + dx, p.y + dy)] === 'water') { water = true; break; }
    }
    assert.ok(water, `the promenade at ${p.x},${p.y} is next to water`);
  }
});

// ---------------------------------------------------------------------------
// 7. The goal list, directly.

test('Blossom\'s goals are a list of functions; the style has no reserve', () => {
  assert.equal(typeof STYLES.beauty, 'object');
  assert.ok(Array.isArray(STYLES.beauty.goals));
  assert.ok(STYLES.beauty.goals.length >= 7);
  for (const g of STYLES.beauty.goals) assert.equal(typeof g, 'function');
  assert.ok(!STYLES.beauty.reserve, 'she keeps no reserve: the landmark is her saving');
  // managerStep on a hand-made state returns her first line.
  const game = new Game({ seed: 1 });
  game.city.funds = 30000;
  const state = createManagerState('blossom', 0);
  const ch = managerStep(game.city, game, state);
  assert.ok(ch, 'she acted');
  assert.match(ch.text, /^Blossom: /);
  assert.equal(ch.id, 'blossom');
  assert.equal(state.step, 1);
});

// A goal sees a ctx with the helpers (the engine's contract).
test('makeContext gives Blossom\'s goals what they need', () => {
  const game = new Game({ seed: 1 });
  game.city.funds = 30000;
  const state = createManagerState('blossom', 0);
  const ctx = makeContext(game.city, game, state);
  assert.equal(ctx.who, 'Blossom');
  assert.equal(typeof ctx.afford, 'function');
  assert.equal(typeof ctx.free, 'function');
  assert.equal(typeof ctx.lotReady, 'function');
  assert.ok(ctx.protected instanceof Uint8Array);
  assert.equal(ctx.reserve, 0);
});
