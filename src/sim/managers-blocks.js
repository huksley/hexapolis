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
  inMap, free, lotReady, zoneTiles, roadLine, lineBetween, roadMayCross, ownEmptyLot, pipeLine, pipeAlong,
  placeAt, siteFree, say, utilitySite, buildingAt,
} from './managers-kit.js';
import { MAP_W, MAP_H, BUILDINGS, ZONE, ROAD_COST } from './core.js';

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
export function nextBlock(ctx, { len = 8, prefer = null, minDist = 0, align = null, near = false } = {}) {
  const L = Math.max(BLOCK_MIN, Math.min(BLOCK_MAX, len));
  // `align`: [ax, ay] the grid lines a block's corner must lie on (Boris's
  // grid: every block the same size, side by side, sharing its streets).
  // align: [stepX, stepY, originX, originY]: a corner lies on every stepXth
  // column from originX and every stepYth row from originY.
  const onGrid = (x, y) => !align || (
    ((x - (align[2] || 0)) % align[0] + align[0]) % align[0] === 0
    && ((y - (align[3] || 0)) % align[1] + align[1]) % align[1] === 0
  );
  // A block at least `minDist` from the centre (industry away from homes).
  const tooNear = (x, y, w, h) => minDist > 0 && Math.hypot(x + (w - 1) / 2 - cx(), y + (h - 1) / 2 - cy()) < minDist;
  const c = ctx.city;
  const candidates = [];
  // Blocks along x: a street on row y, lots on rows y+1..y+BLOCK_DEPTH, a
  // street on row y+BLOCK_DEPTH+1.
  for (let y = 2; y < MAP_H - BLOCK_DEPTH - 3; y++) {
    for (let x = 2; x < MAP_W - L - 2; x++) {
      if (tooNear(x, y, L, BLOCK_DEPTH) || !onGrid(x, y)) continue;
      const streets = [[x, y, x + L - 1, y], [x, y + BLOCK_DEPTH + 1, x + L - 1, y + BLOCK_DEPTH + 1], [x, y, x, y + BLOCK_DEPTH + 1], [x + L - 1, y, x + L - 1, y + BLOCK_DEPTH + 1]];
      const lots = [];
      for (let d = 1; d <= BLOCK_DEPTH; d++) for (let k = 1; k < L - 1; k++) lots.push([x + k, y + d]);
      if (!fits(ctx, streets, lots, near)) continue;
      candidates.push({ axis: 'x', x, y, len: L, streets, lots, score: score(c, x, y, L, BLOCK_DEPTH, prefer) });
    }
  }
  // Blocks along y: the same, turned 90 degrees.
  for (let x = 2; x < MAP_W - BLOCK_DEPTH - 3; x++) {
    for (let y = 2; y < MAP_H - L - 2; y++) {
      if (tooNear(x, y, BLOCK_DEPTH, L) || !onGrid(x, y)) continue;
      const streets = [[x, y, x, y + L - 1], [x + BLOCK_DEPTH + 1, y, x + BLOCK_DEPTH + 1, y + L - 1], [x, y, x + BLOCK_DEPTH + 1, y], [x, y + L - 1, x + BLOCK_DEPTH + 1, y + L - 1]];
      const lots = [];
      for (let d = 1; d <= BLOCK_DEPTH; d++) for (let k = 1; k < L - 1; k++) lots.push([x + d, y + k]);
      if (!fits(ctx, streets, lots, near)) continue;
      candidates.push({ axis: 'y', x, y, len: L, streets, lots, score: score(c, x, y, BLOCK_DEPTH, L, prefer) });
    }
  }
  const givenUp = ctx.state.plan.givenUp || [];
  const open = candidates.filter((k) => !givenUp.includes(`${k.x},${k.y}`));
  open.sort((a, b) => a.score - b.score);
  return open[0] || null;
}

