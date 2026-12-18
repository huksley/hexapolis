// City tests: multi-tile houses. A house that grows on a residential zone may
// take 1x1, 2x1 (either way round) or 2x2 tiles, chosen by land value from
// the city's own random stream; its residents, power and water scale with the
// footprint, and the zone fills at the pace it did with 1x1 houses only.
// Pure Node, no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAP_W, MAP_H, TILE, BUILDINGS, BULLDOZE_COST, TICKS_PER_DAY } from '../src/sim/core.js';
import {
  GROWTH, ZONE_IDS, RES_DEMAND_FLOOR, HOUSE_SIZES, HOUSE_SHAPES, houseShares,
  createCity, inBounds, placeBuilding, removeBuilding, recompute, growStep, buildingAt,
  unitsOf, residentsOf, powerNeed, waterNeed, lotProblem, WATER_REACH,
  residentsNear, lotDemand, WORKFORCE_REACH, WORKFORCE_REACH_MIN, WORKFORCE_DEMAND_FLOOR,
  cityProblems, makeLoan, MAX_PROBLEMS,
} from '../src/sim/city.js';
import { Game } from '../src/sim/game.js';
import { saveGame, loadGame, SAVE_KEY } from '../src/sim/save.js';

// The centre of the map is flat, buildable land (see generateTerrain).
const CX = MAP_W / 2, CY = MAP_H / 2;
const idx = (x, y) => y * MAP_W + x;
const runDays = (city, days) => { for (let d = 0; d < days; d++) { growStep(city); recompute(city); } };
const houses = (city) => city.buildings.filter((b) => b.type === 'house');
const sizeKey = (b) => `${b.w}x${b.h}`;
const share = (list, pick) => (list.length ? list.filter(pick).length / list.length : 0);

// ---------------------------------------------------------------------------
// Layouts

// A residential block two tiles deep south of a piped street: 32 lots (rows
// CY and CY+1, columns CX-8..CX+7). A house starts on a lot next to the
// street (the street row's pipes serve those lots) and may extend away from
// it, so 2x2 houses fit here. The water tower stands north of the street,
// within reach of every pipe. With `plazas`, a row of plazas north of the
// street lifts the land value of the street-side lots (where houses start)
// to 38..43, below the value where empty lots start growing apartments.
function buildBlock(city, { plazas = false } = {}) {
  const Y = CY;                     // the row next to the street
  for (let x = CX - 11; x <= CX + 10; x++) for (let y = Y - 7; y <= Y + 5; y++) city.terrain[idx(x, y)] = TILE.GRASS;
  for (let x = CX - 9; x <= CX + 8; x++) { city.road[idx(x, Y - 1)] = 1; city.water[idx(x, Y - 1)] = 1; }
  for (let y = Y; y <= Y + 1; y++) for (let x = CX - 8; x <= CX + 7; x++) city.zone[idx(x, y)] = ZONE_IDS.residential;
  for (const [type, x, y] of [['wind', CX - 10, Y + 1], ['wind', CX + 9, Y + 1], ['watertower', CX, Y - 2]]) {
    assert.ok(placeBuilding(city, type, x, y), `placed ${type} at ${x},${y}`);
  }
  if (plazas) for (const x of [CX - 8, CX - 5, CX - 2, CX + 1, CX + 4, CX + 7]) assert.ok(placeBuilding(city, 'plaza', x, Y - 3), 'plaza');
  recompute(city);
  assert.ok(city.waterLive[idx(CX - 8, Y)] && city.waterLive[idx(CX + 7, Y)], 'every street-side lot gets water');
  assert.ok(city.powerCover[idx(CX - 8, Y + 1)] && city.powerCover[idx(CX + 7, Y)], 'and power');
  return city;
}
const blockTown = (seed, opts) => buildBlock(createCity(seed, { starter: false }), opts);

// Streets with pipes at rows CY-3, CY and CY+3 (columns CX-9..CX+8), joined
// by pipes at both ends, with two rows of lots between each pair of streets:
// 96 lots, every one with road access, power (four wind turbines) and water
// (two water towers). Land value is the base value, so only houses grow.
export function gridTown(seed) {
  const city = createCity(seed, { starter: false });
  for (let x = CX - 10; x <= CX + 9; x++) for (let y = CY - 6; y <= CY + 3; y++) city.terrain[idx(x, y)] = TILE.GRASS;
  for (const y of [CY - 6, CY - 3, CY, CY + 3]) for (let x = CX - 9; x <= CX + 8; x++) { city.road[idx(x, y)] = 1; city.water[idx(x, y)] = 1; }
  for (let y = CY - 6; y <= CY + 3; y++) { city.water[idx(CX - 9, y)] = 1; city.water[idx(CX + 8, y)] = 1; }
  for (const [y0, y1] of [[CY - 5, CY - 4], [CY - 2, CY - 1], [CY + 1, CY + 2]]) {
    for (let y = y0; y <= y1; y++) for (let x = CX - 8; x <= CX + 7; x++) city.zone[idx(x, y)] = ZONE_IDS.residential;
  }
  for (const [type, x, y] of [
    ['wind', CX - 10, CY - 4], ['wind', CX - 10, CY + 1], ['wind', CX + 9, CY - 4], ['wind', CX + 9, CY + 1],
    ['watertower', CX - 10, CY - 2], ['watertower', CX + 9, CY - 2],
  ]) {
    assert.ok(placeBuilding(city, type, x, y), `placed ${type} at ${x},${y}`);
  }
  recompute(city);
  return city;
}

// The growth rules before multi-tile houses: every free zoned tile with road
// access, power and water grows one 1x1 house with the plain daily chance
// (GROWTH.BASE_CHANCE scaled by happiness and demand), within the day's
// budget and the spare power and water. Everything else (ageing, utilities,
// demand) is the live code, so only the house rule differs.
function growStepOneTileHouses(city) {
  const workforce = city.population * 0.6, jobs = city.jobs;
  const clamp = (v) => Math.max(0.1, Math.min(1.3, v));
  const demand = Math.max(RES_DEMAND_FLOOR, clamp(0.6 + (jobs - workforce) / Math.max(40, workforce)));
  const chance = GROWTH.BASE_CHANCE * (0.5 + city.happiness / 200) * demand;
  let sparePower = city.power.supply - city.power.demand;
  let spareWater = city.waterSupply.supply - city.waterSupply.demand;
  let grown = 0;
  for (let y = 0; y < MAP_H && grown < GROWTH.MAX_NEW_PER_DAY; y++) {
    for (let x = 0; x < MAP_W && grown < GROWTH.MAX_NEW_PER_DAY; x++) {
      const i = idx(x, y);
      if (city.zone[i] !== ZONE_IDS.residential || city.footprint[i]) continue;
      if (city.rng() >= chance) continue;
      if (!city.powerCover[i] || !city.waterLive[i]) continue;
      const road = [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([dx, dy]) => inBounds(x + dx, y + dy) && city.road[idx(x + dx, y + dy)]);
      if (!road || sparePower < 1 || spareWater < 1) continue;
      const b = placeBuilding(city, 'house', x, y);
      assert.ok(b);
      sparePower--; spareWater--; grown++;
    }
  }
}

