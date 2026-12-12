// Scene: canvas, camera (pan/zoom), render order and input -> game commands.
// Owned by the scene agent. See PLAN.md §Renderer.
//
// Coordinate spaces
//   world   iso screen space from isoToScreen() in core.js, at zoom 1
//   screen  CSS pixels inside the canvas (clientX - canvas rect left)
//   tile    integer grid coordinates. The diamond of tile (tx,ty) is centered
//           on isoToScreen(tx,ty) and covers the unit square around it, so the
//           tile under a world point is round() of its fractional iso coords.
//
// Rendering order (painter's algorithm, back to front)
//   1. sky/sea background (screen space)
//   2. ground tiles, row by row (ty, then tx), only those inside the viewport
//   3. data-view overlay tint (scene.overlay), under the buildings
//   4. buildings sorted by x + y + h (footprint), sprites drawn by draw.js
//   5. traffic agents
//   6. selection outline, hover diamond and tool preview
//
// Input
//   left drag   tool command on pointerup (click -> one tile, rect -> zoneRect
//               or bulldozeRect, line -> buildRoadLine / zoneLine)
//   wheel       zoom 0.5..2 around the cursor
//   middle or right drag, Space + left drag, or a 'pan' tool: camera pan
//   arrows/WASD pan, +/- zoom, 1..9 and 0 pick tools, Escape deselects
//
// Pixel grid (art direction: .agents/skills/pixel-art-iso/SKILL.md). The
// world is drawn into a low-resolution backbuffer where 1 art pixel is
// 2 world units (a tile diamond is 32x16 art px) and blitted to the canvas
// with imageSmoothingEnabled = false at an INTEGER scale, so a pixel is
// always a square of k x k device pixels. camera.zoom is that integer
// art scale in CSS px (1, 2 or 3): at zoom 2 a tile is 64x32 CSS px. The
// camera translation is rounded to whole art pixels, so nothing shimmers.
//
//   world   iso screen space from isoToScreen() in core.js; 1 art px = 2 units
//   art     backbuffer pixels: art = world / 2 + (ox, oy)
//   screen  CSS pixels inside the canvas (clientX - canvas rect left)
//   tile    integer grid coordinates. The diamond of tile (tx,ty) is centered
//           on isoToScreen(tx,ty) and covers the unit square around it, so the
//           tile under a world point is round() of its fractional iso coords.
//
// Sprites draw in world units (the scene sets the half-scale transform); a
// sprite coordinate is crisp when it is an even number of world units.
//
// Rendering order (painter's algorithm, back to front)
//   1. sky/sea background (screen space)
//   2. ground tiles, row by row (ty, then tx), only those inside the viewport
//   3. data-view overlay tint (scene.overlay), under the buildings
//   4. buildings sorted by x + y + h (footprint), sprites drawn by draw.js
//   5. traffic agents
//   6. selection outline, hover diamond and tool preview
//
// Input
//   left drag   tool command on pointerup (click -> one tile, rect -> zoneRect
//               or bulldozeRect, line -> buildRoadLine / zoneLine)
//   wheel       zoom 1..3 around the cursor
//   middle or right drag, Space + left drag, or a 'pan' tool: camera pan
//   arrows/WASD pan, +/- zoom, 1..9 and 0 pick tools, Escape deselects
//
// The module is DOM-free apart from the canvas and window listeners it binds,
// so tests drive it with a fake canvas and synthetic events.

import * as draw from './draw.js';
import { fillDiamond, ROAD_STEP } from './tiles.js';
import { C } from './palette.js';
import * as cityMod from '../sim/city.js';
import {
  isoToScreen, screenToIso, TILE_W, TILE_H, MAP_W, MAP_H, TILE, TOOLS, toolForKey, BUILDINGS, ZONE_COLOR, TICKS_PER_DAY,
} from '../sim/core.js';

// Integer art scales: 1 art px = zoom CSS px.
export const ZOOM_MIN = 1;
export const ZOOM_MAX = 3;
export const ZOOM_DEFAULT = 2;
// Wheel travel (pixels of deltaY) for one zoom step; a mouse notch is 100.
export const WHEEL_STEP = 100;

export const OVERLAYS = Object.freeze(['none', 'power', 'water', 'landvalue', 'pollution', 'fire', 'police', 'traffic']);

// Legend colours for the data views (the tint drawn on a tile is this colour
// with an alpha that grows with the tile's value). Exported for the HUD.
export const OVERLAY_COLORS = Object.freeze({
  none: '#9aa7b5',
  power: '#ffd84d',
  water: '#4db8ff',
  landvalue: '#58e07a',
  pollution: '#d9503a',
  fire: '#ff7a3d',
  police: '#5b8cff',
  traffic: '#ff4d6d',
});

// Per-tile city fields probed for each data view; the first array-like field
// of length MAP_W*MAP_H wins. A name ending in '.x' reads city.x[name].
// Names agreed with the sim: powerCover, waterCover, landValue, pollution and
// serviceCover.fire / serviceCover.police (the latter via the '.x' form).
export const OVERLAY_FIELDS = Object.freeze({
  power: ['powerCover', 'powerGrid', 'powered', 'powerCoverage', 'powerMap'],
  water: ['waterCover', 'watered', 'waterCoverage'],
  landvalue: ['landValue', 'landvalue'],
  pollution: ['pollution'],
  fire: ['.fire', 'fireCoverage', 'fireCover', 'fire'],
  police: ['.police', 'policeCoverage', 'policeCover', 'police'],
  traffic: ['traffic', 'trafficDensity', 'congestion'],
});

const HW = TILE_W / 2;
const HH = TILE_H / 2;
const SKY = '#153350'; // sea around the map
const HOVER_COLOR = 'rgba(255, 255, 255, 0.95)';
const SELECT_COLOR = '#ffd84d';
const FIT_COLOR = 'rgba(80, 230, 120, 0.45)';
const BLOCKED_COLOR = 'rgba(240, 70, 70, 0.45)';
const LINE_COLOR = 'rgba(230, 230, 230, 0.4)';
// Tall sprites reach up from their base; keep buildings whose base is this
// many tiles behind the viewport so their roofs still show.
const SPRITE_MARGIN = Math.ceil(240 / TILE_H);
const PAN_SPEED = 560; // CSS pixels per second for keyboard panning
const KEY_PAN = Object.freeze({
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
  a: [-1, 0], d: [1, 0], w: [0, -1], s: [0, 1],
});

