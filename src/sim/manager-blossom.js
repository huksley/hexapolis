// Blossom, the showman (style `beauty`). The plan: a list of goals in the order
// she tries them; a goal returns the change it made, or null when it can do
// nothing now (docs/managers-sim.md, "Adding a manager").
//
// Beauty and fun first: homes among the trees, a plaza, parks, a promenade by
// the water and a landmark the day it unlocks. She never builds coal and never
// bulldozes a park or a tree (no goal of hers ever calls bulldozeRect).
import { MAP_W, MAP_H, BUILDINGS, ZONE, LANDMARKS } from './core.js';
import { roadAccess, shoreProblem, lockedReason, ZONE_IDS } from './city.js';
import {
  say, free, readyTiles, zoneTiles, siteFree, placeAt, serviceSite, centreDist,
  pipeAlong, nearestLivePipe, roadLine, runEnd, newStreet,
} from './managers-kit.js';

const HOMES_TILES = 6;            // home lots zoned per step
const HOMES_WAITING = 12;         // no more homes while this many empty lots wait
const SHOP_TILES = 6;             // shop lots zoned per step
const SHOPS_WAITING = 8;          // no more shops while this many empty lots wait
const INDUSTRY_TILES = 4;         // industrial lots zoned per step
const INDUSTRY_WAITING = 6;       // no more industry while this many empty lots wait
const TREES_PER_STEP = 6;         // trees planted per step
const TREES_PER_HOME = 2;         // ... until the town has this many per home
const PARKS_PER_RESIDENTS = 200;  // one park for every this many residents
const PROMENADES_PER_STEP = 3;    // promenade tiles laid per step
const PROMENADES_MAX = 12;        // how long the waterfront walk may grow
const WATER_REACH = 25;           // how far from the centre she looks for water
const EDGE_DIST = 20;             // industry only this far from the centre
const INDUSTRY_POPULATION = 300;  // ... and only past this many residents
const SERVICE_SHARE = 0.5;        // a fire or police station below this share served
const POWER_SPARE = 2;            // a wind turbine below this spare power
const WATER_SPARE = 2;            // a water tower below this spare water
const STREET_RUN = 6;             // road tiles laid per step
const STREET_LONG = 10;           // a street is this long before the next starts

const idx = (x, y) => y * MAP_W + x;
const inMap = (x, y) => x >= 0 && y >= 0 && x < MAP_W && y < MAP_H;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const ORTHO = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// ---------------------------------------------------------------------------
// What she sees of the city

// The homes: residential buildings that stand, and the empty home lots (a
// quarter grows as one). Each is [x, y, w, h].
function homeLots(ctx) {
  const c = ctx.city, out = [];
  for (const b of c.buildings) {
    if (b.abandoned || BUILDINGS[b.type]?.zone !== ZONE.RESIDENTIAL) continue;
    out.push([b.x, b.y, b.w || 1, b.h || 1]);
  }
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      const i = idx(x, y);
      if (c.zone[i] === ZONE_IDS.residential && !c.footprint[i]) out.push([x, y, 1, 1]);
    }
  }
  return out;
}

// Squared distance from the tile (x, y) to the nearest home (0 inside one).
function homeDist(homes, x, y) {
  let best = Infinity;
  for (const [hx, hy, hw, hh] of homes) {
    const dx = Math.max(0, hx - x, x - (hx + hw - 1));
    const dy = Math.max(0, hy - y, y - (hy + hh - 1));
    const d = dx * dx + dy * dy;
    if (d < best) best = d;
  }
  return best;
}

// Rank for the ready tiles: nearest the homes first; with no home yet, nearest
// the centre (the village).
function nearHomes(homes) {
  return (x, y) => (homes.length ? Math.sqrt(homeDist(homes, x, y)) : centreDist(x, y));
}