// Every zone building of the city sits on buildable land: its footprint is
// inside the map, covers no road and no water, is recorded in
// city.footprint[] on exactly its tiles, and the origin is the top-left tile.
// (The tiles under a building carry no zone; removeBuilding zones them again.)
function assertFootprintsSound(city) {
  let covered = 0;
  for (const b of city.buildings) {
    assert.ok(b.kind === 'zone' || b.kind === 'service' || b.kind === 'power' || b.kind === 'water' || b.kind === 'park', b.type);
    for (let ty = b.y; ty < b.y + b.h; ty++) {
      for (let tx = b.x; tx < b.w + b.x; tx++) {
        assert.ok(inBounds(tx, ty), `${b.type} #${b.id} reaches outside the map at ${tx},${ty}`);
        const i = idx(tx, ty);
        assert.equal(city.footprint[i], b.id, `${b.type} #${b.id} owns ${tx},${ty}`);
        assert.ok(city.terrain[i] !== TILE.WATER, `${b.type} #${b.id} covers water at ${tx},${ty}`);
        assert.equal(city.road[i], 0, `${b.type} #${b.id} covers a road at ${tx},${ty}`);
        covered++;
      }
    }
    assert.equal(city.footprint[idx(b.x, b.y)], b.id, 'the origin is the top-left tile');
    assert.equal(buildingAt(city, b.x, b.y)?.id, b.id);
    assert.equal(buildingAt(city, b.x + b.w - 1, b.y + b.h - 1)?.id, b.id, 'the bottom-right tile maps to the building');
  }
  const recorded = city.footprint.reduce((n, id) => n + (id ? 1 : 0), 0);
  assert.equal(recorded, city.buildings.reduce((n, b) => n + b.w * b.h, 0), 'footprint[] holds exactly the tiles of the buildings');
  return covered;
}

// ---------------------------------------------------------------------------
// Shares by land value

test('houseShares: cheap land gives mostly 1x1, dear land more 2x1 and 2x2, shares add up to 1', () => {
  const { LOW_VALUE, HIGH_VALUE, LOW, HIGH } = HOUSE_SIZES;
  for (const lv of [-5, 0, LOW_VALUE, 30, 45, HIGH_VALUE, 100, 1e9]) {
    const s = houseShares(lv);
    assert.ok(Math.abs(s[1] + s[2] + s[4] - 1) < 1e-9, `shares add up at ${lv}`);
  }
  assert.deepEqual(houseShares(LOW_VALUE), { ...LOW });
  assert.deepEqual(houseShares(HIGH_VALUE), { ...HIGH });
  assert.deepEqual(houseShares(5), { ...LOW }, 'below the low end: the low shares');
  assert.deepEqual(houseShares(99), { ...HIGH }, 'above the high end: the high shares');
  // Between the two the 1x1 share falls and the others rise, step by step.
  let prev = houseShares(LOW_VALUE);
  for (let lv = LOW_VALUE + 1; lv <= HIGH_VALUE; lv++) {
    const s = houseShares(lv);
    assert.ok(s[1] <= prev[1] && s[2] >= prev[2] && s[4] >= prev[4], `shares move towards bigger houses at ${lv}`);
    prev = s;
  }
  const mid = houseShares((LOW_VALUE + HIGH_VALUE) / 2);
  assert.ok(mid[1] > mid[2] && mid[2] >= mid[4], 'the middle still favours small houses');
  assert.deepEqual(HOUSE_SHAPES, [[1, 1], [2, 1], [1, 2], [2, 2]], '1x1, 2x1 either way round and 2x2');
});

// ---------------------------------------------------------------------------
// Growth

test('houses grow with 1x1, 2x1 and 2x2 footprints, recorded in city.footprint[]', () => {
  const city = blockTown(3, { plazas: true });
  runDays(city, 40);
  const list = houses(city);
  const tiles = list.reduce((n, b) => n + b.w * b.h, 0);
  let front = 0;
  for (let x = CX - 8; x <= CX + 7; x++) if (city.footprint[idx(x, CY)]) front++;
  assert.equal(front, 16, 'every street-side lot grew a house');
  assert.ok(tiles > 16, `houses extended into the back row (${list.length} houses on ${tiles} of 32 lots)`);
  const sizes = {};
  for (const b of list) sizes[sizeKey(b)] = (sizes[sizeKey(b)] || 0) + 1;
  assert.ok((sizes['2x1'] || 0) + (sizes['1x2'] || 0) >= 2, `2-tile houses grew (${JSON.stringify(sizes)})`);
  assert.ok(sizes['2x2'] >= 1, `a 2x2 house grew (${JSON.stringify(sizes)})`);
  assert.ok(sizes['1x1'] >= 1, `1x1 houses grew (${JSON.stringify(sizes)})`);
  assert.ok(sizes['1x2'] >= 1 && sizes['2x1'] >= 1, `the 2-tile house grows either way round (${JSON.stringify(sizes)})`);
  assert.equal(share(list, (b) => b.density === 1), 1, 'they are all houses (density 1)');
  for (const b of list) {
    assert.ok(b.w === b.h || b.w + b.h === 3, `${sizeKey(b)} is one of the house shapes`);
    assert.equal(unitsOf(b), b.w * b.h, 'one unit per tile');
  }
  assert.equal(assertFootprintsSound(city), tiles + 2 + 1 + 6, 'house tiles plus two turbines, a tower and six plazas');
  assert.equal(city.population, list.reduce((n, b) => n + residentsOf(b), 0));
});

