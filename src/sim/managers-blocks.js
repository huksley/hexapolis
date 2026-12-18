// The block planner: the part of a city manager's mind that lays out a
// neighbourhood the way an experienced player does (docs/managers-blocks.md).
//
// A block is a rectangle of lots between two parallel streets, two tiles
// deep at most (a lot grows only when it touches a street, so a third row
// would never grow), closed by a connector street at each end. The planner
// lays the streets of one block, brings power and water to it, then zones
// its lots in the order the manager asks for. The next block is placed
// beside the last one, so the city grows outward from its core in rings
// of blocks instead of ribbons along one street.
//
// Everything here acts only through the kit's helpers, so the rules every
// manager keeps still hold: the game's commands only, nothing on the
// player's tiles, no zoning without road, power and water in reach.
import {
  inMap, free, lotReady, zoneTiles, roadLine, pipeLine, pipeAlong, placeAt, siteFree,
  say, utilitySite, buildingAt,
} from './managers-kit.js';
import { MAP_W, MAP_H, BUILDINGS, ZONE } from './core.js';

export const BLOCK_DEPTH = 2;      // rows of lots between two streets
export const BLOCK_MIN = 4;        // shortest block along its streets
export const BLOCK_MAX = 10;       // longest block along its streets
const STREETS_PER_STEP = 2;        // road tiles laid per step at most, per street

// The map centre.
export const cx = () => (MAP_W - 1) / 2;
export const cy = () => (MAP_H - 1) / 2;

// Is the whole w x h rectangle of tiles free for the manager (land, no
// road, pipe, zone or building, none of it the player's)? A street may
// cross a pipe-only tile of the player's (the pipe stays), so for streets
// the test is a little looser than for lots.
function rectFree(ctx, x0, y0, w, h, { street = false } = {}) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      if (!inMap(x, y)) return false;
      const i = y * MAP_W + x;
      const c = ctx.city;
      if (c.terrain[i] === 'water') return false;
      if (c.footprint[i] || c.zone[i]) return false;
      if (c.road[i] && !(street && y === y0)) return false;
      if (c.water[i] && !street) return false;
      if (ctx.protected[i] && !(street && c.water[i] && !c.road[i])) return false;
    }
  }
  return true;
}

