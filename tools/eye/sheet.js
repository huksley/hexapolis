// Model review sheet: renders a grid of buildings / vehicles with the game's
// own draw functions onto a clean lawn, at a high zoom, so the models can be
// inspected without the rest of the city.
//
//   node tools/eye/sheet.js <url> <out.png> <sheet> [night] [zoom]
//     sheet: eras | landmarks | civic | vehicles
//     night:  0 | 1   draws the night tint and the window glow pass
//     zoom:   device px per world unit (default 3)
//
// Exit 1 on JS errors.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] || 'http://localhost:8080/';
const out = process.argv[3] || 'sheet.png';
const sheet = process.argv[4] || 'eras';
const night = process.argv[5] === '1';
const zoom = Number(process.argv[6] || 3);
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9333 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(join(tmpdir(), 'citysim-sheet-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pageScript() {
  const { drawTile, drawTileShade, drawBuilding, drawBuildingGlow, drawVehicle } = await import('/src/render/draw.js');
  const { BUILDINGS } = await import('/src/sim/core.js');
  const sheet = window.__sheet, night = window.__night, k = window.__zoom;
  const iso = (tx, ty) => ({ x: (tx - ty) * 32, y: (tx + ty) * 16 });
  // cells: [{ label, tx, ty, b?, agent?, w, h }] in tile coordinates
  let cells = [];
  let span = 4;
  if (sheet === 'eras') {
    const rows = [['house', 1], ['apartment', 2], ['tower', 3], ['shop', 1], ['office', 2], ['mall', 3], ['warehouse', 1], ['factory', 2], ['refinery', 3]];
    span = 4;
    rows.forEach(([type, density], r) => {
      for (let era = 0; era < 6; era++) {
        const def = BUILDINGS[type];
        cells.push({ label: `${type} d${density} era${era}`, tx: era * span + 1, ty: r * span + 1, w: def.w, h: def.h, b: { id: r * 6 + era, type, x: era * span + 1, y: r * span + 1, w: def.w, h: def.h, density, era, powered: true } });
      }
    });
  } else if (sheet === 'landmarks') {
    const list = ['coit', 'transamerica', 'ferry', 'paintedladies', 'palace', 'salesforce'];
    span = 6;
    list.forEach((type, i) => {
      const def = BUILDINGS[type];
      const tx = (i % 3) * span + 2, ty = Math.floor(i / 3) * span + 2;
      cells.push({ label: type, tx, ty, w: def.w, h: def.h, b: { id: i, type, x: tx, y: ty, w: def.w, h: def.h, era: 5, powered: true } });
    });
  } else if (sheet === 'civic') {
    const list = ['park', 'plaza', 'tree', 'wind', 'solar', 'watertower', 'coal', 'fire', 'police', 'school', 'hospital'];
    span = 5;
    list.forEach((type, i) => {
      const def = BUILDINGS[type];
      const tx = (i % 4) * span + 1, ty = Math.floor(i / 4) * span + 1;
      cells.push({ label: type, tx, ty, w: def.w, h: def.h, b: { id: i, type, x: tx, y: ty, w: def.w, h: def.h, era: 2, powered: true } });
    });
  } else if (sheet === 'vehicles') {
    span = 3;
    for (let d = 0; d < 4; d++) {
      for (let c = 0; c < 7; c++) cells.push({ label: `car${c} d${d}`, tx: c + 1, ty: d * span + 1, agent: { id: c, kind: 'car', dir: d } });
      cells.push({ label: `truck d${d}`, tx: 8, ty: d * span + 1, agent: { id: 0, kind: 'truck', dir: d } });
      for (let f = 0; f < 3; f++) cells.push({ label: `ped${f} d${d}`, tx: 9 + f, ty: d * span + 1, agent: { id: f, kind: 'ped', dir: d }, phase: f / 6 });
    }
  }
  // extents
  let maxX = 0, maxY = 0;
  for (const c of cells) { maxX = Math.max(maxX, c.tx + (c.w || 1)); maxY = Math.max(maxY, c.ty + (c.h || 1)); }
  const tilesX = maxX + 1, tilesY = maxY + 1;
  // canvas: cover the iso diamond of the tile rectangle
  const W = Math.ceil((tilesX + tilesY) * 32 * k) + 40, H = Math.ceil((tilesX + tilesY) * 16 * k) + 220 * k;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#153350'; ctx.fillRect(0, 0, W, H);
  // world -> device px: shift so the diamond fits (top tile is (0, tilesY))
  const ox = tilesY * 32 * k + 20, oy = 160 * k;
  ctx.setTransform(k, 0, 0, k, ox, oy);
  // ground: draw the tiles back to front
  const shade = [];
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const p = iso(tx, ty);
      drawTile(ctx, p.x, p.y, 'grass', 0, false, 0);
      if (night) shade.push(p);
    }
  }
  // vehicles on roads
  if (sheet === 'vehicles') {
    // nothing: the vehicles sit on the lawn, the lane is a visual guide
  }
  const draws = [];
  for (const c of cells) {
    if (c.b) {
      const w = c.w, h = c.h;
      const p = iso(c.tx + (w - 1) / 2, c.ty + (h - 1) / 2);
      draws.push({ d: c.ty + c.h, fn: () => drawBuilding(ctx, p.x, p.y, c.b, { night: night ? 1 : 0, powered: true, zoom: k }) });
    } else if (c.agent) {
      const p = iso(c.tx, c.ty);
      draws.push({ d: c.ty, fn: () => drawVehicle(ctx, p.x, p.y, c.agent, { time: c.phase || 0 }) });
    }
  }
  draws.sort((a, b) => a.d - b.d);
  for (const d of draws) d.fn();
  if (night) {
    for (const p of shade) drawTileShade(ctx, p.x, p.y, 1);
    for (const c of cells) {
      if (!c.b) continue;
      const w = c.w, h = c.h;
      const p = iso(c.tx + (w - 1) / 2, c.ty + (h - 1) / 2);
      drawBuildingGlow(ctx, p.x, p.y, c.b, { night: 1, powered: true });
    }
  }
  // labels
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.font = `${11 * k}px monospace`;
  ctx.fillStyle = '#ffffff';
  for (const c of cells) {
    const p = iso(c.tx, c.ty + (c.h || 1) - 1 + 0.5);
    ctx.fillText(c.label, ox + p.x * k - 40, oy + p.y * k + 30 * k);
  }
  return cv.toDataURL('image/png');
}

const proc = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--mute-audio',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1600,1000', 'about:blank'],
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
  const evalJs = async (expression) => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  for (let i = 0; i < 60; i++) { if (await evalJs('!!(window.citysim && window.citysim.scene)')) break; await sleep(150); }
  await sleep(300);
  await evalJs(`window.__sheet = ${JSON.stringify(sheet)}; window.__night = ${night ? 1 : 0}; window.__zoom = ${zoom}; 1`);
  const dataUrl = await evalJs(`(${pageScript.toString()})()`);
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png')) throw new Error('sheet not produced');
  writeFileSync(out, Buffer.from(dataUrl.slice(22), 'base64'));
  console.log('wrote', out);
  if (errors.length) { console.log('JS errors:', errors); process.exitCode = 1; }
} finally { try { ws && ws.close(); } catch {} proc.kill('SIGKILL'); }
