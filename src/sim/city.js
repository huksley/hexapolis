// City model for Hexapolis: terrain, zoning, buildings, utilities, growth and
// budget. Pure data + functions: no DOM and no renderer imports (PLAN.md §3).
//
// Grid layout: index = y * MAP_W + x. Three grids are part of the contract:
//   terrain[]  TILE.* strings      zone[]  0 none | 1 residential | 2 commercial | 3 industrial
//   road[]     1 where a road is   water[] 1 where a water pipe is
// Extra grids maintained here (handy for overlays and the inspect tool):
//   footprint[]   building id on every tile of its footprint (0 = empty)
//   powerCover[]  1 inside the coverage radius of a power plant
//   waterCover[]  1 inside the coverage radius of a powered water tower
//   waterLive[]   1 on tiles that get water (see the water rule below)
//   landValue[]   0..100 per tile, from parks, waterfront, services, pollution
//   pollution[]   0..~20 per tile
//
// HOUSES (see "Multi-tile houses" below): a grown house may cover 1x1, 2x1
// (either way round) or 2x2 tiles. Its record has the footprint in w and h
// (x, y is the top-left tile, as for every building) and `units`, the number
// of catalog lots it covers: residents, power and water are the catalog
// values times units, so a zone holds about the same population as before.
//
// WATER RULE (keep it simple):
//   Water travels through pipes, not through air. A building is watered when
//   its footprint touches a tile in waterLive[] AND there is spare water.
//   waterLive[] is rebuilt in recompute() by flooding from each powered water
//   tower: the tower's own footprint is live, then the flood spreads through
//   orthogonally adjacent PIPE tiles (city.water), but only over tiles inside
//   the tower's coverage radius (waterCover, radius 12). Finally every road or
//   zoned tile orthogonally adjacent to a live pipe becomes live too, so a
//   house next to a pipe in the street gets water without a pipe under it.
//   Roads never carry water by themselves and neither do bare zoned tiles.
//   Water is still pooled: once demand exceeds supply the last buildings in
//   the list stay dry.
import {
  MAP_W, MAP_H, TILE, ZONE, ZONE_BUILDINGS, BUILDINGS, START_FUNDS,
  POWER_RADIUS, ERAS, UNLOCKS, LOAN_PRINCIPAL, LOAN_TOTAL, LOAN_MONTHS, LOAN_PAYMENT, makeRng, managerSpec,
} from './core.js';

const N = MAP_W * MAP_H;
const CX = MAP_W / 2;
const CY = MAP_H / 2;

export const DAYS_PER_MONTH = 30;

// Zone ids stored in city.zone (Uint8) and the names used by tools/events.
export const ZONE_IDS = Object.freeze({ none: 0, residential: 1, commercial: 2, industrial: 3 });
export const ZONE_NAMES = Object.freeze(['none', 'residential', 'commercial', 'industrial']);
const ZONE_ALIASES = { res: 1, com: 2, ind: 3, r: 1, c: 2, i: 3, homes: 1, home: 1, shops: 2, shop: 2, industry: 3 };

// Accepts a ZONE string ('residential'), an id (1..3) or a short alias.
export function zoneId(zone) {
  if (typeof zone === 'number') return zone === 1 || zone === 2 || zone === 3 ? zone : 0;
  const k = String(zone ?? '').trim().toLowerCase();
  if (k in ZONE_IDS) return ZONE_IDS[k];
  if (k in ZONE_ALIASES) return ZONE_ALIASES[k];
  return 0;
}
export function zoneName(id) { return ZONE_NAMES[id] || ZONE.NONE; }

// Tuning knobs for growth, abandonment and the economy (per month).
export const GROWTH = Object.freeze({
  BASE_CHANCE: 0.3,             // chance per zoned tile per day at demand 1, happiness 100
  MAX_NEW_PER_DAY: 20,
  MAX_UPGRADES_PER_DAY: 10,
  MIN_LAND_VALUE: [0, 0, 45, 60], // lowest land value that allows density 1..3
  UPGRADE_MIN_AGE: 12,          // days before a building may increase density
  UPGRADE_CHANCE: 0.06,         // per day when land value and footprint allow
  ABANDON_AFTER_POWER_DAYS: 30, // days without power before a building is abandoned
  ABANDON_AFTER_WATER_DAYS: 45,
  RAZE_AFTER_DAYS: 20,          // abandoned days before the ruin is demolished
});
export const WATER_PER_TOWER = 60;     // water units supplied by one water tower
export const WATER_REACH = 2;         // tiles from a live pipe that get water (both sides of a street)

// Multi-tile houses. A new house takes 1x1, 2x1 (either way round) or 2x2
// zoned tiles; which one is drawn from these shares, interpolated between
// LOW_VALUE and HIGH_VALUE land value: cheap land gives mostly 1x1 houses,
// prized land more 2x1 and 2x2 ones. (Above GROWTH.MIN_LAND_VALUE[2] empty
// lots grow apartments first, so these shares matter up to about there.) A
// footprint only fits when every one of its tiles is free, zoned residential
// and buildable, and the city has the power and water for it; the shares of
// the sizes that fit are scaled up.
// Because a bigger house fills more tiles at once, a lot grows a house less
// often, in proportion to the mean footprint (see houseLot), so a zone fills
// at the same pace as it did with 1x1 houses only.
export const HOUSE_SIZES = Object.freeze({
  LOW_VALUE: 20,
  HIGH_VALUE: 60,
  LOW: Object.freeze({ 1: 0.85, 2: 0.15, 4: 0 }),     // share by footprint area, in tiles
  HIGH: Object.freeze({ 1: 0.15, 2: 0.5, 4: 0.35 }),
});
// The shapes a house may take, as [w, h]; 2 tiles come in both orientations.
export const HOUSE_SHAPES = Object.freeze([[1, 1], [2, 1], [1, 2], [2, 2]].map((s) => Object.freeze(s)));
export const POLLUTION_RADIUS = 8;     // tiles over which pollution lowers land value
export const TAX_PER_PERSON = 2;       // $ per resident per month
export const TAX_PER_JOB = 3;          // $ per job per month
export const ROAD_UPKEEP = 0.5;        // $ per road tile per month

// Land value runs 0..100. Parks and services raise it near their footprint,
// the waterfront adds a bonus, pollution (0..~20 per tile) is multiplied by
// POLLUTION_LAND_PENALTY before it is subtracted.
export const LAND_BASE = 30;
// Waterfront: a lot that touches the water gets WATERFRONT_BONUS, land within
// WATERFRONT_REACH tiles of it gets the smaller NEAR_WATER_BONUS.
export const WATERFRONT_BONUS = 25;
export const NEAR_WATER_BONUS = 10;
const WATERFRONT_REACH = 2;
const SERVICE_LAND_BONUS = 4;
const POLLUTION_LAND_PENALTY = 3;
const PARK_BONUS = { park: 40, plaza: 20, tree: 8, promenade: 20, pier: 10 };
// A landmark lifts its surroundings like a park of the same radius would,
// but three times as strongly (a Park, the strongest park, gives up to 40).
export const LANDMARK_LAND_BONUS = 3 * PARK_BONUS.park;

// ---------------------------------------------------------------------------
// Eras
//
// A residential or commercial building earns value every day it stands
// (buildingValue) and moves up through the ERAS milestones (eraFor). The era
// only changes how a building looks; growth and density are unaffected.

// The era a building record is entitled to: the highest index whose minValue
// AND minDensity it meets. Records from older saves carry no value or era;
// those are read as 0.
export function eraFor(b) {
  const value = typeof b?.value === 'number' && Number.isFinite(b.value) ? b.value : 0;
  const density = b?.density || 0;
  let era = 0;
  for (let e = 0; e < ERAS.length; e++) {
    if (value >= ERAS[e].minValue && density >= ERAS[e].minDensity) era = e;
  }
  return era;
}

// What a live building adds to its value in one in-game day: the people it
// houses (residential) or the jobs it offers (commercial), scaled by the
// land value of its origin tile. Anything else earns nothing.
export function buildingValue(b, city) {
  if (!b || b.abandoned || !city) return 0;
  const spec = BUILDINGS[b.type];
  if (!spec || (spec.zone !== ZONE.RESIDENTIAL && spec.zone !== ZONE.COMMERCIAL)) return 0;
  const worth = weightOf(b);
  if (!worth || !inBounds(b.x, b.y) || !city.landValue) return 0;
  const lv = city.landValue[b.y * MAP_W + b.x];
  return worth * (Number.isFinite(lv) && lv > 0 ? lv : 0) / 100;
}

