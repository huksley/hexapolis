// Headless check of the start/pause menu, new games and saving.
// node tools/check-menu.js [url]
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] || 'http://localhost:8080/';
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9333 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(join(tmpdir(), 'citysim-menu-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const proc = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--mute-audio',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1280,800', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore'] });
let ws; const errors = []; const report = [];
const check = (name, ok, extra = '') => { report.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`); };
try {
  let targets = null;
  for (let i = 0; i < 50 && !targets; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch { await sleep(200); } }
  const page = targets.find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  const cdp = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
    else if (m.method === 'Runtime.exceptionThrown') { const d = m.params.exceptionDetails; errors.push(d.exception?.description || d.text); }
  };
  await cdp('Runtime.enable'); await cdp('Page.enable');
  const evalJs = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const go = async () => {
    await cdp('Page.navigate', { url });
    for (let i = 0; i < 60; i++) { if (await evalJs('!!(window.citysim && window.citysim.scene && window.citysim.menu)')) break; await sleep(150); }
    await sleep(600);
  };
  await go();
  await evalJs('localStorage.clear()');
  await go();
  const boot = await evalJs(`(() => { const m = window.citysim.menu; return { mounted: !!m.el, open: m.isOpen, speed: window.citysim.game.speed }; })()`);
  check('menu mounted, closed at boot', boot.mounted && !boot.open, JSON.stringify(boot));

  // Esc opens and pauses.
  await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(150);
  const opened = await evalJs(`(() => { const m = window.citysim.menu; return { open: m.isOpen, speed: window.citysim.game.speed, hidden: m.el.hidden }; })()`);
  check('Esc opens the menu and pauses', opened.open && opened.speed === 0 && !opened.hidden, JSON.stringify(opened));
  // Esc closes and resumes.
  await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(150);
  const closed = await evalJs(`(() => { const m = window.citysim.menu; return { open: m.isOpen, speed: window.citysim.game.speed }; })()`);
  check('Esc again resumes', !closed.open && closed.speed === 1, JSON.stringify(closed));

  // With a build tool selected, the first Esc returns to Inspect and keeps
  // the menu closed; the next Esc opens it (no tool left to leave).
  await evalJs(`window.citysim.hud.selectTool('road')`);
  await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
  await sleep(150);
  const backToInspect = await evalJs(`({ tool: window.citysim.hud.activeTool, open: window.citysim.menu.isOpen })`);
  check('Esc with a tool selected returns to Inspect, menu closed', backToInspect.tool === 'inspect' && !backToInspect.open, JSON.stringify(backToInspect));
  await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
  await sleep(150);
  const menuNow = await evalJs(`({ tool: window.citysim.hud.activeTool, open: window.citysim.menu.isOpen })`);
  check('the next Esc opens the menu', menuNow.tool === 'inspect' && menuNow.open, JSON.stringify(menuNow));
  await evalJs(`window.citysim.menu.close()`);
  await sleep(100);

  // New game -> downtown.
  const down = await evalJs(`(async () => {
    const g = window.citysim; const before = g.game;
    g.menu.open(); await new Promise((r) => setTimeout(r, 100));
    g.menu.el.querySelector('[data-menu="new"]').click();
    g.menu.el.querySelector('[data-scenario="downtown"]').click();
    await new Promise((r) => setTimeout(r, 500));
    const c = g.game.city;
    const types = c.buildings.map((b) => b.type);
    const sheet = document.getElementById('hud-sheet-managers');
    const selfBuild = sheet.querySelector('.js-manager-selfbuild');
    return { swapped: g.game !== before, speed: g.game.speed, buildings: c.buildings.length,
      choice: !sheet.hidden, tiles: sheet.querySelectorAll('.hud-manager-tile').length, selfBuild: !!selfBuild && selfBuild.offsetParent !== null,
      landmarks: c.buildings.filter((b) => b.kind === 'landmark').length,
      towers: types.filter((t) => ['tower','office','mall'].includes(t)).length,
      hud: document.querySelector('[data-hud]') !== null, funds: c.funds };
  })()`);
  check('New game: downtown scenario', down.swapped && down.speed === 1 && down.landmarks >= 4 && down.towers >= 4, JSON.stringify(down));
  check('a new game opens the choice of a city manager', down.choice && down.tiles === 4 && down.selfBuild, JSON.stringify({ choice: down.choice, tiles: down.tiles, selfBuild: down.selfBuild }));
  // "I'll build it myself" closes it and appoints nobody.
  const selfBuilt = await evalJs(`(async () => {
    const g = window.citysim; const sheet = document.getElementById('hud-sheet-managers');
    sheet.querySelector('.js-manager-selfbuild').click();
    await new Promise((r) => setTimeout(r, 100));
    return { closed: sheet.hidden, manager: g.game.manager ? g.game.manager.id : null };
  })()`);
  check('"I\'ll build it myself" closes the choice and appoints nobody', selfBuilt.closed && selfBuilt.manager === null, JSON.stringify(selfBuilt));

  // Autosave + restore: save, reload the page, the city comes back.
  const saved = await evalJs(`(() => { const g = window.citysim; g.menu.open(); const n = g.game.city.buildings.length; g.menu.close(); return n; })()`);
  await go();
  const restored = await evalJs(`(() => { const c = window.citysim.game.city; return { buildings: c.buildings.length, funds: c.funds, days: window.citysim.game.totalDays, choice: !document.getElementById('hud-sheet-managers').hidden }; })()`);
  check('a reload restores the saved city', restored.buildings === saved, JSON.stringify({ saved, restored }));
  check('a reload does not ask for a city manager again', restored.choice === false, JSON.stringify({ choice: restored.choice }));

  // New village game clears the old city.
  const village = await evalJs(`(async () => {
    const g = window.citysim; g.menu.open();
    g.menu.el.querySelector('[data-menu="new"]').click();
    g.menu.el.querySelector('[data-scenario="village"]').click();
    await new Promise((r) => setTimeout(r, 300));
    return { buildings: g.game.city.buildings.length, landmarks: g.game.city.buildings.filter((b) => b.kind === 'landmark').length, funds: g.game.city.funds };
  })()`);
  check('New game: village has no landmarks', village.landmarks === 0 && village.funds > 0, JSON.stringify(village));
} catch (e) {
  report.push('FAIL ' + e.message);
} finally {
  try { ws && ws.close(); } catch {}
  proc.kill('SIGKILL');
}
console.log(report.join('\n'));
if (errors.length) console.log('js errors:\n' + errors.join('\n'));
process.exit(report.some((l) => l.startsWith('FAIL')) || errors.length ? 1 : 0);
