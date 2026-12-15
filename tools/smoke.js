// Headless smoke check for the game.
// Starts headless Chrome with a debugging port, loads the page, waits for
// frames to render, exercises a few interactions, and reports JS errors plus
// key game state. Exit code 1 if anything is broken.
//
// Usage: node tools/smoke.js [url]   (default http://localhost:8080/)
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] || `http://localhost:${process.env.PORT || 8080}/`;
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9333 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(join(tmpdir(), 'citysim-smoke-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const proc = spawn(chrome, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--mute-audio',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--window-size=1280,800', 'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore'] });

let ws;
const errors = [];
let info = null;
let ready = false;
let bridge = { found: false, decks: 0, onDeck: 0 }; // the bridge drag below

try {
  // Wait for the DevTools endpoint.
  let targets = null;
  for (let i = 0; i < 50 && !targets; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch { await sleep(200); }
  }
  if (!targets) throw new Error('Chrome DevTools endpoint did not come up');
  const page = targets.find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let id = 0;
  const pending = new Map();
  const cdp = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message)); else res(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      errors.push(d.exception?.description || d.text);
    }
  };
  await cdp('Runtime.enable');
  await cdp('Page.enable');

  const evalJs = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error('evaluate failed: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    }
    return r.result.value;
  };

  await cdp('Page.navigate', { url });

  // Wait for the game object to appear (main.js finished booting).
  for (let i = 0; i < 60 && !ready; i++) {
    ready = await evalJs('!!(window.citysim && window.citysim.game && window.citysim.scene)');
    if (!ready) await sleep(250);
  }

  const report = ['boot: ' + (ready ? 'ok' : 'TIMEOUT')];

  if (ready) {
    await sleep(1500);
    info = await evalJs(`(() => {
      const g = window.citysim, c = g.game.city;
      const cv = document.querySelector('canvas#scene');
      return {
        tiles: c.terrain.length,
        buildings: c.buildings.length,
        population: c.population,
        funds: c.funds,
        canvas: cv ? cv.width + 'x' + cv.height : null,
        hud: !!document.querySelector('[data-hud]'),
        frames: g.scene.frameCount | 0,
      };
    })()`);
    report.push(`tiles: ${info.tiles}  buildings: ${info.buildings}  population: ${info.population}  funds: ${info.funds}`);
    report.push(`canvas: ${info.canvas || 'MISSING'}  hud: ${info.hud ? 'ok' : 'MISSING'}  frames: ${info.frames}`);

    // Interaction: road drag, then a residential zone drag.
    const result = await evalJs(`(async () => {
      const g = window.citysim;
      const cv = document.querySelector('canvas#scene');
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const fire = (type, x, y) => cv.dispatchEvent(new PointerEvent(type, {
        bubbles: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse',
        button: 0, buttons: type === 'pointerup' ? 0 : 1,
      }));
      const drag = async (tool, x0, y0, x1, y1) => {
        g.bus.emit('tool', { tool });
        await wait(50);
        fire('pointerdown', x0, y0);
        for (let i = 1; i <= 4; i++) {
          fire('pointermove', x0 + (x1 - x0) * i / 4, y0 + (y1 - y0) * i / 4);
          await wait(30);
        }
        fire('pointerup', x1, y1);
        await wait(150);
      };
      // Work east of the starter village (which sits at the map centre and
      // is already roaded and zoned): point the camera at tile (34, 30) and
      // drag on the tiles around it.
      g.scene.centerOn(34, 30);
      const tileScreen = (tx, ty) => {
        const p = g.scene.tileToScreen(tx, ty);
        return [p.x, p.y];
      };
      const [ax, ay] = tileScreen(34, 33);
      const [bx, by] = tileScreen(46, 33);
      const roadsBefore = g.game.city.road.reduce((a, b) => a + b, 0);
      await drag('road', ax, ay, bx, by);
      const roadsAfter = g.game.city.road.reduce((a, b) => a + b, 0);
      const [zx0, zy0] = tileScreen(35, 30);
      const [zx1, zy1] = tileScreen(43, 32);
      const zonesBefore = g.game.city.zone.reduce((a, b) => a + b, 0);
      await drag('zone-residential', zx0, zy0, zx1, zy1);
      const zonesAfter = g.game.city.zone.reduce((a, b) => a + b, 0);
      return { roadsBefore, roadsAfter, zonesBefore, zonesAfter };
    })()`);
    report.push(`roads: ${result.roadsBefore} -> ${result.roadsAfter}`);
    report.push(`zoned tiles: ${result.zonesBefore} -> ${result.zonesAfter}`);

    // Bridge: drag the road tool straight across the river (a real pointer
    // drag), then let traffic run and count the vehicles seen on the deck.
    bridge = await evalJs(`(async () => {
      const g = window.citysim, c = g.game.city;
      const W = 64;
      const isWater = (x, y) => c.terrain[y * W + x] === 'water';
      const empty = (x, y) => { const i = y * W + x; return c.terrain[i] !== 'water' && !c.road[i] && !c.water[i] && !c.footprint[i] && !c.zone[i]; };
      // A straight crossing with two empty land tiles on each bank: across a
      // north-south river (drag east-west) or an east-west one (drag north-south).
      let cross = null;
      for (let t = 6; t < W - 6 && !cross; t++) {
        for (let s = 2; s < W - 8 && !cross; s++) {
          for (const [dx, dy] of [[1, 0], [0, 1]]) {
            const at = (k) => [s + dx * k, t + dy * k];
            if (isWater(...at(0))) continue;
            let n = 0;
            while (n < 8 && isWater(...at(1 + n))) n++;
            if (n < 2) continue;
            if ([-1, 0, n + 1, n + 2].every((k) => { const [x, y] = at(k); return x >= 0 && y >= 0 && x < W && y < W && empty(x, y); })) {
              cross = { a: at(-1), b: at(n + 2) };
              break;
            }
          }
        }
      }
      if (!cross) return { found: false };
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const cv = document.querySelector('canvas#scene');
      const fire = (type, x, y) => cv.dispatchEvent(new PointerEvent(type, {
        bubbles: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse',
        button: 0, buttons: type === 'pointerup' ? 0 : 1,
      }));
      g.bus.emit('tool', { tool: 'road' });
      await wait(50);
      g.scene.centerOn((cross.a[0] + cross.b[0]) / 2, (cross.a[1] + cross.b[1]) / 2);
      await wait(100);
      const p0 = g.scene.tileToScreen(cross.a[0], cross.a[1]);
      const p1 = g.scene.tileToScreen(cross.b[0], cross.b[1]);
      const decksBefore = c.bridge.reduce((a, b) => a + b, 0);
      fire('pointerdown', p0.x, p0.y);
      for (let i = 1; i <= 6; i++) {
        fire('pointermove', p0.x + (p1.x - p0.x) * i / 6, p0.y + (p1.y - p0.y) * i / 6);
        await wait(30);
      }
      fire('pointerup', p1.x, p1.y);
      await wait(150);
      const decks = c.bridge.reduce((a, b) => a + b, 0) - decksBefore;
      let onDeck = 0;
      g.game.setSpeed(3);
      for (let i = 0; i < 240; i++) {
        g.game.update(250);
        for (const ag of g.game.traffic.agents) {
          if (c.bridge[Math.round(ag.y - 0.5) * W + Math.round(ag.x - 0.5)]) onDeck++;
        }
      }
      return { found: true, decks, onDeck, from: cross.a.join(','), to: cross.b.join(',') };
    })()`);
    report.push(bridge.found
      ? `bridge: ${bridge.decks} deck tiles (${bridge.from} to ${bridge.to}), vehicles seen on the deck: ${bridge.onDeck}`
      : 'bridge: no crossing found on this map');

    // Let the simulation run a bit and advance time.
    await evalJs(`(async () => {
      const g = window.citysim;
      g.game.setSpeed(3);
      for (let i = 0; i < 400; i++) g.game.update(250);
      await new Promise((r) => setTimeout(r, 500));
    })()`);
    const after = await evalJs(`(() => {
      const c = window.citysim.game.city;
      return {
        buildings: c.buildings.length,
        population: c.population,
        day: c.day | 0,
        month: c.month | 0,
        traffic: (window.citysim.game.traffic ? window.citysim.game.traffic.agents.length : -1),
      };
    })()`);
    report.push(`after 100 days: buildings: ${after.buildings}  population: ${after.population}  day: ${after.day}  month: ${after.month}  traffic: ${after.traffic}`);
    info.after = after;
  }

  const pageErrors = ready ? await evalJs('(window.__errors || []).map(String)') : [];
  report.push('js errors: ' + (errors.length + pageErrors.length));
  for (const e of [...errors, ...pageErrors].slice(0, 8)) report.push('  ' + String(e).split('\n')[0].slice(0, 300));

  const frames = Number(info?.frames) || 0;
  const ok = ready && errors.length === 0 && pageErrors.length === 0
    && info.hud === true && frames >= 5
    && bridge.found && bridge.decks >= 2 && bridge.onDeck > 0;
  console.log(report.join('\n'));
  process.exitCode = ok ? 0 : 1;
} catch (e) {
  console.error('smoke failed:', e.message);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  proc.kill();
}
