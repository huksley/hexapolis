// Saving: the city as one JSON document in localStorage, and the autosave
// timers of the main loop (Autosave in src/sim/save.js). Pure Node, no DOM:
// a fake localStorage stands in for the browser's on globalThis, a fake
// clock and a counting save function stand in for the loop.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventBus, MAP_W, MAP_H, TICKS_PER_DAY, TILE } from '../src/sim/core.js';
import { ZONE_IDS, loanRunning, monthlyBudget } from '../src/sim/city.js';
import { Game } from '../src/sim/game.js';
import {
  saveGame, loadGame, hasSave, clearSave, SAVE_KEY, AUTOSAVE_DAYS, AUTOSAVE_MS,
  gameSignature, Autosave, isAutosave,
} from '../src/sim/save.js';

// ---------------------------------------------------------------------------
// Fakes

// The Web Storage surface save.js uses, over a Map, counting writes.
function fakeStorage() {
  const map = new Map();
  const st = {
    writes: 0,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { st.writes++; map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
  return st;
}

let store;
beforeEach(() => { store = fakeStorage(); globalThis.localStorage = store; });
afterEach(() => { delete globalThis.localStorage; });

const runDays = (game, days) => { for (let i = 0; i < days * TICKS_PER_DAY; i++) game.update(250); };
const idx = (x, y) => y * MAP_W + x;

// A grown starter town: houses on the zoned lots, with footprints.
function grownGame(bus, seed = 42, days = 15) {
  const game = new Game({ seed, bus });
  runDays(game, days);
  return game;
}

const shape = (city) => city.buildings.map((b) => `${b.type}@${b.x},${b.y} ${b.w}x${b.h} d${b.density}`);

function assertSameCity(a, b, what) {
  assert.deepEqual(shape(a), shape(b), `${what}: the same buildings`);
  assert.deepEqual(Array.from(a.footprint), Array.from(b.footprint), `${what}: the same footprints`);
  for (const k of ['zone', 'road', 'bridge', 'water', 'terrain']) {
    assert.deepEqual(Array.from(b[k]), Array.from(a[k]), `${what}: the same ${k}`);
  }
  for (const k of ['funds', 'population', 'jobs', 'day', 'month', 'year', 'nextId', 'seed']) {
    assert.equal(b[k], a[k], `${what}: the same ${k}`);
  }
}

// ---------------------------------------------------------------------------
// saveGame / loadGame

test('saveGame and loadGame round-trip the city: buildings, footprints, roads, zones, day and clock', () => {
  const game = grownGame();
  assert.ok(game.city.buildings.length > 5, `the town grew (${game.city.buildings.length} buildings)`);
  assert.ok(game.city.footprint.some((f) => f !== 0), 'houses left footprints');
  // A little building by hand, with its own footprint.
  const free = (() => {
    for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
      const i = idx(x, y);
      if (game.city.terrain[i] === TILE.GRASS && !game.city.footprint[i] && !game.city.road[i] && !game.city.zone[i]) return [x, y];
    }
    return null;
  })();
  assert.ok(free, 'a free grass tile for a building');
  assert.equal(game.placeBuilding('wind', free[0], free[1]), true, 'a wind turbine was placed');
  assert.equal(game.buildRoadLine(free[0], free[1] + 1, free[0] + 3, free[1] + 1), true, 'a road was laid');
  assert.equal(game.zoneRect(free[0], free[1] + 2, 3, 1, ZONE_IDS.residential), true, 'tiles were zoned');

  const events = [];
  game.bus = new EventBus();
  game.bus.on('saved', (p) => events.push(p));
  assert.equal(hasSave(), false, 'nothing saved yet');
  assert.equal(saveGame(game), true, 'the save succeeds');
  assert.equal(hasSave(), true, 'a save exists');
  assert.deepEqual(events, [{ totalDays: game.totalDays, reason: null }], "one 'saved' event with the day and no autosave reason");

  const doc = JSON.parse(store.getItem(SAVE_KEY));
  assert.equal(doc.v, 1);
  assert.equal(doc.totalDays, game.totalDays);
  assert.equal(doc.tick, game.tick);
  assert.equal(typeof doc.savedAt, 'number');
  assert.ok(store.getItem(SAVE_KEY).length > 1000, 'the document is not empty');

  const loaded = loadGame(game.bus);
  assert.ok(loaded, 'the save loads');
  assertSameCity(game.city, loaded.city, 'the loaded city');
  assert.equal(loaded.totalDays, game.totalDays, 'totalDays');
  assert.equal(loaded.tick, game.tick, 'tick');
  assert.deepEqual(loaded.city.power, game.city.power);
  assert.deepEqual(loaded.city.services, game.city.services);
  // Play goes on the same way from the saved random state.
  runDays(game, 10); runDays(loaded, 10);
  assert.deepEqual(shape(loaded.city), shape(game.city), 'ten days later both towns grew the same way');
  assert.equal(loaded.city.population, game.city.population);
});

test('a second save after a change writes the new state', () => {
  const game = grownGame();
  assert.equal(saveGame(game), true);
  const before = loadGame();
  const docBefore = store.getItem(SAVE_KEY);

  // Change the city: two more days, then bulldoze a house.
  runDays(game, 2);
  const house = game.city.buildings.find((b) => b.type === 'house');
  assert.ok(house, 'a house to bulldoze');
  assert.equal(game.bulldozeRect(house.x, house.y, house.w, house.h), true, 'the house is gone');
  assert.equal(game.city.footprint[idx(house.x, house.y)], 0);

  assert.equal(store.writes, 1, 'one write so far');
  assert.equal(saveGame(game), true);
  assert.equal(store.writes, 2, 'the second save wrote again');
  assert.notEqual(store.getItem(SAVE_KEY), docBefore, 'the document changed');

  const after = loadGame();
  assert.equal(after.totalDays, before.totalDays + 2, 'the new day');
  assert.equal(after.city.buildings.length, game.city.buildings.length, 'the new building list');
  assert.ok(!after.city.buildings.some((b) => b.id === house.id), 'the bulldozed house stays gone');
  assert.equal(after.city.footprint[idx(house.x, house.y)], 0);
  assertSameCity(game.city, after.city, 'the second save');
});

test('clearSave removes the save; hasSave and loadGame agree', () => {
  const game = grownGame();
  assert.equal(hasSave(), false);
  assert.equal(loadGame(), null, 'nothing to load');
  saveGame(game);
  assert.equal(hasSave(), true);
  assert.ok(loadGame(), 'it loads');
  clearSave();
  assert.equal(hasSave(), false);
  assert.equal(store.getItem(SAVE_KEY), null);
  assert.equal(loadGame(), null, 'nothing to load after clearSave');
  clearSave(); // a second call is harmless
});

test('a damaged save is ignored, not loaded half-way', () => {
  saveGame(grownGame());
  store.setItem(SAVE_KEY, '{not json');
  assert.equal(loadGame(), null, 'broken JSON');
  store.setItem(SAVE_KEY, JSON.stringify({ v: 2, city: {} }));
  assert.equal(loadGame(), null, 'another version');
  store.setItem(SAVE_KEY, JSON.stringify({ v: 1 }));
  assert.equal(loadGame(), null, 'no city');
});

test('a refused write returns false, emits no saved event and never throws', () => {
  const game = grownGame(new EventBus(), 42, 5);
  const events = [];
  game.bus.on('saved', (p) => events.push(p));
  const good = globalThis.localStorage;
  globalThis.localStorage = { ...good, setItem: () => { throw new Error('QuotaExceededError'); } };
  try {
    assert.equal(saveGame(game), false, 'quota exceeded');
    assert.equal(hasSave(), false, 'nothing was stored');
  } finally {
    globalThis.localStorage = good;
  }
  assert.deepEqual(events, [], "no 'saved' event for a refused write");
  delete globalThis.localStorage;
  assert.equal(saveGame(game), false, 'no storage at all');
  assert.equal(hasSave(), false);
  assert.equal(loadGame(), null);
  assert.equal(saveGame(null), false, 'no game');
  // With storage back, the same save goes through.
  globalThis.localStorage = good;
  assert.equal(saveGame(game), true);
  assert.deepEqual(events, [{ totalDays: game.totalDays, reason: null }]);
});

// ---------------------------------------------------------------------------
// gameSignature

test('gameSignature changes with the clock and with a command, and not otherwise', () => {
  const game = grownGame(null, 7, 3);
  const s0 = gameSignature(game);
  assert.equal(typeof s0, 'string');
  assert.equal(gameSignature(game), s0, 'stable for an unchanged game');
  game.setSpeed(0);
  assert.equal(gameSignature(game), s0, 'a paused game does not change');
  game.update(250);
  assert.equal(gameSignature(game), s0, 'update while paused changes nothing');
  // A command while paused: zoning changes funds and the zone tiles.
  const x = game.city.starter.x, y = game.city.starter.y + game.city.starter.h;
  assert.equal(game.zoneRect(x, y, 2, 1, ZONE_IDS.commercial), true);
  assert.notEqual(gameSignature(game), s0, 'a command while paused changes the signature');
  const s1 = gameSignature(game);
  game.setSpeed(1);
  game.update(250);
  assert.notEqual(gameSignature(game), s1, 'the clock moves the signature');
  const s2 = gameSignature(game);
  // A road changes the tiles but not the clock or funds-free state.
  assert.equal(game.buildRoadLine(x, y + 1, x + 1, y + 1), true);
  assert.notEqual(gameSignature(game), s2, 'a road changes the signature');
});

// ---------------------------------------------------------------------------
// Autosave: the timers of the main loop

// A clock the test moves by hand, and a save function that counts its calls.
function rig({ save, intervalMs, everyDays } = {}) {
  const clock = { t: 1000 };
  const writes = [];
  const autosave = new Autosave({
    now: () => clock.t,
    intervalMs,
    everyDays,
    save: save || ((g) => { writes.push(gameSignature(g)); return true; }),
  });
  const tick = (ms) => { clock.t += ms; };
  const advance = (game, days) => { runDays(game, days); };
  return { clock, writes, autosave, tick, advance };
}

test('AUTOSAVE_MS is exported next to AUTOSAVE_DAYS and is the default interval', () => {
  assert.equal(AUTOSAVE_DAYS, 10);
  assert.equal(AUTOSAVE_MS, 20000);
  assert.equal(new Autosave().intervalMs, AUTOSAVE_MS);
  assert.equal(new Autosave().everyDays, AUTOSAVE_DAYS);
});

test('saves when the interval has elapsed, not before, and not again until the interval has passed after a save', () => {
  const game = grownGame(null, 3, 2);
  const { writes, autosave, tick, advance } = rig({ everyDays: 1000 }); // the day rule stays out of the way
  autosave.reset(game);

  // Not before the interval, however much the game changes.
  for (let i = 0; i < 5; i++) { advance(game, 1); tick(AUTOSAVE_MS / 10); assert.equal(autosave.update(game), false); }
  assert.equal(writes.length, 0, 'no write before the interval');
  tick(AUTOSAVE_MS / 2 - 1); // 999 ms short of AUTOSAVE_MS
  assert.equal(autosave.update(game), false, 'still not due');
  assert.equal(writes.length, 0);

  tick(1000); // at or just past AUTOSAVE_MS since reset
  assert.equal(autosave.due(game), 'interval');
  assert.equal(autosave.update(game), true, 'the interval save');
  assert.equal(writes.length, 1);
  assert.equal(autosave.lastReason, 'interval');
  assert.equal(gameSignature(game), writes[0], 'the game as it is now was written');

  // Not again until a whole interval has passed after the save, however much
  // the game changes meanwhile.
  for (let i = 0; i < 4; i++) { advance(game, 1); tick(AUTOSAVE_MS / 4 - 1); assert.equal(autosave.update(game), false); }
  assert.equal(autosave.due(game), null);
  assert.equal(writes.length, 1, 'one write');
  tick(AUTOSAVE_MS - 4 * (AUTOSAVE_MS / 4 - 1)); // exactly AUTOSAVE_MS after the save
  assert.equal(autosave.due(game), 'interval');
  assert.equal(autosave.update(game), true, 'the next interval save');
  assert.equal(writes.length, 2);
  assert.notEqual(writes[1], writes[0], 'the new state was written');
  // The frame right after a save is never due.
  assert.equal(autosave.update(game), false);
  assert.equal(writes.length, 2);
});

test('the day rule saves at AUTOSAVE_DAYS even before the interval, and restarts the interval clock', () => {
  const game = grownGame(null, 5, 0);
  const { writes, autosave, tick, advance } = rig();
  autosave.reset(game);
  assert.equal(autosave.nextDay, AUTOSAVE_DAYS);
  tick(AUTOSAVE_MS / 2);
  advance(game, AUTOSAVE_DAYS - 1);
  assert.equal(autosave.update(game), false, 'day 9: not yet');
  advance(game, 1);
  assert.equal(autosave.due(game), 'day');
  assert.equal(autosave.update(game), true, 'day 10: the day rule');
  assert.equal(autosave.lastReason, 'day');
  assert.equal(writes.length, 1);
  assert.equal(autosave.nextDay, game.totalDays + AUTOSAVE_DAYS, 'the next day rule is ten days on');

  // The interval clock restarted at that save: a full AUTOSAVE_MS must pass.
  tick(AUTOSAVE_MS - 1);
  advance(game, 1);
  assert.equal(autosave.update(game), false, 'not due yet');
  tick(1);
  assert.equal(autosave.due(game), 'interval');
  assert.equal(autosave.update(game), true);
  assert.equal(writes.length, 2);
});

test('a game that did not change since the last save is not written again, but the timers restart', () => {
  const game = grownGame(null, 9, 1);
  const { writes, autosave, tick, advance } = rig({ everyDays: 1000 });
  autosave.reset(game);
  game.setSpeed(0); // paused: the menu is open
  tick(AUTOSAVE_MS);
  assert.equal(autosave.update(game), true, 'the first save of a game that was never saved');
  assert.equal(writes.length, 1);
  // Paused and unchanged: every later due check skips the write.
  for (let i = 0; i < 3; i++) {
    tick(AUTOSAVE_MS);
    assert.equal(autosave.due(game), 'interval', 'due');
    assert.equal(autosave.update(game), false, 'nothing to write');
    assert.equal(autosave.lastReason, 'clean');
  }
  assert.equal(writes.length, 1, 'one write');
  // The skipped check restarted the timer: not due again until a whole interval.
  tick(AUTOSAVE_MS - 1);
  assert.equal(autosave.due(game), null);
  // A command while paused (zoning) is written at the next due check.
  const x = game.city.starter.x, y = game.city.starter.y + game.city.starter.h;
  assert.equal(game.zoneRect(x, y, 2, 1, ZONE_IDS.residential), true);
  assert.equal(autosave.update(game), false, 'changed but not due yet');
  tick(1);
  assert.equal(autosave.update(game), true, 'the change is written');
  assert.equal(writes.length, 2);
  assert.equal(writes[1], gameSignature(game));
});

test('flush saves on pagehide only when the game changed since the last save', () => {
  const game = grownGame(null, 11, 1);
  const { writes, autosave, tick, advance } = rig({ everyDays: 1000 });
  autosave.reset(game);
  // A fresh game that was never saved: the first flush writes it.
  assert.equal(autosave.flush(game), true);
  assert.equal(writes.length, 1);
  assert.equal(autosave.lastReason, 'leave');
  // Closing or hiding again right away writes nothing.
  assert.equal(autosave.flush(game), false, 'unchanged: no write');
  assert.equal(autosave.flush(game), false, 'still unchanged');
  assert.equal(writes.length, 1, 'one write');
  // Hidden while the game keeps running (the tab is hidden with the menu
  // closed): the changes are written once.
  advance(game, 1); tick(500);
  assert.equal(autosave.flush(game), true, 'changed: written');
  assert.equal(writes.length, 2);
  assert.equal(autosave.flush(game), false, 'and not again');
  // The flush restarted the interval clock.
  tick(AUTOSAVE_MS - 1);
  assert.equal(autosave.due(game), null);
  tick(1);
  assert.equal(autosave.due(game), 'interval');
});

test('saveNow writes a swapped game even when it looks unchanged, and restarts both clocks', () => {
  const { writes, autosave, tick, advance } = rig();
  const first = grownGame(null, 13, 2);
  autosave.reset(first);
  autosave.saveNow(first);
  assert.equal(writes.length, 1);
  // A second game at the same seed and day has the same signature but must
  // still replace the stored one (it is another city).
  const second = grownGame(null, 13, 2);
  assert.equal(gameSignature(second), gameSignature(first));
  assert.equal(autosave.saveNow(second), true, 'written anyway');
  assert.equal(writes.length, 2);
  assert.equal(autosave.lastReason, 'swap');
  assert.equal(autosave.nextDay, second.totalDays + AUTOSAVE_DAYS);
  // Both clocks restarted: the old game's pending timers do not leak in.
  tick(AUTOSAVE_MS - 1);
  assert.equal(autosave.due(second), null);
  tick(1);
  assert.equal(autosave.due(second), 'interval');
  assert.equal(autosave.update(second), false, 'nothing changed since saveNow: clean');
});

test('noteSaved marks a loaded game as stored: nothing is written until it changes', () => {
  const { writes, autosave, tick, advance } = rig({ everyDays: 1000 });
  const game = grownGame(null, 17, 4);
  autosave.noteSaved(game);
  assert.equal(autosave.flush(game), false, 'boot then close: the stored save is this game');
  tick(AUTOSAVE_MS);
  assert.equal(autosave.update(game), false, 'due but clean');
  assert.equal(writes.length, 0);
  advance(game, 1);
  assert.equal(autosave.flush(game), true, 'played: written');
  assert.equal(writes.length, 1);
});

test('reset starts the timers for a fresh game without writing', () => {
  const { writes, autosave, tick } = rig();
  const game = grownGame(null, 19, 0);
  autosave.reset(game);
  assert.equal(writes.length, 0);
  assert.equal(autosave.due(game), null);
  assert.equal(autosave.flush(game), true, 'the first close saves the fresh game');
  assert.equal(writes.length, 1);
  tick(AUTOSAVE_MS - 1);
  assert.equal(autosave.due(game), null, 'the interval counts from the flush');
});

test('a refused write is retried at the next due check and never throws', () => {
  const game = grownGame(null, 23, 1);
  let fail = true;
  const calls = [];
  const { autosave, tick, advance } = rig({
    everyDays: 1000,
    save: (g) => { calls.push(g); if (fail) throw new Error('QuotaExceededError'); return true; },
  });
  autosave.reset(game);
  tick(AUTOSAVE_MS);
  assert.doesNotThrow(() => autosave.update(game), 'a throwing save does not break the loop');
  assert.equal(autosave.lastReason, 'failed');
  assert.equal(calls.length, 1);
  assert.equal(autosave.flush(game), false, 'still failing');
  assert.equal(autosave.lastReason, 'failed');
  assert.equal(calls.length, 2);
  // Storage is back: the next due check or flush writes the game.
  fail = false;
  assert.equal(autosave.flush(game), true);
  assert.equal(calls.length, 3);
  assert.equal(autosave.lastReason, 'leave');
  assert.equal(autosave.flush(game), false, 'saved: clean');
  assert.equal(calls.length, 3);
  // A save function returning false (not throwing) counts as failed too.
  fail = 'return-false';
  advance(game, 1);
  assert.equal(autosave.flush(game), false);
  assert.equal(autosave.lastReason, 'failed');
  assert.equal(autosave.lastSignature, null, 'nothing recorded as saved');
});

test('Autosave drives saveGame itself: the loop helper and the storage round-trip', () => {
  const game = grownGame(new EventBus(), 29, 2);
  const clock = { t: 0 };
  const autosave = new Autosave({ now: () => clock.t, save: saveGame });
  autosave.reset(game);
  clock.t = AUTOSAVE_MS;
  assert.equal(autosave.update(game), true, 'wrote through saveGame');
  const doc = JSON.parse(store.getItem(SAVE_KEY));
  assert.equal(doc.totalDays, game.totalDays);
  assert.equal(doc.tick, game.tick);
  assert.equal(loadGame().city.buildings.length, game.city.buildings.length);
});

test("an automatic save says why it was made: the timed and day saves count, the others do not", () => {
  assert.equal(isAutosave('interval'), true);
  assert.equal(isAutosave('day'), true);
  assert.equal(isAutosave('leave'), false, 'saving on pagehide is not shown as an autosave');
  assert.equal(isAutosave('swap'), false, 'a new or loaded game is not one either');
  assert.equal(isAutosave(null), false, "the menu's own save carries no reason");
  // The reason travels with the event, which the save function emits while
  // the autosave is still writing.
  const game = new Game({ seed: 3, bus: new EventBus() });
  game.totalDays = 5;
  const events = [];
  game.bus.on('saved', (p) => events.push(p));
  const auto = new Autosave({ now: () => 0, save: saveGame });
  auto.noteSaved(game, 0); // as main.js does after a save that was loaded
  game.tick++; // the game changed since that save
  auto.update(game, AUTOSAVE_MS);
  assert.equal(events.at(-1)?.reason, 'interval', 'the timed save says why');
  game.tick++;
  auto.flush(game, 0.5);
  assert.equal(events.at(-1)?.reason, 'leave', 'leaving the page says why');
  game.tick++;
  auto.saveNow(game, 2);
  assert.equal(events.at(-1)?.reason, 'swap', 'a swapped game saves quietly');
  assert.equal(events.at(-1).totalDays, 5);
});

test('bridge tiles are saved and loaded; a save from before bridges loads with an empty bridge grid', () => {
  const game = new Game({ seed: 7, bus: new EventBus() });
  const { city } = game;
  // One deck tile where the map is land (the save does not care how it came
  // to be): water under it, a road on it, flagged as a bridge.
  const i = idx(20, 20);
  city.terrain[i] = TILE.WATER;
  city.road[i] = 1;
  city.bridge[i] = 1;
  assert.equal(saveGame(game), true);
  const loaded = loadGame(game.bus);
  assert.ok(loaded, 'the save loads');
  assert.equal(loaded.city.bridge[i], 1, 'the bridge flag is kept');
  assert.equal(loaded.city.road[i], 1, 'the road on the deck is kept');
  assert.equal(loaded.city.terrain[i], TILE.WATER);
  assert.equal(loaded.city.bridge.length, MAP_W * MAP_H, 'the whole grid is there');

  // A save written before bridges existed has no bridge grid.
  const doc = JSON.parse(store.getItem(SAVE_KEY));
  delete doc.city.bridge;
  store.setItem(SAVE_KEY, JSON.stringify(doc));
  const old = loadGame(game.bus);
  assert.ok(old, 'the old save still loads');
  assert.equal(old.city.road[i], 1, 'its road is kept');
  assert.equal(Array.from(old.city.bridge).reduce((n, v) => n + v, 0), 0, 'and no tile is a bridge');
  assert.equal(old.city.bridge.length, MAP_W * MAP_H, 'the grid exists, empty');
});

test('a loan round-trips through save/load; a save from before loans loads with no loan', () => {
  const game = new Game({ seed: 7, bus: new EventBus() });
  assert.equal(game.city.loan, null, 'a fresh city owes nothing');
  runDays(game, 5);
  assert.equal(game.takeLoan(), true);
  runDays(game, 31); // one month rollover: one payment made
  assert.deepEqual(game.city.loan, { principal: 10000, left: 11500, months: 23 });
  assert.equal(saveGame(game), true);
  const doc = JSON.parse(store.getItem(SAVE_KEY));
  assert.deepEqual(doc.city.loan, { principal: 10000, left: 11500, months: 23 }, 'the loan is in the document');

  const loaded = loadGame(game.bus);
  assert.ok(loaded, 'the save loads');
  assert.deepEqual(loaded.city.loan, { principal: 10000, left: 11500, months: 23 }, 'and the loan with it');
  assert.equal(loaded.city.funds, game.city.funds);
  // A loaded loan keeps being repaid the same way.
  runDays(game, 61); runDays(loaded, 61);
  assert.deepEqual(loaded.city.loan, game.city.loan, 'two more payments on both sides');
  assert.equal(loaded.city.loan.months, 21);
  assert.equal(loaded.city.loan.left, 10500);
  assert.equal(loaded.city.funds, game.city.funds, 'the same payments from the treasury');
  // A second loan is still refused on the loaded city.
  assert.equal(loaded.takeLoan(), false);

  // A save written before loans existed has no loan field: it loads with no
  // loan, and that city can take one.
  delete doc.city.loan;
  store.setItem(SAVE_KEY, JSON.stringify(doc));
  const old = loadGame(game.bus);
  assert.ok(old, 'the old save still loads');
  assert.equal(old.city.loan, null, 'and owes nothing');
  assert.equal(loanRunning(old.city), false);
  assert.equal(monthlyBudget(old.city).loanPayment, 0);
  const funds = old.city.funds;
  assert.equal(old.takeLoan(), true, 'the old city can borrow');
  assert.equal(old.city.funds, funds + 10000);

  // A loan record that was paid off in a save (nothing left) is no loan.
  doc.city.loan = { principal: 10000, left: 0, months: 3 };
  store.setItem(SAVE_KEY, JSON.stringify(doc));
  const done = loadGame(game.bus);
  assert.equal(done.city.loan, null);
});
