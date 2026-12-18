// Blossom, the showman (style `beauty`). The plan: a list of goals in the order
// she tries them; a goal returns the change it made, or null when it can do
// nothing now (docs/managers-sim.md, "Adding a manager").
//
// Beauty and fun first, but a city that works. She builds with the shared block
// planner (docs/managers-blocks.md), the way a showman's gardener would:
//   * homes among green: most blocks hold homes, and every block has a green
//     heart: a park in every second block (beside it when the heart is taken),
//     a pair of trees in the others; the lots of a block that cannot be zoned
//     (a pipe, a street that could not be laid) get trees once it is zoned;
//   * jobs too: a block of shops and industry for every two blocks of homes
//     while the jobs are fewer than the workforce. Industry stands only in
//     blocks at least INDUSTRY_DIST from the centre, shops near the homes;
//   * a fire station, then a police station, then a school, each while fewer
//     than half the residents are served;
//   * the first landmark that unlocks, on the waterfront or on the finest
//     ground (the terrain has no elevation, so the land value decides), and
//     the money kept for it until it stands;
//   * a promenade on the bank when the city reaches the river;
//   * a wind turbine or a water tower when the city runs short. Never coal,
//     and never a bulldozer: no goal of hers calls bulldozeRect, so no park
//     and no tree is ever removed.
import { MAP_W, MAP_H, BUILDINGS, ZONE, LANDMARKS, ROAD_COST } from './core.js';
import { lockedReason, shoreProblem, ZONE_IDS } from './city.js';
import {
  say, free, lotReady, zoneTiles, siteFree, placeAt, nearestLivePipe, pipeAlong, inMap, roadLine, runEnd,
} from './managers-kit.js';
import {
  BLOCK_DEPTH, cx, cy, nextBlock, blockLots, blockMid, blockDone, blockReady, blockNeeds, layBlock,
  pipeBlock, serveBlock, zoneBlock,
} from './managers-blocks.js';

const HOMES_MIX = [[ZONE_IDS.residential, 7]];                         // every lot a home
const SHOPS_MIX = [[ZONE_IDS.commercial, 7]];                          // every lot a shop
const JOBS_MIX = [[ZONE_IDS.industrial, 4], [ZONE_IDS.commercial, 3]]; // 8 industry, 6 shops
const JOBS_PER_RESIDENT = 0.6;       // the workforce, as the game counts it
const HOMES_PER_JOBS_BLOCK = 2;      // a jobs block for every two homes blocks
const INDUSTRY_DIST = 9;             // industry only in blocks this far from the centre (pollution reaches 8 tiles)
const INDUSTRY_REACH = 18;           // ... where she looks for one, further out each try
const INDUSTRY_MIN = 10;             // the town aims at this many industrial buildings
const BLOCK_LEN = 8;                 // a block holds 2 x (BLOCK_LEN - 1) lots
const LOTS_PER_STEP = 5;             // lots zoned per step
const TREES_PER_STEP = 6;            // trees planted per step at most
const TREES_PER_HOME = 1;            // ... until the town has this many per home (the hearts add more)
const TREES_NEAR = 5;                // ... within this many tiles of a home
const SERVICE_SHARE = 0.5;           // a station while fewer than half the residents are served
const SERVICE_MAX = 2;               // stations of one kind at most
const PROMENADES_PER_STEP = 3;       // promenade tiles laid per step
const PROMENADES_MAX = 16;           // how long the waterfront walk may grow
const RIVER_REACH = 3;               // the city reaches the river when a street or a building is this close to a bank
const RIVER_STREET = 8;              // how long the street toward the water may grow
const STREET_RUN = 4;                // road tiles of it laid per step
const POWER_SPARE = 2;               // a wind turbine below this spare power
const WATER_SPARE = 4;               // a water tower below this spare water
const NO_WATER_AFTER_BLOCKS = 6;     // she gives up the promenade once this many blocks were planned
const STUCK_STEPS = 3;               // steps a block may stay unready before she gives it up
const TURBINE_NEAR = 8;              // ... a block's turbine stands within this many tiles of its middle

const idx = (x, y) => y * MAP_W + x;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const ORTHO = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const count = (ctx, type) => ctx.city.buildings.filter((b) => b.type === type && !b.abandoned).length;
const monthOf = (c) => (c.year - 1) * 12 + c.month;
const blockKey = (b) => `${b.axis}:${b.x},${b.y}`;
const fromCentre = (x, y) => Math.hypot(x - cx(), y - cy());

// The homes that stand: residential buildings, not abandoned.
function homeBuildings(ctx) {
  return ctx.city.buildings.filter((b) => !b.abandoned && BUILDINGS[b.type]?.zone === ZONE.RESIDENTIAL);
}

// The middle of the homes (where a service, a turbine or a tower for them
// should stand).
function homeCentre(homes) {
  let sx = 0, sy = 0;
  for (const b of homes) { sx += b.x; sy += b.y; }
  return homes.length ? [Math.round(sx / homes.length), Math.round(sy / homes.length)] : [cx(), cy()];
}

// Is every tile of a w x h footprint inside the power cover (and, when the
// building needs water, the live water)? A landmark or a station in the dark
// is abandoned within the month.
function served(ctx, x, y, w, h, needWater) {
  const c = ctx.city;
  for (let ty = y; ty < y + h; ty++) {
    for (let tx = x; tx < x + w; tx++) {
      if (!c.powerCover[idx(tx, ty)]) return false;
      if (needWater && !c.waterLive[idx(tx, ty)]) return false;
    }
  }
  return true;
}

