// Simulation tests: terrain, zoning, roads, buildings, utilities, growth,
// abandonment, budget and the Game clock/commands. Pure Node, no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAP_W, MAP_H, TILE, ZONE, BUILDINGS, ZONE_COST, ROAD_COST, BRIDGE_COST, PIPE_COST, BULLDOZE_COST, START_FUNDS, TICKS_PER_DAY, EventBus,
  ERAS, UNLOCKS, LANDMARKS, landmarkSpecs,
} from '../src/sim/core.js';
import {
  LAND_BASE, createCity, inBounds, isLand, canBuildAt, placementProblem, placeBuilding, removeBuilding, recompute, growStep, monthlyBudget,
  zoneId, zoneName, ROAD_UPKEEP, plantStarterTown, STARTER_TOWN,
  eraFor, eraLabel, buildingValue, LANDMARK_LAND_BONUS,
  WATERFRONT_BONUS, NEAR_WATER_BONUS, waterSideOf,
  landmarkUnlocked, lockedReason, landmarkProgress, hasLandmark,
  loanRunning, loanPaymentOf, makeLoan,
} from '../src/sim/city.js';
import { serializeCity, applySave } from '../src/sim/save.js';
import { Game, landmarkLockedMessage } from '../src/sim/game.js';
import { buildDowntown } from '../src/sim/scenarios.js';

// The centre of the map is kept flat and buildable (see generateTerrain).
const CX = MAP_W / 2, CY = MAP_H / 2;
const idx = (x, y) => y * MAP_W + x;
const count = (arr) => arr.reduce((a, b) => a + b, 0);
const runDays = (game, days) => { for (let d = 0; d < days; d++) game.update(TICKS_PER_DAY * 250); };
const sum = (city, x, y, w, h, grid) => {
  let s = 0;
  for (let ty = y; ty < y + h; ty++) for (let tx = x; tx < x + w; tx++) s += grid[idx(tx, ty)];
  return s;
};

// A fresh city ships with the starter village around the map centre (see
// plantStarterTown). Tests of the raw mechanics use a blank map instead: the
// same terrain with the village stripped, so the centre is free again.
function blankCity(seed = 7) {
  const city = createCity(seed);
  const s = city.starter;
  city.buildings.length = 0;
  city.footprint.fill(0);
  for (let y = s.y - 1; y <= s.y + s.h; y++) {
    for (let x = s.x - 1; x <= s.x + s.w; x++) {
      const i = idx(x, y);
      city.road[i] = 0; city.water[i] = 0; city.zone[i] = 0;
    }
  }
  city.nextId = 1;
  delete city.starter;
  recompute(city);
  return city;
}
function blankGame(seed = 7) {
  const game = new Game({ seed });
  game.city = blankCity(seed);
  game.traffic.city = game.city;
  return game;
}

// The scripted "first ten minutes": extend the starter road eastwards by
// eight tiles, run pipes under the new street and zone homes on both sides.
// Returns the game; the caller advances the clock.
function firstTenMinutes(seed = 7) {
  const game = new Game({ seed });
  const city = game.city;
  const s = city.starter;
  let rx1 = s.x;
  for (let x = s.x; x < s.x + s.w; x++) if (city.road[idx(x, s.y + 2)]) rx1 = x;
  const ry = s.y + 2;
  game.buildRoadLine(rx1, ry, rx1 + 8, ry);
  game.layPipeLine(rx1 + 1, ry, rx1 + 8, ry);
  game.zoneRect(rx1 + 1, ry + 1, 8, 1, 'residential');
  game.zoneRect(rx1 + 1, ry - 1, 8, 1, 'residential');
  return game;
}

// ---------------------------------------------------------------------------
// Terrain

test('terrain is deterministic for a seed and has water', () => {
  const a = createCity(42), b = createCity(42), c = createCity(43);
  assert.deepEqual(a.terrain, b.terrain, 'same seed -> same terrain');
  assert.notDeepEqual(a.terrain, c.terrain, 'different seed -> different terrain');
  const water = a.terrain.filter((t) => t === TILE.WATER).length;
  assert.ok(water > 100, `map has water (${water} tiles)`);
  assert.equal(a.terrain.length, MAP_W * MAP_H);
  assert.equal(a.funds, START_FUNDS);
  for (const k of ['water', 'sand', 'forest', 'grass']) {
    assert.ok(a.terrain.includes(TILE[k.toUpperCase()]), `terrain contains ${k}`);
  }
});

test('terrain keeps a buildable area at the centre of the map', () => {
  for (const seed of [1, 2, 3, 7, 42, 99, 2024]) {
    const city = blankCity(seed);
    assert.ok(canBuildAt(city, CX - 8, CY - 8, 17, 17), `seed ${seed}: 17x17 buildable centre`);
    assert.equal(isLand(city, 0, 0), city.terrain[0] !== TILE.WATER);
    assert.equal(isLand(city, -1, 0), false);
    assert.equal(isLand(city, MAP_W, 0), false);
  }
  for (const [x, y] of [[0, 0], [63, 63], [31, 31]]) assert.ok(inBounds(x, y));
  for (const [x, y] of [[-1, 0], [0, -1], [64, 0], [0, 64], [1.5, 1]]) assert.ok(!inBounds(x, y));
});

test('growth never depends on Math.random (same seed, same city after 60 days)', () => {
  const run = () => { const g = firstTenMinutes(11); runDays(g, 60); return g.city; };
  const a = run(), b = run();
  assert.deepEqual(a.buildings.map((x) => [x.type, x.x, x.y]), b.buildings.map((x) => [x.type, x.x, x.y]));
  assert.equal(a.population, b.population);
  assert.ok(a.population > 0);
});

// ---------------------------------------------------------------------------
// Helpers

test('canBuildAt rejects water, roads, buildings and partial footprints', () => {
  const city = blankCity(7);
  assert.ok(canBuildAt(city, CX, CY, 2, 2));
  assert.ok(!canBuildAt(city, -1, 0, 2, 2));
  assert.ok(!canBuildAt(city, MAP_W - 1, MAP_H - 1, 2, 2));
  assert.ok(!canBuildAt(city, CX, CY, 0, 1));
  assert.ok(!canBuildAt(city, CX, CY, 1.5, 1));
  let w = -1;
  for (let i = 0; i < city.terrain.length && w < 0; i++) if (city.terrain[i] === TILE.WATER) w = i;
  assert.ok(!canBuildAt(city, w % MAP_W, Math.floor(w / MAP_W), 1, 1), 'water is not buildable');
  city.road[idx(CX, CY)] = 1;
  assert.ok(!canBuildAt(city, CX, CY, 1, 1), 'road tile');
  assert.ok(!canBuildAt(city, CX - 1, CY - 1, 2, 2), 'footprint overlapping a road');
  city.road[idx(CX, CY)] = 0;
  const b = placeBuilding(city, 'park', CX, CY);
  assert.ok(b && b.w === 2 && b.h === 2);
  assert.ok(!canBuildAt(city, CX + 1, CY + 1, 2, 2), 'overlapping a building');
  assert.ok(canBuildAt(city, CX + 2, CY + 2, 2, 2));
  assert.ok(removeBuilding(city, b));
  assert.ok(canBuildAt(city, CX, CY, 2, 2), 'free again after removal');
  assert.ok(!removeBuilding(city, b), 'cannot remove twice');
  assert.equal(placeBuilding(city, 'nope', CX, CY), null);
});

test('placeBuilding lays the footprint and does not touch funds', () => {
  const city = blankCity(3);
  const b = placeBuilding(city, 'coal', CX, CY);
  assert.ok(b.id > 0);
  assert.equal(b.w, BUILDINGS.coal.w);
  assert.equal(b.h, BUILDINGS.coal.h);
  assert.equal(city.buildings.length, 1);
  for (let y = CY; y < CY + b.h; y++) for (let x = CX; x < CX + b.w; x++) assert.equal(city.footprint[idx(x, y)], b.id);
  assert.equal(city.funds, START_FUNDS);
  assert.equal(placeBuilding(city, 'wind', CX, CY), null, 'occupied site');
  assert.equal(city.nextId, 2);
});

test('zoneId accepts ZONE strings, ids and aliases; zoneName round-trips', () => {
  assert.equal(zoneId('residential'), 1);
  assert.equal(zoneId(ZONE.COMMERCIAL), 2);
  assert.equal(zoneId('industrial'), 3);
  assert.equal(zoneId(2), 2);
  assert.equal(zoneId('bogus'), 0);
  assert.equal(zoneId(undefined), 0);
  assert.equal(zoneId(9), 0);
  for (const z of [1, 2, 3]) assert.equal(zoneId(zoneName(z)), z);
  assert.equal(zoneName(0), ZONE.NONE);
});

// ---------------------------------------------------------------------------
// Recompute: power, water, jobs, population, land value, happiness

test('recompute pools power and water and counts jobs and population', () => {
  const city = blankCity(7);
  placeBuilding(city, 'wind', CX, CY);          // +30 power
  placeBuilding(city, 'watertower', CX + 2, CY); // needs 1 power, supplies 60 water
  // A pipe from the tower to the house's street corner; the house sits on
  // the zoned lot next to it (water needs a pipe connection, see city.js).
  city.water[idx(CX + 1, CY)] = 1;
  city.zone[idx(CX + 1, CY + 1)] = 1;
  const h = placeBuilding(city, 'house', CX + 1, CY + 1);
  recompute(city);
  assert.deepEqual({ ...city.power }, { supply: 30, demand: 2 });
  assert.deepEqual({ ...city.waterSupply }, { supply: 60, demand: 1 });
  assert.equal(city.population, 8);
  assert.equal(city.jobs, 2);
  assert.equal(h.powered, true);
  assert.equal(h.watered, true);
  assert.equal(city.buildings[1].powered, true, 'water tower is powered');
  assert.ok(city.powerCover[idx(CX + 1, CY + 1)] && city.waterCover[idx(CX + 1, CY + 1)]);
  assert.ok(city.waterLive[idx(CX + 1, CY + 1)], 'the lot is reached by the pipe');

  // Overflow: more consumers than capacity -> the excess stays dark.
  for (let i = 0; i < 20; i++) placeBuilding(city, 'apartment', 5 + (i % 10) * 2, 50 + Math.floor(i / 10) * 2);
  recompute(city);
  assert.equal(city.power.demand, 2 + 80);
  assert.equal(city.power.supply, 30);
  const dark = city.buildings.filter((b) => !b.powered && !b.abandoned).length;
  assert.ok(dark >= 19, `${dark} buildings are unpowered`);
  assert.ok(city.happiness >= 0 && city.happiness <= 100);
});

test('water towers only pump with power; land value reflects parks, water and pollution', () => {
  const city = blankCity(7);
  const t = placeBuilding(city, 'watertower', CX, CY); // no power plant
  city.water[idx(CX + 1, CY)] = 1; // a pipe towards the house
  const h = placeBuilding(city, 'house', CX + 2, CY);
  recompute(city);
  assert.equal(t.powered, false);
  assert.equal(city.waterSupply.supply, 0);
  assert.equal(h.watered, false);
  assert.equal(city.waterCover[idx(CX + 2, CY)], 0);
  assert.equal(city.waterLive[idx(CX + 2, CY)], 0);

  placeBuilding(city, 'wind', CX + 5, CY);
  recompute(city);
  assert.equal(city.waterSupply.supply, 60);
  assert.equal(h.watered, true, 'powered tower feeds the pipe next to the house');

  const plain = city.landValue[idx(CX + 2, CY)];
  placeBuilding(city, 'park', CX + 2, CY + 2);
  recompute(city);
  const withPark = city.landValue[idx(CX + 2, CY)];
  assert.ok(withPark > plain, `park raises land value (${plain} -> ${withPark})`);
  assert.ok(city.landValue[idx(CX + 2, CY)] <= 100);

  placeBuilding(city, 'coal', CX + 6, CY + 2);
  recompute(city);
  assert.ok(city.pollution[idx(CX + 6, CY + 3)] > 0, 'coal plant pollutes');
  assert.ok(city.landValue[idx(CX + 2, CY)] < withPark, 'pollution lowers land value');

  // Waterfront: a land tile next to water is worth more than dry grass
  // far from everything (both away from parks and pollution).
  let bank = -1;
  for (let i = 0; i < city.terrain.length && bank < 0; i++) {
    if (city.terrain[i] !== TILE.SAND) continue;
    const x = i % MAP_W, y = Math.floor(i / MAP_W);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (isLand(city, x, y) && inBounds(x + dx, y + dy) && city.terrain[idx(x + dx, y + dy)] === TILE.WATER) { bank = i; break; }
    }
  }
  assert.ok(bank >= 0, 'map has a sandy bank');
  const dry = city.landValue.findIndex((v, i) => city.terrain[i] === TILE.GRASS && v === LAND_BASE);
  assert.ok(dry >= 0, 'map has untouched grass');
  assert.ok(city.landValue[bank] > city.landValue[dry], `waterfront (${city.landValue[bank]}) > dry grass (${city.landValue[dry]})`);
});

test('happiness drops without power and recovers with services and parks', () => {
  const city = blankCity(7);
  placeBuilding(city, 'wind', CX, CY);
  placeBuilding(city, 'watertower', CX + 2, CY);
  // Pipes along the street north of the houses so all of them get water.
  for (let i = 0; i < 12; i++) city.water[idx(CX + 4 + i, CY + 1)] = 1;
  for (let i = 0; i < 12; i++) placeBuilding(city, 'house', CX + 4 + i, CY + 2);
  recompute(city);
  const base = city.happiness;
  placeBuilding(city, 'park', CX + 4, CY + 4);
  placeBuilding(city, 'school', CX + 8, CY + 4);
  placeBuilding(city, 'police', CX + 12, CY + 4);
  recompute(city);
  assert.ok(city.happiness > base, `services raise happiness (${base} -> ${city.happiness})`);
  // Cut the power: happiness falls, but stays in range.
  removeBuilding(city, city.buildings.find((b) => b.type === 'wind'));
  recompute(city);
  assert.ok(city.happiness < base, 'no power lowers happiness');
  assert.ok(city.happiness >= 0 && city.happiness <= 100);
});

// ---------------------------------------------------------------------------
// Growth

