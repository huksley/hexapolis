import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TrafficSystem } from '../src/sim/traffic.js';
import { MAP_W, MAP_H } from '../src/sim/core.js';

const N = MAP_W * MAP_H;
const idx = (x, y) => y * MAP_W + x;

// A straight road along y = 10 (x = 5..40) and an L-shaped road:
// (30,20) east to (40,20), then south to (40,30).
function roadTiles() {
  const tiles = [];
  for (let x = 5; x <= 40; x++) tiles.push([x, 10]);
  for (let x = 30; x <= 40; x++) tiles.push([x, 20]);
  for (let y = 21; y <= 30; y++) tiles.push([40, y]);
  return tiles;
}

function makeCity(roads = [], buildings = [], population = 500) {
  const road = new Uint8Array(N);
  for (const [x, y] of roads) road[idx(x, y)] = 1;
  return { seed: 1, road, buildings, population };
}

function step(traffic, seconds, dt = 1 / 30) {
  for (let t = 0; t < seconds - 1e-9; t += dt) traffic.update(dt);
}

// Distance from a float position to the nearest road-tile centre.
function distanceToRoad(a, city) {
  let best = Infinity;
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      if (city.road[idx(x, y)]) {
        best = Math.min(best, Math.hypot(x - a.x, y - a.y));
      }
    }
  }
  return best;
}

test('targetCount follows the formula', () => {
  const empty = new TrafficSystem(makeCity([], [], 500));
  assert.equal(empty.targetCount, 0, 'no roads -> no traffic');

  const roadsOnly = new TrafficSystem(makeCity(roadTiles(), [], 0));
  assert.equal(roadsOnly.targetCount, 4, 'roads but no population');

  const town = new TrafficSystem(makeCity(roadTiles(), [], 500));
  assert.equal(town.targetCount, Math.floor(500 / 12) + 4);
  assert.equal(town.targetCount, 45);

  const huge = new TrafficSystem(makeCity(roadTiles(), [], 100000));
  assert.equal(huge.targetCount, 150, 'capped at 150 agents');

  const negative = new TrafficSystem(makeCity(roadTiles(), [], -50));
  assert.equal(negative.targetCount, 4, 'negative population treated as 0');

  const noPopulationField = new TrafficSystem({ seed: 3, road: new Uint8Array(N), buildings: [] });
  assert.equal(noPopulationField.targetCount, 0);
});

test('agents spawn on road tiles only', () => {
  const city = makeCity(roadTiles(), [], 500);
  const traffic = new TrafficSystem(city);
  step(traffic, 1);
  assert.ok(traffic.agents.length > 0, 'some agents spawned');
  assert.ok(traffic.agents.length <= traffic.targetCount);
  for (const a of traffic.agents) {
    assert.equal(city.road[idx(Math.round(a.x), Math.round(a.y))], 1,
      `${a.kind} spawned at ${a.x},${a.y} which is not a road`);
    assert.equal(city.road[idx(a.tx, a.ty)], 1, `${a.kind} targets a non-road tile`);
  }
});

test('agents stay on roads and keep moving over 300 updates', () => {
  const city = makeCity(roadTiles(), [], 500);
  const traffic = new TrafficSystem(city);
  step(traffic, 1);
  const before = new Map(traffic.agents.map((a) => [a.id, { x: a.x, y: a.y }]));
  assert.ok(before.size > 0);

  for (let i = 0; i < 300; i++) traffic.update(1 / 30);

  assert.ok(traffic.agents.length > 0, 'traffic did not die out');
  for (const a of traffic.agents) {
    const d = distanceToRoad(a, city);
    assert.ok(d <= 0.5 + 1e-9, `${a.kind} at ${a.x},${a.y} is ${d} tiles from any road`);
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y), 'position is finite');
    assert.ok(a.dir >= 0 && a.dir <= 3 && Number.isInteger(a.dir), 'dir is 0..3');
  }
  const survivors = traffic.agents.filter((a) => before.has(a.id));
  const moved = survivors.filter((a) => before.get(a.id).x !== a.x || before.get(a.id).y !== a.y);
  assert.ok(moved.length > 0, 'no surviving agent moved');
});

test('congestion is a fraction between 0 and 1', () => {
  const city = makeCity(roadTiles(), [], 500);
  const traffic = new TrafficSystem(city);
  for (let i = 0; i < 200; i++) {
    traffic.update(1 / 30);
    assert.ok(traffic.congestion >= 0 && traffic.congestion <= 1,
      `congestion ${traffic.congestion} out of range`);
  }
});

test('empty road network: target 0, no agents, no exceptions', () => {
  const traffic = new TrafficSystem(makeCity([], [], 500));
  assert.equal(traffic.targetCount, 0);
  for (let i = 0; i < 100; i++) traffic.update(1 / 30);
  assert.equal(traffic.agents.length, 0);
  assert.equal(traffic.congestion, 0);
});