const TOOL_BY_ID = new Map(TOOLS.map((t) => [t.id, t]));
const WORLD_BOUNDS = Object.freeze({
  minX: -MAP_H * HW, maxX: MAP_W * HW,
  minY: -HH, maxY: (MAP_W + MAP_H - 1) * HH,
});

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
// clamp() for a range that may be empty (lo > hi): use its midpoint then.
const clampRange = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : clamp(v, lo, hi));
const inMap = (x, y) => x >= 0 && y >= 0 && x < MAP_W && y < MAP_H;

// All tiles on the 8-connected Bresenham line from (x0,y0) to (x1,y1),
// inclusive. Used for the road preview; the sim draws the actual road.
export function tileLine(x0, y0, x1, y1) {
  const pts = [];
  let x = x0, y = y0;
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    pts.push([x, y]);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
  }
  return pts;
}

function isTextInput(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || '');
}

function claimKey(ev) {
  ev.__claimed = true; // the HUD backs off keys the scene handled
  if (typeof ev.preventDefault === 'function') ev.preventDefault();
}

export class Scene {
  constructor(canvas, game, bus) {
    this.canvas = canvas;
    this.game = game;
    this.bus = bus;
    this.ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    this.camera = { x: 0, y: 0, zoom: ZOOM_DEFAULT }; // world point at the viewport centre; integer art scale
    this.tool = 'inspect';
    this.overlay = 'none';
    this.hover = { x: -1, y: -1 }; // tile under the cursor, (-1,-1) off-map
    this.selected = null; // { x, y } tile picked with the inspect tool
    this.night = 0; // current darkness 0..1 (see nightAmount)
    this.nightOverride = null; // set with setNightOverride for tests/previews
    this.frameCount = 0;
    // Sprite/tile renderer (src/render/draw.js). Tests may replace it with
    // a counting adapter; the scene only relies on the functions existing.
    this._draw = draw;
    this.time = 0; // last frame time in ms (from frame())
    this.dragging = false; // a tool drag is in progress
    this.panning = false; // a camera drag is in progress
    // Pixel backbuffer (see the header): canvas, its context, and the last
    // art transform used by render(): k device px per art px, (ox, oy) art
    // px offset of the world origin.
    this._bb = null;
    this._bbCtx = null;
    this._k = ZOOM_DEFAULT;
    this._ox = 0;
    this._oy = 0;
    this._wheel = 0; // accumulated wheel travel toward the next zoom step

    this._dpr = 1;
    this._vw = 1;
    this._vh = 1;
    this._pointer = null; // last pointer position in canvas CSS px
    this._drag = null;
    this._pan = null;
    this._keys = new Set();
    this._space = false;
    this._lastTime = null;
    this._offs = [];

    this._bind();
    this.resize();
    this.centerOn((MAP_W - 1) / 2, (MAP_H - 1) / 2);
  }
  // Switch to another game (new game / load): keeps camera and settings.
  setGame(game) {
    this.game = game;
    this.hover.x = -1; this.hover.y = -1;
  }


  // ---------- public API ----------

  // Set the active tool (id or TOOLS entry). Does not emit; selectTool() does.
  setTool(tool) {
    const id = typeof tool === 'string' ? tool : tool && tool.id;
    if (!id || id === this.tool) return;
    this.tool = id;
    this._drag = null;
    this.dragging = false;
    if (id !== 'inspect') this.selected = null;
  }

  // Keyboard shortcut entry point: switches the tool and tells the HUD.
  selectTool(tool) {
    const id = typeof tool === 'string' ? tool : tool && tool.id;
    if (!TOOL_BY_ID.has(id)) return;
    this.setTool(id);
    if (this.bus && typeof this.bus.emit === 'function') this.bus.emit('tool', { tool: id });
  }

  setOverlay(name) {
    this.overlay = OVERLAYS.includes(name) ? name : 'none';
  }

  // Put the given tile at the centre of the viewport.
  centerOn(tx, ty) {
    const p = isoToScreen(tx, ty);
    this.camera.x = p.x;
    this.camera.y = p.y;
    this._clampCamera();
    this._updateHover();
  }

  // The canvas may be laid out (or re-laid-out) after construction, so
  // every frame checks whether its CSS size changed.
  _syncSize() {
    const canvas = this.canvas;
    if (!canvas) return;
    if ((canvas.clientWidth || 0) !== this._vw || (canvas.clientHeight || 0) !== this._vh) this.resize();
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    if (dpr !== this._dpr) this.resize();
  }

  // Match the canvas backing store to its CSS size (times devicePixelRatio).
  resize() {
    const canvas = this.canvas;
    if (!canvas) return;
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    let cw = canvas.clientWidth || 0;
    let ch = canvas.clientHeight || 0;
    if (!cw || !ch) { // not laid out yet: fall back to the current backing store
      const old = this._dpr || 1;
      cw = cw || (canvas.width ? canvas.width / old : 1);
      ch = ch || (canvas.height ? canvas.height / old : 1);
    }
    this._dpr = dpr;
    this._vw = Math.max(1, cw);
    this._vh = Math.max(1, ch);
    const w = Math.max(1, Math.round(this._vw * dpr));
    const h = Math.max(1, Math.round(this._vh * dpr));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
  }

  // Main-loop entry: pans with the keyboard, renders, counts the frame.
  frame(timeMs) {
    const now = Number.isFinite(timeMs) ? timeMs : 0;
    const dt = this._lastTime == null ? 0 : clamp((now - this._lastTime) / 1000, 0, 0.1);
    this._lastTime = now;
    this._applyKeys(dt);
    this.render(now);
    this.frameCount++;
  }

  get viewWidth() { return this._vw; }
  get viewHeight() { return this._vh; }

  // ---------- coordinate helpers (also handy for the HUD) ----------