// '1890', '1922', ... for the info panel and the HUD; '1890' for bad input
// (anything that is not an era index 0..ERAS.length-1).
export function eraLabel(era) {
  const e = Number(era);
  return ERAS[Number.isInteger(e) && e >= 0 && e < ERAS.length ? e : 0].label;
}

// ---------------------------------------------------------------------------
// Landmark unlocks
//
// A landmark can be built once the city meets every condition of its UNLOCKS
// entry (population, jobs and the number of landmarks already standing) and
// no landmark of that type exists yet. The conditions are checked against
// city.population / city.jobs / city.landmarks, which recompute() refreshes.

export function landmarkUnlocked(city, type) {
  return lockedReason(city, type) === null;
}

// Why a landmark cannot be built now, or null when it can. The first unmet
// condition wins, in the order population, jobs, landmarks; a landmark of
// this type that already stands (even as a ruin) blocks a second one.
export function lockedReason(city, type) {
  const unlock = UNLOCKS[type];
  if (!unlock || !city) return 'unknown';
  const have = (k) => (typeof city[k] === 'number' && Number.isFinite(city[k]) ? city[k] : 0);
  if (have('population') < (unlock.population || 0)) return 'population';
  if (have('jobs') < (unlock.jobs || 0)) return 'jobs';
  if (have('landmarks') < (unlock.landmarks || 0)) return 'landmarks';
  if (hasLandmark(city, type)) return 'built';
  return null;
}

// [have, need] for each condition; need is 0 where the unlock asks for nothing.
export function landmarkProgress(city, type) {
  const unlock = UNLOCKS[type] || {};
  const have = (k) => (city && typeof city[k] === 'number' && Number.isFinite(city[k]) ? city[k] : 0);
  return {
    population: [have('population'), unlock.population || 0],
    jobs: [have('jobs'), unlock.jobs || 0],
    landmarks: [have('landmarks'), unlock.landmarks || 0],
  };
}

export function hasLandmark(city, type) {
  return !!(city && city.buildings && city.buildings.some((b) => b && b.type === type && BUILDINGS[b.type]?.kind === 'landmark'));
}

// ---------------------------------------------------------------------------
// Terrain

function generateTerrain(rng) {
  const t = new Array(N).fill(TILE.GRASS);
  const centerDist = (x, y) => Math.max(Math.abs(x - CX), Math.abs(y - CY));
  const set = (x, y, v) => {
    if (x >= 0 && y >= 0 && x < MAP_W && y < MAP_H) t[y * MAP_W + x] = v;
  };

  // A meandering river along one edge of the map, 3-4 tiles wide.
  const vertical = rng() < 0.5;
  const highSide = rng() < 0.5;
  const base = 6 + Math.floor(rng() * 6);   // 6..11 tiles from the chosen edge
  const width = 3 + Math.floor(rng() * 2);  // 3..4 tiles
  const amp = 2 + rng() * 3;                // meander amplitude 2..5 tiles
  const waves = 1 + rng() * 1.5;
  const phase = rng() * Math.PI * 2;
  const length = vertical ? MAP_H : MAP_W;
  for (let i = 0; i < length; i++) {
    const wave = Math.sin((i / length) * Math.PI * 2 * waves + phase) * amp;
    const c = Math.round((highSide ? (vertical ? MAP_W : MAP_H) - base : base) + wave - (width - 1) / 2);
    for (let d = 0; d < width; d++) {
      if (vertical) set(c + d, i, TILE.WATER); else set(i, c + d, TILE.WATER);
    }
  }

  // Sometimes a lake, well away from the buildable centre.
  if (rng() < 0.6) {
    for (let tries = 0; tries < 20; tries++) {
      const lx = 6 + Math.floor(rng() * (MAP_W - 12));
      const ly = 6 + Math.floor(rng() * (MAP_H - 12));
      if (centerDist(lx, ly) < 16) continue;
      const r = 3 + rng() * 2.5;
      const ri = Math.ceil(r);
      for (let dy = -ri; dy <= ri; dy++) {
        for (let dx = -ri; dx <= ri; dx++) {
          if (dx * dx + dy * dy <= r * r * (0.55 + rng() * 0.6)) set(lx + dx, ly + dy, TILE.WATER);
        }
      }
      break;
    }
  }

  // Roundish patches of forest, rock and flowers outside the centre.
  const patch = (cx, cy, r, type, keepOut) => {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r * (0.5 + rng())) continue;
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) continue;
        const i = y * MAP_W + x;
        if (t[i] !== TILE.GRASS || centerDist(x, y) < keepOut) continue;
        t[i] = type;
      }
    }
  };
  const randPos = () => [Math.floor(rng() * MAP_W), Math.floor(rng() * MAP_H)];
  let n = 8 + Math.floor(rng() * 6);
  while (n-- > 0) { const [x, y] = randPos(); patch(x, y, 2 + Math.floor(rng() * 3), TILE.FOREST, 12); }
  n = 3 + Math.floor(rng() * 3);
  while (n-- > 0) { const [x, y] = randPos(); patch(x, y, 1 + Math.floor(rng() * 2), TILE.ROCK, 12); }
  n = 10 + Math.floor(rng() * 7);
  while (n-- > 0) { const [x, y] = randPos(); patch(x, y, 1 + Math.floor(rng() * 2), TILE.FLOWERS, 9); }
  n = 24 + Math.floor(rng() * 12); // lone trees
  while (n-- > 0) {
    const [x, y] = randPos();
    const i = y * MAP_W + x;
    if (t[i] === TILE.GRASS && centerDist(x, y) >= 12) t[i] = TILE.FOREST;
  }

  // Sandy banks around every water tile.
  const banks = [];
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      if (t[y * MAP_W + x] !== TILE.WATER) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if ((dx || dy) && nx >= 0 && ny >= 0 && nx < MAP_W && ny < MAP_H && t[ny * MAP_W + nx] !== TILE.WATER) banks.push(ny * MAP_W + nx);
        }
      }
    }
  }
  for (const i of banks) t[i] = TILE.SAND;

  // Keep a large, flat, buildable area at the centre of the map.
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      if (centerDist(x, y) <= 8) t[y * MAP_W + x] = TILE.GRASS;
    }
  }
  return t;
}

export function createCity(seed = 1, { starter = true } = {}) {
  const terrain = generateTerrain(makeRng(seed));
  const city = {
    seed,
    terrain,
    zone: new Uint8Array(N),
    road: new Uint8Array(N),
    bridge: new Uint8Array(N),          // 1 on a water tile that carries a bridge deck (road is 1 there too)
    water: new Uint8Array(N),           // 1 where a water pipe exists
    footprint: new Int32Array(N),
    powerCover: new Uint8Array(N),
    waterCover: new Uint8Array(N),
    waterLive: new Uint8Array(N),        // 1 on tiles reached by water (pipes + their neighbours)
    parkCover: new Uint8Array(N),
    serviceCover: { fire: new Uint8Array(N), police: new Uint8Array(N), school: new Uint8Array(N), health: new Uint8Array(N) },
    landValue: new Float32Array(N),
    pollution: new Float32Array(N),
    buildings: [],
    nextId: 1,
    funds: START_FUNDS,
    // The loan being repaid ({ principal, left, months }) or null; see
    // Game.takeLoan and the Budget section below.
    loan: null,
    population: 0,
    jobs: 0,
    happiness: 60,
    power: { supply: 0, demand: 0 },
    waterSupply: { supply: 0, demand: 0 },
    services: { fire: 0, police: 0, school: 0, health: 0, parks: 0 },
    day: 1,
    month: 0,
    year: 1,
    stats: { history: [] },
    // Separate stream for growth so terrain never depends on play.
    rng: makeRng((seed ^ 0x9e3779b9) >>> 0),
  };
  if (starter) plantStarterTown(city);
  else city.starter = { x: MAP_W / 2 - 6, y: MAP_H / 2 - 3, w: 12, h: 6 };
  recompute(city);
  return city;
}

// ---------------------------------------------------------------------------
// Starter town ("the old village core")
//
// A brand-new map gets a small, free village near the centre so the game
// starts alive: a short road, homes along both sides of it, a wind turbine,
// a water tower and the pipes that connect the tower to the lots. It is
// deterministic (the layout is fixed and uses no randomness; it is only
// shifted to fit the terrain) and never costs money. The map centre is always
// flat grass (generateTerrain keeps a 17x17 patch), so the village normally
// sits exactly there; a spiral search over nearby offsets keeps it on land
// and off the water for any map.