// Do the block's streets and lots fit: the streets are free or already
// road (a street may join the streets around it), the lots are free.
function fits(ctx, streets, lots, near) {
  // The block must join the city, or it is an island that gets no pipes
  // and never grows: one of its street tiles is a road already, or a
  // street touches a road or a fed pipe on a neighbouring tile.
  let joined = false;
  const c = ctx.city;
  const touchesCity = (x, y) => {
    if (c.road[y * MAP_W + x]) return true;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const i = (y + dy) * MAP_W + (x + dx);
      if (!inMap(x + dx, y + dy)) continue;
      if (c.road[i] || (c.water[i] && c.waterLive[i])) return true;
    }
    return false;
  };
  for (const [x0, y0, x1, y1] of streets) {
    const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
    let x = x0, y = y0;
    for (let guard = 0; guard <= MAP_W + MAP_H; guard++) {
      if (!streetOk(ctx, x, y)) return false;
      if (touchesCity(x, y)) joined = true;
      if (x === x1 && y === y1) break;
      x += dx; y += dy;
    }
  }
  if (!joined) return false;
  // `near`: the block must touch the streets or the lots of the blocks
  // already laid (a lattice grows outward one block at a time, never
  // leaping to a far corner that touches a road by chance).
  if (near) {
    let beside = false;
    // Any street, zone or building beside the block counts, the starter
    // town's included (the first block hangs from the town's street).
    const touches = (x, y) => c.road[y * MAP_W + x] || c.zone[y * MAP_W + x] || c.footprint[y * MAP_W + x];
    for (const [x, y] of [...streets.flatMap(([x0, y0, x1, y1]) => lineBetween(x0, y0, x1, y1)), ...lots]) {
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const nx = x + dx, ny = y + dy;
        if (inMap(nx, ny) && touches(nx, ny) && !streets.some(([x0, y0, x1, y1]) => lineBetween(x0, y0, x1, y1).some(([sx, sy]) => sx === nx && sy === ny))) { beside = true; }
      }
    }
    if (!beside) return false;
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
  // The street is laid whole or not at all. The tiles it still needs are
  // counted first: when the money does not cover them, the step waits for
  // the month's taxes (a short street would leave a loose connector and
  // lots without a road).
  const need = streetTilesLeft(ctx, x0, y0, x1, y1);
  // The streets come before the style's reserve: a block's street is what
  // makes the block possible, and it costs a few dollars.
  if (need.count > 0 && ctx.city.funds < need.count * ROAD_COST) {
    return say(ctx, 'wait', `waiting for ${need.count * ROAD_COST} to lay the next street.`, {});
  }
  // A street that is already a road (shared with the block beside it) is
  // done: nothing to lay, nothing to wait for.
  if (need.count === 0 && !need.blocked) {
    b.next++;
    return null;
  }
  const before = need.count;
  const n = roadLine(ctx, x0, y0, x1, y1);
  b.next++;
  // A street that cannot be laid (a pipe stub of the player's, water, a
  // building in the way) is skipped: the block closes with the streets it
  // has. A run that stopped short for another reason is tried again.
  if (!n && before > 0 && need.blocked) {
    b.skipped = (b.skipped || 0) + 1;
    return say(ctx, 'skip', `a street of the new block cannot be laid; building around it.`, {});
  }
  if (!n) return null;
  return say(ctx, 'road', voice(ctx, 'street', `laid ${n} tiles of a new street.`, { n }), { x: x0, y: y0, count: n });
}

// The tiles of a street that are not road yet, and whether one of them
// can never carry a road (the player's, water, a building): then the
// street is blocked.
function streetTilesLeft(ctx, x0, y0, x1, y1) {
  const c = ctx.city;
  let count = 0, blocked = false;
  for (const [x, y] of lineBetween(x0, y0, x1, y1)) {
    const i = y * MAP_W + x;
    if (c.road[i] && !c.footprint[i]) continue;
    if (!free(ctx, x, y) && !roadMayCross(ctx, x, y) && !ownEmptyLot(ctx, x, y)) { blocked = true; continue; }
    count++;
  }
  return { count, blocked };
}

