// Hexapolis HUD — DOM overlay around the canvas (UI agent owns this file).
//
// Layout: top bar (city stats + clock + speed controls), left toolbar (one
// button per entry of TOOLS, grouped by kind), bottom-right tile info panel,
// right-side budget + notification panel, bottom-center toasts.
//
// The HUD root is pointer-events: none; only interactive children turn
// pointer events back on, so the canvas underneath keeps its drags.
//
// Pure formatting helpers are exported at the bottom and unit-tested in
// test/ui.test.js (Node has no DOM, so nothing here touches `document`
// until the constructor runs).

import { TOOLS, BUILDINGS, ZONE, TILE, MAP_W, MAP_H } from '../sim/core.js';

export const MONTHS = Object.freeze([
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]);

const SPEEDS = [
  { n: 0, label: '⏸', title: 'Pause (Space)' },
  { n: 1, label: '1×', title: 'Normal speed' },
  { n: 2, label: '2×', title: 'Fast' },
  { n: 3, label: '3×', title: 'Fastest' },
];

// Toolbar groups in display order. Every TOOLS entry lands in exactly one.
const TOOL_GROUPS = [
  { id: 'edit', label: 'Tools', match: (t) => !t.zone && !t.building && t.id !== 'road' }, // inspect, bulldoze
  { id: 'zone', label: 'Zones', match: (t) => t.zone !== undefined },
  { id: 'transport', label: 'Transport', match: (t) => t.id === 'road' },
  { id: 'power', label: 'Power & water', match: (t) => t.building && ['power', 'water'].includes(BUILDINGS[t.building].kind) },
  { id: 'services', label: 'Services', match: (t) => t.building && BUILDINGS[t.building].kind === 'service' },
  { id: 'parks', label: 'Parks', match: () => true },
];

export function groupOfTool(tool) {
  return TOOL_GROUPS.find((g) => g.match(tool))?.id || 'edit';
}

// TOOLS plus the group id and the shortcut digit shown on the button.
// Number keys follow TOOLS order: 1 = first tool, ..., 9 = ninth, 0 = tenth.
// Tools beyond the tenth have no shortcut (key = null) and show no digit.
// (The scene owns the keyboard; the HUD only displays the digits.)
export function keyForIndex(i) {
  return i >= 0 && i < 10 ? String((i + 1) % 10) : null;
}
export const HUD_TOOLS = Object.freeze(TOOLS.map((t, i) => Object.freeze({
  ...t, group: groupOfTool(t), key: keyForIndex(i),
})));

export function keyForTool(toolId) {
  return HUD_TOOLS.find((t) => t.id === toolId)?.key ?? null;
}

export function toolGroups() {
  return TOOL_GROUPS.map((g) => ({ ...g, tools: HUD_TOOLS.filter((t) => t.group === g.id) })).filter((g) => g.tools.length);
}

const ZONE_INDEX = [ZONE.NONE, ZONE.RESIDENTIAL, ZONE.COMMERCIAL, ZONE.INDUSTRIAL];
const ZONE_LABEL = {
  [ZONE.NONE]: 'Unzoned',
  [ZONE.RESIDENTIAL]: 'Residential',
  [ZONE.COMMERCIAL]: 'Commercial',
  [ZONE.INDUSTRIAL]: 'Industrial',
};

function fmtInt(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}

export function formatMoney(n, { sign = false } = {}) {
  const v = Number(n) || 0;
  const abs = Math.abs(Math.round(v)).toLocaleString('en-US');
  if (v < 0) return '-$' + abs;
  return (sign ? '+' : '') + '$' + abs;
}

export function formatSigned(n) {
  const v = Math.round(Number(n) || 0);
  return (v > 0 ? '+' : '') + v.toLocaleString('en-US');
}

export function formatPercent(n) {
  return (Math.round((Number(n) || 0) * 10) / 10).toLocaleString('en-US') + '%';
}

export function formatDate(month, year) {
  const m = MONTHS[((Number(month) | 0) % 12 + 12) % 12] || MONTHS[0];
  return `${m} ${Math.max(0, Number(year) | 0)}`;
}

