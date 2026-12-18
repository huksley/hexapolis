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
//   trackpad    two-finger drag pans, pinch zooms around the cursor
//   middle or right drag, Space + left drag, or a 'pan' tool: camera pan
//   arrows/WASD pan, +/- zoom, 1..9 and 0 pick tools, Escape deselects
//
// Smooth camera (art direction: .agents/skills/lowpoly-iso/SKILL.md). The
// world is drawn straight into the canvas with an anti-aliased transform:
// camera.zoom is CSS px per world px (continuous, 0.5..2), camera.x/y the
// world point at the viewport centre.
//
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
//   trackpad    two-finger drag pans, pinch zooms around the cursor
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
//   screen  CSS pixels inside the canvas (clientX - canvas rect left)
//   tile    integer grid coordinates. The diamond of tile (tx,ty) is centered
//           on isoToScreen(tx,ty) and covers the unit square around it, so the
//           tile under a world point is round() of its fractional iso coords.
//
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
//   touch       (phones: no right button, no wheel; docs/phone-touch.md)
//     one finger  drag pans (any tool); a quick, still release taps: the
//                 tool on one tile, or a selection with inspect
//     two fingers pinch (distance +-12%) zooms around the midpoint; moving
//                 together pans, or with a line tool lays the line along the
//                 midpoint's path (tileLine preview, applied on release)
//
// The module is DOM-free apart from the canvas and window listeners it binds,
// so tests drive it with a fake canvas and synthetic events.

import * as draw from './draw.js';
import { fillDiamond, bridgeLift, bridgePitch } from './tiles.js';
import { C } from './palette.js';
import { drawLotMarker } from './lowpoly.js';
import * as cityMod from '../sim/city.js';
import { lineTiles } from '../sim/game.js';
import {
  isoToScreen, screenToIso, TILE_W, TILE_H, MAP_W, MAP_H, TILE, TOOLS, toolForKey, BUILDINGS, ZONE_COLOR, TICKS_PER_DAY,
} from '../sim/core.js';

// Continuous camera zoom (CSS px per world px): smooth in and out.
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2;
export const ZOOM_DEFAULT = 1;
// Wheel travel (pixels of deltaY) for one zoom step of 1.15x; a mouse notch is 100.
export const WHEEL_STEP = 100;
// Pinch travel (the deltaY a trackpad pinch reports) that doubles the zoom.
export const PINCH_STEP = 150;
// Touch gestures (docs/phone-touch.md). A release is a tap when the finger
// moved less than TAP_SLOP CSS px and was down for less than TAP_MS (or was
// held still past LONG_PRESS_MS). Two fingers pinch when the distance between
// them changes by PINCH_RATIO from the start of the gesture, and stays past
// it for PINCH_EVENTS move events in a row: one finger's move arrives before
// the other's, which changes the distance for a moment in any two-finger
// drag. Otherwise the fingers are a two-finger drag.
export const TAP_SLOP = 10;
export const TAP_MS = 400;
export const LONG_PRESS_MS = 500;
export const PINCH_RATIO = 1.12;
export const PINCH_EVENTS = 2;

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

// Zoned lots that cannot grow get a marker after this many in-game days, so a
// freshly zoned lot does not light up at once (design review §1).
export const LOT_MARKER_AFTER_DAYS = 3;

// What the HUD shows while the pointer is over a stuck lot: why it is stuck
// and what to build. scene.lotHint holds the string (null when over nothing
// stuck); the scene only sets it, the HUD owns displaying it.
export const LOT_HINTS = Object.freeze({
  road: 'No road: zone next to a road, or drag a road to this lot.',
  power: 'No power: build a wind turbine or a power plant within reach of this lot.',
  water: 'No water: lay a pipe next to this lot, connected to a powered water tower.',
  demand: 'Not in demand yet: the city wants other zones more for now.',
});

// The power and water data views tint every empty zoned lot they do not reach
// in this palette colour (a muted brick red), so the whole area to fix shows
// at a glance. The legend colours of the views themselves are unchanged.
export const UNCOVERED_LOT_COLOR = C.brick;
export const UNCOVERED_LOT_ALPHA = 0.62;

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
// A wheel event is a trackpad's two-finger scroll rather than a mouse
// wheel when it carries sideways travel, or when its vertical travel is
// fractional or tiny. A mouse reports whole notches of 100 (or a few
// lines at 16 or 40 units), sometimes split into pieces of a third of a
// notch or more; a trackpad reports a stream of deltas of a few pixels.
// Whole-pixel vertical deltas of a few pixels are a trackpad too: a
// vertical swipe used to zoom when it reported those.
export const TRACKPAD_MAX_STEP = 8; // px: vertical travel below this is a trackpad, not a mouse
export function isTrackpadScroll(dx, dy) {
  if (dx !== 0) return true;
  if (dy === 0) return false;
  const px = Math.abs(dy); // scaled to pixels by the caller (lines x 16, pages x 400)
  if (!Number.isInteger(px)) return true;
  return px < Math.min(WHEEL_STEP / 3, TRACKPAD_MAX_STEP);
}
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

