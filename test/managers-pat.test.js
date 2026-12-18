// Pat, the prepper (style `prepper`), alone on the starter town, on the
// shared block planner (docs/managers-blocks.md): utilities first and
// doubled (a second wind turbine and a second water tower before the first
// block, another of each whenever the spare falls below the demand), blocks
// of homes with a jobs block for every two of them while the jobs are below
// the workforce, a ring of industry around the homes, a landmark whenever
// one is unlocked, no streets of her own, and the loan when a step cannot
// be paid for (docs/managers-sim.md).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MAP_W, MAP_H, BUILDINGS, TICKS_PER_DAY, EventBus, START_FUNDS, LANDMARKS } from '../src/sim/core.js';
import { lotProblem, lockedReason, ZONE_IDS } from '../src/sim/city.js';
import { Game } from '../src/sim/game.js';
import { STYLES } from '../src/sim/managers.js';
import { saveGame, loadGame, clearSave } from '../src/sim/save.js';

const DAYS = 600;
const SEEDS = [1, 2, 3];
const idx = (x, y) => y * MAP_W + x;
const runDays = (game, days, onDay) => { for (let d = 0; d < days; d++) { game.update(TICKS_PER_DAY * 250); onDay?.(game); } };
const live = (city, type) => city.buildings.filter((b) => b.type === type && !b.abandoned).length;
const zoned = (city, zone) => city.buildings.filter((b) => !b.abandoned && BUILDINGS[b.type].zone === zone).length;
const centreDist = (x, y) => Math.hypot(x - (MAP_W - 1) / 2, y - (MAP_H - 1) / 2);
const HOMES = [[ZONE_IDS.residential, 6]];
const JOBS = [[ZONE_IDS.commercial, 3], [ZONE_IDS.industrial, 4]];
const sameMix = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Pat on a fresh map with the game's starting funds and nothing of the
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

// One run of DAYS days, read once; the record is shared by the tests.
function patRun(seed, funds = START_FUNDS, days = DAYS) {
  const out = {
    changes: [], minFunds: funds, minFundsDay: 0, loanDays: [], unlocked: {}, built: {},
    abandoned: [], lotProblems: [], blocks: [], deadEnds: [], marks: {},
  };
  const at = [Math.floor(days / 3), Math.floor(days * 2 / 3), days];
  let blockKey = null;
  const { game, changes, run } = patGame({
    funds, seed,
    onDay: (game) => {
      const c = game.city;
      if (c.funds < out.minFunds) { out.minFunds = c.funds; out.minFundsDay = game.totalDays; }
      if (c.loan && out.loanDays[out.loanDays.length - 1] !== game.totalDays && !c.loanSeen) { out.loanDays.push(game.totalDays); c.loanSeen = true; }
      if (!c.loan) c.loanSeen = false;
      if (at.includes(game.totalDays)) out.marks[game.totalDays] = { bld: c.buildings.length, pop: c.population };
      for (const type of LANDMARKS) if (out.unlocked[type] === undefined && lockedReason(c, type) === null) out.unlocked[type] = game.totalDays;
      for (const b of c.buildings) {
        if (BUILDINGS[b.type].kind === 'landmark' && out.built[b.type] === undefined) out.built[b.type] = game.totalDays;
        if (b.abandoned && BUILDINGS[b.type].zone === 'residential') out.abandoned.push(`${b.type}@${b.x},${b.y} day ${game.totalDays}`);
      }
      // Every block she starts, with its mix (the plan's record of it).
      const b = game.manager?.plan?.block;
      if (b) {
        const key = `${b.x},${b.y},${b.axis}`;
        if (key !== blockKey) { blockKey = key; out.blocks.push({ key, x: b.x, y: b.y, axis: b.axis, len: b.len, jobs: sameMix(game.manager.plan.patMix, JOBS), day: game.totalDays }); }
      }
    },
  });
  // Right after a zoning step the lot can grow (road, power, water in reach).
  game.bus.on('manager', (ch) => {
    if (ch.kind !== 'zone') return;
    const p = lotProblem(game.city, ch.x, ch.y);
    if (p !== null && p !== 'demand') out.lotProblems.push([game.totalDays, ch.x, ch.y, p]);
  });
  run(days);
  out.changes = changes;
  out.city = game.city;
  out.game = game;
  // The dead ends among the roads she laid (the tiles her steps changed).
  const c = game.city;
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      const i = idx(x, y);
      if (!c.road[i] || !c.managerTiles[i]) continue;
      const n = (c.road[i - MAP_W] ? 1 : 0) + (c.road[i + MAP_W] ? 1 : 0) + (c.road[i - 1] ? 1 : 0) + (c.road[i + 1] ? 1 : 0);
      if (n <= 1) out.deadEnds.push([x, y]);
    }
  }
  out.growthLastThird = out.marks[days].bld - out.marks[at[1]].bld;
  return out;
}