// Does a w x h footprint at (x, y) touch water along a side or at a corner?
function onWaterfront(c, x, y, w, h) {
  for (let ty = y - 1; ty <= y + h; ty++) {
    for (let tx = x - 1; tx <= x + w; tx++) {
      if (!inMap(tx, ty)) continue;
      const inside = tx >= x && tx < x + w && ty >= y && ty < y + h;
      if (!inside && c.terrain[idx(tx, ty)] === 'water') return true;
    }
  }
  return false;
}

// The first landmark in unlock order that is unlocked and not standing, or null.
function wantedLandmark(ctx) {
  for (const type of LANDMARKS) {
    if (lockedReason(ctx.city, type) === null) return type;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Goal 1: the landmark. The first landmark that is unlocked is built the
// moment the money is there, on the waterfront or on the finest ground; until
// then no goal of hers may take the funds below its cost (ctx.afford is
// narrowed for the rest of the step). A power or water shortage drops that
// reserve: a blackout outranks a monument.
function blossomLandmark(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  const type = wantedLandmark(ctx);
  plan.blossomLandmark = type;
  if (!type) return null;
  const spec = BUILDINGS[type];
  const sites = landmarkSites(ctx, spec);
  if (sites.length) {
    const at = placeAt(ctx, type, sites);
    if (at) {
      plan.blossomLandmark = null;
      return say(ctx, 'place', `built the ${spec.name}. The city has a jewel at last.`, { x: at[0], y: at[1] });
    }
    // The money is not there yet: the rest of this step keeps the cost in
    // the bank, so what is saved only grows.
    if (!ctx.emergency) ctx.afford = (amount) => c.funds - amount >= spec.cost;
  }
  return null;
}

// Free sites for the landmark that a powered city can enjoy: the waterfront
// first, then the finest ground (the terrain has no elevation, so the land
// value decides: parks, water and no industry nearby), then the nearest to
// the homes.
function landmarkSites(ctx, spec) {
  const c = ctx.city, homes = homeCentre(homeBuildings(ctx)), out = [];
  for (let y = 1; y < MAP_H - spec.h; y++) {
    for (let x = 1; x < MAP_W - spec.w; x++) {
      if (!siteFree(ctx, x, y, spec.w, spec.h) || !served(ctx, x, y, spec.w, spec.h, false)) continue;
      let lv = 0;
      for (let ty = y; ty < y + spec.h; ty++) for (let tx = x; tx < x + spec.w; tx++) lv += c.landValue[idx(tx, ty)];
      lv /= spec.w * spec.h;
      const d = Math.hypot(x - homes[0], y - homes[1]);
      out.push([x, y, (onWaterfront(c, x, y, spec.w, spec.h) ? 0 : 1000) - lv + d * 0.1]);
    }
  }
  out.sort((a, b) => a[2] - b[2]);
  return out.map(([x, y]) => [x, y]);
}

// ---------------------------------------------------------------------------
// Goal 2: the city itself, block by block (the shared planner). The wrapper
// adds what is hers: what the next block holds and where, the green heart of
// every block, the trees on the lots that cannot be zoned, and her voice on
// the planner's lines.
// Is the block finished? The planner's own test, with one guard: a block
// that still lacks power or water for its lots is not done while its
// turbine or tower can still be built (blockDone lets a lot that is not
// ready go once the block has both; a block that has neither keeps its
// lots, and they get their utility on a later step).
function finished(ctx) {
  const b = ctx.state.plan.block;
  if (!b) return true;
  if (!blockDone(ctx)) return false;
  if (b.unservable || b.next < b.streets.length) return true;
  // A block with lots still to zone is not done while it lacks power or
  // water (with a unit to spare for each lot: lotReady refuses a lot when
  // the spare is spent, and the trees would take the lot).
  return blockNeeds(ctx) === null || !blockLots(b).some(([x, y]) => free(ctx, x, y));
}

function blossomDevelop(ctx) {
  const plan = ctx.state.plan;
  // A step without the price of a street is a step that would only mark a
  // block as unbuildable (the planner gives a street it cannot pay for up):
  // she waits for the money instead.
  if (!ctx.afford(ROAD_COST * 4)) return null;
  const b = plan.block;
  if (finished(ctx)) {
    // A finished block gets its green before the next one is planned.
    if (b && plan.blossomGreened !== blockKey(b)) {
      const ch = greenBlock(ctx, b);
      if (ch) return ch;
      plan.blossomGreened = blockKey(b);
    }
    return planBlock(ctx);
  }
  // The green heart of the block, before its lots are zoned: a park in every
  // second block, a pair of trees in a block of homes.
  if (b.next >= b.streets.length && !b.heart) {
    const ch = heartOfBlock(ctx, b);
    if (ch) return ch;
    b.heart = true;
  }
  // The block's turbine on free land near it, inside the power cover (see
  // blockTurbine), when the city's spare power is short.
  if (b.next >= b.streets.length && blockNeeds(ctx) === 'power') {
    const ch = blockTurbine(ctx, b);
    if (ch) return ch;
  }
  // The block's water tower, on an unserved tile beside a dead pipe of its
  // streets (see blockTower), before the planner would place it beside any
  // pipe.
  if (b.next >= b.streets.length && !b.tower && blockNeeds(ctx) === 'water') {
    const ch = blockTower(ctx, b);
    if (ch) return ch;
  }
  const ch = revoice(ctx, carryBlock(ctx));
  // A block the planner cannot finish and cannot give up (a street it could
  // not lay leaves lots with no road beside them: ready for nothing, done
  // never) is given up here: its lots get their trees (greenBlock) and the
  // next block is planned elsewhere.
  if (!ch && b.next >= b.streets.length && !blockReady(ctx)) {
    b.stuck = (b.stuck || 0) + 1;
    if (b.stuck >= STUCK_STEPS) b.unservable = true;
    return null;
  }
  // The planner's queue has passed the lots it could not zone when it reached
  // them (a tree stood there, the water was not live yet); the lots that are
  // free and ready now are zoned here, in the block's own mix.
  if (!ch && b.next >= b.streets.length) {
    const lots = blockLots(b).filter(([x, y]) => free(ctx, x, y) && lotReady(ctx, x, y));
    if (lots.length) return revoice(ctx, zoneTilesChange(ctx, lots, blockMix(ctx)));
  }
  return ch;
}

// One step of the block, in the planner's own order (developBlock): a
// street, then the power, the pipes, the water, then the lots. Written out
// here so that the block is carried on while it still needs its water or
// power, where the planner's blockDone would start the next block.
function carryBlock(ctx) {
  const b = ctx.state.plan.block;
  let ch = layBlock(ctx);
  if (ch && ch.kind !== 'wait') return ch;
  if (b.next < b.streets.length) return ch;
  if (blockNeeds(ctx) === 'power') {
    ch = serveBlock(ctx, 'power');
    if (ch) return ch;
  }
  ch = pipeBlock(ctx);
  if (ch) return ch;
  if (blockNeeds(ctx) === 'water') {
    ch = serveBlock(ctx, 'water');
    if (ch) return ch;
  }
  if (!blockReady(ctx)) return null;
  return zoneBlock(ctx, blockMix(ctx), { perStep: LOTS_PER_STEP });
}

// Zone the lots, each with the kind the block's mix gives it in turn (the
// mix is a list of [zone, count]: the kinds follow round-robin as in the
// planner). One change for the step.
function zoneTilesChange(ctx, lots, mix) {
  const kinds = [];
  for (const [z, n] of mix) for (let k = 0; k < n; k++) kinds.push(z);
  const counted = {};
  let done = 0, first = null;
  for (let k = 0; k < lots.length && done < LOTS_PER_STEP; k++) {
    const [x, y] = lots[k];
    const z = kinds[(ctx.state.plan.block.zoned + k) % kinds.length];
    if (!zoneTiles(ctx, [[x, y]], z)) continue;
    counted[z] = (counted[z] || 0) + 1;
    done++;
    if (!first) first = [x, y];
  }
  if (!done) return null;
  return { kind: 'zone', x: first[0], y: first[1], count: done, zones: counted };
}

// Does a block join the city's streets: one of its street tiles is a road
// already, or touches a road tile outside the block (its pipes can then be
// laid along the roads to the live network)?
function blockJoins(ctx, b) {
  const c = ctx.city;
  const own = new Set();
  for (const [x0, y0, x1, y1] of b.streets) {
    const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
    for (let x = x0, y = y0; ; x += dx, y += dy) { own.add(idx(x, y)); if (x === x1 && y === y1) break; }
  }
  for (const [x0, y0, x1, y1] of b.streets) {
    const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
    for (let x = x0, y = y0; ; x += dx, y += dy) {
      if (c.road[idx(x, y)]) return true;
      for (const [ox, oy] of ORTHO) {
        const nx = x + ox, ny = y + oy;
        if (inMap(nx, ny) && !own.has(idx(nx, ny)) && c.road[idx(nx, ny)]) return true;
      }
      if (x === x1 && y === y1) break;
    }
  }
  return false;
}

// What the next block holds: a jobs block for every two homes blocks while
// the jobs are fewer than the workforce, else homes. The first block is one
// of shops beside the village (the starter town has work for nobody).
function chooseKind(ctx) {
  const plan = ctx.state.plan, c = ctx.city;
  plan.blossomBlocks = (plan.blossomBlocks || 0) + 1;
  const sinceJobs = plan.blossomHomesSinceJobs ?? HOMES_PER_JOBS_BLOCK;
  const short = c.jobs < c.population * JOBS_PER_RESIDENT;
  if (short && sinceJobs >= HOMES_PER_JOBS_BLOCK) {
    plan.blossomKind = 'jobs';
    plan.blossomHomesSinceJobs = 0;
  } else {
    plan.blossomKind = 'homes';
    plan.blossomHomesSinceJobs = sinceJobs + 1;
  }
}

// The industrial buildings that stand.
function countIndustry(ctx) {
  return ctx.city.buildings.filter((b) => !b.abandoned && BUILDINGS[b.type]?.zone === ZONE.INDUSTRIAL).length;
}

// Is the block being planned one of shops and industry (far enough from the
// centre for the industry)?
function industryBlock(ctx) {
  const plan = ctx.state.plan, b = plan.block;
  if (!b || plan.blossomKind !== 'jobs') return false;
  const mid = blockMid(b);
  return fromCentre(mid[0], mid[1]) >= INDUSTRY_DIST;
}

// Plan the next block with the planner's own search: homes and shops near
// the homes; industry in a block at least INDUSTRY_DIST from the centre
// (the planner's minDist), toward the edge the city is growing to. The
// jobs blocks alternate: one of shops beside the homes, then one of shops
// and industry at the edge (chooseKind remembers which comes next), so the
// homes keep their shops near and the industry stays far from them.
function planBlock(ctx) {
  const plan = ctx.state.plan;
  chooseKind(ctx);
  const near = homeCentre(homeBuildings(ctx));
  const a = (plan.blossomBlocks * 2.4) % (Math.PI * 2);
  const edge = [cx() + Math.cos(a) * INDUSTRY_REACH, cy() + Math.sin(a) * INDUSTRY_REACH];
  // The jobs block is the industry one when the last one was shops beside
  // the homes, and always while the town has fewer industry buildings than
  // INDUSTRY_MIN (the shops it already has serve the homes).
  const far = plan.blossomKind === 'jobs' && (plan.blossomJobsShort || countIndustry(ctx) < INDUSTRY_MIN);
  let b = far ? nextBlock(ctx, { len: BLOCK_LEN, prefer: edge, minDist: INDUSTRY_DIST - 1 }) : null;
  // The industry block must join the town's streets (its pipes are laid
  // along them): a block at the edge that touches no road yet would never
  // get its water. Until the town has grown that far, the jobs block is one
  // of shops beside the homes.
  if (b && !blockJoins(ctx, b)) b = null;
  if (!b) b = nextBlock(ctx, { len: BLOCK_LEN, prefer: near });
  if (!b) return null;
  plan.block = { axis: b.axis, x: b.x, y: b.y, len: b.len, streets: b.streets, next: 0, zoned: 0 };
  plan.blossomGreened = null;
  const mid = blockMid(b);
  // Remembered until the next jobs block: whether that one could hold
  // industry; the next jobs block is then one of shops beside the homes,
  // and the one after it the industry at the edge, in turn.
  if (plan.blossomKind === 'jobs') plan.blossomJobsShort = fromCentre(mid[0], mid[1]) < INDUSTRY_DIST;
  return say(ctx, 'wait', plan.blossomKind === 'jobs'
    ? (plan.blossomJobsShort ? 'planned a new block of shops beside the homes.' : 'planned a new block of work at the edge of town, the industry far from the homes.')
    : 'planned a new block of homes among the green.', {});
}

// The mix of the block being zoned: homes; shops near the homes; shops and
// industry when the block lies far enough from the centre for the industry.
// (The planner asks for the mix with the city; hers also reads the plan, so
// the goal passes a closure.)
function blockMix(ctx) {
  if (ctx.state.plan.blossomKind !== 'jobs') return HOMES_MIX;
  return industryBlock(ctx) ? JOBS_MIX : SHOPS_MIX;
}

// The green heart of a block, on its middle lots before they are zoned (the
// planner then zones around it): a 2 x 2 park in every second block that is
// not one of industry; a plaza and a pair of trees in a block of homes
// without a park; a pair of trees in a block of shops.
function heartOfBlock(ctx, b) {
  const plan = ctx.state.plan;
  b.heart = true;
  const middle = Math.floor(b.len / 2);
  const lot = (k, d) => (b.axis === 'x' ? [b.x + k, b.y + d] : [b.x + d, b.y + k]);
  if (plan.blossomBlocks % 2 === 0 && !industryBlock(ctx)) {
    const at = placeAt(ctx, 'park', [middle, middle - 1, middle + 1, middle - 2].map((k) => lot(k, 1)));
    if (!at) return null; // a park beside the block, once it is zoned (greenBlock)
    b.park = true;
    return say(ctx, 'place', 'made a park in the heart of the new block. Every window needs a green view.', { x: at[0], y: at[1] });
  }
  const spots = plan.blossomKind === 'homes'
    ? [[middle, 1, 'plaza'], [middle, 2, 'tree'], [middle - 1, 1, 'tree']]
    : [[middle, 1, 'tree'], [middle, 2, 'tree']];
  for (const [k, d, type] of spots) {
    const at = placeAt(ctx, type, [lot(k, d)]);
    if (!at) continue;
    if (type === 'plaza') return say(ctx, 'place', 'laid a little plaza in the heart of the new block, where the neighbours meet.', { x: at[0], y: at[1] });
    return say(ctx, 'place', 'planted 2 trees in the heart of the new block. They will be lovely in spring.', { x: at[0], y: at[1], count: 2 });
  }
  return null;
}

// The block's wind turbine: on free land within TURBINE_NEAR tiles of the
// block's middle, inside the power cover (so the block lies within reach of
// the new cover), not on a street still to be laid nor on a lot still to be
// zoned, nearest the middle first. Returns the change, or null when the
// block has no such site (the planner then tries its own).
function blockTurbine(ctx, b) {
  const c = ctx.city, mid = blockMid(b), spec = BUILDINGS.wind;
  let best = null, bestD = Infinity;
  for (let ty = Math.max(1, mid[1] - TURBINE_NEAR); ty <= Math.min(MAP_H - 2, mid[1] + TURBINE_NEAR); ty++) {
    for (let tx = Math.max(1, mid[0] - TURBINE_NEAR); tx <= Math.min(MAP_W - 2, mid[0] + TURBINE_NEAR); tx++) {
      if (!siteFree(ctx, tx, ty, spec.w, spec.h) || !c.powerCover[idx(tx, ty)]) continue;
      if (!clearOfBlock(ctx, b, tx, ty)) continue;
      const d = Math.abs(tx - mid[0]) + Math.abs(ty - mid[1]);
      if (d < bestD) { bestD = d; best = [tx, ty]; }
    }
  }
  if (!best) return null;
  const at = placeAt(ctx, 'wind', [best]);
  if (!at) return null;
  return say(ctx, 'place', 'raised a wind turbine for the new block. Light without smoke.', { x: at[0], y: at[1] });
}

// Is (x, y) land the block does not need: not on a street still to be laid
// and not on a lot still free to be zoned?
function clearOfBlock(ctx, b, x, y) {
  for (const [x0, y0, x1, y1] of b.streets.slice(b.next)) {
    if (y0 === y1 && y === y0 && x >= Math.min(x0, x1) && x <= Math.max(x0, x1)) return false;
    if (x0 === x1 && x === x0 && y >= Math.min(y0, y1) && y <= Math.max(y0, y1)) return false;
  }
  return !blockLots(b).some(([lx, ly]) => lx === x && ly === y && free(ctx, lx, ly));
}

// The block's water tower, inside the power cover, on free land beside a
// pipe of the block's streets, nearest the block's middle. A tower pumps
// only through the pipes beside it, and the water flood (floodWater in
// city.js) is seeded from the tower's own tiles only when they are not
// served already, so a tower on an unserved tile beside a dead pipe is
// best (its flood then reaches the block's pipes), one beside a live pipe
// next (the flood walks on through it), and any tile beside a pipe last
// (its supply still counts for the city). Returns the change, or null when
// the block has no such site (the planner then places its own tower).
function blockTower(ctx, b) {
  const c = ctx.city, mid = blockMid(b);
  let best = null, bestD = Infinity;
  // Best first: an unserved tile beside a dead pipe (the tower's own flood
  // then reaches the block's pipes whatever the network behind them), then
  // an unserved tile beside a live pipe, then any free tile beside a pipe
  // (its supply still counts for the city when its flood adds nothing).
  let bestRank = Infinity;
  for (const [x, y] of streetTiles(b)) {
    const i = idx(x, y);
    if (!c.water[i]) continue;
    for (const [dx, dy] of ORTHO) {
      const px = x + dx, py = y + dy;
      if (!siteFree(ctx, px, py, 1, 1) || !c.powerCover[idx(px, py)]) continue;
      // Not on a street still to be laid or a lot still to be zoned.
      if (!clearOfBlock(ctx, b, px, py)) continue;
      const rank = (c.waterLive[i] ? 1 : 0) + (c.waterLive[idx(px, py)] ? 2 : 0);
      const d = Math.abs(px - mid[0]) + Math.abs(py - mid[1]);
      if (rank < bestRank || (rank === bestRank && d < bestD)) { bestRank = rank; bestD = d; best = [px, py]; }
    }
  }
  if (!best) return null;
  const at = placeAt(ctx, 'watertower', [best]);
  if (!at) return null;
  b.tower = true;
  return say(ctx, 'place', 'built a water tower for the new block. Clear water for every garden.', { x: at[0], y: at[1] });
}

// The tiles of the block's streets.
function streetTiles(b) {
  const out = [];
  for (const [x0, y0, x1, y1] of b.streets) {
    const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
    for (let x = x0, y = y0; ; x += dx, y += dy) {
      out.push([x, y]);
      if (x === x1 && y === y1) break;
    }
  }
  return out;
}

// The green of a finished block: trees on every lot that could not be zoned
// (a pipe, a street that could not be laid; the player's tile is not hers to
// plant), then a park beside every second block whose heart was taken, and a
// little plaza beside a finished block while the town has none.
function greenBlock(ctx, b) {
  const plan = ctx.state.plan;
  let n = 0, first = null;
  for (const [x, y] of blockLots(b)) {
    if (n >= TREES_PER_STEP) break;
    const at = placeAt(ctx, 'tree', [[x, y]]);
    if (!at) continue;
    if (!first) first = at;
    n++;
  }
  if (n) return say(ctx, 'place', `planted ${plural(n, 'tree')} on the lots that could not be zoned. Nothing stays bare.`, { x: first[0], y: first[1], count: n });
  if (!b.park && plan.blossomBlocks % 2 === 0 && !industryBlock(ctx)) {
    const at = placeAt(ctx, 'park', sitesBesideBlock(ctx, b, 2, 2));
    if (at) return say(ctx, 'place', 'made a park beside the new block. Every window needs a green view.', { x: at[0], y: at[1] });
  }
  if (!count(ctx, 'plaza')) {
    const at = placeAt(ctx, 'plaza', sitesBesideBlock(ctx, b, 1, 1));
    if (at) return say(ctx, 'place', 'laid a little plaza where the neighbours meet.', { x: at[0], y: at[1] });
  }
  return null;
}

// The rectangle of the block being laid (its streets and lots), widened by
// the planner's reach for a site, or null when no block is in hand.
function planBlockRect(ctx) {
  const b = ctx.state.plan.block;
  return b && !finished(ctx) ? blockRect(b) : null;
}

// The rectangle of a block's streets: [x0, y0, x1, y1].
function blockRect(b) {
  return b.axis === 'x'
    ? [b.x, b.y, b.x + b.len - 1, b.y + BLOCK_DEPTH + 1]
    : [b.x, b.y, b.x + BLOCK_DEPTH + 1, b.y + b.len - 1];
}

// Free w x h sites in or beside the block (within `pad` tiles of its
// streets), nearest the block's middle first.
function sitesBesideBlock(ctx, b, w, h, pad = 2) {
  const [x0, y0, x1, y1] = blockRect(b);
  const mid = blockMid(b);
  const out = [];
  for (let y = y0 - pad; y <= y1 + pad; y++) {
    for (let x = x0 - pad; x <= x1 + pad; x++) {
      if (!siteFree(ctx, x, y, w, h)) continue;
      const gapX = Math.max(x0 - (x + w - 1), x - x1, 0);
      const gapY = Math.max(y0 - (y + h - 1), y - y1, 0);
      if (gapX > pad || gapY > pad) continue;
      out.push([x, y, Math.hypot(x + (w - 1) / 2 - mid[0], y + (h - 1) / 2 - mid[1])]);
    }
  }
  out.sort((a, p) => a[2] - p[2]);
  return out.map(([x, y]) => [x, y]);
}

// The planner's lines in her voice (the change is the planner's; only the
// words change).
function revoice(ctx, ch) {
  if (!ch) return null;
  const n = ch.count || 0;
  let text = null;
  if (ch.kind === 'road') text = `laid ${plural(n, 'tile')} of a new street.`;
  else if (ch.kind === 'pipe') text = `laid ${plural(n, 'pipe')} under the new streets.`;
  else if (ch.kind === 'place' && /wind turbine/.test(ch.text)) text = 'raised a wind turbine for the new block. Light without smoke.';
  else if (ch.kind === 'place' && /water tower/.test(ch.text)) text = 'built a water tower for the new block. Clear water for every garden.';
  else if (ch.kind === 'zone' && ch.zones) {
    const words = { [ZONE_IDS.residential]: 'home lot', [ZONE_IDS.commercial]: 'shop lot', [ZONE_IDS.industrial]: 'industrial lot' };
    const parts = Object.entries(ch.zones).map(([z, k]) => plural(k, words[z]));
    const homes = Object.keys(ch.zones).every((z) => Number(z) === ZONE_IDS.residential);
    text = `zoned ${parts.join(', ')} of the new block.${homes ? ' Homes among the green.' : ' Work for the neighbourhood.'}`;
  }
  if (text) ch.text = `${ctx.who}: ${text}`;
  return ch;
}

// ---------------------------------------------------------------------------
// Goal 3: power and water for the whole city when it runs short (the planner
// brings a block its own; this is for the homes that grow between blocks).
// A wind turbine near the homes, a water tower beside a live pipe.
function blossomUtilities(ctx) {
  const c = ctx.city;
  const near = homeCentre(homeBuildings(ctx));
  if (c.power.supply - c.power.demand < POWER_SPARE) {
    const at = placeAt(ctx, 'wind', turbineSites(ctx, near));
    if (at) return say(ctx, 'place', 'raised a wind turbine. Light without smoke.', { x: at[0], y: at[1] });
  }
  if (c.waterSupply.supply - c.waterSupply.demand < WATER_SPARE) {
    const change = waterTower(ctx, near);
    if (change) return change;
  }
  return null;
}

// Free sites for a wind turbine, nearest (x, y) first.
function turbineSites(ctx, near) {
  const spec = BUILDINGS.wind, sites = [];
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      if (!siteFree(ctx, x, y, spec.w, spec.h)) continue;
      sites.push([x, y, Math.abs(x - near[0]) + Math.abs(y - near[1])]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  return sites.map(([x, y]) => [x, y]);
}

// A water tower inside the power cover beside a pipe, nearest (x, y) first:
// a tower pumps only through a pipe next to it, and only with power of its
// own. A site that touches a pipe (live or dead) is built at once;
// otherwise a pipe is laid from the live network to the tile beside the
// best site, and the tower follows on a later step.
function waterTower(ctx, near) {
  const c = ctx.city, spec = BUILDINGS.watertower, sites = [];
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      if (!siteFree(ctx, x, y, spec.w, spec.h) || !c.powerCover[idx(x, y)]) continue;
      if (!nearestLivePipe(ctx, x, y)) continue;
      const d = Math.abs(x - near[0]) + Math.abs(y - near[1]);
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
    // The pipe must reach the tile beside the tower's lot; one that stopped
    // short (the player's work in the way) is no use: try another site.
    if (!n || !c.water[idx(beside[0], beside[1])]) continue;
    return say(ctx, 'pipe', `laid ${plural(n, 'pipe tile')} toward a new water tower.`, { x: beside[0], y: beside[1], count: n });
  }
  return null;
}

// Does a pipe (live or dead) touch the lot at (x, y)?
function touchesPipe(ctx, x, y) {
  for (const [dx, dy] of ORTHO) {
    if (!inMap(x + dx, y + dy)) continue;
    if (ctx.city.water[idx(x + dx, y + dy)]) return true;
  }
  return false;
}

function freeNeighbour(ctx, x, y) {
  for (const [dx, dy] of ORTHO) {
    if (inMap(x + dx, y + dy) && free(ctx, x + dx, y + dy)) return [x + dx, y + dy];
  }
  return null;
}

// ---------------------------------------------------------------------------
// Goal 3b: trees by the homes, several a step: free tiles within
// TREES_NEAR tiles of a home that no lot could use (no road beside them: a
// tile on a street front may still be zoned), nearest the homes first, up to
// TREES_PER_HOME per home. A tree costs $10 and pleases a whole street.
function blossomTrees(ctx) {
  const homes = homeBuildings(ctx);
  if (!homes.length) return null;
  if (count(ctx, 'tree') >= TREES_PER_HOME * homes.length) return null;
  const c = ctx.city;
  const spots = [];
  // The block being laid keeps its land free: a turbine or a tower for it
  // is placed on the free land near it, and a tree is never bulldozed.
  const open = planBlockRect(ctx);
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      if (!free(ctx, x, y) || c.terrain[idx(x, y)] === 'water') continue;
      // Not a street front: a lot could still grow there.
      if (c.road[idx(x - 1, y)] || c.road[idx(x + 1, y)] || c.road[idx(x, y - 1)] || c.road[idx(x, y + 1)]) continue;
      if (open && x >= open[0] - 3 && x <= open[2] + 3 && y >= open[1] - 3 && y <= open[3] + 3) continue;
      let d = Infinity;
      for (const b of homes) {
        const dx = Math.max(0, b.x - x, x - (b.x + b.w - 1)), dy = Math.max(0, b.y - y, y - (b.y + b.h - 1));
        d = Math.min(d, dx * dx + dy * dy);
      }
      if (d > TREES_NEAR * TREES_NEAR) continue;
      spots.push([x, y, d]);
    }
  }
  spots.sort((a, b) => a[2] - b[2]);
  let n = 0, first = null;
  for (const [x, y] of spots) {
    if (n >= TREES_PER_STEP) break;
    if (!ctx.afford(BUILDINGS.tree.cost)) break;
    const at = placeAt(ctx, 'tree', [[x, y]]);
    if (!at) continue;
    if (!first) first = at;
    n++;
  }
  if (!n) return null;
  // The tree step is taken only while trees are wanted: a tree goal that
  // finds nothing every fifth step would only delay the blocks.
  return say(ctx, 'place', `planted ${plural(n, 'tree')} by the homes. They will be lovely in spring.`, { x: first[0], y: first[1], count: n });
}