export const STARTER_TOWN = Object.freeze({ w: 12, h: 6 }); // bounding box of the layout below

// Layout (12 x 6), relative to the top-left of the village bounding box:
//   W wind turbine   T water tower   R road   p pipe   h residential zone
//   P a zoned lot with a pipe on it (the stub to the tower passes through it)
// The pipe runs the whole length of the street, under it, and one tile beyond
// each end; a stub through the south row joins the water tower to the street.
// Every lot in rows 1 and 3 touches the road (road access) and is adjacent
// to the pipe underneath it (water). The turbine stands north of the lots.
// `city.starter` records the bounding box so tests and tools can find it.
const STARTER_LAYOUT = Object.freeze([
  '.....W......',
  '.hhhhhhhhhh.',
  'pRRRRRRRRRRp',
  '.hhhhhhPhhh.',
  '.......p....',
  '.......T....',
]);
const STARTER_RADIUS = 6; // how far from the centre the village may be shifted to find land

export function plantStarterTown(city) {
  const rows = STARTER_LAYOUT, H = rows.length, W = rows[0].length;
  // Buildable like canBuildAt: water blocks, rock does not.
  const land = (x, y) => inBounds(x, y) && city.terrain[y * MAP_W + x] !== TILE.WATER && !city.footprint[y * MAP_W + x];
  const siteIsClear = (x0, y0) => {
    for (let dy = 0; dy < H; dy++) for (let dx = 0; dx < W; dx++) if (!land(x0 + dx, y0 + dy)) return false;
    return true;
  };
  // Prefer the exact centre; spiral outwards in whole tiles if needed. If
  // nothing fits, the centre is used and water tiles are simply skipped.
  let x0 = CX - Math.floor(W / 2), y0 = CY - Math.floor(H / 2);
  if (!siteIsClear(x0, y0)) {
    outer:
    for (let r = 1; r <= STARTER_RADIUS; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          if (siteIsClear(CX + dx - Math.floor(W / 2), CY + dy - Math.floor(H / 2))) {
            x0 = CX + dx - Math.floor(W / 2); y0 = CY + dy - Math.floor(H / 2);
            break outer;
          }
        }
      }
    }
  }
  const at = (dx, dy) => (y0 + dy) * MAP_W + x0 + dx;
  for (let dy = 0; dy < H; dy++) {
    for (let dx = 0; dx < W; dx++) {
      const ch = rows[dy][dx];
      if (ch === '.' || !land(x0 + dx, y0 + dy)) continue;
      const i = at(dx, dy);
      if (ch === 'p') city.water[i] = 1;
      else if (ch === 'R') { city.road[i] = 1; city.water[i] = 1; }
      else if (ch === 'P') { city.water[i] = 1; city.zone[i] = 1; }
      else if (ch === 'h') city.zone[i] = 1;
    }
  }
  // Buildings last, through the plain grid API (no funds involved).
  for (const [type, ch] of [['wind', 'W'], ['watertower', 'T']]) {
    for (let dy = 0; dy < H; dy++) {
      const dx = rows[dy].indexOf(ch);
      if (dx >= 0 && canBuildAt(city, x0 + dx, y0 + dy, 1, 1)) insertBuilding(city, type, x0 + dx, y0 + dy, city.nextId++);
    }
  }
  city.starter = { x: x0, y: y0, w: W, h: H };
  return city.starter;
}

// ---------------------------------------------------------------------------
// Grid helpers

// inBounds(x, y); also tolerates being called as inBounds(city, x, y).
export function inBounds(a, b, c) {
  const [x, y] = typeof a === 'number' ? [a, b] : [b, c];
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < MAP_W && y < MAP_H;
}

export function isLand(city, x, y) {
  if (!inBounds(x, y)) return false;
  return city.terrain[y * MAP_W + x] !== TILE.WATER;
}

// True when a w x h footprint at (x, y) is entirely on land, free of roads and
// not overlapping a building. Zoned land is buildable (that is the point).
export function canBuildAt(city, x, y, w = 1, h = 1) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(w) || !Number.isInteger(h)) return false;
  if (w < 1 || h < 1) return false;
  for (let ty = y; ty < y + h; ty++) {
    for (let tx = x; tx < x + w; tx++) {
      if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return false;
      const i = ty * MAP_W + tx;
      if (city.terrain[i] === TILE.WATER || city.road[i] || city.footprint[i]) return false;
    }
  }
  return true;
}

// Why a catalog building of footprint w x h cannot be built with its origin
// tile at (x, y): a short reason for the player, or null when it can be.
//   'water' | 'road' | 'occupied' | 'edge' | 'money' | 'unknown'
// WATER RULES: a promenade is laid on a land tile (not water) that has
// water next to it; a pier stands on a water tile that has land next to it.
// Neither may cover a road, a bridge or another building.
export function shoreProblem(city, x, y, spec) {
  const i = y * MAP_W + x;
  const water = city.terrain[i] === TILE.WATER;
  if (spec.shore === 'water') {
    if (!water) return 'water'; // not on water: the pier has nothing to stand in
    if (!touchesLand(city, x, y)) return 'shore';
  } else {
    if (water) return 'water';
    if (!touchesWater(city, x, y)) return 'shore';
  }
  if (city.road[i] || city.bridge?.[i]) return 'road';
  if (city.footprint[i]) return 'occupied';
  return null;
}

function touchesLand(city, x, y) {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const tx = x + dx, ty = y + dy;
      if (tx >= 0 && ty >= 0 && tx < MAP_W && ty < MAP_H && city.terrain[ty * MAP_W + tx] !== TILE.WATER) return true;
    }
  }
  return false;
}

export function placementProblem(city, x, y, spec) {
  if (!spec) return 'unknown';
  const w = spec.w || 1, h = spec.h || 1;
  if (city.funds < (spec.cost || 0)) return 'money';
  if (spec.shore) {
    const problem = shoreProblem(city, x, y, spec);
    return problem === 'shore' ? 'shore' : problem;
  }
  for (let ty = y; ty < y + h; ty++) {
    for (let tx = x; tx < x + w; tx++) {
      if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return 'edge';
      const i = ty * MAP_W + tx;
      if (city.terrain[i] === TILE.WATER) return 'water';
      if (city.road[i]) return 'road';
      if (city.footprint[i]) return 'occupied';
    }
  }
  return null;
}

// The building whose footprint covers (x, y), or null.
export function buildingAt(city, x, y) {
  if (!inBounds(x, y)) return null;
  const id = city.footprint[y * MAP_W + x];
  if (!id) return null;
  return city.buildings.find((b) => b.id === id) || null;
}

function clearFootprint(city, b) {
  for (let ty = b.y; ty < b.y + b.h; ty++) {
    for (let tx = b.x; tx < b.x + b.w; tx++) {
      if (!inBounds(tx, ty)) continue;
      const i = ty * MAP_W + tx;
      if (city.footprint[i] === b.id) city.footprint[i] = 0;
    }
  }
}

// ---------------------------------------------------------------------------
// Building records
//
// A record carries its footprint (x, y = top-left tile, w x h) and, for a
// multi-tile house, `units`: how many catalog lots it covers (2 for a 2x1
// house, 4 for a 2x2 one). Everything the catalog says per building scales
// with it, so a 2x2 house houses four times as many people, and needs four
// times the power and water, as a 1x1 one. Records from older saves and every
// other building have no units: they count as one.

// How many catalog lots a building record covers (1 unless it is a multi-tile house).
export function unitsOf(b) {
  return b && Number.isInteger(b.units) && b.units > 0 ? b.units : 1;
}

// Residents of a building record (the catalog population times its units).
export function residentsOf(b) {
  return (BUILDINGS[b?.type]?.population || 0) * unitsOf(b);
}

// Power a record draws from the grid (0 for plants and parks).
export function powerNeed(b) {
  const power = BUILDINGS[b?.type]?.power || 0;
  return power < 0 ? -power * unitsOf(b) : 0;
}

function waterDemand(spec) {
  if (spec.kind !== 'zone' && spec.kind !== 'service') return 0;
  return Math.ceil((spec.population || 0) / 8) + Math.ceil((spec.jobs || 0) / 10);
}

