// Boris, the Grid (style `grid`): everything in its place, on the grid.
//
// His plan, in the order he tries it:
//   1. the grid: a street along every 5th row and every 5th column around
//      the town, within a radius that grows with the city (one ring of
//      blocks further every 200 residents); one straight run per step;
//   2. a pipe under every street he laid;
//   3. power and water at the crossings: a wind turbine and a water tower
//      at every other crossing of the newest ring, each joined to the
//      grid's pipes;
//   4. the zones of each block in a fixed pattern, 5 homes, 3 shops and
//      2 industrial lots, block by block from the centre outward. The lines
//      are GRID_STEP apart, so every lot of a block touches a street.
//
// The grid is anchored on the starter street (row GRID_ROW0), so the town's
// own street is the first line of the grid and the grid grows out of the
// town rather than across it. Only straight lines along the grid: never a
// diagonal, never anything off the grid.
//
// The one exception to the protected tiles is a crooked road of the
// player's: the first step that would touch it only asks ("that road is
// crooked. May I?"), and a later step may bulldoze it and lay the straight
// grid line there instead. He touches nothing else of the player's.
import {
  inMap, free, roadLine, pipeLine, pipeAlong, placeAt, siteFree, say, readyTiles,
  utilitySite, lineBetween,
} from './managers-kit.js';
import { MAP_W, MAP_H, BUILDINGS } from './core.js';

// The grid's lines: rows and columns at these steps from the anchor. Every
// lot of a block touches a street when the lines are 3 apart (a block is
// then one row of lots between two streets), which is what lets a lot grow.
const GRID_STEP = 3;
const GRID_ROW0 = 31; // the starter street's row
const GRID_COL0 = 32; // the map's middle column
const RADIUS0 = 10;   // the first ring: lines within 10 tiles of the centre
const RING_RESIDENTS = 200; // one ring further for every 200 residents
const RUN = 10;       // road tiles laid per step

const cx = () => (MAP_W - 1) / 2;
const cy = () => (MAP_H - 1) / 2;

// Is the line (a row or a column) one of the grid's?
export function isGridRow(y) { return (y - GRID_ROW0) % GRID_STEP === 0; }
export function isGridCol(x) { return (x - GRID_COL0) % GRID_STEP === 0; }

// The grid's radius for a city: RADIUS0, plus 5 for every RING_RESIDENTS
// residents (one more ring of blocks each time).
export function gridRadius(population) {
  return RADIUS0 + GRID_STEP * Math.floor((Number(population) || 0) / RING_RESIDENTS);
}

// The grid lines within `radius` of the centre, nearest the centre first:
// rows as { axis: 'row', at }, columns as { axis: 'col', at }.
export function gridLines(radius) {
  const lines = [];
  for (let k = -20; k <= 20; k++) {
    const row = GRID_ROW0 + k * GRID_STEP, col = GRID_COL0 + k * GRID_STEP;
    if (row >= 0 && row < MAP_H && Math.abs(row - cy()) <= radius) lines.push({ axis: 'row', at: row, d: Math.abs(row - cy()) });
    if (col >= 0 && col < MAP_W && Math.abs(col - cx()) <= radius) lines.push({ axis: 'col', at: col, d: Math.abs(col - cx()) });
  }
  lines.sort((a, b) => a.d - b.d || a.at - b.at);
  return lines;
}

// The span of a grid line inside the grid's square: from the outermost
// line to the outermost line on the other axis.
// Returns [x0, y0, x1, y1]: the line's ends, in the order lineBetween takes.
function lineSpan(line, radius) {
  const half = radius;
  if (line.axis === 'row') return [Math.round(cx() - half), line.at, Math.round(cx() + half), line.at];
  return [line.at, Math.round(cy() - half), line.at, Math.round(cy() + half)];
}

// A road tile of the player's that is crooked: a corner, with neighbours
// on exactly two perpendicular sides (an L). A tile where a road meets
// another street (a T, three sides) is a junction, not a crooked road, and
// is left alone. Only corners on the grid's lines, inside its radius.
function crookedPlayerRoad(ctx) {
  const c = ctx.city;
  const radius = gridRadius(c.population);
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      const i = y * MAP_W + x;
      if (!c.road[i] || !ctx.protected[i]) continue;
      if (Math.max(Math.abs(x - cx()), Math.abs(y - cy())) > radius) continue;
      if (!isGridRow(y) && !isGridCol(x)) continue;
      const n = c.road[i - MAP_W] ? 1 : 0, e = c.road[i + 1] ? 2 : 0, s = c.road[i + MAP_W] ? 4 : 0, w = c.road[i - 1] ? 8 : 0;
      const m = n | e | s | w;
      if (m === 3 || m === 6 || m === 9 || m === 12) return [x, y];
    }
  }
  return null;
}

