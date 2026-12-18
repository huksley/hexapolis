// Scene tests: camera, input -> commands, rendering robustness.
// Node has no DOM, so the canvas is a fake with a recording 2D context.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scene, tileLine, ZOOM_MIN, ZOOM_MAX, ZOOM_DEFAULT, WHEEL_STEP, PINCH_STEP, OVERLAYS, OVERLAY_COLORS, isTrackpadScroll } from '../src/render/scene.js';
import { EventBus, MAP_W, MAP_H, TOOLS, TILE, TILE_W, TILE_H, isoToScreen, TICKS_PER_DAY } from '../src/sim/core.js';
import { createCity, placeBuilding, recompute } from '../src/sim/city.js';
import { C as PALETTE_C } from '../src/render/palette.js';

// ---------- fake DOM ----------

// Records every context call; property writes are kept (fillStyle & co) and
// each recorded call snapshots globalAlpha so tests can read it back.
function recordingCtx() {
  const calls = [];
  const props = {};
  return new Proxy({ calls, props }, {
    get(target, key) {
      if (key in target) return target[key];
      if (key in props) return props[key];
      return (...args) => {
        calls.push(Object.assign([key, ...args], { alpha: props.globalAlpha }));
      };
    },
    set(target, key, value) {
      if (key === 'fillStyle' || key === 'strokeStyle') calls.push([key, value]);
      if (key in target) target[key] = value; else props[key] = value;
      return true;
    },
  });
}

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, {
      clientX: 0, clientY: 0, button: 0, pointerId: 1, pointerType: 'mouse',
      key: '', ctrlKey: false, metaKey: false, altKey: false, deltaMode: 0, deltaX: 0, deltaY: 0, scale: 1,
      defaultPrevented: false, target: null,
    }, init);
  }
  preventDefault() { this.defaultPrevented = true; }
}

function fakeTarget() {
  const listeners = new Map();
  const options = new Map(); // listener options per event type (the last registered)
  return {
    listeners, options,
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      options.set(type, opts);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    // Dispatch like the browser: handler exceptions are reported, not swallowed.
    fire(type, init) {
      const ev = init instanceof FakeEvent ? init : new FakeEvent(type, init);
      for (const fn of [...(listeners.get(type) || [])]) fn.call(this, ev);
      return ev;
    },
  };
}

function fakeCanvas(width = 400, height = 300) {
  const t = fakeTarget();
  return Object.assign(t, {
    width: 0, height: 0, clientWidth: width, clientHeight: height,
    style: {}, // CSSStyleDeclaration stand-in (the scene sets touch-action here)
    getContext: () => t.ctx || (t.ctx = recordingCtx()),
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
    setPointerCapture() { t.captured = true; },
  });
}

function stubGame() {
  const city = {
    terrain: new Array(MAP_W * MAP_H).fill('grass'),
    zone: new Uint8Array(MAP_W * MAP_H),
    road: new Uint8Array(MAP_W * MAP_H),
    water: new Uint8Array(MAP_W * MAP_H),
    buildings: [],
    funds: 20000,
  };
  const calls = [];
  const rec = (name) => (...args) => { calls.push([name, ...args]); return true; };
  return {
    city, calls,
    speed: 1,
    zoneRect: rec('zoneRect'), zoneLine: rec('zoneLine'),
    buildRoadLine: rec('buildRoadLine'), placeBuilding: rec('placeBuilding'),
    bulldozeRect: rec('bulldozeRect'), layPipeLine: rec('layPipeLine'),
  };
}

// Number of tiles the scene draws in one frame with the counting adapter.
function countingTiles(scene) {
  const d = countingDraw();
  const real = scene._draw;
  scene._draw = d;
  try { scene.render(); } finally { scene._draw = real; }
  return d.tiles.length;
}

// A stand-in for src/render/draw.js that records which tiles, buildings and
// vehicles the scene hands to the sprite renderer, without drawing anything.
function countingDraw() {
  const d = { tiles: [], buildings: [], vehicles: [], order: [], shades: 0, tints: [], animTime: null };
  d.drawTile = (ctx, sx, sy, terrain, zone, road, neighbors) => d.tiles.push({ sx, sy, terrain, zone, road, neighbors });
  d.bridges = []; d.bridgeWater = []; d.bridgeRampFeet = [];
  d.drawBridge = (ctx, sx, sy, neighbors) => d.bridges.push({ sx, sy, neighbors });
  d.drawBridgeWater = (ctx, sx, sy, neighbors) => d.bridgeWater.push({ sx, sy, neighbors });
  d.drawBridgeRampFoot = (ctx, sx, sy, neighbors) => d.bridgeRampFeet.push({ sx, sy, neighbors });
  // `order` keeps the sequence of buildings and vehicles as the scene draws them.
  d.drawBuilding = (ctx, sx, sy, b, opts) => { d.buildings.push({ sx, sy, b, opts }); d.order.push('b' + b.id); };
  d.drawVehicle = (ctx, sx, sy, a, opts) => { d.vehicles.push({ sx, sy, a, opts }); d.order.push('v' + a.id); };
  d.drawTileShade = () => { d.shades++; };
  // Lot markers (zoned lots that cannot grow) handed to the sprite renderer.
  // (the tile is the one whose diamond centre is sx, sy, as for buildings)
  d.lotMarkers = [];
  d.drawLotMarker = (ctx, sx, sy, reason) => {
    const tx = Math.round((sx / (TILE_W / 2) + sy / (TILE_H / 2)) / 2);
    const ty = Math.round((sy / (TILE_H / 2) - sx / (TILE_W / 2)) / 2);
    d.lotMarkers.push({ x: tx, y: ty, sx, sy, reason });
  };
  d.drawNightTint = (ctx, x, y, w, h, darkness) => { d.tints.push({ x, y, w, h, darkness }); };
  d.setAnimTime = (time) => { d.animTime = time; };
  return d;
}

function fakeWindow() {
  const t = fakeTarget();
  t.devicePixelRatio = 1;
  t.innerWidth = 400;
  t.innerHeight = 300;
  return t;
}

// Build a Scene over a fake canvas + fake window. The bus is wired the way
// src/main.js wires it (tool events -> scene.setTool), so tests switch tools
// with bus.emit('tool', ...) exactly like the HUD does.
function makeScene(t, { game = stubGame(), bus = new EventBus(), width = 400, height = 300 } = {}) {
  const canvas = fakeCanvas(width, height);
  const win = fakeWindow();
  // The scene reads window.devicePixelRatio on resize and binds its window
  // listeners at construction; install the fake for the whole test.
  const prev = globalThis.window;
  globalThis.window = win;
  t.after(() => {
    if (globalThis.window === win) {
      if (prev === undefined) delete globalThis.window; else globalThis.window = prev;
    }
  });
  const scene = new Scene(canvas, game, bus);
  bus.on('tool', ({ tool }) => scene.setTool(tool));
  return { scene, canvas, win, game, bus };
}

// Fire a pointer event on the canvas and then on the window, the way the
// browser delivers a bubbling event to both (the scene marks events it has
// handled, so nothing is processed twice).
function pointer(canvas, win, type, x, y, extra = {}) {
  const ev = new FakeEvent(type, { clientX: x, clientY: y, ...extra });
  canvas.fire(type, ev);
  win.fire(type, ev);
  return ev;
}

function drag(canvas, win, x0, y0, x1, y1) {
  pointer(canvas, win, 'pointerdown', x0, y0, { buttons: 1 });
  pointer(canvas, win, 'pointermove', (x0 + x1) / 2, (y0 + y1) / 2, { buttons: 1 });
  pointer(canvas, win, 'pointermove', x1, y1, { buttons: 1 });
  pointer(canvas, win, 'pointerup', x1, y1, { buttons: 0 });
}

// A finger as a browser reports it: a pointer event with pointerType 'touch'
// (canvas, then window, like pointer()), or a touch point of a touch event.
function finger(canvas, win, type, id, x, y, extra = {}) {
  return pointer(canvas, win, type, x, y, { pointerType: 'touch', pointerId: id, button: 0, ...extra });
}
const touchPoint = (id, x, y) => ({ identifier: id, clientX: x, clientY: y });
// A touch event with the given fingers down (and the ones that just changed,
// for touchend/touchcancel; default: all of them).
function touch(canvas, type, points, { changed = points, timeStamp } = {}) {
  const init = {
    touches: points.map(([id, x, y]) => touchPoint(id, x, y)),
    changedTouches: changed.map(([id, x, y]) => touchPoint(id, x, y)),
  };
  if (Number.isFinite(timeStamp)) init.timeStamp = timeStamp;
  return canvas.fire(type, new FakeEvent(type, init));
}

// Screen position (canvas CSS px) of a tile's diamond centre.
function tileScreen(scene, tx, ty) {
  const p = scene.tileToScreen(tx, ty);
  return [Math.round(p.x), Math.round(p.y)];
}

const count = (ctx, name) => ctx.calls.filter((c) => c[0] === name).length;
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));
// globalAlpha in effect for the n-th fill() call.
function fillAlpha(ctx, n) {
  return ctx.calls.filter((c) => c[0] === 'fill')[n].alpha;
}

const MAP_CENTRE = isoToScreen((MAP_W - 1) / 2, (MAP_H - 1) / 2);

// ---------- tests ----------

test('scene sizes the canvas to the viewport (with devicePixelRatio) and centers the map', (t) => {
  const { scene, canvas, win } = makeScene(t, { width: 400, height: 300 });
  assert.deepEqual([canvas.width, canvas.height], [400, 300]);
  // The middle of the 64x64 map lies between four tiles; tile 32,32 is the
  // one under the viewport centre.
  assert.deepEqual(scene.tileAtScreen(200, 150), { x: 32, y: 32 });
  assert.equal(scene.camera.zoom, ZOOM_DEFAULT);
  assert.ok(Math.abs(scene.camera.x - MAP_CENTRE.x) < 1e-9);
  assert.ok(Math.abs(scene.camera.y - MAP_CENTRE.y) < 1e-9);

  win.devicePixelRatio = 2;
  canvas.clientWidth = 640;
  canvas.clientHeight = 480;
  win.fire('resize');
  assert.deepEqual([canvas.width, canvas.height], [1280, 960], 'backing store = css size * dpr');
  assert.deepEqual(scene.tileAtScreen(320, 240), { x: 32, y: 32 }, 'still centered after resize');

  scene.centerOn(30, 34);
  assert.deepEqual(scene.tileAtScreen(320, 240), { x: 30, y: 34 });
  // Every tile of the map can be centred (the camera clamp keeps the
  // viewport centre on the map diamond, which contains every tile).
  for (const [tx, ty] of [[0, 0], [63, 63], [3, 5], [63, 0]]) {
    scene.centerOn(tx, ty);
    assert.deepEqual(scene.tileAtScreen(320, 240), { x: tx, y: ty });
  }
});

test('canvas laid out after construction: the first frame adopts its size', (t) => {
  const { scene, canvas } = makeScene(t, { width: 0, height: 0 });
  assert.deepEqual([canvas.width, canvas.height], [1, 1]);
  canvas.clientWidth = 800;
  canvas.clientHeight = 500;
  scene.frame(16);
  assert.deepEqual([canvas.width, canvas.height], [800, 500]);
  assert.deepEqual(scene.tileAtScreen(400, 250), { x: 32, y: 32 });
});

test('tileToScreen / screenToTile round-trip; hover follows the pointer', (t) => {
  const { scene, canvas } = makeScene(t);
  for (const [tx, ty] of [[0, 0], [10, 40], [63, 63], [31.5, 31.5]]) {
    const s = scene.tileToScreen(tx, ty);
    const t = scene.screenToTile(s.x, s.y);
    assert.ok(Math.abs(t.x - tx) < 1e-9 && Math.abs(t.y - ty) < 1e-9, `${tx},${ty}`);
  }
  // At zoom 2 one world unit is one CSS px: one tile east is 32 px right
  // and 16 px down on screen (a 64x32 CSS tile diamond).
  const a = scene.tileToScreen(10, 10), b = scene.tileToScreen(11, 10);
  assert.equal(scene.worldScale, 1);
  assert.ok(Math.abs(b.x - a.x - TILE_W / 2) < 1e-9 && Math.abs(b.y - a.y - TILE_H / 2) < 1e-9);
  // The map (4096 world px wide) is larger than the viewport at zoom 2.
  assert.ok(scene.tileToScreen(0, 0).y < 0, 'map corner is above the viewport');

  const [x, y] = tileScreen(scene, 30, 30);
  canvas.fire('pointermove', new FakeEvent('pointermove', { clientX: x + 5, clientY: y - 4 }));
  assert.deepEqual(scene.hover, { x: 30, y: 30 });
});