// Human label for a terrain code ('grass' -> 'Grass', 'water' -> 'Water').
export function terrainLabel(tile) {
  if (!tile) return 'Unknown';
  return String(tile).charAt(0).toUpperCase() + String(tile).slice(1);
}

// zone is stored as Uint8 0..3 on the grid; buildings carry a string zone.
export function zoneLabel(zone) {
  if (typeof zone === 'number') return ZONE_LABEL[ZONE_INDEX[zone]] || 'Unzoned';
  return ZONE_LABEL[zone] || 'Unzoned';
}

// Power/water figures like "52 / 120 MW" (demand first, then supply).
export function formatSupply(demand, supply) {
  return `${fmtInt(demand)} / ${fmtInt(supply)}`;
}

// Builds the text of the info panel from a tile lookup. Returns null when
// the coordinates are outside the map.
export function describeTile(info, sel) {
  if (!info || !sel) return null;
  const cx = Number(sel.x), cy = Number(sel.y);
  if (!Number.isInteger(cx) || !Number.isInteger(cy) || cx < 0 || cy < 0 || cx >= MAP_W || cy >= MAP_H) return null;
  const i = cy * MAP_W + cx;
  const b = info.buildings.find((bb) => cx >= bb.x && cy >= bb.y && cx < bb.x + bb.w && cy < bb.y + bb.h) || null;
  const cat = b ? BUILDINGS[b.type] : null;
  return {
    x: cx, y: cy,
    terrain: info.terrain[i],
    zone: info.zone[i],
    road: !!info.road[i],
    water: !!info.water[i],
    building: b,
    name: cat?.name || b?.type || null,
    jobs: cat?.jobs || 0,
    population: cat?.population || 0,
    power: cat?.power || 0,
    upkeep: cat?.upkeep || 0,
    powered: b ? !!b.powered : null,
    watered: b ? !!b.watered : null,
    density: b ? b.density || cat?.density || 1 : null,
  };
}

// Reads the sim state the HUD displays. Kept separate from the DOM code so
// it can be tested without a browser.
export function readStats(city) {
  const c = city || {};
  const power = c.power || {};
  const water = c.waterSupply || {};
  return {
    funds: c.funds || 0,
    population: c.population || 0,
    jobs: c.jobs || 0,
    happiness: c.happiness ?? 0,
    powerSupply: power.supply || 0,
    powerDemand: power.demand || 0,
    waterSupply: water.supply || 0,
    waterDemand: water.demand || 0,
    month: c.month || 0,
    year: c.year || 1,
  };
}

// Normalizes the monthly report: { income, expenses, net }.
export function readReport(report) {
  const r = report || {};
  const pick = (...names) => {
    for (const n of names) if (typeof r[n] === 'number') return r[n];
    return 0;
  };
  const income = pick('income', 'revenue', 'taxes');
  const expenses = Math.abs(pick('expenses', 'costs', 'upkeep', 'spending'));
  return {
    income,
    expenses,
    net: pick('net', 'balance', 'profit') || income - expenses,
    lines: Array.isArray(r.lines) ? r.lines : Array.isArray(r.items) ? r.items : null,
  };
}

export class Hud {
  constructor(root, game, bus) {
    this.root = root;
    this.game = game;
    this.bus = bus;
    this.el = null;
    this.cache = new Map(); // key -> last value written to the DOM
    this.activeTool = null;
    this.notes = [];
    this.monthly = null; // last month report { month, year, income, expenses, net }
    this.maxNotes = 4;
    this.toastMs = 3200;
    this._offs = [];
  }

  // ---------- mounting ----------