// All tiles a line tool covers from (x0,y0) to (x1,y1), inclusive: the
// same connected line the sim builds (game.js lineTiles), so the preview
// shows every tile the road or pipe will occupy, corner tiles included.
export function tileLine(x0, y0, x1, y1) {
  return lineTiles(x0, y0, x1, y1).map(([x, y]) => [x, y]);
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

// Event time on the performance.now() clock: the event's own timeStamp (DOM
// events carry one) or now (synthetic events without one).
function eventTime(ev) {
  const ts = Number(ev && ev.timeStamp);
  if (Number.isFinite(ts) && ts > 0) return ts;
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

// The touches of a touch event as a plain array (a TouchList is array-like
// and, in old browsers, not iterable).
function touchList(list) {
  const out = [];
  for (let i = 0; list && i < list.length; i++) out.push(list[i]);
  return out;
}

export class Scene {
  constructor(canvas, game, bus) {
    this.canvas = canvas;
    this.game = game;
    this.bus = bus;
    this.ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    // Touches on the map must never scroll or zoom the page behind it, pick
    // text or pop up iOS's selection magnifier. Those are CSS rules, but the
    // stylesheet is not this module's to change, so the canvas carries them.
    if (canvas && canvas.style) {
      canvas.style.touchAction = 'none';
      canvas.style.userSelect = 'none';
      canvas.style.webkitUserSelect = 'none'; // iOS before 16.4
      canvas.style.webkitTouchCallout = 'none'; // iOS long-press callout
    }
    this.camera = { x: 0, y: 0, zoom: ZOOM_DEFAULT }; // world point at the viewport centre; integer art scale
    this.tool = 'inspect';
    this.pipeToolActive = false; // the pipe tool is selected: pipes stand out
    this.overlay = 'none';
    this.hover = { x: -1, y: -1 }; // tile under the cursor, (-1,-1) off-map
    this.selected = null; // { x, y } tile picked with the inspect tool
    this.night = 0; // current darkness 0..1 (see nightAmount)
    this.nightOverride = null; // set with setNightOverride for tests/previews
    this.dayNight = false; // the day/night cycle is off until the player switches it on
    this.frameCount = 0;
    // Sprite/tile renderer (src/render/draw.js). Tests may replace it with
    // a counting adapter; the scene only relies on the functions existing.
    this._draw = draw;
    this.time = 0; // last frame time in ms (from frame())
    this.dragging = false; // a tool drag is in progress
    this.panning = false; // a camera drag is in progress
    this._wheel = 0; // accumulated wheel travel toward the next zoom step
    this._gestureScale = 0; // scale of the last Safari gesturechange (0: none)
    // Touch gestures (see "touch" under input): the active fingers by pointer
    // id, the two-finger gesture in progress, and which event family feeds
    // them (pointer events or touch events; a browser sends both).
    this._touches = new Map();
    this._gesture = null;
    this._touchFeed = null;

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
    this.lotHint = null; // text for the HUD while the pointer is over a stuck lot
    // Tile index -> in-game day the lot was first seen stuck (cannot grow).
    // Entries go when the lot is served, built on or unzoned.
    this._stuckSince = new Map();
    this._stuckSweptDay = -1; // the day of the last sweep over every entry

    this._bind();
    this.resize();
    this.centerOn((MAP_W - 1) / 2, (MAP_H - 1) / 2);
  }
  // Switch to another game (new game / load): keeps camera and settings.
  setGame(game) {
    this.game = game;
    this.hover.x = -1; this.hover.y = -1;
    this.lotHint = null;
    this._stuckSince.clear();
    this._stuckSweptDay = -1;
  }


  // ---------- public API ----------

  // Set the active tool (id or TOOLS entry). Does not emit; selectTool() does.
  setTool(tool) {
    const id = typeof tool === 'string' ? tool : tool && tool.id;
    if (!id || id === this.tool) return;
    this.tool = id;
    this.pipeToolActive = id === 'pipe';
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

  // CSS pixels per world unit (the camera zoom).
  get worldScale() {
    return clamp(this.camera.zoom, ZOOM_MIN, ZOOM_MAX);
  }

  screenToWorld(sx, sy) {
    const z = this.camera.zoom;
    return {
      x: (sx - this._vw / 2) / z + this.camera.x,
      y: (sy - this._vh / 2) / z + this.camera.y,
    };
  }

  worldToScreen(wx, wy) {
    const z = this.camera.zoom;
    return {
      x: (wx - this.camera.x) * z + this._vw / 2,
      y: (wy - this.camera.y) * z + this._vh / 2,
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

  // Multiply the zoom by `factor` (clamped to ZOOM_MIN..ZOOM_MAX), keeping
  // the world point under canvas position (sx, sy) fixed. One wheel notch
  // is one step of 1.15x; the zoom is continuous in between.
  zoomAt(sx, sy, factor) {
    if (!(factor > 0) || factor === 1) return;
    const cam = this.camera;
    const next = clamp(cam.zoom * factor, ZOOM_MIN, ZOOM_MAX);
    if (next === cam.zoom) return;
    const before = this.screenToWorld(sx, sy);
    cam.zoom = next;
    const after = this.screenToWorld(sx, sy);
    cam.x += before.x - after.x;
    cam.y += before.y - after.y;
    this._clampCamera();
  }

  // Set the zoom level directly (clamped, continuous).
  setZoom(z) {
    if (!Number.isFinite(z)) return;
    const next = clamp(z, ZOOM_MIN, ZOOM_MAX);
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

  render(timeMs = this.time) {
    const ctx = this.ctx;
    const city = this.game && this.game.city;
    if (!ctx || !city) return;
    if (Number.isFinite(timeMs)) this.time = timeMs;

    this._syncSize();
    const dpr = this._dpr, vw = this._vw, vh = this._vh;
    const cam = this.camera, z = cam.zoom;

    // Background in device pixels.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = SKY;
    ctx.fillRect(0, 0, vw, vh);

    // World transform: everything below is drawn in iso world coordinates,
    // smoothly scaled by the camera zoom (anti-aliased).
    this._setWorldTransform();
    if (typeof this._draw.setAnimTime === 'function') this._draw.setAnimTime(this.time / 1000);
    if (typeof this._draw.setPixelRatio === 'function') this._draw.setPixelRatio(this._dpr);
    const range = this._visibleRange();
    this._drawTiles(city, range);
    if (this.overlay !== 'none') this._drawOverlay(city, range);
    // Stuck lots (zoned, empty, cannot grow) are found before the sprites so
    // their markers join the depth-sorted pass at their tile's depth.
    const stuck = this._updateStuckLots(city, range);
    this._drawBuildingsAndTraffic(city, range, stuck);
    this._drawNight(range);
    this._drawWindowGlow(city, range);
    this._drawVehicleGlow(range);
    // The markers are information: they stay bright above the night tint.
    if (this.nightAmount() > 0) this._drawLotMarkers(stuck);
    this._drawCursor(range);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // Buildings and vehicles share one depth order: a car behind a building is
  // hidden by it, one in front of it is drawn over it.
  // Sides of a house that touch another house wall to wall (a bit mask: 1
  // north, 2 west, 4 east, 8 south). Two grown houses can end up side by
  // side with no gap; their roofs then read as one wide roof unless the
  // model marks the party wall between them. Density 1 only: a house beside
  // an apartment keeps its own outline.
  // Bits 1 N, 2 E, 4 S, 8 W: water next to the tile (x, y).
  // Water sides of a tile as a mask for the shore models: 1 N, 2 E, 4 S,
  // 8 W. Bit 16 says a pier joins on the W/E axis and 32 on the N/S axis,
  // so the promenade leaves a gap in its railing at the pier's stair.
  static _waterSides(city, x, y) {
    const t = (tx, ty) => tx >= 0 && ty >= 0 && tx < MAP_W && ty < MAP_H && city.terrain[ty * MAP_W + tx] === TILE.WATER;
    const pier = (tx, ty) => { const b = cityMod.buildingAt(city, tx, ty); return !!b && b.type === 'pier'; };
    return (t(x, y - 1) ? 1 : 0) | (t(x + 1, y) ? 2 : 0) | (t(x, y + 1) ? 4 : 0) | (t(x - 1, y) ? 8 : 0)
      | (pier(x - 1, y) || pier(x + 1, y) ? 16 : 0) | (pier(x, y - 1) || pier(x, y + 1) ? 32 : 0);
  }

  joinedSides(city, b) {
    let mask = 0;
    const w = b.w || 1, h = b.h || 1;
    const fp = city && city.footprint;
    if (!fp) return 0;
    const byId = new Map((city.buildings || []).map((x) => [x.id, x]));
    const outside = (x, y) => (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H ? 0 : fp[y * MAP_W + x]);
    // A side is joined when every tile just outside it belongs to a house.
    const joined = (bit, tiles) => {
      for (const [x, y] of tiles) {
        const o = outside(x, y);
        const n = o && byId.get(o);
        if (!n || n.type !== 'house') return;
      }
      mask |= bit;
    };
    const north = [], south = [], west = [], east = [];
    for (let x = b.x; x < b.x + w; x++) { north.push([x, b.y - 1]); south.push([x, b.y + h]); }
    for (let y = b.y; y < b.y + h; y++) { west.push([b.x - 1, y]); east.push([b.x + w, y]); }
    joined(1, north);
    joined(2, west);
    joined(4, east);
    joined(8, south);
    return mask;
  }

  _drawBuildingsAndTraffic(city, range, stuck = []) {
    const ctx = this.ctx; // world space
    const time = this.time / 1000;
    const hx = this.hover.x, hy = this.hover.y;
    const list = [];
    // A marker floats above its lot, so it takes its tile's place in the
    // depth order: buildings behind it are covered by it, buildings in front
    // of it cover it, like any other sprite standing on that tile.
    for (const s of stuck) list.push({ depth: s.x + s.y + 0.5, marker: s });
    const canBuild = typeof this._draw.drawBuilding === 'function';
    const canTraffic = typeof this._draw.drawVehicle === 'function';
    if (canBuild) {
      for (const b of city.buildings || []) {
        if (!b) continue;
        const w = b.w || 1, h = b.h || 1;
        // Closest footprint tile to the viewport centre decides visibility.
        const px = clamp(range.cx, b.x, b.x + w - 1);
        const py = clamp(range.cy, b.y, b.y + h - 1);
        if (!Scene._tileVisible(range, px, py, SPRITE_MARGIN)) continue;
        // Depth of a building: the front edge of its footprint.
        list.push({ depth: b.x + b.y + h, building: b });
      }
    }
    const agents = canTraffic ? (this.game && this.game.traffic && this.game.traffic.agents) || [] : [];
    for (const a of agents) {
      if (!a || !Number.isFinite(a.x) || !Number.isFinite(a.y)) continue;
      if (!Scene._tileVisible(range, a.x, a.y, 2)) continue;
      list.push({ depth: a.x + a.y, vehicle: a });
    }
    // Back to front.
    list.sort((p, q) => p.depth - q.depth);
    for (const item of list) {
      if (item.marker) {
        this._drawLotMarker(item.marker);
        continue;
      }
      if (item.building) {
        const b = item.building;
        const w = b.w || 1, h = b.h || 1;
        const p = isoToScreen(b.x + (w - 1) / 2, b.y + (h - 1) / 2);
        const hovered = hx >= b.x && hx < b.x + w && hy >= b.y && hy < b.y + h;
        const joined = b.type === 'house' ? this.joinedSides(city, b) : 0;
        // Waterfront buildings (promenade, pier) learn which sides of their
        // tile touch water, and their parity for alternating lamps.
        const shore = BUILDINGS[b.type]?.shore ? Scene._waterSides(city, b.x, b.y) : 0;
        this._draw.drawBuilding(ctx, p.x, p.y, b, {
          time, powered: b.powered, zone: b.zone, hovered,
          night: this.nightAmount(), abandoned: b.abandoned,
          zoom: this.camera.zoom, joined, shore, parity: (b.x + b.y) & 1,
        });
      } else {
        const a = item.vehicle;
        const p = isoToScreen(a.x, a.y);
        // On a bridge the agent stands on the deck (or rides up its ramp),
        // and on a ramp it tilts with the slope (a shear along the run).
        p.y -= bridgeLift(city, a.x, a.y) * HH * 2;
        const pitch = a.kind === 'ped' ? null : bridgePitch(city, a.x, a.y);
        const opts = { time };
        if (pitch) opts.shear = pitch;
        if (a.kind === 'ped') opts.sidewalks = Scene._sidewalkSides(city, a.x, a.y);
        this._draw.drawVehicle(ctx, p.x, p.y, a, opts);
      }
    }
  }

  // ---------- stuck lots ----------
  //
  // Every visible empty zoned tile is asked through the sim's lotProblem()
  // why nothing grows on it. The scene remembers the in-game day each lot was
  // first seen stuck (this._stuckSince); a lot stuck for LOT_MARKER_AFTER_DAYS
  // days gets a marker with the reason. A lot that is served, built on or
  // unzoned is forgotten, so a lot that gets stuck again starts counting
  // anew. Returns the lots to mark, and sets scene.lotHint while the pointer
  // is over a stuck lot (from the first day on, so a player who asks early
  // still gets the answer).

  _updateStuckLots(city, range) {
    const game = this.game;
    const day = Math.floor((game && Number.isFinite(game.tick) ? game.tick : 0) / TICKS_PER_DAY);
    const since = this._stuckSince;
    // Once a day, drop the entries whose lot is no longer stuck, including
    // the ones off-screen that the per-frame pass below does not visit.
    if (day !== this._stuckSweptDay) {
      this._stuckSweptDay = day;
      for (const i of since.keys()) {
        const x = i % MAP_W, y = (i - x) / MAP_W;
        if (this._lotProblem(city, x, y) === null) since.delete(i);
      }
    }
    const zone = city.zone, footprint = city.footprint;
    if (!zone || !footprint) { this.lotHint = null; return []; }
    const hx = this.hover.x, hy = this.hover.y;
    const marked = [];
    let hint = null;
    const ty0 = Math.max(0, Math.ceil(range.cy - range.r));
    const ty1 = Math.min(MAP_H - 1, Math.floor(range.cy + range.r));
    for (let ty = ty0; ty <= ty1; ty++) {
      const span = Scene._rowSpan(range, ty);
      if (!span) continue;
      const row = ty * MAP_W;
      for (let tx = span[0]; tx <= span[1]; tx++) {
        const i = row + tx;
        if (!zone[i] || footprint[i]) { since.delete(i); continue; }
        const reason = this._lotProblem(city, tx, ty);
        if (reason === null) { since.delete(i); continue; }
        if (!since.has(i)) since.set(i, day);
        if (tx === hx && ty === hy) hint = LOT_HINTS[reason] || null;
        if (day - since.get(i) >= LOT_MARKER_AFTER_DAYS) marked.push({ x: tx, y: ty, i, reason });
      }
    }
    this.lotHint = hint;
    return marked;
  }

  // lotProblem() on a city that has the grids it reads; a stub city without
  // them (older tests, previews) has no stuck lots.
  _lotProblem(city, x, y) {
    if (typeof cityMod.lotProblem !== 'function') return null;
    if (!city.powerCover || !city.waterLive || !city.power || !city.waterSupply) return null;
    try {
      return cityMod.lotProblem(city, x, y);
    } catch {
      return null;
    }
  }

  // The marker of one stuck lot, at its tile's centre (world space).
  _drawLotMarker(lot) {
    const ctx = this.ctx;
    const p = isoToScreen(lot.x, lot.y);
    ctx.globalAlpha = 1;
    if (typeof this._draw.drawLotMarker === 'function') {
      this._draw.drawLotMarker(ctx, p.x, p.y, lot.reason);
      return;
    }
    drawLotMarker(ctx, p.x, p.y, lot.reason);
  }

  _drawLotMarkers(stuck) {
    for (const lot of stuck) this._drawLotMarker(lot);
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
    const ctx = this.ctx; // world space
    const terrain = city.terrain || [], zone = city.zone || [], road = city.road || [];
    const bridge = city.bridge || null;
    // The tiles read their neighbours from the live map (zone strips once
    // around a lot, shores toward the water).
    if (this._draw.setMap) this._draw.setMap(city);
    const water = city.water || null;
    // Which pipes carry water (see the WATER RULE in city.js); a city
    // without the grid shows every pipe as live.
    const waterLive = city.waterLive || null;
    const ty0 = Math.max(0, Math.ceil(range.cy - range.r));
    const ty1 = Math.min(MAP_H - 1, Math.floor(range.cy + range.r));
    for (let ty = ty0; ty <= ty1; ty++) {
      const span = Scene._rowSpan(range, ty);
      if (!span) continue;
      const row = ty * MAP_W;
      for (let tx = span[0]; tx <= span[1]; tx++) {
        const i = row + tx;
        const sx = (tx - ty) * HW, sy = (tx + ty) * HH;
        if (bridge && bridge[i] && this._draw.drawBridge) {
          // A bridge is water under a deck. The deck joins only other bridge
          // tiles, so its ramps come down where the run meets the road.
          this._draw.drawBridge(ctx, sx, sy, Scene._bridgeNeighbors(bridge, tx, ty));
        } else {
          this._draw.drawTile(ctx, sx, sy, terrain[i], zone[i] || 0, road[i] || 0,
            Scene._roadNeighbors(road, tx, ty));
        }
        if (water && water[i] && this._draw.drawPipe) {
          const live = !waterLive || !!waterLive[i];
          this._draw.drawPipe(ctx, sx, sy, Scene._pipeNeighbors(water, tx, ty), !!road[i], this.pipeToolActive, live);
          // A pipe under the street shows as a flush cover; the lane markings
          // stay on top of it.
          if (road[i] && this._draw.drawRoadMarks) this._draw.drawRoadMarks(ctx, sx, sy, Scene._roadNeighbors(road, tx, ty));
        }
      }
    }
    // The water around the bridges (their reflection) goes over the tiles of
    // the next row, which would otherwise cover it.
    if (bridge && this._draw.drawBridgeWater) {
      for (let ty = ty0; ty <= ty1; ty++) {
        const span = Scene._rowSpan(range, ty);
        if (!span) continue;
        const row = ty * MAP_W;
        for (let tx = span[0]; tx <= span[1]; tx++) {
          if (!bridge[row + tx]) continue;
          const n = Scene._bridgeNeighbors(bridge, tx, ty);
          this._draw.drawBridgeWater(ctx, (tx - ty) * HW, (tx + ty) * HH, n);
          if (this._draw.drawBridgeRampFoot) this._draw.drawBridgeRampFoot(ctx, (tx - ty) * HW, (tx + ty) * HH, n);
        }
      }
    }
  }

  // Bitmask of neighbouring bridge tiles (same bit layout as _roadNeighbors).
  static _bridgeNeighbors(bridge, tx, ty) {
    let n = 0;
    if (ty > 0 && bridge[(ty - 1) * MAP_W + tx]) n |= 1;
    if (tx < MAP_W - 1 && bridge[ty * MAP_W + tx + 1]) n |= 2;
    if (ty < MAP_H - 1 && bridge[(ty + 1) * MAP_W + tx]) n |= 4;
    if (tx > 0 && bridge[ty * MAP_W + tx - 1]) n |= 8;
    return n;
  }

  // Height of the road surface above the ground at (x, y), in tile heights:
  // the deck on a bridge, the slope on its ramps, 0 on land (bridgeLift).
  _deckLift(city, x, y) {
    return bridgeLift(city, x, y);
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

  // Sides of a road tile that carry a sidewalk, in the road bitmask order
  // (1 north, 2 east, 4 south, 8 west): the sides whose neighbour is a zoned
  // lot or a building footprint, the same rule the road tiles use to pave
  // their sidewalks. 0 for anything that is not a road tile.
  static _sidewalkSides(city, x, y) {
    const tx = Math.round(x), ty = Math.round(y);
    if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return 0;
    if (!city?.road || !city.road[ty * MAP_W + tx]) return 0;
    const zone = city.zone, foot = city.footprint;
    const lot = (qx, qy) => {
      if (qx < 0 || qy < 0 || qx >= MAP_W || qy >= MAP_H) return false;
      const i = qy * MAP_W + qx;
      return (zone && zone[i] > 0) || (foot && foot[i] > 0);
    };
    let m = 0;
    if (lot(tx, ty - 1)) m |= 1;
    if (lot(tx + 1, ty)) m |= 2;
    if (lot(tx, ty + 1)) m |= 4;
    if (lot(tx - 1, ty)) m |= 8;
    return m;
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
  // The world transform: iso world coordinates, scaled by the camera zoom.
  _setWorldTransform() {
    const ctx = this.ctx, dpr = this._dpr, cam = this.camera, z = cam.zoom;
    ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * (this._vw / 2 - cam.x * z), dpr * (this._vh / 2 - cam.y * z));
  }
  _restoreWorldTransform() { this._setWorldTransform(); }

  _drawNight(range) {
    const darkness = this.nightAmount();
    this.night = darkness;
    if (!(darkness > 0)) return;
    const ctx = this.ctx;
    if (typeof this._draw.drawNightTint === 'function') {
      // One layer over the whole view. Tinting tile by tile stacked the
      // translucent shade along every tile edge, a dark grid at night.
      const dpr = this._dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this._draw.drawNightTint(ctx, 0, 0, this._vw, this._vh, darkness);
      this._restoreWorldTransform();
      return;
    }
    // Older draw module: tile by tile.
    if (typeof this._draw.drawTileShade !== 'function') return;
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

  // Lit windows are painted again above the night shade, so the lights of
  // a powered building stay bright while its walls darken.
  _drawWindowGlow(city, range) {
    if (!(this.nightAmount() > 0) || typeof this._draw.drawBuildingGlow !== 'function') return;
    const ctx = this.ctx; // world space
    const buildings = city.buildings || [];
    for (const b of buildings) {
      if (!b || b.abandoned || !b.powered) continue;
      const w = b.w || 1, h = b.h || 1;
      const px = clamp(range.cx, b.x, b.x + w - 1);
      const py = clamp(range.cy, b.y, b.y + h - 1);
      if (!Scene._tileVisible(range, px, py, SPRITE_MARGIN)) continue;
      const p = isoToScreen(b.x + (w - 1) / 2, b.y + (h - 1) / 2);
      // The promenade and the pier need the same shore mask and parity as
      // the day draw, or their lamps would never light (the glow mesh is
      // built for the preview values).
      const shore = BUILDINGS[b.type]?.shore ? Scene._waterSides(city, b.x, b.y) : 0;
      this._draw.drawBuildingGlow(ctx, p.x, p.y, b, { time: this.time / 1000, night: this.nightAmount(), powered: true, abandoned: false, zoom: this.camera.zoom, shore, parity: (b.x + b.y) & 1 });
    }
  }

  // Headlights and taillights are painted again above the night shade, like
  // the lit windows of buildings.
  _drawVehicleGlow(range) {
    const night = this.nightAmount();
    if (!(night > 0) || typeof this._draw.drawVehicleGlow !== 'function') return;
    const traffic = this.game && this.game.traffic;
    if (!traffic) return;
    const agents = traffic.agents || [];
    if (!agents.length) return;
    const ctx = this.ctx; // world space
    for (const a of agents) {
      if (!a || !Number.isFinite(a.x) || !Number.isFinite(a.y)) continue;
      if (!Scene._tileVisible(range, a.x, a.y, 2)) continue;
      const p = isoToScreen(a.x, a.y);
      const city = this.game && this.game.city;
      p.y -= bridgeLift(city, a.x, a.y) * HH * 2;
      const pitch = a.kind === 'ped' ? null : bridgePitch(city, a.x, a.y);
      this._draw.drawVehicleGlow(ctx, p.x, p.y, a, { time: this.time / 1000, night, ...(pitch ? { shear: pitch } : {}) });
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
    const ctx = this.ctx; // world space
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
    // Power and water views: the grid that says whether a lot is reached.
    // An empty zoned lot outside it is what the player must fix, so it is
    // marked in UNCOVERED_LOT_COLOR whatever else the view tints it with.
    const reach = name === 'power' ? city.powerCover || null : name === 'water' ? city.waterLive || null : null;
    const uncoveredLot = reach ? this._uncoveredLot(city) : null;
    const mark = (tx, ty) => {
      ctx.globalAlpha = UNCOVERED_LOT_ALPHA;
      fillDiamond(ctx, (tx - ty) * HW, (tx + ty) * HH, UNCOVERED_LOT_COLOR);
      ctx.fillStyle = color;
    };
    const ty0 = Math.max(0, Math.ceil(range.cy - range.r));
    const ty1 = Math.min(MAP_H - 1, Math.floor(range.cy + range.r));
    for (let ty = ty0; ty <= ty1; ty++) {
      const span = Scene._rowSpan(range, ty);
      if (!span) continue;
      const row = ty * MAP_W;
      for (let tx = span[0]; tx <= span[1]; tx++) {
        const v = values ? values[row + tx] : 0;
        const uncovered = uncoveredLot && !reach[row + tx] && uncoveredLot[row + tx];
        if (values && !(v > 0)) {
          if (uncovered) mark(tx, ty);
          continue; // nothing else to show on this tile
        }
        ctx.globalAlpha = values ? 0.18 + 0.55 * clamp(v / max, 0, 1) : 0.12;
        // the same scanline rows as the tile, so the tint has crisp 2:1 edges
        fillDiamond(ctx, (tx - ty) * HW, (tx + ty) * HH, color);
        if (uncovered) mark(tx, ty);
      }
    }
    ctx.globalAlpha = 1;
  }

  // 1 on the empty zoned land tiles of the city (a lot that wants a building
  // and has none), 0 elsewhere.
  _uncoveredLot(city) {
    const zone = city.zone, terrain = city.terrain, road = city.road;
    if (!zone || !terrain || !road) return null;
    const footprint = city.footprint || null;
    const out = new Uint8Array(MAP_W * MAP_H);
    for (let i = 0; i < out.length; i++) {
      out[i] = zone[i] && !(footprint && footprint[i]) && terrain[i] !== TILE.WATER && !road[i] ? 1 : 0;
    }
    return out;
  }

  // Selection, hover diamond and the tool preview, in world space.
  _drawCursor(range) {
    const ctx = this.ctx; // world space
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
      const city = this.game && this.game.city;
      const terrain = (city && city.terrain) || null;
      for (const [tx, ty] of tileLine(drag.x0, drag.y0, drag.x1, drag.y1)) {
        // A road dragged over water shows as a bridge deck (the sim decides
        // whether it may be built); pipes and zones keep the tool colour.
        const overWater = !tool.zone && tool.id !== 'pipe' && terrain && terrain[ty * MAP_W + tx] === TILE.WATER;
        ctx.fillStyle = overWater ? C.bridgeWall : color;
        ctx.strokeStyle = overWater ? C.bridgeWall : color;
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
    // Touch events: cancelled (non-passive) so the browser adds nothing of
    // its own to a gesture on the map, and followed where a browser leaves
    // the pointer events for a finger out (see _onTouchStart).
    this._on(canvas, 'touchstart', (ev) => this._onTouchStart(ev), { passive: false });
    this._on(canvas, 'touchmove', (ev) => this._onTouchMove(ev), { passive: false });
    this._on(canvas, 'touchend', (ev) => this._onTouchEnd(ev, true), { passive: false });
    this._on(canvas, 'touchcancel', (ev) => this._onTouchEnd(ev, false), { passive: false });
    this._on(canvas, 'wheel', (ev) => this._onWheel(ev), { passive: false });
    // Safari: trackpad pinch and rotate arrive as gesture events.
    this._on(canvas, 'gesturestart', (ev) => this._onGestureStart(ev));
    this._on(canvas, 'gesturechange', (ev) => this._onGestureChange(ev));
    this._on(canvas, 'gestureend', (ev) => this._onGestureEnd(ev));
    this._on(canvas, 'contextmenu', (ev) => ev.preventDefault && ev.preventDefault());
    if (win) {
      // Drags may end outside the canvas; keys and resize live on the window.
      // Outside an active gesture the canvas listener is enough.
      const active = (fn) => (ev) => { if (this._drag || this._pan || this._touches.size) fn(ev); };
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
    if (ev.pointerType === 'touch') {
      claimKey(ev);
      this._capture(ev);
      this._touchDown(ev.pointerId, this._eventPos(ev), eventTime(ev));
      return;
    }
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
    if (ev.pointerType === 'touch') {
      this._touchMove(ev.pointerId, this._eventPos(ev));
      return;
    }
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
    if (ev.pointerType === 'touch') {
      this._touchUp(ev.pointerId, this._eventPos(ev), commit, eventTime(ev));
      return;
    }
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
    if (ev.pointerType === 'touch') return; // a lifted finger: _touchUp closed it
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

  // ---------- touch ----------
  //
  // Phones have no right button and no wheel, so the map is driven by touch
  // gestures (docs/phone-touch.md). Every finger is a pointer event with
  // pointerType 'touch' (iOS 13+ and Android send them for each finger); the
  // touch events of the same gesture are cancelled, and only where a browser
  // leaves the pointer events out do they feed the gesture instead. The
  // state is this._touches (finger -> { x, y, sx, sy, t0, ... }) and
  // this._gesture (the two-finger gesture in progress, or null).
  //
  //   one finger   the camera follows the finger from the first pixel; a
  //                release that moved < TAP_SLOP px within TAP_MS (or after a
  //                still LONG_PRESS_MS) is a tap: the tool on that one tile
  //   two fingers  the map follows the midpoint; when the fingers' distance
  //                changes by PINCH_RATIO the gesture is a pinch and zooms
  //                around the midpoint; with a line tool selected and no
  //                pinch, the midpoint's path lays the line instead
  //   tap          the same call the desktop click makes (_commitDrag)

  _onTouchStart(ev) {
    ev.preventDefault(); // non-passive: no scroll, double-tap zoom or text selection
    if (ev.__sceneHandled) return;
    ev.__sceneHandled = true;
    // Browsers send pointer events and touch events for one and the same
    // finger (pointerdown first). Whichever family reports the gesture
    // first drives it; the other is only cancelled, so nothing counts twice.
    if (this._touchFeed === null) this._touchFeed = this._touches.size ? 'pointer' : 'touch';
    if (this._touchFeed !== 'touch') return;
    const now = eventTime(ev);
    for (const t of touchList(ev.touches)) {
      const pt = this._eventPos(t);
      if (this._touches.has(t.identifier)) this._touchMove(t.identifier, pt);
      else this._touchDown(t.identifier, pt, now);
    }
  }

  _onTouchMove(ev) {
    ev.preventDefault();
    if (ev.__sceneHandled) return;
    ev.__sceneHandled = true;
    if (this._touchFeed !== 'touch') return;
    for (const t of touchList(ev.touches)) this._touchMove(t.identifier, this._eventPos(t));
  }

  _onTouchEnd(ev, commit) {
    ev.preventDefault();
    if (ev.__sceneHandled) return;
    ev.__sceneHandled = true;
    if (this._touchFeed !== 'touch') return;
    // Fingers still down may have moved since the last touchmove; the ones
    // that lifted (changedTouches) end.
    for (const t of touchList(ev.touches)) this._touchMove(t.identifier, this._eventPos(t));
    for (const t of touchList(ev.changedTouches)) this._touchUp(t.identifier, this._eventPos(t), commit, eventTime(ev));
  }

  // A finger landed at (pt). One finger pans from here; the second starts the
  // two-finger gesture; a third changes nothing (the first two own it).
  _touchDown(id, pt, now) {
    const t = { id, x: pt.x, y: pt.y, sx: pt.x, sy: pt.y, t0: now, long: false, tap: true, moved: 0, timer: null };
    this._touches.set(id, t);
    this._pointer = { x: pt.x, y: pt.y };
    this._updateHover();
    if (this._touches.size === 1) {
      this.panning = true;
      t.timer = setTimeout(() => this._longPress(id), LONG_PRESS_MS);
    } else if (this._touches.size === 2) {
      this._beginTwoFinger();
    }
  }

  // 500 ms without moving: the ghost under the finger is a placement preview
  // and letting go places, however long the finger was down.
  _longPress(id) {
    const t = this._touches.get(id);
    if (!t) return;
    t.timer = null;
    if (this._touches.size === 1 && Math.hypot(t.x - t.sx, t.y - t.sy) < TAP_SLOP) t.long = true;
  }

  // The two fingers the gesture belongs to (the first two that landed).
  _pair() {
    return [...this._touches.values()].slice(0, 2);
  }

  _midpoint(a, b) {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  _beginTwoFinger() {
    const [a, b] = this._pair();
    for (const t of [a, b]) {
      t.tap = false; // a two-finger gesture never taps
      if (t.timer) clearTimeout(t.timer);
      t.timer = null;
    }
    const mid = this._midpoint(a, b);
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const tool = TOOL_BY_ID.get(this.tool);
    const g = { dist0: dist, baseDist: dist, lastMid: mid, streak: 0, pinched: false, line: false };
    this._gesture = g;
    this.panning = true;
    if (tool && tool.kind === 'line') {
      // The line runs from where the gesture began along the midpoint's path;
      // the preview is the scene's ordinary line drag (tileLine), applied on
      // release like a mouse drag.
      const c = this._clampTile(mid);
      const onMap = this.tileAtScreen(mid.x, mid.y).x >= 0;
      g.line = true;
      this._drag = {
        kind: 'line', tool, touch: true,
        x0: c.x, y0: c.y, x1: c.x, y1: c.y, // tiles, clamped to the map
        sx: mid.x, sy: mid.y, moved: false,
        startOnMap: onMap, onMap,
      };
      this.dragging = true;
      this.panning = false;
    }
  }

  _touchMove(id, pt) {
    const t = this._touches.get(id);
    if (!t) return;
    const px = t.x, py = t.y;
    t.x = pt.x; t.y = pt.y;
    // The furthest the finger got from where it landed: a tap is a release
    // that never moved away, even if it wandered and came back.
    t.moved = Math.max(t.moved, Math.hypot(t.x - t.sx, t.y - t.sy));
    if (this._touches.size === 1) {
      // One finger: the camera follows it with no lag, like a right drag.
      this.panBy(-(t.x - px) / this.worldScale, -(t.y - py) / this.worldScale);
      this._pointer = { x: t.x, y: t.y };
      this._updateHover();
      return;
    }
    if (!this._gesture) this._beginTwoFinger(); // fingers left over from an ended gesture
    const g = this._gesture;
    const [a, b] = this._pair();
    const mid = this._midpoint(a, b);
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    if (!g.pinched) {
      // Past the ratio for PINCH_EVENTS moves in a row: a pinch from now on.
      // (One finger's move arriving before the other's changes the distance
      // for a moment in any two-finger drag, so one event proves nothing.) A
      // line in progress gives way to it (a pinch never builds), and the
      // wheel's half notch is thrown away, as for a trackpad pinch.
      const r = dist / g.dist0;
      g.streak = (r >= PINCH_RATIO || r <= 1 / PINCH_RATIO) ? g.streak + 1 : 0;
      if (g.streak >= PINCH_EVENTS) {
        g.pinched = true;
        this._wheel = 0;
        this._cancelTouchDrag();
      }
    }
    if (g.line) {
      const c = this._clampTile(mid);
      const d = this._drag;
      if (d && d.touch) {
        if (c.x !== d.x1 || c.y !== d.y1) d.moved = true;
        d.x1 = c.x; d.y1 = c.y;
        d.onMap = this.tileAtScreen(mid.x, mid.y).x >= 0;
      }
    } else {
      // The map follows the midpoint; a pinch zooms around it, by the change
      // since the zoom last matched the fingers (so the change that made it a
      // pinch is included).
      this.panBy(-(mid.x - g.lastMid.x) / this.worldScale, -(mid.y - g.lastMid.y) / this.worldScale);
      if (g.pinched && dist !== g.baseDist) {
        this.zoomAt(mid.x, mid.y, dist / g.baseDist);
        g.baseDist = dist;
      }
    }
    g.lastMid = mid;
    this._pointer = mid;
    this._updateHover();
  }

  _cancelTouchDrag() {
    const g = this._gesture;
    if (!g || !g.line) return;
    g.line = false;
    if (this._drag && this._drag.touch) {
      this._drag = null;
      this.dragging = false;
    }
    this.panning = true;
  }

  // A finger lifted. The two-finger gesture ends as soon as one of its
  // fingers does (a line still in progress is applied); a finger left down
  // goes on panning and never becomes a tap. The last finger to leave may
  // tap.
  _touchUp(id, pt, commit, now) {
    const t = this._touches.get(id);
    if (!t) return;
    this._touches.delete(id);
    if (t.timer) clearTimeout(t.timer);
    if (this._gesture) {
      const g = this._gesture;
      this._gesture = null;
      const d = this._drag;
      if (d && d.touch) {
        this._drag = null;
        this.dragging = false;
        if (g.line && commit) this._commitDrag(d);
      }
      const rest = this._pair();
      for (const r of rest) r.tap = false;
      this.panning = rest.length > 0;
      if (rest.length === 1) {
        this._pointer = { x: rest[0].x, y: rest[0].y };
        this._updateHover();
      } else if (rest.length === 0) {
        this._touchEnded();
      }
      return;
    }
    if (this._touches.size) return; // a finger left over: not the one that pans
    this.panning = false;
    const moved = Math.max(t.moved, Math.hypot(pt.x - t.sx, pt.y - t.sy));
    const held = now - t.t0;
    if (commit && t.tap && moved < TAP_SLOP && (held < TAP_MS || t.long)) {
      this._pointer = { x: pt.x, y: pt.y };
      this._updateHover();
      const tool = TOOL_BY_ID.get(this.tool);
      const c = this._clampTile(pt);
      const onMap = this.hover.x >= 0;
      this._commitDrag({ kind: tool ? tool.kind : 'click', tool, x0: c.x, y0: c.y, x1: c.x, y1: c.y, startOnMap: onMap, onMap });
    }
    this._touchEnded();
  }

  // No finger is down: there is no hover on a touch screen.
  _touchEnded() {
    this._touchFeed = null;
    this._pointer = null;
    this.hover.x = -1;
    this.hover.y = -1;
  }

  // Wheel events come from a mouse wheel and from trackpad gestures alike:
  //   mouse wheel       deltaY in whole notches (100 per notch), no deltaX
  //   two-finger drag   small fractional deltas, usually both deltaX and deltaY
  //   pinch             ctrlKey = true, deltaY scales with the pinch (Chrome,
  //                     Edge, Firefox); Safari sends gesturechange events
  // So the mouse wheel keeps zooming in steps, a two-finger drag pans the
  // map, and a pinch zooms smoothly around the cursor.
  _onWheel(ev) {
    if (ev.__sceneHandled) return;
    ev.__sceneHandled = true;
    claimKey(ev);
    const pt = this._eventPos(ev);
    this._pointer = pt;
    const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1;
    const dx = (Number(ev.deltaX) || 0) * unit;
    const dy = (Number(ev.deltaY) || 0) * unit;
    if (ev.ctrlKey) {
      // A pinch: the zoom follows the fingers, so it feels direct. Browsers
      // report the pinch as a deltaY in the same units as a scroll; the
      // factor is chosen so a comfortable pinch is about one zoom step.
      this._wheel = 0;
      this.zoomAt(pt.x, pt.y, Math.pow(2, -dy / PINCH_STEP));
    } else if (isTrackpadScroll(dx, dy)) {
      // A two-finger drag on a trackpad. The deltas are in the scroll
      // direction, which with "natural scrolling" (the default on macOS)
      // is opposite to the fingers: a swipe up scrolls down. So the map
      // moves by the delta, with the fingers, as a page's content does.
      this._wheel = 0;
      this.panBy(dx / this.worldScale, dy / this.worldScale);
    } else {
      // Wheel travel accumulates to whole zoom steps (one mouse notch = 100);
      // reversing direction starts a fresh notch.
      if (Math.sign(dy) !== Math.sign(this._wheel)) this._wheel = 0;
      this._wheel += dy;
      while (this._wheel >= WHEEL_STEP) { this.zoomAt(pt.x, pt.y, 1 / 1.15); this._wheel -= WHEEL_STEP; }
      while (this._wheel <= -WHEEL_STEP) { this.zoomAt(pt.x, pt.y, 1.15); this._wheel += WHEEL_STEP; }
    }
    this._updateHover();
  }

  // Safari reports a trackpad pinch as gesture events, not as ctrl+wheel.
  // (A finger pinch never reaches here: it is a touch gesture, and while
  // fingers are down the touch path owns the zoom.)
  _onGestureChange(ev) {
    if (ev.__sceneHandled) return;
    ev.__sceneHandled = true;
    if (this._touches.size) return;
    claimKey(ev);
    const scale = Number(ev.scale) || 1;
    if (!(scale > 0)) return;
    const pt = this._eventPos(ev);
    this._pointer = pt;
    const factor = this._gestureScale ? scale / this._gestureScale : 1;
    this._gestureScale = scale;
    if (factor !== 1) this.zoomAt(pt.x, pt.y, factor);
    this._updateHover();
  }

  _onGestureStart(ev) {
    if (ev.__sceneHandled) return;
    ev.__sceneHandled = true;
    if (this._touches.size) return;
    claimKey(ev);
    this._gestureScale = Number(ev.scale) || 1;
    this._pointer = this._eventPos(ev);
  }

  _onGestureEnd(ev) {
    if (ev.__sceneHandled) return;
    ev.__sceneHandled = true;
    claimKey(ev);
    this._gestureScale = 0;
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
    if (k === '+' || k === '=' || k === 'Add' || k === '-' || k === '_' || k === 'Subtract') {
      // Zoom a step at the pointer, like the wheel does, so the tile being
      // looked at stays put (it used to zoom at the screen centre and the
      // view drifted). Without a pointer on the map yet, the screen centre.
      const in_ = k === '+' || k === '=' || k === 'Add';
      const factor = in_ ? 1.15 : 1 / 1.15;
      const at = this._pointer;
      if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) this.zoomAt(at.x, at.y, factor);
      else this.zoomBy(factor);
      claimKey(ev);
      return;
    }
    if (k === 'Home') {
      // Centre the map on its middle tile (the genre's reset key).
      this.camera.x = (MAP_W - MAP_H) * HW / 2;
      this.camera.y = (MAP_W + MAP_H - 2) * HH / 2;
      this._clampCamera();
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
    // Fingers still down when the window lost focus are forgotten.
    for (const t of this._touches.values()) if (t.timer) clearTimeout(t.timer);
    this._touches.clear();
    this._gesture = null;
    this._touchFeed = null;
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