// 1. The grid: the first line (nearest the centre) that still has a free
// tile gets a straight run of up to RUN tiles from its start.
function gridRoads(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  const radius = gridRadius(c.population);
  const crooked = crookedPlayerRoad(ctx);
  if (crooked) {
    const asked = plan.asked || (plan.asked = []);
    const key = `${crooked[0]},${crooked[1]}`;
    if (!asked.includes(key)) {
      asked.push(key);
      return say(ctx, 'skip', 'that road is crooked. May I?');
    }
    // Asked before: straighten it. The corner keeps the grid line it is on
    // (the row or the column); the player's short run that turns into it
    // along the other axis is cut back by one tile, so the corner no longer
    // turns, and the grid line runs straight through.
    const [x, y] = crooked;
    const c = ctx.city;
    const onRow = isGridRow(y) && !isGridCol(x);
    const axis = onRow ? 'x' : isGridCol(x) ? 'y' : (isGridRow(y) ? 'x' : 'y');
    if (!ctx.afford(2 * 5 + 4 * 10)) return null;
    const i = y * MAP_W + x;
    const sides = axis === 'x' ? [[0, -1], [0, 1]] : [[-1, 0], [1, 0]];
    let removed = 0;
    for (const [dx, dy] of sides) {
      const j = (y + dy) * MAP_W + (x + dx);
      if (c.road[j] && ctx.protected[j]) { ctx.game.bulldozeRect(x + dx, y + dy, 1, 1); removed++; }
    }
    const laid = axis === 'x' ? roadLine(ctx, x - 2, y, x + 2, y) : roadLine(ctx, x, y - 2, x, y + 2);
    if (laid || removed) return say(ctx, 'road', `straightened the road at ${x}, ${y}. Much better.`, { x, y, count: laid });
    return null;
    }
  for (const line of gridLines(radius)) {
    const [x0, y0, x1, y1] = lineSpan(line, radius);
    const tiles = lineBetween(x0, y0, x1, y1);
    // The run starts at the free tile nearest the line's middle, so the
    // grid fills from the centre outward and joins the streets already there.
    let start = -1;
    for (let k = 0; k < tiles.length; k++) {
      const [tx, ty] = tiles[k];
      if (!free(ctx, tx, ty)) continue;
      // Only a run that joins a road at one end counts (a grid line is
      // connected to the grid); the first run of all may start on its own.
      const joins = c.road[(ty) * MAP_W + tx - 1] || c.road[ty * MAP_W + tx + 1] || c.road[(ty - 1) * MAP_W + tx] || c.road[(ty + 1) * MAP_W + tx];
      if (joins || c.managerTiles.filter((v) => v).length === 0) { start = k; break; }
      if (start < 0) start = k;
    }
    if (start < 0) continue;
    const [sx, sy] = tiles[start];
    // Only a street whose lots can be served: its middle must be inside the
    // power cover and within reach of a live pipe (two tiles either way of a
    // pipe), or the pipes and turbines below would never catch up with it.
    const mid = tiles[Math.floor(tiles.length / 2)];
    if (!c.powerCover[mid[1] * MAP_W + mid[0]]) continue;
    // A ring's first street is its outer line, laid from the crossing the
    // utilities goal just served; the inner lines follow.
    const nearPipe = (x, y) => {
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const i = (y + dy) * MAP_W + (x + dx);
        if (inMap(x + dx, y + dy) && c.water[i] && c.waterLive[i]) return true;
      }
      return false;
    };
    if (!nearPipe(mid[0], mid[1])) continue;
    const dir = line.axis === 'row' ? [1, 0] : [0, 1];
    // Run both ways from the start; take the longer side first.
    const forward = line.axis === 'row' ? [Math.min(x1, sx + RUN), sy] : [sx, Math.min(y1, sy + RUN)];
    const back = line.axis === 'row' ? [Math.max(x0, sx - RUN), sy] : [sx, Math.max(y0, sy - RUN)];
    let laid = roadLine(ctx, sx, sy, forward[0], forward[1]);
    laid += roadLine(ctx, sx, sy, back[0], back[1]);
    if (laid) {
      plan.lastLine = line.axis + line.at;
      return say(ctx, 'road', `laid ${laid} road tiles on ${line.axis} ${line.at}. Symmetry is happiness.`, { x: sx, y: sy, count: laid });
    }
  }
  return null;
}

// 2. A pipe under every street he laid: the first grid line with a road
// tile of his that has no pipe gets a pipe run along it.
function gridPipes(ctx) {
  const c = ctx.city;
  const radius = gridRadius(c.population);
  for (const line of gridLines(radius)) {
    const [x0, y0, x1, y1] = lineSpan(line, radius);
    const tiles = lineBetween(x0, y0, x1, y1);
    for (let k = 0; k < tiles.length; k++) {
      const [tx, ty] = tiles[k];
      const i = ty * MAP_W + tx;
      if (!c.road[i] || c.water[i] || !c.managerTiles[i]) continue;
      // A pipe run from here along the line, joined to the live network.
      const end = line.axis === 'row' ? [Math.min(x1, tx + 12), ty] : [tx, Math.min(y1, ty + 12)];
      const n = pipeAlong(ctx, tx, ty, end[0], end[1]) || pipeLine(ctx, tx, ty, end[0], end[1]);
      if (n) return say(ctx, 'pipe', `laid ${n} pipes under ${line.axis} ${line.at}. Every street, piped.`, { x: tx, y: ty, count: n });
      return null;
    }
  }
  return null;
}