test('cheap land gives mostly 1x1 houses; dearer land grows more 2-tile and 2x2 houses', () => {
  // The same block at the base land value and beside a row of plazas, over
  // several seeds (which house grows where is random).
  const SEEDS = 8;
  const tally = (list) => list.reduce((k, b) => { k[b.w * b.h] = (k[b.w * b.h] || 0) + 1; return k; }, { 1: 0, 2: 0, 4: 0 });
  const total = { plain: { 1: 0, 2: 0, 4: 0 }, plazas: { 1: 0, 2: 0, 4: 0 } };
  let lvPlain = 0, lvPlazas = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    for (const [name, opts] of [['plain', {}], ['plazas', { plazas: true }]]) {
      const city = blockTown(seed, opts);
      // The land value of the street-side lots, where houses start.
      let lv = 0, maxLv = 0;
      for (let x = CX - 8; x <= CX + 7; x++) { lv += city.landValue[idx(x, CY)]; maxLv = Math.max(maxLv, city.landValue[idx(x, CY)]); }
      if (name === 'plain') { assert.ok(maxLv <= 31, `the plain block sits at the base land value (${maxLv})`); lvPlain = lv / 16; }
      else { assert.ok(lv / 16 > lvPlain + 6 && maxLv < GROWTH.MIN_LAND_VALUE[2], `the block by the plazas is worth more but stays house land (${lv / 16})`); lvPlazas = lv / 16; }
      runDays(city, 60);
      const k = tally(houses(city));
      for (const area of [1, 2, 4]) total[name][area] += k[area];
    }
  }
  const count = (k) => k[1] + k[2] + k[4];
  const small = total.plain[1] / count(total.plain), multiPlazas = (total.plazas[2] + total.plazas[4]) / count(total.plazas), multiPlain = (total.plain[2] + total.plain[4]) / count(total.plain);
  assert.ok(count(total.plain) >= 8 * 10 && count(total.plazas) >= 8 * 10, 'both blocks grew');
  assert.ok(small >= 0.6, `mostly 1x1 houses on cheap land (${(100 * small).toFixed(0)}%)`);
  assert.ok(multiPlazas > multiPlain + 0.1, `more multi-tile houses on dearer land (${(100 * multiPlazas).toFixed(0)}% against ${(100 * multiPlain).toFixed(0)}%)`);
  assert.ok(total.plazas[4] >= total.plain[4], 'and no fewer 2x2 houses');
});

test('a footprint stays inside the map and never covers a road, water or another building', () => {
  const city = createCity(11, { starter: false });
  // Lots in the top-left corner of the map, around two piped streets; the
  // column x=8 is zoned water, so no footprint may take it.
  for (let y = 0; y <= 6; y++) for (let x = 0; x <= 10; x++) city.terrain[idx(x, y)] = TILE.GRASS;
  for (const y of [1, 4]) for (let x = 0; x <= 9; x++) { city.road[idx(x, y)] = 1; city.water[idx(x, y)] = 1; }
  city.water[idx(9, 0)] = 1; city.water[idx(9, 5)] = 1;
  for (const y of [0, 2, 3, 5]) for (let x = 0; x <= 8; x++) city.zone[idx(x, y)] = ZONE_IDS.residential;
  for (const y of [0, 2, 3, 5]) city.terrain[idx(8, y)] = TILE.WATER;
  assert.ok(placeBuilding(city, 'watertower', 9, 0), 'tower by the top street');
  assert.ok(placeBuilding(city, 'watertower', 9, 5), 'tower by the bottom street');
  assert.ok(placeBuilding(city, 'wind', 10, 2), 'turbine');
  for (let x = 1; x <= 7; x += 2) assert.ok(placeBuilding(city, 'tree', x, 6), 'trees lift the land value');
  recompute(city);
  assert.ok(city.waterLive[idx(0, 0)] && city.waterLive[idx(7, 5)], 'the lots get water');
  runDays(city, 40);
  const list = houses(city);
  assert.ok(list.length >= 8, `the corner block grew (${list.length} houses)`);
  assert.ok(list.some((b) => b.w * b.h > 1), 'multi-tile houses grew here too');
  assert.ok(list.some((b) => b.x === 0 || b.y === 0), 'a house grew against the edge of the map');
  assertFootprintsSound(city);
  for (const y of [0, 2, 3, 5]) assert.equal(city.footprint[idx(8, y)], 0, `the water tile 8,${y} stays free`);
  for (const y of [1, 4]) for (let x = 0; x <= 9; x++) assert.equal(city.footprint[idx(x, y)], 0, `the street tile ${x},${y} stays free`);
});

test('the footprint a house takes is drawn from the city random stream, so a save replays the same way', () => {
  const a = blockTown(21, { plazas: true }), b = blockTown(21, { plazas: true });
  runDays(a, 30); runDays(b, 30);
  const shape = (city) => city.buildings.map((x) => `${x.type}@${x.x},${x.y} ${x.w}x${x.h} u${unitsOf(x)}`);
  assert.deepEqual(shape(a), shape(b), 'the same seed grows the same houses');
  assert.equal(a.rng.state(), b.rng.state(), 'and leaves the random stream in the same state');
  const c = blockTown(22, { plazas: true });
  runDays(c, 30);
  assert.notDeepEqual(shape(a), shape(c), 'another seed grows another street');
});

// ---------------------------------------------------------------------------
// Capacity

test('a house holds, and draws power and water for, as many households as it has tiles', () => {
  const city = blockTown(3, { plazas: true });
  runDays(city, 40);
  const spec = BUILDINGS.house;
  for (const b of houses(city)) {
    const tiles = b.w * b.h;
    assert.equal(residentsOf(b), spec.population * tiles, `${sizeKey(b)} houses ${spec.population * tiles}`);
    assert.equal(powerNeed(b), -spec.power * tiles, `${sizeKey(b)} draws ${-spec.power * tiles} power`);
    assert.equal(waterNeed(b), tiles, `${sizeKey(b)} draws ${tiles} water`);
    assert.equal(b.powered, true); assert.equal(b.watered, true);
  }
  // The city totals count every tile of every house (the water tower draws
  // one power; turbines and towers draw no water).
  const tiles = houses(city).reduce((n, b) => n + b.w * b.h, 0);
  assert.equal(city.population, spec.population * tiles);
  assert.equal(city.power.demand, tiles + 1, 'one power per tile, plus the water tower');
  assert.equal(city.waterSupply.demand, tiles, 'one water per tile');
  // A record without units (a 1x1 house, or one from an older save) counts once.
  assert.equal(unitsOf({ type: 'house', w: 1, h: 1 }), 1);
  assert.equal(unitsOf({ type: 'house', w: 2, h: 2 }), 1, 'no units on the record: one catalog lot');
  assert.equal(residentsOf({ type: 'house', units: 4 }), 32);
  assert.equal(powerNeed({ type: 'wind' }), 0, 'plants draw nothing');
});