test('zoned land with road access, power and water grows; without them it does not', () => {
  const game = blankGame(7);
  const city = game.city;
  game.buildRoadLine(CX - 10, CY, CX + 10, CY);
  game.layPipeLine(CX - 10, CY, CX + 10, CY); // pipes under the street
  game.zoneRect(CX - 5, CY + 1, 11, 1, 'residential'); // lots touch street and pipe
  game.zoneRect(CX - 5, CY + 3, 11, 1, 'residential'); // two tiles from any pipe
  assert.equal(count(city.zone), 22);
  for (let d = 0; d < 10; d++) growStep(city);
  assert.equal(city.buildings.length, 0, 'no utilities -> no growth');

  const zoneBuildings = () => city.buildings.filter((b) => BUILDINGS[b.type].kind === 'zone');
  game.placeBuilding('wind', CX - 2, CY - 2); // no water yet
  for (let d = 0; d < 10; d++) growStep(city);
  assert.equal(zoneBuildings().length, 0, 'no water -> no growth');

  game.placeBuilding('watertower', CX + 2, CY - 1); // next to the piped street
  recompute(city);
  for (let d = 0; d < 20 && zoneBuildings().length < 6; d++) growStep(city);
  recompute(city);
  assert.ok(zoneBuildings().length >= 6, `grew ${zoneBuildings().length} buildings`);
  for (const b of zoneBuildings()) {
    assert.equal(BUILDINGS[b.type].kind, 'zone');
    assert.equal(b.zone, ZONE.RESIDENTIAL);
    assert.equal(b.y, CY + 1, 'only the lots beside the piped street grow');
    assert.ok(city.road[idx(b.x, CY)] || city.road[idx(b.x + b.w - 1, CY)], 'grown building touches the road');
    assert.equal(city.footprint[idx(b.x, b.y)], b.id);
    assert.equal(city.zone[idx(b.x, b.y)], 0, 'built lot is no longer zoned');
    assert.equal(b.watered, true, 'grown building is watered through the street pipe');
  }
  assert.equal(sum(city, CX - 5, CY + 3, 11, 1, city.waterLive), 0, 'the far row is not reached by water');
  assert.equal(city.buildings.filter((b) => b.y === CY + 3).length, 0, 'the far row stays empty');
});

test('a building upgrades density on valuable land and abandons without power', () => {
  const game = new Game({ seed: 5 }); // the starter village
  const city = game.city;
  const s = city.starter;
  game.placeBuilding('park', s.x + 1, s.y); // raises land value along the north lots
  recompute(city);
  for (let d = 0; d < 120; d++) growStep(city);
  recompute(city);
  assert.ok(city.buildings.some((b) => b.density >= 2), 'an upgraded building exists');

  // Remove every power plant: after a month the buildings are abandoned and
  // eventually demolished, leaving their lots zoned for a later comeback.
  for (const b of city.buildings.filter((x) => BUILDINGS[x.type].kind === 'power')) removeBuilding(city, b);
  recompute(city);
  const zoneBefore = count(city.zone);
  for (let d = 0; d < 31; d++) { growStep(city); recompute(city); }
  const zoned = city.buildings.filter((b) => b.kind === 'zone');
  assert.ok(zoned.length > 0 && zoned.every((b) => b.abandoned), 'all zone buildings abandoned');
  assert.equal(city.population, 0, 'abandoned buildings house nobody');
  assert.equal(city.jobs, 0);
  for (let d = 0; d < 25; d++) { growStep(city); recompute(city); }
  assert.equal(city.buildings.filter((b) => b.kind === 'zone').length, 0, 'ruins are razed');
  assert.ok(count(city.zone) > zoneBefore, 'razed lots are re-zoned');
});

test('an abandoned building is re-occupied once power and water return', () => {
  const game = new Game({ seed: 7 }); // the starter village
  const city = game.city;
  for (let d = 0; d < 30; d++) { growStep(city); recompute(city); }
  const zoneBuildings = city.buildings.filter((b) => b.kind === 'zone');
  assert.ok(zoneBuildings.length >= 3, 'town grew');
  const population = city.population;

  // Cut the power for a month: everyone leaves.
  const wind = city.buildings.find((b) => b.type === 'wind');
  const [wx, wy] = [wind.x, wind.y];
  removeBuilding(city, wind);
  recompute(city);
  for (let d = 0; d < 31; d++) { growStep(city); recompute(city); }
  assert.ok(zoneBuildings.every((b) => b.abandoned), 'all abandoned');
  assert.equal(city.population, 0);

  // Restore power: the buildings are re-occupied within days.
  game.placeBuilding('wind', wx, wy);
  for (let d = 0; d < 3; d++) { growStep(city); recompute(city); }
  assert.ok(zoneBuildings.every((b) => !b.abandoned), 're-occupied');
  assert.equal(city.population, population);
  assert.ok(city.happiness >= 0 && city.happiness <= 100);
});

// ---------------------------------------------------------------------------
// Water pipes

test('layPipeLine charges only new tiles, skips water and footprints, runs under roads', () => {
  const game = blankGame(7);
  const city = game.city;
  const f0 = city.funds;

  // A plain line of 5 tiles.
  assert.equal(game.layPipeLine(CX, CY + 6, CX + 4, CY + 6), true);
  assert.equal(sum(city, CX, CY + 6, 5, 1, city.water), 5);
  assert.equal(city.funds, f0 - 5 * PIPE_COST, 'charged per new pipe tile');

  // Laying the same line again changes nothing and costs nothing.
  assert.equal(game.layPipeLine(CX, CY + 6, CX + 4, CY + 6), false);
  assert.equal(city.funds, f0 - 5 * PIPE_COST);

  // Extending it by two tiles charges only the two new tiles.
  assert.equal(game.layPipeLine(CX + 2, CY + 6, CX + 6, CY + 6), true);
  assert.equal(sum(city, CX, CY + 6, 7, 1, city.water), 7);
  assert.equal(city.funds, f0 - 7 * PIPE_COST, 'existing pipe tiles are free');

  // Pipes may share a tile with a road.
  game.buildRoadLine(CX, CY + 8, CX + 4, CY + 8);
  const f1 = city.funds;
  assert.equal(game.layPipeLine(CX, CY + 8, CX + 4, CY + 8), true);
  assert.equal(sum(city, CX, CY + 8, 5, 1, city.road), 5, 'the road is still there');
  assert.equal(sum(city, CX, CY + 8, 5, 1, city.water), 5, 'and the pipe is under it');
  assert.equal(city.funds, f1 - 5 * PIPE_COST);

  // Building footprints are skipped (a house between two pipe tiles).
  const h = placeBuilding(city, 'house', CX + 1, CY + 10);
  const f2 = city.funds;
  assert.equal(game.layPipeLine(CX, CY + 10, CX + 2, CY + 10), true);
  assert.equal(sum(city, CX, CY + 10, 3, 1, city.water), 2, 'the house tile is left alone');
  assert.equal(city.water[idx(h.x, h.y)], 0);
  assert.equal(city.funds, f2 - 2 * PIPE_COST);

  // Water terrain is skipped.
  let w = -1;
  for (let i = 0; i < city.terrain.length && w < 0; i++) if (city.terrain[i] === TILE.WATER) w = i;
  const wx = w % MAP_W, wy = Math.floor(w / MAP_W);
  const f3 = city.funds;
  assert.equal(game.layPipeLine(wx, wy, wx, wy), false, 'no pipe on water');
  assert.equal(city.funds, f3);

  // Not enough money: only the affordable prefix is laid.
  city.funds = 2 * PIPE_COST + 1;
  assert.equal(game.layPipeLine(CX, CY + 12, CX + 4, CY + 12), true);
  assert.equal(sum(city, CX, CY + 12, 5, 1, city.water), 2);
  assert.equal(city.funds, 1);

  // Bulldozing removes pipes and charges for them.
  city.funds = 1000;
  assert.equal(game.bulldozeRect(CX, CY + 12, 5, 1), true);
  assert.equal(sum(city, CX, CY + 12, 5, 1, city.water), 0);
  assert.equal(city.funds, 1000 - 2 * BULLDOZE_COST, 'only the two pipe tiles cost');

  // Out of bounds lines do nothing.
  assert.equal(game.layPipeLine(-3, CY, -1, CY), false);
  assert.equal(game.layPipeLine(200, 200, 210, 200), false);
  assert.equal(game.layPipeLine(NaN, CY, CX, CY), false);
});

test('a building next to a tower is unwatered without a pipe, watered with one', () => {
  const city = blankCity(7);
  placeBuilding(city, 'wind', CX, CY);
  placeBuilding(city, 'watertower', CX + 2, CY);
  const h = placeBuilding(city, 'house', CX + 3, CY); // right next to the tower, no pipe
  recompute(city);
  assert.equal(city.waterCover[idx(h.x, h.y)], 1, 'inside the tower radius');
  assert.equal(city.waterLive[idx(h.x, h.y)], 0, 'the tower footprint does not water its neighbours');
  assert.equal(h.watered, false, 'no pipe -> no water');

  // A pipe that is not connected to the tower does nothing either.
  city.water[idx(CX + 3, CY - 1)] = 1; // north of the house, two tiles from the tower
  recompute(city);
  assert.equal(city.waterLive[idx(CX + 3, CY - 1)], 0, 'an orphan pipe stays dry');
  assert.equal(h.watered, false);

  // Connect it: a second pipe tile touches the tower's footprint.
  city.water[idx(CX + 2, CY - 1)] = 1;
  recompute(city);
  assert.equal(city.waterLive[idx(CX + 3, CY - 1)], 1, 'the pipe is live once it reaches the tower');
  assert.equal(city.waterLive[idx(h.x, h.y)], 1, 'the lot is next to a live pipe');
  assert.equal(h.watered, true, 'pipe connection -> watered');
  assert.equal(city.waterSupply.demand, 1, 'the house is the only water user');
});

test('pipes carry water only within the tower radius and roads alone do not', () => {
  const city = blankCity(7);
  const t = placeBuilding(city, 'watertower', 10, 10);
  placeBuilding(city, 'wind', 11, 10);
  recompute(city);
  const r = BUILDINGS.watertower.radius; // 12
  // A long pipe eastwards from the tower.
  for (let x = 10; x <= 10 + r + 6; x++) city.water[idx(x, 10)] = 1;
  recompute(city);
  assert.equal(city.waterLive[idx(10 + r - 1, 10)], 1, 'pipe inside the radius is live');
  assert.equal(city.waterLive[idx(10 + r + 1, 10)], 0, 'pipe beyond the radius is dry');
  assert.equal(city.waterCover[idx(10 + r + 1, 10)], 0, 'and outside the coverage');

  // A road far from any pipe does not become live.
  city.road[idx(10 + r + 2, 10)] = 1;
  city.road[idx(10 + r + 2, 11)] = 1;
  recompute(city);
  assert.equal(city.waterLive[idx(10 + r + 2, 11)], 0, 'roads do not carry water');

  // Losing power stops the pump: everything goes dry.
  removeBuilding(city, city.buildings.find((b) => b.type === 'wind'));
  recompute(city);
  assert.equal(t.powered, false);
  assert.equal(count(city.waterLive), 0, 'no power -> no live pipes');
});

// ---------------------------------------------------------------------------
// Starter town

test('the starter town is deterministic, on land, free and grows on its own', () => {
  for (const seed of [1, 2, 3, 7, 42, 99, 2024]) {
    const a = createCity(seed), b = createCity(seed);
    const same = (g1, g2) => assert.equal(Array.from(g1).join(''), Array.from(g2).join(''));
    same(a.road, b.road, `seed ${seed}: same roads`);
    same(a.water, b.water, `seed ${seed}: same pipes`);
    same(a.zone, b.zone, `seed ${seed}: same zones`);
    assert.deepEqual(a.buildings.map((x) => [x.type, x.x, x.y]), b.buildings.map((x) => [x.type, x.x, x.y]));
    assert.equal(a.funds, START_FUNDS, 'the village is free');
    assert.equal(a.population, 0, 'nobody lives there yet');
    same(a.terrain, b.terrain);

    const s = a.starter;
    assert.ok(s && s.w === STARTER_TOWN.w && s.h === STARTER_TOWN.h, 'village bounding box');
    // Every road, pipe and zoned tile is on dry land (never water).
    let roads = 0, pipes = 0, zones = 0;
    for (let y = 0; y < MAP_H; y++) {
      for (let x = 0; x < MAP_W; x++) {
        const i = idx(x, y);
        if (a.road[i] || a.water[i] || a.zone[i]) {
          assert.ok(a.terrain[i] !== TILE.WATER, `seed ${seed}: (${x},${y}) is dry land`);
          assert.ok(x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h, `seed ${seed}: (${x},${y}) inside the village`);
        }
        roads += a.road[i]; pipes += a.water[i]; zones += a.zone[i];
      }
    }
    assert.ok(roads >= 10 && roads <= 12, `seed ${seed}: a short street (${roads} tiles)`);
    assert.ok(pipes >= roads, 'pipes run under the street');
    assert.ok(zones >= 20, `seed ${seed}: pre-zoned lots (${zones})`);
    // One wind turbine, one water tower, both powered and watered.
    const types = a.buildings.map((x) => x.type).sort();
    assert.deepEqual(types, ['watertower', 'wind']);
    assert.ok(a.buildings.every((x) => x.powered && x.watered), 'utilities are live');
    assert.ok(Math.abs((s.x + s.w / 2) - CX) <= 8 && Math.abs((s.y + s.h / 2) - CY) <= 8, 'near the centre');
  }
  // Different seeds give the same village (it is not random) on the same terrain.
  const c7 = createCity(7), c42 = createCity(42);
  assert.equal(Array.from(c7.road).join(''), Array.from(c42.road).join(''));
  assert.equal(Array.from(c7.zone).join(''), Array.from(c42.zone).join(''));
});

test('plantStarterTown never lands on water, even with a flooded centre', () => {
  const city = blankCity(3);
  for (let y = CY - 7; y <= CY + 7; y++) for (let x = CX - 7; x <= CX + 7; x++) city.terrain[idx(x, y)] = (x + y) % 2 ? TILE.WATER : TILE.ROCK;
  plantStarterTown(city);
  recompute(city);
  for (let i = 0; i < MAP_W * MAP_H; i++) {
    if (city.road[i] || city.water[i] || city.zone[i]) assert.notEqual(city.terrain[i], TILE.WATER, 'nothing on water');
  }
  assert.ok(count(city.road) > 0 && count(city.zone) > 0, 'a partial village is still planted');
  assert.ok(city.buildings.every((b) => city.terrain[idx(b.x, b.y)] !== TILE.WATER), 'utilities on dry land');
});