// ---------------------------------------------------------------------------
// Goal 4: fire, police and school cover, in that order: a station while fewer
// than half the residents are served, on a free site beside a street that
// has power and water (a station in the dark or the dry is abandoned), among
// the homes.
function blossomServices(ctx) {
  const c = ctx.city;
  const near = homeCentre(homeBuildings(ctx));
  for (const type of ['fire', 'police', 'school']) {
    if ((c.services?.[type] ?? 0) >= SERVICE_SHARE) continue;
    if (c.buildings.filter((b) => b.type === type && !b.abandoned).length >= SERVICE_MAX) continue;
    if (!ctx.afford(BUILDINGS[type].cost)) continue;
    const at = placeAt(ctx, type, serviceSites(ctx, type, near));
    if (!at) continue;
    return say(ctx, 'place', `built a ${BUILDINGS[type].name.toLowerCase()}. Safety first, then the flowers.`, { x: at[0], y: at[1] });
  }
  return null;
}

// Free sites for a service building beside a street, served with power and
// water, nearest (x, y) first.
function serviceSites(ctx, type, near) {
  const c = ctx.city, spec = BUILDINGS[type], sites = [];
  for (let y = 1; y < MAP_H - spec.h; y++) {
    for (let x = 1; x < MAP_W - spec.w; x++) {
      if (!siteFree(ctx, x, y, spec.w, spec.h) || !served(ctx, x, y, spec.w, spec.h, true)) continue;
      if (!roadBeside(c, x, y, spec.w, spec.h)) continue;
      sites.push([x, y, Math.hypot(x - near[0], y - near[1])]);
    }
  }
  sites.sort((a, b) => a[2] - b[2]);
  return sites.map(([x, y]) => [x, y]);
}

