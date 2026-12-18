// Boris, the Grid (style `grid`): everything in its place, on the grid.
//
// He builds with the shared block planner (docs/managers-blocks.md) on a
// fixed lattice: every block is the same size, its corner on a grid line,
// so the blocks tile the map side by side and share their streets, and the
// streets line up into long straight avenues with crossings. The lattice
// is anchored on the starter street, so the grid grows out of the town.
//
// The order he tries:
//   1. the crooked road of the player's: a corner on one of his lines is
//      announced first ("that road is crooked. May I?"), and straightened
//      by a later step;
//   2. the block: its streets, pipes under them, a turbine or a tower at
//      the crossings when the block lacks them, then its lots in the
//      pattern of five homes, three shops and two industrial lots (the
//      first blocks hold the jobs first, until the city has work);
//   3. nothing else: no parks, no trees, no landmarks.
import { say } from './managers-kit.js';
import { developBlock, BLOCK_DEPTH } from './managers-blocks.js';
import { ZONE_IDS } from './city.js';
import { MAP_W } from './core.js';

// The block: BLOCK_LEN tiles along its streets, two rows of lots between.
export const BLOCK_LEN = 6;
// The lattice: a block's rectangle runs from its corner to the corner plus
// BLOCK_LEN - 1 along its streets and plus BLOCK_DEPTH + 2 across (its two
// streets and the two rows of lots between), so neighbours that share a
// street have their corners BLOCK_LEN - 1 apart along the street and
// BLOCK_DEPTH + 3 apart across it.
export const GRID_X = BLOCK_LEN - 1;
export const GRID_Y = BLOCK_DEPTH + 3;
// The lattice's origin: the starter town's left edge and the row above its
// street, so the first block lies under the town's own street and every
// later block shares its lines.
export const align = [GRID_X, GRID_Y, 27, 28];

// Is a column or a row one of the grid's lines (the corners of blocks)?
export function latticeOrigin(city) {
  const l = city.manager?.plan?.lattice;
  return l ? [l[0], l[1]] : [0, 0];
}
export function isGridCol(x, city) { const [ox] = latticeOrigin(city); return ((x - ox) % GRID_X + GRID_X) % GRID_X === 0; }
export function isGridRow(y, city) { const [, oy] = latticeOrigin(city); return ((y - oy) % GRID_Y + GRID_Y) % GRID_Y === 0; }

// What a block holds: the pattern of five homes, three shops and two
// industrial lots. The first blocks hold the jobs the homes will need
// (a home does not grow without work): shops and industry until the city
// has jobs for its residents.
const jobsFirst = [[ZONE_IDS.industrial, 2], [ZONE_IDS.commercial, 5]];
const pattern = [[ZONE_IDS.residential, 5], [ZONE_IDS.commercial, 3], [ZONE_IDS.industrial, 2]];
function mix(city) {
  const workforce = city.population * 0.6;
  if (city.population >= 40 && city.jobs >= workforce) return pattern;
  return jobsFirst;
}

// Where the next block goes: the lattice block nearest the centre that
// joins the city (the planner's own rule, with no `prefer`), so the grid
// grows outward from the town ring by ring and never leaps to a corner
// of the map.
function develop(ctx) {
  return developBlock(ctx, { mix, len: BLOCK_LEN, align, near: true, perStep: 4 });
}

// The crooked road of the player's: a corner (roads on exactly two
// perpendicular sides) that lies on a grid line. The first step that
// would touch it only asks; a later step may straighten it. Boris's other
// goals never touch the player's tiles.
function crookedRoad(ctx) {
  const c = ctx.city;
  const plan = ctx.state.plan;
  const asked = plan.borisAsked || (plan.borisAsked = []);
  for (let y = 1; y < MAP_W - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      const i = y * MAP_W + x;
      if (!c.road[i] || !ctx.protected[i]) continue;
      if (!isGridRow(y, c) && !isGridCol(x, c)) continue;
      const m = (c.road[i - MAP_W] ? 1 : 0) | (c.road[i + 1] ? 2 : 0) | (c.road[i + MAP_W] ? 4 : 0) | (c.road[i - 1] ? 8 : 0);
      if (![3, 6, 9, 12].includes(m)) continue; // a corner, not a straight run or a T
      const key = `${x},${y}`;
      if (!asked.includes(key)) {
        asked.push(key);
        return say(ctx, 'skip', 'that road is crooked. May I?', { x, y });
      }
      // Asked before: straighten it. The corner keeps its grid line; the
      // run that turns into it along the other axis is cut back by one
      // tile, so the corner no longer turns.
      const alongX = isGridRow(y, c);
      if (!ctx.afford(2 * 5)) return null;
      const sides = alongX ? [[0, -1], [0, 1]] : [[-1, 0], [1, 0]];
      let removed = 0;
      for (const [dx, dy] of sides) {
        const j = (y + dy) * MAP_W + (x + dx);
        if (c.road[j] && ctx.protected[j]) { ctx.game.bulldozeRect(x + dx, y + dy, 1, 1); removed++; }
      }
      asked.splice(asked.indexOf(key), 1);
      return say(ctx, 'road', removed ? `straightened the road at ${x}, ${y}. Much better.` : `the road at ${x}, ${y} will do.`, { x, y, count: removed });
    }
  }
  return null;
}

export const gridGoals = [crookedRoad, develop];
