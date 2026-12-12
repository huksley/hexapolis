// Ground tiles for the low poly renderer: grass, forest, sand, rock, water,
// roads, water pipes and zone strips, in the smooth isometric camera.
// Art direction: .agents/skills/lowpoly-iso/SKILL.md
//
//   drawTile(ctx, sx, sy, tile, zone, road, neighbors)
//          (sx, sy) = centre of the tile diamond in world px. tile = TILE.*;
//          zone = 0 | 1|2|3 | ZONE string; road = truthy; neighbors is the
//          bitmask of connected road tiles (1 = -ty, 2 = +tx, 4 = +ty, 8 = -tx).
//   drawTileShade(ctx, sx, sy, darkness)   night tint of one tile
//   setAnimTime(t)                         clock for the water waves
//   setGridVisible(on)                     faint tile outlines
//
// The ground is painted as flat diamonds with a gentle per-tile colour
// variation (two grass tones in a loose 2x2 pattern plus a deterministic
// jitter), so the map reads as a continuous lawn rather than a checkerboard.
// Forests are clusters of low poly trees drawn with the kit. Water is flat
// with a few slow drifting lighter polygons and a lighter rim toward the
// shore. Roads are asphalt diamonds with a curb on closed edges and a
// dashed centre line toward each connected neighbour.

import { TILE_W, TILE_H, TILE, ZONE, ZONE_COLOR } from '../sim/core.js';
import { C, ZONE_TINT, normalizeZone, SHADE } from './palette.js';
import { Mesh, hash01, shade } from './lowpoly.js';

const HW = TILE_W / 2; // 32
const HH = TILE_H / 2; // 16

let animTime = 0;
export function setAnimTime(t) { animTime = Number.isFinite(t) ? t : 0; }

let gridVisible = false;
export function setGridVisible(on) { gridVisible = !!on; }

// Sprite cache hook kept for the scene's call signature; the low poly tiles
// are cheap flat fills and are drawn directly.
export function setSprites() {}
export function spriteCount() { return 0; }

// A filled diamond centred at (sx, sy), optionally grown by `g` world px.
export function diamondPath(ctx, sx, sy, g = 0) {
  ctx.beginPath();
  ctx.moveTo(sx, sy - HH - g / 2);
  ctx.lineTo(sx + HW + g, sy);
  ctx.lineTo(sx, sy + HH + g / 2);
  ctx.lineTo(sx - HW - g, sy);
  ctx.closePath();
}
export function fillDiamond(ctx, sx, sy, color, g = 0) {
  diamondPath(ctx, sx, sy, g);
  ctx.fillStyle = color;
  ctx.fill();
}

// Per-tile grass tone: two tones in a loose pattern, plus jitter.
const GRASS_TONES = [C.grass, C.grassAlt, C.grassLight, C.grass, C.grassAlt, C.grassDark];
function grassTone(tx, ty) {
  const h = hash01(Math.imul(tx + 7, 73856093) ^ Math.imul(ty + 13, 19349663));
  const pattern = ((tx & 1) ^ (ty & 1)) ? 1 : 0;
  return GRASS_TONES[(pattern + (h < 0.12 ? 2 : h > 0.9 ? 5 : 0)) % GRASS_TONES.length];
}

// A tree cluster on a forest tile: two or three trees of different sizes.
const treeCache = new Map();
function forestTrees(seed) {
  let trees = treeCache.get(seed);
  if (!trees) {
    trees = [];
    const n = 2 + Math.floor(hash01(seed + 1) * 2); // 2 or 3
    for (let i = 0; i < n; i++) {
      const a = hash01(seed + 10 + i * 7), b = hash01(seed + 11 + i * 7);
      trees.push({
        x: (a - 0.5) * 0.7, y: (b - 0.5) * 0.7,
        size: 0.75 + hash01(seed + 20 + i * 3) * 0.4,
        colour: [C.foliage, C.foliageLight, C.foliageDark][i % 3],
      });
    }
    if (treeCache.size > 4096) treeCache.clear();
    treeCache.set(seed, trees);
  }
  return trees;
}

function drawForest(ctx, sx, sy, tx, ty) {
  fillDiamond(ctx, sx, sy, C.forest);
  const seed = Math.imul(tx + 3, 911) ^ Math.imul(ty + 5, 373);
  const trees = forestTrees(seed);
  // Back to front so the front trees overlap the ones behind.
  trees.sort((a, b) => (a.x + a.y) - (b.x + b.y));
  for (const t of trees) {
    const m = new Mesh();
    m.tree(t.x, t.y, t.size, t.colour);
    m.draw(ctx, sx + (t.x - t.y) * HW, sy + (t.x + t.y) * HH);
  }
}

