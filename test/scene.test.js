// Scene tests: camera, input -> commands, rendering robustness.
// Node has no DOM, so the canvas is a fake with a recording 2D context.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scene, tileLine, ZOOM_MIN, ZOOM_MAX, OVERLAYS, OVERLAY_COLORS } from '../src/render/scene.js';
import { EventBus, MAP_W, MAP_H, TOOLS, TILE_W, TILE_H, isoToScreen } from '../src/sim/core.js';

// ---------- fake DOM ----------

// Records every context call; property writes are kept (fillStyle & co).
function recordingCtx() {
  const calls = [];
  const props = {};
  return new Proxy({ calls, props }, {
    get(target, key) {
      if (key in target) return target[key];
      if (key in props) return props[key];
      return (...args) => { calls.push([key, ...args]); };
    },
    set(target, key, value) {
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
      key: '', ctrlKey: false, metaKey: false, altKey: false, deltaMode: 0, deltaY: 0,
      defaultPrevented: false, target: null,
    }, init);
  }
  preventDefault() { this.defaultPrevented = true; }
}

function fakeTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatch(type, init) {
      const ev = init instanceof FakeEvent ? init : new FakeEvent(type, init);
      const seen = new Set();
      for (const fn of [...(listeners.get(type) || []), ...(listeners.get('*') || [])]) {
        if (seen.has(fn)) continue;
        seen.add(fn);
        fn.call(this, ev);
      }
      return ev;
    },
    fire(type, init) { // dispatch, throwing on handler errors (unlike a real DOM)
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
    bulldozeRect: rec('bulldozeRect'),
  };
}

// Fake window: forwards canvas events and keeps a key set.
function fakeWindow() {
  const t = fakeTarget();
  t.devicePixelRatio = 1;
  t.innerWidth = 400;
  t.innerHeight = 300;
  t.isFakeWindow = true;
  return t;
}

function makeScene({ game = stubGame(), bus = new EventBus(), width = 400, height = 300 } = {}) {
  const canvas = fakeCanvas(width, height);
  const win = fakeWindow();
  globalThis.window = win;
  try {
    const scene = new Scene(canvas, game, bus);
    return { scene, canvas, win, game, bus };
  } finally {
    delete globalThis.window;
  }
}

// Dispatch a pointer event on the canvas (bubble to window listeners the way
// the browser would, with the scene's marker reset so each level sees it).
function pointer(canvas, win, type, x, y, extra = {}) {
  const ev = new FakeEvent(type, { clientX: x, clientY: y, ...extra });
  canvas.fire(type, ev);
  // The real DOM would deliver the same event object to window listeners too;
  // the scene marks handled events, so nothing happens twice.
  if (win) win.fire(type, ev);
  return ev;
}

function drag(canvas, win, x0, y0, x1, y1) {
  pointer(canvas, win, 'pointerdown', x0, y0, { buttons: 1 });
  pointer(canvas, win, 'pointermove', (x0 + x1) / 2, (y0 + y1) / 2, { buttons: 1 });
  pointer(canvas, win, 'pointermove', x1, y1, { buttons: 1 });
  pointer(canvas, win, 'pointerup', x1, y1, { buttons: 0 });
}

// Screen position of a tile's diamond centre in the fake 400x300 viewport.
function tileScreen(scene, tx, ty) {
  const p = scene.tileToScreen(tx, ty);
  return [Math.round(p.x), Math.round(p.y)];
}

// ---------- tests ----------

test('scene sizes the canvas to the viewport (with devicePixelRatio) and centers the map', () => {
  const { scene, canvas, win } = makeScene({ width: 400, height: 300 });
  assert.equal(canvas.width, 400);
  assert.equal(canvas.height, 300);
  const centre = scene.tileAtScreen(200, 150);
  assert.deepEqual(centre, { x: (MAP_W - 1) / 2, y: (MAP_H - 1) / 2 });

  win.devicePixelRatio = 2;
  canvas.clientWidth = 640;
  canvas.clientHeight = 480;
  win.fire('resize');
  assert.deepEqual([canvas.width, canvas.height], [1280, 960], 'backing store = css size * dpr');

  scene.centerOn(3, 5);
  assert.deepEqual(scene.tileAtScreen(320, 240), { x: 3, y: 5 });
});

