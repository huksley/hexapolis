// Ground tiles, roads, zoning strips and the tile grid.
//
// Every tile is a 32x16 art-pixel diamond (64x32 world units: the scene draws
// world units at half scale into the pixel backbuffer, 1 art px = 2 world
// units). Canvas path fills are always anti-aliased and a 2:1 edge cuts
// pixels at 25/75 %, so nothing here uses a path: a diamond is 16 scanline
// rows of 2, 6, 10 ... 30 pixels, every call an integer-aligned fillRect in
// even world units (px() below). Every colour comes from palette.js;
// test/palette.test.js rasterizes every variant and checks both facts.
//
// Art-pixel coordinates in this file are relative to the tile centre:
// x in [-16, 15], y in [-8, 7]; row r = y + 8 covers x ROW_X[r]..ROW_X[r]+ROW_W[r]-1.
import { TILE_W, TILE_H, TILE } from '../sim/core.js';
import { C, ZONE_TINT, SHADE, normalizeZone } from './palette.js';
import { hash01 } from './geometry.js';

export const ART_W = TILE_W / 2; // 32 art px per tile diamond
export const ART_H = TILE_H / 2; // 16

// Row r (0..15, top to bottom) of the diamond: first art pixel and width.
export const ROW_X = [];
export const ROW_W = [];
for (let r = 0; r < 16; r++) {
  const k = Math.min(r, 15 - r);
  ROW_X[r] = -(2 * k + 1);
  ROW_W[r] = 4 * k + 2;
}

let animTime = 0;
let gridVisible = false;

// Optional: call once per frame with the scene time (seconds) to animate the
// water waves. Without it the waves are static.
export function setAnimTime(t) {
  if (typeof t === 'number' && isFinite(t)) animTime = t;
}

export function setGridVisible(on) {
  gridVisible = !!on;
  if (sprites) sprites.clear(); // the grid is baked into the sprites
}

// Use the sprite cache (on in a browser). Tests turn it off to rasterize
// the rect calls; setSprites(false) also drops the cached canvases.
export function setSprites(on) {
  if (!on) { sprites = null; return; }
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
  if (!sprites) sprites = new Map();
}

// Fill a w x h block of art pixels at (dx, dy) art px from the tile centre.
// The absolute art position is rounded, so the rect always lands on whole
// art pixels even when the tile centre itself is fractional.
function px(ctx, sx, sy, dx, dy, w, h) {
  ctx.fillRect(
    2 * Math.round(sx / 2 + dx), 2 * Math.round(sy / 2 + dy),
    2 * Math.round(w), 2 * Math.round(h),
  );
}

function dot(ctx, sx, sy, color, dx, dy) {
  ctx.fillStyle = color;
  px(ctx, sx, sy, dx, dy, 1, 1);
}

// The full 32x16 diamond in one colour: 15 rects (the two middle rows share one).
export function fillDiamond(ctx, sx, sy, color) {
  ctx.fillStyle = color;
  for (let r = 0; r < 16; r++) {
    if (r === 8) continue;
    px(ctx, sx, sy, ROW_X[r], r - 8, ROW_W[r], r === 7 ? 2 : 1);
  }
}

// Tile index from the tile centre: iso centre -> (tx, ty) -> parity.
function tileParity(sx, sy) {
  const s = Math.round(sy / TILE_H * 2); // tx + ty
  const d = Math.round(sx / TILE_W * 2); // tx - ty
  const tx = (s + d) / 2, ty = (s - d) / 2;
  return { sum: s & 1, tx, ty };
}

function insideDiamond(dx, dy, margin = 0) {
  const r = dy + 8;
  if (r < 0 || r > 15) return false;
  const k = Math.min(r, 15 - r);
  return dx >= -(2 * k + 1) + margin && dx <= 2 * k - margin;
}

