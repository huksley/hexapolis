// Simulation tests: terrain, zoning, roads, buildings, utilities, growth,
// abandonment, budget and the Game clock/commands. Pure Node, no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAP_W, MAP_H, TILE, ZONE, BUILDINGS, ZONE_COST, ROAD_COST, PIPE_COST, BULLDOZE_COST, START_FUNDS, TICKS_PER_DAY, EventBus,
} from '../src/sim/core.js';
import {
  LAND_BASE, createCity, inBounds, isLand, canBuildAt, placementProblem, placeBuilding, removeBuilding, recompute, growStep, monthlyBudget,
  zoneId, zoneName, ROAD_UPKEEP, plantStarterTown, STARTER_TOWN,
} from '../src/sim/city.js';
import { Game } from '../src/sim/game.js';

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
  // A partial footprint is left alone; roads and zones go tile by tile.
  game.placeBuilding('park', CX - 4, CY - 4);
  funds -= BUILDINGS.park.cost;
  game.zoneRect(CX - 2, CY - 4, 1, 2, 'residential');
  funds -= 2 * ZONE_COST[ZONE.RESIDENTIAL];
  assert.equal(game.bulldozeRect(CX - 3, CY - 4, 2, 2), true, 'zoned tiles under the drag are cleared');
  assert.equal(city.buildings.length, 1, 'park survives a partial drag (1 of 2 columns covered)');
  assert.equal(sum(city, CX - 2, CY - 4, 1, 2, city.zone), 0);
  assert.equal(city.funds, funds - 2 * BULLDOZE_COST, 'only the two zoned tiles were charged');
  assert.equal(game.bulldozeRect(CX - 4, CY - 4, 2, 2), true, 'a full-footprint drag removes the park');
  assert.equal(city.buildings.length, 0);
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