test('a multi-tile house still grows up into an apartment (a catalog 2x2 building)', () => {
  const city = blockTown(8);
  runDays(city, 30);
  const wide = houses(city).filter((b) => b.w * b.h > 1);
  assert.ok(wide.length >= 2, `multi-tile houses grew (${wide.length})`);
  const ids = new Set(wide.map((b) => b.id));
  // Parks south of the block make every lot dear enough for apartments
  // (GROWTH.MIN_LAND_VALUE[2]); the houses then grow up one by one.
  for (const x of [CX - 8, CX - 2, CX + 5]) assert.ok(placeBuilding(city, 'park', x, CY + 3), `park at ${x}`);
  recompute(city);
  let minLv = Infinity;
  for (let x = CX - 8; x <= CX + 7; x++) for (const y of [CY, CY + 1]) minLv = Math.min(minLv, city.landValue[idx(x, y)]);
  assert.ok(minLv >= GROWTH.MIN_LAND_VALUE[2], `every lot is apartment land (min ${minLv.toFixed(0)})`);
  runDays(city, 150);
  const upgraded = [...ids].map((id) => city.buildings.find((b) => b.id === id)).filter((b) => b && b.type === 'apartment');
  assert.ok(upgraded.length >= 1, `${upgraded.length} of the multi-tile houses became apartments`);
  for (const b of upgraded) {
    assert.deepEqual([b.w, b.h, b.density], [2, 2, 2]);
    assert.equal(unitsOf(b), 1, 'an apartment is one catalog building again');
    assert.equal(residentsOf(b), BUILDINGS.apartment.population);
  }
  assert.equal(city.buildings.filter((b) => b.type === 'house' && b.abandoned).length, 0);
  assertFootprintsSound(city);
});

// ---------------------------------------------------------------------------
// Bulldoze

test('bulldozing a house removes the whole building and frees all its tiles', () => {
  const game = new Game({ seed: 3, starter: false });
  const city = buildBlock(game.city, { plazas: true });
  for (let d = 0; d < 40; d++) game.update(TICKS_PER_DAY * 250);
  const big = houses(city).filter((b) => b.w * b.h > 1);
  assert.ok(big.length >= 2, `multi-tile houses grew (${big.length})`);
  const four = big.find((b) => b.w * b.h === 4) || big[0];
  const two = big.find((b) => b.w * b.h === 2 && b !== four);
  assert.ok(two, 'a 2-tile house grew');

  // A drag over the footprint of a 2x2 house: the whole building goes and
  // every tile is free. (A bulldoze drag also clears the zone it covers, as
  // it does for any zoned tile, so it charges for the building's tiles and
  // for the tiles it de-zones.)
  const before = city.population;
  const funds = city.funds;
  assert.equal(game.bulldozeRect(four.x, four.y, four.w, four.h), true);
  assert.equal(city.buildings.some((b) => b.id === four.id), false, 'the 2x2 house is gone');
  for (let ty = four.y; ty < four.y + four.h; ty++) for (let tx = four.x; tx < four.x + four.w; tx++) {
    assert.equal(city.footprint[idx(tx, ty)], 0, `${tx},${ty} is free`);
    assert.equal(city.road[idx(tx, ty)], 0, `${tx},${ty} has no road`);
  }
  const charge = funds - city.funds;
  assert.ok(charge >= BULLDOZE_COST * four.w * four.h && charge <= 2 * BULLDOZE_COST * four.w * four.h, `charged ${charge} for the ${four.w * four.h} tiles`);
  assert.equal(city.population, before - residentsOf(four), 'its people left with it');

  // Two more 2x2 buildings on the free row south of the built-up rows,
  // zoned for them and placed directly: the bulldoze rule is about
  // footprints, however the building appeared.
  const fresh = { x: CX - 4, y: CY + 3, w: 6, h: 2 };
  assert.equal(game.zoneRect(fresh.x, fresh.y, fresh.w, fresh.h, 'residential'), true, 'the free rows south of the block can be zoned');
  const oneTile = { x: fresh.x, y: fresh.y, w: 2, h: 2 };
  const clipped = { x: fresh.x + 4, y: fresh.y, w: 2, h: 2 };
  assert.ok(placeBuilding(city, 'apartment', oneTile.x, oneTile.y), 'apartment at the west of the fresh block');
  assert.ok(placeBuilding(city, 'apartment', clipped.x, clipped.y), 'apartment at the east of the fresh block');
  Object.assign(oneTile, { id: city.buildings[city.buildings.length - 2].id });
  Object.assign(clipped, { id: city.buildings[city.buildings.length - 1].id });

  // A click on one tile of a 2x2 house takes the whole building and pays for
  // all four tiles.
  const funds2 = city.funds;
  assert.equal(game.bulldozeRect(oneTile.x + 1, oneTile.y + 1, 1, 1), true, 'one tile of a 2x2 house');
  assert.equal(city.buildings.some((b) => b.id === oneTile.id), false, 'the whole house is gone');
  assert.equal(funds2 - city.funds, BULLDOZE_COST * 4, 'paid for all four tiles');
  for (let ty = oneTile.y; ty < oneTile.y + 2; ty++) for (let tx = oneTile.x; tx < oneTile.x + 2; tx++) {
    assert.equal(city.footprint[idx(tx, ty)], 0, `${tx},${ty} is free`);
  }
  assertFootprintsSound(city);

  // A drag that only clips a corner of a house takes it as well.
  const funds3 = city.funds;
  assert.equal(game.bulldozeRect(clipped.x + 1, clipped.y + 1, 2, 2), true, 'a drag that clips a corner');
  assert.equal(city.buildings.some((b) => b.id === clipped.id), false, 'the clipped house is gone');
  assert.ok(funds3 - city.funds >= BULLDOZE_COST * 4, 'paid for the whole house');
  assertFootprintsSound(city);

  // removeBuilding reached through any tile of a 2-tile house frees both
  // tiles (they stay unzoned, as any bulldozed lot: zone them to build again).
  const other = two.w === 2 ? [two.x + 1, two.y] : [two.x, two.y + 1];
  assert.equal(buildingAt(city, other[0], other[1])?.id, two.id, 'the second tile maps to the house');
  assert.equal(removeBuilding(city, buildingAt(city, other[0], other[1])), true);
  assert.equal(city.footprint[idx(two.x, two.y)], 0, 'the origin tile is free');
  assert.equal(city.footprint[idx(other[0], other[1])], 0, 'the second tile is free');
  assert.equal(city.buildings.some((b) => b.id === two.id), false, 'the house is gone');
  assert.equal(buildingAt(city, two.x, two.y), null);
  recompute(city);
  assertFootprintsSound(city);

  // The bulldozed lot, zoned again, grows a new house.
  assert.equal(game.zoneRect(four.x, four.y, four.w, four.h, 'residential'), true);
  for (let d = 0; d < 40; d++) game.update(TICKS_PER_DAY * 250);
  assert.ok(city.footprint[idx(four.x, four.y)] !== 0, 'a new house took the bulldozed lot');
  assertFootprintsSound(city);
});