  mount() {
    if (this.el) return this.el;
    const hud = document.createElement('div');
    hud.className = 'hud';
    hud.setAttribute('data-hud', '');
    hud.setAttribute('role', 'application');
    hud.innerHTML = this._template();
    this.el = hud;
    this.root.appendChild(hud);

    const q = (sel) => hud.querySelector(sel);
    this.ui = {
      funds: q('.js-funds'), population: q('.js-pop'), jobs: q('.js-jobs'),
      happiness: q('.js-happy'), power: q('.js-power'), water: q('.js-water'),
      date: q('.js-date'), speed: q('.js-speed'), mute: q('.js-mute'),
      toolbar: q('.js-toolbar'),
      info: q('.hud-info'), infoBody: q('.js-info-body'),
      budget: q('.js-budget'), notes: q('.js-notes'), toasts: q('.js-toasts'),
    };

    this._buildToolbar();
    this._buildSpeed();
    this.ui.mute.addEventListener('mousedown', (e) => e.preventDefault());
    this.ui.mute.addEventListener('click', () => this._toggleMute());
    this._bindKeys();

    this.bus.on('alert', (a) => this.notify(a?.text ?? String(a), a?.level || 'info'));
    this.bus.on('month', (p) => this._onMonth(p));
    this.bus.on('tool', ({ tool }) => this.setActiveTool(tool));

    this.cache.clear();
    this._renderBudget();
    this._renderInfo(true);
    this.update();
    return hud;
  }

  destroy() {
    for (const off of this._offs) off?.();
    this._offs = [];
    clearTimeout(this._toastTimer);
    this.el?.remove();
    this.el = null;
  }

  _template() {
    return `
      <header class="hud-top">
        <div class="hud-brand"><span class="hud-logo">⬡</span><span class="hud-city">Hexapolis</span></div>
        <div class="hud-stats">
          <div class="hud-stat" title="City treasury"><span class="hud-k">Funds</span><span class="hud-v js-funds">—</span></div>
          <div class="hud-stat" title="Residents"><span class="hud-k">Population</span><span class="hud-v js-pop">—</span></div>
          <div class="hud-stat" title="Jobs filled"><span class="hud-k">Jobs</span><span class="hud-v js-jobs">—</span></div>
          <div class="hud-stat" title="Average happiness"><span class="hud-k">Happiness</span><span class="hud-v js-happy">—</span></div>
          <div class="hud-stat" title="Power demand / supply (MW)"><span class="hud-k">Power</span><span class="hud-v js-power">—</span></div>
          <div class="hud-stat" title="Water demand / supply"><span class="hud-k">Water</span><span class="hud-v js-water">—</span></div>
        </div>
        <div class="hud-clock">
          <span class="hud-date js-date">—</span>
          <div class="hud-speed js-speed" role="group" aria-label="Game speed"></div>
          <button class="hud-btn hud-mute js-mute" type="button" title="Mute audio (M)" aria-pressed="false">🔇</button>
        </div>
      </header>
      <nav class="hud-toolbar js-toolbar" aria-label="Build tools"></nav>
      <aside class="hud-right">
        <section class="hud-panel hud-budget">
          <h3>Last month</h3>
          <div class="js-budget"></div>
        </section>
        <section class="hud-panel hud-notes">
          <h3>Notifications</h3>
          <ul class="js-notes"></ul>
        </section>
      </aside>
      <section class="hud-panel hud-info">
        <h3>Tile info</h3>
        <div class="js-info-body"></div>
      </section>
      <div class="hud-toasts js-toasts" aria-live="polite"></div>`;
  }