test('wheel zooms in smooth steps around the cursor and stays within ZOOM_MIN..ZOOM_MAX', (t) => {
  const { scene, canvas } = makeScene(t);
  const before = scene.tileAtScreen(120, 100);
  // A mouse notch is 100 units of wheel travel = one zoom step of 1.15x;
  // trackpad travel accumulates until it makes a whole step.
  const step = (dy) => canvas.fire('wheel', new FakeEvent('wheel', { clientX: 120, clientY: 100, deltaY: dy }));
  step(-WHEEL_STEP);
  assert.ok(Math.abs(scene.camera.zoom - ZOOM_DEFAULT * 1.15) < 1e-9, 'one notch = 1.15x');
  for (let i = 0; i < 60; i++) step(-WHEEL_STEP);
  assert.equal(scene.camera.zoom, ZOOM_MAX);
  assert.deepEqual(scene.tileAtScreen(120, 100), before, 'the tile under the cursor stays put');
  step(20);
  assert.equal(scene.camera.zoom, ZOOM_MAX, 'a fifth of a notch does nothing yet');
  for (let i = 0; i < 4; i++) step(20);
  assert.ok(Math.abs(scene.camera.zoom - ZOOM_MAX / 1.15) < 1e-9, 'five fifths make one step');
  for (let i = 0; i < 120; i++) step(WHEEL_STEP);
  assert.equal(scene.camera.zoom, ZOOM_MIN);
  assert.deepEqual(scene.tileAtScreen(120, 100), before);
  canvas.fire('wheel', new FakeEvent('wheel', { clientY: 150, deltaY: -WHEEL_STEP }));
  assert.ok(Math.abs(scene.camera.zoom - ZOOM_MIN * 1.15) < 1e-9, 'one notch in from the minimum');
  // Reversing the wheel direction starts a fresh notch.
  canvas.fire('wheel', new FakeEvent('wheel', { clientY: 150, deltaY: WHEEL_STEP / 2 }));
  canvas.fire('wheel', new FakeEvent('wheel', { clientY: 150, deltaY: -WHEEL_STEP }));
  assert.ok(Math.abs(scene.camera.zoom - ZOOM_MIN * 1.15 * 1.15) < 1e-9);
});

test('trackpad: a two-finger drag pans the map with the fingers and does not zoom', (t) => {
  const { scene, canvas } = makeScene(t);
  scene.setZoom(1.5);
  const cam0 = { ...scene.camera };
  const z0 = scene.camera.zoom;
  // Trackpad scroll: fractional deltas, both axes, many small events.
  const scroll = (dx, dy) => canvas.fire('wheel', new FakeEvent('wheel', { clientX: 300, clientY: 200, deltaX: dx, deltaY: dy }));
  for (let i = 0; i < 10; i++) scroll(4.6, -2.3);
  // The map moves with the fingers, as a page's content does under
  // natural scrolling: the scroll deltas ARE the movement. (The deltas
  // point the way the content should go: a swipe toward the lower right
  // sends positive deltas and the map moves toward the lower right.)
  const ws = scene.worldScale;
  assert.ok(Math.abs((scene.camera.x - cam0.x) - 46 / ws) < 1e-6, 'panned horizontally with the fingers');
  assert.ok(Math.abs((scene.camera.y - cam0.y) + 23 / ws) < 1e-6, 'panned vertically with the fingers');
  assert.equal(scene.camera.zoom, z0, 'a two-finger drag does not zoom');
  // A horizontal-only swipe pans too (it used to do nothing).
  const cam1 = { ...scene.camera };
  scroll(-30.5, 0);
  assert.ok(Math.abs((scene.camera.x - cam1.x) + 30.5 / ws) < 1e-6, 'a horizontal swipe pans');
  // A small vertical-only trackpad scroll pans as well.
  const cam2 = { ...scene.camera };
  scroll(0, 8.2);
  assert.ok(Math.abs((scene.camera.y - cam2.y) - 8.2 / ws) < 1e-6, 'a slow vertical scroll pans');
  // A vertical-only trackpad swipe that reports whole pixels pans too (it
  // used to be taken for a mouse wheel and zoomed).
  const cam3 = { ...scene.camera };
  for (let i = 0; i < 25; i++) scroll(0, 4);
  assert.ok(Math.abs((scene.camera.y - cam3.y) - 100 / ws) < 1e-6, 'a whole-pixel vertical swipe pans');
  assert.equal(scene.camera.zoom, z0, 'and does not zoom');
  assert.equal(scene.camera.zoom, z0, 'still no zoom');
  // A mouse notch in between still zooms one step: the two never mix.
  canvas.fire('wheel', new FakeEvent('wheel', { clientX: 300, clientY: 200, deltaY: -WHEEL_STEP }));
  assert.ok(Math.abs(scene.camera.zoom - z0 * 1.15) < 1e-9, 'a mouse notch zooms one step');
});

test('trackpad: a pinch zooms smoothly around the cursor (ctrl+wheel and Safari gestures)', (t) => {
  const { scene, canvas } = makeScene(t);
  scene.setZoom(1);
  const under = scene.tileAtScreen(200, 150);
  const pinch = (dy) => canvas.fire('wheel', new FakeEvent('wheel', { clientX: 200, clientY: 150, deltaY: dy, ctrlKey: true }));
  // Fingers apart: the browser reports a negative deltaY; zoom in.
  pinch(-PINCH_STEP / 2);
  const z1 = scene.camera.zoom;
  assert.ok(z1 > 1 && z1 < 1.5, 'half a pinch travel zooms in by less than a step of 2x');
  assert.ok(Math.abs(z1 - Math.SQRT2) < 1e-9, 'half the travel is the square root of 2');
  pinch(-PINCH_STEP / 2);
  assert.ok(Math.abs(scene.camera.zoom - 2) < 1e-9, 'a full pinch travel doubles the zoom');
  assert.deepEqual(scene.tileAtScreen(200, 150), under, 'the tile under the cursor stays put');
  assert.equal(scene.camera.zoom, ZOOM_MAX, 'clamped at ZOOM_MAX');
  // Fingers together: zoom out again.
  pinch(PINCH_STEP);
  assert.ok(Math.abs(scene.camera.zoom - 1) < 1e-9, 'zooms out with the pinch');
  // Pinch and scroll never mix: a pinch resets the zoom step accumulator,
  // so a half notch before and a half notch after it do not make a step.
  scene.setZoom(1);
  canvas.fire('wheel', new FakeEvent('wheel', { clientX: 200, clientY: 150, deltaY: -WHEEL_STEP / 2 }));
  assert.equal(scene.camera.zoom, 1, 'half a notch does nothing yet');
  pinch(-1);
  const zAfterPinch = scene.camera.zoom;
  canvas.fire('wheel', new FakeEvent('wheel', { clientX: 200, clientY: 150, deltaY: -WHEEL_STEP / 2 }));
  assert.equal(scene.camera.zoom, zAfterPinch, 'the pinch threw the half notch away');
  canvas.fire('wheel', new FakeEvent('wheel', { clientX: 200, clientY: 150, deltaY: -WHEEL_STEP / 2 }));
  canvas.fire('wheel', new FakeEvent('wheel', { clientX: 200, clientY: 150, deltaY: -WHEEL_STEP / 2 }));
  assert.ok(scene.camera.zoom > zAfterPinch, 'a whole notch after the pinch zooms a step');
  // Safari: gesturestart / gesturechange / gestureend with a scale.
  scene.setZoom(1);
  canvas.fire('gesturestart', new FakeEvent('gesturestart', { clientX: 200, clientY: 150, scale: 1 }));
  for (const scale of [1.05, 1.12, 1.2]) canvas.fire('gesturechange', new FakeEvent('gesturechange', { clientX: 200, clientY: 150, scale }));
  assert.ok(Math.abs(scene.camera.zoom - 1.2) < 1e-9, 'gesturechange scales the zoom with the fingers');
  assert.deepEqual(scene.tileAtScreen(200, 150), under, 'around the cursor');
  canvas.fire('gestureend', new FakeEvent('gestureend', { clientX: 200, clientY: 150, scale: 1 }));
  // A new gesture starts from its own scale, not from the last one.
  canvas.fire('gesturestart', new FakeEvent('gesturestart', { clientX: 200, clientY: 150, scale: 1 }));
  canvas.fire('gesturechange', new FakeEvent('gesturechange', { clientX: 200, clientY: 150, scale: 1.1 }));
  assert.ok(Math.abs(scene.camera.zoom - 1.2 * 1.1) < 1e-9, 'a second gesture continues from the new zoom');
});

test('pointer drag with the road tool calls buildRoadLine with integer tiles inside the map', (t) => {
  const { scene, canvas, win, game, bus } = makeScene(t);
  const [x0, y0] = tileScreen(scene, 30, 30);
  const [x1, y1] = tileScreen(scene, 36, 30);
  bus.emit('tool', { tool: 'road' });
  assert.equal(scene.tool, 'road');
  assert.equal(scene.dragging, false);
  canvas.fire('pointerdown', new FakeEvent('pointerdown', { clientX: x0, clientY: y0, buttons: 1 }));
  assert.equal(scene.dragging, true);
  assert.equal(canvas.captured, true, 'the canvas captures the pointer');
  // A pointermove during the drag is handled once even though canvas and
  // window listeners both see it.
  pointer(canvas, win, 'pointermove', x1, y1, { buttons: 1 });
  assert.deepEqual(scene.hover, { x: 36, y: 30 });
  pointer(canvas, win, 'pointerup', x1, y1);
  assert.equal(scene.dragging, false);
  assert.deepEqual(game.calls, [['buildRoadLine', 30, 30, 36, 30]]);
  assert.ok(game.calls[0].slice(1).every(Number.isInteger));
  scene.render(); // a render with no drag in progress

  drag(canvas, win, x1, y1, x0, y0);
  assert.deepEqual(game.calls[1], ['buildRoadLine', 36, 30, 30, 30], 'reverse drag keeps press -> release order');
});

test('road drag that leaves the map is clamped to the map edge', (t) => {
  const { scene, canvas, win, game } = makeScene(t);
  scene.setTool('road');
  scene.centerOn(50, 50);
  const [x, y] = tileScreen(scene, 50, 50);
  // Drag far past the map's south corner (below the bottom of the screen).
  drag(canvas, win, x, y, x, y + 3000);
  const call = game.calls.find((c) => c[0] === 'buildRoadLine');
  assert.ok(call, 'buildRoadLine was called');
  for (const v of call.slice(1)) assert.ok(Number.isInteger(v) && v >= 0 && v < MAP_W, `${v} in map`);
  assert.deepEqual(call.slice(1), [50, 50, 63, 63]);
});

test('rect tool drag calls zoneRect(x, y, w, h, zone); bulldoze calls bulldozeRect', (t) => {
  const { scene, canvas, win, game, bus } = makeScene(t);
  bus.emit('tool', { tool: 'zone-residential' });
  const [ax, ay] = tileScreen(scene, 36, 28);
  const [bx, by] = tileScreen(scene, 32, 32);
  drag(canvas, win, ax, ay, bx, by);
  assert.deepEqual(game.calls, [['zoneRect', 32, 28, 5, 5, 'residential']]);
  game.calls.length = 0;

  // Drag in the opposite screen direction: still a normalised rectangle.
  scene.setTool('zone-commercial');
  drag(canvas, win, bx, by, ax, ay);
  assert.deepEqual(game.calls, [['zoneRect', 32, 28, 5, 5, 'commercial']]);
  game.calls.length = 0;

  scene.setTool('bulldoze');
  drag(canvas, win, ax, ay, bx, by);
  assert.deepEqual(game.calls, [['bulldozeRect', 32, 28, 5, 5]]);
  game.calls.length = 0;


});

test('click tool with a building calls placeBuilding(type, x, y); inspect sets scene.selected', (t) => {
  const { scene, canvas, win, game } = makeScene(t);
  scene.setTool('place-park');
  const [x, y] = tileScreen(scene, 30, 30);
  drag(canvas, win, x, y, x, y);
  assert.deepEqual(game.calls, [['placeBuilding', 'park', 30, 30]]);

  scene.setTool('inspect');
  const [ix, iy] = tileScreen(scene, 30, 32);
  drag(canvas, win, ix, iy, ix, iy);
  assert.equal(game.calls.length, 1, 'inspect issues no command');
  assert.deepEqual(scene.selected, { x: 30, y: 32 });
  scene.setTool('road');
  assert.equal(scene.selected, null, 'leaving inspect clears the selection');
});