// Pipes for the block, from the live network nearest it, until every lot
// is within WATER_REACH (2) tiles of a live pipe. The pipes run under the
// block's streets (a pipe may share a road tile), one run per step, each
// from the live pipe nearest its start so the new pipe is fed. Returns the
// change, or null when every lot has water in reach.
export function pipeBlock(ctx) {
  const b = ctx.state.plan.block;
  if (!b) return null;
  const c = ctx.city;
  if (!blockLots(b).some(([x, y]) => !c.waterLive[y * MAP_W + x])) return null;
  // The dry streets of the block, one run per step, each fed from the live
  // pipe nearest its start. The run to the street goes along the street
  // that is already piped or along a street of the block, never through a
  // lot (a pipe through a lot makes the lot unusable).
  for (const [x0, y0, x1, y1] of b.streets) {
    const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    let x = x0, y = y0, dry = -1;
    for (let k = 0; k <= steps; k++) {
      const i = y * MAP_W + x;
      if (c.road[i] && !c.water[i] && !ctx.protected[i]) { dry = k; break; }
      x += dx; y += dy;
    }
    if (dry < 0) continue;
    // The fed pipe nearest the dry street's start, reached along roads: the
    // pipe follows that path tile by tile, then runs along the street.
    const path = pipePath(ctx, x, y);
    if (!path) return null;
    let n = 0;
    for (let k = 1; k < path.length; k++) n += pipeLine(ctx, path[k - 1][0], path[k - 1][1], path[k][0], path[k][1]);
    n += pipeLine(ctx, x, y, x1, y1);
    if (n) return say(ctx, 'pipe', voice(ctx, 'pipes', `laid ${n} pipes under the new streets.`, { n }), { x, y, count: n });
    return null;
  }
  return null;
}

// The path along roads from the live pipe nearest (x, y) back to (x, y),
// within 24 tiles (a breadth-first walk over road tiles; the pipe may run
// under them). Returns the tiles from the pipe to (x, y), or null.
function pipePath(ctx, x, y) {
  const c = ctx.city;
  const prev = new Int32Array(MAP_W * MAP_H).fill(-1);
  const seen = new Uint8Array(MAP_W * MAP_H);
  let frontier = [[x, y]];
  seen[y * MAP_W + x] = 1;
  for (let depth = 0; depth < 24 && frontier.length; depth++) {
    const next = [];
    for (const [px, py] of frontier) {
      const i = py * MAP_W + px;
      if (c.water[i] && c.waterLive[i]) {
        const path = [[px, py]];
        let k = i;
        while (k >= 0 && !(k % MAP_W === x && Math.floor(k / MAP_W) === y)) { k = prev[k]; if (k >= 0) path.push([k % MAP_W, Math.floor(k / MAP_W)]); }
        path.reverse();
        return path;
      }
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = px + dx, ny = py + dy;
        const j = ny * MAP_W + nx;
        if (!inMap(nx, ny) || seen[j]) continue;
        if (!c.road[j] && !c.water[j]) continue; // the pipe runs under roads, and joins pipes
        seen[j] = 1;
        prev[j] = i;
        next.push([nx, ny]);
      }
    }
    frontier = next;
  }
  return null;
}

function isLot(ctx, x, y) {
  const b = ctx.state.plan.block;
  if (!b) return false;
  return blockLots(b).some(([lx, ly]) => lx === x && ly === y);
}