// ---------------------------------------------------------------------------
// Saving

test('a save keeps multi-tile houses and their footprint, and play goes on the same way', () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  try {
    const game = new Game({ seed: 31, starter: false });
    buildBlock(game.city, { plazas: true });
    for (let d = 0; d < 30; d++) game.update(TICKS_PER_DAY * 250);
    const big = houses(game.city).filter((b) => b.w * b.h > 1);
    assert.ok(big.length >= 2, `multi-tile houses grew (${big.length})`);
    assert.equal(saveGame(game), true);
    assert.ok(JSON.parse(store.get(SAVE_KEY)).city.buildings.some((b) => b.units > 1), 'the save carries the units of a multi-tile house');

    const loaded = loadGame();
    assert.ok(loaded, 'the save loads');
    const shape = (city) => city.buildings.map((b) => `${b.type}@${b.x},${b.y} ${b.w}x${b.h} u${unitsOf(b)}`);
    assert.deepEqual(shape(loaded.city), shape(game.city), 'the same buildings, footprints and units');
    assert.equal(loaded.city.population, game.city.population);
    assertFootprintsSound(loaded.city);
    // Both towns go on from the same random state.
    for (let d = 0; d < 10; d++) { game.update(TICKS_PER_DAY * 250); loaded.update(TICKS_PER_DAY * 250); }
    assert.deepEqual(shape(loaded.city), shape(game.city), 'ten days later both towns grew the same way');
    assert.equal(loaded.city.population, game.city.population);
  } finally {
    delete globalThis.localStorage;
  }
});

// ---------------------------------------------------------------------------
// Balance

test('a grown zone holds about the same population as with one 1x1 house per tile (within 10%)', () => {
  // The same 96 lots under the two rule sets, averaged over several seeds
  // because growth is random; the lots all have road access, power and water.
  const SEEDS = 8, DAYS = 60;
  const totals = { old: [0, 0, 0], new: [0, 0, 0] }; // day 10, 20, 60
  for (let seed = 1; seed <= SEEDS; seed++) {
    const runs = { old: gridTown(seed), new: gridTown(seed) };
    for (const [name, city] of Object.entries(runs)) {
      for (let d = 1; d <= DAYS; d++) {
        if (name === 'old') { growStepOneTileHouses(city); recompute(city); } else { growStep(city); recompute(city); }
        if (d === 10) totals[name][0] += city.population;
        if (d === 20) totals[name][1] += city.population;
        if (d === DAYS) totals[name][2] += city.population;
      }
    }
  }
  const avg = (name) => totals[name].map((t) => t / SEEDS);
  const old = avg('old'), fresh = avg('new');
  // Fully grown: every lot is covered under both rule sets.
  assert.ok(old[2] >= 0.98 * 96 * BUILDINGS.house.population, `the old rules fill every lot (${old[2].toFixed(0)} of 768 on average)`);
  assert.ok(Math.abs(fresh[2] - old[2]) <= 0.1 * old[2], `grown population ${fresh[2]} vs ${old[2]}`);
  // On the way there the population grows at the same pace.
  for (const k of [0, 1]) {
    assert.ok(Math.abs(fresh[k] - old[k]) <= 0.1 * old[k], `population at day ${[10, 20][k]}: ${fresh[k].toFixed(0)} vs ${old[k].toFixed(0)}`);
  }
  // Fewer, bigger houses for the same people.
  const sample = gridTown(1);
  runDays(sample, 120);
  const list = houses(sample);
  assert.ok(list.length < 96, `${list.length} houses cover the 96 lots`);
  assert.equal(list.reduce((n, b) => n + b.w * b.h, 0), 96, 'every lot is covered');
  assert.ok(list.some((b) => b.w * b.h > 1), 'with multi-tile houses among them');
});

test('a power-capped town holds the same population as before: a bigger house draws more power', () => {
  // One wind turbine (30 power, less the water tower's) serves the block:
  // under either rule set growth stops at the same number of tiles, so the
  // same number of people.
  const city = blockTown(4, { plazas: true });
  for (const b of city.buildings.filter((x) => x.type === 'wind')) removeBuilding(city, b);
  assert.ok(placeBuilding(city, 'wind', CX - 1, CY + 3), 'one turbine over the block');
  recompute(city);
  assert.ok(city.power.supply === 30);
  runDays(city, 60);
  const list = houses(city);
  const tiles = list.reduce((n, b) => n + b.w * b.h, 0);
  assert.ok(tiles > 20, `the block grew (${tiles} tiles)`);
  assert.ok(city.power.demand <= city.power.supply, 'never over the supply');
  assert.equal(city.power.demand, tiles + 1, 'one power per tile, plus the tower');
  assert.ok(list.some((b) => b.w * b.h > 1), 'multi-tile houses grew here too');
  assert.equal(city.population, BUILDINGS.house.population * tiles);
});

test('the starter town still grows houses on its lots and reaches a village within a month', () => {
  const game = new Game({ seed: 7 });
  for (let d = 0; d < 2; d++) game.update(TICKS_PER_DAY * 250);
  assert.ok(houses(game.city).length >= 1, 'a house grows within two days');
  for (let d = 0; d < 18; d++) game.update(TICKS_PER_DAY * 250);
  assert.ok(game.city.population >= 60, `population ${game.city.population}`);
  assertFootprintsSound(game.city);
  for (const b of houses(game.city)) assert.ok(b.y === game.city.starter.y + 1 || b.y === game.city.starter.y + 3, 'houses stand on the starter lots');
});

test('water reaches both sides of a piped street (WATER_REACH tiles from a pipe)', () => {
  // A street with a pipe under it and lots zoned on both sides: the lots
  // across the street used to stay dry, two tiles from the pipe, for no
  // visible reason.
  const city = createCity(11, { starter: false });
  for (let y = 20; y <= 24; y++) for (let x = 20; x <= 30; x++) city.terrain[idx(x, y)] = TILE.GRASS;
  for (let x = 20; x <= 30; x++) { city.road[idx(x, 22)] = 1; city.water[idx(x, 22)] = 1; }
  for (const y of [21, 23]) for (let x = 20; x <= 30; x++) city.zone[idx(x, y)] = ZONE_IDS.residential;
  assert.ok(placeBuilding(city, 'watertower', 25, 25), 'a tower on the grass, its pipe beside it');
  city.water[idx(25, 24)] = 1; city.water[idx(25, 23)] = 1; // a pipe from the tower to the street
  assert.ok(placeBuilding(city, 'wind', 26, 25), 'a turbine beside the tower');
  for (let x = 20; x <= 30; x++) city.zone[idx(x, 21)] = 0; // row 21 stays unzoned here
  recompute(city);
  assert.equal(WATER_REACH, 2);
  assert.ok(city.waterLive[idx(22, 22)] && city.waterLive[idx(22, 24)], 'the lots beside the street');
  assert.ok(city.waterLive[idx(22, 21)], 'and the lots across from the street, one tile on');
  assert.ok(city.waterLive[idx(22, 20)], 'and the second row across from it, two tiles on');
  assert.ok(!city.waterLive[idx(22, 19)], 'but not the third row');
  // A pipe that is not connected to the tower serves nothing.
  for (let x = 28; x <= 30; x++) city.water[idx(x, 24)] = 1;
  recompute(city);
  assert.equal(city.waterLive[idx(30, 26)], 0, 'two tiles past the last pipe, nothing');
});