test('clicking outside the map issues no command and reports hover (-1,-1)', (t) => {
  // A viewport wider than the map (2048 px at zoom 0.5) has sky around it.
  const { scene, canvas, win, game } = makeScene(t, { width: 2400, height: 1200 });
  scene.setTool('road');
  scene.camera.zoom = ZOOM_MIN;
  scene.render();
  const north = scene.tileToScreen(0, 0);
  const skyX = Math.round(north.x), skyY = Math.round(Math.max(0, north.y - 60));
  assert.ok(north.y > 20, 'the north corner is on screen');
  canvas.fire('pointermove', new FakeEvent('pointermove', { clientX: skyX, clientY: skyY }));
  assert.deepEqual(scene.hover, { x: -1, y: -1 });
  drag(canvas, win, skyX, skyY, skyX + 1, skyY + 1);
  assert.equal(game.calls.length, 0, 'no command off-map');

  // Dragging from the map into the sky still builds up to the map edge.
  const [x, y] = tileScreen(scene, 2, 2);
  drag(canvas, win, x, y, skyX, skyY - 400);
  assert.deepEqual(game.calls, [['buildRoadLine', 2, 2, 0, 0]]);

  // Hover sky in the viewport's bottom-left corner (beyond the west edge).
  canvas.fire('pointermove', new FakeEvent('pointermove', { clientX: 10, clientY: 1100 }));
  assert.deepEqual(scene.hover, { x: -1, y: -1 });

  // Picking sky with inspect deselects.
  game.calls.length = 0;
  scene.setTool('inspect');
  scene.selected = { x: 3, y: 3 };
  drag(canvas, win, skyX, skyY, skyX, skyY);
  assert.equal(scene.selected, null, 'off-map inspect click deselects');
  assert.equal(game.calls.length, 0);
});

test('middle/right drag pans the camera without issuing commands', (t) => {
  const { scene, canvas, win, game } = makeScene(t);
  scene.setTool('road');
  const centreTile = () => scene.tileAtScreen(200, 150);

  // Drag the map up-left (the map follows the pointer): the camera moves
  // down-right by the same world px (zoom 1), so another tile comes under
  // the viewport centre.
  const before = { ...scene.camera }, tileBefore = centreTile();
  pointer(canvas, win, 'pointerdown', 200, 150, { button: 2, buttons: 2 });
  assert.equal(scene.panning, true);
  assert.equal(scene.dragging, false);
  pointer(canvas, win, 'pointermove', 160, 130, { button: 2, buttons: 2 });
  pointer(canvas, win, 'pointerup', 160, 130, { button: 2 });
  assert.equal(scene.panning, false);
  assert.equal(scene.camera.x, before.x + 40, 'pan x');
  assert.ok(scene.camera.y >= before.y + 20 - 1e-9, 'pan y (at least the requested amount)');
  assert.notDeepEqual(centreTile(), tileBefore);
  assert.equal(game.calls.length, 0);

  // The map must not scroll away: the camera is clamped to the map.
  pointer(canvas, win, 'pointerdown', 200, 150, { button: 2, buttons: 2 });
  pointer(canvas, win, 'pointermove', -5000, -5000, { button: 2, buttons: 2 });
  pointer(canvas, win, 'pointerup', -5000, -5000, { button: 2 });
  assert.ok(scene.camera.y > before.y, 'still on the map (clamped)');
  assert.ok(scene.tileToScreen(63, 63).y > 0, 'map bottom edge still in the viewport');

  // The same with the middle button, dragging down-right so the map
  // follows the pointer and the camera moves up-left, back toward the
  // centre (it sits on the map's south-east edge after the clamped drag).
  const b2 = { ...scene.camera };
  pointer(canvas, win, 'pointerdown', 200, 150, { button: 1, buttons: 4 });
  pointer(canvas, win, 'pointermove', 300, 200, { button: 1, buttons: 4 });
  assert.ok(Math.abs(scene.camera.x - (b2.x - 100)) < 1e-9, 'pan x, middle button');
  assert.ok(Math.abs(scene.camera.y - (b2.y - 50)) < 1e-9, 'pan y, middle button');
  pointer(canvas, win, 'pointerup', 300, 200, { button: 1 });
  assert.equal(scene.camera.x, b2.x - 100, 'pointerup does not pan again');
  assert.equal(game.calls.length, 0);
  assert.equal(scene.panning, false);

  // Left drag with the same tool still builds after a pan: one tile step
  // along the map's x axis is (TILE_W/2, TILE_H/2) on screen.
  scene.centerOn(20, 20);
  const [x, y] = tileScreen(scene, 20, 20);
  drag(canvas, win, x, y, x + TILE_W, y + TILE_H);
  assert.deepEqual(game.calls, [['buildRoadLine', 20, 20, 22, 20]]);
});

test('Space + left drag pans and does not steal Space from the HUD pause', (t) => {
  const { scene, canvas, win, game } = makeScene(t);
  scene.setTool('zone-industrial');
  const before = { ...scene.camera };
  const key = new FakeEvent('keydown', { key: ' ' });
  win.fire('keydown', key);
  assert.equal(key.defaultPrevented, false, 'Space stays available for the HUD pause toggle');
  pointer(canvas, win, 'pointerdown', 200, 150, { buttons: 1 });
  assert.equal(scene.panning, true);
  pointer(canvas, win, 'pointermove', 220, 150, { buttons: 1 });
  pointer(canvas, win, 'pointerup', 220, 150);
  assert.ok(Math.abs(scene.camera.x - (before.x - 20)) < 1e-9);
  assert.equal(game.calls.length, 0);
  win.fire('keyup', new FakeEvent('keyup', { key: ' ' }));

  // Space released: a left drag is a tool drag again.
  const [x, y] = tileScreen(scene, 30, 30);
  drag(canvas, win, x, y, x, y);
  assert.deepEqual(game.calls, [['zoneRect', 30, 30, 1, 1, 'industrial']]);
});

test('keyboard: arrows/WASD pan, +/- zoom, tool keys select tools and emit "tool", typing is ignored', (t) => {
  const { scene, win, bus } = makeScene(t);
  const tools = [];
  bus.on('tool', ({ tool }) => tools.push(tool));
  scene.frame(0); // establish the frame clock

  const x0 = scene.camera.x, y0 = scene.camera.y;
  const right = new FakeEvent('keydown', { key: 'ArrowRight' });
  win.fire('keydown', right);
  assert.equal(right.defaultPrevented, true);
  scene.frame(16); // 16 ms at 560 px/s
  win.fire('keyup', right);
  assert.ok(scene.camera.x > x0 && Math.abs(scene.camera.y - y0) < 1e-9, 'ArrowRight pans right');
  win.fire('keydown', new FakeEvent('keydown', { key: 'a' }));
  scene.frame(32);
  win.fire('keyup', new FakeEvent('keyup', { key: 'A' })); // keyup may arrive upper-case
  scene.frame(48);
  assert.ok(Math.abs(scene.camera.x - x0) < 1e-9, 'A pans back left');

  scene.setZoom(1);
  win.fire('keydown', new FakeEvent('keydown', { key: '+' }));
  assert.ok(Math.abs(scene.camera.zoom - 1.15) < 1e-9, '+ zooms one step');
  win.fire('keydown', new FakeEvent('keydown', { key: '-' }));
  win.fire('keydown', new FakeEvent('keydown', { key: '-' }));
  assert.ok(Math.abs(scene.camera.zoom - 1 / 1.15) < 1e-9, '- zooms one step per key');

  // Tool keys come from the catalog (`key` on each tool), case-insensitively.
  for (const [key, id] of [['1', 'inspect'], ['3', 'road'], ['4', 'pipe'], ['T', 'place-watertower']]) {
    win.fire('keydown', new FakeEvent('keydown', { key }));
    assert.equal(scene.tool, id, 'key ' + key);
  }
  assert.deepEqual(tools, ['inspect', 'road', 'pipe', 'place-watertower']);
  // An unbound key selects nothing ('x' is not a tool key; 9 is the Palace).
  win.fire('keydown', new FakeEvent('keydown', { key: 'x' }));
  assert.equal(scene.tool, 'place-watertower');
  const zoom = scene.camera.zoom, cx = scene.camera.x, tool = scene.tool;

  // Typing in a form control must not be hijacked.
  const typing = new FakeEvent('keydown', { key: '2', target: { tagName: 'INPUT' } });
  win.fire('keydown', typing);
  win.fire('keydown', new FakeEvent('keydown', { key: 'ArrowLeft', target: { tagName: 'TEXTAREA' } }));
  win.fire('keydown', new FakeEvent('keydown', { key: '4', ctrlKey: true }));
  scene.frame(64);
  assert.equal(typing.defaultPrevented, false);
  assert.equal(scene.tool, tool);
  assert.equal(scene.camera.zoom, zoom);
  assert.equal(scene.camera.x, cx);
  assert.deepEqual(tools, ['inspect', 'road', 'pipe', 'place-watertower']);

  // Escape cancels a drag and clears the selection.
  scene.selected = { x: 1, y: 1 };
  scene._drag = { kind: 'line' };
  win.fire('keydown', new FakeEvent('keydown', { key: 'Escape' }));
  assert.equal(scene.selected, null);
  assert.equal(scene.dragging, false);
});

// ---------- touch (phone) ----------

test('touch: the canvas gets touch-action none, and its touch listeners are non-passive and cancel the browser', (t) => {
  const { scene, canvas } = makeScene(t);
  assert.equal(canvas.style.touchAction, 'none', 'no page scroll or zoom behind the map');
  assert.equal(canvas.style.userSelect, 'none', 'no text selection on the canvas');
  assert.equal(canvas.style.webkitTouchCallout, 'none', 'no iOS callout');
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    assert.equal(canvas.options.get(type)?.passive, false, type + ' is non-passive');
  }
  // Every touch event is cancelled: no double-tap zoom, no selection
  // magnifier, no compatibility mouse events after a tap.
  const down = touch(canvas, 'touchstart', [[1, 200, 150]]);
  assert.equal(down.defaultPrevented, true);
  const move = touch(canvas, 'touchmove', [[1, 210, 150]]);
  assert.equal(move.defaultPrevented, true);
  const end = touch(canvas, 'touchend', [], { changed: [[1, 210, 150]] });
  assert.equal(end.defaultPrevented, true);
  assert.equal(scene._touches.size, 0);
});

test('touch: a one-finger drag pans like a right-button drag (any tool), follows the finger with no lag and builds nothing', (t) => {
  const { scene, canvas, win, game } = makeScene(t);
  scene.setTool('road');
  scene.centerOn(32, 32);
  const cam0 = { ...scene.camera };
  // The reference: a right-button drag of 100 px right and 50 px down.
  pointer(canvas, win, 'pointerdown', 200, 150, { button: 2, buttons: 2 });
  pointer(canvas, win, 'pointermove', 300, 200, { button: 2, buttons: 2 });
  pointer(canvas, win, 'pointerup', 300, 200, { button: 2 });
  const ws = scene.worldScale;
  assert.ok(Math.abs((scene.camera.x - cam0.x) + 100 / ws) < 1e-9, 'right drag x');
  assert.ok(Math.abs((scene.camera.y - cam0.y) + 50 / ws) < 1e-9, 'right drag y');
  const rightDragged = { ...scene.camera };
  scene.centerOn(32, 32);
  assert.deepEqual(scene.camera, cam0);

  // The same drag with one finger: pointer events with pointerType 'touch'.
  const c0 = { ...scene.camera };
  finger(canvas, win, 'pointerdown', 7, 200, 150);
  assert.equal(scene.panning, true, 'a finger down is a camera drag in waiting');
  assert.equal(scene.dragging, false, 'never a tool drag');
  assert.equal(canvas.captured, true, 'the canvas captures the finger');
  finger(canvas, win, 'pointermove', 7, 203, 151);
  assert.ok(Math.abs((scene.camera.x - c0.x) + 3 / ws) < 1e-9, 'the map follows the first pixels: no threshold, no lag');
  finger(canvas, win, 'pointermove', 7, 300, 200);
  assert.deepEqual(scene.hover, scene.tileAtScreen(300, 200), 'hover is the tile under the finger while it is down');
  assert.equal(scene._pointer.x, 300);
  finger(canvas, win, 'pointerup', 7, 300, 200);
  assert.equal(scene.panning, false);
  assert.ok(Math.abs(scene.camera.x - rightDragged.x) < 1e-9 && Math.abs(scene.camera.y - rightDragged.y) < 1e-9,
    'the same camera as the right-button drag');
  assert.deepEqual(scene.hover, { x: -1, y: -1 }, 'no hover once the finger is gone');
  assert.equal(scene._pointer, null);
  assert.equal(game.calls.length, 0, 'a drag never builds');
  // A pointerleave follows the lift; it must not undo anything.
  canvas.fire('pointerleave', new FakeEvent('pointerleave', { pointerType: 'touch', pointerId: 7 }));
  assert.deepEqual(scene.hover, { x: -1, y: -1 });

  // The same with a build tool selected: still only a pan.
  scene.setTool('place-park');
  const c1 = { ...scene.camera };
  finger(canvas, win, 'pointerdown', 7, 200, 150);
  finger(canvas, win, 'pointermove', 7, 150, 150);
  finger(canvas, win, 'pointerup', 7, 150, 150);
  assert.ok(Math.abs((scene.camera.x - c1.x) - 50 / ws) < 1e-9, 'build tool: one finger still pans');
  assert.equal(game.calls.length, 0, 'and places nothing');
});