// The middle of the homes (where a utility for them should stand).
function homeCentre(homes) {
  let sx = 0, sy = 0;
  for (const [x, y] of homes) { sx += x; sy += y; }
  return homes.length ? [Math.round(sx / homes.length), Math.round(sy / homes.length)] : [Math.floor(MAP_W / 2), Math.floor(MAP_H / 2)];
}

// Free sites for a w x h building within `within` tiles of a home, nearest the
// homes first; `needRoad` keeps the sites a vehicle can reach. `offStreet`
// keeps the street fronts free (no tile of the site next to a road), so the
// trees and the parks never stand where a home or a new street could go.
function sitesNearHomes(ctx, homes, w, h, within, needRoad, offStreet) {
  const c = ctx.city, out = [];
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      if (!siteFree(ctx, x, y, w, h)) continue;
      const d = homes.length ? Math.sqrt(homeDist(homes, x, y)) : centreDist(x, y);
      if (d > within) continue;
      if (needRoad && !roadAccess(c, x, y, w, h)) continue;
      if (offStreet && roadAccess(c, x - 1, y - 1, w + 2, h + 2)) continue;
      out.push([x, y, d]);
    }
  }
  out.sort((a, b) => a[2] - b[2]);
  return out.map(([x, y]) => [x, y]);
}

const count = (ctx, type) => ctx.city.buildings.filter((b) => b.type === type && !b.abandoned).length;
const covered = (ctx, x, y) => !!(ctx.city.powerCover[idx(x, y)] && ctx.city.waterLive[idx(x, y)]);
const monthOf = (c) => (c.year - 1) * 12 + c.month;

