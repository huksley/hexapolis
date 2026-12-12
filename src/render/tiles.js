// Terrain tiles — part of the renderer split out of draw.js (see draw.js for
// the public contracts). 
import { TILE_W, TILE_H, TILE, ZONE, ZONE_COLOR } from '../sim/core.js';
import { C, ZONE_TINT, SHADE, normalizeZone } from './palette.js';
import { px, py, quad, tri, blob, blobPath, tree, hash01, groundShadow } from './geometry.js';

const HALF_W = TILE_W / 2; // 32
const HALF_H = TILE_H / 2; // 16
const TAU = Math.PI * 2;

let animTime = 0;

// Optional: call once per frame with the scene time (seconds) to animate
// water ripples. Without it the ripples are static.
export function setAnimTime(t) {
  if (typeof t === 'number' && isFinite(t)) animTime = t;
}

function diamondPath(ctx, sx, sy) {
  ctx.beginPath();
  ctx.moveTo(sx, sy - HALF_H);
  ctx.lineTo(sx + HALF_W, sy);
  ctx.lineTo(sx, sy + HALF_H);
  ctx.lineTo(sx - HALF_W, sy);
  ctx.closePath();
}

function fillDiamond(ctx, sx, sy, fill) {
  ctx.fillStyle = fill;
  diamondPath(ctx, sx, sy);
  ctx.fill();
}