test('touch: a two-finger pinch zooms around the midpoint by the fingers\' ratio; two fingers moving together pan', (t) => {
  const { scene, canvas, win, game } = makeScene(t);
  scene.setTool('inspect');
  scene.centerOn(32, 32); // tile (32,32) is at the viewport centre (200,150)
  scene.setZoom(1);
  const z0 = scene.camera.zoom;
  const cam0 = { ...scene.camera };
  const both = (type, a, b, extra) => { finger(canvas, win, type, 1, a[0], a[1], extra); finger(canvas, win, type, 2, b[0], b[1], extra); };
  // Fingers 100 px apart around the tile's centre; the distance is 10% up:
  // under the 12% that makes it a pinch, so nothing zooms yet.
  both('pointerdown', [150, 150], [250, 150]);
  assert.equal(scene._touches.size, 2);
  assert.equal(scene.panning, true, 'two fingers with a click tool are a camera drag in waiting')
  both('pointermove', [145, 150], [255, 150]);
  assert.equal(scene.camera.zoom, z0, 'a 10% change is not a pinch');
  // 13%: past the threshold, but one move event proves nothing (in a drag
  // one finger's event arrives before the other's)...
  both('pointermove', [143.5, 150], [256.5, 150]);
  assert.equal(scene.camera.zoom, z0, 'the first event past the threshold only counts');
  // ...the second in a row makes it a pinch, and the whole change from the
  // start counts.
  both('pointermove', [142, 150], [258, 150]);
  assert.ok(Math.abs(scene.camera.zoom - z0 * 1.16) < 1e-9, 'the catch-up zoom includes the first 12%');
  // Out to 150 px: 1.5x from the start, around the midpoint.
  both('pointermove', [125, 150], [275, 150]);
  assert.ok(Math.abs(scene.camera.zoom - z0 * 1.5) < 1e-9, '100 -> 150 px is 1.5x');
  assert.deepEqual(scene.tileAtScreen(200, 150), { x: 32, y: 32 }, 'the tile under the midpoint stays put');
  assert.equal(scene.camera.x, cam0.x, 'a symmetric pinch does not move the camera');
  assert.equal(scene.camera.y, cam0.y);
  assert.equal(scene._wheel, 0, 'the pinch threw the wheel accumulator away');
  // Back in to 100 px: back to the start zoom.
  both('pointermove', [150, 150], [250, 150]);
  assert.ok(Math.abs(scene.camera.zoom - z0) < 1e-9, 'closing the pinch zooms back out');
  both('pointerup', [150, 150], [250, 150]);
  assert.equal(scene._touches.size, 0);
  assert.equal(scene._gesture, null);
  assert.equal(scene.panning, false);
  assert.equal(game.calls.length, 0);
  // Clamped at ZOOM_MAX, like every other zoom.
  scene.setZoom(1.9);
  both('pointerdown', [150, 150], [250, 150]);
  both('pointermove', [0, 150], [400, 150]);
  assert.equal(scene.camera.zoom, ZOOM_MAX);
  both('pointerup', [0, 150], [400, 150]);

  // Two fingers moving together (same distance): the map follows the
  // midpoint, exactly like the one-finger pan, and nothing zooms.
  scene.centerOn(32, 32);
  scene.setZoom(1);
  const c1 = { ...scene.camera };
  const z1 = scene.camera.zoom;
  both('pointerdown', [150, 150], [250, 150]);
  assert.equal(scene.panning, true);
  // Two tiles east: the midpoint moves (64, 32) CSS px at zoom 1.
  both('pointermove', [182, 166], [282, 166]);
  both('pointermove', [214, 182], [314, 182]);
  assert.ok(Math.abs((scene.camera.x - c1.x) + 64) < 1e-9, 'pan x with the midpoint');
  assert.ok(Math.abs((scene.camera.y - c1.y) + 32) < 1e-9, 'pan y with the midpoint');
  assert.equal(scene.camera.zoom, z1, 'no zoom without a pinch');
  assert.deepEqual(scene.tileAtScreen(200 + 64, 150 + 32), { x: 32, y: 32 }, 'the tile under the midpoint followed the fingers');
  // A slow drift of the distance (under 12%) while moving stays a pan.
  both('pointermove', [215, 182], [325, 182]); // midpoint (270,182), 110 px apart
  assert.equal(scene.camera.zoom, z1);
  assert.ok(Math.abs((scene.camera.x - c1.x) + 70) < 1e-9);
  both('pointerup', [210, 182], [320, 182]);
  assert.equal(scene.panning, false);
  assert.equal(game.calls.length, 0);

  // A pinch whose midpoint also moves: the map follows the midpoint and
  // zooms around it, so the tile that was under the midpoint stays there.
  scene.centerOn(32, 32);
  scene.setZoom(1);
  both('pointerdown', [150, 150], [250, 150]);
  both('pointermove', [160, 160], [310, 160]); // midpoint (235,160), distance 150
  assert.equal(scene.camera.zoom, 1, 'one event past the threshold only counts');
  both('pointermove', [161, 160], [311, 160]); // midpoint (236,160), distance 150
  assert.ok(Math.abs(scene.camera.zoom - 1.5) < 1e-9);
  assert.deepEqual(scene.tileAtScreen(236, 160), { x: 32, y: 32 }, 'zoomed around the moved midpoint');
  both('pointerup', [161, 160], [311, 160]);
});

test('touch: a tap uses the tool on the tile under the finger; with no tool it selects; a tap that moves does nothing', (t) => {
  const { scene, canvas, win, game } = makeScene(t);
  // A build tool: one placeBuilding for that tile, nothing else.
  scene.setTool('place-park');
  const [x, y] = tileScreen(scene, 30, 30);
  finger(canvas, win, 'pointerdown', 1, x, y, { timeStamp: 1000 });
  finger(canvas, win, 'pointerup', 1, x, y, { timeStamp: 1150 });
  assert.deepEqual(game.calls, [['placeBuilding', 'park', 30, 30]]);
  assert.equal(scene.selected, null, 'a build tool selects nothing');
  // A little jitter is still a tap.
  game.calls.length = 0;
  finger(canvas, win, 'pointerdown', 1, x, y, { timeStamp: 2000 });
  finger(canvas, win, 'pointermove', 1, x + 6, y - 5, { timeStamp: 2050 });
  finger(canvas, win, 'pointerup', 1, x + 6, y - 5, { timeStamp: 2100 });
  assert.deepEqual(game.calls, [['placeBuilding', 'park', 30, 30]], '8 px of jitter: still a tap');
  game.calls.length = 0;

  // No tool (inspect): the tap selects the tile, like a desktop click.
  scene.setTool('inspect');
  const [ix, iy] = tileScreen(scene, 30, 32);
  finger(canvas, win, 'pointerdown', 1, ix, iy, { timeStamp: 3000 });
  finger(canvas, win, 'pointerup', 1, ix, iy, { timeStamp: 3050 });
  assert.deepEqual(scene.selected, { x: 30, y: 32 });
  assert.equal(game.calls.length, 0, 'inspect issues no command');

  // A tap that moves 40 px is a pan: nothing is placed or selected.
  scene.setTool('place-park');
  scene.selected = null;
  const cam = { ...scene.camera };
  finger(canvas, win, 'pointerdown', 1, x, y, { timeStamp: 4000 });
  finger(canvas, win, 'pointermove', 1, x + 20, y, { timeStamp: 4050 });
  finger(canvas, win, 'pointermove', 1, x + 40, y, { timeStamp: 4100 });
  finger(canvas, win, 'pointerup', 1, x + 40, y, { timeStamp: 4150 });
  assert.equal(game.calls.length, 0, 'a 40 px drag places nothing');
  assert.ok(Math.abs((scene.camera.x - cam.x) + 40 / scene.worldScale) < 1e-9, 'it panned instead');
  // A finger that wanders 40 px and comes back to where it landed is a pan
  // too, not a tap.
  scene.centerOn(31, 31);
  const [wx, wy] = tileScreen(scene, 30, 30);
  finger(canvas, win, 'pointerdown', 1, wx, wy, { timeStamp: 4200 });
  finger(canvas, win, 'pointermove', 1, wx + 40, wy, { timeStamp: 4250 });
  finger(canvas, win, 'pointermove', 1, wx, wy, { timeStamp: 4300 });
  finger(canvas, win, 'pointerup', 1, wx, wy, { timeStamp: 4330 });
  assert.equal(game.calls.length, 0, 'a wander and return is not a tap');
  game.calls.length = 0;

  // A finger held down for 600 ms is not a tap... unless it was a long
  // press (500 ms without moving), which places on release. (The camera
  // moved with the 40 px drag above, so the tile is located anew.)
  scene.centerOn(31, 31);
  const [lx, ly] = tileScreen(scene, 30, 30);
  finger(canvas, win, 'pointerdown', 1, lx, ly, { timeStamp: 5000 });
  finger(canvas, win, 'pointerup', 1, lx, ly, { timeStamp: 5600 });
  assert.equal(game.calls.length, 0, 'a slow release places nothing');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  finger(canvas, win, 'pointerdown', 1, lx, ly, { timeStamp: 6000 });
  t.mock.timers.tick(500);
  finger(canvas, win, 'pointerup', 1, lx, ly, { timeStamp: 6800 });
  assert.deepEqual(game.calls, [['placeBuilding', 'park', 30, 30]], 'a long press places on release');
  game.calls.length = 0;
  // A long press that then moves is a pan, not a placement.
  finger(canvas, win, 'pointerdown', 1, lx, ly, { timeStamp: 7000 });
  t.mock.timers.tick(500);
  finger(canvas, win, 'pointermove', 1, lx + 30, ly, { timeStamp: 7400 });
  finger(canvas, win, 'pointerup', 1, lx + 30, ly, { timeStamp: 7500 });
  assert.equal(game.calls.length, 0, 'a long press that moved is a pan');
  t.mock.timers.reset();
  scene.centerOn(31, 31);
  const [px, py] = tileScreen(scene, 30, 30);

  // Other tools tap like a desktop click on one tile.
  scene.setTool('zone-commercial');
  finger(canvas, win, 'pointerdown', 1, px, py, { timeStamp: 8000 });
  finger(canvas, win, 'pointerup', 1, px, py, { timeStamp: 8050 });
  assert.deepEqual(game.calls, [['zoneRect', 30, 30, 1, 1, 'commercial']]);
  game.calls.length = 0;
  scene.setTool('bulldoze');
  finger(canvas, win, 'pointerdown', 1, px, py, { timeStamp: 9000 });
  finger(canvas, win, 'pointerup', 1, px, py, { timeStamp: 9050 });
  assert.deepEqual(game.calls, [['bulldozeRect', 30, 30, 1, 1]]);
  game.calls.length = 0;
  scene.setTool('road');
  finger(canvas, win, 'pointerdown', 1, px, py, { timeStamp: 10000 });
  finger(canvas, win, 'pointerup', 1, px, py, { timeStamp: 10050 });
  assert.deepEqual(game.calls, [['buildRoadLine', 30, 30, 30, 30]]);
  game.calls.length = 0;

  // A tap in the sky with inspect deselects; with a tool it does nothing.
  scene.setTool('inspect');
  scene.selected = { x: 3, y: 3 };
  scene.centerOn(0, 0); // the north corner on screen, sky above it
  scene.camera.zoom = ZOOM_MIN;
  const north = scene.tileToScreen(0, 0);
  const skyX = Math.round(north.x), skyY = Math.round(Math.max(0, north.y - 60));
  finger(canvas, win, 'pointerdown', 1, skyX, skyY, { timeStamp: 11000 });
  finger(canvas, win, 'pointerup', 1, skyX, skyY, { timeStamp: 11050 });
  assert.equal(scene.selected, null, 'a tap off the map deselects');

  // A cancelled touch (the browser took the gesture) is not a tap.
  scene.setTool('place-park');
  finger(canvas, win, 'pointerdown', 1, x, y, { timeStamp: 12000 });
  finger(canvas, win, 'pointercancel', 1, x, y, { timeStamp: 12050 });
  assert.equal(game.calls.length, 0, 'pointercancel places nothing');
  assert.equal(scene._touches.size, 0);
  assert.equal(scene.panning, false);
});