// Water units a record draws (zone and service buildings only).
export function waterNeed(b) {
  const spec = BUILDINGS[b?.type];
  return spec ? waterDemand(spec) * unitsOf(b) : 0;
}

function insertBuilding(city, type, x, y, id, carry, size) {
  const spec = BUILDINGS[type];
  const w = size?.w || spec.w, h = size?.h || spec.h;
  const units = (w * h) / (spec.w * spec.h);
  const b = {
    id, type, kind: spec.kind, zone: spec.zone || null,
    x, y, w, h, density: spec.density || 0,
    powered: spec.power >= 0,
    watered: waterDemand(spec) === 0,
    age: 0, landValue: 0,
    unpoweredDays: 0, unwateredDays: 0,
    abandoned: false, abandonedDays: 0,
  };
  if (units > 1) b.units = units;
  // Every new record starts a ledger: `value` is what the building has
  // earned so far and `era` the look it is entitled to (see eraFor). A
  // levelup passes the old building as `carry` so the grown building keeps
  // its value and its era.
  b.value = carry && typeof carry.value === 'number' && Number.isFinite(carry.value) ? Math.max(0, carry.value) : 0;
  b.era = carry?.era || 0;
  // The side that faces the water, for the renderer (decks, balconies,
  // docks); null inland. Recomputed on load for saves from before it.
  b.waterSide = waterSideOf(city, x, y, b.w, b.h);
  for (let ty = y; ty < y + b.h; ty++) {
    for (let tx = x; tx < x + b.w; tx++) {
      const i = ty * MAP_W + tx;
      city.footprint[i] = id;
      city.zone[i] = 0;
      // A built lot replaces trees, rocks and flower beds; water stays
      // water (a pier stands on it).
      if (city.terrain[i] !== TILE.GRASS && city.terrain[i] !== TILE.SAND && city.terrain[i] !== TILE.WATER) city.terrain[i] = TILE.GRASS;
    }
  }
  city.buildings.push(b);
  return b;
}

// Places a building of `type` with its top-left tile at (x, y). Does not touch
// funds. Returns the building record or null when the site is not free.
export function placeBuilding(city, type, x, y) {
  const spec = BUILDINGS[type];
  if (!spec) return null;
  // Shore buildings follow the WATER RULES instead of canBuildAt (a pier
  // stands on water).
  if (spec.shore) {
    if (shoreProblem(city, x, y, spec)) return null;
    return insertBuilding(city, type, x, y, city.nextId++);
  }
  if (!canBuildAt(city, x, y, spec.w, spec.h)) return null;
  return insertBuilding(city, type, x, y, city.nextId++);
}

export function removeBuilding(city, b) {
  if (!b) return false;
  const i = city.buildings.indexOf(b);
  if (i < 0) return false;
  city.buildings.splice(i, 1);
  clearFootprint(city, b);
  return true;
}

// Calls fn(tx, ty, index, distance) for every tile within `radius` (Euclidean
// distance to the nearest tile of the w x h footprint) of the footprint.
function forEachNear(x, y, w, h, radius, fn) {
  const x0 = Math.max(0, x - radius), y0 = Math.max(0, y - radius);
  const x1 = Math.min(MAP_W - 1, x + w - 1 + radius), y1 = Math.min(MAP_H - 1, y + h - 1 + radius);
  const r2 = radius * radius;
  for (let ty = y0; ty <= y1; ty++) {
    const dy = Math.max(0, y - ty, ty - (y + h - 1));
    for (let tx = x0; tx <= x1; tx++) {
      const dx = Math.max(0, x - tx, tx - (x + w - 1));
      const d2 = dx * dx + dy * dy;
      if (d2 <= r2) fn(tx, ty, ty * MAP_W + tx, Math.sqrt(d2));
    }
  }
}

function radiusOf(spec) { return spec.radius || POWER_RADIUS; }

function waterSupplyOf(spec) { return typeof spec.water === 'number' ? spec.water : WATER_PER_TOWER; }

function covered(grid, b) {
  for (let ty = b.y; ty < b.y + b.h; ty++) {
    for (let tx = b.x; tx < b.w + b.x; tx++) {
      if (grid[ty * MAP_W + tx]) return true;
    }
  }
  return false;
}

// Flood fill from a powered water tower: the tower's footprint is live, the
// flood then spreads over orthogonally adjacent pipe tiles that lie inside the
// tower's coverage radius. Finally road and zoned tiles next to a live pipe
// become live too (a building on a lot beside the pipe is served). Marking
// adds to `live`; it never clears, so several towers simply add their reach.
function floodWater(city, tower, radius, live) {
  const r2 = radius * radius;
  const inReach = (tx, ty) => {
    const dx = Math.max(0, tower.x - tx, tx - (tower.x + tower.w - 1));
    const dy = Math.max(0, tower.y - ty, ty - (tower.y + tower.h - 1));
    return dx * dx + dy * dy <= r2;
  };
  const queue = [];
  for (let ty = tower.y; ty < tower.y + tower.h; ty++) {
    for (let tx = tower.x; tx < tower.x + tower.w; tx++) {
      if (!inBounds(tx, ty)) continue;
      const i = ty * MAP_W + tx;
      // The tower's own tiles always start its flood, whether or not a
      // pipe of another tower already serves them: a tower standing on a
      // served tile used to pump nothing at all, and the dead pipe beside
      // it stayed dry.
      live[i] = 1;
      queue.push(i);
    }
  }
  const frontier = []; // live pipe tiles, kept for the neighbour pass
  const walked = new Set(); // live pipes this flood has already walked through
  while (queue.length) {
    const i = queue.pop();
    if (city.water[i]) frontier.push(i); // the tower footprint itself is not a pipe
    const x = i % MAP_W, y = (i - x) / MAP_W;
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= MAP_W || ny >= MAP_H) continue;
      const ni = ny * MAP_W + nx;
      if (!city.water[ni] || !inReach(nx, ny)) continue;
      // A pipe another tower already made live is connected: the flood
      // walks on through it (once, without marking it again), so a second
      // tower beside a fed pipe still pushes water further along the
      // network. (It used to stop there, and the new tower watered nothing.)
      if (live[ni]) {
        if (!walked.has(ni)) { walked.add(ni); queue.push(ni); }
        continue;
      }
      live[ni] = 1;
      queue.push(ni);
    }
  }
  // Tiles within WATER_REACH of a live pipe are served too: roads, zoned
  // lots and the built lots (whose zoning was cleared when the building
  // appeared). Two tiles, so a pipe under a street waters the lots on
  // both sides of it, which is what a player expects; with one, the far
  // side of every street stayed dry for no visible reason. Pipe tiles are
  // left alone here: they are live only through the flood, so a pipe
  // beyond the tower's reach stays dry. Water spreads around a corner of
  // the reach but never onto water terrain.
  const near = frontier.map((i) => i);
  for (let step = 1; step <= WATER_REACH; step++) {
    const next = [];
    for (const i of near) {
      const x = i % MAP_W, y = (i - x) / MAP_W;
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= MAP_W || ny >= MAP_H) continue;
        const ni = ny * MAP_W + nx;
        if (live[ni] || city.water[ni] || city.terrain[ni] === TILE.WATER) continue;
        live[ni] = 1;
        next.push(ni);
      }
    }
    if (!next.length) break;
    near.length = 0;
    near.push(...next);
  }
}
function weightOf(b) { return residentsOf(b) + (BUILDINGS[b.type]?.jobs || 0) * unitsOf(b); }

const NEIGHBOURS = Object.freeze([[1, 0], [-1, 0], [0, 1], [0, -1]]);

// ---------------------------------------------------------------------------
// The city's worst problems
//
// Happiness reads as one number; this says what moves it. An ordered list,
// the most important problem first, each { id, text, count }, at most
// MAX_PROBLEMS long. The list is read by the HUD's Problems panel.
//
//   jobs       fewer jobs than half the workforce: the first thing a new
//              village lacks, so it comes first
//   fire, police, school, health   fewer than half the residents are covered
//   power      zoned lots outside every power plant's reach
//   water      zoned lots no pipe reaches
//   parks      few homes near a park
//   abandoned  buildings standing empty
//   loan       a loan is being repaid (a warning, not a shortage)
export const MAX_PROBLEMS = 4;
export const SERVICE_PROBLEM_TEXT = Object.freeze({
  fire: 'Few homes have fire cover.',
  police: 'Few homes have police cover.',
  school: 'Few homes are near a school.',
  health: 'Few homes have health cover.',
});
export const PROBLEM_ORDER = Object.freeze(['jobs', 'fire', 'police', 'school', 'health', 'power', 'water', 'parks', 'abandoned', 'loan']);

