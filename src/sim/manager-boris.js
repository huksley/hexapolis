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
// The lattice: a block's corner lies on every (BLOCK_LEN + 1)th column and
// every (BLOCK_DEPTH + 4)th row, so neighbours share a street. The rows are
// anchored on the starter street (row 31).
export const GRID_X = BLOCK_LEN + 1;
export const GRID_Y = BLOCK_DEPTH + 4;
export const GRID_ROW0 = 31;
// The lattice's origin: a corner on the starter street's row (so the first
// blocks hang from the town's own street) and on a column of the town.
export const align = [GRID_X, GRID_Y, 27, GRID_ROW0];

// Is a column or a row one of the grid's lines (the corners of blocks)?
export const GRID_COL0 = 27;
export function isGridCol(x) { return ((x - GRID_COL0) % GRID_X + GRID_X) % GRID_X === 0; }
export function isGridRow(y) { return ((y - GRID_ROW0) % GRID_Y + GRID_Y) % GRID_Y === 0; }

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

// Where the next block goes: round the centre in rings, on the lattice.
// A point that walks round a circle of growing radius; the planner picks
// the free lattice block nearest to it.
function prefer(ctx) {
  const ring = Math.floor(ctx.state.step / 8);
  const a = (ctx.state.step * 2.4) % (Math.PI * 2);
  const r = 6 + GRID_X * (ring % 3);
  return [(MAP_W - 1) / 2 + Math.cos(a) * r, (MAP_W - 1) / 2 + Math.sin(a) * r];
}

function develop(ctx) {
  return developBlock(ctx, { mix, len: BLOCK_LEN, prefer, align, perStep: 4 });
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
      if (!isGridRow(y) && !isGridCol(x)) continue;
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
      const alongX = isGridRow(y);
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