test('touch: two fingers lay a line with a line tool (preview along the midpoint\'s path, applied on release); with other tools they pan', (t) => {
  const { scene, canvas, win, game, bus } = makeScene(t);
  bus.emit('tool', { tool: 'road' });
  scene.centerOn(32, 32);
  const cam0 = { ...scene.camera };
  const both = (type, a, b, extra) => { finger(canvas, win, type, 1, a[0], a[1], extra); finger(canvas, win, type, 2, b[0], b[1], extra); };
  both('pointerdown', [150, 150], [250, 150]); // the midpoint is tile (32,32)
  assert.equal(scene.dragging, true, 'the gesture is a line drag');
  assert.equal(scene.panning, false, 'and not a pan');
  assert.equal(scene._drag.kind, 'line');
  assert.deepEqual([scene._drag.x0, scene._drag.y0, scene._drag.x1, scene._drag.y1], [32, 32, 32, 32]);
  // Two tiles east and one south: the midpoint moves (64 + 0, 32 + 16)...
  const end = scene.tileToScreen(34, 33);
  const mid = scene.tileToScreen(32, 32);
  const dx = end.x - mid.x, dy = end.y - mid.y;
  both('pointermove', [150 + dx / 2, 150 + dy / 2], [250 + dx / 2, 150 + dy / 2]);
  both('pointermove', [150 + dx, 150 + dy], [250 + dx, 150 + dy]);
  assert.deepEqual([scene._drag.x0, scene._drag.y0, scene._drag.x1, scene._drag.y1], [32, 32, 34, 33]);
  assert.deepEqual(scene.camera, cam0, 'a line gesture does not pan');
  assert.equal(game.calls.length, 0, 'nothing is built before the release');
  // The preview is the connected line: one diamond per tile of tileLine.
  const d = countingDraw();
  const real = scene._draw;
  scene._draw = d;
  scene.render();
  scene._draw = real;
  const ctx = canvas.getContext();
  const lineFills = ctx.calls.filter((c) => c[0] === 'fill' && c.alpha === 0.45).length;
  assert.equal(lineFills, tileLine(32, 32, 34, 33).length, 'every tile of the connected line is previewed');
  // Release: one buildRoadLine from the start to the end, nothing else.
  both('pointerup', [150 + dx, 150 + dy], [250 + dx, 150 + dy]);
  assert.deepEqual(game.calls, [['buildRoadLine', 32, 32, 34, 33]]);
  assert.equal(scene.dragging, false);
  assert.equal(scene._drag, null);
  assert.equal(scene._gesture, null);

  // Fingers spreading more than 12% make it a pinch: the line is dropped
  // and nothing is built on release.
  game.calls.length = 0;
  scene.setZoom(1);
  const z0 = scene.camera.zoom;
  both('pointerdown', [150, 150], [250, 150]);
  both('pointermove', [150 + dx, 150 + dy], [250 + dx, 150 + dy]);
  assert.equal(scene.dragging, true);
  both('pointermove', [100 + dx, 150 + dy], [300 + dx, 150 + dy]);
  assert.equal(scene.dragging, false, 'the pinch cancelled the line');
  assert.ok(scene.camera.zoom > z0, 'and zooms');
  both('pointerup', [100 + dx, 150 + dy], [300 + dx, 150 + dy]);
  assert.equal(game.calls.length, 0, 'a pinch never builds');

  // The pipe tool and a zone line: the same call the desktop drag makes.
  // (The zoom is back to 1, so dx/dy still lead from tile (32,32) to (34,33).)
  scene.setZoom(1);
  scene.setTool('pipe');
  scene.centerOn(32, 32);
  both('pointerdown', [150, 150], [250, 150]);
  both('pointermove', [150 + dx, 150 + dy], [250 + dx, 150 + dy]);
  both('pointerup', [150 + dx, 150 + dy], [250 + dx, 150 + dy]);
  assert.deepEqual(game.calls, [['layPipeLine', 32, 32, 34, 33]]);
  game.calls.length = 0;
  // No line tool (a zone rectangle, a click tool, inspect): two fingers pan
  // and build nothing.
  for (const tool of ['zone-residential', 'place-park', 'inspect']) {
    scene.setTool(tool);
    scene.centerOn(32, 32);
    const c0 = { ...scene.camera };
    both('pointerdown', [150, 150], [250, 150]);
    both('pointermove', [150 + dx, 150 + dy], [250 + dx, 150 + dy]);
    both('pointerup', [150 + dx, 150 + dy], [250 + dx, 150 + dy]);
    assert.ok(Math.abs((scene.camera.x - c0.x) + dx / scene.worldScale) < 1e-9, tool + ': pans x');
    assert.ok(Math.abs((scene.camera.y - c0.y) + dy / scene.worldScale) < 1e-9, tool + ': pans y');
    assert.equal(scene.dragging, false, tool + ': no tool drag');
    assert.equal(game.calls.length, 0, tool + ': builds nothing');
  }

  // When one finger of a line gesture lifts, the line is applied once and the
  // finger left down pans on its own without building again.
  scene.setTool('road');
  scene.centerOn(32, 32);
  const c1 = { ...scene.camera };
  both('pointerdown', [150, 150], [250, 150]);
  both('pointermove', [150 + dx, 150 + dy], [250 + dx, 150 + dy]);
  finger(canvas, win, 'pointerup', 1, 150 + dx, 150 + dy);
  assert.deepEqual(game.calls, [['buildRoadLine', 32, 32, 34, 33]], 'built when the first finger lifts');
  finger(canvas, win, 'pointermove', 2, 250 + dx + 20, 150 + dy);
  finger(canvas, win, 'pointerup', 2, 250 + dx + 20, 150 + dy);
  assert.equal(game.calls.length, 1, 'the remaining finger does not build again');
  assert.ok(Math.abs((scene.camera.x - c1.x) + 20 / scene.worldScale) < 1e-9, 'the remaining finger pans');
  assert.equal(scene._touches.size, 0);
  assert.equal(scene.panning, false);
});

test('touch: pointer events and touch events for one gesture count once; touch events alone drive the gestures too', (t) => {
  const { scene, canvas, win, game } = makeScene(t);
  scene.centerOn(32, 32);
  const ws = scene.worldScale;
  // A browser sends both families for one finger, pointer first. The drag
  // must be counted once, not twice.
  const cam0 = { ...scene.camera };
  finger(canvas, win, 'pointerdown', 1, 200, 150);
  touch(canvas, 'touchstart', [[1, 200, 150]]);
  for (let i = 1; i <= 4; i++) {
    finger(canvas, win, 'pointermove', 1, 200 + 25 * i, 150 + 10 * i);
    touch(canvas, 'touchmove', [[1, 200 + 25 * i, 150 + 10 * i]]);
  }
  finger(canvas, win, 'pointerup', 1, 300, 190);
  touch(canvas, 'touchend', [], { changed: [[1, 300, 190]] });
  assert.ok(Math.abs((scene.camera.x - cam0.x) + 100 / ws) < 1e-9, 'panned 100 px, not 200');
  assert.ok(Math.abs((scene.camera.y - cam0.y) + 40 / ws) < 1e-9, 'panned 40 px, not 80');
  assert.equal(scene._touches.size, 0);
  assert.equal(scene._touchFeed, null, 'the feed resets when the last finger is gone');
  assert.equal(game.calls.length, 0);

  // Touch events alone (a browser without pointer events for fingers): a
  // one-finger drag pans, a tap places, a two-finger drag pans and a pinch
  // zooms, exactly as the pointer path does.
  const cam1 = { ...scene.camera };
  touch(canvas, 'touchstart', [[1, 200, 150]], { timeStamp: 1000 });
  touch(canvas, 'touchmove', [[1, 230, 160]], { timeStamp: 1010 });
  touch(canvas, 'touchmove', [[1, 260, 170]], { timeStamp: 1020 });
  touch(canvas, 'touchend', [], { changed: [[1, 260, 170]], timeStamp: 1030 });
  assert.ok(Math.abs((scene.camera.x - cam1.x) + 60 / ws) < 1e-9, 'touch events pan');
  assert.equal(scene.hover.x, -1, 'no hover after the lift');
  scene.setTool('place-park');
  scene.centerOn(32, 32);
  const [x, y] = tileScreen(scene, 30, 30);
  touch(canvas, 'touchstart', [[1, x, y]], { timeStamp: 2000 });
  touch(canvas, 'touchend', [], { changed: [[1, x, y]], timeStamp: 2050 });
  assert.deepEqual(game.calls, [['placeBuilding', 'park', 30, 30]], 'a tap through touch events');
  game.calls.length = 0;

  scene.setTool('inspect');
  scene.setZoom(1);
  scene.centerOn(32, 32);
  const z0 = scene.camera.zoom;
  touch(canvas, 'touchstart', [[1, 150, 150], [2, 250, 150]], { timeStamp: 3000 });
  touch(canvas, 'touchmove', [[1, 140, 150], [2, 260, 150]], { timeStamp: 3010 });
  touch(canvas, 'touchmove', [[1, 125, 150], [2, 275, 150]], { timeStamp: 3020 });
  assert.ok(Math.abs(scene.camera.zoom - z0 * 1.5) < 1e-9, 'a pinch through touch events');
  assert.deepEqual(scene.tileAtScreen(200, 150), { x: 32, y: 32 }, 'around the midpoint');
  touch(canvas, 'touchend', [[2, 275, 150]], { changed: [[1, 125, 150]], timeStamp: 3030 });
  assert.equal(scene._touches.size, 1, 'one finger still down');
  touch(canvas, 'touchend', [], { changed: [[2, 275, 150]], timeStamp: 3040 });
  assert.equal(scene._touches.size, 0);
  assert.equal(scene.panning, false);
  assert.equal(game.calls.length, 0);
  // A touchcancel ends the gesture without a tap.
  scene.setTool('place-park');
  touch(canvas, 'touchstart', [[1, x, y]], { timeStamp: 4000 });
  touch(canvas, 'touchcancel', [], { changed: [[1, x, y]], timeStamp: 4050 });
  assert.equal(game.calls.length, 0, 'touchcancel places nothing');
  assert.equal(scene._touchFeed, null);
});

// Render loop and the rest of the scene.

test('render runs 60 times without throwing, frameCount increments, tiles and buildings are drawn', (t) => {
  const { scene, canvas, game } = makeScene(t);
  game.city.buildings.push(
    { id: 1, type: 'house', x: 30, y: 31, w: 1, h: 1, powered: true },
    { id: 2, type: 'coal', x: 34, y: 28, w: 2, h: 2, powered: false },
    { id: 3, type: 'house', x: 33, y: 30, w: 1, h: 1, powered: false },
  );
  const ctx = canvas.getContext();
  const f0 = scene.frameCount;
  for (let i = 0; i < 60; i++) {
    scene.frame(i * 16);
    assert.equal(scene.frameCount, f0 + i + 1);
  }
  assert.equal(scene.frameCount, 60);
  assert.equal(count(ctx, 'fillRect'), 60, 'background every frame');
  // Ground tiles are filled diamonds: at least one fill per visible tile
  // and far more than that once buildings, trees and windows are added.
  assert.ok(count(ctx, 'fill') > 100, 'tiles and buildings are drawn');
  // Camera transform per frame: background, world space, back to screen.
  assert.equal(count(ctx, 'setTransform'), 3 * 60);
  // Smooth camera: no backbuffer blit.
  assert.equal(count(ctx, 'drawImage'), 0);
  // Fewer tiles than the whole map at zoom 1 in a 400x300 viewport.
  assert.ok(countingTiles(scene) < MAP_W * MAP_H);
});

