// Canvas-pixel screenshot: node tools/grab.js <url> <out.png> [js-to-run-before-the-grab] [width] [height]
// Uses the same headless Chrome session as shot.js, but saves the canvas
// pixels (canvas.toDataURL) instead of a composited screenshot, so a blank
// compositor frame in headless Chrome cannot fake a broken render. The
// "pre" JS runs before the grab and its result is printed, like shot.js.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [url, out, pre = '', W = '1280', H = '800'] = process.argv.slice(2);
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9333 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(join(tmpdir(), 'citysim-grab-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const proc = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--mute-audio',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--window-size=${W},${H}`, 'about:blank'],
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
  await cdp('Page.navigate', { url });
  const evalJs = async (expression) => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  for (let i = 0; i < 60; i++) { if (await evalJs('!!(window.citysim && window.citysim.scene)')) break; await sleep(150); }
  await sleep(800);
  if (pre) console.log('pre:', JSON.stringify(await evalJs(pre)));
  await sleep(300);
  const dataUrl = await evalJs('(() => { window.citysim.scene.frame(performance.now()); return window.citysim.scene.canvas.toDataURL("image/png"); })()');
  writeFileSync(out, Buffer.from(dataUrl.split(',')[1], 'base64'));
  console.log('wrote', out, '(canvas pixels)');
} finally { try { ws && ws.close(); } catch {} proc.kill('SIGKILL'); }
