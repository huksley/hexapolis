// Vehicle preview: day + night screenshots of a live city with traffic.
// Boots the game headless, runs the sim forward until the starter village has
// grown and traffic is flowing, sets speed 1 (so the agents move in real time
// between the frames), centres the camera on the busiest road and captures
// two PNGs: daytime and full night (scene.setNightOverride).
//
// Usage: node tools/vehicles-preview.js <url> <out-prefix>   (default url http://localhost:8080/)
//   writes <out-prefix>-day.png and <out-prefix>-night.png, prints the agent
//   census and exits 1 on JS errors or when no traffic was drawn.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] || 'http://localhost:8080/';
const outPrefix = process.argv[3] || 'vehicles';
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9333 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(join(tmpdir(), 'citysim-vehicles-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Sprite sheet for the eye check: every car colour, the truck and the three
// walk frames, one road strip per direction (E/W strips run along tx, N/S
// strips along ty), drawn with the game's own drawTile/drawVehicle at art
// scale 4 (1 art px = 4 device px). Written as <prefix>-sheet.png.
async function sheet(outPrefix, evalJs) {
  const dataUrl = await evalJs(`(async () => {
    const { drawTile } = await import('/src/render/draw.js');
    const { drawVehicle } = await import('/src/render/vehicles.js');
    const k = 4; // device px per art px (world units are half an art px)
    const cv = document.createElement('canvas');
    cv.width = 1280; cv.height = 3200;
    const ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#153350'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.setTransform(k / 2, 0, 0, k / 2, 640, 0);
    const iso = (tx, ty) => ({ x: (tx - ty) * 32, y: (tx + ty) * 16 });
    // Four road strips of 21 tiles running down-right across the canvas (art
    // y 0..160, 170..330, ... of each 320 px band): dirs 1 (E) and 3 (W) on a tx road, 0 (N)
    // and 2 (S) on a ty road. Along each strip: seven car colours, two trucks
    // and three walk frames, spaced so nothing overlaps.
    const stripY = [100, 270, 440, 610].map((ay) => ay * 2); // world units
    for (let d = 0; d < 4; d++) {
      const ew = d === 1 || d === 3;
      for (let j = -10; j <= 10; j++) {
        const p = iso(ew ? j : 0, ew ? 0 : j);
        drawTile(ctx, p.x, p.y + stripY[d], 1, 0, true, ew ? 1 | 8 : 2 | 4);
      }
      const at = (j) => { const p = iso(ew ? j : 0, ew ? 0 : j); return [p.x, p.y + stripY[d]]; };
      for (let c = 0; c < 7; c++) { const [x, y] = at(-9 + c * 3); drawVehicle(ctx, x, y, { id: c, kind: 'car', dir: d }, { time: 0 }); }
      for (const [i, j] of [[0, -7.5], [3, 7.5]]) { const [x, y] = at(j); drawVehicle(ctx, x, y, { id: i, kind: 'truck', dir: d }, { time: 0 }); }
      for (let f = 0; f < 3; f++) { const [x, y] = at(-4.5 + f * 3); drawVehicle(ctx, x, y, { id: f, kind: 'ped', dir: d }, { time: f / 6 }); }
    }
    return cv.toDataURL('image/png');
  })()`);
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png')) { console.log('sheet: not produced'); return false; }
  const file = `${outPrefix}-sheet.png`;
  writeFileSync(file, Buffer.from(dataUrl.slice(22), 'base64'));
  console.log('wrote', file);
  return true;
}

const proc = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--mute-audio',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1280,800', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore'] });
let ws;
try {
  let targets = null;
  for (let i = 0; i < 50 && !targets; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch { await sleep(200); } }
  const page = targets.find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map(); const errors = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  };
  const cdp = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Page.navigate', { url });
  const evalJs = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  for (let i = 0; i < 60; i++) { if (await evalJs('!!(window.citysim && window.citysim.scene && window.citysim.game)')) break; await sleep(250); }
  await sleep(800);

  // Grow the starter village into a town so there are roads with traffic, then
  // centre the view where the most agents are.
  const census = await evalJs(`(async () => {
    const g = window.citysim, wait = (ms) => new Promise((r) => setTimeout(r, ms));
    g.game.setSpeed(3);
    for (let round = 0; round < 6; round++) {
      for (let i = 0; i < 200; i++) g.game.update(250); // 50 days per round
      await wait(60);
      if (g.game.traffic.agents.length >= 8) break;
    }
    g.game.setSpeed(1);
    // let the traffic move in real time for a while (sprites cached, agents
    // spread along the roads), then pause so the recorded positions match
    // the screenshots exactly
    await wait(1500);
    g.game.setSpeed(0);
    await wait(300);
    const agents = g.game.traffic.agents;
    const kinds = {};
    let sx = 0, sy = 0, n = 0;
    for (const a of agents) { kinds[a.kind] = (kinds[a.kind] || 0) + 1; if (a.kind !== 'ped') { sx += a.x; sy += a.y; n++; } }
    const cx = n ? sx / n : g.game.city.starter.x + g.game.city.starter.w / 2;
    const cy = n ? sy / n : g.game.city.starter.y + g.game.city.starter.h / 2;
    g.scene.centerOn(cx, cy);
    await wait(300);
    // screen positions (CSS px inside the page) of the first car, truck and
    // pedestrian, for crops of the screenshots
    const first = {};
    const rect = g.scene.canvas.getBoundingClientRect();
    for (const a of agents) {
      if (first[a.kind]) continue;
      const p = g.scene.tileToScreen(a.x, a.y);
      first[a.kind] = { x: Math.round(p.x + rect.left), y: Math.round(p.y + rect.top), dir: a.dir };
    }
    return { kinds, vehicles: n, day: g.game.day, population: g.game.city.population, buildings: g.game.city.buildings.length, cx, cy, first, zoom: g.scene.camera.zoom, dpr: g.scene._dpr };
  })()`);
  await sleep(900);

  const shot = async (name) => {
    const s = await cdp('Page.captureScreenshot', { format: 'png' });
    const file = `${outPrefix}-${name}.png`;
    writeFileSync(file, Buffer.from(s.data, 'base64'));
    console.log('wrote', file);
  };
  await shot('day');
  await evalJs('window.citysim.scene.setNightOverride(1)');
  await sleep(600);
  await shot('night');
  await evalJs('window.citysim.scene.setNightOverride(null)');
  const pageErrors = await evalJs('(window.__errors || []).map(String)');

  if (!await sheet(outPrefix, evalJs)) process.exitCode = 1;

  console.log(`traffic: ${JSON.stringify(census.kinds)}  vehicles: ${census.vehicles}  day: ${census.day}  population: ${census.population}  buildings: ${census.buildings}`);
  console.log(`camera: tile (${census.cx.toFixed(1)}, ${census.cy.toFixed(1)})  zoom ${census.zoom}  dpr ${census.dpr}`);
  console.log('first agents (screen px): ' + JSON.stringify(census.first));
  console.log('js errors: ' + (errors.length + pageErrors.length));
  for (const e of [...errors, ...pageErrors].slice(0, 8)) console.log('  ' + String(e).split('\n')[0].slice(0, 300));
  if (errors.length + pageErrors.length > 0 || census.vehicles === 0) process.exitCode = 1;
} catch (e) {
  console.error('vehicles preview failed:', e.message);
  process.exitCode = 1;
} finally {
  try { ws && ws.close(); } catch { /* ignore */ }
  proc.kill('SIGKILL');
}