// Does a road touch the w x h footprint at (x, y) along a side?
function roadBeside(c, x, y, w, h) {
  for (let tx = x; tx < x + w; tx++) {
    if (c.road[idx(tx, y - 1)] || c.road[idx(tx, y + h)]) return true;
  }
  for (let ty = y; ty < y + h; ty++) {
    if (c.road[idx(x - 1, ty)] || c.road[idx(x + w, ty)]) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Goal 5: a promenade on the bank when the city reaches the river. The town
// grows as a compact ring of blocks around its centre and stops short of the
// water, so she lays a short street toward it first (plan.blossomRiver =
// { start, dir, run, length }): from the road tile nearest the water, one
// straight run of up to RIVER_STREET tiles, toward the bank nearest the
// homes. Once a street is within RIVER_REACH of a bank, promenade tiles
// are laid on the free bank tiles next to water, nearest the street first,
// a few tiles a step, up to PROMENADES_MAX.
function blossomPromenade(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  if (count(ctx, 'promenade') >= PROMENADES_MAX) return null;
  if (plan.blossomNoRiver) return null;
  const banks = bankTiles(ctx);
  if (banks.length) {
    plan.blossomRiver = null;
    banks.sort((a, b) => Math.hypot(a[0] - plan.blossomRiverAt[0], a[1] - plan.blossomRiverAt[1]) - Math.hypot(b[0] - plan.blossomRiverAt[0], b[1] - plan.blossomRiverAt[1]));
    let n = 0, first = null;
    for (const [x, y] of banks) {
      if (n >= PROMENADES_PER_STEP) break;
      const at = placeAt(ctx, 'promenade', [[x, y]]);
      if (!at) continue;
      if (!first) first = at;
      n++;
    }
    if (!n) return null;
    return say(ctx, 'place', `laid ${plural(n, 'tile')} of promenade by the water. Evening strolls for everyone.`, { x: first[0], y: first[1], count: n });
  }
  // No bank in reach of a street: the street toward the river.
  const water = nearestWater(ctx);
  if (!water || water.d > RIVER_REACH + RIVER_STREET) {
    // The town is far from the water: nothing to do until it grows.
    if (!water && (plan.blossomBlocks || 0) >= NO_WATER_AFTER_BLOCKS) {
      plan.blossomNoRiver = true;
      return say(ctx, 'skip', 'no water near the town: no promenade today.');
    }
    return null;
  }
  let street = plan.blossomRiver;
  if (!street) {
    plan.blossomRiverAt = water.at;
    street = plan.blossomRiver = { start: water.road, dir: water.dir, run: water.road, length: 0 };
  }
  if (street.length >= RIVER_STREET) return null;
  const from = street.run;
  const to = [from[0] + street.dir[0] * Math.min(STREET_RUN, RIVER_STREET - street.length), from[1] + street.dir[1] * Math.min(STREET_RUN, RIVER_STREET - street.length)];
  const n = roadLine(ctx, from[0], from[1], to[0], to[1]);
  if (!n) { plan.blossomRiver = null; plan.blossomNoRiver = true; return null; }
  street.length += n;
  street.run = runEnd(from, to, n);
  return say(ctx, 'road', `laid ${plural(n, 'tile')} of a street toward the water. A promenade is coming.`, { x: from[0], y: from[1], count: n });
}

// The bank of water nearest the town: { at: [x, y], d: the distance from the
// nearest road tile, road: that road tile, dir: the direction from it to the
// water }, or null on a map without water. Only water within RIVER_REACH +
// RIVER_STREET of a road counts (a town far from the river has no promenade
// to lay yet).
function nearestWater(ctx) {
  const c = ctx.city;
  let best = null;
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      if (c.terrain[idx(x, y)] !== 'water') continue;
      const road = nearestRoad(ctx, x, y, RIVER_REACH + RIVER_STREET);
      if (!road) continue;
      const d = Math.hypot(road[0] - x, road[1] - y);
      if (!best || d < best.d) best = { at: [x, y], d, road, dir: [Math.sign(x - road[0]), Math.sign(y - road[1])] };
    }
  }
  return best;
}