test('roads appearing later bring traffic; bulldozing removes it', () => {
  const city = makeCity([], [], 500);
  const traffic = new TrafficSystem(city);
  step(traffic, 0.5);
  assert.equal(traffic.agents.length, 0);

  for (const [x, y] of roadTiles()) city.road[idx(x, y)] = 1;
  step(traffic, 2);
  assert.ok(traffic.agents.length > 0, 'traffic appeared after roads were built');

  city.road.fill(0);
  step(traffic, 3);
  assert.equal(traffic.agents.length, 0, 'traffic gone after roads were bulldozed');
  assert.equal(traffic.targetCount, 0);
  assert.equal(traffic.congestion, 0);
});

test('agents are recycled at dead ends instead of ping-ponging forever', () => {
  // A 3-tile stub: every vehicle must turn around at both ends.
  const city = makeCity([[10, 10], [11, 10], [12, 10]], [], 500);
  const traffic = new TrafficSystem(city);
  const seen = new Set();
  for (let i = 0; i < 900; i++) { // 30 seconds
    traffic.update(1 / 30);
    for (const a of traffic.agents) seen.add(a.id);
  }
  const ids = [...seen];
  assert.ok(ids.length > traffic.agents.length, 'agents were recycled at the dead ends');
  assert.ok(traffic.agents.length <= traffic.targetCount);
});

test('same seed reproduces the same traffic', () => {
  const run = () => {
    const traffic = new TrafficSystem(makeCity(roadTiles(), [], 500));
    const trace = [];
    for (let i = 0; i < 120; i++) {
      traffic.update(1 / 30);
      trace.push(traffic.agents.map((a) => `${a.id}:${a.kind}:${a.x.toFixed(3)}:${a.y.toFixed(3)}`).join('|'));
    }
    return trace;
  };
  assert.deepEqual(run(), run());
});

test('pedestrians appear next to buildings, about one per six cars', () => {
  const buildings = [{ id: 1, type: 'house', x: 10, y: 11, w: 1, h: 1 }]; // south of road tile (10,10)
  const city = makeCity(roadTiles(), buildings, 500);
  const traffic = new TrafficSystem(city);
  step(traffic, 2);
  const peds = traffic.agents.filter((a) => a.kind === 'ped');
  const cars = traffic.agents.filter((a) => a.kind !== 'ped');
  assert.ok(peds.length > 0, 'no pedestrians spawned');
  assert.ok(cars.length > 0, 'no vehicles spawned');
  assert.ok(peds.length <= cars.length, `too many pedestrians: ${peds.length} peds vs ${cars.length} vehicles`);
  for (const p of peds) {
    const nearBuilding = Math.abs(Math.round(p.x) - 10) <= 6 && Math.round(p.y) === 10;
    assert.ok(nearBuilding, `pedestrian at ${p.x},${p.y} is not near the building`);
  }
});

test('update stays cheap with a full city', () => {
  // Dense network: every tile of a 20x20 block is road.
  const tiles = [];
  for (let y = 20; y < 40; y++) for (let x = 20; x < 40; x++) tiles.push([x, y]);
  const city = makeCity(tiles, [], 100000); // target 150
  const traffic = new TrafficSystem(city);
  step(traffic, 5);
  assert.equal(traffic.agents.length, 150, 'agent count reaches the cap');
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 300; i++) traffic.update(1 / 30);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(ms < 500, `300 updates took ${ms.toFixed(1)}ms`);
  assert.ok(traffic.agents.length <= 150, 'never more than 150 agents');
});

test('vehicles at a dead end turn around instead of deadlocking', () => {
  // Regression: two cars approaching the same dead-end tile each saw the
  // other "on" the target tile and waited forever.
  const city = makeCity([[10, 10], [11, 10]], [], 500);
  const traffic = new TrafficSystem(city);
  for (let i = 0; i < 60; i++) traffic.update(1 / 30);
  assert.ok(traffic.agents.length > 0);
  const before = traffic.agents.map((a) => ({ id: a.id, x: a.x, y: a.y }));
  for (let i = 0; i < 120; i++) traffic.update(1 / 30); // 4 more seconds
  for (const b of before) {
    const a = traffic.agents.find((x) => x.id === b.id);
    if (!a) continue; // recycled: fine
    assert.ok(a.stuck < 2.5, `agent ${a.id} deadlocked at the dead end (stuck ${a.stuck.toFixed(2)}s)`);
  }
  // Vehicles do reach the ends and turn around.
  let turned = 0;
  for (let i = 0; i < 300; i++) {
    traffic.update(1 / 30);
    turned = Math.max(turned, ...traffic.agents.map((a) => a.turns));
  }
  assert.ok(turned >= 1, 'no vehicle ever turned around at the dead end');
});