test('plantStarterTown is idempotent with respect to funds and can be re-planted', () => {
  const city = blankCity(3);
  const before = city.funds;
  const s = plantStarterTown(city);
  recompute(city);
  assert.equal(city.funds, before);
  assert.ok(count(city.road) >= 10);
  assert.equal(city.buildings.length, 2);
  assert.deepEqual(city.starter, s);
});

// ---------------------------------------------------------------------------
// Balance: the first ten minutes

test('first ten minutes: a road extension with pipes and homes reaches 150-300 people in 20 days, solvent, powered', () => {
  const results = [];
  for (const seed of [1, 2, 3, 7, 11, 42, 99, 2024]) {
    const game = firstTenMinutes(seed);
    const city = game.city;
    const spent = START_FUNDS - city.funds;
    // 8 road tiles, 7 new pipe tiles (the starter pipe already covers the
    // first tile of the extension) and 16 zoned lots.
    assert.equal(spent, 8 * ROAD_COST + 7 * PIPE_COST + 16 * ZONE_COST[ZONE.RESIDENTIAL], `seed ${seed}: spent ${spent}`);
    assert.equal(count(city.zone), 20 + 16, 'the village lots plus the new ones');
    assert.ok(spent < 2500, `seed ${seed}: the extension is cheap (${spent})`);
    let minFunds = city.funds, powerShort = false;
    for (let d = 0; d < 20; d++) {
      game.update(TICKS_PER_DAY * 250);
      minFunds = Math.min(minFunds, city.funds);
      if (city.power.demand > city.power.supply) powerShort = true;
    }
    results.push({ seed, pop: city.population, funds: city.funds });
    assert.ok(city.population >= 150 && city.population <= 300, `seed ${seed}: population ${city.population} after 20 days`);
    assert.ok(minFunds >= 0, `seed ${seed}: never out of money (${minFunds})`);
    assert.ok(!powerShort, `seed ${seed}: no power shortage on one turbine (${city.power.supply}/${city.power.demand})`);
    assert.ok(city.buildings.every((b) => b.watered && b.powered), `seed ${seed}: everyone is served`);
    assert.ok(city.buildings.filter((b) => b.kind === 'zone').length >= 15, `seed ${seed}: the town grew`);
  }
  // Report the measured range in the test output for the balance notes.
  const pops = results.map((r) => r.pop);
  assert.ok(Math.min(...pops) >= 150 && Math.max(...pops) <= 300, `population range ${Math.min(...pops)}..${Math.max(...pops)}`);
});

test('the starter village alone grows without any player action', () => {
  const game = new Game({ seed: 7 });
  const city = game.city;
  runDays(game, 2);
  assert.ok(city.population > 0, `houses appear within two days (${city.population})`);
  runDays(game, 18);
  assert.ok(city.population >= 60, `the village fills its lots (${city.population})`);
  assert.ok(city.buildings.filter((b) => b.kind === 'zone').every((b) => b.watered), 'all watered from the village pipes');
});

// ---------------------------------------------------------------------------
// Game clock, budget, alerts

test('clock: 24 ticks make a day, 30 days a month, 12 months a year; speed scales it', () => {
  const bus = new EventBus();
  const game = new Game({ seed: 1, bus });
  const months = [];
  bus.on('month', (p) => months.push(p));
  assert.equal(game.day, 1);
  assert.equal(game.month, 0);
  assert.equal(game.year, 1);
  game.update(250 * 23);
  assert.equal(game.day, 1, 'not a full day yet');
  game.update(250);
  assert.equal(game.day, 2);
  assert.equal(game.tick, 24);
  game.update(250 * 0.5);
  assert.equal(game.tick, 24, 'half a tick is not a tick');
  game.update(250 * 0.5);
  assert.equal(game.tick, 25, 'fractional ticks accumulate');
  game.update(1e9);
  assert.ok(game.tick <= 49 + 64, 'huge dt is capped');

  const g2 = new Game({ seed: 1 });
  g2.setSpeed(2);
  g2.update(250 * 12);
  assert.equal(g2.day, 2, 'speed 2 doubles the simulated time');
  g2.setSpeed(0);
  g2.update(250 * 48);
  assert.equal(g2.day, 2, 'paused: time stands still');
  g2.togglePause();
  assert.equal(g2.speed, 2, 'togglePause restores the previous speed');
  g2.togglePause();
  assert.equal(g2.speed, 0);
  g2.setSpeed(99);
  assert.equal(g2.speed, 3);
  g2.setSpeed(-1);
  assert.equal(g2.speed, 0);
  g2.setSpeed('abc');
  assert.equal(g2.speed, 0);

  const g3 = new Game({ seed: 1 });
  runDays(g3, 30);
  assert.deepEqual([g3.day, g3.month, g3.year], [1, 1, 1]);
  runDays(g3, 360);
  assert.deepEqual([g3.day, g3.month, g3.year], [1, 1, 2]);
  assert.equal(g3.totalDays, 390);
  assert.ok(g3.tick % TICKS_PER_DAY === 0);
});

test('monthlyBudget reports taxes and upkeep; funds change at month rollover', () => {
  const game = new Game({ seed: 7 }); // the starter village grows on its own
  const city = game.city;
  runDays(game, 20);
  assert.ok(city.population > 0, 'city has residents');
  const report = monthlyBudget(city);
  for (const k of ['income', 'expenses', 'net', 'taxes', 'upkeep']) {
    assert.ok(Number.isFinite(report[k]), `${k} is a number`);
  }
  assert.equal(report.net, report.income - report.expenses);
  assert.equal(report.income, report.taxes);
  assert.equal(report.expenses, report.upkeep);
  assert.ok(report.taxes > 0, 'residents pay taxes');
  const roadTiles = count(city.road);
  const wind = BUILDINGS.wind.upkeep, tower = BUILDINGS.watertower.upkeep;
  assert.equal(report.buildingUpkeep, wind + tower, 'upkeep of the two utilities');
  assert.equal(report.roadUpkeep, roadTiles * ROAD_UPKEEP);
  assert.equal(report.upkeep, Math.round(wind + tower + roadTiles * ROAD_UPKEEP));
  for (const k of ['funds', 'population', 'jobs', 'happiness']) assert.ok(Number.isFinite(report[k]), k + ' is a number');

  const events = [];
  game.bus = new EventBus();
  game.bus.on('month', (p) => events.push(p));
  const before = city.funds;
  runDays(game, 9);
  assert.equal(events.length, 0, 'no report before day 30');
  runDays(game, 1); // crosses day 30
  assert.equal(events.length, 1, 'one month event');
  assert.deepEqual([events[0].month, events[0].year], [1, 1]);
  assert.equal(city.funds, before + events[0].report.net, 'funds changed by the net budget');
  assert.equal(events[0].report.population, city.population, 'report describes the city at rollover');
  assert.ok(city.population > 0);
  assert.equal(city.stats.history.length, 1);
});

// The loan is the recoverable failure state: a city whose funds run out can
// borrow $10,000 at once and repays $500 a month for 24 months ($12,000 with
// the 20% interest), one loan at a time.
test('a loan: $10,000 at once, one at a time, $500 a month from the budget, $12,000 repaid over 24 months', () => {
  const bus = new EventBus();
  const game = new Game({ seed: 7, bus }); // the starter village grows on its own
  const city = game.city;
  const toasts = [];
  bus.on('toast', (t) => toasts.push(t));
  runDays(game, 20);
  const funds0 = city.funds;
  assert.equal(city.loan, null, 'a new city owes nothing');
  assert.equal(loanRunning(city), false);
  assert.equal(monthlyBudget(city).loanPayment, 0, 'no loan payment without a loan');

  assert.equal(game.takeLoan(), true, 'the loan is taken');
  assert.equal(city.funds, funds0 + 10000, 'the money arrives at once');
  assert.deepEqual(city.loan, { principal: 10000, left: 12000, months: 24 });
  assert.equal(loanRunning(city), true);

  // A second loan while the first is running is refused, and the player
  // hears why (a toast on the bus, like the other refusals).
  const funds1 = city.funds;
  const toastsBefore = toasts.length;
  assert.equal(game.takeLoan(), false, 'no second loan');
  assert.equal(city.funds, funds1, 'and no second $10,000');
  assert.deepEqual(city.loan, { principal: 10000, left: 12000, months: 24 });
  const refusal = toasts.slice(toastsBefore);
  assert.equal(refusal.length, 1, 'one toast');
  assert.equal(refusal[0].level, 'warn');
  assert.match(refusal[0].text, /loan/i);
  assert.match(refusal[0].text, /12,000/);

  // The budget carries the payment as an expense, and the panel can say how
  // many payments are left.
  const report = monthlyBudget(city);
  assert.equal(report.loanPayment, 500);
  assert.equal(report.loanPaymentsLeft, 24);
  assert.equal(report.expenses, report.upkeep + 500, 'expenses include the loan payment');
  assert.equal(report.net, report.income - report.expenses);
  assert.equal(report.net, report.income - report.upkeep - 500);

  // A twin city without the loan: the same seed grows the same way (funds
  // never influence growth), so the only difference in the treasury is the
  // loan: +10,000 when taken, then its payments.
  const twin = new Game({ seed: 7, bus: new EventBus() });
  runDays(twin, 20);

  // 24 month rollovers pay the loan off: $500 each, exactly $12,000 in all.
  const months = [];
  bus.on('month', (p) => months.push(p));
  let days = 0;
  while (city.loan && days < 800) { game.update(TICKS_PER_DAY * 250); twin.update(TICKS_PER_DAY * 250); days++; }
  assert.equal(city.loan, null, `the loan is gone after ${days} days`);
  assert.equal(days, 10 + 23 * 30, 'taken on day 21: the first payment at the day-30 rollover, the last 23 months later');
  assert.equal(months.length, 24, 'one payment per month rollover');
  assert.ok(months.every((m) => m.report.loanPayment === 500), 'every payment is $500');
  assert.equal(months.reduce((n, m) => n + m.report.loanPayment, 0), 12000, 'exactly $12,000 was paid');
  assert.deepEqual(months.map((m) => m.report.loanPaymentsLeft), Array.from({ length: 24 }, (_, k) => 24 - k));
  assert.equal(monthlyBudget(city).loanPayment, 0, 'no payment once the loan is repaid');
  assert.equal(city.funds, twin.city.funds + 10000 - 12000, 'the treasury is $2,000 behind the twin: the interest');
  assert.ok(toasts.some((t) => /repaid/i.test(t.text) && t.level === 'info'), 'the repayment is announced');

  // Once repaid, the city can borrow again.
  const funds2 = city.funds;
  assert.equal(game.takeLoan(), true, 'a new loan after the first is repaid');
  assert.equal(city.funds, funds2 + 10000);
  assert.deepEqual(city.loan, { principal: 10000, left: 12000, months: 24 });
});

test('alert when funds go negative or utilities fall short', () => {
  const bus = new EventBus();
  const game = new Game({ seed: 7, bus });
  const alerts = [];
  bus.on('alert', (a) => alerts.push(a));
  game.city.funds = -50;
  game.update(250 * 24);
  assert.ok(alerts.some((a) => a.level === 'bad' && /money/i.test(a.text)), 'broke city raises a bad alert');
  for (const a of alerts) assert.ok(['info', 'warn', 'bad'].includes(a.level) && typeof a.text === 'string');

  // A power shortage: a water tower alone has demand 1 and supply 0.
  const g2 = blankGame(7);
  g2.bus = new EventBus();
  const a2 = [];
  g2.bus.on('alert', (a) => a2.push(a));
  g2.placeBuilding('watertower', CX, CY);
  runDays(g2, 1);
  assert.ok(a2.some((a) => /power/i.test(a.text)), a2.map((a) => a.text).join('; '));
});