  _buildToolbar() {
    const frag = document.createDocumentFragment();
    for (const g of toolGroups()) {
      const group = document.createElement('div');
      group.className = 'hud-tgroup';
      group.dataset.group = g.id;
      const label = document.createElement('div');
      label.className = 'hud-tgroup-label';
      label.textContent = g.label;
      group.appendChild(label);
      const row = document.createElement('div');
      row.className = 'hud-trow';
      for (const t of g.tools) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'hud-tool';
        b.dataset.tool = t.id;
        b.innerHTML = `<span class="hud-tool-icon" aria-hidden="true"></span><span class="hud-tool-label"></span><span class="hud-tool-key" aria-hidden="true"></span>`;
        b.querySelector('.hud-tool-icon').textContent = t.icon;
        b.querySelector('.hud-tool-label').textContent = t.label;
        if (t.key) b.querySelector('.hud-tool-key').textContent = t.key;
        else b.querySelector('.hud-tool-key').remove();
        b.title = `${t.label} — ${formatMoney(t.cost)}${t.kind === 'rect' || t.kind === 'line' ? ' per tile' : ''}${t.key ? ` [${t.key}]` : ''}`;
        b.setAttribute('aria-label', t.label);
        b.setAttribute('aria-pressed', 'false');
        // Keep mouse focus off the button so the scene's number-key shortcuts
        // keep working right after a click (keyboard focus via Tab is unaffected).
        b.addEventListener('mousedown', (e) => e.preventDefault());
        b.addEventListener('click', () => this.selectTool(t.id));
        row.appendChild(b);
      }
      group.appendChild(row);
      frag.appendChild(group);
    }
    this.ui.toolbar.appendChild(frag);
  }

  _buildSpeed() {
    for (const s of SPEEDS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hud-btn hud-speed-btn';
      b.dataset.speed = String(s.n);
      b.textContent = s.label;
      b.title = s.title;
      b.setAttribute('aria-label', s.title);
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => this._setSpeed(s.n));
      this.ui.speed.appendChild(b);
    }
  }

  // ---------- public API ----------

  // Reflect a tool change (called by the 'tool' bus event). Does not emit.
  setActiveTool(toolId) {
    this.activeTool = toolId || null;
    if (!this.el) return;
    for (const b of this.el.querySelectorAll('.hud-tool')) {
      const on = b.dataset.tool === this.activeTool;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  // User clicked a toolbar button: highlight and tell the scene.
  selectTool(toolId) {
    this.setActiveTool(toolId);
    this.bus.emit('tool', { tool: toolId });
  }

  toast(text, level = 'info') {
    if (!this.el) return;
    const box = this.ui.toasts;
    while (box.children.length >= 3) box.firstElementChild.remove();
    const t = document.createElement('div');
    t.className = 'hud-toast' + (level && level !== 'info' ? ' is-' + level : '');
    t.textContent = text;
    box.appendChild(t);
    setTimeout(() => t.classList.add('is-shown'), 15);
    setTimeout(() => this._dismiss(t), this.toastMs);
  }

  // Add a notification (level: info | warn | bad). Auto-fades.
  notify(text, level = 'info', ttl = 9000) {
    if (text == null || text === '') return;
    const note = { text: String(text), level: level === 'warn' || level === 'bad' ? level : 'info' };
    this.notes.push(note);
    while (this.notes.length > this.maxNotes) this.notes.shift();
    this._renderNotes();
    // Fade this note out after its lifetime so the list drains itself.
    setTimeout(() => {
      const i = this.notes.indexOf(note);
      if (i >= 0) {
        this.notes.splice(i, 1);
        this._renderNotes();
      }
    }, ttl);
  }

  update() {
    if (!this.el || !this.game) return;
    const s = readStats(this.game.city);
    this._set('funds', s.funds, () => { this.ui.funds.textContent = formatMoney(s.funds); });
    this.ui.funds.classList.toggle('is-bad', s.funds < 0);
    this._set('pop', s.population, () => { this.ui.population.textContent = fmtInt(s.population); });
    this._set('jobs', s.jobs, () => { this.ui.jobs.textContent = fmtInt(s.jobs); });
    this._set('happy', s.happiness, () => { this.ui.happiness.textContent = formatPercent(s.happiness); });
    this._set('power', [s.powerDemand, s.powerSupply].join('/'), () => { this.ui.power.textContent = formatSupply(s.powerDemand, s.powerSupply) + ' MW'; });
    this._set('water', [s.waterDemand, s.waterSupply].join('/'), () => { this.ui.water.textContent = formatSupply(s.waterDemand, s.waterSupply); });
    this._set('date', formatDate(s.month, s.year), () => { this.ui.date.textContent = formatDate(s.month, s.year); });
    const speed = this.game.speed | 0;
    if (this.cache.get('speed') !== speed) {
      this.cache.set('speed', speed);
      for (const b of this.ui.speed.children) {
        const on = Number(b.dataset.speed) === speed;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
    // Power/water shortage tinting.
    this._shortage('power', s.powerDemand, s.powerSupply);
    this._shortage('water', s.waterDemand, s.waterSupply);
    this._syncMute();
    this._renderInfo();
  }

  // ---------- internals ----------

  _set(key, value, write) {
    if (this.cache.get(key) === value) return false;
    this.cache.set(key, value);
    write();
    return true;
  }

  _shortage(kind, demand, supply) {
    const bad = demand > supply && demand > 0;
    const key = kind + 'Bad';
    if (this.cache.get(key) !== bad) {
      this.cache.set(key, bad);
      this.ui[kind].classList.toggle('is-bad', bad);
    }
  }

  _setSpeed(n) {
    if (typeof this.game.setSpeed === 'function') this.game.setSpeed(n);
    else this.game.speed = n;
    this.cache.delete('speed');
    this.update();
  }

  _audio() {
    return this.game?.audio || (typeof window !== 'undefined' && window.citysim?.audio) || null;
  }

  // Reflects the audio engine's mute state on the button (DOM write on change only).
  _syncMute() {
    const audio = this._audio();
    if (!audio || typeof audio.muted !== 'boolean') return;
    if (this.cache.get('muted') === audio.muted) return;
    this._showMute(audio.muted);
  }

  _showMute(muted) {
    this.cache.set('muted', muted);
    this.ui.mute.classList.toggle('is-active', muted);
    this.ui.mute.setAttribute('aria-pressed', muted ? 'true' : 'false');
    this.ui.mute.title = muted ? 'Unmute audio (M)' : 'Mute audio (M)';
    this.ui.mute.textContent = muted ? '🔈' : '🔇';
  }

  _toggleMute() {
    const audio = this._audio();
    let muted;
    if (audio && typeof audio.toggleMute === 'function') muted = !!audio.toggleMute();
    else if (audio) muted = audio.muted = !audio.muted;
    else muted = this.cache.get('muted') !== true; // no engine yet: remember locally
    this._showMute(muted);
    this.toast(muted ? 'Audio muted' : 'Audio on', 'info');
  }

  _onMonth(p) {
    const r = readReport(p?.report);
    this.monthly = { month: p?.month, year: p?.year, ...r };
    this._renderBudget();
  }

  _renderBudget() {
    const box = this.ui.budget;
    if (!box) return;
    const m = this.monthly;
    const row = (k, v, cls) => `<div class="hud-budget-row"><span>${k}</span><b class="${cls || ''}">${v}</b></div>`;
    box.innerHTML = m
      ? row('Income', formatMoney(m.income, { sign: true }), 'is-good') +
        row('Expenses', formatMoney(-m.expenses), 'is-bad') +
        row('Net', formatMoney(m.net, { sign: true }), m.net < 0 ? 'is-bad' : 'is-good') +
        `<div class="hud-budget-date">${formatDate(m.month, m.year)}</div>`
      : '<div class="hud-empty">First monthly report arrives after 30 days.</div>';
  }

  _renderNotes() {
    const list = this.ui.notes;
    if (!list) return;
    list.innerHTML = '';
    for (const n of this.notes.slice(-this.maxNotes)) {
      const li = document.createElement('li');
      li.className = 'hud-note is-' + n.level;
      li.textContent = n.text;
      list.appendChild(li);
    }
  }

  _renderInfo(force = false) {
    const body = this.ui.infoBody;
    if (!body) return;
    const scene = typeof window !== 'undefined' ? window.citysim?.scene : null;
    const sel = scene?.selected;
    const panel = this.ui.info;
    // Cheap polling: the panel is rebuilt at most every 150 ms, immediately
    // when the selection itself changes.
    const selKey = sel ? sel.x + ',' + sel.y : 'none';
    if (!force && selKey === this._selKey && performance.now() - this._selTime < 150) return;
    this._selKey = selKey;
    this._selTime = performance.now();
    if (!sel) {
      if (force || this.cache.get('sel') !== 'none') {
        this.cache.set('sel', 'none');
        panel.classList.remove('has-selection');
        body.innerHTML = '<p class="hud-hint">Pick a tool on the left, then drag to zone or build roads. Click a tile with Inspect to see its details.</p>';
      }
      return;
    }
    const d = describeTile(this.game.city, sel);
    if (!d) return;
    const key = JSON.stringify([d.x, d.y, d.terrain, d.zone, d.road, d.water, d.building?.id, d.building?.type, d.powered, d.watered]);
    if (!force && key === this.cache.get('sel')) return;
    this.cache.set('sel', key);
    panel.classList.add('has-selection');
    const rows = [];
    rows.push(`<div class="hud-info-row"><span>Tile</span><b>${d.x}, ${d.y}</b></div>`);
    rows.push(`<div class="hud-info-row"><span>Terrain</span><b>${terrainLabel(d.terrain)}</b></div>`);
    rows.push(`<div class="hud-info-row"><span>Zone</span><b>${zoneLabel(d.zone)}</b></div>`);
    rows.push(`<div class="hud-info-row"><span>Road</span><b>${d.road ? 'Yes' : 'No'}</b></div>`);
    if (d.building) {
      rows.push(`<div class="hud-info-head">${d.name}${d.density > 1 ? ` <small>level ${d.density}</small>` : ''}</div>`);
      if (d.population) rows.push(`<div class="hud-info-row"><span>Residents</span><b>${fmtInt(d.population)}</b></div>`);
      if (d.jobs) rows.push(`<div class="hud-info-row"><span>Jobs</span><b>${fmtInt(d.jobs)}</b></div>`);
      if (d.power) rows.push(`<div class="hud-info-row"><span>Power</span><b>${d.power > 0 ? '+' : ''}${fmtInt(d.power)} MW</b></div>`);
      rows.push(`<div class="hud-info-row"><span>Power line</span><b class="${d.powered ? 'is-good' : 'is-bad'}">${d.powered ? 'Connected' : 'No power'}</b></div>`);
      if (d.water || d.building) rows.push(`<div class="hud-info-row"><span>Water</span><b class="${d.watered ? 'is-good' : 'is-bad'}">${d.watered ? 'Supplied' : 'No water'}</b></div>`);
      rows.push(`<div class="hud-info-row"><span>Upkeep</span><b>${formatMoney(d.upkeep)} / mo</b></div>`);
    }
    rows.push(`<button class="hud-btn hud-danger js-demolish" type="button">Demolish</button>`);
    body.innerHTML = rows.join('');
    const demolish = body.querySelector('.js-demolish');
    demolish.addEventListener('mousedown', (e) => e.preventDefault());
    demolish.addEventListener('click', () => {
      const applied = this.game.bulldozeRect(d.x, d.y, 1, 1);
      if (applied) this.toast(`Demolished tile ${d.x}, ${d.y}`, 'info');
      else this.toast('Nothing to demolish here', 'warn');
    });
  }

  _bindKeys() {
    // Keyboard: the scene owns tool shortcuts (number keys). The HUD only
    // handles Space (pause) and M (mute) for the buttons it draws, and it
    // backs off if another handler already claimed the key
    // (e.defaultPrevented or an e.__claimed marker set by the scene).
    this._keyHandler = (e) => {
      if (e.defaultPrevented || e.__claimed) return;
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      if (k === ' ') {
        if (e.target && e.target.tagName === 'BUTTON') return; // native button activation
        e.preventDefault();
        e.__claimed = true;
        this._togglePause();
      } else if (k === 'm' || k === 'M') {
        e.__claimed = true;
        this._toggleMute();
      }
    };
    window.addEventListener('keydown', this._keyHandler);
    this._offs.push(() => window.removeEventListener('keydown', this._keyHandler));
  }

  _togglePause() {
    const s = this.game.speed | 0;
    this._setSpeed(s === 0 ? (this.cache.get('lastSpeed') || 1) : 0);
    if (s !== 0) this.cache.set('lastSpeed', s);
  }

  _dismiss(t) {
    if (!t.isConnected) return;
    t.classList.remove('is-shown');
    setTimeout(() => t.remove(), 350);
  }
}

Hud._id = 0;