// Deterministic pseudo-random pixel inside the diamond, from a hash.
function speckle(key, i, margin) {
  const h1 = hash01(key + i * 7919), h2 = hash01(key + i * 104729 + 17);
  for (let attempt = 0; attempt < 6; attempt++) {
    const dx = Math.round((h1 - 0.5) * 26 + attempt * 3);
    const dy = Math.round((h2 - 0.5) * 12);
    if (insideDiamond(dx, dy, margin)) return [dx, dy];
  }
  return [0, 0];
}

// ---------- ground textures ----------

// Grass: 3-4 lighter single pixels and 2 darker ones per tile, in a pattern
// that repeats every 2 x 2 tiles (variant = (tx & 1) | (ty & 1) << 1).
const GRASS_TEX = [
  { l: [[-9, -2], [2, -5], [8, 2], [-3, 5]], d: [[-5, 1], [5, -1]] },
  { l: [[-7, -4], [4, -3], [-1, 3], [10, 0]], d: [[1, 0], [-10, 0]] },
  { l: [[-4, -5], [7, -4], [-8, 2], [3, 4]], d: [[6, 1], [-1, -2]] },
  { l: [[-11, -1], [1, -6], [5, 1], [-6, 4]], d: [[9, -2], [-2, 2]] },
];

function drawGrass(ctx, sx, sy, key, tx, ty) {
  const light = (tx + ty) & 1; // checkerboard: every other tile is grassAlt
  fillDiamond(ctx, sx, sy, light ? C.grassAlt : C.grass);
  const tex = GRASS_TEX[((tx & 1) | ((ty & 1) << 1)) & 3]; // repeats every 2 x 2 tiles
  const lc = light ? C.grass : C.grassLight;
  ctx.fillStyle = lc;
  for (const [dx, dy] of tex.l) px(ctx, sx, sy, dx, dy, 1, 1);
  ctx.fillStyle = C.grassDark;
  for (const [dx, dy] of tex.d) px(ctx, sx, sy, dx, dy, 1, 1);
  return key;
}

function drawFlowers(ctx, sx, sy, key, tx, ty) {
  const light = (tx + ty) & 1;
  fillDiamond(ctx, sx, sy, light ? C.grassAlt : C.grass);
  for (let i = 0; i < 4; i++) {
    const [dx, dy] = speckle(key, i, 2);
    dot(ctx, sx, sy, C.flowers[i % C.flowers.length], dx, dy);
  }
}

// Forest: darker ground, one canopy blob per tile (a pixel-art sphere lit
// from the upper left), a trunk and its shadow on the ground toward the
// lower right. The canopy may rise past the tile's top vertex: tiles in
// front are drawn later, so the occlusion stays right.
const CANOPY = [ // [dy, x0, x1, litWidth] relative to the canopy centre
  [-4, -2, 1, 4],
  [-3, -4, 3, 5],
  [-2, -6, 5, 8],
  [-1, -6, 5, 7],
  [0, -5, 4, 6],
  [1, -4, 3, 4],
  [2, -2, 1, 2],
];

function drawForest(ctx, sx, sy, key) {
  fillDiamond(ctx, sx, sy, C.forest);
  const jx = Math.floor(hash01(key) * 7) - 3; // jitter, whole pixels
  const cy = -4;
  // ground speckles and the trunk shadow (light from the upper left)
  ctx.fillStyle = C.forestDark;
  const [ax, ay] = speckle(key, 3, 2);
  px(ctx, sx, sy, ax, ay, 2, 1);
  const [bx, by] = speckle(key, 5, 2);
  px(ctx, sx, sy, bx, by, 1, 1);
  ctx.fillStyle = C.foliageDark;
  px(ctx, sx, sy, jx + 1, cy + 6, 2, 1);
  px(ctx, sx, sy, jx + 3, cy + 7, 2, 1);
  // trunk
  ctx.fillStyle = C.trunk;
  px(ctx, sx, sy, jx - 1, cy + 3, 2, 3);
  // canopy: mid tone, lit upper-left part, dark lower-right rim, highlight rim
  for (const [dy, x0, x1, lit] of CANOPY) {
    ctx.fillStyle = C.forest;
    px(ctx, sx, sy, jx + x0, cy + dy, x1 - x0 + 1, 1);
    ctx.fillStyle = C.forestLight;
    px(ctx, sx, sy, jx + x0, cy + dy, Math.min(lit, x1 - x0 + 1), 1);
    ctx.fillStyle = C.forestDark;
    px(ctx, sx, sy, jx + x0 + lit, cy + dy, x1 - x0 + 1 - lit, 1);
  }
  ctx.fillStyle = C.forestLight;
  px(ctx, sx, sy, jx - 2, cy - 4, 2, 1);
  px(ctx, sx, sy, jx - 4, cy - 3, 2, 1);
  px(ctx, sx, sy, jx - 6, cy - 2, 2, 1);
}