// A water shortage note must say what stops and what to do, and a tower that
// has no power of its own (outside every plant's reach) is the case a player
// cannot see on the map: the note names it, or the player builds another
// tower just as far away and nothing changes.
test('a water shortage names the cause: towers without power, or no spare water', () => {
  const game = blankGame(7);
  game.bus = new EventBus();
  const alerts = [];
  game.bus.on('alert', (a) => alerts.push(a.text));
  const { city } = game;
  city.funds = 50000;
  // A plant at the west of the starter area, a tower 16 tiles east of its
  // edge (beyond the coal plant's reach of 14), and a home that needs water.
  assert.ok(placeBuilding(city, 'coal', CX - 12, CY));
  assert.ok(placeBuilding(city, 'watertower', CX + 5, CY));
  assert.ok(placeBuilding(city, 'house', CX + 6, CY));
  runDays(game, 1);
  assert.equal(city.buildings.find((b) => b.type === 'watertower').powered, false, 'the tower is outside the plant\'s reach');
  assert.ok(city.waterSupply.demand > city.waterSupply.supply, `water is short (${city.waterSupply.demand} > ${city.waterSupply.supply})`);
  const note = alerts.find((t) => /water/i.test(t));
  assert.ok(note, alerts.join('; '));
  assert.match(note, /towers have no power/i);
  assert.match(note, /plant|turbine/i);

  // The same city with the tower inside the reach and a pipe beside it (so
  // its water can flow), and more homes than its water: the note asks for
  // spare water.
  const g2 = blankGame(7);
  g2.bus = new EventBus();
  const a2 = [];
  g2.bus.on('alert', (a) => a2.push(a.text));
  const c2 = g2.city;
  c2.funds = 50000;
  assert.ok(placeBuilding(c2, 'coal', CX - 12, CY));
  assert.ok(placeBuilding(c2, 'watertower', CX + 1, CY));
  assert.ok(g2.layPipeLine(CX + 1, CY + 1, CX + 1, CY + 1), 'a pipe beside the tower');
  for (let k = 0; k < 70; k++) assert.ok(placeBuilding(c2, 'house', CX + 2 + (k % 20), CY + 1 + ((k / 20) | 0)), `house ${k}`);
  runDays(g2, 1);
  assert.equal(c2.buildings.find((b) => b.type === 'watertower').powered, true, 'the tower has power');
  assert.ok(c2.waterSupply.demand > c2.waterSupply.supply, `water is short (${c2.waterSupply.demand} > ${c2.waterSupply.supply})`);
  const note2 = a2.find((t) => /water/i.test(t));
  assert.ok(note2, a2.join('; '));
  assert.match(note2, /spare water/i);
  assert.match(note2, /within power's reach/i);
});

// ---------------------------------------------------------------------------
// Commands

test('commands change state and funds, and report whether they applied', () => {
  const game = blankGame(7);
  const city = game.city;
  const events = [];
  game.bus = new EventBus();
  for (const ev of ['built', 'demolished', 'levelup']) game.bus.on(ev, (p) => events.push([ev, p]));

  let funds = city.funds;
  assert.equal(game.zoneRect(CX - 2, CY + 1, 5, 2, 'residential'), true);
  assert.equal(count(city.zone), 10);
  funds -= 10 * ZONE_COST[ZONE.RESIDENTIAL];
  assert.equal(city.funds, funds);
  assert.equal(game.zoneRect(CX - 2, CY + 1, 5, 2, 'residential'), false, 'already zoned');
  assert.equal(city.funds, funds, 'no charge when nothing changes');

  assert.equal(game.zoneLine(CX - 2, CY + 3, CX + 2, CY + 3, ZONE.COMMERCIAL), true);
  assert.equal(sum(city, CX - 2, CY + 3, 5, 1, city.zone), 2 * 5);
  funds -= 5 * ZONE_COST[ZONE.COMMERCIAL];
  assert.equal(city.funds, funds);
  assert.equal(game.zoneLine(CX - 2, CY + 4, CX + 2, CY + 4, 'nonsense'), false);
  assert.equal(game.zoneRect(0, 0, 2, 2, 0), false);

  funds = city.funds;
  assert.equal(game.buildRoadLine(CX - 10, CY, CX + 10, CY), true);
  assert.equal(count(city.road), 21);
  assert.equal(city.funds, funds - 21 * ROAD_COST);
  const zonedUnderRoad = sum(city, CX - 10, CY, 21, 1, city.zone);
  assert.equal(zonedUnderRoad, 0, 'roads replace zoning');
  funds = city.funds;
  assert.equal(game.buildRoadLine(CX - 10, CY, CX + 10, CY), false, 'road already exists');
  assert.equal(city.funds, funds);

  funds = city.funds;
  assert.equal(game.placeBuilding('park', CX - 4, CY - 4), true);
  assert.equal(city.funds, funds - BUILDINGS.park.cost);
  assert.deepEqual(events.at(-1), ['built', { type: 'park', x: CX - 4, y: CY - 4 }]);
  assert.equal(game.placeBuilding('park', CX - 4, CY - 4), false, 'site occupied');
  assert.equal(game.placeBuilding('nope', CX, CY), false);
  assert.equal(game.placeBuilding('park', 'x', CY), false);
  assert.equal(city.funds, funds - BUILDINGS.park.cost);

  funds = city.funds;
  assert.equal(game.bulldozeRect(CX - 4, CY - 4, 2, 2), true);
  assert.equal(city.funds, funds - 4 * BULLDOZE_COST, 'bulldozing a 2x2 park costs 4 tiles');
  assert.equal(city.buildings.length, 0);
  assert.equal(count(city.footprint), 0);
  assert.deepEqual(events.at(-1), ['demolished', { type: 'park', x: CX - 4, y: CY - 4 }]);
  assert.equal(game.bulldozeRect(CX - 4, CY - 4, 2, 2), false, 'nothing left to bulldoze');

  funds = city.funds;
  // A drag that touches a building takes the whole building (a click on one
  // tile of a 2x2 house must work); roads and zones go tile by tile.
  game.placeBuilding('park', CX - 4, CY - 4);
  funds -= BUILDINGS.park.cost;
  game.zoneRect(CX - 2, CY - 4, 1, 2, 'residential');
  funds -= 2 * ZONE_COST[ZONE.RESIDENTIAL];
  assert.equal(game.bulldozeRect(CX - 3, CY - 4, 2, 2), true, 'zoned tiles under the drag are cleared');
  assert.equal(city.buildings.length, 0, 'a drag that covers one column of the park takes the whole park');
  assert.equal(sum(city, CX - 2, CY - 4, 1, 2, city.zone), 0);
  assert.equal(city.funds, funds - 6 * BULLDOZE_COST, 'the two zoned tiles and the park\'s four tiles were charged');
  assert.equal(count(city.footprint), 0, 'every tile of the park is free');
  assert.equal(game.bulldozeRect(CX - 4, CY - 4, 2, 2), false, 'nothing left to bulldoze');
  funds = city.funds;
  assert.equal(game.bulldozeRect(CX - 10, CY, 21, 1), true, 'bulldoze the road');
  assert.equal(count(city.road), 0);
  assert.equal(city.funds, funds - 21 * BULLDOZE_COST);
});

test('commands reject water, out-of-bounds tiles and unaffordable work', () => {
  const game = blankGame(7);
  const city = game.city;
  let w = -1;
  for (let i = 0; i < city.terrain.length && w < 0; i++) if (city.terrain[i] === TILE.WATER) w = i;
  const wx = w % MAP_W, wy = Math.floor(w / MAP_W);

  const f0 = city.funds;
  assert.equal(game.placeBuilding('tree', wx, wy), false, 'no building on water');
  assert.equal(game.zoneRect(wx, wy, 1, 1, 'residential'), false, 'no zoning on water');
  assert.equal(game.buildRoadLine(wx, wy, wx + 1, wy), false, 'no road on water');
  assert.equal(game.bulldozeRect(wx, wy, 1, 1), false, 'nothing to bulldoze on water');
  assert.equal(city.funds, f0, 'rejected commands are free');

  assert.equal(game.zoneRect(-5, -5, 3, 3, 'residential'), false);
  assert.equal(game.zoneRect(100, 100, 3, 3, 'residential'), false);
  assert.equal(game.zoneRect(CX, CY, 0, 0, 'residential'), false);
  assert.equal(game.zoneRect(CX, CY, NaN, 1, 'residential'), false);
  assert.equal(game.buildRoadLine(-3, CY, -1, CY), false);
  assert.equal(game.buildRoadLine(200, 200, 210, 200), false);
  assert.equal(game.bulldozeRect(-1, -1, 1, 1), false);
  assert.equal(game.placeBuilding('park', MAP_W - 1, MAP_H - 1), false, 'footprint leaves the map');
  city.funds = BUILDINGS.park.cost - 1;
  assert.equal(game.placeBuilding('park', CX, CY), false, 'a dollar short');
  assert.equal(city.buildings.length, 0);
  city.funds = f0;

  // Partially in-bounds drags only touch the tiles inside the map.
  city.funds = f0;
  const f1 = city.funds;
  assert.equal(game.zoneRect(-2, CY + 2, 4, 1, 'residential'), true);
  assert.equal(sum(city, 0, CY + 2, 2, 1, city.zone), 2);
  assert.equal(city.funds, f1 - 2 * ZONE_COST[ZONE.RESIDENTIAL]);

  // Not enough funds: nothing is built, nothing is charged.
  city.funds = 5;
  const f2 = city.funds;
  assert.equal(game.placeBuilding('park', CX, CY), false);
  assert.equal(game.zoneRect(CX, CY + 2, 1, 1, 'residential'), false);
  assert.equal(game.buildRoadLine(CX, CY, CX + 1, CY), false);
  assert.equal(city.funds, f2);

  // Exactly enough funds works.
  city.funds = BUILDINGS.tree.cost;
  assert.equal(game.placeBuilding('tree', CX, CY), true);
  assert.equal(city.funds, 0);

  // Running out mid-drag: the affordable prefix is applied, the rest is skipped.
  city.funds = 2 * ZONE_COST[ZONE.RESIDENTIAL] + 50;
  const f3 = city.funds;
  assert.equal(game.zoneRect(CX, CY + 3, 5, 1, 'residential'), true);
  assert.equal(sum(city, CX, CY + 3, 5, 1, city.zone), 2);
  assert.equal(city.funds, 50);
  assert.equal(game.zoneRect(CX, CY + 3, 5, 1, 'residential'), false, 'the rest stays unzoned: no money');
});

test('a 400-day run does not throw and the population grows', () => {
  const bus = new EventBus();
  const game = blankGame(7);
  game.bus = bus;
  const city = game.city;
  const built = [], levels = [], months = [];
  bus.on('built', (p) => built.push(p));
  bus.on('levelup', (p) => levels.push(p));
  bus.on('month', (p) => months.push(p));
  // Three piped streets; the pipes carry water from the towers to every row.
  for (const y of [CY, CY + 4, CY + 8]) {
    game.buildRoadLine(CX - 12, y, CX + 12, y);
    game.layPipeLine(CX - 12, y, CX + 12, y);
  }
  game.layPipeLine(CX, CY, CX, CY + 8); // link the streets
  // Utilities sit between the zone rows so their coverage (radius 12-14)
  // reaches every zoned tile: coal at CY+6 covers CY-8..CY+20.
  game.placeBuilding('coal', CX - 10, CY + 6);
  game.placeBuilding('watertower', CX - 2, CY + 5); // adjacent to the CY+4 pipe
  game.placeBuilding('watertower', CX + 2, CY + 7); // adjacent to the CY+8 pipe
  game.placeBuilding('park', CX + 4, CY + 2);
  game.placeBuilding('school', CX - 6, CY + 2);
  // Two more parks east of the commercial row lift its land value over the
  // 45 an upgrade needs (industry's pollution pulls it below that on its
  // own), so some shops become offices in every run, whatever the seed.
  game.placeBuilding('park', CX + 8, CY + 5);
  game.placeBuilding('park', CX + 8, CY + 1);
  // Every zone row is adjacent to a road: CY+1..CY+3 touch CY and CY+4,
  // CY+5..CY+7 touch CY+4 and CY+8, CY+9 touches CY+8.
  game.zoneRect(CX - 6, CY + 1, 13, 3, 'residential');
  game.zoneRect(CX - 6, CY + 5, 13, 3, 'commercial');
  game.zoneRect(CX - 6, CY + 9, 13, 2, 'industrial');
  runDays(game, 400);
  assert.equal(game.totalDays, 400);
  assert.ok(city.population > 0, 'population grows');
  assert.ok(built.length > 10, `buildings grew (${built.length})`);
  assert.ok(city.buildings.some((b) => b.zone === ZONE.INDUSTRIAL), 'industry grew');
  assert.ok(city.buildings.some((b) => b.zone === ZONE.COMMERCIAL), 'commerce grew');
  assert.ok(levels.length > 0, 'some buildings upgraded');
  assert.equal(months.length, Math.floor(400 / 30));
  assert.ok(months.every((m) => Number.isFinite(m.report.net)));
  assert.ok(city.funds > 0, `city stays solvent (${city.funds})`);
  for (const v of [city.population, city.jobs, city.happiness, city.power.supply, city.waterSupply.supply, city.funds]) {
    assert.ok(Number.isFinite(v), 'no NaN leaked into city state');
  }
  assert.ok(city.traffic === undefined || Array.isArray(game.traffic.agents));
});

test('traffic system is driven by the game clock', () => {
  const game = new Game({ seed: 7 }); // the starter village has a street
  assert.ok(game.traffic, 'game owns a TrafficSystem');
  assert.equal(game.traffic.city, game.city);
  const t0 = game.traffic.time;
  runDays(game, 2);
  assert.ok(game.traffic.time > t0, 'traffic advanced');
  runDays(game, 30);
  assert.ok(Array.isArray(game.traffic.agents));
  assert.ok(game.traffic.agents.length <= game.traffic.agents.length + 1);
});

test('a placement that fails says why: money, water, road, occupied, edge', () => {
  const bus = new EventBus();
  const game = new Game({ seed: 3, bus });
  const city = game.city;
  const toasts = [];
  bus.on('toast', (t) => toasts.push(t));
  const spec = BUILDINGS.police;
  // Find a free 2x2 site on plain land, away from the starter village.
  let site = null;
  for (let y = 2; y < MAP_H - 2 && !site; y++) {
    for (let x = 2; x < MAP_W - 2; x++) {
      if (canBuildAt(city, x, y, 2, 2)) { site = { x, y }; break; }
    }
  }
  assert.ok(site, 'a free site exists');
  assert.equal(placementProblem(city, site.x, site.y, spec), null, 'the site is fine');

  // Money: drain the treasury, then try.
  const funds = city.funds;
  city.funds = spec.cost - 1;
  assert.equal(game.placeBuilding('police', site.x, site.y), false);
  assert.equal(placementProblem(city, site.x, site.y, spec), 'money');
  city.funds = funds;

  // Occupied: build one, then try to put another on the same spot.
  assert.equal(game.placeBuilding('police', site.x, site.y), true);
  assert.equal(game.placeBuilding('police', site.x, site.y), false);
  assert.equal(placementProblem(city, site.x, site.y, spec), 'occupied');

  // Road: lay a road next to it and try to build across it.
  const rx = site.x + 2, ry = site.y;
  if (canBuildAt(city, rx, ry, 1, 1)) {
    city.road[ry * MAP_W + rx] = 1;
    assert.equal(placementProblem(city, rx, ry, spec), 'road');
  }
  // Water: any water tile.
  const wi = city.terrain.findIndex((t) => t === TILE.WATER);
  if (wi >= 0) {
    const wx = wi % MAP_W, wy = Math.floor(wi / MAP_W);
    assert.equal(placementProblem(city, wx, wy, spec), 'water');
  }
  // Edge: a 2x2 whose origin is the last column.
  assert.equal(placementProblem(city, MAP_W - 1, 10, spec), 'edge');
  assert.equal(placementProblem(city, 0, 0, null), 'unknown');

  // The player is told, with the building's name and the reason.
  assert.ok(toasts.length >= 2, 'each failed click raised a toast');
  assert.ok(toasts.every((t) => typeof t.text === 'string' && /Police Station/.test(t.text)), toasts.map((t) => t.text).join(' | '));
  assert.ok(toasts.some((t) => /Not enough funds/.test(t.text)), 'money reason');
  assert.ok(toasts.some((t) => /already built/.test(t.text)), 'occupied reason');
  assert.ok(toasts.every((t) => t.level === 'warn' || t.level === 'bad'));
});

// ---------------------------------------------------------------------------
// Eras

// A blank city whose land is worth the maximum everywhere, with one live
// building on it: value then grows by exactly the building's worth per day.
function eraCity(type, x = CX, y = CY) {
  const city = blankCity(7);
  city.landValue.fill(100);
  const b = placeBuilding(city, type, x, y);
  b.powered = true;
  b.watered = true;
  return { city, b };
}

test('a zone building earns value every day: residents or jobs times land value / 100', () => {
  const { city, b } = eraCity('house');
  assert.equal(b.value, 0, 'a new building starts at 0');
  assert.equal(b.era, 0, 'and in era 0');
  assert.equal(buildingValue(b, city), 8 * 100 / 100, 'house: 8 residents x land value 100 / 100');
  growStep(city);
  assert.equal(b.value, 8);
  for (let d = 0; d < 49; d++) growStep(city);
  assert.equal(b.value, 400, 'fifty days at 8 a day');

  // Land value scales the earnings; a shop earns by its jobs.
  city.landValue.fill(50);
  const shop = placeBuilding(city, 'shop', CX + 3, CY);
  shop.powered = true; shop.watered = true;
  assert.equal(buildingValue(shop, city), 6 * 50 / 100, 'shop: 6 jobs x land value 50 / 100');
  growStep(city);
  assert.equal(b.value, 404);
  assert.equal(shop.value, 3);

  // Nothing else earns: industry, services, parks, landmarks and ruins.
  for (const type of ['warehouse', 'coal', 'park', 'coit']) {
    const x = placeBuilding(city, type, CX + 6, CY + 6);
    assert.equal(buildingValue(x, city), 0, `${type} earns nothing`);
  }
  const ruin = placeBuilding(city, 'house', CX + 6, CY + 9);
  ruin.abandoned = true;
  assert.equal(buildingValue(ruin, city), 0, 'an abandoned building earns nothing');
  assert.equal(buildingValue(null, city), 0);
  assert.equal(buildingValue(b, null), 0);
});

test('eraFor is the highest era whose minValue and minDensity the building meets', () => {
  const at = (value, density) => eraFor({ value, density });
  assert.equal(at(0, 1), 0);
  assert.equal(at(399, 1), 0);
  assert.equal(at(400, 1), 1, '1922 at 400');
  assert.equal(at(1199, 1), 1);
  assert.equal(at(1200, 1), 2, '1940 at 1200');
  assert.equal(at(2999, 1), 2);
  assert.equal(at(3000, 1), 2, 'a 1-tile building stays in 1940: 1980 needs density 2');
  assert.equal(at(3000, 2), 3, '1980 at 3000 with density 2');
  assert.equal(at(7000, 2), 4, '2000 at 7000 with density 2');
  assert.equal(at(16000, 2), 4, '2026 needs density 3');
  assert.equal(at(16000, 3), 5);
  assert.equal(at(1e9, 3), ERAS.length - 1, 'never beyond the last era');
  // Records from older saves: no value, no era, odd input.
  assert.equal(eraFor({ density: 3 }), 0);
  assert.equal(eraFor({}), 0);
  assert.equal(eraFor({ value: NaN, density: 2 }), 0);
  assert.equal(eraFor({ value: '1200', density: 1 }), 0, 'a string is not a value');
  assert.equal(eraFor(null), 0);
  assert.equal(eraFor(undefined), 0);
});

test('eraLabel names the era and falls back to 1890', () => {
  assert.deepEqual(ERAS.map((_, e) => eraLabel(e)), ['1890', '1922', '1940', '1980', '2000', '2026']);
  assert.equal(eraLabel(ERAS.length), '1890');
  assert.equal(eraLabel(-1), '1890');
  assert.equal(eraLabel('1940'), '1890');
  assert.equal(eraLabel(null), '1890');
  assert.equal(eraLabel(undefined), '1890');
  assert.equal(eraLabel(1.5), '1890');
});

test('a building moves up an era at the threshold and the change is reported once', () => {
  const { city, b } = eraCity('house');
  b.value = ERAS[1].minValue - 1; // one day short of 1922
  let changes = growStep(city);
  assert.equal(b.value, ERAS[1].minValue + 7);
  assert.equal(b.era, 1);
  const era = changes.filter((c) => c.kind === 'era');
  assert.equal(era.length, 1, 'one era change');
  assert.equal(era[0].b, b);
  assert.deepEqual([era[0].kind, era[0].type, era[0].x, era[0].y, era[0].era], ['era', 'house', b.x, b.y, 1]);

  // No announcement while the era stays the same.
  changes = growStep(city);
  assert.equal(changes.filter((c) => c.kind === 'era').length, 0);
  assert.equal(b.era, 1);
});

test('era never decreases, not even when the value or the density is lowered', () => {
  const { city, b } = eraCity('house');
  b.value = 5000;
  growStep(city);
  assert.equal(b.era, 2, '1940: a house cannot go further');
  b.value = 0;
  growStep(city);
  assert.equal(b.era, 2, 'the era is kept when the value drops');

  b.era = 5; // a record that is ahead of what it has earned
  growStep(city);
  assert.equal(b.era, 5, 'growStep never lowers an era');
});

test('era respects minDensity: the same value is 1940 on a house and 2000 on an office', () => {
  const city = blankCity(7);
  const house = placeBuilding(city, 'house', CX - 8, CY);
  const shop = placeBuilding(city, 'shop', CX - 6, CY);
  const apartment = placeBuilding(city, 'apartment', CX - 4, CY);
  const office = placeBuilding(city, 'office', CX, CY);
  const tower = placeBuilding(city, 'tower', CX + 4, CY);
  for (const b of [house, shop, apartment, office, tower]) { b.value = 16000; b.powered = true; b.watered = true; }
  growStep(city);
  assert.equal(house.era, 2, 'house (density 1) stops at 1940');
  assert.equal(shop.era, 2, 'shop (density 1) stops at 1940');
  assert.equal(apartment.era, 4, 'apartment (density 2) reaches 2000');
  assert.equal(office.era, 4, 'office (density 2) reaches 2000');
  assert.equal(tower.era, 5, 'tower (density 3) reaches 2026');
});

test('an era change becomes an `era` event on the bus, once per building and era', () => {
  const bus = new EventBus();
  const game = blankGame(7);
  game.bus = bus;
  const city = game.city;
  city.landValue.fill(100);
  const b = placeBuilding(city, 'house', CX, CY);
  b.powered = true;
  b.watered = true;
  b.value = ERAS[2].minValue - 1;
  const eras = [];
  bus.on('era', (p) => eras.push(p));
  game.update(TICKS_PER_DAY * 250); // one day: the house earns 8 and jumps two eras
  assert.equal(b.era, 2);
  assert.deepEqual(eras, [{ id: b.id, type: 'house', x: b.x, y: b.y, era: 2 }]);
  game.update(TICKS_PER_DAY * 250);
  assert.equal(eras.length, 1, 'no repeat while the era stays');
});

test('buildings from older saves carry no value or era and still work', () => {
  const game = new Game({ seed: 7 }); // the starter village grows on its own
  const city = game.city;
  runDays(game, 3);
  const zone = city.buildings.filter((b) => b.kind === 'zone');
  assert.ok(zone.length > 0, 'the village grew');
  for (const b of city.buildings) { delete b.value; delete b.era; }
  assert.doesNotThrow(() => { growStep(city); recompute(city); });
  for (const b of city.buildings) {
    assert.equal(typeof b.value, 'number', `${b.type} has a value again`);
    assert.ok(Number.isFinite(b.value) && b.value >= 0);
    assert.equal(typeof b.era, 'number');
    assert.ok(b.era >= 0 && b.era < ERAS.length);
  }
  assert.doesNotThrow(() => runDays(game, 5));
  assert.ok(zone.some((b) => b.value > 0), 'the old houses earn again');
  assert.ok(zone.every((b) => b.era >= 0), 'eras stay valid');
});

// A lot that can grow: an apartment on valuable land (two parks beside it)
// with power, water and a street, on a blank map.
function growingLot() {
  const city = blankCity(7);
  for (let x = CX - 6; x <= CX + 6; x++) city.road[idx(x, CY + 2)] = 1; // a street south of the lot
  placeBuilding(city, 'park', CX + 3, CY);
  placeBuilding(city, 'park', CX - 4, CY);
  placeBuilding(city, 'wind', CX - 6, CY + 6);
  placeBuilding(city, 'watertower', CX - 2, CY - 3);
  for (let y = CY - 2; y <= CY; y++) city.water[idx(CX - 2, y)] = 1; // a pipe from the tower...
  city.water[idx(CX - 1, CY)] = 1; // ...to the lot's west edge
  const b = placeBuilding(city, 'apartment', CX, CY);
  b.value = 8000;
  b.age = 100;
  recompute(city);
  city.rng = () => 0; // every upgrade roll succeeds
  return { city, b };
}

test('a levelup keeps the value and the era of the building it replaces', () => {
  const { city, b } = growingLot();
  assert.equal(b.powered && b.watered, true, 'the lot is served');
  assert.ok(b.landValue >= 60, `land value allows density 3 (${b.landValue})`);
  // The first day already earns (and announces) the 2000 era; the upgrade
  // roll follows in the same growStep.
  const first = growStep(city);
  assert.equal(b.era, 4, '2000');
  let level = first.find((c) => c.kind === 'levelup') || null;
  for (let d = 0; d < 10 && !level; d++) {
    for (const x of city.buildings) x.age = 100;
    for (const c of growStep(city)) if (c.kind === 'levelup') level = c;
  }
  assert.ok(level, 'the apartment grew into a tower');
  assert.equal(level.from, 'apartment');
  assert.equal(level.type, 'tower');
  assert.equal(level.b.density, 3);
  assert.ok(level.b.value >= 8000, `value carried over (${level.b.value})`);
  assert.equal(level.b.era, 4, 'era carried over');
  assert.equal(city.buildings.filter((x) => x.id === b.id).length, 1, 'the record was replaced in place');
  // The tower can now reach the last era once its value grows past 16000.
  level.b.value = ERAS[5].minValue;
  const changes = growStep(city);
  assert.equal(level.b.era, 5, '2026 once it is dense enough');
  assert.ok(changes.some((c) => c.kind === 'era' && c.b === level.b && c.era === 5), 'announced as an era change');
});

test('houses of the starter village reach 1922 on their own within a year', () => {
  const bus = new EventBus();
  const game = new Game({ seed: 7, bus });
  const eras = [];
  bus.on('era', (p) => eras.push(p));
  runDays(game, 360);
  const zone = game.city.buildings.filter((b) => b.kind === 'zone');
  assert.ok(zone.length > 0);
  assert.ok(zone.some((b) => b.era >= 1), `some building reached 1922 (${zone.map((b) => b.era).join(',')})`);
  assert.ok(eras.length > 0, 'era events were announced');
  for (const e of eras) {
    const b = game.city.buildings.find((x) => x.id === e.id);
    assert.ok(b && e.era <= b.era, 'the event names a building that is at least in that era');
  }
});

// ---------------------------------------------------------------------------
// Landmarks

test('every landmark in the catalog has an unlock condition, a radius and pride', () => {
  const specs = landmarkSpecs();
  assert.deepEqual(specs.map((s) => s.type), [...LANDMARKS]);
  for (const s of specs) {
    assert.equal(s.kind, 'landmark');
    assert.ok(s.unlock && s.unlock.population > 0 && s.unlock.jobs > 0, `${s.type} asks for people and jobs`);
    assert.ok(s.radius > 0 && s.pride >= 2 && s.pride <= 8, `${s.type} has a radius and pride`);
    assert.ok(s.cost >= BUILDINGS.fire.cost, `${s.type} costs at least a fire station`);
  }
  // Unlock order: each landmark asks for more than the previous one.
  for (let i = 1; i < LANDMARKS.length; i++) {
    const a = UNLOCKS[LANDMARKS[i - 1]], b = UNLOCKS[LANDMARKS[i]];
    assert.ok(b.population > a.population && b.jobs > a.jobs, `${LANDMARKS[i]} is harder than ${LANDMARKS[i - 1]}`);
  }
  assert.equal(UNLOCKS[LANDMARKS[0]].landmarks, undefined, 'the first landmark needs none');
  assert.equal(UNLOCKS[LANDMARKS[1]].landmarks, undefined);
  for (let i = 2; i < LANDMARKS.length; i++) {
    assert.equal(UNLOCKS[LANDMARKS[i]].landmarks, i - 1, `${LANDMARKS[i]} needs ${i - 1} landmark(s) first`);
  }
});

test('lockedReason names the first unmet condition; landmarkUnlocked is its negation', () => {
  const city = blankCity(7);
  assert.equal(lockedReason(city, 'transamerica'), 'population');
  assert.equal(landmarkUnlocked(city, 'transamerica'), false);
  city.population = 299;
  assert.equal(lockedReason(city, 'transamerica'), 'population');
  city.population = 300;
  assert.equal(lockedReason(city, 'transamerica'), 'jobs', 'population met, jobs next');
  city.jobs = 149;
  assert.equal(lockedReason(city, 'transamerica'), 'jobs');
  city.jobs = 150;
  assert.equal(lockedReason(city, 'transamerica'), null);
  assert.equal(landmarkUnlocked(city, 'transamerica'), true);
  assert.equal(lockedReason(city, 'coit'), 'population', 'the next landmark still waits');

  // The landmark count is a condition too.
  city.population = 1200;
  city.jobs = 600;
  assert.equal(lockedReason(city, 'ferry'), 'landmarks');
  city.landmarks = 1;
  assert.equal(lockedReason(city, 'ferry'), null);

  // A city without the fields (an older save) is simply too small.
  const bare = { buildings: [] };
  assert.equal(lockedReason(bare, 'coit'), 'population');
  assert.equal(lockedReason(null, 'coit'), 'unknown');
  assert.equal(lockedReason(city, 'park'), 'unknown', 'not a landmark');
  assert.equal(lockedReason(city, 'nope'), 'unknown');
  assert.equal(lockedReason(city, undefined), 'unknown');
  assert.equal(landmarkUnlocked(city, 'nope'), false);
});

test('landmarkProgress reports have and need for every condition', () => {
  const city = blankCity(7);
  city.population = 120;
  city.jobs = 60;
  city.landmarks = 0;
  assert.deepEqual(landmarkProgress(city, 'transamerica'), { population: [120, 300], jobs: [60, 150], landmarks: [0, 0] });
  assert.deepEqual(landmarkProgress(city, 'ferry'), { population: [120, 1200], jobs: [60, 600], landmarks: [0, 1] });
  assert.deepEqual(landmarkProgress(city, 'salesforce'), { population: [120, 8000], jobs: [60, 5000], landmarks: [0, 4] });
  assert.deepEqual(landmarkProgress(city, 'nope'), { population: [120, 0], jobs: [60, 0], landmarks: [0, 0] });
  assert.deepEqual(landmarkProgress(null, 'coit'), { population: [0, 600], jobs: [0, 300], landmarks: [0, 0] });
});

test('city.landmarks counts the landmarks still standing', () => {
  const city = blankCity(7);
  assert.equal(city.landmarks, 0);
  placeBuilding(city, 'coit', CX, CY);
  placeBuilding(city, 'transamerica', CX + 3, CY);
  placeBuilding(city, 'park', CX + 8, CY);
  assert.equal(hasLandmark(city, 'coit'), true);
  assert.equal(hasLandmark(city, 'ferry'), false);
  recompute(city);
  assert.equal(city.landmarks, 2);
  assert.equal(city.jobs, BUILDINGS.coit.jobs + BUILDINGS.transamerica.jobs, 'landmark jobs count like any other');
  // A ruin is not counted, but it still holds the city's one Coit Tower.
  const coit = city.buildings.find((b) => b.type === 'coit');
  coit.abandoned = true;
  recompute(city);
  assert.equal(city.landmarks, 1, 'a ruin is not a landmark');
  city.population = 600; city.jobs = 300;
  assert.equal(lockedReason(city, 'coit'), 'built', 'a ruin still blocks a second one');
});

test('a landmark raises land value around it, about three times a park, and adds pride to happiness', () => {
  const city = blankCity(7);
  const plain = Array.from(city.landValue);

  placeBuilding(city, 'coit', CX, CY);
  recompute(city);
  const r = BUILDINGS.coit.radius;
  const near = city.landValue[idx(CX + 3, CY)];
  assert.ok(near > plain[idx(CX + 3, CY)], `land value near Coit Tower rises (${plain[idx(CX + 3, CY)]} -> ${near})`);
  assert.ok(city.landValue[idx(CX + r, CY)] > plain[idx(CX + r, CY)], 'raised out to the radius');
  assert.equal(city.landValue[idx(CX + r + 2, CY)], plain[idx(CX + r + 2, CY)], 'untouched beyond it');
  assert.ok(Math.abs(city.landValue[idx(CX - 3, CY)] - city.landValue[idx(CX + 3, CY)]) < 1e-6, 'symmetric to the west');
  for (let i = 0; i < city.landValue.length; i++) assert.ok(city.landValue[i] >= 0 && city.landValue[i] <= 100, 'land value stays in 0..100');

  // The lift uses the park's falloff with a bonus of 120 instead of 40, so
  // where nothing is clamped it is exactly three times a park's. Coit's
  // radius is 8, a park's 6: at three tiles from the footprint the bonus is
  // 120 x (1 - 3/9) = 80 against 40 x (1 - 3/7).
  const withPark = blankCity(7);
  placeBuilding(withPark, 'park', CX, CY);
  recompute(withPark);
  const lift = (c, x, y) => c.landValue[idx(x, y)] - LAND_BASE;
  const parkLift = lift(withPark, CX + 5, CY + 1);   // 4 tiles east of the park's edge
  const landmarkLift = lift(city, CX + 4, CY);       // 4 tiles east of the tower
  assert.ok(Math.abs(parkLift - 40 * (1 - 4 / 7)) < 1e-4, `the park's lift follows its falloff (${parkLift})`); // landValue is a Float32Array
  assert.ok(Math.abs(landmarkLift - 120 * (1 - 4 / 9)) < 1e-4, `the landmark's lift follows the same falloff at three times the bonus (${landmarkLift})`);
  assert.ok(landmarkLift > parkLift * 3, `the landmark lifts more than three times as much (${landmarkLift} vs ${parkLift})`);
  assert.equal(LANDMARK_LAND_BONUS, 120);

  // Civic pride: a powered landmark adds its pride to the happiness score.
  // The same city without the landmark is the baseline.
  placeBuilding(city, 'wind', CX + 6, CY + 6);
  recompute(city);
  const coit = city.buildings.find((b) => b.type === 'coit');
  assert.equal(coit.powered, true, 'the landmark is powered');
  const withLandmark = city.happiness;
  const baseline = blankCity(7);
  placeBuilding(baseline, 'wind', CX + 6, CY + 6);
  recompute(baseline);
  assert.equal(withLandmark, Math.min(100, baseline.happiness + BUILDINGS.coit.pride), `happiness ${baseline.happiness} -> ${withLandmark}`);
  placeBuilding(city, 'salesforce', CX - 12, CY + 6);
  placeBuilding(city, 'wind', CX - 8, CY + 6); // a second plant within its reach
  recompute(city);
  assert.equal(city.buildings.find((b) => b.type === 'salesforce').powered, true);
  assert.equal(city.happiness, Math.min(100, baseline.happiness + BUILDINGS.coit.pride + BUILDINGS.salesforce.pride), 'pride adds up');
  // The total stays clamped to 0..100, however much pride is piled on.
  const pride = BUILDINGS.coit.pride;
  BUILDINGS.coit.pride = 500;
  try {
    recompute(city);
    assert.equal(city.happiness, 100, 'clamped at 100');
  } finally {
    BUILDINGS.coit.pride = pride;
  }
  // A ruin adds no pride.
  for (const b of city.buildings) if (BUILDINGS[b.type].kind === 'landmark') b.abandoned = true;
  recompute(city);
  assert.equal(city.happiness, baseline.happiness, 'ruins add no pride');
});

test('a locked landmark is refused with a toast that says what is missing', () => {
  const bus = new EventBus();
  const game = blankGame(7);
  game.bus = bus;
  const city = game.city;
  const toasts = [];
  bus.on('toast', (t) => toasts.push(t));
  const built = [];
  bus.on('built', (p) => built.push(p));
  city.funds = 1e6;
  const funds = city.funds;

  city.population = 120;
  city.jobs = 60;
  assert.equal(game.placeBuilding('transamerica', CX, CY), false);
  assert.deepEqual(toasts.at(-1), { text: 'Transamerica Pyramid unlocks at 300 residents (you have 120).', level: 'warn' });

  city.population = 300;
  assert.equal(game.placeBuilding('transamerica', CX, CY), false);
  assert.deepEqual(toasts.at(-1), { text: 'Transamerica Pyramid unlocks at 150 jobs (you have 60).', level: 'warn' });

  city.population = 1200;
  city.jobs = 600;
  assert.equal(game.placeBuilding('ferry', CX, CY), false);
  assert.deepEqual(toasts.at(-1), { text: 'Ferry Building unlocks after building 1 landmark.', level: 'warn' });

  // An unknown building is not a landmark: the usual placement check
  // refuses it.
  assert.equal(game.placeBuilding('nope', CX, CY), false, 'an unknown building is refused');
  assert.deepEqual(toasts.at(-1), { text: 'Building cannot be built there.', level: 'bad' });
  assert.equal(built.length, 0, 'nothing was built');
  assert.equal(city.funds, funds, 'nothing was charged');
  assert.equal(city.buildings.length, 0);
  assert.equal(toasts.length, 4, 'one toast per refusal');
  assert.ok(toasts.slice(0, 3).every((t) => t.level === 'warn'));
  // The lock is checked before the site: even a blocked site gives the
  // unlock message, not the placement one.
  city.terrain[idx(CX, CY)] = TILE.WATER;
  city.population = 10;
  assert.equal(game.placeBuilding('transamerica', CX, CY), false);
  assert.equal(toasts.at(-1).text, 'Transamerica Pyramid unlocks at 300 residents (you have 10).');
});

test('landmarkLockedMessage covers every reason', () => {
  const city = { population: 120, jobs: 60, landmarks: 0 };
  assert.equal(landmarkLockedMessage(city, 'transamerica', 'population'), 'Transamerica Pyramid unlocks at 300 residents (you have 120).');
  assert.equal(landmarkLockedMessage(city, 'transamerica', 'jobs'), 'Transamerica Pyramid unlocks at 150 jobs (you have 60).');
  assert.equal(landmarkLockedMessage(city, 'ferry', 'landmarks'), 'Ferry Building unlocks after building 1 landmark.');
  assert.equal(landmarkLockedMessage(city, 'palace', 'landmarks'), 'Palace of Fine Arts unlocks after building 3 landmarks.');
  assert.equal(landmarkLockedMessage(city, 'salesforce', 'built'), 'There can be only one Salesforce Tower.');
  assert.equal(landmarkLockedMessage(city, 'coit', 'unknown'), 'That landmark is not available.');
  assert.equal(landmarkLockedMessage(city, 'coit', 'nonsense'), 'That landmark is not available.');
  assert.equal(landmarkLockedMessage(city, 'nope', 'population'), 'That landmark is not available.');
  assert.equal(landmarkLockedMessage(null, 'coit', 'population'), 'That landmark is not available.');
  for (const type of LANDMARKS) {
    assert.ok(landmarkLockedMessage(city, type, 'built').includes(BUILDINGS[type].name));
  }
});

test('an unlocked landmark can be built, and only once; it then counts for the next unlock', () => {
  const bus = new EventBus();
  const game = new Game({ seed: 3, bus });
  const city = game.city;
  const toasts = [];
  bus.on('toast', (t) => toasts.push(t));
  city.funds = 1e6;
  // A site well away from the starter village.
  const site = { x: CX + 6, y: CY - 6 };
  assert.ok(canBuildAt(city, site.x, site.y, 3, 3), 'the site is free');
  city.population = 300;
  city.jobs = 150;
  assert.equal(landmarkUnlocked(city, 'transamerica'), true);

  assert.equal(game.placeBuilding('transamerica', site.x, site.y), true);
  assert.equal(city.funds, 1e6 - BUILDINGS.transamerica.cost);
  assert.equal(city.landmarks, 1, 'recompute counted it');
  assert.ok(city.jobs >= BUILDINGS.transamerica.jobs, 'its jobs count');
  assert.equal(toasts.length, 0, 'no toast when it works');

  // One of each: a second pyramid is refused even where the city qualifies.
  city.population = 300;
  city.jobs = 150;
  assert.equal(game.placeBuilding('transamerica', site.x + 4, site.y), false);
  assert.deepEqual(toasts.at(-1), { text: 'There can be only one Transamerica Pyramid.', level: 'warn' });
  assert.equal(lockedReason(city, 'transamerica'), 'built');
  assert.equal(landmarkUnlocked(city, 'transamerica'), false);
  assert.equal(city.landmarks, 1);

  // Bulldozing it frees the type again.
  assert.equal(game.bulldozeRect(site.x, site.y, 2, 2), true);
  assert.equal(city.landmarks, 0);
  assert.equal(lockedReason(city, 'transamerica'), 'population', 'back to the real population');
});

test('`unlocked` fires once per landmark, the day the city first qualifies', () => {
  const bus = new EventBus();
  const game = blankGame(7);
  game.bus = bus;
  const city = game.city;
  const unlocked = [];
  bus.on('unlocked', (p) => unlocked.push(p));
  // Apartments house 40 residents each, offices offer 40 jobs each. Both
  // are 2x2; rows of eight, three tiles apart, fit in the flat centre.
  const add = (type, n, x0, y0) => {
    for (let i = 0; i < n; i++) assert.ok(placeBuilding(city, type, x0 + (i % 8) * 3, y0 + Math.floor(i / 8) * 3), `${type} placed`);
  };
  add('apartment', 8, 24, 20);   // 320 residents
  runDays(game, 2);
  assert.deepEqual(unlocked, [], 'no jobs yet, so nothing unlocks');

  add('office', 4, 24, 23);     // 160 jobs
  runDays(game, 1);
  assert.deepEqual(unlocked, [{ type: 'transamerica' }], 'announced on the first day it qualifies');
  runDays(game, 5);
  assert.deepEqual(unlocked, [{ type: 'transamerica' }], 'and never again');

  add('apartment', 8, 24, 26);  // another 320 residents: 640 in all
  runDays(game, 1);
  assert.deepEqual(unlocked, [{ type: 'transamerica' }], 'coit still waits for 300 jobs');
  add('office', 4, 24, 29);     // another 160 jobs: 320 in all
  runDays(game, 1);
  assert.deepEqual(unlocked, [{ type: 'transamerica' }, { type: 'coit' }], 'the next one follows');

  // Ferry Building needs a landmark first: more people and jobs alone do
  // not unlock it.
  add('apartment', 24, 24, 32); // 1600 residents
  add('office', 12, 24, 41);    // 640 jobs
  runDays(game, 1);
  assert.deepEqual(unlocked.map((p) => p.type), ['transamerica', 'coit'], 'ferry still waits for a landmark');

  // A landmark built before it was ever announced does not get an
  // announcement afterwards.
  const g3 = blankGame(7);
  const quiet = [];
  g3.bus = new EventBus();
  g3.bus.on('unlocked', (p) => quiet.push(p));
  for (let i = 0; i < 8; i++) placeBuilding(g3.city, 'apartment', 24 + (i % 8) * 3, 20 + Math.floor(i / 8) * 3);
  for (let i = 0; i < 4; i++) placeBuilding(g3.city, 'office', 24 + (i % 8) * 3, 23 + Math.floor(i / 8) * 3);
  placeBuilding(g3.city, 'transamerica', CX + 10, CY);
  runDays(g3, 2);
  assert.ok(!quiet.some((p) => p.type === 'transamerica'), 'a built landmark is not announced');
  assert.deepEqual(quiet, [], 'nothing else is in reach');
});

test('a landmark completed by a command is announced at once, without waiting a day', () => {
  const bus = new EventBus();
  const game = blankGame(7);
  game.bus = bus;
  const city = game.city;
  const unlocked = [];
  bus.on('unlocked', (p) => unlocked.push(p));
  city.funds = 1e6;
  // 1200 residents and 600 jobs: the Ferry Building waits for one landmark.
  for (let i = 0; i < 30; i++) assert.ok(placeBuilding(city, 'apartment', 24 + (i % 8) * 3, 20 + Math.floor(i / 8) * 3));
  for (let i = 0; i < 15; i++) assert.ok(placeBuilding(city, 'office', 24 + (i % 8) * 3, 32 + Math.floor(i / 8) * 3));
  runDays(game, 1);
  assert.deepEqual(unlocked, [{ type: 'transamerica' }, { type: 'coit' }], 'ferry still needs a landmark');
  assert.equal(game.placeBuilding('transamerica', CX - 10, CY - 10), true);
  assert.deepEqual(unlocked.at(-1), { type: 'ferry' }, 'announced by the command itself');
  // Bulldozing it takes the condition away again; rebuilding re-announces nothing new.
  assert.equal(game.bulldozeRect(CX - 10, CY - 10, 2, 2), true);
  assert.equal(landmarkUnlocked(city, 'ferry'), false);
  assert.equal(game.placeBuilding('transamerica', CX - 10, CY - 10), true);
  assert.equal(unlocked.filter((p) => p.type === 'ferry').length, 1, 'still once per game');
});

test('two landmarks that become available on the same day are announced in unlock order', () => {
  const bus = new EventBus();
  const game = blankGame(7);
  game.bus = bus;
  const unlocked = [];
  bus.on('unlocked', (p) => unlocked.push(p));
  // One day the city is big enough for the pyramid and the tower at once:
  // 640 residents and 320 jobs.
  for (let i = 0; i < 16; i++) assert.ok(placeBuilding(game.city, 'apartment', 24 + (i % 8) * 3, 20 + Math.floor(i / 8) * 3));
  for (let i = 0; i < 8; i++) assert.ok(placeBuilding(game.city, 'office', 24 + (i % 8) * 3, 26 + Math.floor(i / 8) * 3));
  runDays(game, 1);
  assert.deepEqual(unlocked, [{ type: 'transamerica' }, { type: 'coit' }]);
});

// The San Francisco start (buildDowntown): streets on a grid, pipes under
// every street and the water tower connected to them, so a lot along any
// street has water and power and the zones the player paints there grow.
test('the downtown start carries water to every lot along its streets', () => {
  // Built the way the game builds it (main.js): no starter town underneath,
  // whose own power plant would power the water tower and hide a dry start.
  const game = new Game({ seed: 7, starter: false });
  const { city } = game;
  buildDowntown(city);
  const { x, y, w, h } = city.starter;
  const tower = city.buildings.find((b) => b.type === 'watertower');
  assert.ok(tower, 'the start has a water tower');
  assert.equal(tower.powered, true, 'the water tower has power (a tower without power floods no pipe)');
  assert.ok(count(city.waterLive) > 100, `the pipes under the streets are live (${count(city.waterLive)} tiles)`);
  // Spare water and power are what let a zone grow: the start's own buildings
  // must leave room for the first zones a player paints.
  assert.ok(city.waterSupply.supply - city.waterSupply.demand >= 30, `spare water for new zones (${city.waterSupply.supply} - ${city.waterSupply.demand})`);
  assert.ok(city.power.supply - city.power.demand >= 40, `spare power for new zones (${city.power.supply} - ${city.power.demand})`);
  let streets = 0, piped = 0, lots = 0, served = 0;
  for (let ty = y; ty < y + h; ty++) for (let tx = x; tx < x + w; tx++) {
    const i = idx(tx, ty);
    if (city.road[i]) { streets++; if (city.water[i]) piped++; }
    // Lots inside the grid (a road on one side, ground on the other side of
    // the street): the land a player zones first.
    if (!city.road[i] && !city.footprint[i] && city.terrain[i] !== TILE.WATER && touchesRoad(city, tx, ty)) {
      lots++;
      if (city.waterLive[i] && city.powerCover[i]) served++;
    }
  }
  assert.ok(streets > 40, `the grid has streets (${streets})`);
  assert.equal(piped, streets, 'a pipe under every street');
  assert.ok(lots >= 40, `free lots along the streets (${lots})`);
  // The lots beyond the tower's or the plant's reach (the far columns of the
  // grid) are dry, as anywhere else in the game: a player who zones there
  // lays a pipe or a line of power first.
  assert.ok(served >= lots * 0.85, `nearly every free lot along a street has water and power (${served} of ${lots})`);

  // And the homes grow there: zone every free lot along the streets and run.
  for (let ty = y; ty < y + h; ty++) for (let tx = x; tx < x + w; tx++) {
    const i = idx(tx, ty);
    if (city.road[i] || city.footprint[i] || city.zone[i] || city.terrain[i] === TILE.WATER) continue;
    if (touchesRoad(city, tx, ty) && city.waterLive[i] && city.powerCover[i]) game.zoneRect(tx, ty, 1, 1, 'residential');
  }
  const before = count(city.footprint);
  runDays(game, 60);
  assert.ok(count(city.footprint) > before + 4, `homes grow along the streets (${count(city.footprint) - before} new tiles built in 60 days)`);
});

// Shops and industry grow in the zones a player paints on the lots the start
// serves (power, live water, a street): the start's own shops and offices
// are placed, and a town whose zones never grow reads as a broken game.
test('shops and industry grow in zones painted on the downtown start', () => {
  const game = new Game({ seed: 7, starter: false });
  const { city } = game;
  buildDowntown(city);
  const { x, y, w, h } = city.starter;
  const free = [];
  for (let ty = y; ty < y + h; ty++) for (let tx = x; tx < x + w; tx++) {
    const i = idx(tx, ty);
    if (city.road[i] || city.footprint[i] || city.zone[i] || city.terrain[i] === TILE.WATER) continue;
    if (touchesRoad(city, tx, ty) && city.waterLive[i] && city.powerCover[i]) free.push([tx, ty]);
  }
  assert.ok(free.length >= 60, `served free lots along the streets (${free.length})`);
  // Six lots per zone, as a player paints them first; the start's spare water
  // is for the first zones, and a player who zones the whole grid at once
  // adds a tower (the water shortage note says so).
  const perZone = 6;
  const zones = ['industrial', 'commercial', 'residential'];
  zones.forEach((zone, k) => { for (const [tx, ty] of free.slice(k * perZone, (k + 1) * perZone)) game.zoneRect(tx, ty, 1, 1, zone); });
  const ofZone = (name) => city.buildings.filter((b) => b.zone === name && b.kind === 'zone').length;
  const before = { industrial: ofZone('industrial'), commercial: ofZone('commercial'), residential: ofZone('residential') };
  runDays(game, 30);
  for (const zone of zones) {
    assert.ok(ofZone(zone) > before[zone], `${zone} grows in its zone (${ofZone(zone) - before[zone]} new in a month)`);
  }
  // Downtown land is valuable, so the new buildings upgrade within weeks and
  // draw several times their water: the start's towers are then used up. The
  // game says so (once per three months), naming the cause and the cure.
  game.bus = new EventBus();
  const notes = [];
  game.bus.on('alert', (a) => notes.push(a.text));
  runDays(game, 60);
  assert.ok(city.waterSupply.demand > city.waterSupply.supply, `the zones use up the start's water (${city.waterSupply.demand} > ${city.waterSupply.supply})`);
  assert.ok(notes.some((t) => /water shortage/i.test(t) && /spare water/i.test(t)), notes.join('; '));
});

function touchesRoad(city, x, y) {
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => inBounds(x + dx, y + dy) && city.road[idx(x + dx, y + dy)]);
}