// Water: flat with a lighter rim on the shore side and drifting wave polygons.
function drawWater(ctx, sx, sy, tx, ty) {
  fillDiamond(ctx, sx, sy, C.water);
  const seed = Math.imul(tx + 1, 73856093) ^ Math.imul(ty + 2, 19349663);
  const phase = animTime * 0.35;
  for (let i = 0; i < 2; i++) {
    const h = hash01(seed + i * 31);
    const dx = Math.sin(phase + h * 6.28) * 8;
    const x = sx + (h - 0.5) * 36 + dx, y = sy + (hash01(seed + 50 + i) - 0.5) * 14;
    ctx.fillStyle = i === 0 ? C.wave : C.waterDark;
    ctx.beginPath();
    ctx.moveTo(x - 7, y);
    ctx.lineTo(x, y - 2.5);
    ctx.lineTo(x + 7, y);
    ctx.lineTo(x, y + 2.5);
    ctx.closePath();
    ctx.fill();
  }
}

export const ROAD_STEP = Object.freeze({ 1: [2, -1], 2: [2, 1], 4: [-2, 1], 8: [-2, -1] });

export function drawRoad(ctx, sx, sy, neighbors = 0) {
  // Asphalt slightly inset from the tile, a curb on the edges that do not
  // connect to a neighbouring road.
  fillDiamond(ctx, sx, sy, C.curb);
  fillDiamond(ctx, sx, sy, C.road, -3);
  // Lane dashes toward each connected neighbour (a 2:1 staircase).
  ctx.fillStyle = C.lane;
  for (let b = 1; b < 16; b <<= 1) {
    if (!(neighbors & b)) continue;
    const [dx, dy] = ROAD_STEP[b];
    for (let i = 1; i <= 5; i++) {
      ctx.fillRect(sx + dx * i * 3 - 1.5, sy + dy * i * 1.5 - 0.75, 3, 1.5);
    }
  }
  if (!neighbors) ctx.fillRect(sx - 6, sy - 0.75, 12, 1.5);
}

// Water pipe on a tile: a 2:1 stepped line toward each connected neighbour
// and a junction square, drawn with round caps.
export function drawPipe(ctx, sx, sy, neighbors = 0) {
  ctx.strokeStyle = C.waterDeep;
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let b = 1; b < 16; b <<= 1) {
    if (!(neighbors & b)) continue;
    const [dx, dy] = ROAD_STEP[b];
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + dx * 8, sy + dy * 8);
  }
  if (!neighbors) { ctx.moveTo(sx - 6, sy); ctx.lineTo(sx + 6, sy); }
  ctx.stroke();
  ctx.fillStyle = C.wave;
  ctx.beginPath();
  ctx.arc(sx, sy, 2.5, 0, Math.PI * 2);
  ctx.fill();
}

// Draw one ground tile. See the header.
export function drawTile(ctx, sx, sy, tile, zone, road, neighbors) {
  const tx = Math.round((sx / HW + sy / HH) / 2), ty = Math.round((sy / HH - sx / HW) / 2);
  if (road) {
    drawRoad(ctx, sx, sy, neighbors || 0);
  } else {
    switch (tile) {
      case TILE.WATER: drawWater(ctx, sx, sy, tx, ty); break;
      case TILE.FOREST: drawForest(ctx, sx, sy, tx, ty); break;
      case TILE.SAND: fillDiamond(ctx, sx, sy, hash01(tx * 31 + ty) < 0.5 ? C.sand : C.sandDark); break;
      case TILE.ROCK: fillDiamond(ctx, sx, sy, hash01(tx * 17 + ty * 5) < 0.5 ? C.rock : C.rockLight); break;
      default: fillDiamond(ctx, sx, sy, grassTone(tx, ty));
    }
  }
  const z = normalizeZone(zone);
  if (z) {
    // Zone strip: a translucent band along the two upper edges.
    ctx.strokeStyle = ZONE_TINT[z];
    ctx.lineWidth = 3;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(sx - HW, sy);
    ctx.lineTo(sx, sy - HH);
    ctx.lineTo(sx + HW, sy);
    ctx.stroke();
  }
  if (gridVisible) {
    ctx.strokeStyle = C.grid;
    ctx.lineWidth = 1;
    diamondPath(ctx, sx, sy);
    ctx.stroke();
  }
}

export function drawTileDirect(ctx, sx, sy, tile, zone, road, neighbors) {
  drawTile(ctx, sx, sy, tile, zone, road, neighbors);
}

// Night tint of one tile (darkness 0..1), quantized colours from the palette.
export function drawTileShade(ctx, sx, sy, darkness) {
  const q = Math.max(0, Math.min(20, Math.round(darkness * 20)));
  if (!q) return;
  fillDiamond(ctx, sx, sy, SHADE[q], 1);
}

// Detail toggle (shadows and highlights). Kept for the scene's contract.
let detailOn = true;
export function setDetail(on) { detailOn = on !== false; }
export function detailEnabled() { return detailOn; }
