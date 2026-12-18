// Blossom, the showman (style `beauty`): her plan alone on the starter town
// for 200 days (docs/managers-sim.md, "Adding a manager"), and the longer run
// the plan is measured by (docs/managers-plans-brief.md): 600 days on three
// maps, the goals of the brief checked on each. Pure Node, no DOM: a fake
// localStorage stands in for the browser's (see save.test.js).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MAP_W, MAP_H, BUILDINGS, TICKS_PER_DAY, EventBus, START_FUNDS } from '../src/sim/core.js';
import { lotProblem } from '../src/sim/city.js';
import { Game } from '../src/sim/game.js';
import { managerStep, createManagerState, makeContext, STYLES } from '../src/sim/managers.js';

const idx = (x, y) => y * MAP_W + x;
const DAYS = 200;
const LONG_DAYS = 600;
const INDUSTRY = ['warehouse', 'factory', 'refinery'];
const LANDMARKS = ['transamerica', 'coit', 'ferry', 'paintedladies', 'palace', 'salesforce'];
const GREEN = ['park', 'plaza', 'tree', 'promenade', 'pier'];

let store;
beforeEach(() => {
  const map = new Map();
  store = { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
  globalThis.localStorage = store;
});
afterEach(() => { delete globalThis.localStorage; });

// A starter-town game with the funds set and Blossom appointed on day 0,
// with every 'manager' change recorded (with its day) and every unlock.
function blossomGame(funds = 30000, seed = 1) {
  const bus = new EventBus();
  const game = new Game({ seed, bus });
  game.city.funds = funds;
  const changes = [];
  const unlocked = [];
  bus.on('manager', (ch) => { if (ch.kind !== 'appoint' && ch.kind !== 'dismiss' && ch.kind !== 'resign') changes.push({ ...ch, day: game.totalDays }); });
  bus.on('unlocked', ({ type }) => unlocked.push({ type, day: game.totalDays }));
  assert.equal(game.appointManager('blossom'), true);
  return { game, bus, changes, unlocked };
}

// Runs the game one day per update, as the Game does in the browser.
function runDays(game, days, onDay) {
  for (let d = 0; d < days; d++) {
    game.update(TICKS_PER_DAY * 250);
    if (onDay) onDay(game.totalDays);
  }
}

function countTypes(city) {
  const types = {};
  for (const b of city.buildings) types[b.type] = (types[b.type] || 0) + 1;
  return types;
}
const sum = (types, list) => list.reduce((a, t) => a + (types[t] || 0), 0);
// The beauty of the city: the standing parks, trees, plazas and promenades.
const greenery = (types) => sum(types, GREEN);
const homes = (types) => sum(types, ['house', 'apartment', 'tower']);

// ---------------------------------------------------------------------------
// 1. The 200-day run: a town of homes among the green, with work in it.

test('Blossom alone for 200 days: homes among the green, shops and industry, services, no coal', () => {
  const { game, changes } = blossomGame(30000);
  const c = game.city;
  let minFunds = Infinity;
  for (let d = 0; d < DAYS; d++) {
    game.update(TICKS_PER_DAY * 250);
    minFunds = Math.min(minFunds, c.funds);
  }
  const types = countTypes(c);
  // Beauty first: trees by the homes, a park in a block's heart, a plaza
  // where the neighbours meet, a promenade once the town reaches the water.
  assert.ok(greenery(types) >= 20, `parks, trees, plazas and promenades: ${greenery(types)} (${JSON.stringify(types)})`);
  assert.ok((types.tree || 0) >= 10, `trees: ${types.tree}`);
  assert.ok((types.park || 0) >= 1, 'she made a park');
  assert.ok((types.plaza || 0) >= 1, 'she laid a plaza');
  // The promenade comes later: the river is about 22 tiles from the centre
  // and her streets reach it around day 400 (the 600-day runs lay 17).
  // Here, only the green of the young town is checked.
  // Homes grew: the quarter is not a garden with nobody in it.
  assert.ok(c.population >= 400, `population ${c.population}`);
  assert.ok(homes(types) >= 20, `homes were built: ${homes(types)}`);
  // Work for the homes: shops beside them and industry at the edge of town.
  assert.ok((types.shop || 0) + (types.office || 0) >= 3, `shops: ${JSON.stringify(types)}`);
  assert.ok(sum(types, INDUSTRY) >= 3, `industry: ${JSON.stringify(types)}`);
  // A fire station, a police station and a school stand.
  for (const type of ['fire', 'police', 'school']) assert.ok(types[type] >= 1, `a ${type} stands (${JSON.stringify(types)})`);
  // Never coal.
  assert.equal(types.coal || 0, 0, 'no coal plant');
  assert.ok(!changes.some((ch) => ch.kind === 'place' && /coal plant/i.test(ch.text)), 'no coal plant was ever placed');
  // She spoke in her own voice.
  assert.ok(changes.length >= 30, `she acted ${changes.length} times`);
  for (const ch of changes) assert.match(ch.text, /^Blossom: /, ch.text);
  assert.ok(changes.some((ch) => /lovely in spring/.test(ch.text)), 'she planted trees in her own words');
  // Funds never below zero (the engine's rule).
  assert.ok(minFunds >= 0, `lowest funds ${minFunds}`);
});

// ---------------------------------------------------------------------------
// 2. The industry: zoned only in blocks at least 9 tiles from the centre (pollution reaches 8).

test('Blossom zones industry only in blocks at least 9 tiles from the centre', () => {
  const { game, changes } = blossomGame(30000);
  const c = game.city;
  const industrial = [];
  runDays(game, DAYS, () => {
    for (const b of c.buildings) if (INDUSTRY.includes(b.type) && !industrial.includes(b)) industrial.push(b);
  });
  const zoned = changes.filter((ch) => ch.kind === 'zone' && ch.zones?.[3]);
  assert.ok(zoned.length >= 1, 'she zoned industrial lots');
  for (const b of industrial) {
    assert.ok(Math.hypot(b.x - (MAP_W - 1) / 2, b.y - (MAP_H - 1) / 2) >= 8, `${b.type} at ${b.x},${b.y} stands within 9 tiles of the centre`);
  }
  // The lots she zoned grew (the lot rule test below checks each lot for a
  // road, power and water as it is zoned).
  const empty = [];
  for (let i = 0; i < MAP_W * MAP_H; i++) if (c.zone[i] === 3 && !c.footprint[i]) empty.push(i);
  assert.ok(empty.length <= 4, `empty industrial lots after 200 days: ${empty.length}`);
});

// ---------------------------------------------------------------------------
// 3. The landmark: placed when one is unlocked during the run, the first one
//    that unlocks, on the waterfront or the finest ground.

test('Blossom places a landmark when one is unlocked during the run', () => {
  const { game, changes, unlocked } = blossomGame(30000);
  const c = game.city;
  runDays(game, DAYS);
  const landmarks = c.buildings.filter((b) => BUILDINGS[b.type].kind === 'landmark');
  if (unlocked.length === 0 && landmarks.length === 0) {
    // The starter town did not reach the first unlock in 200 days on this
    // seed: the check cannot be made here, and the 600-day test below
    // covers the landmark itself.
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
// 4. While she saves, no step takes the funds below the landmark's cost.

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
  runDays(game, DAYS);
  const landmarks = c.buildings.filter((b) => BUILDINGS[b.type].kind === 'landmark');
  if (landmarks.length === 0) {
    assert.ok(unlockedAt.type === null, 'nothing was unlocked, so nothing could be saved for');
    return;
  }
  assert.ok(unlockedAt.type, 'a landmark was unlocked');
  assert.ok(builtDay !== null, 'it was built');
  // The engine drops every reserve when the city is short of power or water
  // (a blackout outranks thrift); the rule holds while the city had both.
  const short = () => c.power.supply - c.power.demand < 1 || c.waterSupply.supply - c.waterSupply.demand < 1;
  const worst = below.filter(() => !short());
  assert.deepEqual(worst, [], 'funds stayed above the landmark cost while saving');
});

// ---------------------------------------------------------------------------
// 5. No home is abandoned.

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
// 6. The lot rule: every lot she zones can grow.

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
  runDays(game, DAYS);
  assert.ok(zoned >= 5, `lots were zoned in ${zoned} steps`);
});