export function cityProblems(city) {
  if (!city) return [];
  const out = [];
  const num = (v) => (Number.isFinite(v) ? v : 0);
  const population = num(city.population);

  // Jobs: the workforce is population * 0.6; below half of it, homes have
  // nowhere to work.
  const workforce = population * 0.6;
  const missingJobs = Math.ceil(workforce * 0.5 - num(city.jobs));
  if (missingJobs > 0) {
    out.push({ id: 'jobs', text: 'Not enough jobs: zone shops or industry.', count: missingJobs });
  }

  // Services: the share of residents inside each service's cover.
  const services = city.services || {};
  for (const k of ['fire', 'police', 'school', 'health']) {
    const share = num(services[k]);
    if (population > 0 && share < 0.5) out.push({ id: k, text: SERVICE_PROBLEM_TEXT[k], count: Math.round(population * (1 - share)) });
  }

  // Power and water: zoned lots (empty or built) outside the cover.
  const zoned = (i) => city.zone[i] !== 0;
  let noPower = 0, noWater = 0;
  for (let i = 0; i < N; i++) {
    if (!zoned(i)) continue;
    if (!city.powerCover[i]) noPower++;
    if (!city.waterLive[i]) noWater++;
  }
  if (noPower > 0) out.push({ id: 'power', text: 'Some lots have no power.', count: noPower });
  if (noWater > 0) out.push({ id: 'water', text: 'Some lots have no water.', count: noWater });

  if (num(services.parks) < 0.2) out.push({ id: 'parks', text: 'Few homes are near a park.', count: 0 });

  const abandoned = (city.buildings || []).filter((b) => b && b.abandoned).length;
  if (abandoned > 0) out.push({ id: 'abandoned', text: 'Buildings are being abandoned.', count: abandoned });

  if (loanRunning(city)) out.push({ id: 'loan', text: 'A loan is being repaid.', count: city.loan.months });

  // Most important first, then the order above; the four worst are kept.
  out.sort((a, b) => PROBLEM_ORDER.indexOf(a.id) - PROBLEM_ORDER.indexOf(b.id));
  return out.slice(0, MAX_PROBLEMS);
}

// ---------------------------------------------------------------------------
// Recompute derived state: utilities, population, jobs, land value, happiness.

export function recompute(city) {
  const buildings = city.buildings;
  const powerCover = city.powerCover, waterCover = city.waterCover, parkCover = city.parkCover;
  powerCover.fill(0); waterCover.fill(0); parkCover.fill(0);
  for (const k in city.serviceCover) city.serviceCover[k].fill(0);

  let supply = 0, demand = 0, population = 0, jobs = 0, landmarks = 0;
  const consumers = [], waterUsers = [];
  for (const b of buildings) {
    const spec = BUILDINGS[b.type];
    if (!spec) continue;
    if (spec.kind === 'landmark' && !b.abandoned) landmarks++;
    b.powered = spec.power >= 0;
    b.watered = true;
    if (spec.power > 0) {
      if (!b.abandoned) {
        supply += spec.power;
        forEachNear(b.x, b.y, b.w, b.h, radiusOf(spec), (tx, ty, i) => { powerCover[i] = 1; });
      }
    } else if (spec.power < 0) {
      // Abandoned buildings keep their hook-up so they can be re-occupied.
      demand += powerNeed(b);
      consumers.push(b);
    }
    if (b.abandoned) continue;
    population += residentsOf(b);
    jobs += (spec.jobs || 0) * unitsOf(b);
    if (waterNeed(b) > 0) waterUsers.push(b);
  }

  // Power is pooled: the oldest buildings in reach of a plant are served first,
  // the rest stay dark until more capacity is built.
  let spare = supply;
  for (const b of consumers) {
    const need = powerNeed(b);
    if (spare >= need && covered(powerCover, b)) { b.powered = true; spare -= need; }
    else b.powered = false;
  }

  // Water towers only pump when they have power themselves. Their coverage
  // radius (waterCover) limits how far pipes may carry water; waterLive marks
  // the tiles that actually receive it (see the WATER RULE at the top).
  const live = city.waterLive;
  live.fill(0);
  let wSupply = 0, wDemand = 0;
  for (const b of buildings) {
    const spec = BUILDINGS[b.type];
    if (spec && spec.kind === 'water' && !b.abandoned && b.powered) {
      wSupply += waterSupplyOf(spec);
      forEachNear(b.x, b.y, b.w, b.h, radiusOf(spec), (tx, ty, i) => { waterCover[i] = 1; });
      floodWater(city, b, radiusOf(spec), live);
    }
  }
  for (const b of waterUsers) wDemand += waterNeed(b);
  let wSpare = wSupply;
  for (const b of waterUsers) {
    const need = waterNeed(b);
    if (wSpare >= need && covered(live, b)) { b.watered = true; wSpare -= need; }
    else b.watered = false;
  }

  // Service and park coverage (services need power to operate).
  for (const b of buildings) {
    const spec = BUILDINGS[b.type];
    if (!spec || b.abandoned) continue;
    if (spec.service && b.powered) {
      const grid = city.serviceCover[spec.service];
      if (grid) forEachNear(b.x, b.y, b.w, b.h, radiusOf(spec), (tx, ty, i) => { grid[i] = 1; });
    }
    if (spec.kind === 'park') forEachNear(b.x, b.y, b.w, b.h, radiusOf(spec), (tx, ty, i) => { parkCover[i] = 1; });
  }

  // Land value: parks and services raise it, pollution lowers it, waterfront is
  // prized. Pollution spreads over a fixed radius.
  const lv = city.landValue, pol = city.pollution;
  lv.fill(LAND_BASE);
  pol.fill(0);
  for (const b of buildings) {
    const spec = BUILDINGS[b.type];
    if (!spec || b.abandoned) continue;
    const r = radiusOf(spec);
    if (spec.kind === 'park' && PARK_BONUS[b.type]) {
      const bonus = PARK_BONUS[b.type];
      forEachNear(b.x, b.y, b.w, b.h, r, (tx, ty, i, d) => { lv[i] += bonus * (1 - d / (r + 1)); });
    }
    // A landmark lifts the land around it the way a park does (same radius
    // falloff), about three times as strongly.
    if (spec.kind === 'landmark') {
      forEachNear(b.x, b.y, b.w, b.h, r, (tx, ty, i, d) => { lv[i] += LANDMARK_LAND_BONUS * (1 - d / (r + 1)); });
    }
    if (spec.service && b.powered) {
      forEachNear(b.x, b.y, b.w, b.h, r, (tx, ty, i, d) => { lv[i] += SERVICE_LAND_BONUS * (1 - d / (r + 1)); });
    }
    if (spec.pollution > 0) {
      forEachNear(b.x, b.y, b.w, b.h, POLLUTION_RADIUS, (tx, ty, i, d) => { pol[i] += spec.pollution * (1 - d / (POLLUTION_RADIUS + 1)); });
    }
  }
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      const i = y * MAP_W + x;
      let v = lv[i] - pol[i] * POLLUTION_LAND_PENALTY;
      if (city.terrain[i] !== TILE.WATER) {
        if (touchesWater(city, x, y)) v += WATERFRONT_BONUS;
        else if (nearWater(city, x, y)) v += NEAR_WATER_BONUS;
      }
      lv[i] = v < 0 ? 0 : v > 100 ? 100 : v;
    }
  }
  for (const b of buildings) {
    let sum = 0;
    for (let ty = b.y; ty < b.y + b.h; ty++) {
      for (let tx = b.x; tx < b.x + b.w; tx++) {
        if (inBounds(tx, ty)) sum += lv[ty * MAP_W + tx];
      }
    }
    b.landValue = Math.round(sum / (b.w * b.h));
  }

  city.power.supply = supply;
  city.power.demand = demand;
  city.waterSupply.supply = wSupply;
  city.waterSupply.demand = wDemand;
  city.population = population;
  city.jobs = jobs;
  city.landmarks = landmarks;
  computeHappiness(city);
  return city;
}