test('culling: zoomed in, far-away tiles and buildings are not drawn', (t) => {
  const { scene, canvas, game } = makeScene(t);
  const d = countingDraw();
  scene._draw = d;
  scene.centerOn(2, 2);
  scene.camera.zoom = 2;
  scene.render();
  const near = d.tiles.length;
  assert.ok(near > 0 && near < MAP_W * MAP_H, 'only part of the map is drawn');
  d.tiles.length = 0;
  d.buildings.length = 0;
  game.city.buildings.push(
    { id: 9, type: 'house', x: 60, y: 60, w: 1, h: 1 },
    { id: 10, type: 'house', x: 2, y: 2, w: 1, h: 1 },
  );
  scene.render();
  assert.equal(d.tiles.length, near, 'the far building adds no tiles');
  assert.equal(d.buildings.length, 1, 'only the near building is handed to the sprite renderer');
  assert.equal(d.buildings[0].b.id, 10);
  // Zooming out shows more of the map.
  d.tiles.length = 0;
  scene.camera.zoom = ZOOM_MIN;
  scene.render();
  assert.ok(d.tiles.length > near);
});

test('overlays use the agreed city grids; a missing field gets a neutral tint', (t) => {
  const { scene, canvas, game } = makeScene(t);
  const ctx = canvas.getContext();
  scene._draw = countingDraw(); // only overlay/cursor diamonds reach the ctx
  for (const name of OVERLAYS) assert.match(OVERLAY_COLORS[name], /^#[0-9a-f]{6}$/i, name);
  scene.setOverlay('nonsense');
  assert.equal(scene.overlay, 'none');

  const N = MAP_W * MAP_H;
  // Overlay tints are one filled diamond path per tinted tile.
  const fills = () => count(ctx, 'fill');
  // Park the pointer off the map so no hover cursor is drawn in any frame.
  canvas.fire('pointerleave', new FakeEvent('pointerleave'));
  scene.render();
  const base = fills();
  ctx.calls.length = 0;

  // No field for a view: every visible tile gets the neutral tint.
  scene.setOverlay('power');
  scene.render();
  const neutral = fills();
  assert.ok(neutral > base, 'neutral tint adds fills');
  assert.ok(neutral - base < MAP_W * MAP_H, 'only visible tiles are tinted');

  // Boolean grids: one diamond per covered on-screen tile, none where 0.
  game.city.powerCover = new Uint8Array(N);
  game.city.serviceCover = { fire: new Uint8Array(N), police: new Uint8Array(N) };
  for (const [name, grid] of [['power', game.city.powerCover], ['fire', game.city.serviceCover.fire]]) {
    grid.fill(0);
    grid[31 * MAP_W + 31] = 1;
    grid[40 * MAP_W + 5] = 1; // off-screen at zoom 1 in a 400x300 viewport
    scene.setOverlay(name);
    ctx.calls.length = 0;
    scene.render();
    assert.equal(fills(), base + 1, name + ': only the covered on-screen tile is tinted');
  }

  // Continuous grid: alpha grows with the value (same frame, two tiles).
  game.city.pollution = new Float32Array(N);
  game.city.pollution[31 * MAP_W + 31] = 1;
  game.city.pollution[33 * MAP_W + 33] = 4;
  scene.setOverlay('pollution');
  ctx.calls.length = 0;
  scene.render();
  assert.equal(fills(), base + 2, 'both polluted on-screen tiles are tinted');
  // The overlay diamonds are the last two fills before the hover cursor; a
  // more polluted tile is drawn more opaque.
  const alphas = ctx.calls.filter((c) => c[0] === 'fill').map((c) => c.alpha);
  assert.ok(alphas[alphas.length - 2] < alphas[alphas.length - 1], 'a more polluted tile is drawn more opaque');

  // Traffic view without a per-tile grid: density from the traffic agents,
  // one diamond per tile that has an agent (rounded to the nearest tile).
  scene.game.traffic = { agents: [{ x: 30.2, y: 31.9 }, { x: 30.9, y: 31.1 }, { x: 30.4, y: 31.8 }] };
  scene.setOverlay('traffic');
  ctx.calls.length = 0;
  scene.render();
  assert.equal(fills(), base + 2, 'three agents on two tiles');
  scene.game.traffic = { agents: [] };
  ctx.calls.length = 0;
  scene.render();
  assert.equal(fills(), base, 'no agents: nothing to show (no neutral tint)');
});

test('traffic agents are drawn at their tile position through drawVehicle', (t) => {
  const { scene, game } = makeScene(t);
  const d = countingDraw();
  scene._draw = d;
  scene.game.traffic = { agents: [{ x: 30.2, y: 31.9, kind: 'car', dir: 1 }] };
  scene.frame(2500);
  assert.equal(d.vehicles.length, 1);
  const v = d.vehicles[0];
  const p = isoToScreen(30.2, 31.9);
  assert.equal(v.sx, p.x);
  assert.equal(v.sy, p.y);
  assert.equal(v.a.kind, 'car');
  assert.equal(v.opts.time, 2.5, 'seconds');
  assert.equal(d.animTime, 2.5, 'setAnimTime gets the scene time');
  // A traffic system that is missing must not throw either.
  scene.game.traffic = null;
  assert.doesNotThrow(() => scene.render());
});

test('a vehicle is hidden by a building in front of it and drawn over one behind it', (t) => {
  const { scene, game } = makeScene(t);
  const d = countingDraw();
  scene._draw = d;
  // A house at (36,36): its front edge is at depth x + y + h = 73.
  game.city.buildings.push({ id: 7, type: 'house', x: 36, y: 36, w: 1, h: 1, powered: true });
  scene.game.traffic = { agents: [
    { id: 1, x: 35.5, y: 35.5, kind: 'car', dir: 1 },  // behind the house (depth 71)
    { id: 2, x: 37.2, y: 36.4, kind: 'car', dir: 3 },  // in front of it (depth 73.6)
  ] };
  scene.frame(1000);
  assert.deepEqual(d.order, ['v1', 'b7', 'v2']);
});

test('graphics wiring: road neighbours, day/night shade and window lighting', (t) => {
  const { scene, game } = makeScene(t);
  const d = countingDraw();
  scene._draw = d;
  // Road from (30,30) east to (32,30): ends connect west/east only, the
  // middle tile both. Neighbours: 1=N(-ty) 2=E(+tx) 4=S(+ty) 8=W(-tx).
  game.city.road[30 * MAP_W + 30] = 1;
  game.city.road[30 * MAP_W + 31] = 1;
  game.city.road[30 * MAP_W + 32] = 1;
  game.city.road[29 * MAP_W + 31] = 1; // and one to the north of the middle
  game.city.buildings.push({ id: 1, type: 'house', x: 36, y: 36, w: 1, h: 1, powered: true });
  // The cycle is off by default (always daytime); the player switches it on.
  scene.setDayNight(true);
  game.tick = 22; // hour of day 22:00 -> full night
  scene.render();
  const tileAt = (tx, ty) => d.tiles.find((q) => q.sx === (tx - ty) * TILE_W / 2 && q.sy === (tx + ty) * TILE_H / 2);
  assert.equal(tileAt(30, 30).neighbors, 2, 'west end: east only');
  assert.equal(tileAt(31, 30).neighbors, 1 | 2 | 8, 'middle: north, east, west');
  assert.equal(tileAt(32, 30).neighbors, 8, 'east end: west only');
  assert.equal(tileAt(34, 34).neighbors, 0, 'grass: none');
  // Night: one tint over the whole view (tile by tile stacked the shade
  // along every tile edge: a dark grid), and the building is lit.
  assert.equal(d.tints.length, 1, 'one night tint per frame');
  assert.equal(d.shades, 0, 'no per-tile shade');
  assert.deepEqual(pick(d.tints[0], ['x', 'y', 'w', 'h']), { x: 0, y: 0, w: 400, h: 300 });
  assert.equal(d.tints[0].darkness, 1);
  assert.equal(scene.night, 1);
  assert.equal(d.buildings.length, 1);
  assert.equal(d.buildings[0].opts.night, 1);
  assert.equal(d.buildings[0].opts.powered, true);
  assert.equal(d.buildings[0].opts.abandoned, undefined);
  // Noon: no shade, windows dark. Twilight is a fraction.
  game.tick = 12; // noon
  d.shades = 0;
  d.tints.length = 0;
  d.buildings.length = 0;
  scene.render();
  assert.equal(d.shades, 0);
  assert.equal(d.tints.length, 0, 'no tint at noon');
  assert.equal(d.buildings.length, 1);
  assert.equal(d.buildings[0].opts.night, 0);
  // Ticks are whole hours: 20:00 is still day, 21:00 is night, 5:00 is
  // night and 6:00 is day (the transitions run in between).
  for (const [hour, night] of [[20, 0], [21, 1], [23, 1], [0, 1], [4, 1], [5, 1], [6, 0]]) {
    game.tick = 3 * 24 + hour;
    assert.equal(scene.nightAmount(), night, `${hour}:00`);
  }
  // An override wins (previews/tests), and clearing it returns to the clock.
  scene.setNightOverride(0.5);
  assert.equal(scene.nightAmount(), 0.5);
  d.shades = 0;
  d.tints.length = 0;
  d.buildings.length = 0;
  scene.render();
  assert.equal(d.tints.length, 1, 'half dark still tints the view');
  assert.equal(d.tints[0].darkness, 0.5);
  assert.equal(d.buildings[0].opts.night, 0.5);
  scene.setNightOverride(null);
  assert.equal(scene.nightAmount(), 0, 'back to the clock (06:00)');
  // Switched off again, the clock no longer darkens the view.
  scene.setDayNight(false);
  game.tick = 22;
  assert.equal(scene.nightAmount(), 0, 'the cycle off: 22:00 is still daytime');
  scene.setDayNight(true);
  assert.equal(scene.nightAmount(), 1, 'the cycle on: 22:00 is night');
  // A fresh scene starts with the cycle off: night falls only once the
  // player switches it on (the default in src/ui/settings.js).
  const fresh = new Scene(fakeCanvas(200, 150), game, new EventBus());
  game.tick = 22;
  assert.equal(fresh.nightAmount(), 0, 'a new scene is in daytime at 22:00');
  assert.equal(d.buildings[0].sx, isoToScreen(36, 36).x, 'sprite anchored at the footprint centre');
});

test('a missing city never breaks the frame loop', (t) => {
  const { scene } = makeScene(t);
  scene.game = null;
  assert.doesNotThrow(() => { scene.render(); scene.frame(1); });
  assert.equal(scene.frameCount, 1);
});

test('tool preview: building footprint turns red when it does not fit', (t) => {
  const { scene, canvas, game } = makeScene(t);
  game.city.road[30 * MAP_W + 30] = 1;
  scene.setTool('place-coal'); // 2x2
  const [x, y] = tileScreen(scene, 30, 30);
  canvas.fire('pointermove', new FakeEvent('pointermove', { clientX: x, clientY: y }));
  scene.render(); // blocked preview
  const ctx = canvas.getContext();
  ctx.props.fillStyle = undefined;
  canvas.fire('pointermove', new FakeEvent('pointermove', { clientX: x + TILE_W * 3, clientY: y }));
  scene.render(); // free spot
  assert.ok(count(ctx, 'stroke') >= 2);
});

test('world <-> screen round trip is exact at every zoom (and DPR)', (t) => {
  for (const dpr of [1, 2]) {
    const { scene, win } = makeScene(t, { width: 640, height: 480 });
    win.devicePixelRatio = dpr;
    scene._syncSize();
    for (const zoom of [ZOOM_MIN, 0.75, 1, 1.3, ZOOM_MAX]) {
      scene.setZoom(zoom);
      assert.equal(scene.worldScale, zoom, 'CSS px per world unit');
      for (const [wx, wy] of [[0, 0], [1234.5, -987.25], [isoToScreen(3, 7).x, isoToScreen(3, 7).y], [-4096, 4096]]) {
        const s = scene.worldToScreen(wx, wy);
        const w = scene.screenToWorld(s.x, s.y);
        assert.ok(Math.abs(w.x - wx) < 1e-9 && Math.abs(w.y - wy) < 1e-9, `zoom ${zoom} dpr ${dpr}: ${wx},${wy}`);
        const bb = scene.screenToWorld(10, 10);
        const sb = scene.worldToScreen(bb.x, bb.y);
        assert.ok(Math.abs(sb.x - 10) < 1e-9 && Math.abs(sb.y - 10) < 1e-9, 'screen -> world -> screen');
      }
      // Every tile centre round-trips to its own tile.
      for (const [tx, ty] of [[0, 0], [63, 63], [31, 32], [5, 60]]) {
        const p = scene.tileToScreen(tx, ty);
        assert.deepEqual(scene.tileAtScreen(p.x, p.y), { x: tx, y: ty }, `zoom ${zoom}: tile ${tx},${ty}`);
      }
    }
  }
});

test('render() draws the world with a smooth, anti-aliased camera transform (no backbuffer)', (t) => {
  const { scene, canvas, win } = makeScene(t, { width: 640, height: 480 });
  const ctx = canvas.getContext();
  win.devicePixelRatio = 2;
  scene._syncSize();
  assert.deepEqual([canvas.width, canvas.height], [1280, 960]);
  for (const zoom of [0.5, 0.8, 1, 1.37, 2]) {
    scene.setZoom(zoom);
    ctx.calls.length = 0;
    scene.render();
    const transforms = ctx.calls.filter((c) => c[0] === 'setTransform').map((c) => c.slice(1, 7));
    assert.equal(transforms.length, 3, 'background, world, back to screen');
    assert.deepEqual(transforms[0], [2, 0, 0, 2, 0, 0], 'background in device px');
    assert.deepEqual(transforms[1].slice(0, 2), [2 * zoom, 0], 'world scaled by dpr * zoom');
    assert.equal(transforms[1][4], 2 * (320 - scene.camera.x * zoom), 'camera x offset');
    assert.equal(transforms[1][5], 2 * (240 - scene.camera.y * zoom), 'camera y offset');
    assert.equal(count(ctx, 'drawImage'), 0, 'no pixel backbuffer blit');
    assert.notEqual(ctx.props.imageSmoothingEnabled, false, 'anti-aliased');
  }
  // Panning by one world unit moves the camera by exactly one.
  scene.setZoom(1);
  scene.render();
  const cx = scene.camera.x;
  scene.panBy(2, 0);
  assert.equal(scene.camera.x, cx + 2, 'two world units');
});

test('tileLine follows a drag at an angle through corner tiles, so every tile shares an edge with the next', () => {
  // Straight drags are one tile wide.
  assert.deepEqual(tileLine(0, 0, 3, 0), [[0, 0], [1, 0], [2, 0], [3, 0]]);
  assert.deepEqual(tileLine(2, 2, 2, 5), [[2, 2], [2, 3], [2, 4], [2, 5]]);
  assert.deepEqual(tileLine(1, 1, 1, 1), [[1, 1]]);
  // A diagonal drag does not jump corner to corner (which traffic and
  // water cannot follow): it steps through one of the two tiles between,
  // so the road is a staircase that connects at every step.
  const diag = tileLine(0, 0, 3, 3);
  assert.equal(diag.length, 7, 'four tiles on the diagonal and three corner tiles');
  for (let i = 1; i < diag.length; i++) {
    assert.equal(Math.abs(diag[i][0] - diag[i - 1][0]) + Math.abs(diag[i][1] - diag[i - 1][1]), 1, `step ${i} shares an edge`);
  }
  assert.deepEqual(diag.filter(([x, y]) => x === y), [[0, 0], [1, 1], [2, 2], [3, 3]], 'the diagonal tiles are all there');
  assert.ok(diag.some(([x, y]) => x !== y), 'and corner tiles between them');
  // Shallow angles and drags that go back and up connect the same way.
  for (const [x0, y0, x1, y1] of [[0, 0, 6, 2], [6, 2, 0, 0], [0, 5, 3, 0], [5, 5, 1, 2], [0, 0, 1, 4]]) {
    const l = tileLine(x0, y0, x1, y1);
    assert.deepEqual(l[0], [x0, y0], `${x0},${y0} -> ${x1},${y1}: starts at the drag start`);
    assert.deepEqual(l[l.length - 1], [x1, y1], 'and ends at its end');
    for (let i = 1; i < l.length; i++) {
      assert.equal(Math.abs(l[i][0] - l[i - 1][0]) + Math.abs(l[i][1] - l[i - 1][1]), 1, `${x0},${y0} -> ${x1},${y1}: step ${i} shares an edge`);
    }
    // No tile twice.
    assert.equal(new Set(l.map(([x, y]) => y * 100 + x)).size, l.length, 'no tile twice');
  }
});

test('zoom and pan limits keep the viewport on the map', (t) => {
  const { scene } = makeScene(t);
  scene.zoomBy(100);
  assert.equal(scene.camera.zoom, ZOOM_MAX);
  for (let i = 0; i < 5; i++) scene.zoomBy(1e-6); // one call is one step
  assert.equal(scene.camera.zoom, ZOOM_MIN);
  // However far the camera is pushed, the viewport centre stays on the
  // map: its tile coordinates stay within the map square (the camera may
  // reach the outer edge of a border tile, i.e. -0.5 or 63.5).
  const centre = () => scene.screenToTile(200, 150);
  const onMap = (msg) => {
    const p = centre();
    assert.ok(p.x >= -0.5 - 1e-6 && p.x <= 63.5 + 1e-6 && p.y >= -0.5 - 1e-6 && p.y <= 63.5 + 1e-6, msg);
  };
  scene.panBy(1e6, 1e6);
  assert.ok(Number.isFinite(scene.camera.x) && Number.isFinite(scene.camera.y));
  onMap('south-east limit');
  scene.panBy(-2e6, -2e6);
  onMap('north-west limit');
  scene.panBy(2e6, -2e6);
  onMap('north-east limit');
  scene.panBy(-2e6, 2e6);
  onMap('south-west limit');
  scene.render();
});

// ---------- bridges ----------

test('a bridge tile is drawn with drawBridge (water under a deck) instead of the road tile', (t) => {
  const { scene, game } = makeScene(t);
  const d = countingDraw();
  scene._draw = d;
  const c = game.city;
  c.bridge = new Uint8Array(MAP_W * MAP_H);
  // A run of three water tiles along x at y = 30, roads on both banks.
  for (let x = 29; x <= 33; x++) { c.road[30 * MAP_W + x] = 1; c.terrain[30 * MAP_W + x] = 'water'; }
  for (let x = 30; x <= 32; x++) c.bridge[30 * MAP_W + x] = 1;
  scene.render();
  assert.equal(d.bridges.length, 3, 'one drawBridge per bridge tile');
  const at = (tx, ty) => { const p = isoToScreen(tx, ty); return d.tiles.find((tl) => tl.sx === p.x && tl.sy === p.y); };
  assert.ok(at(29, 30) && at(33, 30), 'the bank roads are still drawn as road tiles');
  assert.ok(!at(31, 30), 'no plain tile under the bridge');
  // Neighbour masks along the run: the ends join one neighbour, the middle two.
  const masks = d.bridges.map((b) => b.neighbors).sort((a, b) => a - b);

  assert.deepEqual(masks, [2, 8, 10]);
  // The reflection pass runs after the tiles.
  assert.equal(d.bridgeWater.length, 3);
  // The ramp's foot (the half of each ramp that lands on the bank tile)
  // is drawn in that pass too, for every bridge tile.
  assert.equal(d.bridgeRampFeet.length, 3, 'one drawBridgeRampFoot per bridge tile');
});

test('the renderer hands the scene drawBridgeRampFoot: without it the ramps stop short of the banks', async () => {
  const d = await import('../src/render/draw.js');
  assert.equal(typeof d.drawBridgeRampFoot, 'function');
  assert.equal(typeof d.drawBridge, 'function');
  assert.equal(typeof d.drawBridgeWater, 'function');
});

test('a vehicle on a bridge tile is drawn on the deck, higher than on a land road tile', (t) => {
  const { scene, game } = makeScene(t);
  const d = countingDraw();
  scene._draw = d;
  const c = game.city;
  c.bridge = new Uint8Array(MAP_W * MAP_H);
  c.terrain[30 * MAP_W + 31] = 'water';
  c.bridge[30 * MAP_W + 31] = 1;
  c.road[30 * MAP_W + 31] = 1;
  c.road[30 * MAP_W + 32] = 1; // land road
  scene.game.traffic = { agents: [
    { id: 1, x: 31.5, y: 30.5, kind: 'car', dir: 1 }, // on the deck
    { id: 2, x: 32.5, y: 30.5, kind: 'car', dir: 1 }, // on the land road
  ] };
  scene.frame(0);
  const onBridge = d.vehicles.find((v) => v.a.id === 1), onRoad = d.vehicles.find((v) => v.a.id === 2);
  const pB = isoToScreen(31.5, 30.5), pR = isoToScreen(32.5, 30.5);
  assert.equal(onRoad.sy, pR.y, 'a land road vehicle is on the ground');
  assert.ok(onBridge.sy < pB.y - 8, `the deck lifts the vehicle (${pB.y - onBridge.sy} px)`);
  assert.ok(Math.abs((pB.y - onBridge.sy) - 0.5 * TILE_H) < 1, 'lifted by BRIDGE_DECK_Z tile heights');
});

test('a road dragged over water previews the tiles in the bridge colour', (t) => {
  const { scene, canvas, win, game, bus } = makeScene(t);
  const c = game.city;
  for (let x = 29; x <= 32; x++) c.terrain[30 * MAP_W + x] = 'water';
  bus.emit('tool', { tool: 'road' });
  assert.equal(scene.tool, 'road');
  const [x0, y0] = tileScreen(scene, 29, 30), [x1, y1] = tileScreen(scene, 33, 30);
  pointer(canvas, win, 'pointerdown', x0, y0, { buttons: 1 });
  pointer(canvas, win, 'pointermove', x1, y1, { buttons: 1 });
  scene.render();
  const C = PALETTE_C;
  // Diamonds are filled while dragging (alpha 0.45): the water tiles in the
  // bridge's concrete colour, the land tile in the road tool's grey. The fill
  // style in effect is the last one set before each fill.
  const calls = canvas.ctx.calls;
  const fills = calls.filter((k) => k[0] === 'fill' && k.alpha === 0.45);
  assert.ok(fills.length === 5, `a diamond per dragged tile (${fills.length})`);
  // Each diamond sets its fill style just before its fill.
  const colourOf = (call) => { for (let j = calls.indexOf(call) - 1; j >= 0; j--) if (calls[j][0] === 'fillStyle') return calls[j][1]; };
  const colours = fills.map(colourOf);
  assert.equal(colours.filter((c) => c === C.bridgeWall).length, 4, 'water tiles in the bridge colour: ' + JSON.stringify(colours));
  assert.ok(colours.some((c) => c !== C.bridgeWall), 'the land tile keeps the tool colour');
  pointer(canvas, win, 'pointerup', x1, y1, { buttons: 0 });
});

// ---------- waterfront: the shore mask ----------

// _waterSides: bits 1 N, 2 E, 4 S, 8 W for water beside the tile; bit 16
// for a pier joining on the W/E axis, 32 on the N/S axis (the promenade
// leaves a gap in its railing at the pier's stair).
test('_waterSides: water sides, then pier neighbours', () => {
  const city = {
    terrain: new Array(MAP_W * MAP_H).fill(TILE.GRASS),
    footprint: new Array(MAP_W * MAP_H).fill(0),
    buildings: [],
  };
  const at = (x, y) => y * MAP_W + x;
  city.terrain[at(31, 30)] = TILE.WATER;
  city.terrain[at(32, 31)] = TILE.WATER;
  city.terrain[at(31, 32)] = TILE.WATER;
  city.terrain[at(30, 31)] = TILE.WATER;
  assert.equal(Scene._waterSides(city, 31, 31), 1 | 2 | 4 | 8, 'water on all four sides');
  city.terrain.fill(TILE.GRASS);
  assert.equal(Scene._waterSides(city, 31, 31), 0, 'no water, no pier: 0');
  // a pier joins on the W/E axis (either side)
  const pier = { id: 7, type: 'pier', x: 30, y: 31, w: 1, h: 1 };
  city.buildings.push(pier);
  city.footprint[at(30, 31)] = 7;
  assert.equal(Scene._waterSides(city, 31, 31), 16, 'pier to the west');
  city.footprint[at(30, 31)] = 0; city.footprint[at(32, 31)] = 7;
  assert.equal(Scene._waterSides(city, 31, 31), 16, 'pier to the east');
  // a pier joins on the N/S axis
  city.footprint[at(32, 31)] = 0; city.footprint[at(31, 32)] = 7;
  assert.equal(Scene._waterSides(city, 31, 31), 32, 'pier to the south');
  city.footprint[at(31, 32)] = 0; city.footprint[at(31, 30)] = 7;
  assert.equal(Scene._waterSides(city, 31, 31), 32, 'pier to the north');
  // another building type next door does not count
  pier.type = 'promenade';
  assert.equal(Scene._waterSides(city, 31, 31), 0, 'a promenade next door is not a pier');
  // off the map: no throw, no bit
  assert.equal(Scene._waterSides(city, 0, 0) & ~0xF, 0, 'map edge is safe');
});

// ---------- stuck lots: markers, hover hint, data views ----------

// A real city (sim grids and lotProblem) with flat grass, one street at
// y = 32 from x = 22 to 46, a pipe under it from x = 22 to 34 (long enough
// for the tower's reach) and a second pipe from x = 40 to 46 that no tower
// reaches (dry), a wind turbine at (30, 29) and a water tower at (23, 33).
// Lots are zoned per test.
function markerCity(t) {
  // A wide viewport so the whole test row (x 22..46 at y = 31) is on screen.
  const { scene, canvas, game } = makeScene(t, { width: 1200, height: 400 });
  scene.centerOn(33, 31);
  const d = countingDraw();
  scene._draw = d;
  const c = createCity(1, { starter: false });
  game.city = c;
  c.funds = 1e7;
  c.terrain.fill(TILE.GRASS);
  for (let x = 22; x <= 46; x++) c.road[32 * MAP_W + x] = 1;
  for (let x = 22; x <= 34; x++) c.water[32 * MAP_W + x] = 1;
  for (let x = 40; x <= 46; x++) c.water[32 * MAP_W + x] = 1;
  recompute(c);
  placeBuilding(c, 'wind', 30, 29);
  placeBuilding(c, 'watertower', 23, 33);
  recompute(c);
  game.tick = 0;
  return { scene, canvas, game, c, d };
}

// Reasons of the markers after `days` in-game days, as { 'x,y': reason }.
function markersAfterDays(ctx, days) {
  const { scene, game, d } = ctx;
  game.tick = days * TICKS_PER_DAY;
  d.lotMarkers.length = 0;
  scene.render();
  return Object.fromEntries(d.lotMarkers.map((m) => [m.x + ',' + m.y, m.reason]));
}

test('stuck lots get a marker with the reason after 3 days, and none before', (t) => {
  const { scene, game, c, d } = markerCity(t);
  scene.hover.x = -1; scene.hover.y = -1; // no hover hint in the way
  // A row of homes north of the street, each tile seen by the scene, and
  // one lot north-west of the street's end that touches no road tile at all.
  for (let x = 22; x <= 46; x++) c.zone[31 * MAP_W + x] = 1;
  c.zone[30 * MAP_W + 21] = 1;
  recompute(c);
  // Day 0: the scene sees the lots on its first frame; nothing is marked
  // yet (a freshly zoned lot does not light up).
  assert.deepEqual(markersAfterDays({ scene, game, d }, 0), {});
  assert.equal(scene._stuckSince.size, 12, 'every stuck lot on screen is being watched');
  assert.deepEqual(markersAfterDays({ scene, game, d }, 2), {}, 'two days: still nothing');
  const m = markersAfterDays({ scene, game, d }, 3);
  // The lot north-west of the street's end touches no road tile: no road.
  assert.equal(m['21,30'], 'road');
  // A lot inside the pipe's reach but past the pipe's end: dry.
  assert.equal(m['36,31'], 'water');
  // A lot beyond the turbine's reach (radius 10 from x = 30): no power.
  assert.equal(m['41,31'], 'power');
  assert.equal(m['46,31'], 'power');
  // The served lots between are left alone.
  for (const x of [22, 25, 30, 34]) assert.equal(m[x + ',31'], undefined, 'served lot ' + x);
  // The marker is drawn above the lot's diamond centre, through the sprite
  // renderer's drawLotMarker like any other sprite.
  const at = d.lotMarkers.find((q) => q.x === 41 && q.y === 31);
  const p = isoToScreen(41, 31);
  assert.equal(at.sx, p.x);
  assert.equal(at.sy, p.y);
});

test('a lot that becomes served loses its marker; a built lot has none', (t) => {
  const { scene, game, c, d } = markerCity(t);
  scene.hover.x = -1; scene.hover.y = -1;
  for (let x = 40; x <= 44; x++) c.zone[31 * MAP_W + x] = 1;
  recompute(c);
  assert.deepEqual(markersAfterDays({ scene, game, d }, 0), {});
  const three = markersAfterDays({ scene, game, d }, 3);
  assert.equal(three['40,31'], 'power');
  assert.equal(three['44,31'], 'power');
  // A second turbine reaches the row: power is no longer what stops it,
  // the dry pipe run is (the next problem in the sim's order).
  placeBuilding(c, 'wind', 44, 29);
  recompute(c);
  const served = markersAfterDays({ scene, game, d }, 4);
  for (let x = 40; x <= 44; x++) assert.equal(served[x + ',31'], 'water', 'lot ' + x);
  // The map forgets a lot that is no longer zoned, so zoning it again starts
  // the count anew.
  for (let x = 40; x <= 44; x++) c.zone[31 * MAP_W + x] = 0;
  recompute(c);
  assert.deepEqual(markersAfterDays({ scene, game, d }, 5), {});
  for (let x = 40; x <= 44; x++) c.zone[31 * MAP_W + x] = 1;
  recompute(c);
  assert.deepEqual(markersAfterDays({ scene, game, d }, 6), {}, 're-zoned lots count anew');
  assert.equal(scene._stuckSince.size, 5, 'the five lots are watched again from day 6');
  assert.equal(markersAfterDays({ scene, game, d }, 9)['40,31'], 'water');
  // A built lot has no marker.
  placeBuilding(c, 'house', 42, 31);
  recompute(c);
  const m = markersAfterDays({ scene, game, d }, 10);
  assert.equal(m['42,31'], undefined, 'built lot');
  assert.equal(m['41,31'], 'water', 'its neighbour still has one');
});

test('hovering a stuck lot sets scene.lotHint with the reason and the fix', (t) => {
  const { scene, game, c, d } = markerCity(t);
  scene.hover.x = 30; scene.hover.y = 31;
  c.zone[31 * MAP_W + 30] = 1;
  recompute(c);
  scene.render();
  assert.equal(scene.lotHint, null, 'a served lot has nothing to say');
  c.zone[31 * MAP_W + 44] = 1;
  recompute(c);
  scene.render();
  assert.equal(scene.lotHint, null, 'the hint only concerns the tile under the pointer');
  scene.hover.x = 44; scene.hover.y = 31;
  scene.render();
  assert.match(scene.lotHint, /^No power: /, 'beyond the turbine: power comes first');
  c.zone[31 * MAP_W + 38] = 1; // past the pipe, inside the turbine's reach
  scene.hover.x = 38; scene.hover.y = 31;
  scene.render();
  assert.match(scene.lotHint, /^No water: /);
  assert.equal(scene._stuckSince.size, 2, 'both stuck lots are being watched');
  // The hint is there from the first day on, before any marker shows.
  game.tick = 0;
  scene.render();
  assert.match(scene.lotHint, /^No water: /);
  scene.hover.x = -1; scene.hover.y = -1;
  scene.render();
  assert.equal(scene.lotHint, null, 'pointer off the map: no hint');
});

test('the power view marks an uncovered zoned lot in the brick colour', (t) => {
  const { scene, canvas, c } = markerCity(t);
  canvas.getContext().calls.length = 0;
  scene.hover.x = -1; scene.hover.y = -1;
  c.zone[31 * MAP_W + 44] = 1; // beyond the turbine
  c.zone[31 * MAP_W + 30] = 1; // served
  recompute(c);
  scene.setOverlay('power');
  scene.render();
  const ctx = canvas.getContext();
  const brick = ctx.calls.filter((k) => k[0] === 'fillStyle' && k[1] === PALETTE_C.brick);
  assert.equal(brick.length, 1, 'one lot marked as uncovered');
});

test('the water view marks a dry zoned lot in the brick colour', (t) => {
  const { scene, canvas, c } = markerCity(t);
  canvas.getContext().calls.length = 0;
  scene.hover.x = -1; scene.hover.y = -1;
  c.zone[31 * MAP_W + 40] = 1; // past the pipe
  c.zone[31 * MAP_W + 25] = 1; // next to the pipe
  recompute(c);
  scene.setOverlay('water');
  scene.render();
  const ctx = canvas.getContext();
  const brick = ctx.calls.filter((k) => k[0] === 'fillStyle' && k[1] === PALETTE_C.brick);
  assert.equal(brick.length, 1, 'one lot marked as uncovered');
});

test('lot markers draw palette colours only (badge, tail, glyph)', async () => {
  const { drawLotMarker, LOT_MARKER_REASONS } = await import('../src/render/lowpoly.js');
  const { PALETTE_COLORS, isAllowedColor } = await import('../src/render/palette.js');
  const { shade } = await import('../src/render/lowpoly.js');
  const colours = new Set();
  const ctx = {
    set fillStyle(v) { colours.add(v); }, get fillStyle() { return ''; },
    save() {}, restore() {}, clip() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    arc() {}, arcTo() {}, quadraticCurveTo() {}, fillRect() {}, fill() {},
  };
  for (const reason of LOT_MARKER_REASONS) drawLotMarker(ctx, 100, 100, reason);
  const isShade = (c) => [...PALETTE_COLORS].some((p) => { const a = parseInt(c.slice(1), 16), b = parseInt(p.slice(1), 16); return Math.abs(((a >> 16) & 255) - ((b >> 16) & 255)) + Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)) + Math.abs((a & 255) - (b & 255)) < 4 || c === shade(p, 0.78) || c === shade(p, 0.8) || c === shade(p, 1.12); });
  for (const c of colours) assert.ok(isAllowedColor(c) || isShade(c), c);
  assert.ok(colours.size >= 6, 'badge tones and glyphs');
});

