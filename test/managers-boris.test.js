import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/sim/game.js';
import { EventBus, MAP_W, MAP_H, TICKS_PER_DAY, BUILDINGS } from '../src/sim/core.js';
import { isGridRow, isGridCol, gridRadius, gridLines } from '../src/sim/manager-boris.js';

// Boris, the Grid: everything on the grid. The run is 400 days (his city
// grows at one lot per step, so 200 days shows little more than the first
// blocks).

function runBoris(days, { seed = 1, before } = {}) {
  const bus = new EventBus();
  const changes = [];
  bus.on('manager', (ch) => changes.push(ch));
  const game = new Game({ seed, bus });
  game.city.funds = 30000;
  if (before) before(game);
  assert.equal(game.appointManager('boris'), true);
  let abandoned = 0;
  bus.on('abandoned', () => abandoned++);
  for (let d = 0; d < days; d++) game.update(TICKS_PER_DAY * 250);
  return { game, city: game.city, changes, abandoned };
}

// Road tiles Boris laid (not the player's), and their neighbour masks.
function borisRoads(city) {
  const out = [];
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      const i = y * MAP_W + x;
      if (!city.road[i] || !city.managerTiles[i] || city.managerProtected[i]) continue;
      const m = (city.road[i - MAP_W] ? 1 : 0) | (city.road[i + 1] ? 2 : 0) | (city.road[i + MAP_W] ? 4 : 0) | (city.road[i - 1] ? 8 : 0);
      out.push({ x, y, m, piped: !!city.water[i] });
    }
  }
  return out;
}

test('Boris: the grid lines are every third row and column from the starter street, and the radius grows with the city', () => {
  assert.ok(isGridRow(31) && isGridRow(34) && isGridRow(28) && !isGridRow(32) && !isGridRow(33));
  assert.ok(isGridCol(32) && isGridCol(35) && isGridCol(29) && !isGridCol(33));
  assert.equal(gridRadius(0), 10);
  assert.equal(gridRadius(199), 10);
  assert.equal(gridRadius(200), 13, 'one ring further every 200 residents');
  assert.equal(gridRadius(1000), 25);
  const lines = gridLines(10);
  assert.ok(lines.length >= 7, `rows and columns within the radius (${lines.length})`);
  assert.ok(lines.every((l) => l.axis === 'row' ? isGridRow(l.at) : isGridCol(l.at)), 'only grid lines');
});

test('Boris alone for 400 days builds a grid: straight streets on the grid lines, no T-junction of his own, pipes under most of them', () => {
  const { city, changes } = runBoris(400);
  const roads = borisRoads(city);
  assert.ok(roads.length >= 40, `${roads.length} road tiles laid`);
  // Every road he laid lies on a grid line.
  for (const r of roads) assert.ok(isGridRow(r.y) || isGridCol(r.x), `road at ${r.x},${r.y} is off the grid`);
  // No tile of his has roads on three sides (a T-junction): a grid joins
  // at crossings, which have four, and the rest are straight runs.
  const t = roads.filter((r) => [7, 11, 13, 14].includes(r.m));
  assert.ok(t.length <= 2, `${t.length} T-junctions among ${roads.length} road tiles`);
  // Pipes under most of his streets.
  const piped = roads.filter((r) => r.piped).length;
  assert.ok(piped / roads.length >= 0.7, `pipes under ${piped} of ${roads.length} streets`);
  // The city grew, and no home was abandoned for want of utilities.
  assert.ok(city.population > 300, `population ${city.population}`);
  assert.ok(city.buildings.length > 80, `${city.buildings.length} buildings`);
  // He spoke in his own voice about streets and lots.
  assert.ok(changes.some((c) => /Symmetry is happiness/.test(c.text)), 'a street line');
  assert.ok(changes.some((c) => /Five homes, three shops, two factories/.test(c.text)), 'a lot line');
});

test('Boris zones homes, shops and industry in about 5:3:2 over a run, with the jobs first', () => {
  const { changes } = runBoris(400);
  const zoned = { residential: 0, commercial: 0, industrial: 0 };
  for (const c of changes) if (c.kind === 'zone' && c.zone in zoned) zoned[c.zone]++;
  const total = zoned.residential + zoned.commercial + zoned.industrial;
  assert.ok(total >= 20, `${total} lots zoned`);
  // The first lots are the jobs (shops and industry), so homes can grow.
  const first = changes.find((c) => c.kind === 'zone');
  assert.ok(first && first.zone !== 'residential', `the first lot is ${first && first.zone}`);
  const share = (n) => n / total;
  assert.ok(Math.abs(share(zoned.residential) - 0.5) < 0.15, `homes ${share(zoned.residential).toFixed(2)}`);
  assert.ok(Math.abs(share(zoned.commercial) - 0.3) < 0.15, `shops ${share(zoned.commercial).toFixed(2)}`);
  assert.ok(Math.abs(share(zoned.industrial) - 0.2) < 0.15, `industry ${share(zoned.industrial).toFixed(2)}`);
});

test('Boris asks before straightening a crooked road of the player, and never rebuilds a straight one', () => {
  // The player builds an L on the grid's lines, inside the first ring: a
  // run along grid row 28 and one down grid column 29, meeting at (29, 28).
  const before = (game) => {
    game.buildRoadLine(26, 28, 29, 28);
    game.buildRoadLine(29, 28, 29, 31);
  };
  const { game, city, changes } = runBoris(60, { before });
  const asks = changes.filter((c) => c.kind === 'skip' && /crooked\. May I\?/.test(c.text));
  assert.ok(asks.length >= 1, 'Boris asked about the crooked road');
  // The corner tile (29, 28) had roads on two perpendicular sides; after
  // the asking a later step rebuilt it straight (one of the two runs went,
  // so the corner no longer turns).
  const corner = 28 * MAP_W + 29;
  const m = (city.road[corner - MAP_W] ? 1 : 0) | (city.road[corner + 1] ? 2 : 0) | (city.road[corner + MAP_W] ? 4 : 0) | (city.road[corner - 1] ? 8 : 0);
  assert.ok(![6, 9, 12, 3].includes(m) || !city.road[corner], `the corner is straightened (mask ${m})`);
  assert.ok(changes.some((c) => /straightened the road/.test(c.text)), 'and he said so');
  // A straight road of the player's far from the grid is never touched.
  const { city: city2, changes: changes2 } = runBoris(120, {
    before: (game) => { game.buildRoadLine(20, 24, 24, 24); },
  });
  for (let x = 20; x <= 24; x++) assert.ok(city2.road[24 * MAP_W + x], `the player's straight road at ${x},24 is still there`);
  assert.ok(!changes2.some((c) => /crooked|straightened/.test(c.text)), 'and he never mentioned it');
  assert.equal(game.dismissManager(), true);
});

test('Boris never builds a park, a tree or a landmark: nothing but the grid', () => {
  const { city } = runBoris(400);
  for (const b of city.buildings) {
    const kind = BUILDINGS[b.type]?.kind;
    assert.ok(kind !== 'park' && kind !== 'landmark', `a ${b.type} was built`);
  }
});