// Does the tile (x, y) have water right next to it, along a side or at a
// corner? (The tile itself may be water: a pier stands on it.)
export function touchesWater(city, x, y) {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const tx = x + dx, ty = y + dy;
      if (tx >= 0 && ty >= 0 && tx < MAP_W && ty < MAP_H && city.terrain[ty * MAP_W + tx] === TILE.WATER) return true;
    }
  }
  return false;
}

// The side of a building's footprint that faces the most water ('n', 'e',
// 's' or 'w'), or null when no water lies next to it. Diagonals count for
// the side they touch: water at a corner belongs to both of its sides.
export function waterSideOf(city, x, y, w = 1, h = 1) {
  let best = null, bestCount = 0;
  const count = (side) => {
    let n = 0;
    if (side === 'n' || side === 's') {
      const ty = side === 'n' ? y - 1 : y + h;
      for (let tx = x - 1; tx <= x + w; tx++) if (isWater(city, tx, ty)) n++;
    } else {
      const tx = side === 'w' ? x - 1 : x + w;
      for (let ty = y - 1; ty <= y + h; ty++) if (isWater(city, tx, ty)) n++;
    }
    return n;
  };
  for (const side of ['n', 'e', 's', 'w']) {
    const c = count(side);
    if (c > bestCount) { best = side; bestCount = c; }
  }
  return best;
}

function isWater(city, x, y) {
  return x >= 0 && y >= 0 && x < MAP_W && y < MAP_H && city.terrain[y * MAP_W + x] === TILE.WATER;
}

function nearWater(city, x, y) {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const tx = x + dx, ty = y + dy;
      if (tx >= 0 && ty >= 0 && tx < MAP_W && ty < MAP_H && city.terrain[ty * MAP_W + tx] === TILE.WATER) return true;
    }
  }
  return false;
}

function computeHappiness(city) {
  const h = { fire: 0, police: 0, school: 0, health: 0 };
  let popW = 0, unpoweredW = 0, unwateredW = 0, liveW = 0, abandonedW = 0, allW = 0, parkW = 0, polSum = 0;
  const svcW = { fire: 0, police: 0, school: 0, health: 0 };
  for (const b of city.buildings) {
    const spec = BUILDINGS[b.type];
    if (!spec) continue;
    const w = weightOf(b);
    const bw = w || unitsOf(b);
    allW += bw;
    polSum += bw * city.pollution[b.y * MAP_W + b.x];
    if (b.abandoned) { abandonedW += bw; continue; }
    liveW += w;
    if (!b.powered) unpoweredW += w;
    if (!b.watered) unwateredW += w;
    if (city.parkCover[b.y * MAP_W + b.x]) parkW += bw;
    const residents = residentsOf(b);
    if (residents) {
      popW += residents;
      for (const k in h) if (city.serviceCover[k][b.y * MAP_W + b.x]) svcW[k] += residents;
    }
  }
  for (const k in h) h[k] = popW ? svcW[k] / popW : 0;
  const parks = allW ? parkW / allW : 0;

  // Civic pride: every landmark still standing adds its `pride` points.
  let pride = 0;
  for (const b of city.buildings) {
    if (!b.abandoned && BUILDINGS[b.type]?.kind === 'landmark') pride += BUILDINGS[b.type].pride || 0;
  }

  let score = 60;
  score += pride;
  if (liveW > 0) {
    score -= 25 * (unpoweredW / liveW);
    score -= 15 * (unwateredW / liveW);
    score += 5 * (h.fire + h.police + h.school + h.health);
    score += 10 * parks;
    score -= 1.5 * (polSum / allW);
    score -= 15 * (abandonedW / allW);
  }
  if (city.population > 0) {
    const ratio = city.jobs / (city.population * 0.6);
    score += Math.max(-10, Math.min(5, (ratio - 0.7) * 20));
  }
  city.services = { ...h, parks };
  city.happiness = Math.max(0, Math.min(100, Math.round(score)));
}

// ---------------------------------------------------------------------------
// Growth: called once per in-game day. Returns the list of changes so the
// Game can turn them into bus events:
//   { kind: 'grown' | 'levelup' | 'abandoned' | 'demolished', b, type, x, y }
//   { kind: 'era', b, type, x, y, era }   a zone building moved to a new era

// Why a zoned, empty lot is not growing, for the marker over it and the
// tile info panel. One of:
//   'road'    no road tile touches the lot
//   'power'   no power plant reaches it (or the city has no spare power)
//   'water'   no powered water tower reaches it through pipes, or no spare water
//   'demand'  everything is there; the zone is simply not in demand now
//   null      the lot can grow (or is not an empty zoned lot)
// The order is the order a player fixes them in: road, then power, then
// water. The sim's own growth draw uses the same grids, so what this
// reports is what stopped the growth.
export function lotProblem(city, x, y) {
  if (!inBounds(x, y)) return null;
  const i = y * MAP_W + x;
  if (!city.zone[i] || city.footprint[i]) return null;
  if (city.terrain[i] === TILE.WATER || city.road[i]) return null;
  if (!roadAccess(city, x, y, 1, 1)) return 'road';
  if (!city.powerCover[i] || city.power.supply - city.power.demand < 1) return 'power';
  if (!city.waterLive[i] || city.waterSupply.supply - city.waterSupply.demand < 1) return 'water';
  if (lotDemand(city, x, y, city.zone[i]) < 0.2) return 'demand';
  return null;
}

export function roadAccess(city, x, y, w, h) {
  for (let ty = y - 1; ty <= y + h; ty++) {
    for (let tx = x - 1; tx <= x + w; tx++) {
      const edge = tx < x || tx >= x + w || ty < y || ty >= y + h;
      if (!edge || !inBounds(tx, ty)) continue;
      if (city.road[ty * MAP_W + tx]) return true;
    }
  }
  return false;
}

// A footprint may grow over unzoned tiles or tiles of the same zone.
function fitsGrowth(city, x, y, w, h, zone, allowId) {
  for (let ty = y; ty < y + h; ty++) {
    for (let tx = x; tx < x + w; tx++) {
      if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return false;
      const i = ty * MAP_W + tx;
      const f = city.footprint[i];
      if (city.terrain[i] === TILE.WATER || city.road[i]) return false;
      if (f !== 0 && f !== allowId) return false;
      if (city.zone[i] !== 0 && city.zone[i] !== zone) return false;
    }
  }
  return true;
}

// Can a building of zone `zone` and density `targetDensity` grow with its
// footprint at (x, y)? Every tile must be land, road-free, unzoned or zoned
// for the same zone, and hold nothing but: the growing building itself
// (allowed), empty land, or a live same-zone building of lower density that
// will be absorbed. Returns the list of absorbed buildings, or null.
function absorbedBy(city, x, y, w, h, zone, self, targetDensity) {
  const out = [];
  for (let ty = y; ty < y + h; ty++) {
    for (let tx = x; tx < x + w; tx++) {
      if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return null;
      const i = ty * MAP_W + tx;
      if (city.terrain[i] === TILE.WATER || city.road[i]) return null;
      if (city.zone[i] !== 0 && city.zone[i] !== zone) return null;
      const f = city.footprint[i];
      if (f === 0 || f === self.id) continue;
      const other = city.buildings.find((bb) => bb.id === f);
      if (!other || other.abandoned || other.zone !== specZoneName(zone) || other.density >= targetDensity) return null;
      if (!out.includes(other)) out.push(other);
    }
  }
  return out;
}

function specZoneName(zone) { return ZONE_NAMES[zone]; }

// The share of new houses of each footprint area (1, 2 or 4 tiles) on land of
// a given value (see HOUSE_SIZES). The shares add up to 1.
export function houseShares(landValue) {
  const lo = HOUSE_SIZES.LOW, hi = HOUSE_SIZES.HIGH;
  const span = HOUSE_SIZES.HIGH_VALUE - HOUSE_SIZES.LOW_VALUE;
  const value = Number.isFinite(landValue) ? landValue : 0;
  if (value <= HOUSE_SIZES.LOW_VALUE) return { ...lo };
  if (value >= HOUSE_SIZES.HIGH_VALUE) return { ...hi };
  const t = (value - HOUSE_SIZES.LOW_VALUE) / span;
  const out = {};
  for (const area of [1, 2, 4]) out[area] = lo[area] + (hi[area] - lo[area]) * t;
  return out;
}