// The pipe tile with live water nearest (x, y), within 20 tiles.
function nearestLive(ctx, x, y) {
  const c = ctx.city;
  let best = null, bestD = Infinity;
  for (let ty = Math.max(0, y - 20); ty <= Math.min(MAP_H - 1, y + 20); ty++) {
    for (let tx = Math.max(0, x - 20); tx <= Math.min(MAP_W - 1, x + 20); tx++) {
      const i = ty * MAP_W + tx;
      if (!c.water[i] || !c.waterLive[i]) continue;
      const d = Math.abs(tx - x) + Math.abs(ty - y);
      if (d < bestD) { bestD = d; best = [tx, ty]; }
    }
  }
  return best;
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
  // A full power supply counts as a shortage: a lot inside the cover still
  // cannot grow when every unit is spoken for (lotReady refuses it). Water
  // is different: a tower is built only for lots that no tower reaches, or
  // the manager would buy a tower at every block for spare capacity it
  // already has.
  if (c.power.supply - c.power.demand < 4) return 'power';
  // Water for the lots about to be zoned: one unit each, so a tower is
  // built when the block would use up the spare, not at every block.
  const openLots = blockLots(b).filter(([x, y]) => { const i = y * MAP_W + x; return !c.zone[i] && !c.footprint[i]; }).length;
  if (c.waterSupply.supply - c.waterSupply.demand < openLots + 2) return 'water';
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
  // A site is free only on land the block does not need: not on one of
  // its streets still to be laid (that would cut the street short) and
  // not on one of its lots still to be zoned. Land just outside the block
  // is fine, and so is a lot that cannot be zoned any more.
  const siteOk = (x, y) => {
    if (!siteFree(ctx, x, y, 1, 1)) return false;
    for (const [sx0, sy0, sx1, sy1] of b.streets.slice(b.next)) {
      if (y === sy0 && y === sy1 && x >= Math.min(sx0, sx1) && x <= Math.max(sx0, sx1)) return false;
      if (x === sx0 && x === sx1 && y >= Math.min(sy0, sy1) && y <= Math.max(sy0, sy1)) return false;
    }
    return !blockLots(b).some(([lx, ly]) => lx === x && ly === y && free(ctx, lx, ly) && !c.zone[lx + ly * MAP_W]);
  };
  const mid = b.axis === 'x' ? [b.x + Math.floor(b.len / 2), b.y + 1] : [b.x + 1, b.y + Math.floor(b.len / 2)];
  if (need === 'power') {
    // A turbine extends the cover toward the block: it stands inside the
    // existing cover (so it has power of its own) at the point of that
    // cover nearest the block, which puts the block within reach of the
    // new cover. The search walks outward from the block's middle.
    // The free sites near the block, nearest first; the first one the game
    // accepts gets the turbine (a site can be free and still refused: the
    // game's own placement rules apply).
    const sites = [];
    for (let ty = Math.max(1, mid[1] - 12); ty <= Math.min(MAP_H - 2, mid[1] + 12); ty++) {
      for (let tx = Math.max(1, mid[0] - 12); tx <= Math.min(MAP_W - 2, mid[0] + 12); tx++) {
        if (!siteOk(tx, ty)) continue;
        sites.push([tx, ty, Math.abs(tx - mid[0]) + Math.abs(ty - mid[1])]);
      }
    }
    sites.sort((a, b) => a[2] - b[2]);
    const at = placeAt(ctx, 'wind', sites);
    if (!at) return null;
    return say(ctx, 'place', `built a wind turbine for the new block.`, { x: at[0], y: at[1] });
  }
  if (need === 'water') {
    // A tower beside one of the block's own streets, inside the power
    // cover: its water enters the block's pipes directly (a tower pumps
    // through the pipes beside its tile). The streets must be piped first
    // (pipeBlock); with no pipe beside a free site, the pipes come first.
    let best = null, bestD = Infinity;
    for (const [x0, y0, x1, y1] of b.streets) {
      const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
      for (let k = 0; k <= steps; k++) {
        const x = x0 + Math.sign(x1 - x0) * k, y = y0 + Math.sign(y1 - y0) * k;
        if (!c.water[y * MAP_W + x]) continue; // the street is piped
        // A dry pipe first: the flood of a new tower stops at nothing, but
        // a pipe another tower already fed tells us nothing about whether
        // this tower's water reaches the block; a dry one is fed by it.
        const dry = !c.waterLive[y * MAP_W + x] ? 0 : 100;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const px = x + dx, py = y + dy;
          if (!siteOk(px, py) || !c.powerCover[py * MAP_W + px]) continue;
          const d = dry + Math.abs(px - mid[0]) + Math.abs(py - mid[1]);
          if (d < bestD) { bestD = d; best = [px, py]; }
        }
      }
    }
    // A tower for spare supply may stand beside any piped street near
    // the block (its flood starts at its own tiles, so it adds supply even
    // beside a fed pipe); one for dry lots must stand beside a dry pipe.
    const dryLots = blockLots(b).some(([x, y]) => !c.waterLive[y * MAP_W + x]);
    if (!dryLots) {
      const sites = [];
      for (let ty = Math.max(1, mid[1] - 10); ty <= Math.min(MAP_H - 2, mid[1] + 10); ty++) {
        for (let tx = Math.max(1, mid[0] - 10); tx <= Math.min(MAP_W - 2, mid[0] + 10); tx++) {
          if (!c.water[ty * MAP_W + tx]) continue; // a piped tile (the tower stands beside it)
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const px = tx + dx, py = ty + dy;
            if (!siteOk(px, py) || !c.powerCover[py * MAP_W + px]) continue;
            sites.push([px, py, Math.abs(px - mid[0]) + Math.abs(py - mid[1])]);
          }
        }
      }
      sites.sort((a, b2) => a[2] - b2[2]);
      const extra = placeAt(ctx, 'watertower', sites.map(([px, py]) => [px, py]));
      if (extra) return say(ctx, 'place', `built a water tower for the new block.`, { x: extra[0], y: extra[1] });
      return null;
    }
    // One tower per block: if a tower was built for this block and its lots
    // are still dry, a second one beside the same pipes would change
    // nothing (the block lies beyond every tower's reach). The block is
    // given up as unservable and the city grows somewhere else.
    if (b.tower) {
      b.unservable = true;
      return say(ctx, 'skip', `no water reaches the new block. Building elsewhere.`, {});
    }
    if (!best) return null;
    const at = placeAt(ctx, 'watertower', [best]);
    if (!at) return null;
    b.tower = true;
    return say(ctx, 'place', `built a water tower for the new block.`, { x: at[0], y: at[1] });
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
  const counted = {};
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
    if (ctx.game.zoneRect(x, y, 1, 1, z)) { done++; left--; counted[z] = (counted[z] || 0) + 1; }
    queue++;
  }
  b.zoned = queue;
  if (!done) return null;
  const name = { 1: 'home', 2: 'shop', 3: 'industrial' };
  const what = Object.entries(counted).map(([z, n]) => `${n} ${name[z]} lot${n === 1 ? '' : 's'}`).join(', ');
  return say(ctx, 'zone', `zoned ${what} of the new block.`, { x: order[queue - 1][0], y: order[queue - 1][1], count: done, zones: counted });
}

