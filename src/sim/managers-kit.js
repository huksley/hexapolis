// The helpers every city manager's plan uses (docs/managers-sim.md). A plan
// is a list of goals; a goal acts on the city only through these, which
// keep the rules every manager keeps: only the game's commands, no zoning
// without road, power and water in reach, no building on the player's
// tiles (ctx.protected), and no step that takes the funds below zero.
import { MAP_W, MAP_H, BUILDINGS, ZONE, ZONE_COST, ROAD_COST, PIPE_COST } from './core.js';
import { lotProblem, roadAccess, ZONE_IDS } from './city.js';

export const inMap = (x, y) => x >= 0 && y >= 0 && x < MAP_W && y < MAP_H;
const idx = (x, y) => y * MAP_W + x;
const zoneNum = (z) => (typeof z === 'number' ? z : ZONE_IDS[z]);

// The tiles the player made. The Game records at appointment, in
// city.managerProtected, every tile that was zoned, roaded, piped or built
// while no manager was in office; it also keeps city.managerTiles, the tiles
// the managers themselves changed. A tile the player owns is protected for
// good (it is only dropped when the player bulldozes it himself); a tile a
// manager changed is free for the next manager.
export function protectedTiles(city) {
  const n = MAP_W * MAP_H;
  if (!city.managerTiles || city.managerTiles.length !== n) city.managerTiles = new Uint8Array(n);
  if (!city.managerProtected || city.managerProtected.length !== n) city.managerProtected = new Uint8Array(n);
  const owned = new Uint8Array(n);
  owned.set(city.managerProtected);
  for (let i = 0; i < n; i++) {
    if (city.managerTiles[i]) continue;
    if (city.zone[i] || city.road[i] || city.water[i] || city.footprint[i]) owned[i] = 1;
  }
  return owned;
}

// The one narrow exception to the protected rule: a road may be laid over a
// tile that holds nothing but the player's pipe. The pipe stays (the game
// lets a road and a pipe share a tile, as the starter street does), so
// nothing of the player's is lost, and without it a street whose ends are
// the starter's pipe stubs could never be extended. Zones, roads and
// buildings are never built over.
export function roadMayCross(ctx, x, y) {
  if (!inMap(x, y)) return false;
  const c = ctx.city, i = idx(x, y);
  if (!ctx.protected[i] || c.road[i] || c.zone[i] || c.footprint[i]) return false;
  return c.terrain[i] !== 'water' && c.water[i] === 1;
}

// A tile the manager may build on: land inside the map, no road, pipe,
// zone or building on it, and not the player's.
export function free(ctx, x, y) {
  if (!inMap(x, y)) return false;
  const c = ctx.city, i = idx(x, y);
  if (c.terrain[i] === 'water') return false;
  if (c.road[i] || c.water[i] || c.zone[i] || c.footprint[i]) return false;
  return !ctx.protected[i];
}

// Can a one-tile lot here be zoned so that it may grow: a road touches it,
// power reaches it with a unit to spare, and live water reaches it with a
// unit to spare. The same tests as lotProblem(), before the zoning.
export function lotReady(ctx, x, y) {
  const c = ctx.city, i = idx(x, y);
  if (!roadAccess(c, x, y, 1, 1)) return false;
  if (!c.powerCover[i] || c.power.supply - c.power.demand < 1) return false;
  if (!c.waterLive[i] || c.waterSupply.supply - c.waterSupply.demand < 1) return false;
  return true;
}

// Zone tiles through the game's command, one tile at a time, skipping the
// tiles that are not free and ready. Returns how many were zoned.
export function zoneTiles(ctx, tiles, zone) {
  const z = zoneNum(zone);
  let n = 0;
  for (const [x, y] of tiles) {
    if (!free(ctx, x, y) || !lotReady(ctx, x, y)) continue;
    if (!ctx.afford(ZONE_COST[zoneNameOf(z)])) break;
    if (ctx.game.zoneRect(x, y, 1, 1, z)) n++;
  }
  return n;
}