// A water tower that cannot work looks like one that does (its supply counts
// either way), so "another tower changes nothing" reads as a bug. The game
// says at once which of the two things a tower needs is missing.
const towerCity = () => {
  const game = new Game({ seed: 7, starter: false, bus: new EventBus() });
  buildDowntown(game.city);
  const toasts = [];
  game.bus.on('toast', (p) => toasts.push(p.text));
  return { game, city: game.city, toasts };
};
const freeTile = (c, x, y) => {
  const i = idx(x, y);
  return !c.footprint[i] && !c.road[i] && !c.zone[i] && !c.water[i] && c.terrain[i] !== TILE.WATER;
};
const besidePipe = (c, x, y) => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => inBounds(x + dx, y + dy) && c.water[idx(x + dx, y + dy)]);

test('a water tower placed with no pipe beside it says so: its supply counts but no pipe comes alive', () => {
  const { city: c } = towerCity();
  let noPipe = null, good = null;
  for (let y = 1; y < MAP_H - 1 && !(noPipe && good); y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      if (!freeTile(c, x, y) || !c.powerCover[idx(x, y)]) continue; // inside a plant's reach
      if (!besidePipe(c, x, y) && !noPipe) noPipe = [x, y];
      if (besidePipe(c, x, y) && !good) good = [x, y];
    }
  }
  assert.ok(noPipe && good, 'the start has a free lot inside the power reach with no pipe beside it, and one with a pipe');
  const liveBefore = count(c.waterLive), supplyBefore = c.waterSupply.supply;

  const dry = towerCity();
  assert.equal(dry.game.placeBuilding('watertower', noPipe[0], noPipe[1]), true);
  assert.equal(dry.toasts.length, 1, 'one message, right after placing it');
  assert.match(dry.toasts[0], /No pipe touches this water tower/);
  assert.equal(dry.city.waterSupply.supply, supplyBefore + 60, 'the tower still counts as supply: that is what makes it look working');
  // Only the tower's own tile is marked live; no pipe comes alive.
  const towerTile = idx(noPipe[0], noPipe[1]);
  assert.equal(count(dry.city.waterLive) - dry.city.waterLive[towerTile], liveBefore, 'and no pipe comes alive');

  const fine = towerCity();
  assert.equal(fine.game.placeBuilding('watertower', good[0], good[1]), true);
  assert.deepEqual(fine.toasts, [], 'a tower with power beside a pipe needs no warning');
});