function zoneCost(z) {
  return z === ZONE.COMMERCIAL ? 150 : 100;
}

// Is the block finished: every lot zoned or built on (or impossible)?
export function blockDone(ctx) {
  const b = ctx.state.plan.block;
  if (!b) return true;
  // A block whose streets are not all laid is not done, whatever its lots
  // look like now (none of them is beside a street yet).
  if (b.next < b.streets.length) return false;
  if (b.unservable) return true;
  const c = ctx.city;
  for (const [x, y] of blockLots(b)) {
    const i = y * MAP_W + x;
    if (c.zone[i] || c.footprint[i]) continue;
    // A lot the manager could still zone keeps the block open (it may be
    // waiting for its water or its road). A tile that is not a lot (the
    // player's, water, a pipe through the block, no street beside it)
    // does not.
    const besideStreet = c.road[(y - 1) * MAP_W + x] || c.road[(y + 1) * MAP_W + x] || c.road[y * MAP_W + x - 1] || c.road[y * MAP_W + x + 1];
    const usable = inMap(x, y) && c.terrain[i] !== 'water' && !ctx.protected[i] && !c.road[i] && besideStreet;
    // A usable lot keeps the block open while the block still waits for
    // its utilities (power or water on the way); once the block has both
    // and the lot still cannot be zoned, it is not a lot.
    if (usable && (lotReady(ctx, x, y) || blockNeeds(ctx))) return false;
  }
  return true;
}

// Start the next block: the best place for one of `len` tiles, nearest
// `prefer` when given. Returns true when a block was found.
export function startBlock(ctx, { len = 8, prefer = null, minDist = 0, align = null, near = false } = {}) {
  // A lattice with no origin yet is anchored on the first block: its corner
  // becomes the origin, and every later block is placed on that lattice.
  // A lattice with no origin is anchored on the first block: the block
  // nearest the centre that joins the town (found without the lattice) is
  // laid first, and its corner becomes the origin for every later block.
  let a = align;
  if (a && !a[2] && !a[3] && ctx.state.plan.lattice) a = [a[0], a[1], ctx.state.plan.lattice[0], ctx.state.plan.lattice[1]];
  const b = nextBlock(ctx, { len, prefer, minDist, align: a, near });
  if (!b) return false;
  ctx.state.plan.block = { axis: b.axis, x: b.x, y: b.y, len: b.len, streets: b.streets, next: 0, zoned: 0 };
  // The lattice's origin, as the blocks were found with it (the tests and
  // the plans read the lines from it).
  if (align && !ctx.state.plan.lattice) ctx.state.plan.lattice = align[2] ? [align[2], align[3]] : [b.x, b.y];
  return true;
}

// The block's middle, for a manager that wants the next one beside it.
export function blockMid(b) {
  if (!b) return null;
  return b.axis === 'x' ? [b.x + b.len / 2, b.y + 1] : [b.x + 1, b.y + b.len / 2];
}

