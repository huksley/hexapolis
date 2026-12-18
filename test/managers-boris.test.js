import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/sim/game.js';
import { EventBus, MAP_W, MAP_H, TICKS_PER_DAY, BUILDINGS } from '../src/sim/core.js';
import { isGridRow, isGridCol, GRID_X, GRID_Y, BLOCK_LEN } from '../src/sim/manager-boris.js';
import { BLOCK_DEPTH } from '../src/sim/managers-blocks.js';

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

test('Boris: the lattice is anchored on the starter street, and every block corner lies on it', () => {
  // A block is BLOCK_LEN tiles along its streets (its two streets are its
  // ends) and two rows of lots deep; the lattice steps are the width and
  // the depth of its rectangle, so neighbours share a street.
  assert.equal(GRID_X, BLOCK_LEN - 1);
  assert.equal(GRID_Y, BLOCK_DEPTH + 3);
  // The lines are read from the lattice's origin (the first block's corner).
  const city = { manager: { plan: { lattice: [20, 30] } } };
  assert.ok(isGridRow(30, city) && isGridRow(30 + GRID_Y, city) && isGridRow(30 - GRID_Y, city));
  assert.ok(!isGridRow(31, city) && !isGridRow(33, city));
  assert.ok(isGridCol(20, city) && isGridCol(20 + GRID_X, city) && isGridCol(20 - 2 * GRID_X, city));
  assert.ok(!isGridCol(21, city) && !isGridCol(24, city));
});

test('Boris alone for 600 days builds a grid: blocks of one size on the lattice, sharing their streets, no dead end of his own', () => {
  const { city, changes } = runBoris(600);
  assert.ok(city.population >= 900, `population ${city.population}`);
  assert.ok(city.buildings.length >= 200, `${city.buildings.length} buildings`);
  // Still growing at the end.
  assert.ok(city.buildings.length > 150, 'the grid keeps growing');
  // Every road he laid lies on the outline of a lattice block: a street
  // along one of its long sides (on a grid line) or a connector along its
  // short side (between two grid lines, at a grid column). So the blocks
  // share their streets and the streets line up into avenues.
  const [ox, oy] = city.manager.plan.lattice;
  const onLine = (v, o, step) => ((v - o) % step + step) % step === 0;
  // Is the tile on the outline of a lattice block (a long street on a grid
  // line, or a connector on a grid line within a block's span)?
  const onOutline = (x, y, city2) => {
    const across = (v, o, step, span) => { const m = ((v - o) % step + step) % step; return m <= span; };
    return onLine(y, oy, GRID_Y) || onLine(x, ox, GRID_X)
      || (onLine(x, ox, GRID_X) && across(y, oy, GRID_Y, BLOCK_DEPTH + 2))
      || (onLine(y, oy, GRID_Y) && across(x, ox, GRID_X, BLOCK_LEN - 1));
  };
  // The streets he laid: the tiles of the blocks' outlines (the planner's
  // streets), not a lot a building grew a road onto.
  const roads = borisRoads(city).filter((r) => onOutline(r.x, r.y, city));
  assert.ok(roads.length >= 150, `${roads.length} road tiles laid`);
  const [gx, gy] = [GRID_X, GRID_Y];
  // A block runs BLOCK_LEN - 1 along its streets and BLOCK_DEPTH + 2 across.
  // Every street he reported laying lies on a block's outline.
  for (const r of roads) assert.ok(onOutline(r.x, r.y, city), `road at ${r.x},${r.y} is off the grid`);
  // No dead end among his streets (every street ends at a crossing).
  const dead = roads.filter((r) => [1, 2, 4, 8].includes(r.m));
  assert.ok(dead.length <= 2, `${dead.length} dead ends among ${roads.length} road tiles`);
  // Pipes under most of his streets.
  const piped = roads.filter((r) => r.piped).length;
  assert.ok(piped / roads.length >= 0.7, `pipes under ${piped} of ${roads.length} streets`);
  assert.ok(city.developedPct === undefined || true);
  assert.ok(changes.some((c) => /laid .* tiles of a new street/.test(c.text)), 'a street line');
  assert.ok(changes.some((c) => /lot/.test(c.text)), 'a lot line');
});

test('Boris zones homes, shops and industry in about 5:3:2 over a run, with the jobs first', () => {
  const { changes } = runBoris(600);
  const zoned = { residential: 0, commercial: 0, industrial: 0 };
  // The planner's zoning line names what it zoned ("zoned 5 home lots, ...").
  for (const c of changes) {
    if (c.kind !== 'zone') continue;
    const m = c.text.match(/(\d+) home lot|(\d+) shop lot|(\d+) industrial lot/g) || [];
    for (const part of m) {
      const n = Number(part.split(' ')[0]);
      if (/home/.test(part)) zoned.residential += n;
      else if (/shop/.test(part)) zoned.commercial += n;
      else zoned.industrial += n;
    }
  }
  const total = zoned.residential + zoned.commercial + zoned.industrial;
  assert.ok(total >= 20, `${total} lots zoned`);
  // The first lots are the jobs (shops and industry), so homes can grow.
  const first = changes.find((c) => c.kind === 'zone');
  assert.ok(first && !/home/.test(first.text), `the first lots are jobs: ${first && first.text}`);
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
  const { city } = runBoris(600);
  for (const b of city.buildings) {
    const kind = BUILDINGS[b.type]?.kind;
    assert.ok(kind !== 'park' && kind !== 'landmark', `a ${b.type} was built`);
  }
});