// Build a road along a straight line from (x0, y0) to (x1, y1) through the
// game's command, stopping at the first tile that is not free (so a road
// never runs over the player's work). Returns the number of tiles laid.
export function roadLine(ctx, x0, y0, x1, y1) {
  const tiles = lineBetween(x0, y0, x1, y1);
  let end = 0, cost = 0;
  for (const [x, y] of tiles) {
    const c = ctx.city, i = idx(x, y);
    // A road that is already there (the street the run starts from) is kept:
    // a road over a road changes nothing, so the player's street may be
    // joined. A pipe-only tile of the player's may carry the road
    // (roadMayCross); anything else that is not free ends the run.
    if (c.road[i] && !c.footprint[i]) { end++; continue; }
    if (!free(ctx, x, y) && !roadMayCross(ctx, x, y) && !ownEmptyLot(ctx, x, y)) break;
    cost += ROAD_COST;
    if (!ctx.afford(cost)) break;
    end++;
  }
  // The run must lay at least one new tile beyond the road it starts from.
  const fresh = tiles.slice(0, end).filter(([x, y]) => !ctx.city.road[idx(x, y)]).length;
  if (!fresh) return 0;
  const [ex, ey] = tiles[end - 1];
  return ctx.game.buildRoadLine(x0, y0, ex, ey) ? fresh : 0;
}

// Tiles of a straight horizontal or vertical line, inclusive.
export function lineBetween(x0, y0, x1, y1) {
  const out = [];
  const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
  let x = x0, y = y0;
  for (let guard = 0; guard <= MAP_W + MAP_H; guard++) {
    out.push([x, y]);
    if (x === x1 && y === y1) break;
    x += dx; y += dy;
  }
  return out;
}

// Lay a pipe along a straight line through the game's command, skipping the
// tiles that are not free (a pipe may share a road tile: that tile is left
// to layPipeLine, which allows a road). Returns the number of tiles laid.
export function pipeLine(ctx, x0, y0, x1, y1) {
  const tiles = lineBetween(x0, y0, x1, y1);
  let end = 0, cost = 0;
  for (const [x, y] of tiles) {
    const c = ctx.city, i = idx(x, y);
    if (c.water[i]) { end++; continue; }
    if (c.terrain[i] === 'water' || c.footprint[i] || ctx.protected[i]) break;
    cost += PIPE_COST;
    if (!ctx.afford(cost)) break;
    end++;
  }
  if (!end) return 0;
  const [ex, ey] = tiles[end - 1];
  if (!ctx.game.layPipeLine(x0, y0, ex, ey)) return 0;
  let n = 0;
  for (let k = 0; k < end; k++) if (ctx.city.water[idx(tiles[k][0], tiles[k][1])]) n++;
  return n;
}

// A pipe from the live network to the tile (bx, by): it starts at the live
// pipe nearest (x, y) (a pipe from a dry tile would carry nothing), runs
// along x then along y, through free tiles and under roads. Returns the
// tiles laid, 0 when no live pipe is near.
export function pipeAlong(ctx, x, y, bx, by) {
  const from = nearestLivePipe(ctx, x, y);
  if (!from) return 0;
  const corner = [bx, from[1]];
  let n = pipeLine(ctx, from[0], from[1], corner[0], corner[1]);
  n += pipeLine(ctx, corner[0], corner[1], bx, by);
  return n;
}

// The pipe tile with live water nearest (x, y), within 16 tiles.
export function nearestLivePipe(ctx, x, y) {
  const c = ctx.city;
  let best = null, bestD = Infinity;
  for (let ty = Math.max(0, y - 16); ty <= Math.min(MAP_H - 1, y + 16); ty++) {
    for (let tx = Math.max(0, x - 16); tx <= Math.min(MAP_W - 1, x + 16); tx++) {
      const i = idx(tx, ty);
      if (!c.water[i] || !c.waterLive[i]) continue;
      const d = Math.abs(tx - x) + Math.abs(ty - y);
      if (d < bestD) { bestD = d; best = [tx, ty]; }
    }
  }
  return best;
}

// Place a catalog building on the first free w x h site in `sites` (a list of
// [x, y] origins, best first). Returns [x, y] or null.
export function placeAt(ctx, type, sites) {
  const spec = BUILDINGS[type];
  if (!spec || !ctx.afford(spec.cost)) return null;
  for (const [x, y] of sites) {
    if (!siteFree(ctx, x, y, spec.w, spec.h)) continue;
    if (ctx.game.placeBuilding(type, x, y)) return [x, y];
  }
  return null;
}

// Is a w x h footprint at (x, y) entirely free for the manager (land, no
// road, pipe, zone or building, none of it the player's)?
export function siteFree(ctx, x, y, w, h) {
  for (let ty = y; ty < y + h; ty++) {
    for (let tx = x; tx < x + w; tx++) {
      if (!free(ctx, tx, ty)) return false;
    }
  }
  return true;
}

// A change line in the manager's voice: `${who}: ${text}`.
export function say(ctx, kind, text, extra = {}) {
  return { kind, text: `${ctx.who}: ${text}`, ...extra };
}