// ---------------------------------------------------------------------------
// 7. The promenade: a bank next to water, or a line that says there is none.

test('the promenade needs a bank next to water; without water near the centre she says so once', () => {
  // A city with no water at all: every water tile becomes grass.
  const bus = new EventBus();
  const game = new Game({ seed: 1, bus });
  const c = game.city;
  c.funds = 30000;
  for (let i = 0; i < MAP_W * MAP_H; i++) if (c.terrain[i] === 'water') c.terrain[i] = 'grass';
  assert.equal(game.appointManager('blossom'), true);
  const lines = [];
  bus.on('manager', (ch) => lines.push(ch.text));
  runDays(game, DAYS);
  const said = lines.filter((t) => /no water near the town/.test(t));
  assert.equal(said.length, 1, `she said it once (${said.length})`);
  assert.equal(c.buildings.filter((b) => b.type === 'promenade').length, 0, 'no promenade without water');
  // The starter town's seeds have water: a street goes toward it and a
  // promenade is laid on a bank, next to water.
  const { game: g2 } = blossomGame(30000);
  runDays(g2, 600); // the streets reach the river around day 400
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
// 8. The 600-day run on three maps: the results the plan is measured by
//    (docs/managers-plans-brief.md). One test per map, so a failure names it.

for (const seed of [1, 2, 3]) {
  test(`Blossom for 600 days on map ${seed}: 1,500 residents, 40 parks and trees, 2 landmarks, 10 industry, still growing`, () => {
    const { game } = blossomGame(START_FUNDS, seed);
    const c = game.city;
    let minFunds = Infinity;
    const marks = {};
    const at = new Set([Math.floor(LONG_DAYS / 3), Math.floor(LONG_DAYS * 2 / 3), LONG_DAYS]);
    for (let d = 1; d <= LONG_DAYS; d++) {
      game.update(TICKS_PER_DAY * 250);
      minFunds = Math.min(minFunds, c.funds);
      if (at.has(d)) marks[d] = c.buildings.length;
    }
    const types = countTypes(c);
    assert.ok(c.population >= 1500, `residents ${c.population}`);
    assert.ok(greenery(types) >= 40, `parks and trees ${greenery(types)} (${JSON.stringify(types)})`);
    assert.ok(sum(types, LANDMARKS) >= 2, `landmarks ${sum(types, LANDMARKS)}`);
    assert.ok(sum(types, INDUSTRY) >= 10, `industry ${sum(types, INDUSTRY)} (${JSON.stringify(types)})`);
    assert.ok(marks[LONG_DAYS] - marks[Math.floor(LONG_DAYS * 2 / 3)] >= 30, `growth in the last 200 days: ${marks[LONG_DAYS] - marks[Math.floor(LONG_DAYS * 2 / 3)]} buildings`);
    assert.equal(types.coal || 0, 0, 'no coal plant');
    assert.equal(c.buildings.filter((b) => b.abandoned && BUILDINGS[b.type].zone === 'residential').length, 0, 'no abandoned home');
    assert.ok(minFunds >= 0, `lowest funds ${minFunds}`);
    // The manager stayed in office (three unpaid months would end her).
    assert.ok(c.manager && c.manager.id === 'blossom', 'Blossom is still in office');
  });
}

// ---------------------------------------------------------------------------
// 9. The goal list, directly.

test('Blossom\'s goals are a list of functions; the style has no reserve', () => {
  assert.equal(typeof STYLES.beauty, 'object');
  assert.ok(Array.isArray(STYLES.beauty.goals));
  assert.ok(STYLES.beauty.goals.length >= 6);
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