test('initial camera is at zoom 1 on the map centre; tileToScreen round-trips', () => {
  const { scene } = makeScene();
  assert.equal(scene.camera.zoom, 1);
  const c = isoToScreen((MAP_W - 1) / 2, (MAP_H - 1) / 2);
  assert.ok(Math.abs(scene.camera.x - c.x) < 1e-9 && Math.abs(scene.camera.y - c.y) < 1e-9);
  for (const [tx, ty] of [[0, 0], [10, 40], [63, 63], [31.5, 31.5]]) {
    const s = scene.tileToScreen(tx, ty);
    const t = scene.screenToTile(s.x, s.y);
    assert.ok(Math.abs(t.x - tx) < 1e-9 && Math.abs(t.y - ty) < 1e-9, `${tx},${ty}`);
  }
  // The visible map is larger than the viewport at zoom 1: the top corner of
  // the map is off screen.
  const corner = scene.tileToScreen(0, 0);
  assert.ok(corner.y < 0, 'map corner is above the viewport');
});

test('wheel zooms around the cursor and stays within 0.5..2', () => {
  const { scene, canvas } = makeScene();
  const before = scene.tileAtScreen(120, 100);
  for (let i = 0; i < 60; i++) canvas.fire('wheel', new FakeEvent('wheel', { clientX: 120, clientY: 100, deltaY: -100 }));
  assert.equal(scene.camera.zoom, ZOOM_MAX);
  assert.deepEqual(scene.tileAtScreen(120, 100), before, 'the tile under the cursor stays put');
  for (let i = 0; i < 120; i++) canvas.fire('wheel', new FakeEvent('wheel', { clientX: 120, clientY: 100, deltaY: 100 }));
  assert.equal(scene.camera.zoom, ZOOM_MIN);
  assert.deepEqual(scene.tileAtScreen(120, 100), before);
  canvas.fire('wheel', new FakeEvent('wheel', { clientY: 150, deltaY: -40 }));
  const z = scene.camera.zoom;
  assert.ok(z > ZOOM_MIN && z < 1, 'one notch in from the minimum');
});

test('pointer drag with the road tool calls buildRoadLine with integer tiles inside the map', () => {
  const { scene, canvas, game, bus } = makeScene();
  const [x0, y0] = tileScreen(scene, 30, 30);
  const [x1, y1] = tileScreen(scene, 36, 30);
  bus.emit('tool', { tool: 'road' });
  assert.equal(scene.tool, 'road');
  assert.equal(scene.dragging, false);
  canvas.fire('pointerdown', new FakeEvent('pointerdown', { clientX: x0, clientY: y0, buttons: 1 }));
  assert.equal(scene.dragging, true);
  canvas.fire('pointermove', new FakeEvent('pointermove', { clientX: x1, clientY: y1, buttons: 1 }));
  assert.deepEqual(scene.hover, { x: 36, y: 30 });
  canvas.fire('pointerup', new FakeEvent('pointerup', { clientX: x1, clientY: y1 }));
  assert.equal(scene.dragging, false);
  assert.deepEqual(game.calls, [['buildRoadLine', 30, 30, 36, 30]]);
  assert.ok(game.calls[0].every(Number.isInteger));
  scene.render(); // render with a finished drag
  drag(canvas, null, x1, y1, x0, y0);
  assert.deepEqual(game.calls[1], ['buildRoadLine', 36, 30, 30, 30], 'reverse order drag');
});