// Where the next block goes: beside the blocks already laid, nearest the
// centre first. The candidates are rectangles of BLOCK_DEPTH rows between
// two streets BLOCK_DEPTH + 1 apart, either along x (streets on rows) or
// along y (streets on columns), of a length the manager chooses.
//
// Returns the first candidate whose streets and lots are free, as
//   { axis: 'x' | 'y', x, y, len, streets: [[x0, y0, x1, y1], ...], lots: [[x, y], ...] }
// or null when no block fits.
export function nextBlock(ctx, { len = 8, prefer = null } = {}) {
  const L = Math.max(BLOCK_MIN, Math.min(BLOCK_MAX, len));
  const c = ctx.city;
  const candidates = [];
  // Blocks along x: a street on row y, lots on rows y+1..y+BLOCK_DEPTH, a
  // street on row y+BLOCK_DEPTH+1.
  for (let y = 2; y < MAP_H - BLOCK_DEPTH - 3; y++) {
    for (let x = 2; x < MAP_W - L - 2; x++) {
      const streets = [[x, y, x + L - 1, y], [x, y + BLOCK_DEPTH + 1, x + L - 1, y + BLOCK_DEPTH + 1], [x, y, x, y + BLOCK_DEPTH + 1], [x + L - 1, y, x + L - 1, y + BLOCK_DEPTH + 1]];
      const lots = [];
      for (let d = 1; d <= BLOCK_DEPTH; d++) for (let k = 1; k < L - 1; k++) lots.push([x + k, y + d]);
      if (!fits(ctx, streets, lots)) continue;
      candidates.push({ axis: 'x', x, y, len: L, streets, lots, score: score(c, x, y, L, BLOCK_DEPTH, prefer) });
    }
  }
  // Blocks along y: the same, turned 90 degrees.
  for (let x = 2; x < MAP_W - BLOCK_DEPTH - 3; x++) {
    for (let y = 2; y < MAP_H - L - 2; y++) {
      const streets = [[x, y, x, y + L - 1], [x + BLOCK_DEPTH + 1, y, x + BLOCK_DEPTH + 1, y + L - 1], [x, y, x + BLOCK_DEPTH + 1, y], [x, y + L - 1, x + BLOCK_DEPTH + 1, y + L - 1]];
      const lots = [];
      for (let d = 1; d <= BLOCK_DEPTH; d++) for (let k = 1; k < L - 1; k++) lots.push([x + d, y + k]);
      if (!fits(ctx, streets, lots)) continue;
      candidates.push({ axis: 'y', x, y, len: L, streets, lots, score: score(c, x, y, BLOCK_DEPTH, L, prefer) });
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  return candidates[0] || null;
}

// Do the block's streets and lots fit: the streets are free or already
// road (a street may join the streets around it), the lots are free.
function fits(ctx, streets, lots) {
  for (const [x0, y0, x1, y1] of streets) {
    const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
    let x = x0, y = y0;
    for (let guard = 0; guard <= MAP_W + MAP_H; guard++) {
      if (!streetOk(ctx, x, y)) return false;
      if (x === x1 && y === y1) break;
      x += dx; y += dy;
    }
  }
  for (const [x, y] of lots) if (!free(ctx, x, y)) return false;
  return true;
}

function streetOk(ctx, x, y) {
  if (!inMap(x, y)) return false;
  const c = ctx.city, i = y * MAP_W + x;
  if (c.terrain[i] === 'water') return false;
  if (c.footprint[i] || c.zone[i]) return false;
  if (c.road[i]) return true;
  if (ctx.protected[i]) return c.water[i] === 1; // a pipe-only tile may carry the street
  return true;
}

// Lower is better: near the centre, beside the streets that exist (a block
// joins the city), and near `prefer` when the manager has a place in mind.
function score(c, x, y, w, h, prefer) {
  const mx = x + (w - 1) / 2, my = y + (h - 1) / 2;
  let s = Math.hypot(mx - cx(), my - cy()) * 2;
  // A block whose streets touch existing roads joins the city: score it
  // by the distance to the nearest road tile.
  let best = 1e9;
  for (let ty = Math.max(0, y - 2); ty <= Math.min(MAP_H - 1, y + h + 2); ty++) {
    for (let tx = Math.max(0, x - 2); tx <= Math.min(MAP_W - 1, x + w + 2); tx++) {
      if (c.road[ty * MAP_W + tx]) best = Math.min(best, Math.hypot(tx - mx, ty - my));
    }
  }
  s += best === 1e9 ? 40 : best * 3;
  if (prefer) s += Math.hypot(mx - prefer[0], my - prefer[1]);
  return s;
}

// Lay one block, one street per step (a step does one thing). Returns the
// change, or null when the block is complete. The block is kept in
// `plan.block` (plain JSON, saved with the city):
//   { axis, x, y, len, streets: [[x0, y0, x1, y1], ...], next: 0, piped: false }
export function layBlock(ctx) {
  const plan = ctx.state.plan;
  let b = plan.block;
  if (!b || b.next >= b.streets.length) return null;
  const [x0, y0, x1, y1] = b.streets[b.next];
  const n = roadLine(ctx, x0, y0, x1, y1);
  b.next++;
  if (!n) return null;
  return say(ctx, 'road', `laid ${n} tiles of a new street.`, { x: x0, y: y0, count: n });
}

// A pipe under the block's streets, from the live network nearest the
// block. One run per step. Returns null when every street has its pipe.
export function pipeBlock(ctx) {
  const plan = ctx.state.plan;
  const b = plan.block;
  if (!b) return null;
  const c = ctx.city;
  for (const [x0, y0, x1, y1] of b.streets) {
    const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
    let x = x0, y = y0;
    for (let guard = 0; guard <= MAP_W + MAP_H; guard++) {
      const i = y * MAP_W + x;
      if (c.road[i] && !c.water[i] && !ctx.protected[i]) {
        const n = pipeAlong(ctx, x, y, x1, y1) || pipeLine(ctx, x, y, x1, y1);
        if (n) return say(ctx, 'pipe', `laid ${n} pipes under the new streets.`, { x, y, count: n });
        return null;
      }
      if (x === x1 && y === y1) break;
      x += dx; y += dy;
    }
  }
  return null;
}

// Is the block ready for zoning: every street laid, and power and live
// water in reach of its lots?
export function blockReady(ctx) {
  const b = ctx.state.plan.block;
  if (!b || b.next < b.streets.length) return false;
  const c = ctx.city;
  for (const [x, y] of blockLots(b)) {
    const i = y * MAP_W + x;
    if (!c.road[(y - 1) * MAP_W + x] && !c.road[(y + 1) * MAP_W + x] && !c.road[y * MAP_W + x - 1] && !c.road[y * MAP_W + x + 1]) return false;
    if (!c.powerCover[i]) return false;
    if (!c.waterLive[i]) return false;
  }
  return true;
}

export function blockLots(b) {
  const out = [];
  for (let d = 1; d <= BLOCK_DEPTH; d++) for (let k = 1; k < b.len - 1; k++) out.push(b.axis === 'x' ? [b.x + k, b.y + d] : [b.x + d, b.y + k]);
  return out;
}

// What the block still lacks before its lots can be zoned: 'power' or
// 'water' (the first lot that lacks it decides), or null.
export function blockNeeds(ctx) {
  const b = ctx.state.plan.block;
  if (!b) return null;
  const c = ctx.city;
  for (const [x, y] of blockLots(b)) {
    const i = y * MAP_W + x;
    if (!c.powerCover[i]) return 'power';
    if (!c.waterLive[i]) return 'water';
  }
  return null;
}

// Bring the missing utility to the block: a wind turbine inside the power
// cover's edge nearest the block (so the block is covered and the cover
// grows outward with the city), or a water tower beside the block's pipes
// (a tower pumps only through a pipe that touches it). Returns the change
// or null.
export function serveBlock(ctx, need) {
  const b = ctx.state.plan.block;
  if (!b) return null;
  const c = ctx.city;
  const mid = b.axis === 'x' ? [b.x + Math.floor(b.len / 2), b.y + 1] : [b.x + 1, b.y + Math.floor(b.len / 2)];
  if (need === 'power') {
    // A turbine beside the block's middle, inside the cover of the city's
    // turbines (the new cover then reaches past the block).
    for (let r = 1; r <= 6; r++) {
      for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r], [r, -r], [-r, r]]) {
        const x = mid[0] + dx, y = mid[1] + dy;
        if (!inMap(x, y) || !siteFree(ctx, x, y, 1, 1) || !c.powerCover[y * MAP_W + x]) continue;
        const at = placeAt(ctx, 'wind', [[x, y]]);
        if (at) return say(ctx, 'place', `built a wind turbine for the new block.`, { x: at[0], y: at[1] });
      }
    }
    return null;
  }
  if (need === 'water') {
    // A tower beside one of the block's pipes, inside the power cover.
    for (const [x0, y0, x1, y1] of b.streets) {
      const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
      for (let k = 0; k <= steps; k++) {
        const x = x0 + Math.sign(x1 - x0) * k, y = y0 + Math.sign(y1 - y0) * k;
        if (!c.water[y * MAP_W + x]) continue;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const tx = x + dx, ty = y + dy;
          if (!siteFree(ctx, tx, ty, 1, 1) || !c.powerCover[ty * MAP_W + tx]) continue;
          const at = placeAt(ctx, 'watertower', [[tx, ty]]);
          if (at) {
            // The tower's own pipe touches it (it pumps only through a pipe).
            pipeLine(ctx, at[0], at[1], x, y);
            return say(ctx, 'place', `built a water tower for the new block.`, { x: at[0], y: at[1] });
          }
        }
      }
    }
    return null;
  }
  return null;
}