function drawSand(ctx, sx, sy, key) {
  fillDiamond(ctx, sx, sy, C.sand);
  ctx.fillStyle = C.sandDark;
  for (let i = 0; i < 3; i++) {
    const [dx, dy] = speckle(key, i, 2);
    px(ctx, sx, sy, dx, dy, 2, 1);
  }
}

function drawRock(ctx, sx, sy, key) {
  fillDiamond(ctx, sx, sy, C.rock);
  ctx.fillStyle = C.rockDark;
  for (let i = 0; i < 2; i++) {
    const [dx, dy] = speckle(key, i, 2);
    px(ctx, sx, sy, dx, dy, 2, 1);
  }
  const [dx, dy] = speckle(key, 7, 2);
  dot(ctx, sx, sy, C.rockDark, dx, dy);
  const [lx, ly] = speckle(key, 9, 2);
  dot(ctx, sx, sy, C.rockLight, lx, ly);
  const [mx, my] = speckle(key, 11, 2);
  dot(ctx, sx, sy, C.rockLight, mx, my);
}

// Water: flat, two static darker ripples and two 4-5 px light wave dashes
// that drift left and right (whole pixels) with animTime.
function drawWater(ctx, sx, sy, key) {
  fillDiamond(ctx, sx, sy, C.water);
  ctx.fillStyle = C.waterDark;
  const [ax, ay] = speckle(key, 2, 2);
  px(ctx, sx, sy, ax, ay, 2, 1);
  const [bx, by] = speckle(key, 4, 2);
  px(ctx, sx, sy, bx, by, 1, 1);
  ctx.fillStyle = C.wave;
  const p1 = hash01(key + 31) * 6.283, p2 = hash01(key + 37) * 6.283;
  const d1 = Math.round(Math.sin(animTime * 1.3 + p1) * 2);
  const d2 = Math.round(Math.cos(animTime * 1.1 + p2) * 2);
  px(ctx, sx, sy, -8 + d1, -3, 5, 1);
  px(ctx, sx, sy, 2 + d2, 3, 4, 1);
}

function drawGround(ctx, sx, sy, tile, key, tx, ty) {
  switch (tile) {
    case TILE.WATER: return drawWater(ctx, sx, sy, key);
    case TILE.FOREST: return drawForest(ctx, sx, sy, key);
    case TILE.SAND: return drawSand(ctx, sx, sy, key);
    case TILE.ROCK: return drawRock(ctx, sx, sy, key);
    case TILE.FLOWERS: return drawFlowers(ctx, sx, sy, key, tx, ty);
    default: return drawGrass(ctx, sx, sy, key, tx, ty);
  }
}

// ---------- roads ----------

// Neighbour bitmask (1 = N / ty-1, 2 = E / tx+1, 4 = S / ty+1, 8 = W / tx-1)
// and the 2:1 art-pixel step from the tile centre toward that neighbour.
export const ROAD_STEP = Object.freeze({ 1: [2, -1], 2: [2, 1], 4: [-2, 1], 8: [-2, -1] });

function countBits(n) {
  let c = 0;
  for (let b = 1; b < 16; b <<= 1) if (n & b) c++;
  return c;
}