// Draw one ground tile. See the header for the arguments.
export function drawTile(ctx, sx, sy, tile, zone, road, neighbors) {
  const key = Math.imul(Math.round(sx), 73856093) ^ Math.imul(Math.round(sy), 19349663);
  let base;
  switch (tile) {
    case TILE.WATER: base = C.water; break;
    case TILE.FOREST: base = C.forest; break;
    case TILE.SAND: base = C.sand; break;
    case TILE.ROCK: base = C.rock; break;
    case TILE.FLOWERS: base = C.grass; break;
    default: base = (Math.round(sy / HALF_H) & 1) ? C.grassAlt : C.grass; break; // checker
  }
  fillDiamond(ctx, sx, sy, base);

  switch (tile) {
    case TILE.WATER: {
      // Two light ripples per tile, jittered per tile and drifting slowly.
      const j = hash01(key) * 16 - 8;
      const drift = Math.sin(animTime * 1.3 + hash01(key + 1) * TAU) * 2;
      ctx.fillStyle = C.wave;
      ctx.fillRect(sx - 13 + j + drift, sy - 4, 9, 1);
      ctx.fillRect(sx + 1 - j * 0.5 - drift, sy + 3, 6, 1);
      break;
    }
    case TILE.FOREST: {
      // Three small canopies per tile: a dark blob plus a lighter highlight.
      const j0 = hash01(key) * 6, j1 = hash01(key + 1) * 6, j2 = hash01(key + 2) * 6;
      // Both layers are single paths with three hexagons each: two fills.
      ctx.fillStyle = C.forestDark;
      ctx.beginPath();
      blobPath(ctx, sx - 12 + j0, sy - 6, 5.5);
      blobPath(ctx, sx + 5 + j1, sy - 10, 5.5);
      blobPath(ctx, sx - 4 + j2, sy + 2, 5.5);
      ctx.fill();
      ctx.fillStyle = C.forestLight;
      ctx.beginPath();
      blobPath(ctx, sx - 13.5 + j0, sy - 7.5, 3);
      blobPath(ctx, sx + 3.5 + j1, sy - 11.5, 3);
      blobPath(ctx, sx - 5.5 + j2, sy + 0.5, 3);
      ctx.fill();
      break;
    }
    case TILE.SAND: {
      const j0 = hash01(key) * 30 - 15, j1 = hash01(key + 1) * 30 - 15;
      ctx.fillStyle = C.sandDark;
      ctx.fillRect(sx + j0, sy + hash01(key + 2) * 10 - 5, 2, 1);
      ctx.fillRect(sx + j1, sy + hash01(key + 3) * 10 - 5, 2, 1);
      break;
    }
    case TILE.ROCK: {
      // Two facets: a lit top-left plane and a dark lower-right one.
      tri(ctx, sx, sy - HALF_H, sx + HALF_W, sy, sx + 6, sy - 2, C.rockLight);
      tri(ctx, sx + HALF_W, sy, sx, sy + HALF_H, sx + 2, sy + 3, C.rockDark);
      break;
    }
    case TILE.FLOWERS: {
      // Four colored dots inside the diamond.
      for (let i = 0; i < 4; i++) {
        const dx = (hash01(key + i * 2) - 0.5) * 36;
        const dy = (hash01(key + i * 2 + 1) - 0.5) * 16;
        if (Math.abs(dx) / HALF_W + Math.abs(dy) / HALF_H > 0.85) continue;
        ctx.fillStyle = C.flowers[(hash01(key + 9 + i) * C.flowers.length) | 0];
        ctx.fillRect(sx + dx, sy + dy, 2, 2);
      }
      break;
    }
    default: break;
  }

  // Zoning: translucent tint plus four small squares along the edges.
  const z = normalizeZone(zone);
  if (z) {
    fillDiamond(ctx, sx, sy, ZONE_TINT[z]);
    ctx.fillStyle = ZONE_COLOR[z];
    ctx.fillRect(sx - 13, sy - 8, 3, 3);
    ctx.fillRect(sx + 10, sy - 8, 3, 3);
    ctx.fillRect(sx - 13, sy + 5, 3, 3);
    ctx.fillRect(sx + 10, sy + 5, 3, 3);
  }

  if (road) {
    // Curb (full diamond) + inset asphalt.
    fillDiamond(ctx, sx, sy, C.curb);
    quad(ctx, sx, sy - 13, sx + 26, sy, sx, sy + 13, sx - 26, sy, C.asphalt);
    ctx.fillStyle = C.lane;
    if (neighbors) {
      ctx.beginPath();
      if (neighbors & 10) { // east or west: dash along the a (+tx) axis
        quadPath(ctx, px(sx, -0.3, -0.04), py(sy, -0.3, -0.04, 0), px(sx, 0.3, -0.04), py(sy, 0.3, -0.04, 0),
          px(sx, 0.3, 0.04), py(sy, 0.3, 0.04, 0), px(sx, -0.3, 0.04), py(sy, -0.3, 0.04, 0));
      }
      if (neighbors & 5) { // north or south: dash along the b (+ty) axis
        quadPath(ctx, px(sx, -0.04, -0.3), py(sy, -0.04, -0.3, 0), px(sx, -0.04, 0.3), py(sy, -0.04, 0.3, 0),
          px(sx, 0.04, 0.3), py(sy, 0.04, 0.3, 0), px(sx, 0.04, -0.3), py(sy, 0.04, -0.3, 0));
      }
      ctx.fill();
    } else {
      // No neighbor info: a center dot tiles as a dashed line in any direction.
      ctx.fillRect(sx - 2, sy - 1, 4, 2);
    }
  }

  // Tile outline so the grid reads (optional: see setGridVisible).
  if (gridVisible) {
    ctx.strokeStyle = C.outline;
    ctx.lineWidth = 1;
    diamondPath(ctx, sx, sy);
    ctx.stroke();
  }
}

// Faint tile outlines on/off (player setting "Tile grid"). Off by default;
// the checkerboard already separates the tiles.
let gridVisible = false;
export function setGridVisible(on) {
  gridVisible = !!on;
}


// Adds a quadrilateral to the current path (no fill).
function quadPath(ctx, x1, y1, x2, y2, x3, y3, x4, y4) {
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x3, y3);
  ctx.lineTo(x4, y4);
  ctx.closePath();
}

// Darken one tile diamond by darkness 0..1 (day/night helper for the scene).
export function drawTileShade(ctx, sx, sy, darkness) {
  if (!(darkness > 0)) return;
  const i = darkness >= 1 ? 20 : Math.round(darkness * 20);
  fillDiamond(ctx, sx, sy, SHADE[i]);
}

// ---------------------------------------------------------------------------
// Buildings