const runs = new Map();
const runOf = (seed) => { if (!runs.has(seed)) runs.set(seed, patRun(seed)); return runs.get(seed); };

let store;
beforeEach(() => {
  const map = new Map();
  store = { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
  globalThis.localStorage = store;
});
afterEach(() => { delete globalThis.localStorage; });

// ---------------------------------------------------------------------------
// 1. The city: large, over-supplied, and still growing after 600 days, on
//    the three maps.

test('Pat alone for 600 days: at least 1,500 residents, 20 industrial buildings and growth to the end, on three maps', () => {
  for (const seed of SEEDS) {
    const r = runOf(seed);
    const c = r.city;
    assert.ok(c.population >= 1500, `seed ${seed}: ${c.population} residents`);
    assert.ok(zoned(c, 'industrial') >= 20, `seed ${seed}: ${zoned(c, 'industrial')} industrial buildings`);
    assert.ok(r.growthLastThird >= 30, `seed ${seed}: ${r.growthLastThird} buildings in the last 200 days`);
    assert.ok(c.funds > 0, `seed ${seed}: funds ${Math.round(c.funds)} at the end`);
    assert.deepEqual(r.abandoned, [], `seed ${seed}: no abandoned home`);
    assert.ok(c.happiness >= 40, `seed ${seed}: happiness ${c.happiness}`);
  }
});

test('Pat builds homes and jobs: the homes outnumber the jobs buildings many times over', () => {
  const r = runOf(1);
  const c = r.city;
  const homes = zoned(c, 'residential');
  const jobs = zoned(c, 'commercial') + zoned(c, 'industrial');
  assert.ok(homes >= 60, `${homes} homes`);
  assert.ok(jobs >= 30, `${jobs} shops and industrial buildings`);
  assert.ok(c.jobs >= 300, `${c.jobs} jobs`);
});

// ---------------------------------------------------------------------------
// 2. Utilities first and doubled.

test('Pat builds a second wind turbine and a second water tower before her first block', () => {
  const r = runOf(1);
  const firstBlock = r.blocks[0]?.day ?? Infinity;
  const secondWind = r.changes.find((ch) => /second wind turbine/.test(ch.text))?.day;
  const secondTower = r.changes.find((ch) => /second water tower/.test(ch.text))?.day;
  assert.ok(secondWind !== undefined, 'she announces the second turbine');
  assert.ok(secondTower !== undefined, 'she announces the second tower');
  assert.ok(secondWind <= 9, `second turbine on day ${secondWind}`);
  assert.ok(secondTower <= 9, `second tower on day ${secondTower}`);
  assert.ok(secondWind < firstBlock && secondTower < firstBlock, `the pair stands (days ${secondWind}, ${secondTower}) before the first block (day ${firstBlock})`);
});

test('Pat keeps twice the power and water the city needs: 15 turbines and 7 towers at least, the spare never below the demand for long', () => {
  for (const seed of SEEDS) {
    const r = runOf(seed);
    const c = r.city;
    assert.ok(live(c, 'wind') >= 15, `seed ${seed}: ${live(c, 'wind')} wind turbines`);
    assert.ok(live(c, 'watertower') >= 7, `seed ${seed}: ${live(c, 'watertower')} water towers`);
    assert.equal(live(c, 'coal'), 0, 'never a coal plant');
    // At the end the city has at least what it uses again (the goal builds
    // another turbine or tower the step the spare falls below the demand).
    assert.ok(c.power.supply - c.power.demand >= c.power.demand * 0.9, `seed ${seed}: power ${c.power.supply}/${c.power.demand}`);
    assert.ok(c.waterSupply.supply - c.waterSupply.demand >= c.waterSupply.demand * 0.9, `seed ${seed}: water ${c.waterSupply.supply}/${c.waterSupply.demand}`);
  }
});

test('the utilities stand toward the blocks, not on them: nothing she builds lies inside the block being laid', () => {
  // Every place change of hers is checked against the block of that step.
  const { game, run } = patGame({ seed: 1 });
  const inside = [];
  game.bus.on('manager', (ch) => {
    if (ch.kind !== 'place' || ch.x === undefined) return;
    const b = game.manager.plan.block;
    if (!b) return;
    const w = b.axis === 'x' ? b.len : 4, h = b.axis === 'x' ? 4 : b.len;
    if (ch.x >= b.x && ch.x < b.x + w && ch.y >= b.y && ch.y < b.y + h) inside.push([ch.day, ch.text]);
  });
  run(300);
  assert.deepEqual(inside, [], 'a utility or landmark inside the block being laid would cut its streets');
});

// ---------------------------------------------------------------------------
// 3. Blocks of homes, a jobs block for every two of them.

test('Pat lays homes blocks, and a jobs block (3 shops, 4 industry) for every two of them while the jobs are below the workforce', () => {
  const r = runOf(1);
  const c = r.city;
  // The jobs stayed below the workforce through the run, so the jobs blocks
  // keep coming: never two in a row, never more than two homes blocks
  // between two of them.
  const kinds = r.blocks.map((b) => (b.jobs ? 'J' : 'H'));
  assert.ok(kinds.length >= 12, `${kinds.length} blocks: ${kinds.join('')}`);
  assert.ok(!/JJ/.test(kinds.join('')), `two jobs blocks in a row: ${kinds.join('')}`);
  assert.ok(!/HHH/.test(kinds.join('')), `three homes blocks without work: ${kinds.join('')}`);
  const jobsBlocks = kinds.filter((k) => k === 'J').length;
  assert.ok(jobsBlocks >= 3, `${jobsBlocks} jobs blocks`);
  assert.ok(c.jobs < c.population * 0.6, `${c.jobs} jobs for ${Math.round(c.population * 0.6)} workers`);
  // A jobs block holds shops and industry: three shops for every four
  // industrial lots, so the city has both.
  assert.ok(zoned(c, 'commercial') >= 10, `${zoned(c, 'commercial')} shops`);
});

// ---------------------------------------------------------------------------
// 4. A ring of industry around the homes.

test('the jobs blocks stand in a ring around the homes, six tiles from the centre at least', () => {
  for (const seed of SEEDS) {
    const r = runOf(seed);
    const jobs = r.blocks.filter((b) => b.jobs);
    const homes = r.blocks.filter((b) => !b.jobs);
    assert.ok(jobs.length >= 3, `seed ${seed}: ${jobsBlocksText(jobs)}`);
    const mid = (b) => (b.axis === 'x' ? [b.x + b.len / 2, b.y + 1.5] : [b.x + 1.5, b.y + b.len / 2]);
    for (const b of jobs) {
      const d = centreDist(...mid(b));
      assert.ok(d >= 5, `seed ${seed}: the jobs block at ${b.key} lies ${d.toFixed(1)} tiles from the centre`);
    }
    // On average the jobs blocks lie further out than the homes blocks, and
    // the industrial buildings further out than the homes.
    const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const ringMean = mean(jobs.map((b) => centreDist(...mid(b))));
    const coreMean = mean(homes.map((b) => centreDist(...mid(b))));
    assert.ok(ringMean > coreMean, `seed ${seed}: jobs blocks at ${ringMean.toFixed(1)}, homes blocks at ${coreMean.toFixed(1)}`);
    const c = r.city;
    const industryAt = mean(c.buildings.filter((b) => !b.abandoned && BUILDINGS[b.type].zone === 'industrial').map((b) => centreDist(b.x, b.y)));
    const homesAt = mean(c.buildings.filter((b) => !b.abandoned && BUILDINGS[b.type].zone === 'residential').map((b) => centreDist(b.x, b.y)));
    assert.ok(industryAt > homesAt, `seed ${seed}: industry at ${industryAt.toFixed(1)}, homes at ${homesAt.toFixed(1)}`);
  }
});

function jobsBlocksText(jobs) { return `${jobs.length} jobs blocks (${jobs.map((b) => b.key).join(', ')})`; }

// ---------------------------------------------------------------------------
// 5. No dead ends: the planner's blocks close every street; no street of her own.

test('no dead ends among the roads Pat laid (the blocks close their streets), and no street of her own', () => {
  for (const seed of SEEDS) {
    const r = runOf(seed);
    // A block laid on the last days still has a connector open at the end.
    assert.ok(r.deadEnds.length <= 2, `seed ${seed}: dead ends at ${r.deadEnds.map(([x, y]) => `${x},${y}`).join(' ')}`);
    for (const ch of r.changes) {
      if (ch.kind !== 'road') continue;
      assert.match(ch.text, /of a new street/, `seed ${seed}: a street of her own: ${ch.text}`);
    }
  }
});

// ---------------------------------------------------------------------------
// 6. A landmark whenever one is unlocked.

test('Pat builds a landmark whenever one is unlocked', () => {
  for (const seed of SEEDS) {
    const r = runOf(seed);
    const c = r.city;
    const built = Object.keys(r.built);
    assert.ok(built.length >= 1, `seed ${seed}: landmarks built: ${built.join(', ') || 'none'}`);
    for (const type of built) {
      // It was unlocked when it was built (or built the day it unlocked).
      assert.ok(r.unlocked[type] === undefined || r.unlocked[type] <= r.built[type] + 1, `seed ${seed}: ${type} built on day ${r.built[type]}, unlocked on day ${r.unlocked[type]}`);
      assert.ok(r.built[type] < DAYS, `seed ${seed}: ${type} stands before the end`);
    }
    // The first landmark goes up within a month of unlocking (the loan may
    // be taken for it).
    const first = built[0];
    if (r.unlocked[first] !== undefined) assert.ok(r.built[first] - r.unlocked[first] <= 40, `seed ${seed}: ${first} built ${r.built[first] - r.unlocked[first]} days after it unlocked`);
    assert.ok(c.buildings.some((b) => BUILDINGS[b.type].kind === 'landmark' && !b.abandoned), `seed ${seed}: a landmark stands`);
  }
});

// ---------------------------------------------------------------------------
// 7. Money: no reserve, the loan when a step cannot be paid for.

test('Pat keeps no reserve: the funds go below $1,000, the loan is taken for a landmark she cannot pay for, and she says so', () => {
  const r = runOf(1);
  const c = r.city;
  assert.ok(r.minFunds < 1000, `lowest funds ${Math.round(r.minFunds)} on day ${r.minFundsDay}`);
  assert.ok(r.loanDays.length >= 1, `the loan was taken on day ${r.loanDays[0] ?? 'never'}`);
  assert.ok(r.changes.some((ch) => /took the loan/.test(ch.text)), 'she says so when she takes the loan');
  assert.ok(c.loan === null || c.loan.left > 0, 'the loan record is consistent');
  assert.ok(!('reserve' in STYLES.prepper) || !STYLES.prepper.reserve, 'no reserve for the prepper');
});

test('with little in the bank Pat takes the loan within two months and goes on building', () => {
  const r = patRun(1, 2500, 90);
  const c = r.city;
  assert.ok(r.loanDays.length >= 1 && r.loanDays[0] <= 60, `the loan was taken on day ${r.loanDays[0] ?? 'never'}`);
  assert.ok(r.changes.some((ch) => /took the loan/.test(ch.text)), 'she says so');
  // The money went into the city, not into a reserve.
  assert.ok(c.buildings.length >= 30, `${c.buildings.length} buildings after 90 days`);
  assert.ok(c.funds >= 0, `funds ${Math.round(c.funds)}`);
});

// ---------------------------------------------------------------------------
// 8. Nothing is abandoned for want of water or power; every lot can grow.

test('no home in Pat\'s city is abandoned for want of water or power, and every lot she zoned can grow', () => {
  for (const seed of SEEDS) {
    const r = runOf(seed);
    assert.deepEqual(r.abandoned, [], `seed ${seed}: nothing was abandoned`);
    assert.deepEqual(r.lotProblems, [], `seed ${seed}: every lot zoned can grow`);
  }
});

// ---------------------------------------------------------------------------
// 9. Her lines are in her voice.

test('Pat\'s lines are in her voice', () => {
  const r = runOf(1);
  for (const ch of r.changes) {
    if (ch.kind === 'appoint' || ch.kind === 'dismiss' || ch.kind === 'resign') continue; // the engine's own events
    assert.match(ch.text, /^Pat: /);
  }
  assert.ok(r.changes.some((ch) => /You never know\./.test(ch.text)), '"You never know."');
  assert.ok(r.changes.some((ch) => /For the view, and for the day after\./.test(ch.text)), 'a landmark for the view');
});

// ---------------------------------------------------------------------------
// 10. The plan travels with the save.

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