// Asphalt diamond with a 1 px lighter curb on the edges that do not connect
// to a neighbouring road, a dashed yellow centre line toward each connected
// neighbour (junctions of 3+ roads are plain asphalt).
export function drawRoad(ctx, sx, sy, neighbors) {
  const n = neighbors | 0;
  const bits = countBits(n);
  const rowFlags = (r) => { // rows 0-7 border N (right) and W (left), 8-15 E (right) and S (left)
    const upper = r < 8;
    return [!(n & (upper ? 8 : 4)), !(n & (upper ? 1 : 2))];
  };
  const merged = rowFlags(7)[0] === rowFlags(8)[0] && rowFlags(7)[1] === rowFlags(8)[1];
  for (let r = 0; r < 16; r++) {
    if (r === 8 && merged) continue; // drawn with row 7
    const [leftCurb, rightCurb] = rowFlags(r);
    // Rows 7 and 8 are both 30 px wide: one rect when their curbs agree.
    const h = r === 7 && merged ? 2 : 1;
    const x0 = ROW_X[r], w = ROW_W[r];
    const ax = x0 + (leftCurb ? 1 : 0);
    const aw = w - (leftCurb ? 1 : 0) - (rightCurb ? 1 : 0);
    if (leftCurb || rightCurb) {
      ctx.fillStyle = C.curb;
      px(ctx, sx, sy, x0, r - 8, w, h);
    }
    ctx.fillStyle = C.road;
    px(ctx, sx, sy, ax, r - 8, aw, h);
  }
  if (bits > 0 && bits < 3) {
    ctx.fillStyle = C.lane;
    px(ctx, sx, sy, 0, 0, 1, 1);
    for (let b = 1; b < 16; b <<= 1) {
      if (!(n & b)) continue;
      const [dx, dy] = ROAD_STEP[b];
      px(ctx, sx, sy, dx, dy, 1, 1);
    }
  }
}

// ---------- public drawing ----------

// ---------- sprite cache (browser only) ----------
//
// A full map is thousands of tiles per frame and a diamond is 15-45 rects,
// so in the browser each tile variant is rendered once by drawTileDirect
// into a small canvas (32x20 art px, the tile centre at (16, 12): room for
// a forest canopy rising above the tile) and blitted with one drawImage.
// The cache is built by the same code the tests rasterize, so the two
// paths cannot diverge. Water animates and stays on the direct path.
let sprites = typeof document !== 'undefined' && typeof document.createElement === 'function' ? new Map() : null; // key -> canvas
const SPRITE_W = 32, SPRITE_H = 20, SPRITE_CX = 16, SPRITE_CY = 12;

// Sprite key: tile, zone, grid, tuft variant (2x2 repeat) and one of 4
// hash buckets for the speckles / canopy jitter. Roads are not cached
// (16 masks, and their rects are cheap); water animates.
function spriteKey(tile, zone, grid, variant, bucket) {
  return tile + '|' + (zone || 0) + '|' + (grid ? 1 : 0) + '|' + variant + '|' + bucket;
}

function spriteFor(tile, zone, grid, variant, bucket) {
  const k = spriteKey(tile, zone, grid, variant, bucket);
  let cv = sprites.get(k);
  if (!cv) {
    cv = document.createElement('canvas');
    cv.width = SPRITE_W; cv.height = SPRITE_H;
    const c = cv.getContext('2d');
    c.imageSmoothingEnabled = false;
    c.setTransform(0.5, 0, 0, 0.5, 0, 0); // drawTileDirect works in world units
    // A seed whose hash lands in the bucket: try a few keys.
    let seed = bucket * 7919 + 1;
    while (Math.floor(hash01(seed) * 4) !== bucket) seed += 1013;
    drawTileDirect(c, SPRITE_CX * 2, SPRITE_CY * 2, tile, zone, false, 0, seed, variant);
    sprites.set(k, cv);
  }
  return cv;
}