// Zone the block's lots in the order the manager asks: `mix` is a list of
// [zone, count] (for example [[ZONE.RESIDENTIAL, 6], [ZONE.COMMERCIAL, 2]]),
// filled round-robin so the kinds are spread through the block. Zoning
// stops at the first lot that is not ready (no road, power or water), and
// the rest waits for the next step. Returns the change or null when the
// block is fully zoned.
export function zoneBlock(ctx, mix, { perStep = 4 } = {}) {
  const b = ctx.state.plan.block;
  if (!b) return null;
  const lots = blockLots(b);
  const order = b.axis === 'x' ? lots : lots;
  // The order the lots are filled: along the streets first (the lots of
  // the first row, then the second), so each street gets its frontage.
  let queue = b.zoned == null ? (b.zoned = 0) : b.zoned;
  let left = perStep, done = 0;
  const kinds = [];
  for (const [z, n] of mix) for (let k = 0; k < n; k++) kinds.push(z);
  const c = ctx.city;
  while (queue < order.length && left > 0) {
    const [x, y] = order[queue];
    const z = kinds[queue % kinds.length];
    const i = y * MAP_W + x;
    // A lot that already has a building or a zone (it grew while the block
    // was being laid) is done; the next free one is zoned.
    if (c.footprint[i] || c.zone[i]) { queue++; continue; }
    if (!free(ctx, x, y)) { queue++; continue; }
    if (!lotReady(ctx, x, y)) break;
    if (!ctx.afford(zoneCost(z))) break;
    if (ctx.game.zoneRect(x, y, 1, 1, z)) { done++; left--; }
    queue++;
  }
  b.zoned = queue;
  if (!done) return null;
  return say(ctx, 'zone', `zoned ${done} lot${done === 1 ? '' : 's'} of the new block.`, { x: order[queue - 1][0], y: order[queue - 1][1], count: done });
}

function zoneCost(z) {
  return z === ZONE.COMMERCIAL ? 150 : 100;
}

// Is the block finished: every lot zoned or built on (or impossible)?
export function blockDone(ctx) {
  const b = ctx.state.plan.block;
  if (!b) return true;
  const c = ctx.city;
  for (const [x, y] of blockLots(b)) {
    const i = y * MAP_W + x;
    if (c.zone[i] || c.footprint[i]) continue;
    // A lot that cannot be zoned at all (the player's, water) does not
    // hold the block open for ever.
    if (free(ctx, x, y)) return false;
  }
  return true;
}

// Start the next block: the best place for one of `len` tiles, nearest
// `prefer` when given. Returns true when a block was found.
export function startBlock(ctx, { len = 8, prefer = null } = {}) {
  const b = nextBlock(ctx, { len, prefer });
  if (!b) return false;
  ctx.state.plan.block = { axis: b.axis, x: b.x, y: b.y, len: b.len, streets: b.streets, next: 0, zoned: 0 };
  return true;
}

// The block's middle, for a manager that wants the next one beside it.
export function blockMid(b) {
  if (!b) return null;
  return b.axis === 'x' ? [b.x + b.len / 2, b.y + 1] : [b.x + 1, b.y + b.len / 2];
}