test('+/- zoom a step at the pointer like the wheel; Home centres the map', (t) => {
  const { scene, canvas, win } = makeScene(t);
  scene.setZoom(1);
  // Move the pointer over a tile away from the screen centre.
  pointer(canvas, win, 'pointermove', 120, 90);
  const anchor = scene.tileAtScreen(120, 90);
  win.fire('keydown', new FakeEvent('keydown', { key: '+' }));
  assert.ok(Math.abs(scene.camera.zoom - 1.15) < 1e-9, 'one step in');
  assert.deepEqual(scene.tileAtScreen(120, 90), anchor, 'the tile under the pointer stays put (it used to zoom at the screen centre)');
  win.fire('keydown', new FakeEvent('keydown', { key: '-' }));
  assert.ok(Math.abs(scene.camera.zoom - 1) < 1e-9, 'one step out');
  assert.deepEqual(scene.tileAtScreen(120, 90), anchor);
  // Without a pointer on the map, the step is around the screen centre.
  const { scene: fresh, win: win2 } = makeScene(t);
  fresh.setZoom(1);
  win2.fire('keydown', new FakeEvent('keydown', { key: '=' }));
  assert.ok(Math.abs(fresh.camera.zoom - 1.15) < 1e-9);
  // Home centres the map on its middle tile.
  scene.panBy(300, 200);
  win.fire('keydown', new FakeEvent('keydown', { key: 'Home' }));
  const mid = isoToScreen((MAP_W - 1) / 2, (MAP_H - 1) / 2);
  assert.ok(Math.abs(scene.camera.x - mid.x) < 1e-6 && Math.abs(scene.camera.y - mid.y) < 1e-6, `centred on the middle tile (${scene.camera.x}, ${scene.camera.y} vs ${mid.x}, ${mid.y})`);
});

test('isTrackpadScroll tells a trackpad\'s two-finger scroll from a mouse wheel', () => {
  // Sideways travel, or fractional vertical travel: a trackpad.
  assert.equal(isTrackpadScroll(12, 8), true);
  assert.equal(isTrackpadScroll(4, 0), true);
  assert.equal(isTrackpadScroll(0, 4.5), true);
  assert.equal(isTrackpadScroll(0, -2.25), true);
  // A vertical swipe of a few whole pixels: a trackpad too (it used to zoom).
  assert.equal(isTrackpadScroll(0, 4), true);
  assert.equal(isTrackpadScroll(0, -7), true);
  // A mouse: whole notches, also in lines, and pieces of a notch a third
  // of it or larger (which accumulate to a zoom step).
  assert.equal(isTrackpadScroll(0, 100), false);
  assert.equal(isTrackpadScroll(0, -100), false);
  assert.equal(isTrackpadScroll(0, 48), false, 'three lines of a line-mode wheel, scaled to pixels');
  assert.equal(isTrackpadScroll(0, 40), false);
  assert.equal(isTrackpadScroll(0, -20), false, 'a fifth of a notch is still the wheel');
  assert.equal(isTrackpadScroll(0, 0), false, 'nothing');
});