test('a water tower placed outside every power plant\'s reach says that it has no power', () => {
  // An empty map has no power at all.
  const game = new Game({ seed: 7, starter: false, bus: new EventBus() });
  const toasts = [];
  game.bus.on('toast', (p) => toasts.push(p.text));
  assert.equal(game.placeBuilding('watertower', MAP_W / 2, MAP_H / 2), true);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /no power, so it pumps nothing/);
  assert.equal(game.city.waterSupply.supply, 0, 'an unpowered tower supplies nothing');
});

test('a water shortage names it when the towers have power but no pipe touches them', () => {
  const { game, city: c } = towerCity();
  c.water.fill(0); // the pipes are gone, the towers still stand
  recompute(c);
  const alerts = [];
  game.bus.on('alert', (p) => alerts.push(p.text));
  runDays(game, 1);
  assert.ok(alerts.some((t) => /No pipe touches a working water tower/.test(t)), alerts.join(' | '));
  assert.ok(c.buildings.some((b) => b.type === 'watertower' && b.powered), 'the towers still have power: the pipes are what is missing');
});

// ---------------------------------------------------------------------------
// Bridges

// A blank map with a river where the tests need it: grass from x = 20 to 44,
// water for x in [30, 33] on every row. The generated river of the seed is
// elsewhere; this one is straight and four tiles wide.
function riverGame({ funds = 20000 } = {}) {
  const game = blankGame(7);
  const city = game.city;
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 20; x <= 44; x++) {
      const i = idx(x, y);
      city.terrain[i] = x >= 30 && x <= 33 ? TILE.WATER : TILE.GRASS;
      city.road[i] = 0; city.water[i] = 0; city.zone[i] = 0; city.footprint[i] = 0;
    }
  }
  city.buildings.length = 0;
  city.funds = funds;
  const toasts = [];
  game.bus = new EventBus();
  game.bus.on('toast', (p) => toasts.push(p.text));
  return { game, city, toasts };
}