// The crossings of the grid within the radius, nearest the centre first.
function crossings(radius) {
  const rows = gridLines(radius).filter((l) => l.axis === 'row').map((l) => l.at);
  const cols = gridLines(radius).filter((l) => l.axis === 'col').map((l) => l.at);
  const out = [];
  for (const y of rows) for (const x of cols) out.push([x, y, Math.abs(x - cx()) + Math.abs(y - cy())]);
  out.sort((a, b) => a[2] - b[2]);
  return out;
}

// 3. Power and water at every other crossing: a turbine where power is
// short, a tower where water is short, each beside a crossing of the grid
// (a tower inside the power cover), joined to the pipes.
function gridUtilities(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  const radius = gridRadius(c.population);
  const built = plan.utilities || (plan.utilities = []);
  const spare = (k) => (k === 'wind' ? c.power.supply - c.power.demand : c.waterSupply.supply - c.waterSupply.demand);
  // A turbine or a tower is wanted when the spare is low, and also when the
  // outermost crossing of the grid has no utility yet: the next ring's
  // streets may then be laid inside the cover (gridRoads only lays a street
  // whose middle is served), so the utilities lead the grid by one ring.
  const outer = crossings(radius).filter(([x, y]) => Math.max(Math.abs(x - cx()), Math.abs(y - cy())) >= radius - 1);
  const need = (k) => (k === 'wind' ? spare('wind') < 15 : spare('watertower') < 12)
    || (outer.length > 0 && !built.some((b) => b.startsWith(k + '@')));
  for (const type of ['wind', 'watertower']) {
    if (!need(type)) continue;
    for (const [x, y] of crossings(radius)) {
      const key = `${type}@${x},${y}`;
      if (built.includes(key)) continue;
      const site = utilitySite(ctx, type, x, y);
      if (!site) continue;
      const at = placeAt(ctx, type, [[site[0], site[1]]]);
      if (!at) continue;
      built.push(key);
      if (type === 'watertower') pipeAlong(ctx, at[0], at[1], at[0], at[1]);
      return say(ctx, 'place', type === 'wind' ? `a wind turbine at ${at[0]}, ${at[1]}. One per corner.` : `a water tower at ${at[0]}, ${at[1]}. One per corner.`, { x: at[0], y: at[1] });
    }
  }
  return null;
}

// 4. The zones of each block in a fixed pattern: 5 homes, 3 shops, 2
// industrial lots per block, block by block from the centre outward. A
// block is the square between two neighbouring grid lines.
function gridZones(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  // The pattern of a block: 5 homes, 3 shops, 2 industrial lots. The
  // first lots of all are the shops and the factories (the jobs come
  // first, or no home has a reason to grow: the starter town's residents
  // already have more jobs than they need), then the pattern runs in its
  // order from the top.
  const pattern = plan.pattern || (plan.pattern = []);
  if (!pattern.length) {
    for (let k = 0; k < 3; k++) pattern.push('commercial');
    for (let k = 0; k < 2; k++) pattern.push('industrial');
    for (let k = 0; k < 5; k++) pattern.push('residential');
  }
  let n = plan.zoned == null ? (plan.zoned = 0) : plan.zoned;
  // Ready tiles nearest the centre (the blocks fill from the middle out).
  const tiles = readyTiles(ctx, (x, y) => Math.abs(x - cx()) + Math.abs(y - cy()));
  if (!tiles.length) return null;
  // The next kind in the pattern that has a ready tile: a kind with none
  // does not skip ahead for good (the pattern would drift to shops and
  // industry while no home could grow), it waits for its turn again.
  for (let k = 0; k < pattern.length; k++) {
    const zone = pattern[(n + k) % pattern.length];
    const zid = zone === 'residential' ? 1 : zone === 'commercial' ? 2 : 3;
    if (k > 0 && zone === pattern[(n + k - 1) % pattern.length]) continue;
    const spot = tiles.find(([x, y]) => ctx.game.zoneRect(x, y, 1, 1, zid));
    if (!spot) continue;
    plan.zoned = (n + k + 1) % pattern.length === 0 ? 0 : n + k + 1;
    const label = zone === 'residential' ? 'a home lot' : zone === 'commercial' ? 'a shop lot' : 'an industrial lot';
    return say(ctx, 'zone', `zoned ${label} at ${spot[0]}, ${spot[1]}. Five homes, three shops, two factories.`, { x: spot[0], y: spot[1], zone });
  }
  return null;
}

// The order he tries: the utilities when power or water runs short (a
// block cannot be zoned without them), then the zones of the blocks that
// already have their street and pipe (one lot per step, so a block is
// filled as soon as it is laid), then the pipe of the last street, then
// the next street. Zoning comes before the next street, or the grid would
// spread faster than the city could fill it.
export const gridGoals = [gridUtilities, gridZones, gridPipes, gridRoads];
