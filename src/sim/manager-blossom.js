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
// more while HOMES_WAITING empty home lots are waiting to grow: a street of
// bare lots is not a pretty sight, and the other goals get their turn.
function blossomHomes(ctx) {
  if (emptyLots(ctx, ZONE_IDS.residential) >= HOMES_WAITING) return null;
  const tiles = readyTiles(ctx, nearHomes(homeLots(ctx))).slice(0, HOMES_TILES);
  const n = zoneTiles(ctx, tiles, ZONE_IDS.residential);
  if (!n) return null;
  return say(ctx, 'zone', `zoned ${plural(n, 'home lot')} by the old ones.`, { x: tiles[0][0], y: tiles[0][1], count: n });
}

// The zoned lots of a zone with nothing built on them yet.
function emptyLots(ctx, zone) {
  const c = ctx.city;
  let n = 0;
  for (let i = 0; i < MAP_W * MAP_H; i++) if (c.zone[i] === zone && !c.footprint[i]) n++;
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
  const near = at || homeCentre(homeLots(ctx));
  if (at ? !c.powerCover[idx(at[0], at[1])] : c.power.supply - c.power.demand < POWER_SPARE) {
    const site = placeAt(ctx, 'wind', turbineSites(ctx, near));
    if (site) return say(ctx, 'place', 'raised a wind turbine. Light without smoke.', { x: site[0], y: site[1] });
    if (at) { giveUpEnd(ctx); return null; }
  }
  const dry = at ? !c.waterLive[idx(at[0], at[1])] : c.waterSupply.supply - c.waterSupply.demand < WATER_SPARE;
  if (dry) {
    // The street's end gets a pipe first (under the road): a tower beside the
    // pipe then floods the whole street, and the end with it.
    if (at && !c.water[idx(at[0], at[1])]) {
      const n = pipeAlong(ctx, at[0], at[1], at[0], at[1]);
      if (n) return say(ctx, 'pipe', `laid ${plural(n, 'pipe tile')} along the new street.`, { x: at[0], y: at[1], count: n });
      giveUpEnd(ctx);
      return null;
    }
    const change = waterTower(ctx, near);
    if (change) return change;
    if (at) giveUpEnd(ctx);
  }
  return null;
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

// A water tower inside the power cover, near (x, y) first, with a pipe beside
// its lot: one that touches a live pipe is built at once, otherwise a pipe is
// laid from the live network toward the tile beside the best site (a tower
// pumps only through a pipe next to it, and only with power of its own).
function waterTower(ctx, near) {
  const c = ctx.city, spec = BUILDINGS.watertower, sites = [];
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      if (!siteFree(ctx, x, y, spec.w, spec.h) || !c.powerCover[idx(x, y)]) continue;
      const pipe = nearestLivePipe(ctx, x, y);
      if (!pipe) continue;
      const d = Math.abs(x - near[0]) + Math.abs(y - near[1]);
      // A site that touches a pipe already is built at once; the others need
      // a pipe laid to them first.
      sites.push([x, y, (touchesPipe(ctx, x, y) ? 0 : 100) + (d <= 4 ? 0 : 1000) + d]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  for (const [x, y] of sites.slice(0, 8)) {
    if (touchesPipe(ctx, x, y)) {
      const at = placeAt(ctx, 'watertower', [[x, y]]);
      if (at) return say(ctx, 'place', 'built a water tower. Clear water for every garden.', { x, y });
      return null;
    }
    const beside = freeNeighbour(ctx, x, y);
    if (!beside) continue;
    const n = pipeAlong(ctx, x, y, beside[0], beside[1]);
    if (!n || !c.water[idx(beside[0], beside[1])]) continue;
    return say(ctx, 'pipe', `laid ${plural(n, 'pipe tile')} toward a new water tower.`, { x: beside[0], y: beside[1], count: n });
  }
  return null;
}

function touchesPipe(ctx, x, y) {
  const c = ctx.city;
  for (const [dx, dy] of ORTHO) {
    if (inMap(x + dx, y + dy) && c.water[idx(x + dx, y + dy)]) return true;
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
  const step = Math.min(STREET_RUN, Math.max(1, STREET_LONG - street.length));
  const to = [from[0] + street.dir[0] * step, from[1] + street.dir[1] * step];
  const n = roadLine(ctx, from[0], from[1], to[0], to[1]);
  // Nothing could be laid (the map edge, water, the player's work): give
  // this street up; the next one starts elsewhere.
  if (!n) { delete plan.blossomStreet; plan.streetEnd = null; return null; }
  street.length += n;
  street.run = runEnd(from, to, n);
  const [ex, ey] = street.run;
  if (street.length >= STREET_LONG || !covered(ctx, ex, ey)) {
    plan.blossomNeedsUtilities = [ex, ey];
    delete plan.blossomStreet;
  }
  return say(ctx, 'road', `laid ${plural(n, 'tile')} of a new street for the homes to come.`, { x: from[0], y: from[1], count: n });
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
  const wanted = Math.max(1, Math.ceil(c.population / PARKS_PER_RESIDENTS));
  if (count(ctx, 'park') < wanted) {
    const at = placeAt(ctx, 'park', sitesNearHomes(ctx, homes, 2, 2, 8, false, true));
    if (at) return say(ctx, 'place', 'made a park. Every window needs a green view.', { x: at[0], y: at[1] });
  }
  if (plan.blossomNoWater || count(ctx, 'promenade') >= PROMENADES_MAX) return null;
  const bank = bankTiles(ctx);
  if (!bank.length) {
    plan.blossomNoWater = true;
    return say(ctx, 'skip', 'no water near the town: no promenade today.');
  }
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

// The order she tries them: the landmark's saved money first (it keeps the
// bank for the monument and builds it the moment the money is there), then
// the homes; what a lot needs to grow (the utilities, a new street when no
// ready lot is left); the trees and the plaza; the fire and police cover; the
// parks and the promenade; the word that she is saving; the shops; and, past
// 300 residents, the industry at the edge.
export const beautyGoals = [
  landmarkFirst, blossomHomes, blossomUtilities, blossomStreet, blossomTrees,
  blossomServices, blossomParks, blossomLandmark, blossomShops, blossomIndustry, blossomNoCoal,
];