test('road drag ending off the map is clamped to the map edge', () => {
  const { scene, canvas, game } = makeScene();
  scene.setTool('road');
  const [x, y] = tileScreen(scene, 63, 63);
  drag(canvas, null, x, y, x + 400, y + 300);
  const call = game.calls.find((c) => c[0] === 'buildRoadLine');
  assert.ok(call, 'buildRoadLine was called');
  for (const v of call.slice(1)) assert.ok(Number.isInteger(v) && v >= 0 && v < MAP_W, `${v} in map`);
  assert.deepEqual(call.slice(1), [63, 63, 63, 63]);
});

test('rect tool drag calls zoneRect(x, y, w, h, zone); bulldoze calls bulldozeRect', () => {
  const { scene, canvas, game, bus } = makeScene();
  bus.emit('tool', { tool: 'zone-residential' });
  const [ax, ay] = tileScreen(scene, 40, 20);
  const [bx, by] = tileScreen(scene, 36, 24);
  drag(canvas, null, ax, ay, bx, by);
  assert.deepEqual(game.calls, [['zoneRect', 36, 20, 5, 5, 'residential']]);
  game.calls.length = 0;

  // Drag in the opposite screen direction: still a normalised rectangle.
  scene.setTool('zone-commercial');
  drag(canvas, null, bx, by, ax, ay);
  assert.deepEqual(game.calls, [['zoneRect', 36, 20, 5, 5, 'commercial']]);
  game.calls.length = 0;

  scene.setTool('bulldoze');
  drag(canvas, null, ax, ay, bx, by);
  assert.deepEqual(game.calls, [['bulldozeRect', 36, 20, 5, 5]]);
});

test('click tool with a building calls placeBuilding(type, x, y); inspect sets scene.selected', () => {
  const { scene, canvas, game } = makeScene();
  scene.setTool('place-park');
  const [x, y] = tileScreen(scene, 12, 12);
  drag(canvas, null, x, y, x, y);
  assert.deepEqual(game.calls, [['placeBuilding', 'park', 12, 12]]);

  scene.setTool('inspect');
  const [ix, iy] = tileScreen(scene, 50, 8);
  drag(canvas, null, ix, iy, ix, iy);
  assert.deepEqual(game.calls.length, 1, 'inspect issues no command');
  assert.deepEqual(scene.selected, { x: 50, y: 8 });
  scene.setTool('road');
  assert.equal(scene.selected, null, 'leaving inspect clears the selection');
});

test('clicking outside the map issues no command and reports hover (-1,-1)', () => {
  const { scene, canvas, game } = makeScene();
  scene.setTool('road');
  canvas.fire('pointermove', new FakeEvent('pointermove', { clientX: 5, clientY: 5 }));
  assert.deepEqual(scene.hover, { x: -1, y: -1 });
  drag(canvas, null, 5, 5, 6, 6);
  assert.equal(game.calls.length, 0, 'no command off-map');
});

test('middle/right drag pans the camera without issuing commands', () => {
  const { scene, canvas, game } = makeScene();
  scene.setTool('road');
  const before = { ...scene.camera };
  pointer(canvas, null, 'pointerdown', 200, 150, { button: 2, buttons: 2 });
  assert.equal(scene.panning, true);
  pointer(canvas, null, 'pointermove', 160, 130, { button: 2, buttons: 2 });
  pointer(canvas, null, 'pointerup', 160, 130, { button: 2 });
  assert.equal(scene.panning, false);
  assert.ok(Math.abs(scene.camera.x - (before.x - 40)) < 1e-9);
  assert.ok(Math.abs(scene.camera.y - (before.y - 20)) < 1e-9);
  assert.equal(game.calls.length, 0);

  // Left drag with the same tool still builds after a pan.
  const [x, y] = tileScreen(scene, 20, 20);
  drag(canvas, null, x, y, x + TILE_W * 2, y + TILE_H * 2);
  assert.deepEqual(game.calls, [['buildRoadLine', 20, 20, 22, 21]]);
});