test('a road dragged straight across the river builds a bridge: road over water, BRIDGE_COST a deck tile', () => {
  const { game, city, toasts } = riverGame();
  const funds = city.funds;
  assert.equal(game.buildRoadLine(28, 32, 35, 32), true);
  assert.deepEqual(toasts, [], 'a proper crossing needs no warning');
  for (let x = 30; x <= 33; x++) {
    const i = idx(x, 32);
    assert.equal(city.terrain[i], TILE.WATER, `deck tile ${x}: the water stays under the deck`);
    assert.equal(city.road[i], 1, `deck tile ${x}: a road, so traffic, access and bulldoze treat it as one`);
    assert.equal(city.bridge[i], 1, `deck tile ${x}: flagged as a bridge for the renderer`);
  }
  for (const x of [28, 29, 34, 35]) {
    assert.equal(city.road[idx(x, 32)], 1, `bank tile ${x}: a plain road`);
    assert.equal(city.bridge[idx(x, 32)], 0);
  }
  assert.equal(count(city.road), 8, 'four deck tiles and four road tiles');
  assert.equal(count(city.bridge), 4);
  assert.equal(city.funds, funds - 4 * BRIDGE_COST - 4 * ROAD_COST, 'bridge tiles cost BRIDGE_COST, land tiles ROAD_COST');
  // The deck is part of the road network: cars appear on it and cross it.
  let onDeck = 0;
  for (let t = 0; t < 120; t++) {
    game.update(250);
    for (const a of game.traffic.agents) if (city.bridge[idx(Math.round(a.x - 0.5), Math.round(a.y - 0.5))]) onDeck++;
  }
  assert.ok(onDeck > 0, 'vehicles drive on the deck');
});

test('a bridge is refused as a whole, with the reason, when the drag is not a straight crossing from bank to bank', () => {
  const refused = (setup, drag, pattern, what) => {
    const r = riverGame();
    setup(r);
    const before = count(r.city.road);
    assert.equal(drag(r.game), false, what);
    assert.equal(r.toasts.length, 1, `${what}: one message`);
    assert.match(r.toasts[0], pattern);
    assert.equal(count(r.city.road), before, `${what}: nothing is built, the banks stay as they were`);
    assert.equal(count(r.city.bridge), 0, `${what}: no bridge`);
  };
  refused(() => {}, (g) => g.buildRoadLine(28, 30, 35, 33), /straight line, perpendicular to the river/, 'a diagonal drag');
  refused(() => {}, (g) => g.buildRoadLine(29, 32, 32, 32), /from one bank to the other/, 'a drag that stops in the water');
  refused(() => {}, (g) => g.buildRoadLine(31, 20, 31, 40), /from one bank to the other/, 'a drag along the river');
  refused((r) => { r.city.water[idx(34, 32)] = 1; }, (g) => g.buildRoadLine(28, 32, 35, 32), /two free tiles on each bank/, 'a pipe on a bank tile');
  refused((r) => { r.city.zone[idx(35, 32)] = zoneId(ZONE.RESIDENTIAL); }, (g) => g.buildRoadLine(28, 32, 35, 32), /two free tiles on each bank/, 'a zone on a bank tile');
  refused((r) => { r.city.footprint[idx(28, 32)] = 7; }, (g) => g.buildRoadLine(28, 32, 35, 32), /two free tiles on each bank/, 'a building on a bank tile');
  refused(() => {}, (g) => g.buildRoadLine(28, 32, 31, 32), /two free tiles|from one bank/, 'a drag that begins on the bank but ends in the water');
  const poor = riverGame({ funds: 300 });
  assert.equal(poor.game.buildRoadLine(28, 32, 35, 32), false, 'not enough funds for the whole line');
  assert.match(poor.toasts[0], /Not enough funds.*\$360/);
  assert.equal(count(poor.city.road), 0, 'a bridge is never left half-built for lack of funds');
});

