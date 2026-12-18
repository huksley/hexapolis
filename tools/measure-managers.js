// How well each city manager builds: the same run on several maps, with
// numbers and a map dump. The baseline before the rework is in
// docs/managers-evaluation.md.
//
//   node tools/measure-managers.js [--days 600] [--seeds 1,2,3] [--shots dir]
//
// For each seed and manager (and no manager, as the control) it starts a
// fresh game, appoints the manager, runs the days and reports: residents,
// jobs, happiness, funds, buildings by kind, how much of the map is
// developed, how many lots stand empty, whether the city kept growing in
// the last third of the run, and the shape of the streets.
import { Game } from '../src/sim/game.js';
import { EventBus, MAP_W, MAP_H, BUILDINGS, TICKS_PER_DAY } from '../src/sim/core.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const DAYS = Number(arg('--days', 600));
const SEEDS = arg('--seeds', '1,2,3').split(',').map(Number);
const SHOTS = arg('--shots', '');
const IDS = ['moolah', 'blossom', 'boris', 'prepper'];
const PARKS = new Set(['park', 'plaza', 'tree', 'promenade', 'pier']);

function measure(game) {
  const c = game.city;
  const byType = {};
  for (const b of c.buildings) byType[b.type] = (byType[b.type] || 0) + 1;
  let developed = 0, emptyLots = 0, roads = 0, deadEnds = 0, tJunctions = 0;
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      const i = y * MAP_W + x;
      if (c.road[i] || c.zone[i] || c.footprint[i]) developed++;
      if (c.zone[i] && !c.footprint[i]) emptyLots++;
      if (c.road[i]) {
        roads++;
        const m = (c.road[i - MAP_W] ? 1 : 0) | (c.road[i + 1] ? 2 : 0) | (c.road[i + MAP_W] ? 4 : 0) | (c.road[i - 1] ? 8 : 0);
        const n = (m & 1 ? 1 : 0) + (m & 2 ? 1 : 0) + (m & 4 ? 1 : 0) + (m & 8 ? 1 : 0);
        if (n <= 1) deadEnds++;
        if (n === 3) tJunctions++;
      }
    }
  }
  let sx = 0, sy = 0;
  for (const b of c.buildings) { sx += b.x; sy += b.y; }
  const n = c.buildings.length || 1;
  const dists = c.buildings.map((b) => Math.hypot(b.x - sx / n, b.y - sy / n)).sort((a, b) => a - b);
  const sum = (types) => types.reduce((a, t) => a + (byType[t] || 0), 0);
  return {
    population: c.population, jobs: c.jobs, happiness: c.happiness, funds: Math.round(c.funds),
    buildings: c.buildings.length, abandoned: c.buildings.filter((b) => b.abandoned).length,
    developedPct: Math.round(100 * developed / (MAP_W * MAP_H)), emptyLots,
    roads, deadEnds, tJunctions, spread: Math.round(dists[Math.floor(dists.length * 0.9)] || 0),
    parks: sum([...PARKS]), landmarks: sum(['transamerica', 'coit', 'ferry', 'paintedladies', 'palace', 'salesforce']),
    wind: byType.wind || 0, coal: byType.coal || 0, towers: byType.watertower || 0,
    homes: byType.house || 0, apartments: sum(['apartment', 'tower']), shops: byType.shop || 0,
    offices: sum(['office', 'mall']), industry: sum(['warehouse', 'factory', 'refinery']),
    services: sum(['fire', 'police', 'school', 'hospital']), loan: !!c.loan,
  };
}

function run(id, seed, days) {
  const bus = new EventBus();
  const notes = [];
  let abandonedEvents = 0;
  bus.on('manager', (ch) => { if (ch && ch.text) notes.push(ch.text); });
  bus.on('abandoned', () => abandonedEvents++);
  const game = new Game({ seed, bus });
  if (id) game.appointManager(id);
  const marks = {};
  const at = [Math.floor(days / 3), Math.floor(days * 2 / 3), days];
  let minFunds = game.city.funds;
  for (let d = 1; d <= days; d++) {
    game.update(TICKS_PER_DAY * 250);
    minFunds = Math.min(minFunds, game.city.funds);
    if (at.includes(d)) marks[d] = { bld: game.city.buildings.length };
  }
  const m = measure(game);
  m.minFunds = Math.round(minFunds);
  m.abandonedEvents = abandonedEvents;
  m.growthMiddleThird = marks[at[1]].bld - marks[at[0]].bld;
  m.growthLastThird = marks[days].bld - marks[at[1]].bld;
  m.steps = game.manager ? game.manager.step : 0;
  m.lastNotes = notes.slice(-3);
  return { game, m };
}

// A picture of the map: one character per tile.
export function asciiMap(city) {
  let out = '';
  for (let y = 0; y < MAP_H; y++) {
    let row = '';
    for (let x = 0; x < MAP_W; x++) {
      const i = y * MAP_W + x;
      const b = city.footprint[i] ? city.buildings.find((q) => q.id === city.footprint[i]) : null;
      row += b ? (BUILDINGS[b.type]?.kind === 'landmark' ? 'L' : b.type === 'wind' ? 'w' : b.type === 'watertower' ? 't' : PARKS.has(b.type) ? 'p' : 'B')
        : city.road[i] ? (city.bridge?.[i] ? '=' : '#')
        : city.zone[i] ? (city.zone[i] === 1 ? 'r' : city.zone[i] === 2 ? 'c' : 'i')
        : city.terrain[i] === 'water' ? '~' : '.';
    }
    out += row + '\n';
  }
  return out;
}

const rows = [];
for (const seed of SEEDS) {
  for (const id of [null, ...IDS]) {
    const { m } = run(id, seed, DAYS);
    rows.push({ seed, id: id || 'none', ...m });
  }
}
const cols = ['id', 'seed', 'population', 'jobs', 'happiness', 'funds', 'minFunds', 'buildings', 'homes', 'apartments', 'shops', 'offices', 'industry', 'parks', 'landmarks', 'services', 'wind', 'towers', 'developedPct', 'emptyLots', 'roads', 'deadEnds', 'tJunctions', 'spread', 'growthMiddleThird', 'growthLastThird', 'abandoned', 'abandonedEvents', 'loan', 'steps'];
console.log(cols.join('\t'));
for (const r of rows) console.log(cols.map((c) => r[c]).join('\t'));
for (const r of rows) console.log(`# ${r.id}/${r.seed}: ${JSON.stringify(r.lastNotes)}`);
if (SHOTS) {
  mkdirSync(SHOTS, { recursive: true });
  for (const seed of SEEDS) {
    for (const id of IDS) {
      const { game } = run(id, seed, DAYS);
      writeFileSync(join(SHOTS, `${id}-${seed}.txt`), asciiMap(game.city));
    }
  }
}