// The road tile nearest (x, y) within `within` tiles, or null.
function nearestRoad(ctx, x, y, within) {
  const c = ctx.city;
  let best = null, bestD = Infinity;
  for (let ty = Math.max(0, y - within); ty <= Math.min(MAP_H - 1, y + within); ty++) {
    for (let tx = Math.max(0, x - within); tx <= Math.min(MAP_W - 1, x + within); tx++) {
      if (!c.road[idx(tx, ty)]) continue;
      const d = Math.hypot(tx - x, ty - y);
      if (d < bestD) { bestD = d; best = [tx, ty]; }
    }
  }
  return best;
}

// Every free land tile next to water where the game's shore rule allows a
// promenade, within RIVER_REACH of a street or a building.
function bankTiles(ctx) {
  const c = ctx.city, spec = BUILDINGS.promenade, out = [];
  for (let y = 1; y < MAP_H - 1; y++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      if (!free(ctx, x, y) || shoreProblem(c, x, y, spec) !== null) continue;
      if (!reached(ctx, x, y)) continue;
      out.push([x, y]);
    }
  }
  return out;
}

// Is a street or a building within RIVER_REACH tiles of (x, y)?
function reached(ctx, x, y) {
  const c = ctx.city;
  for (let ty = Math.max(0, y - RIVER_REACH); ty <= Math.min(MAP_H - 1, y + RIVER_REACH); ty++) {
    for (let tx = Math.max(0, x - RIVER_REACH); tx <= Math.min(MAP_W - 1, x + RIVER_REACH); tx++) {
      const i = idx(tx, ty);
      if (c.road[i] || c.footprint[i]) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Goal 6: say she is saving for the landmark, at most once a month.
function blossomSaving(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  const type = plan.blossomLandmark;
  if (!type) return null;
  const month = monthOf(c);
  if (plan.blossomSaving === month) return null;
  plan.blossomSaving = month;
  const left = Math.max(0, BUILDINGS[type].cost - c.funds);
  return say(ctx, 'skip', `saving for the ${BUILDINGS[type].name}: $${Math.round(left).toLocaleString('en-US')} more.`);
}

// ---------------------------------------------------------------------------
// Goal 7: never coal. When the city is short of power and no turbine could be
// raised, she says so once a month and moves on.
function blossomNoCoal(ctx) {
  const c = ctx.city, plan = ctx.state.plan;
  if (c.power.supply >= c.power.demand) return null;
  const month = monthOf(c);
  if (plan.blossomCoal === month) return null;
  plan.blossomCoal = month;
  return say(ctx, 'skip', 'no coal plant. Never in my city.');
}

// The goals that take a turn before the blocks. The planner almost always
// has something to do (a street, a pipe, a lot), so a goal that comes after
// it would never run; every fourth step one of these is tried first instead
// (plan.blossomTurn counts the steps): the services, the city's power and
// water, the promenade.
const TURNS = [blossomServices, blossomTrees, blossomUtilities, blossomPromenade, null];

function blossomTurn(ctx) {
  const plan = ctx.state.plan;
  const turn = TURNS[(plan.blossomTurn = ((plan.blossomTurn ?? -1) + 1)) % TURNS.length];
  return turn ? turn(ctx) : null;
}

// The order she tries them: the landmark (built, or its cost kept in the
// bank), the turn of the services, the utilities and the promenade, then the
// blocks of the planner (homes and jobs, their green hearts), then the same
// goals without a turn (for the steps at which the planner can do nothing),
// the word that she is saving, and never coal.
export const beautyGoals = [
  blossomLandmark, blossomTurn, blossomDevelop, blossomServices, blossomTrees, blossomUtilities,
  blossomPromenade, blossomSaving, blossomNoCoal,
];