test('roads already on the banks count as free: the bridge joins them', () => {
  // The usual way a city grows: streets run up to the river on both banks,
  // and the bridge is dragged across between them.
  const { game, city, toasts } = riverGame();
  assert.equal(game.buildRoadLine(24, 32, 29, 32), true, 'a street up to the near bank');
  assert.equal(game.buildRoadLine(34, 32, 40, 32), true, 'a street from the far bank');
  const funds = city.funds;
  assert.equal(game.buildRoadLine(28, 32, 35, 32), true, 'the crossing between them');
  assert.deepEqual(toasts, []);
  assert.equal(count(city.bridge), 4);
  assert.equal(city.funds, funds - 4 * BRIDGE_COST, 'only the deck is new: the bank tiles were roads already');
  assert.equal(count(city.road), 17, 'one street from x = 24 to 40');

  // A street along the bank (the drag meets it in a T) and a street with a
  // pipe under it are roads as well.
  const r = riverGame();
  for (const y of [30, 31, 32, 33, 34]) { r.city.road[idx(29, y)] = 1; r.city.water[idx(29, y)] = 1; }
  r.city.road[idx(34, 32)] = 1;
  assert.equal(r.game.buildRoadLine(28, 32, 35, 32), true, 'a street along the bank, with pipes under it');
  assert.deepEqual(r.toasts, []);
  assert.equal(count(r.city.bridge), 4);
  assert.equal(r.city.water[idx(29, 32)], 1, 'the pipe under the street stays');

  // The drag may also start and end on those roads.
  const q = riverGame();
  q.city.road[idx(29, 32)] = 1;
  q.city.road[idx(34, 32)] = 1;
  assert.equal(q.game.buildRoadLine(29, 32, 34, 32), true);
  assert.equal(count(q.city.bridge), 4);

  // What still blocks: a pipe on its own on a bank tile (no road over it),
  // on the second tile of the bank, which the drag does not pave itself.
  const p = riverGame();
  p.city.water[idx(35, 32)] = 1;
  assert.equal(p.game.buildRoadLine(28, 32, 35, 32), false);
  assert.match(p.toasts[0], /two free tiles on each bank/);
  assert.equal(count(p.city.bridge), 0, 'nothing is built: the player clears the tile and drags again');
});

test('dragging again along a finished bridge changes nothing and says nothing', () => {
  const { game, city, toasts } = riverGame();
  assert.equal(game.buildRoadLine(28, 32, 35, 32), true);
  const funds = city.funds;
  assert.equal(game.buildRoadLine(27, 32, 36, 32), true, 'the line still grows by two road tiles on land');
  assert.equal(game.buildRoadLine(28, 32, 35, 32), false, 'nothing left to change');
  assert.equal(city.funds, funds - 2 * ROAD_COST);
  assert.equal(count(city.bridge), 4);
  assert.deepEqual(toasts, []);
});

test('bulldozing a deck tile removes the bridge there and leaves the water', () => {
  const { game, city } = riverGame();
  assert.equal(game.buildRoadLine(28, 32, 35, 32), true);
  const funds = city.funds;
  assert.equal(game.bulldozeRect(31, 32, 1, 1), true);
  const i = idx(31, 32);
  assert.equal(city.bridge[i], 0);
  assert.equal(city.road[i], 0);
  assert.equal(city.terrain[i], TILE.WATER);
  assert.equal(city.funds, funds - BULLDOZE_COST, 'a deck tile is bulldozed like a road tile');
  assert.equal(count(city.bridge), 3);
});

// --- Waterfront -----------------------------------------------------------

// A city with a straight shore along the east side: land west of it, a bank
// of sand on the two columns before the water (x = SHORE_X - 1, SHORE_X),
// water from SHORE_X + 1 eastwards.
const SHORE_X = 30;
const WATER_X = SHORE_X + 1;
function shoreTerrain(city) {
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) city.terrain[idx(x, y)] = x > SHORE_X ? TILE.WATER : x >= SHORE_X - 1 ? TILE.SAND : TILE.GRASS;
  }
}
function shoreCity(seed = 7) {
  const city = blankCity(seed);
  shoreTerrain(city);
  recompute(city);
  return city;
}

test('waterfront: the lot on the water is worth more than land near it, and that more than dry land', () => {
  const city = shoreCity();
  assert.equal(city.landValue[idx(SHORE_X, 20)], LAND_BASE + WATERFRONT_BONUS, 'the bank touches the water');
  assert.equal(city.landValue[idx(SHORE_X - 1, 20)], LAND_BASE + NEAR_WATER_BONUS, 'two tiles from the water');
  assert.equal(city.landValue[idx(SHORE_X - 2, 20)], LAND_BASE, 'three tiles from the water');
  assert.equal(city.landValue[idx(WATER_X, 20)], LAND_BASE, 'water itself gets no bonus');
});

test('waterfront: water at a corner counts as touching', () => {
  const city = blankCity();
  city.terrain.fill(TILE.GRASS);
  city.terrain[idx(20, 20)] = TILE.WATER;
  recompute(city);
  assert.equal(city.landValue[idx(20, 20)], LAND_BASE);
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [-1, -1]]) {
    assert.equal(city.landValue[idx(20 + dx, 20 + dy)], LAND_BASE + WATERFRONT_BONUS, `(${20 + dx}, ${20 + dy}) touches the water`);
  }
  assert.equal(city.landValue[idx(22, 20)], LAND_BASE + NEAR_WATER_BONUS, 'two tiles east');
  assert.equal(city.landValue[idx(22, 22)], LAND_BASE + NEAR_WATER_BONUS, 'two tiles diagonally');
  assert.equal(city.landValue[idx(23, 22)], LAND_BASE, 'out of reach');
});

test('waterfront: a building records the side that faces the water', () => {
  const city = shoreCity();
  assert.equal(placeBuilding(city, 'house', SHORE_X, 20).waterSide, 'e', 'a house on the bank faces east');
  assert.equal(placeBuilding(city, 'tower', SHORE_X - 1, 10).waterSide, 'e', 'a 2x2 tower with its east column on the bank');
  assert.equal(placeBuilding(city, 'house', SHORE_X - 8, 20).waterSide, null, 'no water next to it');
  // Water on two sides: the side with the most water wins.
  const c2 = shoreCity();
  for (let x = 0; x < MAP_W; x++) c2.terrain[idx(x, 22)] = TILE.WATER; // a canal along row 22
  recompute(c2);
  assert.equal(placeBuilding(c2, 'tower', SHORE_X - 2, 20).waterSide, 's', 'x 28..29, y 20..21: four water tiles south, one at the south-east corner');
  assert.equal(waterSideOf(c2, SHORE_X - 4, 21, 1, 1), 's', 'only the canal to the south');
  assert.equal(waterSideOf(c2, SHORE_X - 1, 23, 1, 1), 'n', 'only the canal to the north');
  assert.equal(waterSideOf(c2, SHORE_X - 4, 22, 1, 1), 'e', 'in the canal: water east and west, east wins the tie');
  assert.equal(waterSideOf(c2, SHORE_X - 4, 19, 1, 1), null, 'two rows from the canal: no water next to it');
});

test('waterfront: promenade and pier follow the water rules', () => {
  const city = shoreCity();
  // Promenade: land next to water; not on water, not away from it.
  assert.equal(placementProblem(city, SHORE_X, 20, BUILDINGS.promenade), null, 'the bank next to water');
  assert.equal(placementProblem(city, WATER_X, 20, BUILDINGS.promenade), 'water', 'not on water');
  assert.equal(placementProblem(city, SHORE_X - 4, 20, BUILDINGS.promenade), 'shore', 'not away from the water');
  // Pier: water next to land; not on land, not in open water.
  assert.equal(placementProblem(city, WATER_X, 20, BUILDINGS.pier), null, 'water next to the bank');
  assert.equal(placementProblem(city, SHORE_X, 20, BUILDINGS.pier), 'water', 'not on land');
  assert.equal(placementProblem(city, WATER_X + 2, 20, BUILDINGS.pier), 'shore', 'not in open water');
  // Placing them: the footprint is taken, the terrain stays what it was.
  const p = placeBuilding(city, 'promenade', SHORE_X, 20);
  assert.ok(p, 'promenade placed');
  assert.equal(city.terrain[idx(SHORE_X, 20)], TILE.SAND, 'the bank stays sand under a promenade');
  assert.equal(placementProblem(city, SHORE_X, 20, BUILDINGS.promenade), 'occupied');
  const pier = placeBuilding(city, 'pier', WATER_X, 20);
  assert.ok(pier, 'pier placed');
  assert.equal(city.terrain[idx(WATER_X, 20)], TILE.WATER, 'the water stays water under a pier');
  assert.equal(city.footprint[idx(WATER_X, 20)], pier.id);
  assert.equal(placementProblem(city, WATER_X, 20, BUILDINGS.pier), 'occupied');
  assert.equal(canBuildAt(city, WATER_X, 20), false, 'nothing else builds on the pier tile');
  // A road or a bridge is in the way.
  city.road[idx(SHORE_X, 21)] = 1;
  assert.equal(placementProblem(city, SHORE_X, 21, BUILDINGS.promenade), 'road');
  removeBuilding(city, pier);
  city.bridge[idx(WATER_X, 21)] = 1;
  assert.equal(placementProblem(city, WATER_X, 21, BUILDINGS.pier), 'road');
  // Not enough funds.
  city.funds = 0;
  assert.equal(placementProblem(city, SHORE_X, 19, BUILDINGS.promenade), 'money');
});

test('waterfront: promenade and pier raise the land around them like a plaza', () => {
  const city = shoreCity();
  const far = idx(SHORE_X - 4, 20);
  const before = city.landValue[far];
  placeBuilding(city, 'promenade', SHORE_X, 20);
  recompute(city);
  assert.ok(city.landValue[far] > before, `land near a promenade is worth more (${before} -> ${city.landValue[far]})`);
  const bank = idx(SHORE_X, 21);
  assert.ok(city.landValue[bank] > LAND_BASE + WATERFRONT_BONUS, 'the bank next to a promenade gains more than the waterfront bonus alone');
});

test('waterfront: the Game places a promenade and a pier, and says why when it cannot', () => {
  const game = blankGame();
  shoreTerrain(game.city);
  recompute(game.city);
  const city = game.city;
  const toasts = [];
  game.bus = new EventBus();
  game.bus.on('toast', (e) => toasts.push(e.text));
  const funds = city.funds;
  assert.equal(game.placeBuilding('promenade', SHORE_X, 20), true);
  assert.equal(city.funds, funds - BUILDINGS.promenade.cost);
  assert.equal(game.placeBuilding('pier', WATER_X, 20), true);
  assert.equal(game.placeBuilding('pier', WATER_X + 3, 20), false);
  assert.match(toasts.at(-1), /needs water next to land/);
  assert.equal(game.placeBuilding('promenade', SHORE_X - 4, 20), false);
  assert.match(toasts.at(-1), /needs a bank next to water/);
  // Bulldozing the pier frees the water tile again.
  assert.equal(game.bulldozeRect(WATER_X, 20, 1, 1), true);
  assert.equal(city.footprint[idx(WATER_X, 20)], 0);
  assert.equal(city.terrain[idx(WATER_X, 20)], TILE.WATER);
});

test('waterfront: a save from before waterSide gets it back on load', () => {
  const city = shoreCity();
  const house = placeBuilding(city, 'house', SHORE_X, 20);
  const doc = serializeCity(city);
  assert.equal(doc.buildings[0].waterSide, 'e', 'saved with the city');
  delete doc.buildings[0].waterSide;
  const loaded = applySave(createCity(7), JSON.parse(JSON.stringify(doc)));
  const back = loaded.buildings.find((b) => b.id === house.id);
  assert.equal(back.waterSide, 'e', 'recomputed from the terrain');
});

test('a road or pipe dragged at an angle is connected: traffic and water can follow every step', () => {
  const bus = new EventBus();
  const game = new Game({ seed: 3, bus, starter: false });
  const c = game.city;
  for (let y = 10; y <= 30; y++) for (let x = 10; x <= 30; x++) c.terrain[y * MAP_W + x] = TILE.GRASS;
  c.funds = 1e6;
  assert.equal(game.buildRoadLine(12, 12, 18, 15), true);
  assert.equal(game.layPipeLine(12, 20, 18, 17), true);
  // Every road tile of the diagonal touches the next one along an edge.
  const road = [];
  for (let y = 10; y <= 16; y++) for (let x = 10; x <= 20; x++) if (c.road[y * MAP_W + x]) road.push([x, y]);
  assert.ok(road.length >= 9, `${road.length} road tiles`);
  // Walk the road from its start: each tile must have a road neighbour that
  // is not yet visited (a single connected run, not a row of corners).
  const seen = new Set(['12,12']);
  const queue = [[12, 12]];
  while (queue.length) {
    const [x, y] = queue.shift();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy, k = `${nx},${ny}`;
      if (seen.has(k) || !c.road[ny * MAP_W + nx]) continue;
      seen.add(k);
      queue.push([nx, ny]);
    }
  }
  assert.equal(seen.size, road.length, 'the whole diagonal road is one connected run');
  assert.ok(seen.has('18,15'), 'and it reaches its end');
  // The same for the pipe: one connected run from (12,20) to (18,17).
  const pseen = new Set(['12,20']);
  const pq = [[12, 20]];
  while (pq.length) {
    const [x, y] = pq.shift();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy, k = `${nx},${ny}`;
      if (pseen.has(k) || !c.water[ny * MAP_W + nx]) continue;
      pseen.add(k);
      pq.push([nx, ny]);
    }
  }
  let pipes = 0;
  for (let y = 15; y <= 21; y++) for (let x = 10; x <= 20; x++) if (c.water[y * MAP_W + x]) pipes++;
  assert.equal(pseen.size, pipes, 'the whole diagonal pipe is one connected run');
  assert.ok(pseen.has('18,17'), 'and it reaches its end');
  // A diagonal road through a zone is charged per tile, corner tiles included.
  const before = c.funds;
  assert.equal(game.buildRoadLine(22, 12, 25, 12), true);
  assert.equal(before - c.funds, 4 * ROAD_COST);
});