  // Device pixels per art pixel: an integer for every zoom and DPR, so the
  // backbuffer is always blitted with exact nearest-neighbour scaling.
  get artScale() {
    return Math.max(1, Math.round(clamp(this.camera.zoom, ZOOM_MIN, ZOOM_MAX) * this._dpr));
  }

  // CSS pixels per world unit (what camera.zoom meant before the pixel grid).
  get worldScale() {
    return this.artScale / (2 * this._dpr);
  }

  // The art transform used by render(): backbuffer size in art px and the
  // whole-pixel offset of the world origin. Picking uses the same numbers,
  // so screen -> art -> world is exactly the inverse of the drawing path.
  _artTransform() {
    const k = this.artScale;
    const canvas = this.canvas;
    const w = canvas && canvas.width > 0 ? canvas.width : Math.round(this._vw * this._dpr);
    const h = canvas && canvas.height > 0 ? canvas.height : Math.round(this._vh * this._dpr);
    const bw = Math.max(1, Math.ceil(w / k));
    const bh = Math.max(1, Math.ceil(h / k));
    return {
      k, bw, bh,
      ox: Math.round(bw / 2 - this.camera.x / 2),
      oy: Math.round(bh / 2 - this.camera.y / 2),
    };
  }

  // CSS pixel position -> art pixel (may be fractional).
  screenToArt(sx, sy) {
    const t = this._artTransform();
    return { x: sx * this._dpr / t.k, y: sy * this._dpr / t.k, k: t.k, ox: t.ox, oy: t.oy };
  }

  screenToWorld(sx, sy) {
    const t = this._artTransform();
    const k = t.k / this._dpr;
    return {
      x: (sx / k - t.ox) * 2,
      y: (sy / k - t.oy) * 2,
    };
  }

  worldToScreen(wx, wy) {
    const t = this._artTransform();
    const k = t.k / this._dpr;
    return {
      x: (wx / 2 + t.ox) * k,
      y: (wy / 2 + t.oy) * k,
    };
  }

  // Fractional tile coordinates of a canvas CSS pixel position.
  screenToTile(sx, sy) {
    const w = this.screenToWorld(sx, sy);
    return screenToIso(w.x, w.y);
  }

  // Canvas CSS pixel position of a tile's diamond centre.
  tileToScreen(tx, ty) {
    const p = isoToScreen(tx, ty);
    return this.worldToScreen(p.x, p.y);
  }

  // Integer tile under a canvas position, or { x: -1, y: -1 } off the map.
  tileAtScreen(sx, sy) {
    const t = this.screenToTile(sx, sy);
    const x = Math.round(t.x), y = Math.round(t.y);
    return inMap(x, y) ? { x, y } : { x: -1, y: -1 };
  }

  // ---------- camera ----------

  // Step the integer zoom one level up (factor > 1) or down (factor < 1),
  // clamped to ZOOM_MIN..ZOOM_MAX, keeping the world point under canvas
  // position (sx, sy) fixed. Larger factors do not jump further: one call
  // is one step, the wheel and the +/- keys call it once per notch.
  zoomAt(sx, sy, factor) {
    if (!(factor > 0) || factor === 1) return;
    const cam = this.camera;
    const next = clamp(Math.round(cam.zoom) + (factor > 1 ? 1 : -1), ZOOM_MIN, ZOOM_MAX);
    if (next === cam.zoom) return;
    const before = this.screenToWorld(sx, sy);
    cam.zoom = next;
    const after = this.screenToWorld(sx, sy);
    cam.x += before.x - after.x;
    cam.y += before.y - after.y;
    this._clampCamera();
  }

  // Set the zoom level directly (clamped to the integer scales).
  setZoom(z) {
    if (!Number.isFinite(z)) return;
    const next = clamp(Math.round(z), ZOOM_MIN, ZOOM_MAX);
    if (next !== this.camera.zoom) {
      this.camera.zoom = next;
      this._clampCamera();
    }
  }

  zoomBy(factor) {
    this.zoomAt(this._vw / 2, this._vh / 2, factor);
  }

  panBy(dx, dy) {
    this.camera.x += dx;
    this.camera.y += dy;
    this._clampCamera();
  }

  // Keep the viewport over the map. In world space the map is the diamond
  //   |x| / RX + |y - mapMidY| / RY <= 1   (RX = MAP_W*HW, RY = MAP_H*HH)
  // The camera (the viewport centre) must stay inside it: then the map
  // always fills the middle of the screen, and panning to a corner shows
  // that corner in the centre with sky around it (which is what a player
  // expects). Outside the diamond the camera is pulled along the line to
  // the map centre onto the edge, exactly.
  _clampCamera() {
    const cam = this.camera;
    cam.zoom = clamp(cam.zoom, ZOOM_MIN, ZOOM_MAX);
    const RX = MAP_W * HW, RY = MAP_H * HH;
    const midY = (MAP_W + MAP_H - 2) * HH / 2;
    const d = Math.abs(cam.x) / RX + Math.abs(cam.y - midY) / RY;
    if (d <= 1) return;
    cam.x /= d;
    cam.y = midY + (cam.y - midY) / d;
  }

  // ---------- rendering ----------

  // The offscreen pixel canvas. Without a DOM (unit tests) the scene draws
  // straight into the canvas context it was given.
  _backbuffer(w, h) {
    let bb = this._bb;
    if (!bb) {
      bb = typeof document !== 'undefined' && typeof document.createElement === 'function'
        ? document.createElement('canvas')
        : { width: 0, height: 0, getContext: () => this.ctx };
      this._bb = bb;
      this._bbCtx = typeof bb.getContext === 'function' ? bb.getContext('2d') : null;
    }
    if (bb.width !== w) bb.width = w;
    if (bb.height !== h) bb.height = h;
    return bb;
  }

  // The backbuffer canvas (art pixels); null before the first render.
  get backbuffer() { return this._bb; }