// The first landmark in unlock order that is unlocked and not standing, or null.
function wantedLandmark(ctx) {
  for (const type of LANDMARKS) {
    if (lockedReason(ctx.city, type) === null) return type;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Goal 5, first half: keep the money for the landmark.
//
// While a landmark is unlocked and not yet built, no other goal may take the
// funds below its cost, so what is saved only grows. This goal runs before the
// others (the goals before it in her order could always find a lot to zone, so
// a landmark goal in their middle would never be reached) and builds the
// landmark itself the moment the money is there. A power or water shortage
// drops the reserve: a blackout outranks a monument.
function landmarkFirst(ctx) {
  const plan = ctx.state.plan;
  const type = wantedLandmark(ctx);
  plan.blossomLandmark = type;
  if (!type) return null;
  const spec = BUILDINGS[type];
  // Built with the money in the bank (the full afford); when that is not
  // enough yet, the rest of the step keeps the cost in the bank.
  const at = placeAt(ctx, type, sitesNearHomes(ctx, homeLots(ctx), spec.w, spec.h, 40, false, false));
  if (at) {
    plan.blossomLandmark = null;
    return say(ctx, 'place', `built the ${spec.name}. The city has a jewel at last.`, { x: at[0], y: at[1] });
  }
  if (!ctx.emergency) ctx.afford = (amount) => ctx.city.funds - amount >= spec.cost;
  return null;
}

// ---------------------------------------------------------------------------
// Goal 1: homes on the ready tiles near the homes that stand. She zones no
// more while HOMES_WAITING empty home lots are waiting to grow (a street of
// bare lots is not a pretty sight), and never on two steps in a row (the
// beauty, the services and the shops get the step between): otherwise the
// first goal that finds a lot would take every step.
function blossomHomes(ctx) {
  const plan = ctx.state.plan;
  if (emptyLots(ctx, ZONE_IDS.residential) >= HOMES_WAITING) return null;
  const tiles = readyTiles(ctx, nearHomes(homeLots(ctx))).slice(0, HOMES_TILES);
  const n = zoneTiles(ctx, tiles, ZONE_IDS.residential);
  if (!n) return null;
  plan.blossomHomesStep = ctx.state.step;
  return say(ctx, 'zone', `zoned ${plural(n, 'home lot')} by the old ones.`, { x: tiles[0][0], y: tiles[0][1], count: n });
}

// The zoned lots of a zone with nothing built on them yet. Only the lots she
// zoned herself count (city.managerTiles): the player's empty lots are his
// business and grow without her.
function emptyLots(ctx, zone) {
  const c = ctx.city;
  let n = 0;
  for (let i = 0; i < MAP_W * MAP_H; i++) {
    if (c.zone[i] !== zone || c.footprint[i] || !c.managerTiles?.[i]) continue;
    n++;
  }
  return n;
}

// ---------------------------------------------------------------------------
// What a lot needs before it can grow (lotReady): power and water in reach.
// The street's far end asks for them (plan.blossomNeedsUtilities); otherwise a
// wind turbine when the spare power is low, a water tower when the spare water
// is low, both near the homes.
function blossomUtilities(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  const at = plan.blossomNeedsUtilities || null;
  if (at && covered(ctx, at[0], at[1])) {
    plan.streetEnd = at;        // the next street starts from here (newStreet)
    delete plan.blossomNeedsUtilities;
    return null;
  }
  // The end's water comes with the pipe under the street (blossomStreet);
  // only its power is built here.
  const near = at || homeCentre(homeLots(ctx));
  if (at ? !c.powerCover[idx(at[0], at[1])] : c.power.supply - c.power.demand < POWER_SPARE) {
    const site = placeAt(ctx, 'wind', turbineSites(ctx, near));
    if (site) return say(ctx, 'place', 'raised a wind turbine. Light without smoke.', { x: site[0], y: site[1] });
    if (at) { giveUpEnd(ctx); return null; }
  }
  // Water: the street's end when it is dry, else the homes that have no water
  // (a tower beside a pipe that already serves the town would serve nobody
  // new), else the spare water running low.
  const dryHomes = c.buildings.filter((b) => !b.abandoned && BUILDINGS[b.type].zone === ZONE.RESIDENTIAL && c.waterNeed?.[b.id] !== 0 && !b.watered);
  const dry = at ? !c.waterLive[idx(at[0], at[1])] : (dryHomes.length > 0 || c.waterSupply.supply - c.waterSupply.demand < WATER_SPARE);
  if (dry) {
    // The street's end gets a pipe first (under the road): a tower beside the
    // pipe then floods the whole street, and the end with it.
    if (at && !c.water[idx(at[0], at[1])]) {
      const n = pipeAlong(ctx, at[0], at[1], at[0], at[1]);
      if (n) return say(ctx, 'pipe', `laid ${plural(n, 'pipe tile')} along the new street.`, { x: at[0], y: at[1], count: n });
      giveUpEnd(ctx);
      return null;
    }
    // A dry home is served by a pipe to its lot (the flood reaches two tiles
    // past a live pipe), from the live pipe nearest to it.
    if (!at && dryHomes.length) {
      const home = dryHomes[0];
      if (!c.waterLive[idx(home.x, home.y)] && nearestLivePipe(ctx, home.x, home.y)) {
        const end = pipeToward(ctx, home.x, home.y);
        if (end) {
          const n = pipeAlong(ctx, home.x, home.y, end[0], end[1]);
          if (n) return say(ctx, 'pipe', `laid ${plural(n, 'pipe tile')} to bring water to ${n > 1 ? 'the dry homes' : 'a dry home'}.`, { x: end[0], y: end[1], count: n });
        }
      }
    }
    const where = dryHomes.length ? [dryHomes[0].x, dryHomes[0].y] : near;
    const change = waterTower(ctx, where);
    if (change) return change;
    if (at) giveUpEnd(ctx);
  }
  return null;
}

// The free tile beside the home's lot (or under its road) that a pipe to the
// home should end on: a free tile next to the footprint, nearest the live
// network. Null when there is none.
function pipeToward(ctx, x, y) {
  const c = ctx.city;
  let best = null, bestD = Infinity;
  const from = nearestLivePipe(ctx, x, y);
  if (!from) return null;
  for (const [dx, dy] of ORTHO) {
    const nx = x + dx, ny = y + dy;
    if (!inMap(nx, ny)) continue;
    if (!free(ctx, nx, ny) && !c.road[idx(nx, ny)]) continue;
    const d = Math.abs(nx - from[0]) + Math.abs(ny - from[1]);
    if (d < bestD) { bestD = d; best = [nx, ny]; }
  }
  return best;
}

// The far end of the street has no room for a turbine or a tower: a dead end.
function giveUpEnd(ctx) {
  const plan = ctx.state.plan;
  plan.streetEnd = null;
  delete plan.blossomNeedsUtilities;
}

// Free sites for a wind turbine near (x, y) first (within 4 tiles), else
// anywhere, outside every plant's reach first (they serve the lots that have
// nothing), nearest the centre first.
function turbineSites(ctx, near) {
  const c = ctx.city, spec = BUILDINGS.wind, sites = [];
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      if (!siteFree(ctx, x, y, spec.w, spec.h)) continue;
      const d = Math.abs(x - near[0]) + Math.abs(y - near[1]);
      sites.push([x, y, (d <= 4 ? 0 : 1000) + (c.powerCover[idx(x, y)] ? 10 : 0) + d]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  return sites.map(([x, y]) => [x, y]);
}

// A water tower inside the power cover, nearest (x, y) first, with a pipe
// beside its lot: a tower pumps only through a pipe next to it, and only with
// power of its own, and it floods its own pipes (the flood starts at the tower
// and spreads through the pipes within its reach), so a dead pipe beside the
// site is good enough once the site is chosen. A site that touches a pipe
// already is built at once; otherwise a pipe is laid from the live network to
// the tile beside the best site, and the tower follows on a later step.
function waterTower(ctx, near) {
  const c = ctx.city, spec = BUILDINGS.watertower, sites = [];
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      if (!siteFree(ctx, x, y, spec.w, spec.h) || !c.powerCover[idx(x, y)]) continue;
      if (!nearestLivePipe(ctx, x, y)) continue;
      const d = Math.abs(x - near[0]) + Math.abs(y - near[1]);
      // A site beside a pipe (live or dead) is ready; the others need a pipe.
      sites.push([x, y, (touchesPipe(ctx, x, y) ? 0 : 100) + d]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  for (const [x, y] of sites.slice(0, 6)) {
    if (touchesPipe(ctx, x, y)) {
      const at = placeAt(ctx, 'watertower', [[x, y]]);
      if (at) return say(ctx, 'place', 'built a water tower. Clear water for every garden.', { x, y });
      return null;
    }
    const beside = freeNeighbour(ctx, x, y);
    if (!beside) continue;
    const n = pipeAlong(ctx, x, y, beside[0], beside[1]);
    // The pipe must reach the tile beside the tower's lot. A pipe that
    // stopped short (the player's work in the way) is no use: try another
    // site next step.
    if (!n || !c.water[idx(beside[0], beside[1])]) continue;
    return say(ctx, 'pipe', `laid ${plural(n, 'pipe tile')} toward a new water tower.`, { x: beside[0], y: beside[1], count: n });
  }
  return null;
}

// Does a pipe (live or dead) touch the lot at (x, y)?
function touchesPipe(ctx, x, y) {
  const c = ctx.city;
  for (const [dx, dy] of ORTHO) {
    const nx = x + dx, ny = y + dy;
    if (inMap(nx, ny) && c.water[idx(nx, ny)]) return true;
  }
  return false;
}

function freeNeighbour(ctx, x, y) {
  for (const [dx, dy] of ORTHO) {
    const nx = x + dx, ny = y + dy;
    if (inMap(nx, ny) && free(ctx, nx, ny)) return [nx, ny];
  }
  return null;
}

// ---------------------------------------------------------------------------
// A new street when no ready lot is left: one street at a time
// (plan.blossomStreet = { start, dir, run, length }), STREET_RUN tiles a step
// from the road nearest the last street's end, until it is STREET_LONG tiles
// long or its far end leaves the utilities' reach; the end then asks for the
// utilities (blossomUtilities) and the lots along it grow once it is covered.
function blossomStreet(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  if (plan.blossomNeedsUtilities) return null;
  let street = plan.blossomStreet;
  if (!street) {
    // Only when no ready lot is left anywhere (the homes goal may simply be
    // waiting for its lots to grow).
    if (readyTiles(ctx, nearHomes(homeLots(ctx))).length) return null;
    street = newStreet(ctx);
    if (!street) return null;
    plan.blossomStreet = street;
  }
  const from = street.run;
  // A pipe under the street's new tiles first, when the end has left the
  // water's reach (a pipe may share a road tile): the lots on both sides are
  // served by a pipe under the road.
  const dry = dryRoadTiles(ctx, street);
  if (dry) {
    const n = pipeAlong(ctx, from[0], from[1], dry[0], dry[1]);
    if (n) return say(ctx, 'pipe', `laid ${plural(n, 'pipe tile')} along the new street.`, { x: dry[0], y: dry[1], count: n });
    giveUpStreet(ctx);
    return null;
  }
  const step = Math.min(STREET_RUN, Math.max(1, STREET_LONG - street.length));
  const to = [from[0] + street.dir[0] * step, from[1] + street.dir[1] * step];
  const n = roadLine(ctx, from[0], from[1], to[0], to[1]);
  // Nothing could be laid (the map edge, water, the player's work): give
  // this street up; the next one starts elsewhere.
  if (!n) { giveUpStreet(ctx); return null; }
  street.length += n;
  street.run = runEnd(from, to, n);
  const [ex, ey] = street.run;
  // The street is long enough, or its end has left the power cover: the end
  // then asks for the utilities (blossomUtilities) before the lots along it
  // grow. Water is brought to the street by the pipe above, power by a
  // turbine at the end.
  if (street.length >= STREET_LONG || !c.powerCover[idx(ex, ey)]) {
    plan.blossomNeedsUtilities = [ex, ey];
    delete plan.blossomStreet;
  }
  return say(ctx, 'road', `laid ${plural(n, 'tile')} of a new street for the homes to come.`, { x: from[0], y: from[1], count: n });
}

// The road tiles of the street laid so far that have no live water beside or
// under them (their lots could never grow), the farthest first.
function dryRoadTiles(ctx, street) {
  const c = ctx.city, out = [];
  for (const [x, y] of streetTiles(street)) {
    if (!c.road[idx(x, y)]) continue;
    if (c.waterLive[idx(x, y)]) continue;
    out.push([x, y, Math.abs(x - street.start[0]) + Math.abs(y - street.start[1])]);
  }
  out.sort((a, b) => b[2] - a[2]);
  return out.length ? [out[0][0], out[0][1]] : null;
}

// The tiles of the street from its start to its current end.
function streetTiles(street) {
  const out = [];
  const [sx, sy] = street.start, [ex, ey] = street.run;
  const x0 = Math.min(sx, ex), x1 = Math.max(sx, ex), y0 = Math.min(sy, ey), y1 = Math.max(sy, ey);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push([x, y]);
  return out;
}

function giveUpStreet(ctx) {
  const plan = ctx.state.plan;
  delete plan.blossomStreet;
  plan.streetEnd = null;
}

// ---------------------------------------------------------------------------
// Goal 2: trees by the homes (several a step, up to TREES_PER_HOME per home,
// never on a street front), and a plaza when there is none.
function blossomTrees(ctx) {
  const homes = homeLots(ctx);
  if (count(ctx, 'tree') < TREES_PER_HOME * homes.length) {
    const spots = sitesNearHomes(ctx, homes, 1, 1, 4, false, true).slice(0, TREES_PER_STEP * 3);
    let n = 0, first = null;
    for (const [x, y] of spots) {
      if (n >= TREES_PER_STEP) break;
      if (!ctx.afford(BUILDINGS.tree.cost)) break;
      if (!ctx.game.placeBuilding('tree', x, y)) continue;
      if (!first) first = [x, y];
      n++;
    }
    if (n) return say(ctx, 'place', `planted ${plural(n, 'tree')} by the homes. They will be lovely in spring.`, { x: first[0], y: first[1], count: n });
  }
  if (count(ctx, 'plaza')) return null;
  const at = placeAt(ctx, 'plaza', sitesNearHomes(ctx, homes, 1, 1, 6, true, false));
  if (!at) return null;
  return say(ctx, 'place', 'laid a little plaza where the neighbours meet.', { x: at[0], y: at[1] });
}

// ---------------------------------------------------------------------------
// Goal 3: fire and police cover. One station of each kind, built while the
// share of the residents it serves is below half.
function blossomServices(ctx) {
  const c = ctx.city;
  for (const type of ['fire', 'police']) {
    if ((c.services?.[type] ?? 0) >= SERVICE_SHARE) continue;
    if (c.buildings.some((b) => b.type === type && !b.abandoned)) continue;
    if (!ctx.afford(BUILDINGS[type].cost)) continue;
    const at = serviceSite(ctx, type);
    if (!at) continue;
    return say(ctx, 'place', `built a ${BUILDINGS[type].name.toLowerCase()}. Safety first, then the flowers.`, { x: at[0], y: at[1] });
  }
  return null;
}

// ---------------------------------------------------------------------------
// Goal 4: a park for every PARKS_PER_RESIDENTS residents, then a promenade on
// a bank tile next to the water. Without water within WATER_REACH of the
// centre she says so once and never tries again.
function blossomParks(ctx) {
  const c = ctx.city, plan = ctx.state.plan, homes = homeLots(ctx);
  // Without water near the town there is no promenade: she says so once.
  let bank = plan.blossomNoWater ? [] : bankTiles(ctx);
  if (!bank.length && !plan.blossomNoWater) {
    plan.blossomNoWater = true;
    return say(ctx, 'skip', 'no water near the town: no promenade today.');
  }
  const wanted = Math.max(1, Math.ceil(c.population / PARKS_PER_RESIDENTS));
  if (count(ctx, 'park') < wanted) {
    const at = placeAt(ctx, 'park', sitesNearHomes(ctx, homes, 2, 2, 8, false, true));
    if (at) return say(ctx, 'place', 'made a park. Every window needs a green view.', { x: at[0], y: at[1] });
  }
  if (count(ctx, 'promenade') >= PROMENADES_MAX) return null;
  // The walk grows from the water nearest the homes.
  const ranked = bank.map(([x, y]) => [x, y, homes.length ? homeDist(homes, x, y) : centreDist(x, y) ** 2]);
  ranked.sort((a, b) => a[2] - b[2]);
  let n = 0, first = null;
  for (const [x, y] of ranked) {
    if (n >= PROMENADES_PER_STEP) break;
    if (!ctx.afford(BUILDINGS.promenade.cost)) break;
    if (!ctx.game.placeBuilding('promenade', x, y)) continue;
    if (!first) first = [x, y];
    n++;
  }
  if (!n) return null;
  return say(ctx, 'place', `laid ${plural(n, 'tile')} of promenade by the water. Evening strolls for everyone.`, { x: first[0], y: first[1], count: n });
}

// Every free land tile next to water within WATER_REACH of the centre, where
// the game's shore rule allows a promenade.
function bankTiles(ctx) {
  const c = ctx.city, spec = BUILDINGS.promenade, out = [];
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      if (centreDist(x, y) > WATER_REACH) continue;
      if (!free(ctx, x, y) || shoreProblem(c, x, y, spec) !== null) continue;
      out.push([x, y]);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Goal 5, second half: say she is saving, at most once a month.
function blossomLandmark(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  const type = plan.blossomLandmark || wantedLandmark(ctx);
  if (!type) return null;
  const month = monthOf(c);
  if (plan.blossomSaving === month) return null;
  plan.blossomSaving = month;
  const left = Math.max(0, BUILDINGS[type].cost - c.funds);
  return say(ctx, 'skip', `saving for the ${BUILDINGS[type].name}: $${Math.round(left).toLocaleString('en-US')} more.`);
}

// ---------------------------------------------------------------------------
// Goal 6: shops on the ready tiles near the homes.
function blossomShops(ctx) {
  if (emptyLots(ctx, ZONE_IDS.commercial) >= SHOPS_WAITING) return null;
  const tiles = readyTiles(ctx, nearHomes(homeLots(ctx))).slice(0, SHOP_TILES);
  const n = zoneTiles(ctx, tiles, ZONE_IDS.commercial);
  if (!n) return null;
  return say(ctx, 'zone', `zoned ${plural(n, 'shop lot')} near the homes.`, { x: tiles[0][0], y: tiles[0][1], count: n });
}

// ---------------------------------------------------------------------------
// Goal 7: industry, only past INDUSTRY_POPULATION residents and only at the
// edge of the map, well away from the homes.
function blossomIndustry(ctx) {
  const c = ctx.city;
  if (c.population < INDUSTRY_POPULATION || emptyLots(ctx, ZONE_IDS.industrial) >= INDUSTRY_WAITING) return null;
  const tiles = readyTiles(ctx, (x, y) => centreDist(x, y))
    .filter(([x, y]) => centreDist(x, y) >= EDGE_DIST)
    .slice(0, INDUSTRY_TILES);
  const n = zoneTiles(ctx, tiles, ZONE_IDS.industrial);
  if (!n) return null;
  return say(ctx, 'zone', `zoned ${plural(n, 'industrial lot')} at the edge of town, far from the homes.`, { x: tiles[0][0], y: tiles[0][1], count: n });
}

// ---------------------------------------------------------------------------
// Never coal. When the city is short of power and no turbine could be raised,
// she says so once a month and moves on.
function blossomNoCoal(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  if (c.power.supply >= c.power.demand) return null;
  const month = monthOf(c);
  if (plan.blossomCoal === month) return null;
  plan.blossomCoal = month;
  return say(ctx, 'skip', 'no coal plant. Never in my city.');
}

// The goals that take turns, in the order the turns come round: a home step,
// a street step, a shop step, a tree step, a park step, a service step. Every
// step one of them is tried first (plan.blossomTurn counts the steps); when
// it can do nothing, the whole list runs in order and the first goal that can
// act wins. Without the turns the first goal that finds a lot would take
// every step (homes, then streets), and the parks and the shops would never
// get one.
const TURNS = [blossomHomes, blossomStreet, blossomShops, blossomTrees, blossomParks, blossomServices];

function blossomTurn(ctx) {
  const turn = TURNS[(ctx.state.step || 1) % TURNS.length];
  return turn(ctx);
}

// The order she tries them: the landmark's saved money first (it keeps the
// bank for the monument and builds it the moment the money is there), then
// the goal whose turn it is, then what a lot needs to grow (the utilities,
// a new street when no ready lot is left), the trees and the plaza, the
// shops, the fire and police cover, the parks and the promenade, the word
// that she is saving, and, past 300 residents, the industry at the edge.
export const beautyGoals = [
  landmarkFirst, blossomTurn, blossomUtilities, blossomHomes, blossomStreet,
  blossomShops, blossomTrees, blossomServices, blossomParks, blossomLandmark,
  blossomIndustry, blossomNoCoal,
];