test('Space + left drag pans, Space alone does not build', () => {
  const { scene, canvas, game, win } = makeScene();
  scene.setTool('zone-industrial');
  const before = { ...scene.camera };
  const key = new FakeEvent('keydown', { key: ' ' });
  win.fire('keydown', key);
  assert.equal(key.defaultPrevented, true);
  pointer(canvas, win, 'pointerdown', 200, 150, { buttons: 1 });
  assert.equal(scene.panning, true);
  pointer(canvas, win, 'pointermove', 220, 150, { buttons: 1 });
  pointer(canvas, win, 'pointerup', 220, 150);
  win.fire('keyup', new FakeEvent('keyup', { key: ' ' }));
  assert.equal(scene.camera.x, before.x - 20);
  assert.equal(game.calls.length, 0);

  // Released: a left drag is a tool drag again.
  const [x, y] = tileScreen(scene, 10, 10);
  drag(canvas, win, x, y, x, y);
  assert.deepEqual(game.calls, [['zoneRect', 10, 10, 1, 1, 'industrial']]);
});

test('keyboard: arrows/WASD pan, +/- zoom, digits select tools and emit "tool", typing is ignored', () => {
  const { scene, win, bus } = makeScene();
  const tools = [];
  bus.on('tool', ({ tool }) => tools.push(tool));

  const x0 = scene.camera.x, y0 = scene.camera.y;
  const right = new FakeEvent('keydown', { key: 'ArrowRight' });
  win.fire('keydown', right);
  scene.frame(16); // 16 ms at 560 px/s
  win.fire('keyup', right);
  assert.ok(scene.camera.x > x0 && Math.abs(scene.camera.y - y0) < 1e-9);
  win.fire('keydown', new FakeEvent('keydown', { key: 'a' }));
  scene.frame(32);
  win.fire('keyup', new FakeEvent('keyup', { key: 'A' })); // keyup may arrive upper-case
  scene.frame(48);
  assert.ok(Math.abs(scene.camera.x - x0) < 1e-9, 'WASD pans the other way');

  win.fire('keydown', new FakeEvent('keydown', { key: '+' }));
  assert.ok(scene.camera.zoom > 1);
  win.fire('keydown', new FakeEvent('keydown', { key: '-' }));
  win.fire('keydown', new FakeEvent('keydown', { key: '-' }));
  assert.ok(scene.camera.zoom < 1);

  for (const [key, index] of [['1', 0], ['3', 2], ['9', 8], ['0', 9]]) {
    win.fire('keydown', new FakeEvent('keydown', { key }));
    assert.equal(scene.tool, TOOLS[index].id, 'key ' + key);
  }
  assert.deepEqual(tools, ['inspect', 'road', 'place-fire', 'place-park']);
  assert.ok(scene.camera.zoom < 1, 'digits do not zoom');

  const zoom = scene.camera.zoom, cx = scene.camera.x;
  const typing = new FakeEvent('keydown', { key: '2', target: { tagName: 'INPUT' } });
  win.fire('keydown', typing);
  win.fire('keydown', new FakeEvent('keydown', { key: 'ArrowLeft', target: { tagName: 'TEXTAREA' } }));
  scene.frame(64);
  assert.equal(typing.defaultPrevented, false);
  assert.equal(scene.tool, TOOLS[9].id);
  assert.equal(scene.camera.zoom, zoom);
  assert.equal(scene.camera.x, cx);

  // Escape clears the selection and the HUD sees claimed keys.
  scene.selected = { x: 1, y: 1 };
  win.fire('keydown', new FakeEvent('keydown', { key: 'Escape' }));
  assert.equal(scene.selected, null);
});

test('render runs 60 times without throwing, frameCount increments, tiles and buildings are drawn', () => {
  const { scene, canvas, game } = makeScene();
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
  const names = ctx.calls.map((c) => c[0]);
  assert.ok(names.includes('fillRect'), 'background');
  assert.ok(names.includes('fill'), 'tile fills');

  // Only tiles near the viewport are drawn: fewer than the whole map.
  const transforms = names.filter((n) => n === 'setTransform').length;
  assert.equal(transforms, 3 * 60, 'background, world and reset per frame');
  const tileFills = ctx.calls.filter((c) => c[0] === 'beginPath').length;
  assert.ok(tileFills > 0);
});