// Draw one ground tile. (sx, sy) = centre of the tile diamond in world
// units; `zone` = 0/1/2/3 or a ZONE string; `road` = truthy for asphalt;
// `neighbors` = road neighbour bitmask (optional: unknown = plain asphalt).
export function drawTile(ctx, sx, sy, tile, zone, road, neighbors) {
  const n = road && neighbors === undefined ? 0 : neighbors;
  if (sprites && tile !== TILE.WATER && !road) {
    const key = Math.imul(Math.round(sx), 73856093) ^ Math.imul(Math.round(sy), 19349663);
    const { tx, ty } = tileParity(sx, sy);
    const cv = spriteFor(tile, zone, gridVisible, (tx & 1) | ((ty & 1) << 1), Math.floor(hash01(key) * 4));
    ctx.drawImage(cv, sx - 2 * SPRITE_CX, sy - 2 * SPRITE_CY, 2 * SPRITE_W, 2 * SPRITE_H);
    return;
  }
  drawTileDirect(ctx, sx, sy, tile, zone, road, n);
}

// Number of cached sprites (for checks); resets with setGridVisible.
export function spriteCount() { return sprites ? sprites.size : 0; }

// The reference drawing path: rects only, used by the tests' rasterizer
// and by the sprite cache.
export function drawTileDirect(ctx, sx, sy, tile, zone, road, neighbors, seed, variant) {
  const key = seed === undefined ? Math.imul(Math.round(sx), 73856093) ^ Math.imul(Math.round(sy), 19349663) : seed;
  if (road) {
    drawRoad(ctx, sx, sy, neighbors === undefined ? 0 : neighbors);
  } else {
    const { tx, ty } = tileParity(sx, sy);
    // variant: the tuft pattern (tx&1 | ty&1<<1); the cache passes it in
    const vX = variant === undefined ? tx : variant & 1, vY = variant === undefined ? ty : (variant >> 1) & 1;
    drawGround(ctx, sx, sy, tile, key, vX, vY);
    const z = normalizeZone(zone);
    if (z) {
      // 2 px strip along the two upper edges
      ctx.fillStyle = ZONE_TINT[z];
      px(ctx, sx, sy, ROW_X[0], -8, 2, 1);
      for (let r = 1; r < 8; r++) {
        px(ctx, sx, sy, ROW_X[r], r - 8, 2, 1);
        px(ctx, sx, sy, ROW_X[r] + ROW_W[r] - 2, r - 8, 2, 1);
      }
    }
  }
  if (gridVisible) {
    // 1 px diamond outline
    ctx.fillStyle = C.grid;
    px(ctx, sx, sy, ROW_X[0], -8, 2, 1);
    px(ctx, sx, sy, ROW_X[15], 7, 2, 1);
    for (let r = 1; r < 15; r++) {
      px(ctx, sx, sy, ROW_X[r], r - 8, 1, 1);
      px(ctx, sx, sy, ROW_X[r] + ROW_W[r] - 1, r - 8, 1, 1);
    }
  }
}

// Night tint over one tile: the same scanline rows as the tile, so the
// shade covers exactly the diamond. darkness 0..1. In a browser the 21
// levels are cached as one sprite each (one drawImage per tile).
const shadeSprites = typeof document !== 'undefined' && typeof document.createElement === 'function' ? [] : null;
export function drawTileShade(ctx, sx, sy, darkness) {
  if (!(darkness > 0)) return;
  const i = Math.min(SHADE.length - 1, Math.round(darkness * (SHADE.length - 1)));
  if (!shadeSprites) { fillDiamond(ctx, sx, sy, SHADE[i]); return; }
  let cv = shadeSprites[i];
  if (!cv) {
    cv = document.createElement('canvas');
    cv.width = 32; cv.height = 16;
    const c = cv.getContext('2d');
    c.setTransform(0.5, 0, 0, 0.5, 0, 0);
    fillDiamond(c, 32, 16, SHADE[i]);
    shadeSprites[i] = cv;
  }
  ctx.drawImage(cv, sx - 32, sy - 16, 64, 32);
}