// A house footprint takes only tiles zoned for it: every tile inside the map,
// free, buildable (no road, no water) and zoned `zone`.
function freeLot(city, x, y, w, h, zone) {
  for (let ty = y; ty < y + h; ty++) {
    for (let tx = x; tx < x + w; tx++) {
      if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return false;
      const i = ty * MAP_W + tx;
      if (city.terrain[i] === TILE.WATER || city.road[i] || city.footprint[i] || city.zone[i] !== zone) return false;
    }
  }
  return true;
}

// The footprints a new house may take with its top-left tile at (x, y): the
// shapes whose every tile is free, zoned residential and buildable (freeLot)
// and whose power and water (one unit each per tile for a house) are spare.
// Returns null when no shape fits, else
//   { fits: { 1: [[w, h], ...], 2: [...], 4: [...] }, shares, total, scale }
// `scale` is how much less often than a 1x1 house this lot grows: a bigger
// house fills more tiles at once, so the lot grows in proportion to the mean
// footprint of the shapes that fit here, and a zone fills at the pace it did
// when every house was 1x1.
function houseLot(city, x, y, landValue, sparePower, spareWater) {
  const shares = houseShares(landValue);
  const perLot = { power: -BUILDINGS.house.power, water: waterDemand(BUILDINGS.house) };
  const fits = { 1: [], 2: [], 4: [] };
  for (const [w, h] of HOUSE_SHAPES) {
    const area = w * h;
    if (area * perLot.power > sparePower || area * perLot.water > spareWater) continue;
    if (freeLot(city, x, y, w, h, ZONE_IDS.residential)) fits[area].push([w, h]);
  }
  if (!fits[1].length) return null;
  let total = 0, mean = 0;
  for (const area of [1, 2, 4]) {
    if (!fits[area].length) continue;
    total += shares[area];
    mean += shares[area] * area;
  }
  return { fits, shares, total, scale: total / mean };
}

// The footprint of a new house on a lot, drawn from the lot's fitting shapes
// (houseLot) by the land value shares, with u a uniform 0..1 (the growth
// draw of the tile); the two orientations of a 2-tile house are equally
// likely, picked from the city's random stream.
function pickHouseSize(lot, u, rng) {
  let r = u * lot.total;
  for (const area of [4, 2, 1]) {
    if (!lot.fits[area].length) continue;
    r -= lot.shares[area];
    if (r < 0) {
      const shapes = lot.fits[area];
      const [w, h] = shapes[Math.floor(rng() * shapes.length)];
      return { w, h, units: area };
    }
  }
  return { w: 1, h: 1, units: 1 }; // rounding: the smallest shape always fits
}

function maxDensityFor(landValue) {
  const m = GROWTH.MIN_LAND_VALUE;
  return landValue >= m[3] ? 3 : landValue >= m[2] ? 2 : 1;
}

// Relative demand for each zone id (1..3), from the jobs/population balance.
// Relative demand for each zone id (1..3), from the jobs/population balance.
// Homes slow down when few jobs are on offer, but never stall completely
// (RES_DEMAND_FLOOR): a village of a few dozen people must be able to grow
// into a town before anyone has zoned a single shop. Shops and industry are
// wanted most when many residents are looking for work.
export const RES_DEMAND_FLOOR = 0.35;
function demandFactors(city) {
  const workforce = city.population * 0.6;
  const jobs = city.jobs;
  const clamp = (v) => Math.max(0.1, Math.min(1.3, v));
  return {
    1: Math.max(RES_DEMAND_FLOOR, clamp(0.6 + (jobs - workforce) / Math.max(40, workforce))),
    2: clamp(0.5 + (workforce - jobs) / Math.max(40, jobs + 20)),
    3: clamp(0.4 + (workforce - jobs) / Math.max(40, jobs + 20)),
  };
}

// The first shop. Shops and factories need a workforce (population * 0.6)
// and grow slowly until it exists, so a village of a few dozen people with
// two jobs never saw a shop: with jobs = 2 and workforce = 96 the factors
// above are 0.7 and 0.6, and a lot grows with a chance of a few percent a
// day, but only while the balance holds, and it tips back as soon as one
// warehouse (12 jobs) stands. A commercial or industrial lot therefore has
// a floor when enough customers and workers live within reach: with
// WORKFORCE_REACH_MIN residents within WORKFORCE_REACH tiles, its demand is
// at least WORKFORCE_DEMAND_FLOOR. About eight houses make that many
// residents, so a street of houses can grow its first shop. Once jobs exist
// the factors above take over again (the floor only lifts a lot's demand,
// it never lowers it).
export const WORKFORCE_REACH = 8;        // tiles around the lot
export const WORKFORCE_REACH_MIN = 20;   // residents within that reach
export const WORKFORCE_DEMAND_FLOOR = 0.5;
export function residentsNear(city, x, y, radius = WORKFORCE_REACH) {
  let n = 0;
  const r2 = radius * radius;
  for (const b of city.buildings) {
    if (b.abandoned) continue;
    const residents = residentsOf(b);
    if (!residents) continue;
    // Distance from the lot to the footprint (0 when the lot is inside it).
    const dx = Math.max(0, x - b.x, b.x - x), dy = Math.max(0, y - b.y, b.y - y);
    if (dx * dx + dy * dy <= r2) n += residents;
  }
  return n;
}
// The demand of one zoned lot: the city-wide factor, with the workforce
// floor for a commercial or industrial lot with enough residents in reach.
export function lotDemand(city, x, y, zone) {
  const d = demandFactors(city)[zone] ?? 0;
  if (zone !== ZONE_IDS.commercial && zone !== ZONE_IDS.industrial) return d;
  return Math.max(d, residentsNear(city, x, y) >= WORKFORCE_REACH_MIN ? WORKFORCE_DEMAND_FLOOR : 0);
}