// Every free, unprotected land tile with road, power and water in reach,
// sorted by `rank` (small is first). `needRoad` keeps the tiles that touch a
// road (a lot grows only with road access, see lotProblem).
export function readyTiles(ctx, rank) {
  const out = [];
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      if (!free(ctx, x, y) || !lotReady(ctx, x, y)) continue;
      out.push([x, y, rank(x, y)]);
    }
  }
  out.sort((a, b) => a[2] - b[2]);
  return out;
}

// Distance from the map centre.
export function centreDist(x, y) {
  const dx = x - (MAP_W - 1) / 2, dy = y - (MAP_H - 1) / 2;
  return Math.sqrt(dx * dx + dy * dy);
}

export function buildingAt(c, x, y) {
  const id = c.footprint[idx(x, y)];
  if (!id) return null;
  return c.buildings.find((b) => b.id === id) || null;
}

// An empty lot the manager zoned itself (city.managerTiles), with nothing
// built on it: the manager may run a road over it.
export function ownEmptyLot(ctx, x, y) {
  if (!inMap(x, y)) return false;
  const c = ctx.city, i = idx(x, y);
  return !!(c.managerTiles[i] && !c.managerProtected[i] && c.zone[i] && !c.footprint[i] && !c.road[i] && c.terrain[i] !== 'water');
}

// The tile `n` steps from `from` toward `to` (both on one axis).
export function runEnd(from, to, n) {
  const dx = Math.sign(to[0] - from[0]), dy = Math.sign(to[1] - from[1]);
  return [from[0] + dx * n, from[1] + dy * n];
}

// A new street. The road tiles are tried nearest the last street's end
// first (the town grows outward), or nearest the centre without one; the
// first with a free (or pipe-only) tile beside it starts the street, in
// the direction away from the centre when that side is open, else along
// the open side.
export function newStreet(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  const end = plan.streetEnd;
  // A street may also leave through an empty lot the manager zoned itself
  // (the road takes the lot; the lot was his to give).
  const open = (x, y) => free(ctx, x, y) || roadMayCross(ctx, x, y) || ownEmptyLot(ctx, x, y);
  const tiles = [];
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      if (!c.road[idx(x, y)]) continue;
      tiles.push([x, y, end ? Math.abs(x - end[0]) + Math.abs(y - end[1]) : centreDist(x, y)]);
    }
  }
  tiles.sort((a, b) => a[2] - b[2]);
  for (const [x, y] of tiles) {
    const dx = x - (MAP_W - 1) / 2, dy = y - (MAP_H - 1) / 2;
    const awayX = Math.sign(dx) || 1, awayY = Math.sign(dy) || 1;
    const dirs = Math.abs(dx) >= Math.abs(dy)
      ? [[awayX, 0], [0, awayY], [0, -awayY], [-awayX, 0]]
      : [[0, awayY], [awayX, 0], [-awayX, 0], [0, -awayY]];
    for (const dir of dirs) {
      if (open(x + dir[0], y + dir[1])) return { start: [x, y], dir, run: [x, y], length: 0 };
    }
  }
  return null;
}

// A free site for a utility building beside the tile (x, y), inside the
// power cover (a tower needs power), nearest to (x, y) first.
export function utilitySite(ctx, type, x, y) {
  const spec = BUILDINGS[type];
  const c = ctx.city;
  const sites = [];
  for (let ty = Math.max(2, y - 3); ty <= Math.min(MAP_H - 2, y + 3); ty++) {
    for (let tx = Math.max(2, x - 3); tx <= Math.min(MAP_W - 2, x + 3); tx++) {
      if (!siteFree(ctx, tx, ty, spec.w, spec.h)) continue;
      if (type === 'watertower' && !c.powerCover[idx(tx, ty)]) continue;
      if (type === 'wind' && c.footprint[idx(tx, ty)]) continue;
      sites.push([tx, ty, Math.abs(tx - x) + Math.abs(ty - y)]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  return sites.length ? sites[0] : null;
}

// A free site for a service building next to a road, among the homes, nearest
// the centre of the residential quarter.
export function serviceSite(ctx, type) {
  const spec = BUILDINGS[type];
  const c = ctx.city;
  const sites = [];
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      if (!siteFree(ctx, x, y, spec.w, spec.h)) continue;
      if (!roadAccess(c, x, y, spec.w, spec.h)) continue;
      sites.push([x, y, centreDist(x, y)]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  return placeAt(ctx, type, sites.map(([x, y]) => [x, y]));
}

// The zone id for a ZONE name or id.
export function zoneNameOf(z) {
  return z === ZONE_IDS.residential ? ZONE.RESIDENTIAL : z === ZONE_IDS.commercial ? ZONE.COMMERCIAL : ZONE.INDUSTRIAL;
}