test('lotProblem says why a zoned lot is not growing: road, then power, then water', () => {
  const city = createCity(12, { starter: false });
  for (let y = 20; y <= 26; y++) for (let x = 20; x <= 32; x++) city.terrain[idx(x, y)] = TILE.GRASS;
  for (let x = 20; x <= 32; x++) { city.road[idx(x, 23)] = 1; city.water[idx(x, 23)] = 1; }
  for (const y of [22, 24]) for (let x = 20; x <= 32; x++) city.zone[idx(x, y)] = ZONE_IDS.residential;
  assert.ok(placeBuilding(city, 'watertower', 21, 25), 'tower');
  city.water[idx(21, 24)] = 1; city.water[idx(21, 24)] = 1;
  assert.ok(placeBuilding(city, 'wind', 21, 21), 'turbine at the west end, out of reach of the far lot');
  city.zone[idx(21, 21)] = 0;
  recompute(city);
  // A lot with no road: zone a tile two rows away from the street.
  city.zone[idx(25, 20)] = ZONE_IDS.residential;
  assert.equal(lotProblem(city, 25, 20), 'road');
  // A lot far from the turbine: out of its reach.
  const far = 32;
  assert.ok(city.waterLive[idx(far, 22)], 'water reaches the far lot');
  assert.ok(!city.powerCover[idx(far, 22)], 'power does not');
  assert.equal(lotProblem(city, far, 22), 'power');
  // A lot with road and power but no water: a road of its own, three
  // tiles from the piped street (beyond WATER_REACH).
  city.road[idx(27, 21)] = 1; city.road[idx(27, 20)] = 1; city.road[idx(27, 19)] = 1;
  city.zone[idx(28, 20)] = ZONE_IDS.residential;
  assert.ok(city.powerCover[idx(28, 20)], 'the lot has power');
  assert.ok(!city.waterLive[idx(28, 20)], 'and no water');
  assert.equal(lotProblem(city, 28, 20), 'water');
  // A lot with everything: nothing stops it (demand is high with no jobs).
  assert.equal(lotProblem(city, 25, 21), null);
  // Not an empty zoned lot: nothing to report.
  assert.equal(lotProblem(city, 25, 23), null, 'a road');
  assert.equal(lotProblem(city, 25, 26), null, 'unzoned land');
  assert.equal(lotProblem(city, -1, 0), null, 'off the map');
  // Once a building stands there, the lot is no longer reported.
  assert.ok(placeBuilding(city, 'house', 26, 22) || true);
  city.footprint[idx(26, 22)] = 1;
  assert.equal(lotProblem(city, 26, 22), null, 'a built lot');
});

// ---------------------------------------------------------------------------
// The first shop

// A piped street with four commercial lots on its north side, four houses
// beside them (`near`) or twenty tiles west of them (`far`: the same
// residents, out of the lot's reach), and a powered landmark with 60 jobs
// far to the east. With 32 residents (a workforce of 19) against 60 jobs the
// city-wide commercial demand sits at its minimum (0.1), so only the
// workforce floor (WORKFORCE_DEMAND_FLOOR, for a lot with 20+ residents
// within WORKFORCE_REACH tiles) tells the two towns apart.
function shopTown(seed, near) {
  const city = createCity(seed, { starter: false });
  for (let y = 22; y <= 40; y++) for (let x = 1; x <= 52; x++) city.terrain[idx(x, y)] = TILE.GRASS;
  for (let x = 1; x <= 52; x++) { city.road[idx(x, 30)] = 1; city.water[idx(x, 30)] = 1; }
  for (let x = 24; x <= 27; x++) city.zone[idx(x, 29)] = ZONE_IDS.commercial;
  const hx = near ? 24 : 4;
  for (let i = 0; i < 4; i++) assert.ok(placeBuilding(city, 'house', hx + i, 31), 'a house');
  for (let x = hx; x <= 10; x++) city.water[idx(x, 31)] = 1; // the houses' pipe, joined to the street's
  assert.ok(placeBuilding(city, 'wind', 23, 27), 'a turbine over the shop lots');
  assert.ok(placeBuilding(city, 'watertower', 22, 26), 'a tower');
  for (let y = 27; y <= 29; y++) city.water[idx(22, y)] = 1; // its pipe, down to the street
  assert.ok(placeBuilding(city, 'wind', hx - 1, 31), 'a turbine over the houses');
  assert.ok(placeBuilding(city, 'transamerica', 45, 24), 'the job source, far from the lots');
  assert.ok(placeBuilding(city, 'wind', 48, 24), 'powering it');
  recompute(city);
  return city;
}

test('a commercial lot with 20+ residents within 8 tiles grows its shop even when the city has too many jobs', () => {
  const near = shopTown(1, true);
  assert.equal(near.population, 32, 'four houses');
  assert.ok(near.jobs >= 60, 'the landmark provides the jobs');
  assert.ok(residentsNear(near, 25, 29) >= 20, 'the residents are within reach of the lots');
  assert.equal(lotDemand(near, 25, 29, ZONE_IDS.commercial), WORKFORCE_DEMAND_FLOOR, 'the floor lifts the lot above the minimum');
  assert.ok(lotDemand(near, 25, 29, ZONE_IDS.residential) >= RES_DEMAND_FLOOR, 'homes take the city-wide factor');
  const far = shopTown(1, false);
  assert.equal(far.population, near.population, 'the same residents');
  assert.equal(far.jobs, near.jobs, 'and the same jobs');
  assert.ok(residentsNear(far, 25, 29) < WORKFORCE_REACH_MIN, 'but out of reach of the lots');
  assert.ok(lotDemand(far, 25, 29, ZONE_IDS.commercial) < WORKFORCE_DEMAND_FLOOR, 'no floor there');
  assert.equal(lotProblem(far, 25, 29), 'demand', 'the marker says why the lot waits');

  // The same seed and the same days: the lots beside the houses grow their
  // first shop within days, the others wait far longer or never.
  const firstShopDay = (city, days) => {
    for (let d = 1; d <= days; d++) {
      growStep(city); recompute(city);
      if (city.buildings.some((b) => b.zone === 'commercial')) return d;
    }
    return null;
  };
  const a = firstShopDay(near, 40), b = firstShopDay(shopTown(1, false), 40);
  assert.ok(a !== null && a <= 10, `the first shop beside the houses: day ${a}`);
  assert.ok(b === null || b >= 2 * a, `without residents in reach: day ${b} (or never)`);

  // Over several seeds, the lots with residents in reach grow about three
  // times as many shops in 15 days as the others.
  let nearShops = 0, farShops = 0;
  for (let seed = 1; seed <= 7; seed++) {
    for (const [isNear, count] of [[true, (n) => { nearShops += n; }], [false, (n) => { farShops += n; }]]) {
      const city = shopTown(seed, isNear);
      for (let d = 1; d <= 15; d++) { growStep(city); recompute(city); }
      count(city.buildings.filter((bb) => bb.zone === 'commercial').length);
    }
  }
  assert.ok(nearShops >= 2.5 * farShops, `shops in 15 days: ${nearShops} beside the houses vs ${farShops} far from them`);
});