export function growStep(city) {
  const changes = [];
  const rng = city.rng;

  // Ageing, abandonment and re-occupation.
  const raze = [];
  for (const b of city.buildings) {
    const spec = BUILDINGS[b.type];
    if (!spec) continue;
    b.age++;
    if (spec.power < 0 && !b.powered) b.unpoweredDays++; else b.unpoweredDays = 0;
    if (waterDemand(spec) > 0 && !b.watered) b.unwateredDays++; else b.unwateredDays = 0;
    if (b.abandoned) {
      if (b.powered && b.watered) {
        b.abandoned = false; b.abandonedDays = 0; b.unpoweredDays = 0; b.unwateredDays = 0;
      } else if (++b.abandonedDays >= GROWTH.RAZE_AFTER_DAYS) {
        raze.push(b);
      }
    } else if (b.unpoweredDays >= GROWTH.ABANDON_AFTER_POWER_DAYS || b.unwateredDays >= GROWTH.ABANDON_AFTER_WATER_DAYS) {
      b.abandoned = true; b.abandonedDays = 0;
      changes.push({ kind: 'abandoned', b, type: b.type, x: b.x, y: b.y });
    }
  }
  for (const b of raze) {
    if (!removeBuilding(city, b)) continue;
    // The lot stays zoned so something new can grow back.
    const z = zoneId(b.zone);
    for (let ty = b.y; ty < b.y + b.h; ty++) {
      for (let tx = b.x; tx < b.x + b.w; tx++) {
        if (inBounds(tx, ty)) city.zone[ty * MAP_W + tx] = z;
      }
    }
    changes.push({ kind: 'demolished', b, type: b.type, x: b.x, y: b.y });
  }

  // Eras: every live home or shop earns value for the day and moves up to
  // the era its value and density entitle it to (never back down). Records
  // from older saves carry no value or era; they start from 0 here.
  for (const b of city.buildings) {
    if (!Number.isFinite(b.value)) b.value = 0; // records from older saves
    if (!Number.isFinite(b.era)) b.era = 0;
    if (b.abandoned) continue;
    b.value += buildingValue(b, city);
    const era = eraFor(b);
    if (era > (b.era || 0)) {
      b.era = era;
      changes.push({ kind: 'era', b, type: b.type, x: b.x, y: b.y, era });
    }
  }

  const demand = demandFactors(city);
  const chanceScale = GROWTH.BASE_CHANCE * (0.5 + city.happiness / 200);
  let sparePower = city.power.supply - city.power.demand;
  let spareWater = city.waterSupply.supply - city.waterSupply.demand;
  let grown = 0;

  // New buildings on zoned tiles with road access and utility coverage.
  for (let y = 0; y < MAP_H && grown < GROWTH.MAX_NEW_PER_DAY; y++) {
    for (let x = 0; x < MAP_W && grown < GROWTH.MAX_NEW_PER_DAY; x++) {
      const i = y * MAP_W + x;
      const z = city.zone[i];
      if (!z || city.footprint[i]) continue;
      // The growth draw, one per free zoned tile per day; a 2-tile house may
      // draw once more for its orientation (pickHouseSize).
      // The lot's demand: the city-wide factor, with the workforce floor
      // for a shop or factory lot with enough residents in reach (see
      // lotDemand). Residential lots take the factor as it is.
      const chance = chanceScale * (z === ZONE_IDS.residential ? demand[z] : lotDemand(city, x, y, z));
      const roll = rng();
      const types = ZONE_BUILDINGS[zoneName(z)];
      if (!types) continue;
      // The lot needs a power plant in reach and water from a connected pipe.
      if (!city.powerCover[i] || !city.waterLive[i]) continue;
      if (!roadAccess(city, x, y, 1, 1)) continue;
      const lv = city.landValue[i];
      // A residential lot may grow a house of 2 or 4 tiles; the shapes that
      // fit here decide the footprint and how often the lot grows (houseLot).
      const lot = z === ZONE_IDS.residential ? houseLot(city, x, y, lv, sparePower, spareWater) : null;
      // No house shape fits (the tile itself is water or road) or the spare
      // power and water cannot cover even one household: nothing grows here.
      if (z === ZONE_IDS.residential && !lot) continue;
      let type = null, s, size = null;
      // New lots start at density 1-2; the tallest buildings only replace
      // existing ones through the upgrade path below (and need high land value).
      for (let d = Math.min(2, maxDensityFor(lv)); d >= 1 && !type; d--) {
        s = BUILDINGS[types[d - 1]];
        if (!s) continue;
        if (d === 1 && lot) {
          // A house of 1, 2 or 4 tiles: it grows less often the bigger the
          // footprints that fit here are, so the zone fills as before. The
          // same draw, scaled to 0..1, picks the footprint.
          const houseChance = chance * lot.scale;
          if (roll >= houseChance) continue;
          size = pickHouseSize(lot, roll / houseChance, rng);
          type = types[0];
          continue;
        }
        if (roll >= chance) continue;
        if (-s.power > sparePower || waterDemand(s) > spareWater) continue;
        if (!fitsGrowth(city, x, y, s.w, s.h, z, 0)) continue;
        if (!roadAccess(city, x, y, s.w, s.h)) continue;
        type = types[d - 1];
      }
      if (!type) continue;
      const b = size ? insertBuilding(city, type, x, y, city.nextId++, null, size) : placeBuilding(city, type, x, y);
      if (!b) continue;
      sparePower -= powerNeed(b);
      spareWater -= waterNeed(b);
      grown += unitsOf(b); // a 2x2 house fills four lots of the day's budget
      changes.push({ kind: 'grown', b, type, x, y });
    }
  }

  // Upgrades: a well-served building on valuable land may become denser when
  // the larger footprint fits on its own lot plus adjacent unzoned/same-zone tiles.
  let upgraded = 0;
  for (const b of city.buildings.slice()) {
    if (upgraded >= GROWTH.MAX_UPGRADES_PER_DAY) break;
    const spec = BUILDINGS[b.type];
    if (!spec || spec.kind !== 'zone' || b.abandoned || b.density >= 3) continue;
    if (!b.powered || !b.watered || b.age < GROWTH.UPGRADE_MIN_AGE) continue;
    if (rng() >= GROWTH.UPGRADE_CHANCE) continue;
    const next = ZONE_BUILDINGS[spec.zone][b.density]; // density is 1-based
    const ns = BUILDINGS[next];
    if (!ns || b.landValue < GROWTH.MIN_LAND_VALUE[ns.density]) continue;
    // The grown building needs the power difference (a multi-tile house
    // draws power for each of its tiles, see powerNeed).
    if (-ns.power - powerNeed(b) > sparePower) continue;
    // An anchor may also swallow smaller same-zone buildings on the new
    // footprint (a house next door becomes part of the apartment block).
    const anchors = [];
    for (let dy = 0; dy <= ns.h - b.h; dy++) {
      for (let dx = 0; dx <= ns.w - b.w; dx++) {
        const ax = b.x - dx, ay = b.y - dy;
        const swallowed = absorbedBy(city, ax, ay, ns.w, ns.h, zoneId(spec.zone), b, ns.density);
        if (swallowed && roadAccess(city, ax, ay, ns.w, ns.h)) anchors.push([ax, ay, swallowed]);
      }
    }
    if (!anchors.length) continue;
    const [ax, ay, swallowed] = anchors[Math.floor(rng() * anchors.length)];
    if (!removeBuilding(city, b)) continue;
    for (const v of swallowed) {
      if (removeBuilding(city, v)) changes.push({ kind: 'demolished', b: v, type: v.type, x: v.x, y: v.y, merged: true });
    }
    // The grown building inherits the old one's ledger (value and era).
    const nb = insertBuilding(city, next, ax, ay, b.id, b);
    sparePower += ns.power + powerNeed(b); // negative: the difference between the two
    upgraded++;
    changes.push({ kind: 'levelup', b: nb, type: next, x: ax, y: ay, from: b.type });
  }

  return changes;
}

// ---------------------------------------------------------------------------
// Budget

// Is a loan being repaid? (A loan record with nothing left, or no months
// left, counts as repaid: the Game clears it at the month rollover.)
export function loanRunning(city) {
  const loan = city?.loan;
  return !!(loan && loan.left > 0 && loan.months > 0);
}

// A fresh loan record: what the city received (principal) and the debt it
// repays, the principal plus the interest, over `months` monthly payments.
export function makeLoan() {
  return { principal: LOAN_PRINCIPAL, left: LOAN_TOTAL, months: LOAN_MONTHS };
}

// The payment due at the end of this month: LOAN_PAYMENT, or what is left
// of the debt when that is less (the last payment); 0 without a loan.
export function loanPaymentOf(loan) {
  if (!loan || !(loan.left > 0) || !(loan.months > 0)) return 0;
  return Math.min(LOAN_PAYMENT, Math.round(loan.left));
}

// One month's repayment, applied by the Game at the month rollover after
// the payment was charged through the budget: the debt and the counter of
// payments left go down, and a loan that is repaid is gone (city.loan is
// null again, so a new one can be taken).
export function payLoanMonth(city) {
  const loan = city?.loan;
  if (!loan) return 0;
  const paid = loanPaymentOf(loan);
  loan.left = Math.max(0, Math.round(loan.left) - paid);
  loan.months = Math.max(0, loan.months - 1);
  if (loan.left <= 0 || loan.months <= 0) city.loan = null;
  return paid;
}

export function countRoads(city) {
  let n = 0;
  for (let i = 0; i < N; i++) n += city.road[i];
  return n;
}

// Taxes from residents and jobs (happier citizens pay more of their dues)
// minus the upkeep of buildings and roads and the monthly payment of a
// running loan (loanPayment, 0 when there is none). Does not change
// city.funds or the loan; the Game applies report.net at the month rollover
// and pays the loan down then (see Game._endOfMonth).
export function monthlyBudget(city, report) {
  let buildingUpkeep = 0;
  for (const b of city.buildings) {
    if (!b.abandoned) buildingUpkeep += BUILDINGS[b.type]?.upkeep || 0;
  }
  const roadUpkeep = ROAD_UPKEEP * countRoads(city);
  const taxFactor = 0.5 + city.happiness / 200;
  const taxes = Math.round((city.population * TAX_PER_PERSON + city.jobs * TAX_PER_JOB) * taxFactor);
  const upkeep = Math.round(buildingUpkeep + roadUpkeep);
  const loanPayment = loanPaymentOf(city.loan);
  const managerSalary = city.manager ? managerSpec(city.manager.id)?.salary || 0 : 0;
  const r = report || {};
  Object.assign(r, {
    income: taxes,
    expenses: upkeep + loanPayment + managerSalary,
    net: taxes - upkeep - loanPayment - managerSalary,
    taxes,
    upkeep,
    buildingUpkeep,
    roadUpkeep,
    loanPayment,
    // The salary of the manager in office (0 without one).
    managerSalary,
    // The payments still to come, for the "Loan (18 payments left)" row.
    loanPaymentsLeft: city.loan?.months ?? 0,
    funds: city.funds,
    population: city.population,
    jobs: city.jobs,
    happiness: city.happiness,
  });
  return r;
}