// The shared goal of every style: carry the current block from its streets
// to zoned lots, one thing per step (a street, the pipes, a turbine or a
// tower the block lacks, then a few lots). `mix` is a function of the city
// that returns the block's mix ([[zone, count], ...]); `len` the length of a
// block. When the block is done, the next one is started nearest `prefer`
// (a [x, y] the style chooses) or nearest the centre.
//
// This is what makes a manager build a town of joined blocks instead of a
// ribbon along one street (docs/managers-blocks.md). A style's own goals
// run before it and handle what is special about the style.
// The planner's lines in the manager's own words. A style may set
// `voice` on its context (a function of (kind, text, { n }) returning the
// line); otherwise the planner's plain line stands.
const VOICE = {
  moolah: {
    street: (t, { n }) => `laid ${n} tiles of a new street. Streets bring customers.`,
    pipes: (t, { n }) => `laid ${n} pipes under the new streets. Dry lots earn nothing.`,
    block: () => 'planned a new block. Room for more business.',
  },
  blossom: {
    street: (t, { n }) => `laid ${n} tiles of a new street. A street is a place for a stroll.`,
    pipes: (t, { n }) => `laid ${n} pipes under the new streets. Clear water for every garden.`,
    block: () => 'planned a new block. Somewhere green to live.',
  },
  boris: {
    street: (t, { n }) => `laid ${n} tiles of a new street. Symmetry is happiness.`,
    pipes: (t, { n }) => `laid ${n} pipes under the new streets. Every street, piped.`,
    block: () => 'planned a new block. In its place, on the grid.',
  },
  prepper: {
    street: (t, { n }) => `laid ${n} tiles of a new street. A road out is a road home.`,
    pipes: (t, { n }) => `laid ${n} pipes under the new streets. Water where you cannot see it.`,
    block: () => 'planned a new block. More ground to hold.',
  },
};
function voice(ctx, kind, text, extra) {
  const v = VOICE[ctx.spec?.id]?.[kind];
  return v ? v(text, extra) : text;
}

export function developBlock(ctx, { mix, len = 8, prefer = null, minDist = 0, align = null, near = false, perStep = 4 } = {}) {
  const plan = ctx.state.plan;
  if (!plan.block || blockDone(ctx)) {
    const started = startBlock(ctx, { len, prefer: typeof prefer === 'function' ? prefer(ctx) : prefer, minDist: typeof minDist === 'function' ? minDist(ctx) : minDist, align: typeof align === 'function' ? align(ctx) : align, near });
    if (!started) return null;
    return say(ctx, 'wait', voice(ctx, 'block', 'planned a new block.', {}), {});
  }
  const cur = plan.block;
  cur.idle = cur.idle || 0;
  let ch = layBlock(ctx);
  if (ch && ch.kind !== 'wait') { cur.idle = 0; return ch; }
  // The streets come first: nothing else happens on a block until they are
  // laid (pipes under streets that are not roads, a tower beside them).
  if (ctx.state.plan.block.next < ctx.state.plan.block.streets.length) return ch;
  // Power first (a block outside every cover gets its turbine), then the
  // pipes (a dry block gets its pipes before any tower: a tower pumps only
  // into pipes), then a tower only if fed pipes still leave lots dry.
  if (blockNeeds(ctx) === 'power') {
    ch = serveBlock(ctx, 'power');
    if (ch) { cur.idle = 0; return ch; }
  }
  ch = pipeBlock(ctx);
  if (ch) { cur.idle = 0; return ch; }
  // The pipes are there and the block still needs water: a tower, for the
  // dry lots or for the supply the new lots will use.
  if (blockNeeds(ctx) === 'water') {
    ch = serveBlock(ctx, 'water');
    if (ch) { cur.idle = 0; return ch; }
  }
  if (!blockReady(ctx)) {
    // A block that stays unready for a few steps (a street cut short by a
    // building that grew into it, a lot with no road) is given up: the
    // city grows somewhere else.
    const blk = cur;
    blk.idle = (blk.idle || 0) + 1;
    if (blk.idle > 6) {
      blk.unservable = true;
      const givenUp = plan.givenUp || (plan.givenUp = []);
      givenUp.push(`${blk.x},${blk.y}`);
      if (givenUp.length > 40) givenUp.shift();
      return say(ctx, 'skip', `the new block cannot be finished; building elsewhere.`, {});
    }
    return null;
  }
  // The mix may be a list or a function of the city.
  const m = typeof mix === 'function' ? mix(ctx.city) : mix;
  return zoneBlock(ctx, m, { perStep });
}

// Is the city short of power or water (so a turbine or a tower comes before
// anything else)? Returns 'power' | 'water' | null.
export function shortage(city) {
  if (city.power.supply - city.power.demand < 4) return 'power';
  if (city.waterSupply.supply - city.waterSupply.demand < 6) return 'water';
  return null;
}