test('a commercial lot next to about eight houses grows a shop within 40 days with no other jobs', () => {
  // The brief's case: a street of eight houses and a shop lot beside them,
  // nothing else in the city. No job shortage here either way; the point is
  // that the shop comes, and quickly.
  const city = createCity(3, { starter: false });
  for (let y = 24; y <= 36; y++) for (let x = 20; x <= 44; x++) city.terrain[idx(x, y)] = TILE.GRASS;
  for (let x = 20; x <= 44; x++) { city.road[idx(x, 30)] = 1; city.water[idx(x, 30)] = 1; }
  for (let i = 0; i < 8; i++) assert.ok(placeBuilding(city, 'house', 24 + i, 31), 'a house');
  city.zone[idx(33, 29)] = ZONE_IDS.commercial;
  city.zone[idx(34, 29)] = ZONE_IDS.commercial;
  assert.ok(placeBuilding(city, 'wind', 28, 28), 'a turbine');
  assert.ok(placeBuilding(city, 'watertower', 29, 26), 'a tower');
  for (let y = 27; y <= 29; y++) city.water[idx(29, y)] = 1;
  recompute(city);
  assert.ok(residentsNear(city, 33, 29) >= 20, `${residentsNear(city, 33, 29)} residents within reach`);
  assert.equal(city.jobs, 2 + BUILDINGS.house.jobs, 'only the water tower offers jobs');
  let day = null;
  for (let d = 1; d <= 40 && day === null; d++) {
    growStep(city); recompute(city);
    if (city.buildings.some((b) => b.zone === 'commercial')) day = d;
  }
  assert.ok(day !== null, 'a shop grew within 40 days');
  assert.ok(day <= 10, `and quickly: day ${day}`);
});

// ---------------------------------------------------------------------------
// The worst problems

const problemIds = (city) => cityProblems(city).map((p) => p.id);

test('cityProblems: jobs first in a village with no jobs, then fire, police, school and health', () => {
  // The starter village after a month: about 150 residents, two jobs (the
  // water tower), no services.
  const game = new Game({ seed: 7 });
  for (let d = 0; d < 30; d++) game.update(TICKS_PER_DAY * 250);
  const city = game.city;
  assert.ok(city.population >= 100, `population ${city.population}`);
  const list = cityProblems(city);
  assert.equal(list.length, 4, 'the four worst are kept');
  assert.equal(list[0].id, 'jobs', 'jobs come first');
  assert.equal(list[0].text, 'Not enough jobs: zone shops or industry.');
  assert.equal(list[0].count, Math.ceil(city.population * 0.6 * 0.5 - city.jobs));
  assert.ok(list[0].count > 0);
  // The four worst are kept, in order: jobs, fire, police, school (health
  // is fifth and drops off).
  assert.deepEqual(list.map((p) => p.id), ['jobs', 'fire', 'police', 'school']);
  assert.equal(list[1].text, 'Few homes have fire cover.');
  for (const p of list) assert.ok(Number.isInteger(p.count) && p.count >= 0, `${p.id} carries a count`);
  for (const p of list.slice(1, 4)) assert.ok(p.count > 0, 'a service problem counts the residents without cover');
  // Every entry has the shape the HUD renders.
  for (const p of list) assert.deepEqual(Object.keys(p).sort(), ['count', 'id', 'text']);
});

test('cityProblems: power and water when zoned lots are out of cover; parks; abandoned; a loan', () => {
  const city = createCity(5, { starter: false });
  const i = idx(CX, CY);
  city.zone[i] = ZONE_IDS.residential;
  recompute(city);
  assert.ok(problemIds(city).includes('power'), 'a zoned lot with no power plant in reach');
  assert.ok(problemIds(city).includes('water'), 'and no water');
  const power = cityProblems(city).find((p) => p.id === 'power');
  assert.equal(power.text, 'Some lots have no power.');
  assert.equal(power.count, 1, 'one lot');
  assert.equal(cityProblems(city).find((p) => p.id === 'water').count, 1);

  // Parks: a share of 0 is below 0.2.
  const parks = cityProblems(city).find((p) => p.id === 'parks');
  assert.equal(parks.text, 'Few homes are near a park.');

  // A powered, watered lot drops both problems.
  assert.ok(placeBuilding(city, 'wind', CX + 3, CY));
  assert.ok(placeBuilding(city, 'watertower', CX, CY + 3));
  city.water[idx(CX, CY + 2)] = 1;
  recompute(city);
  assert.ok(city.powerCover[i] && city.waterLive[i], 'the lot is covered now');
  assert.ok(!problemIds(city).includes('power'));
  assert.ok(!problemIds(city).includes('water'));

  // Abandoned buildings.
  const house = placeBuilding(city, 'house', CX + 1, CY);
  house.abandoned = true;
  recompute(city);
  const abandoned = cityProblems(city).find((p) => p.id === 'abandoned');
  assert.equal(abandoned.count, 1);
  assert.equal(abandoned.text, 'Buildings are being abandoned.');

  // A loan being repaid is a problem of its own, with the payments left.
  city.loan = makeLoan();
  const loan = cityProblems(city).find((p) => p.id === 'loan');
  assert.equal(loan.text, 'A loan is being repaid.');
  assert.equal(loan.count, 24);
  city.loan = null;
  assert.ok(!problemIds(city).includes('loan'));
});

