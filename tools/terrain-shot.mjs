// Screenshot of the terrain specimen sheet (tools/terrain-sheet.html) in
// headless Chrome. Usage: node tools/terrain-shot.mjs <url-base> <out.png> [query]
//   e.g. node tools/terrain-shot.mjs http://localhost:$PORT shot.png "zoom=2&grid=1"
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const [base, out, query = ''] = process.argv.slice(2);
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9333 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(join(tmpdir(), 'citysim-terrain-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const proc = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--mute-audio',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1280,760', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore'] });
let ws;
try {
  let targets = null;
  for (let i = 0; i < 50 && !targets; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch { await sleep(200); } }
  const page = targets.find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  const cdp = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); } };
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Page.navigate', { url: `${base}/tools/${process.env.SHEET || 'terrain-sheet.html'}${query ? '?' + query : ''}` });
  const evalJs = async (expression) => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  for (let i = 0; i < 60; i++) { if (await evalJs('!!window.terrainReady')) break; await sleep(150); }
  await sleep(500);
  const shot = await cdp('Page.captureScreenshot', { format: 'png' });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log('wrote', out);
} finally { try { ws && ws.close(); } catch {} proc.kill('SIGKILL'); }