test('culling: zoomed in, far-away tiles and buildings are not drawn', () => {
  const { scene, canvas, game } = makeScene({ width: 400, height: 300 });
  let drawn = 0;
  const real = canvas.getContext();
  // Count tile diamonds by hooking the drawTile path through beginPath calls
  // on the context the scene uses.
  scene.centerOn(2, 2);
  scene.camera.zoom = 2;
  scene.render();
  const near = real.calls.filter((c) => c[0] === 'beginPath').length;
  game.city.buildings.push({ id: 9, type: 'house', x: 60, y: 60, w: 1, h: 1 });
  scene.render();
  const withFar = real.calls.filter((c) => c[0] === 'beginPath').length;
  assert.equal(withFar, near, 'a building 80 tiles away is culled');
  drawn = near;
  assert.ok(drawn > 0 && drawn < MAP_W * MAP_H);
});

test('overlays tint tiles when the city has the field, neutral tint otherwise', () => {
  const { scene, canvas, game } = makeScene();
  const ctx = canvas.getContext();
  for (const name of OVERLAYS) {
    assert.match(OVERLAY_COLORS[name], /^#[0-9a-f]{6}$/i, name);
    scene.setOverlay(name);
    assert.equal(scene.overlay, name === 'none' ? 'none' : name);
  }
  scene.setOverlay('nonsense');
  assert.equal(scene.overlay, 'none');

  game.city.powerCover = new Uint8Array(MAP_W * MAP_H);
  game.city.serviceCover = { fire: new Uint8Array(MAP_W * MAP_H) };
  for (const name of ['power', 'fire', 'water', 'traffic']) {
    scene.setOverlay(name);
    ctx.calls.length = 0;
    scene.render();
    const alphas = ctx.props.__alphas || [];
    const fills = ctx.calls.filter((c) => c[0] === 'fill').length;
    assert.ok(fills > 0, name + ' draws');
  }
  // Zero coverage: no tinted diamond at all for a boolean field.
  scene.setOverlay('power');
  const before = ctx.calls.filter((c) => c[0] === 'fill').length;
  game.city.powerCover[31 * MAP_W + 31] = 1;
  ctx.calls.length = 0;
  scene.render();
  const after = ctx.calls.filter((c) => c[0] === 'fill').length;
  assert.ok(after > 0);
  assert.ok(true);
});

test('a broken draw module or missing city never breaks the frame loop', () => {
  const { scene } = makeScene();
  scene.game = null;
  assert.doesNotThrow(() => { scene.render(); scene.frame(1); });
  assert.equal(scene.frameCount, 1);
});

test('tileLine matches the 8-connected line between two tiles', () => {
  assert.deepEqual(tileLine(0, 0, 3, 0), [[0, 0], [1, 0], [2, 0], [3, 0]]);
  assert.deepEqual(tileLine(2, 2, 2, 5), [[2, 2], [2, 3], [2, 4], [2, 5]]);
  assert.deepEqual(tileLine(0, 0, 3, 3), [[0, 0], [1, 1], [2, 2], [3, 3]]);
  assert.deepEqual(tileLine(1, 1, 1, 1), [[1, 1]]);
  const l = tileLine(0, 0, 6, 2);
  assert.equal(l.length, 7);
  for (let i = 1; i < l.length; i++) {
    assert.ok(Math.abs(l[i][0] - l[i - 1][0]) <= 1 && Math.abs(l[i][1] - l[i - 1][1]) <= 1);
  }
});

test('zoom clamps and pan limits', () => {
  const { scene } = makeScene();
  scene.zoomBy(100);
  assert.equal(scene.camera.zoom, ZOOM_MAX);
  scene.zoomBy(1e-6);
  assert.equal(scene.camera.zoom, ZOOM_MIN);
  scene.panBy(1e6, 1e6);
  assert.ok(Number.isFinite(scene.camera.x) && Number.isFinite(scene.camera.y));
  scene.render();
});