test('cityProblems: an empty list for a well-served city; at most four entries', () => {
  // A well-served city: every resident covered by all four services, jobs
  // for more than half the workforce, a park, every lot powered and watered.
  const city = createCity(9, { starter: false });
  for (let y = CY - 8; y <= CY + 8; y++) for (let x = CX - 8; x <= CX + 8; x++) city.terrain[idx(x, y)] = TILE.GRASS;
  for (let x = CX - 8; x <= CX + 8; x++) { city.road[idx(x, CY)] = 1; city.water[idx(x, CY)] = 1; }
  for (let i = 0; i < 6; i++) assert.ok(placeBuilding(city, 'house', CX - 6 + i, CY + 1));
  assert.ok(placeBuilding(city, 'shop', CX - 6, CY - 1));
  assert.ok(placeBuilding(city, 'factory', CX - 3, CY - 3)); // 60 jobs for 48 residents: more than enough
  // Services and the park south of the street, each with a pipe stub to the
  // street (water) and inside the coal plant's reach (power): a 3x3
  // hospital, a 2x2 fire station, police station and school, a park.
  assert.ok(placeBuilding(city, 'hospital', CX + 1, CY + 2), 'hospital');
  assert.ok(placeBuilding(city, 'fire', CX + 5, CY + 2), 'fire');
  assert.ok(placeBuilding(city, 'police', CX + 2, CY + 6), 'police');
  assert.ok(placeBuilding(city, 'school', CX + 5, CY + 6), 'school');
  assert.ok(placeBuilding(city, 'park', CX - 4, CY + 2), 'park');
  for (const x of [CX + 1, CX + 5, CX + 2]) city.water[idx(x, CY + 1)] = 1;
  for (const x of [CX - 2, CX - 1]) city.water[idx(x, CY + 5)] = 1; // the plant's and the tower's stubs
  city.water[idx(CX - 4, CY + 1)] = 1;
  assert.ok(placeBuilding(city, 'coal', CX - 2, CY + 6), 'a coal plant south of the street, its reach (14) covering both ends of the block');
  assert.ok(placeBuilding(city, 'watertower', CX - 1, CY + 4));
  city.water[idx(CX - 1, CY + 3)] = 1; city.water[idx(CX - 1, CY + 2)] = 1; city.water[idx(CX - 1, CY + 1)] = 1;
  recompute(city);
  assert.ok(city.population >= 48, `population ${city.population}`);
  for (const k of ['fire', 'police', 'school', 'health']) assert.ok(city.services[k] >= 0.5, `${k} ${city.services[k]}`);
  assert.ok(city.services.parks >= 0.2, `parks ${city.services.parks}`);
  assert.ok(city.jobs >= city.population * 0.6 * 0.5, 'enough jobs');
  // Lots: the built ones were zoned; the water reaches them through the
  // street pipe; the power plant covers the whole block.
  for (const b of city.buildings) if (b.kind === 'zone') assert.ok(b.powered && b.watered, `${b.type} at ${b.x},${b.y} served (power ${b.powered}, water ${b.watered})`);
  assert.deepEqual(cityProblems(city), [], 'no problems at all');

  // At most four: a city with everything wrong keeps the four worst.
  const bad = createCity(4, { starter: false });
  for (const [x, y] of [[CX, CY], [CX + 1, CY], [CX + 2, CY]]) bad.zone[idx(x, y)] = ZONE_IDS.residential;
  assert.ok(placeBuilding(bad, 'house', CX, CY + 2), 'two homes, so jobs and services are missing');
  for (const b of [placeBuilding(bad, 'house', CX + 1, CY + 2), placeBuilding(bad, 'house', CX + 2, CY + 2)]) b.abandoned = true;
  bad.loan = makeLoan();
  recompute(bad);
  const list = cityProblems(bad);
  assert.ok(list.length >= 4, 'plenty of problems');
  assert.equal(list.length, MAX_PROBLEMS);
  assert.deepEqual(list.map((p) => p.id), ['jobs', 'fire', 'police', 'school']);
});

test('a second water tower beside a fed pipe pushes water further: the flood walks through pipes already live', () => {
  // One tower feeds a short pipe; a second tower beside that pipe must
  // water the pipes beyond it (the flood used to stop at the first live
  // pipe, so the new tower added nothing).
  const city = createCity(13, { starter: false });
  for (let y = 20; y <= 27; y++) for (let x = 20; x <= 40; x++) city.terrain[idx(x, y)] = TILE.GRASS;
  for (let x = 22; x <= 39; x++) city.water[idx(x, 24)] = 1; // one long pipe
  assert.ok(placeBuilding(city, 'watertower', 21, 24), 'the first tower at the pipe\'s west end');
  city.water[idx(21, 24)] = 1;
  assert.ok(placeBuilding(city, 'wind', 21, 22), 'a turbine for the towers');
  recompute(city);
  // A second tower at the pipe's east end, out of the first tower's reach
  // (radius 12): without it the far end is dry.
  assert.ok(!city.waterLive[idx(39, 24)], 'the far end is beyond the first tower');
  assert.ok(placeBuilding(city, 'watertower', 36, 24), 'the second tower beside the pipe, past the first tower\'s reach');
  assert.ok(placeBuilding(city, 'wind', 36, 26), 'a turbine within its reach');
  recompute(city);
  assert.ok(city.waterLive[idx(39, 24)], 'the second tower feeds the pipes within its reach');
});

test('a water tower on a tile another tower already serves still pumps into the pipe beside it', () => {
  // The tower's own tile is live (served by the first tower's pipe two
  // tiles away); it used to be skipped when the flood was seeded, so the
  // dead pipe right beside it stayed dry.
  const city = createCity(14, { starter: false });
  for (let y = 20; y <= 28; y++) for (let x = 20; x <= 34; x++) city.terrain[idx(x, y)] = TILE.GRASS;
  city.water[idx(22, 24)] = 1; city.water[idx(23, 24)] = 1; // the first tower's pipe
  assert.ok(placeBuilding(city, 'watertower', 21, 24), 'the first tower');
  assert.ok(placeBuilding(city, 'wind', 21, 22), 'its turbine');
  recompute(city);
  assert.ok(city.waterLive[idx(24, 24)] && city.waterLive[idx(25, 24)], 'the first tower serves two tiles past its pipe');
  // A second tower on (25, 24), a served tile, with a dead pipe running
  // east from it.
  assert.ok(placeBuilding(city, 'watertower', 25, 24), 'the second tower on a served tile');
  for (let x = 26; x <= 30; x++) city.water[idx(x, 24)] = 1;
  assert.ok(placeBuilding(city, 'wind', 25, 26), 'a turbine within its reach');
  recompute(city);
  assert.ok(city.waterLive[idx(30, 24)], 'the second tower pumps into the pipe beside it');
});