  render(timeMs = this.time) {
    const ctx = this.ctx;
    const city = this.game && this.game.city;
    if (!ctx || !city) return;
    if (Number.isFinite(timeMs)) this.time = timeMs;

    this._syncSize();
    const cam = this.camera;
    const t = this._artTransform();
    this._k = t.k; this._ox = t.ox; this._oy = t.oy;
    const bb = this._backbuffer(t.bw, t.bh);
    const bctx = this._bbCtx || ctx; // no DOM (tests): the display context stands in
    this._bctx = bctx;

    // 1. background in art pixels
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.globalAlpha = 1;
    bctx.imageSmoothingEnabled = false;
    bctx.fillStyle = SKY;
    bctx.fillRect(0, 0, t.bw, t.bh);

    // World transform: world units at half scale (1 art px = 2 units),
    // translated by whole art pixels. Everything below draws in world units.
    bctx.setTransform(0.5, 0, 0, 0.5, t.ox, t.oy);
    if (typeof this._draw.setAnimTime === 'function') this._draw.setAnimTime(this.time / 1000);
    const range = this._visibleRange();
    this._drawTiles(city, range);
    if (this.overlay !== 'none') this._drawOverlay(city, range);
    this._drawBuildings(city, range);
    this._drawTraffic(range);
    this._drawNight(range);
    this._drawWindowGlow(city, range);
    this._drawCursor(range);

    // Blit at the integer art scale with nearest-neighbour sampling.
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.globalAlpha = 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bb, 0, 0, t.bw, t.bh, 0, 0, t.bw * t.k, t.bh * t.k);
  }

  // Which tiles can touch the viewport. In tile space relative to the
  // camera's tile (u = tx-cx, v = ty-cy) the viewport is the parallelogram
  //   |u - v| <= a   (world x extent) and  |u + v| <= b   (world y extent)
  // because world x = (tx-ty)*HW and world y = (tx+ty)*HH. a and b already
  // include one tile of margin for the diamond's own extent.
  _visibleRange() {
    const ws = this.worldScale;
    const c = screenToIso(this.camera.x, this.camera.y);
    const a = this._vw / ws / TILE_W + 1;
    const b = this._vh / ws / TILE_H + 1;
    return { cx: c.x, cy: c.y, a, b, r: (a + b) / 2 };
  }

  // Tile rows and columns to visit (clamped to the map).
  static _rowSpan(range, ty) {
    const v = ty - range.cy;
    const lo = Math.max(v - range.a, -v - range.b);
    const hi = Math.min(v + range.a, -v + range.b);
    if (lo > hi) return null;
    return [Math.max(0, Math.ceil(range.cx + lo)), Math.min(MAP_W - 1, Math.floor(range.cx + hi))];
  }

  static _tileVisible(range, tx, ty, margin = 0) {
    const u = tx - range.cx, v = ty - range.cy;
    return Math.abs(u - v) <= range.a + margin && Math.abs(u + v) <= range.b + margin;
  }

  _drawTiles(city, range) {
    const ctx = this._bctx || this.ctx; // world space: the pixel backbuffer
    const terrain = city.terrain || [], zone = city.zone || [], road = city.road || [];
    const water = city.water || null;
    const ty0 = Math.max(0, Math.ceil(range.cy - range.r));
    const ty1 = Math.min(MAP_H - 1, Math.floor(range.cy + range.r));
    for (let ty = ty0; ty <= ty1; ty++) {
      const span = Scene._rowSpan(range, ty);
      if (!span) continue;
      const row = ty * MAP_W;
      for (let tx = span[0]; tx <= span[1]; tx++) {
        const i = row + tx;
        const sx = (tx - ty) * HW, sy = (tx + ty) * HH;
        this._draw.drawTile(ctx, sx, sy, terrain[i], zone[i] || 0, road[i] || 0,
          Scene._roadNeighbors(road, tx, ty));
        if (water && water[i]) Scene._drawPipe(ctx, sx, sy, Scene._pipeNeighbors(water, tx, ty), road[i]);
      }
    }
  }

  // Bitmask of neighbouring water pipes (same bit layout as _roadNeighbors).
  static _pipeNeighbors(water, tx, ty) {
    let n = 0;
    if (ty > 0 && water[(ty - 1) * MAP_W + tx]) n |= 1;
    if (tx < MAP_W - 1 && water[ty * MAP_W + tx + 1]) n |= 2;
    if (ty < MAP_H - 1 && water[(ty + 1) * MAP_W + tx]) n |= 4;
    if (tx > 0 && water[ty * MAP_W + tx - 1]) n |= 8;
    return n;
  }

  // A water pipe: a blue line from the tile centre to each connected
  // neighbour, with a round junction in the middle. Drawn a little above
  // the ground so it stays visible on roads.
  // Water pipe on a tile: a 2:1 stepped line of whole art pixels toward each
  // connected neighbour (1 art px = 2 world units) and a 3x3 px junction.
  // Drawn with integer-aligned fillRects only, like the tiles.
  static _drawPipe(ctx, sx, sy, neighbors, onRoad) {
    const px = (dx, dy, w, h) => ctx.fillRect(sx + 2 * dx, sy + 2 * dy, 2 * w, 2 * h);
    ctx.fillStyle = C.waterDeep;
    for (let b = 1; b < 16; b <<= 1) {
      if (!(neighbors & b)) continue;
      const [dx, dy] = ROAD_STEP[b];
      for (let i = 1; i <= 6; i++) px(dx * i - 1, dy * i, 3, 1);
    }
    if (!neighbors) { px(-7, 0, 6, 1); px(1, 0, 6, 1); }
    ctx.fillStyle = C.curb;
    px(-2, -1, 4, 3);
    ctx.fillStyle = C.wave;
    px(-1, 0, 2, 1);
  }

  // Bitmask of neighbouring road tiles for orienting lane markings:
  // 1 = north (-ty), 2 = east (+tx), 4 = south (+ty), 8 = west (-tx).
  static _roadNeighbors(road, tx, ty) {
    let n = 0;
    if (ty > 0 && road[(ty - 1) * MAP_W + tx]) n |= 1;
    if (tx < MAP_W - 1 && road[ty * MAP_W + tx + 1]) n |= 2;
    if (ty < MAP_H - 1 && road[(ty + 1) * MAP_W + tx]) n |= 4;
    if (tx > 0 && road[ty * MAP_W + tx - 1]) n |= 8;
    return n;
  }

  // Darkness 0..1 for the day/night cycle, from the sim clock: night falls
  // from 20:00 to 21:00 and lifts from 5:00 to 6:00. Without a clock (or
  // with an override set for tests/previews) it is always day.
  nightAmount() {
    if (Number.isFinite(this.nightOverride)) return clamp(this.nightOverride, 0, 1);
    if (this.dayNight === false) return 0;
    const game = this.game;
    const tick = game && Number.isFinite(game.tick) ? game.tick : null;
    if (tick === null) return 0;
    const hour = ((tick % TICKS_PER_DAY) + TICKS_PER_DAY) % TICKS_PER_DAY;
    if (hour >= 21 || hour < 5) return 1;
    if (hour >= 20) return hour - 20;
    if (hour < 6) return 1 - (hour - 5);
    return 0;
  }

  setNightOverride(v) {
    this.nightOverride = Number.isFinite(v) ? clamp(v, 0, 1) : null;
  }

  // Day/night cycle on/off (player setting). Off = always daytime.
  setDayNight(on) {
    this.dayNight = on !== false;
  }

  // Faint tile outlines on/off (player setting).
  setShowGrid(on) {
    this.showGrid = on === true;
    draw.setGridVisible(this.showGrid);
  }

  // Shadows and highlights on/off (player setting).
  setDetail(on) {
    this.detail = on !== false;
    draw.setDetail(this.detail);
  }

  // Tint every visible tile by the night darkness (after sprites, so the
  // whole world darkens uniformly). The cursor stays bright.
  _drawNight(range) {
    const darkness = this.nightAmount();
    this.night = darkness;
    if (!(darkness > 0) || typeof this._draw.drawTileShade !== 'function') return;
    const ctx = this._bctx || this.ctx; // world space: the pixel backbuffer
    const ty0 = Math.max(0, Math.ceil(range.cy - range.r));
    const ty1 = Math.min(MAP_H - 1, Math.floor(range.cy + range.r));
    for (let ty = ty0; ty <= ty1; ty++) {
      const span = Scene._rowSpan(range, ty);
      if (!span) continue;
      for (let tx = span[0]; tx <= span[1]; tx++) {
        this._draw.drawTileShade(ctx, (tx - ty) * HW, (tx + ty) * HH, darkness);
      }
    }
  }

  _drawBuildings(city, range) {
    const buildings = city.buildings || [];
    if (!buildings.length || typeof this._draw.drawBuilding !== 'function') return;
    const ctx = this._bctx || this.ctx; // world space: the pixel backbuffer
    const hx = this.hover.x, hy = this.hover.y;
    const list = [];
    for (const b of buildings) {
      if (!b) continue;
      const w = b.w || 1, h = b.h || 1;
      // Closest footprint tile to the viewport centre decides visibility.
      const px = clamp(range.cx, b.x, b.x + w - 1);
      const py = clamp(range.cy, b.y, b.y + h - 1);
      if (!Scene._tileVisible(range, px, py, SPRITE_MARGIN)) continue;
      list.push(b);
    }
    // Back to front, by the front edge of the footprint (x + y + h; exact
    // for the square footprints of the catalog, approximate for long ones).
    list.sort((a, b) => (a.x + a.y + (a.h || 1)) - (b.x + b.y + (b.h || 1)));
    const time = this.time / 1000;
    for (const b of list) {
      const w = b.w || 1, h = b.h || 1;
      const p = isoToScreen(b.x + (w - 1) / 2, b.y + (h - 1) / 2);
      const hovered = hx >= b.x && hx < b.x + w && hy >= b.y && hy < b.y + h;
      this._draw.drawBuilding(ctx, p.x, p.y, b, {
        time, powered: b.powered, zone: b.zone, hovered,
        night: this.nightAmount(), abandoned: b.abandoned,
        zoom: this.camera.zoom,
      });
    }
  }

  // Lit windows are painted again above the night shade, so the lights of
  // a powered building stay bright while its walls darken.
  _drawWindowGlow(city, range) {
    if (!(this.nightAmount() > 0) || typeof this._draw.drawBuildingGlow !== 'function') return;
    const ctx = this._bctx || this.ctx; // world space: the pixel backbuffer
    const buildings = city.buildings || [];
    for (const b of buildings) {
      if (!b || b.abandoned || !b.powered) continue;
      const w = b.w || 1, h = b.h || 1;
      const px = clamp(range.cx, b.x, b.x + w - 1);
      const py = clamp(range.cy, b.y, b.y + h - 1);
      if (!Scene._tileVisible(range, px, py, SPRITE_MARGIN)) continue;
      const p = isoToScreen(b.x + (w - 1) / 2, b.y + (h - 1) / 2);
      this._draw.drawBuildingGlow(ctx, p.x, p.y, b, { time: this.time / 1000, night: this.nightAmount(), powered: true, abandoned: false, zoom: this.camera.zoom });
    }
  }

  _drawTraffic(range) {
    const traffic = this.game && this.game.traffic;
    if (!traffic || typeof this._draw.drawVehicle !== 'function') return;
    const agents = traffic.agents || [];
    if (!agents.length) return;
    const ctx = this._bctx || this.ctx; // world space: the pixel backbuffer
    for (const a of agents) {
      if (!a || !Number.isFinite(a.x) || !Number.isFinite(a.y)) continue;
      if (!Scene._tileVisible(range, a.x, a.y, 2)) continue;
      const p = isoToScreen(a.x, a.y);
      this._draw.drawVehicle(ctx, p.x, p.y, a, { time: this.time / 1000 });
    }
  }

  // Per-tile values (0..max) for the active data view, or null when the city
  // has no such field (the caller then draws a neutral tint).
  _overlayValues(city, name) {
    const fields = OVERLAY_FIELDS[name] || [];
    for (const f of fields) {
      let arr = city[f];
      if (f.startsWith('.')) arr = city.serviceCover ? city.serviceCover[f.slice(1)] : undefined;
      if (arr && typeof arr.length === 'number' && arr.length >= MAP_W * MAP_H) return arr;
    }
    if (name === 'traffic') {
      // No per-tile grid on the city: derive density from the live agents.
      // An empty agent list is real data (no traffic), not a missing field.
      const agents = this.game && this.game.traffic && this.game.traffic.agents;
      if (Array.isArray(agents)) {
        const dens = new Float32Array(MAP_W * MAP_H);
        for (const a of agents) {
          if (!a || !Number.isFinite(a.x) || !Number.isFinite(a.y)) continue;
          const tx = Math.round(a.x), ty = Math.round(a.y);
          if (inMap(tx, ty)) dens[ty * MAP_W + tx] += 1;
        }
        return dens;
      }
    }
    return null;
  }

  _drawOverlay(city, range) {
    const ctx = this._bctx || this.ctx; // world space: the pixel backbuffer
    const name = this.overlay;
    const values = this._overlayValues(city, name);
    const color = OVERLAY_COLORS[name] || OVERLAY_COLORS.none;
    let max = 0;
    if (values) {
      for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (v > max) max = v;
      }
    }
    ctx.fillStyle = color;
    const ty0 = Math.max(0, Math.ceil(range.cy - range.r));
    const ty1 = Math.min(MAP_H - 1, Math.floor(range.cy + range.r));
    for (let ty = ty0; ty <= ty1; ty++) {
      const span = Scene._rowSpan(range, ty);
      if (!span) continue;
      const row = ty * MAP_W;
      for (let tx = span[0]; tx <= span[1]; tx++) {
        const v = values ? values[row + tx] : 0;
        if (values && !(v > 0)) continue; // nothing to show on this tile
        ctx.globalAlpha = values ? 0.18 + 0.55 * clamp(v / max, 0, 1) : 0.12;
        // the same scanline rows as the tile, so the tint has crisp 2:1 edges
        fillDiamond(ctx, (tx - ty) * HW, (tx + ty) * HH, color);
      }
    }
    ctx.globalAlpha = 1;
  }

  // Selection, hover diamond and the tool preview, in world space.
  _drawCursor(range) {
    const ctx = this._bctx || this.ctx; // world space: the pixel backbuffer
    const lw = 2 / this.worldScale;
    ctx.lineWidth = lw;
    ctx.lineJoin = 'round';

    const sel = this.selected;
    if (sel && inMap(sel.x, sel.y)) {
      diamondPath(ctx, (sel.x - sel.y) * HW, (sel.x + sel.y) * HH, 0.92);
      ctx.strokeStyle = SELECT_COLOR;
      ctx.setLineDash([]);
      ctx.stroke();
    }

    const tool = TOOL_BY_ID.get(this.tool);
    const drag = this._drag;
    const hover = this.hover;
    if (!tool) return;

    if (drag && drag.tool === tool && drag.kind === 'rect') {
      // Translucent zone-coloured (or red for bulldoze) rectangle.
      const color = tool.zone ? ZONE_COLOR[tool.zone] : '#ff4a3d';
      rectPath(ctx, Math.min(drag.x0, drag.x1), Math.min(drag.y0, drag.y1),
        Math.abs(drag.x1 - drag.x0) + 1, Math.abs(drag.y1 - drag.y0) + 1);
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.38;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color;
      ctx.setLineDash([]);
      ctx.stroke();
      return;
    }
    if (drag && drag.tool === tool && drag.kind === 'line') {
      const color = tool.zone ? ZONE_COLOR[tool.zone] : tool.id === 'pipe' ? '#7fd4ff' : '#e6e6e6';
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.45;
      ctx.strokeStyle = color;
      ctx.setLineDash([]);
      for (const [tx, ty] of tileLine(drag.x0, drag.y0, drag.x1, drag.y1)) {
        diamondPath(ctx, (tx - ty) * HW, (tx + ty) * HH, 0.95);
        ctx.fill();
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      return;
    }

    if (!inMap(hover.x, hover.y)) return;
    const sx = (hover.x - hover.y) * HW, sy = (hover.x + hover.y) * HH;
    if (tool.kind === 'click' && tool.building) {
      const def = BUILDINGS[tool.building] || { w: 1, h: 1 };
      const w = def.w || 1, h = def.h || 1;
      const fits = this._footprintFits(hover.x, hover.y, w, h)
        && this._affordable(tool.cost);
      rectPath(ctx, hover.x, hover.y, w, h);
      ctx.fillStyle = fits ? FIT_COLOR : BLOCKED_COLOR;
      ctx.globalAlpha = 1;
      ctx.fill();
      ctx.strokeStyle = fits ? '#50e678' : '#f04646';
      ctx.setLineDash([]);
      ctx.stroke();
      if (fits && typeof this._draw.drawBuilding === 'function') {
        // Ghost of the building on top of its footprint.
        const c = isoToScreen(hover.x + (w - 1) / 2, hover.y + (h - 1) / 2);
        ctx.globalAlpha = 0.55;
        try {
          this._draw.drawBuilding(ctx, c.x, c.y, { ...def, id: -1, type: tool.building, x: hover.x, y: hover.y, w, h, powered: true }, {
            time: this.time / 1000, powered: true, hovered: false, preview: true, zoom: this.camera.zoom,
          });
        } catch (err) {
          // The ghost is a synthetic record; a sprite that rejects it must
          // not take the frame loop down.
          if (typeof console !== 'undefined') console.warn('scene: building preview failed', err);
        }
        ctx.globalAlpha = 1;
      }
      return;
    }
    // Plain hover diamond; zone tools tint it in their colour.
    if (tool.zone || tool.id === 'bulldoze') {
      diamondPath(ctx, sx, sy, 0.95);
      ctx.fillStyle = tool.zone ? ZONE_COLOR[tool.zone] : '#ff4a3d';
      ctx.globalAlpha = 0.35;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    diamondPath(ctx, sx, sy, 0.92);
    ctx.strokeStyle = HOVER_COLOR;
    ctx.setLineDash([6 / this.worldScale, 4 / this.worldScale]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Can a w x h building stand with its back tile at (x, y)? Prefers the
  // sim's canBuildAt; falls back to a local check against the stub city.
  _footprintFits(x, y, w, h) {
    const city = this.game && this.game.city;
    if (!city) return false;
    if (x < 0 || y < 0 || x + w > MAP_W || y + h > MAP_H) return false;
    if (typeof cityMod.canBuildAt === 'function') {
      try { return !!cityMod.canBuildAt(city, x, y, w, h); } catch { /* fall through */ }
    }
    const terrain = city.terrain || [], road = city.road || [];
    for (let ty = y; ty < y + h; ty++) {
      for (let tx = x; tx < x + w; tx++) {
        const i = ty * MAP_W + tx;
        if (terrain[i] === TILE.WATER || road[i]) return false;
      }
    }
    for (const b of city.buildings || []) {
      if (!b) continue;
      const bw = b.w || 1, bh = b.h || 1;
      if (x < b.x + bw && b.x < x + w && y < b.y + bh && b.y < y + h) return false;
    }
    return true;
  }

  _affordable(cost) {
    const city = this.game && this.game.city;
    if (!city || !Number.isFinite(cost) || !Number.isFinite(city.funds)) return true;
    return city.funds >= cost;
  }

  // ---------- input ----------

  _bind() {
    const canvas = this.canvas, win = typeof window !== 'undefined' ? window : null;
    if (!canvas || typeof canvas.addEventListener !== 'function') return;
    this._on(canvas, 'pointerdown', (ev) => this._onPointerDown(ev));
    this._on(canvas, 'pointermove', (ev) => this._onPointerMove(ev));
    this._on(canvas, 'pointerup', (ev) => this._onPointerUp(ev, true));
    this._on(canvas, 'pointercancel', (ev) => this._onPointerUp(ev, false));
    this._on(canvas, 'pointerleave', (ev) => this._onPointerLeave(ev));
    this._on(canvas, 'wheel', (ev) => this._onWheel(ev), { passive: false });
    this._on(canvas, 'contextmenu', (ev) => ev.preventDefault && ev.preventDefault());
    if (win) {
      // Drags may end outside the canvas; keys and resize live on the window.
      // Outside an active gesture the canvas listener is enough.
      const active = (fn) => (ev) => { if (this._drag || this._pan) fn(ev); };
      this._on(win, 'pointermove', active((ev) => this._onPointerMove(ev)));
      this._on(win, 'pointerup', active((ev) => this._onPointerUp(ev, true)));
      this._on(win, 'pointercancel', active((ev) => this._onPointerUp(ev, false)));
      this._on(win, 'keydown', (ev) => this._onKeyDown(ev));
      this._on(win, 'keyup', (ev) => this._onKeyUp(ev));
      this._on(win, 'blur', () => this._resetInput());
      this._on(win, 'resize', () => this.resize());
    }
  }

  _on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this._offs.push(() => target.removeEventListener(type, fn, opts));
  }

  destroy() {
    for (const off of this._offs) off();
    this._offs = [];
  }

  _eventPos(ev) {
    const rect = typeof this.canvas.getBoundingClientRect === 'function' ? this.canvas.getBoundingClientRect() : null;
    return {
      x: (Number(ev.clientX) || 0) - (rect ? rect.left : 0),
      y: (Number(ev.clientY) || 0) - (rect ? rect.top : 0),
    };
  }

  _capture(ev) {
    if (typeof this.canvas.setPointerCapture === 'function' && ev.pointerId != null) {
      try { this.canvas.setPointerCapture(ev.pointerId); } catch { /* synthetic event */ }
    }
  }

  _clampTile(pt) {
    const t = this.screenToTile(pt.x, pt.y);
    return { x: clamp(Math.round(t.x), 0, MAP_W - 1), y: clamp(Math.round(t.y), 0, MAP_H - 1) };
  }

  _updateHover() {
    const p = this._pointer;
    if (!p || p.x < 0 || p.y < 0 || p.x >= this._vw || p.y >= this._vh) {
      this.hover.x = -1; this.hover.y = -1;
      return;
    }
    const t = this.tileAtScreen(p.x, p.y);
    this.hover.x = t.x;
    this.hover.y = t.y;
  }

  _onPointerDown(ev) {
    if (ev.__sceneHandled) return;
    ev.__sceneHandled = true;
    const pt = this._eventPos(ev);
    this._pointer = pt;
    const button = Number(ev.button) || 0;
    const tool = TOOL_BY_ID.get(this.tool);
    const pan = button === 1 || button === 2
      || (button === 0 && (this._space || (tool && tool.kind === 'pan')));
    if (pan) {
      claimKey(ev);
      this._pan = { sx: pt.x, sy: pt.y };
      this.panning = true;
      this._capture(ev);
      return;
    }
    if (button !== 0) return;
    claimKey(ev);
    this._updateHover();
    const c = this._clampTile(pt);
    const onMap = this.hover.x >= 0;
    this._drag = {
      kind: tool ? tool.kind : 'click', tool,
      x0: c.x, y0: c.y, x1: c.x, y1: c.y, // tiles, clamped to the map
      sx: pt.x, sy: pt.y, moved: false,
      startOnMap: onMap, onMap, // pointer on the map at press / now
    };
    this.dragging = true;
    this._capture(ev);
  }

  _onPointerMove(ev) {
    if (ev.__sceneHandled) return;
    ev.__sceneHandled = true;
    const pt = this._eventPos(ev);
    if (this._pan) {
      const ws = this.worldScale;
      this.panBy(-(pt.x - this._pan.sx) / ws, -(pt.y - this._pan.sy) / ws);
      this._pan.sx = pt.x;
      this._pan.sy = pt.y;
      this._pointer = pt;
      this._updateHover();
      return;
    }
    this._pointer = pt;
    this._updateHover();
    const d = this._drag;
    if (d) {
      const c = this._clampTile(pt);
      if (c.x !== d.x1 || c.y !== d.y1) d.moved = true;
      d.x1 = c.x;
      d.y1 = c.y;
      d.onMap = this.hover.x >= 0;
    }
  }

  _onPointerUp(ev, commit) {
    if (ev.__sceneHandled) return;
    ev.__sceneHandled = true;
    if (this._pan) {
      this._pan = null;
      this.panning = false;
    }
    const d = this._drag;
    if (!d) return;
    this._drag = null;
    this.dragging = false;
    if (commit) this._commitDrag(d);
  }

  _onPointerLeave(ev) {
    if (this._drag || this._pan) return; // captured: keep the last position
    this._pointer = null;
    this.hover.x = -1;
    this.hover.y = -1;
  }

  // Turn a finished tool drag into game commands. Tiles are clamped to the
  // map, so a rect/line drag is applied to its intersection with the map;
  // a gesture that never touched the map does nothing.
  _commitDrag(d) {
    const game = this.game;
    if (!game || !d.tool) return;
    const tool = d.tool;
    if (tool.kind === 'click') {
      if (!d.onMap) {
        // Clicking the sky with inspect deselects; other tools do nothing.
        if (tool.id === 'inspect') this.selected = null;
        return;
      }
      if (tool.id === 'inspect' || !tool.building) {
        this.selected = { x: d.x1, y: d.y1 };
        return;
      }
      if (typeof game.placeBuilding === 'function') game.placeBuilding(tool.building, d.x1, d.y1);
      return;
    }
    if (!d.startOnMap && !d.onMap) return;
    if (tool.kind === 'rect') {
      const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1);
      const w = Math.abs(d.x1 - d.x0) + 1, h = Math.abs(d.y1 - d.y0) + 1;
      if (tool.zone) {
        if (typeof game.zoneRect === 'function') game.zoneRect(x, y, w, h, tool.zone);
      } else if (typeof game.bulldozeRect === 'function') {
        game.bulldozeRect(x, y, w, h);
      }
      return;
    }
    if (tool.kind === 'line') {
      if (tool.zone) {
        if (typeof game.zoneLine === 'function') game.zoneLine(d.x0, d.y0, d.x1, d.y1, tool.zone);
      } else if (tool.id === 'pipe') {
        if (typeof game.layPipeLine === 'function') game.layPipeLine(d.x0, d.y0, d.x1, d.y1);
      } else if (typeof game.buildRoadLine === 'function') {
        game.buildRoadLine(d.x0, d.y0, d.x1, d.y1);
      }
    }
  }

  _onWheel(ev) {
    if (ev.__sceneHandled) return;
    ev.__sceneHandled = true;
    claimKey(ev);
    const pt = this._eventPos(ev);
    this._pointer = pt;
    const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1;
    const dy = (Number(ev.deltaY) || 0) * unit;
    // Wheel travel accumulates to whole zoom steps (one mouse notch = 100);
    // reversing direction starts a fresh notch.
    if (Math.sign(dy) !== Math.sign(this._wheel)) this._wheel = 0;
    this._wheel += dy;
    while (this._wheel >= WHEEL_STEP) { this.zoomAt(pt.x, pt.y, 0.5); this._wheel -= WHEEL_STEP; }
    while (this._wheel <= -WHEEL_STEP) { this.zoomAt(pt.x, pt.y, 2); this._wheel += WHEEL_STEP; }
    this._updateHover();
  }

  _onKeyDown(ev) {
    if (ev.defaultPrevented) return;
    if (isTextInput(ev.target)) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const k = ev.key;
    if (k == null) return;
    if (k === ' ') {
      // Space is also the HUD's pause key (its listener runs after ours and
      // yields to claimed keys), so only remember it as a pan modifier.
      this._space = true;
      return;
    }
    const lk = k.length === 1 ? k.toLowerCase() : k;
    if (KEY_PAN[lk]) {
      this._keys.add(lk);
      claimKey(ev);
      return;
    }
    if (k === '+' || k === '=' || k === 'Add') {
      this.zoomBy(2);
      claimKey(ev);
      return;
    }
    if (k === '-' || k === '_' || k === 'Subtract') {
      this.zoomBy(0.5);
      claimKey(ev);
      return;
    }
    if (k === 'Escape') {
      this._drag = null;
      this.dragging = false;
      this.selected = null;
      return;
    }
    // Tool shortcuts: the 'key' on each TOOLS entry (digits or letters).
    if (k.length === 1) {
      const tool = toolForKey(k);
      if (tool) {
        this.selectTool(tool.id);
        claimKey(ev);
      }
    }
  }

  _onKeyUp(ev) {
    const k = ev.key;
    if (k === ' ') this._space = false;
    if (k && k.length === 1) this._keys.delete(k.toLowerCase());
    else this._keys.delete(k);
  }

  _resetInput() {
    this._keys.clear();
    this._space = false;
    this._pan = null;
    this.panning = false;
    this._drag = null;
    this.dragging = false;
  }

  _applyKeys(dt) {
    if (!this._keys.size || dt <= 0) return;
    let dx = 0, dy = 0;
    for (const k of this._keys) {
      const d = KEY_PAN[k];
      if (d) { dx += d[0]; dy += d[1]; }
    }
    if (!dx && !dy) return;
    const len = Math.hypot(dx, dy) || 1;
    const step = PAN_SPEED / this.worldScale * dt;
    this.panBy((dx / len) * step, (dy / len) * step);
    this._updateHover();
  }
}

// Diamond (k = 1: the full tile) centered on (sx, sy) in world space.
function diamondPath(ctx, sx, sy, k = 1) {
  ctx.beginPath();
  ctx.moveTo(sx, sy - HH * k);
  ctx.lineTo(sx + HW * k, sy);
  ctx.lineTo(sx, sy + HH * k);
  ctx.lineTo(sx - HW * k, sy);
  ctx.closePath();
}

// Footprint parallelogram of the w x h tile rectangle whose back tile is (x, y).
function rectPath(ctx, x, y, w, h) {
  const a = isoToScreen(x - 0.5, y - 0.5);
  const b = isoToScreen(x + w - 0.5, y - 0.5);
  const c = isoToScreen(x + w - 0.5, y + h - 0.5);
  const d = isoToScreen(x - 0.5, y + h - 0.5);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.lineTo(c.x, c.y);
  ctx.lineTo(d.x, d.y);
  ctx.closePath();
}
