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

import {
  TOOLS, ZONE, TILE, MAP_W, MAP_H, BUILDINGS, ERAS, LANDMARKS, UNLOCKS, BRIDGE_COST,
  LOAN_PRINCIPAL, LOAN_TOTAL, LOAN_PAYMENT, LOAN_MONTHS, LOAN_THRESHOLD, managerSpec, MANAGER_IDS,
} from '../sim/core.js';
import * as cityMod from '../sim/city.js';
import { OVERLAYS, OVERLAY_COLORS } from '../render/scene.js';
import {
  ManagersPanel, loadPortraits, portraitCanvas,
  managerMood, managerButtonTitle, managerRowLabel, managerNoteText, dropOldManagerNotes, managerOf,
} from './managers-panel.js';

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
  { id: 'edit', label: 'Tools', match: (t) => !t.zone && !t.building && t.kind !== 'line' }, // inspect, bulldoze
  { id: 'zone', label: 'Zones', match: (t) => t.zone !== undefined },
  { id: 'transport', label: 'Transport', match: (t) => t.id === 'road' || t.id === 'pipe' },
  { id: 'power', label: 'Power & water', match: (t) => t.building && ['power', 'water'].includes(BUILDINGS[t.building].kind) },
  { id: 'services', label: 'Services', match: (t) => t.building && BUILDINGS[t.building].kind === 'service' },
  { id: 'landmarks', label: 'Landmarks', match: (t) => t.building && BUILDINGS[t.building].kind === 'landmark' },
  { id: 'waterfront', label: 'Waterfront', match: (t) => t.building && BUILDINGS[t.building].shore !== undefined },
  { id: 'parks', label: 'Parks', match: () => true },
];

export function groupOfTool(tool) {
  return TOOL_GROUPS.find((g) => g.match(tool))?.id || 'edit';
}

// TOOLS plus the group id and the shortcut shown on the button. The key
// comes from the catalog (core.js, `key` on each tool), so it does not shift
// when a tool is added. (The scene owns the keyboard; the HUD only shows it.)
export function keyForIndex(i) {
  return TOOLS[i]?.key ?? null;
}
export const HUD_TOOLS = Object.freeze(TOOLS.map((t) => Object.freeze({
  ...t, group: groupOfTool(t), key: t.key ?? null,
})));

export function keyForTool(toolId) {
  return HUD_TOOLS.find((t) => t.id === toolId)?.key ?? null;
}

// The label a tool button shows on the phone: the 56 px icon buttons have
// room for one short word under the icon. Known long names get a shorter
// one; the others keep their label.
export const PHONE_LABELS = Object.freeze({
  pipe: 'Pipe',
  'zone-residential': 'Homes',
  'zone-commercial': 'Shops',
  'zone-industrial': 'Industry',
  'place-wind': 'Wind',
  'place-watertower': 'Tower',
  'place-fire': 'Fire',
  'place-paintedladies': 'Ladies',
  'place-palace': 'Palace',
  'place-salesforce': 'Salesforce',
});
export function phoneLabel(tool) {
  const id = typeof tool === 'string' ? tool : tool?.id;
  return PHONE_LABELS[id] || (typeof tool === 'object' && tool ? tool.label : id) || '';
}

export function toolGroups() {
  return TOOL_GROUPS.map((g) => ({ ...g, tools: HUD_TOOLS.filter((t) => t.group === g.id) })).filter((g) => g.tools.length);
}

// ---------- data views (map overlays) ----------

// Short label and one-line legend text per data view. `name` matches the
// scene's overlay names (OVERLAYS); the colour comes from OVERLAY_COLORS.
export const DATA_VIEWS = Object.freeze(OVERLAYS.map((name) => Object.freeze({
  name,
  label: ({ none: 'None', power: 'Power', water: 'Water', landvalue: 'Land value', pollution: 'Pollution', fire: 'Fire', police: 'Police', traffic: 'Traffic' })[name] || name,
  color: OVERLAY_COLORS[name] || OVERLAY_COLORS.none,
  text: ({
    none: 'The plain map: zones, roads and buildings.',
    power: 'Yellow tiles are inside a power plant\'s reach. Buildings outside it get no power.',
    water: 'Blue tiles are reached by powered water towers.',
    landvalue: 'Green is valuable: parks, services and waterfront raise it, pollution lowers it.',
    pollution: 'Red comes from industry and coal plants; it lowers nearby land value.',
    fire: 'Covered by fire stations within their radius.',
    police: 'Covered by police stations within their radius.',
    traffic: 'Roads busier with cars show more red.',
  })[name] || '',
})));

// Lookup for the legend: the view entry for an overlay name (null if unknown).
export function viewForOverlay(name) {
  return DATA_VIEWS.find((v) => v.name === name) || null;
}

// The view buttons: every overlay, None first (it resets the map).
export function dataViews() {
  return DATA_VIEWS;
}

// The active data view follows the scene. If the scene has no overlay
// support (older scene) the switcher still shows None as active.
export function activeViewName(scene) {
  const name = scene && scene.overlay;
  return viewForOverlay(name) ? name : 'none';
}

// ---------- first-run hints ----------

export const COACH_KEY = 'hexapolis.coach.dismissed';

// The coach shows until the first resident moves in (or the player dismisses it).
export function shouldShowCoach({ population, dismissed }) {
  return !(Number(population) > 0) && !dismissed;
}

export const COACH_STEPS = Object.freeze([
  { keys: [keyForTool('road')], text: 'Drag roads ({keys}) out from the village centre.' },
  { keys: [keyForTool('zone-residential'), keyForTool('zone-commercial'), keyForTool('zone-industrial')], text: 'Zone homes, shops and industry ({keys}) next to roads.' },
  { keys: [keyForTool('place-wind')], text: 'Add power (Wind Turbine, {keys}) and a water tower with pipes near the new zones.' },
]);

// "3" or "4–6" (a run of consecutive digits) for a hint step; letter keys
// print uppercase ("R, C, I") so they read as keyboard keys.
export function formatKeyRange(keys) {
  const ks = (keys || []).filter(Boolean).map((k) => (/[a-z]/.test(k) ? k.toUpperCase() : k));
  if (!ks.length) return '';
  const nums = ks.map((k) => (k === '0' ? 10 : Number(k)));
  if (nums.length > 1 && nums.every((n, i) => i === 0 || n === nums[i - 1] + 1)) return `${ks[0]}–${ks[ks.length - 1]}`;
  return ks.join(', ');
}

// Fills the "{keys}" placeholder of a coach step with "key 3" / "keys 4–6"
// (an empty string when the tools carry no shortcut, so the surrounding
// punctuation is tidied up: "Drag roads ()" -> "Drag roads").
export function coachStepText(step) {
  const keys = (step?.keys || []).filter(Boolean);
  const range = formatKeyRange(keys);
  const hint = range ? (keys.length > 1 ? `keys ${range}` : `key ${range}`) : '';
  return String(step?.text || '')
    .replace('{keys}', hint)
    .replace(/\(\s*\)/g, '')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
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

// Text for safe interpolation into innerHTML (labels from data, not markup).
export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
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

// "Jan 1" — the date for the phone's narrow top bar.
export function formatShortDate(month, year) {
  return formatDate(month, year).replace(/^([A-Z][a-z]{2})[a-z]+/, '$1');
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
const WATER_SIDE_LABEL = { n: 'north', e: 'east', s: 'south', w: 'west' };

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
    // A road over water (the deck of a bridge); saves from before bridges have no grid.
    bridge: !!(info.bridge && info.bridge[i]),
    water: !!info.water[i],
    building: b,
    name: cat?.name || b?.type || null,
    // Residents and jobs of the whole building (the catalog value per tile
    // unit times its units), the numbers the city's totals are made of: a
    // 2x2 house shows its 32 residents, not the 8 of one tile.
    jobs: b ? (cat?.jobs || 0) * cityMod.unitsOf(b) : 0,
    population: b ? cityMod.residentsOf(b) : 0,
    power: cat?.power || 0,
    upkeep: cat?.upkeep || 0,
    powered: b ? !!b.powered : null,
    watered: b ? !!b.watered : null,
    density: b ? b.density || cat?.density || 1 : null,
    era: b && Number.isInteger(b.era) ? b.era : 0,
    // The era label comes from the sim (eraLabel), so the panel and the
    // sprites always agree on which era a building is in.
    // Always a label (the first era for bare tiles and records from older
    // saves), so callers can print it without a null check.
    eraLabel: cityMod.eraLabel(b?.era),
    // Waterfront: the building's side toward the water ('n', 'e', 's', 'w')
    // or null. A bare tile is waterfront land when water touches it.
    waterSide: b ? (b.waterSide ?? null) : null,
    waterfront: b ? b.waterSide != null : cityMod.touchesWater(info, cx, cy),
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

// Rows of the budget panel for a monthly report: { label, amount, kind }
// where kind is 'good' (money in), 'bad' (money out) or 'total'. Always the
// three summary lines (income, expenses, net); a report that breaks its
// expenses down (buildingUpkeep / roadUpkeep, or a lines[] list) also gets
// those detail rows between income and expenses, indented. The manager's
// salary (`managerSalary`, part of the expenses) gets its own row under
// Expenses, like the loan payment. `manager` is the manager in office (id
// or state) for the row's label.
export function budgetLines(report, manager = null) {
  const r = readReport(report);
  const rows = [
    { label: 'Income', amount: r.income, kind: 'good' },
  ];
  const src = report || {};
  const detail = [];
  const building = src.buildingUpkeep, road = src.roadUpkeep;
  if (Number.isFinite(building) && Number.isFinite(road) && (building || road)) {
    detail.push({ label: 'Buildings', amount: -Math.abs(building), kind: 'bad' });
    detail.push({ label: 'Roads', amount: -Math.abs(road), kind: 'bad' });
  } else if (r.lines) {
    for (const l of r.lines) {
      const amount = Number(l?.amount ?? l?.value ?? l) || 0;
      detail.push({ label: String(l?.label ?? l?.name ?? l?.id ?? 'Item'), amount, kind: amount < 0 ? 'bad' : 'good' });
    }
  }
  rows.push(...detail.map((d) => ({ ...d, detail: true })));
  rows.push({ label: 'Expenses', amount: -r.expenses, kind: 'bad' });
  // A running loan is part of the expenses: its payment gets a row under
  // Expenses that says how many payments are still to come.
  const payment = Number(src.loanPayment) || 0;
  if (payment > 0) rows.push({ label: loanRowLabel(src.loanPaymentsLeft), amount: -Math.abs(payment), kind: 'bad', detail: true, loan: true });
  // The city manager's salary, while one is in office.
  const salary = Number(src.managerSalary) || 0;
  if (salary > 0) {
    const who = src.manager ?? src.managerId ?? manager;
    rows.push({ label: managerRowLabel(who), amount: -Math.abs(salary), kind: 'bad', detail: true, manager: true });
  }
  rows.push({ label: 'Net', amount: r.net, kind: r.net < 0 ? 'bad' : 'good', total: true });
  return rows;
}

// "Loan (18 payments left)": the label of the budget panel's loan row.
export function loanRowLabel(paymentsLeft) {
  const n = Math.trunc(Number(paymentsLeft));
  if (!(n > 0)) return 'Loan';
  return `Loan (${n} payment${n === 1 ? '' : 's'} left)`;
}

// The Loan button of the top bar for a city: `offered` (enabled) when funds
// are below LOAN_THRESHOLD and no loan is running; `running` while one is
// being repaid. `title` explains the button in each state.
export function loanOffer(city, threshold = LOAN_THRESHOLD) {
  const terms = `A loan of ${formatMoney(LOAN_PRINCIPAL)}, repaid ${formatMoney(LOAN_PAYMENT)} a month for ${LOAN_MONTHS} months (${formatMoney(LOAN_TOTAL)} in all).`;
  if (!city) return { offered: false, running: false, funds: 0, left: 0, months: 0, title: `A loan is offered when funds fall below ${formatMoney(threshold)}. ${terms}` };
  const c = city;
  const funds = Number(c.funds) || 0;
  const loan = c.loan;
  const running = !!(loan && loan.left > 0 && loan.months > 0);
  if (running) {
    return {
      offered: false, running: true, funds, left: loan.left, months: loan.months,
      title: `The city is repaying its loan: ${formatMoney(loan.left)} left, ${loan.months} payments of ${formatMoney(LOAN_PAYMENT)} to go. A new loan can be taken once this one is paid off.`,
    };
  }
  return {
    offered: funds < threshold, running: false, funds, left: 0, months: 0,
    title: funds < threshold
      ? `Take a loan. ${terms}`
      : `A loan is offered when funds fall below ${formatMoney(threshold)}. ${terms}`,
  };
}

// CSS class for a budget row.
export function budgetRowClass(row) {
  return row?.kind === 'bad' ? 'is-bad' : row?.kind === 'good' ? 'is-good' : '';
}

// Rows of the Problems panel for a city: { id, text, count } from the sim's
// cityProblems (at most four), or an empty list when the city has nothing to
// report and the panel hides. A pure reader, so the DOM code and the tests
// share it.
export function problemRows(city) {
  if (!city || typeof cityMod.cityProblems !== 'function') return [];
  return cityMod.cityProblems(city).map((p) => ({ id: p.id, text: String(p.text), count: Math.max(0, Math.trunc(Number(p.count) || 0)) }));
}

// The text of one problem row: the sim's sentence, plus the count where it
// says something ("Not enough jobs: zone shops or industry. (24 missing)").
export function problemText(row) {
  if (!row) return '';
  const base = String(row.text || '').trim();
  if (!row.count) return base;
  const words = { jobs: ['missing', 'missing'], power: ['lot', 'lots'], water: ['lot', 'lots'], abandoned: ['building', 'buildings'], loan: ['payment left', 'payments left'] }[row.id];
  return words ? `${base} (${row.count} ${row.count === 1 ? words[0] : words[1]})` : base;
}

import {
  DEFAULT_SETTINGS, SETTINGS_META, loadSettings, saveSettings,
} from './settings.js';

// ---------- phone layout ----------

// Below this width (or on any coarse pointer, a phone or tablet) the HUD
// switches to its phone layout: one compact top bar, the tools in a sheet
// at the bottom, the panels as sheets. The CSS media query uses the same
// number (styles/main.css, PHONE_BREAKPOINT); the tests pin both.
export const PHONE_BREAKPOINT = 760;

// True when the HUD should use the phone layout for a viewport: narrow
// windows (a phone in portrait, small windows up to the breakpoint), and
// short landscape screens up to a small tablet's width. A wide screen with
// a coarse pointer (a tablet in landscape, a touch laptop) and a short but
// wide desktop window keep the desktop layout, which has room there.
// Pure, so it is tested without a browser.
export function phoneLayout(width, height, coarse = false) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w <= 0 || h <= 0) return false;
  if (w <= PHONE_BREAKPOINT) return true;
  // A phone or a small tablet in landscape: as wide as a small desktop
  // window but only about 400 px tall, too little for the desktop HUD's
  // toolbar and coach card.
  return h <= 500 && w <= 1000;
}

// The sheets a phone can open over the tool sheet. 'stats' is the small
// dropdown under the top bar; the others are bottom sheets. Only one is
// open at a time. 'managers' (the hiring panel, src/ui/managers-panel.js)
// is the same sheet on the desktop, as a panel under its top-bar button.
export const PHONE_SHEETS = Object.freeze(['stats', 'city', 'info', 'managers']);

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
    this.settings = loadSettings(); // player settings, persisted in localStorage
    this.maxNotes = 4;
    this.toastMs = 3200;
    this._offs = [];
  }

  // ---------- mounting ----------

  // Switch to another game (new game / load): forget the selection.
  setGame(game) {
    this.game = game;
    this.selected = null;
    this.cache.delete('problems');
    this.cache.delete('managers');
    this.managers.game = game;
    this.managers.render(true);
    this.update();
  }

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
      funds: q('.js-funds'), loan: q('.js-loan'), population: q('.js-pop'), jobs: q('.js-jobs'),
      happiness: q('.js-happy'), power: q('.js-power'), water: q('.js-water'),
      date: q('.js-date'), speed: q('.js-speed'),
      toolbar: q('.js-toolbar'),
      info: q('#hud-sheet-info'), infoBody: q('.js-info-body'),
      budget: q('.js-budget'), notes: q('.js-notes'), toasts: q('.js-toasts'),
      problems: q('.js-problems'), problemsList: q('.js-problems-list'),
      views: q('.js-views'), legend: q('.js-legend'), coach: q('.js-coach'),
      coachSteps: q('.js-coach-steps'), coachOk: q('.js-coach-ok'),
      gear: q('.js-gear'), settings: q('.js-settings'), settingsBody: q('.js-settings-body'),
      settingsReset: q('.js-settings-reset'), settingsClose: q('.js-settings-close'),
      // Phone layout: the sheets and their buttons (see openSheet).
      sheets: { stats: q('#hud-sheet-stats'), city: q('#hud-sheet-city'), info: q('#hud-sheet-info'), managers: q('#hud-sheet-managers') },
      sheetBtns: { stats: q('.js-sheet-stats'), city: q('.js-sheet-city'), info: q('.js-sheet-info') },
      backdrop: q('.js-backdrop'), sheetClose: [...hud.querySelectorAll('.js-sheet-close')],
      stats: q('.hud-stats'),
      // The Managers button (the desktop copy in the bar, the phone's in the
      // stats sheet) and the hiring panel (src/ui/managers-panel.js).
      managersBtns: [q('.js-managers-desktop'), q('.js-managers-phone')].filter(Boolean),
      // The faces of the button: four per button (the four managers, in a
      // 2 x 2 grid), the one in office lit and the others dimmed.
      managersFaces: [...this.el.querySelectorAll('.js-managers-desktop .hud-manager-face'), ...this.el.querySelectorAll('.js-managers-phone .hud-manager-face')],
    };
    this.sheet = null; // the open phone sheet (null when none)
    this.managers = new ManagersPanel(hud, this.game, this.bus, { onClose: () => this.closeSheet('managers') });
    this.managers.mount();

    this._buildToolbar();
    this._buildSpeed();
    this._buildSettings();
    this._buildLoan();
    this._buildManagers();
    this.applySettings();
    this._buildViews();
    this._buildCoach();
    this._bindSheets();
    this._bindKeys();
    this._syncPhone(true);
    window.addEventListener('resize', this._onResize);
    this._offs.push(() => window.removeEventListener('resize', this._onResize));

    this.bus.on('alert', (a) => this.notify(a?.text ?? String(a), a?.level || 'info'));
    this.bus.on('toast', (t) => this.toast(String(t?.text ?? t ?? ''), t?.level || 'info'));
    this.bus.on('unlocked', (u) => {
      const name = BUILDINGS[u?.type]?.name || u?.type || 'Landmark';
      this.notify(`${name} is now available in the Landmarks group.`, 'info');
    });
    this.bus.on('month', (p) => this._onMonth(p));
    this.bus.on('manager', (p) => this._onManager(p));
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
          <button class="hud-btn hud-loan js-loan" type="button" disabled>Loan</button>
          <div class="hud-stat" title="Residents"><span class="hud-k">Population</span><span class="hud-v js-pop">—</span></div>
        </div>
        <div class="hud-statsheet js-sheet" id="hud-sheet-stats" data-sheet="stats" role="dialog" aria-label="City statistics" hidden>
          <div class="hud-stat" title="Jobs filled"><span class="hud-k">Jobs</span><span class="hud-v js-jobs">—</span></div>
          <div class="hud-stat" title="Average happiness"><span class="hud-k">Happiness</span><span class="hud-v js-happy">—</span></div>
          <div class="hud-stat" title="Power demand / supply (MW)"><span class="hud-k">Power</span><span class="hud-v js-power">—</span></div>
          <div class="hud-stat" title="Water demand / supply"><span class="hud-k">Water</span><span class="hud-v js-water">—</span></div>
          <button class="hud-btn hud-manager-btn hud-manager-btn-phone js-managers-phone" type="button" title="Appoint a city manager" aria-label="Appoint a city manager" aria-haspopup="dialog" aria-expanded="false" aria-controls="hud-sheet-managers"><span class="hud-manager-face" data-manager="moolah" aria-hidden="true"></span><span class="hud-manager-face" data-manager="blossom" aria-hidden="true"></span><span class="hud-manager-face" data-manager="boris" aria-hidden="true"></span><span class="hud-manager-face" data-manager="prepper" aria-hidden="true"></span></button>
          <p class="hud-statsheet-note">A loan is offered when funds run low.</p>
        </div>
        <div class="hud-clock">
          <button class="hud-btn hud-manager-btn js-managers-desktop" type="button" title="Appoint a city manager" aria-label="Appoint a city manager" aria-haspopup="dialog" aria-expanded="false" aria-controls="hud-sheet-managers"><span class="hud-manager-face" data-manager="moolah" aria-hidden="true"></span><span class="hud-manager-face" data-manager="blossom" aria-hidden="true"></span><span class="hud-manager-face" data-manager="boris" aria-hidden="true"></span><span class="hud-manager-face" data-manager="prepper" aria-hidden="true"></span></button>
          <span class="hud-date js-date"><span class="hud-date-long">—</span><span class="hud-date-short" aria-hidden="true">—</span></span>
          <div class="hud-speed js-speed" role="group" aria-label="Game speed"></div>
          <button class="hud-btn hud-phone-btn js-sheet-stats" type="button" title="Jobs, happiness, power and water" aria-haspopup="dialog" aria-expanded="false" aria-controls="hud-sheet-stats">▾</button>
          <button class="hud-btn hud-gear js-gear" type="button" title="Settings" aria-haspopup="dialog" aria-expanded="false">⚙️</button>
          <a class="hud-btn hud-github" href="https://github.com/huksley/hexapolis" target="_blank" rel="noopener noreferrer" aria-label="Hexapolis on GitHub" title="Hexapolis on GitHub"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg></a>
        </div>
      </header>
      <div class="hud-quick" role="group" aria-label="City and tile info">
        <button class="hud-btn hud-phone-btn js-sheet-city" type="button" title="Problems, last month and notifications" aria-haspopup="dialog" aria-expanded="false" aria-controls="hud-sheet-city">City</button>
        <button class="hud-btn hud-phone-btn js-sheet-info" type="button" title="Tile info" aria-haspopup="dialog" aria-expanded="false" aria-controls="hud-sheet-info">Info</button>
      </div>
      <div class="hud-backdrop js-backdrop" hidden></div>
      <div class="hud-bottombar">
        <section class="hud-legend js-legend" hidden aria-live="polite"></section>
        <nav class="hud-toolbar js-toolbar" aria-label="Build tools"></nav>
        <div class="hud-views js-views" role="group" aria-label="Data views"></div>
      </div>
      <section class="hud-sheet js-sheet" id="hud-sheet-city" data-sheet="city" role="dialog" aria-label="City: problems, last month, notifications" hidden>
        <header class="hud-sheet-head"><h3>City</h3><button class="hud-btn hud-sheet-close js-sheet-close" type="button" title="Close" aria-label="Close the city sheet">✕</button></header>
        <div class="hud-sheet-body">
          <section class="hud-panel hud-problems js-problems" hidden aria-label="Problems">
            <h3>Problems</h3>
            <ul class="js-problems-list"></ul>
          </section>
          <section class="hud-panel hud-budget">
            <h3>Last month</h3>
            <div class="js-budget"></div>
          </section>
          <section class="hud-panel hud-notes">
            <h3>Notifications</h3>
            <ul class="js-notes"></ul>
          </section>
        </div>
      </section>
      <section class="hud-sheet js-sheet hud-info" id="hud-sheet-info" data-sheet="info" role="dialog" aria-label="Tile info">
        <header class="hud-sheet-head"><h3>Tile info</h3><button class="hud-btn hud-sheet-close js-sheet-close" type="button" title="Close" aria-label="Close the tile info">✕</button></header>
        <div class="js-info-body"></div>
      </section>
      <section class="hud-sheet js-sheet hud-managers" id="hud-sheet-managers" data-sheet="managers" role="dialog" aria-label="City manager" hidden>
        <header class="hud-sheet-head"><h3>City manager</h3><button class="hud-btn hud-sheet-close js-sheet-close" type="button" title="Close" aria-label="Close the city manager panel">✕</button></header>
        <div class="hud-sheet-body hud-managers-body">
          <section class="hud-manager-office js-manager-office" aria-label="In office" hidden></section>
          <ul class="hud-manager-list js-manager-list" aria-label="City managers"></ul>
        </div>
      </section>
      <section class="hud-settings js-settings" role="dialog" aria-label="Settings" hidden>
        <h3>
          <span>Settings</span>
          <button class="hud-btn js-settings-close" type="button" title="Close (Esc)" aria-label="Close settings">✕</button>
        </h3>
        <div class="js-settings-body"></div>
        <button class="hud-btn hud-btn-ghost js-settings-reset" type="button">Reset to defaults</button>
      </section>
      <section class="hud-coach js-coach" hidden aria-label="Getting started">
        <h3>Welcome, mayor — three steps to your first houses</h3>
        <ol class="js-coach-steps"></ol>
        <button class="hud-btn hud-coach-ok js-coach-ok" type="button">Got it</button>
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
        b.innerHTML = `<span class="hud-tool-icon" aria-hidden="true"></span><span class="hud-tool-label"></span><span class="hud-tool-label hud-tool-label-phone" aria-hidden="true"></span><span class="hud-tool-key" aria-hidden="true"></span>`;
        b.querySelector('.hud-tool-icon').textContent = t.icon;
        b.querySelector('.hud-tool-label:not(.hud-tool-label-phone)').textContent = t.label;
        b.querySelector('.hud-tool-label-phone').textContent = phoneLabel(t);
        if (t.key) b.querySelector('.hud-tool-key').textContent = t.key;
        else b.querySelector('.hud-tool-key').remove();
        // The road tool builds bridges too: dragged straight across water it
        // lays a deck at BRIDGE_COST a tile (see game.buildRoadLine).
        const bridgeNote = t.id === 'road' ? `, a bridge ${formatMoney(BRIDGE_COST)} per water tile (drag straight across the river)` : '';
        b.title = `${t.label} — ${formatMoney(t.cost)}${t.kind === 'rect' || t.kind === 'line' ? ' per tile' : ''}${bridgeNote}${t.key ? ` [${t.key}]` : ''}`;
        b.setAttribute('aria-label', t.label);
        b.setAttribute('aria-pressed', 'false');
        if (BUILDINGS[t.building]?.kind === 'landmark') {
          b.classList.add('hud-tool-landmark');
          b.insertAdjacentHTML('beforeend', '<span class="hud-tool-lock" aria-hidden="true" hidden>🔒</span>');
        }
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
    this._syncLandmarks(true);
  }

  // Lock state of the landmark tools. A locked landmark shows a padlock and
  // its progress in the tooltip; the group only appears once the first
  // landmark is within reach (population >= 150), so the toolbar stays small
  // for a new village.
  _syncLandmarks(force = false) {
    const city = this.game?.city;
    if (!city) return;
    const groups = this.ui.toolbar.querySelectorAll('.hud-tgroup[data-group="landmarks"]');
    const inReach = (city.population || 0) >= 150;
    const key = [inReach, city.population, city.jobs, city.landmarks].join('/');
    if (!force && this.cache.get('landmarks') === key) return;
    this.cache.set('landmarks', key);
    for (const g of groups) g.hidden = !inReach;
    for (const b of this.ui.toolbar.querySelectorAll('.hud-tool-landmark')) {
      const type = TOOLS.find((t) => t.id === b.dataset.tool)?.building;
      if (!type) continue;
      const reason = typeof cityMod.lockedReason === 'function' ? cityMod.lockedReason(city, type) : 'population';
      const lock = b.querySelector('.hud-tool-lock');
      if (lock) lock.hidden = reason === null;
      b.classList.toggle('is-locked', reason !== null);
      const t = TOOLS.find((x) => x.id === b.dataset.tool);
      b.title = reason === null
        ? `${t.label} — ${formatMoney(t.cost)} [${t.key}]`
        : `${t.label} — ${this._lockText(city, type, reason)} [${t.key}]`;
    }
  }

  _lockText(city, type, reason) {
    const u = UNLOCKS[type] || {};
    const have = typeof cityMod.landmarkProgress === 'function' ? cityMod.landmarkProgress(city, type) : null;
    const parts = [];
    if (u.population) parts.push(`unlocks at ${fmtInt(u.population)} residents${have ? ` (you have ${fmtInt(have.population[0])})` : ''}`);
    if (u.jobs) parts.push(`${fmtInt(u.jobs)} jobs${have ? ` (you have ${fmtInt(have.jobs[0])})` : ''}`);
    if (u.landmarks) parts.push(`${u.landmarks} landmark${u.landmarks > 1 ? 's' : ''} built`);
    if (reason === 'built') return 'already built';
    return parts.join(', ') || 'locked';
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
      b.addEventListener('click', () => this._clickSpeed(s.n));
      this.ui.speed.appendChild(b);
    }
  }

  // One small labelled button per data view; the swatch shows its colour.
  _buildViews() {
    const box = this.ui.views;
    if (!box) return;
    for (const v of dataViews()) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hud-view';
      b.dataset.view = v.name;
      b.innerHTML = '<span class="hud-view-swatch" aria-hidden="true"></span><span class="hud-view-label"></span>';
      b.querySelector('.hud-view-swatch').style.background = v.color;
      b.querySelector('.hud-view-label').textContent = v.label;
      b.title = v.name === 'none' ? 'Normal view (Esc)' : `${v.label} view`;
      b.setAttribute('aria-label', b.title);
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => this.selectView(v.name));
      box.appendChild(b);
    }
    this.setView('none');
  }

  _buildCoach() {
    const list = this.ui.coachSteps;
    if (!list) return;
    list.innerHTML = '';
    for (const step of COACH_STEPS) {
      const li = document.createElement('li');
      li.textContent = coachStepText(step);
      list.appendChild(li);
    }
    this.ui.coachOk.addEventListener('mousedown', (e) => e.preventDefault());
    this.ui.coachOk.addEventListener('click', () => this.dismissCoach());
  }

  // The Loan button beside the funds: offered (enabled) when funds run low
  // and no loan is running; a click borrows the money (game.takeLoan), and
  // a refusal comes back as a toast from the game. Mouse focus stays off the
  // button so the scene's shortcuts keep working.
  _buildLoan() {
    const b = this.ui.loan;
    if (!b) return;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      if (typeof this.game?.takeLoan !== 'function') return;
      this.game.takeLoan();
      this._syncLoan(true);
    });
  }

  _syncLoan(force = false) {
    const b = this.ui.loan;
    const stat = this.ui.funds?.closest('.hud-stat');
    if (!b) return;
    const city = this.game?.city;
    const offer = loanOffer(city);
    const key = [offer.offered, offer.running, offer.left, offer.months, offer.funds < 0].join('/');
    if (!force && this.cache.get('loan') === key) return;
    this.cache.set('loan', key);
    b.disabled = !offer.offered;
    // Shown only when it does something: offered (funds low, no loan
    // running) or repaying. A greyed-out "Loan" on a healthy city only
    // looked broken.
    b.hidden = !offer.offered && !offer.running;
    b.classList.toggle('is-offered', offer.offered);
    b.classList.toggle('is-running', offer.running);
    b.title = offer.title;
    b.setAttribute('aria-label', offer.offered ? 'Take a loan' : offer.running ? 'Loan being repaid' : 'Loan (not offered)');
    if (stat) {
      stat.title = offer.running
        ? `City treasury — repaying a loan: ${formatMoney(offer.left)} left, ${offer.months} payments to go`
        : 'City treasury';
    }
  }

  // ---------- city managers (docs/managers-plan.md) ----------

  // The Managers button (one in the bar on the desktop, one in the stats
  // sheet on the phone): the portrait of the manager in office or an empty
  // chair; a click opens the hiring panel. Mouse focus stays off the button
  // so the scene's shortcuts keep working.
  _buildManagers() {
    for (const b of this.ui.managersBtns) {
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => this.toggleSheet('managers'));
    }
    this._syncManagers(true);
  }

  // The button follows the game: the portrait and its mood for the manager
  // in office, the chair while there is none, and a title that names the
  // manager and the salary. Rebuilt only when one of those changes.
  // The desktop panel hangs under the Managers button, its right edge on the
  // button's (the stylesheet has a fallback for the first frame). On the
  // phone the sheet spans the width: no inline position.
  _placeManagersPanel() {
    const panel = this.ui.sheets.managers;
    if (!panel) return;
    const b = this.ui.managersBtns.find((x) => x.classList.contains('js-managers-desktop'));
    if (this.isPhone || !b) {
      panel.style.right = '';
      return;
    }
    const right = Math.max(12, Math.round(window.innerWidth - b.getBoundingClientRect().right));
    panel.style.right = `${right}px`;
  }

  // The button follows the game: the portrait and its mood for the manager
  // in office, the chair while there is none, and a title that names the
  // manager and the salary. Rebuilt only when one of those changes.
  _syncManagers(force = false) {
    const faces = this.ui.managersFaces;
    if (!faces.length) return;
    this._placeManagersPanel();
    const manager = managerOf(this.game);
    const spec = manager ? managerSpec(manager.id) : null;
    const city = this.game?.city;
    const mood = managerMood(city, manager);
    const title = managerButtonTitle(spec);
    const key = [spec?.id || '', mood, this.managers?.portraits ? 1 : 0].join('|');
    if (!force && this.cache.get('managers') === key) return;
    this.cache.set('managers', key);
    for (const b of this.ui.managersBtns) {
      b.title = title;
      b.setAttribute('aria-label', title);
    }
    // The four portraits; the manager in office is drawn in their mood and
    // the others dimmed (a greyscale copy), so the grid reads as "the
    // people" and still shows who is appointed. Without portraits (the
    // module not loaded yet) the discs with initials stand in.
    const ids = MANAGER_IDS;
    const lit = new Map();
    for (const id of ids) {
      const own = spec && spec.id === id;
      const canvas = portraitCanvas(this.managers?.portraits, id, 32, own ? mood : 'ok');
      canvas.className = 'hud-manager-face-canvas';
      if (!own) canvas.classList.add('is-dim');
      lit.set(id, canvas);
    }
    for (const face of faces) {
      const id = face.dataset.manager;
      const canvas = lit.get(id) || lit.get(ids[0]);
      face.replaceChildren(canvas.cloneNode(false));
      face.firstElementChild.getContext('2d').drawImage(canvas, 0, 0);
      face.classList.toggle('is-in-office', !!spec && spec.id === id);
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

  // ---------- phone layout ----------

  // The viewport decides: narrow or coarse-pointer screens get the phone
  // layout (body.is-phone). One switch, so the CSS and the tests agree; a
  // forced class (headless shots, a player's preference) wins over the
  // viewport until it is removed again.
  _onResize = () => {
    this._syncPhone();
  };

  _syncPhone(force = false) {
    if (typeof window === 'undefined' || !document.body) return;
    const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    const on = document.body.classList.contains('is-phone')
      ? true // already forced (a shot script or a test set it): keep it
      : phoneLayout(window.innerWidth, window.innerHeight, coarse);
    if (!force && this._phone === on) return;
    this._phone = on;
    document.body.classList.toggle('is-phone', on);
    if (!on) this.closeSheet();
    // Desktop shows the tile info where it always was (bottom right) and
    // the city panels in the right column; the phone hides them until
    // their sheet opens.
    for (const name of ['city', 'info']) {
      const panel = this.ui.sheets[name];
      if (panel) panel.hidden = on && this.sheet !== name;
    }
    this.el.setAttribute('data-phone', on ? 'true' : 'false');
    this._placeManagersPanel();
  }

  // True while the HUD is in its phone layout.
  get isPhone() {
    return !!this._phone;
  }

  // Open one phone sheet ('stats', 'city', 'info' or 'managers'); any other
  // open sheet closes first. Opening the sheet that is already open closes it.
  openSheet(name) {
    if (!PHONE_SHEETS.includes(name)) return false;
    if (this.sheet === name) return this.closeSheet(), true;
    this.closeSheet();
    const panel = this.ui.sheets[name];
    if (!panel) return false;
    this.sheet = name;
    panel.hidden = false;
    this.ui.sheetBtns[name]?.classList.add('is-active');
    this.ui.sheetBtns[name]?.setAttribute('aria-expanded', 'true');
    if (name === 'managers') {
      for (const b of this.ui.managersBtns) b.setAttribute('aria-expanded', 'true');
      this._placeManagersPanel();
      this.managers.render(true);
    }
    // A dimmed backdrop closes the sheet on tap; the bottom sheets sit
    // over the tool sheet, the stats dropdown covers the City/Info pills.
    this.ui.backdrop.hidden = false;
    if (name !== 'stats') document.body.classList.add('has-sheet');
    else document.body.classList.add('has-stats-sheet');
    return true;
  }

  // Close the open sheet, or a named one only when it is the open one (a
  // panel's own close button must not close a sheet opened after it).
  closeSheet(only = null) {
    const name = this.sheet;
    if (!name || (only && name !== only)) return;
    this.sheet = null;
    const panel = this.ui.sheets[name];
    if (panel) panel.hidden = true;
    this.ui.sheetBtns[name]?.classList.remove('is-active');
    this.ui.sheetBtns[name]?.setAttribute('aria-expanded', 'false');
    if (name === 'managers') {
      for (const b of this.ui.managersBtns) b.setAttribute('aria-expanded', 'false');
    }
    this.ui.backdrop.hidden = true;
    document.body.classList.remove('has-sheet', 'has-stats-sheet');
  }

  toggleSheet(name) {
    return this.sheet === name ? this.closeSheet() : this.openSheet(name);
  }

  _bindSheets() {
    for (const name of PHONE_SHEETS) {
      const b = this.ui.sheetBtns[name];
      if (!b) continue;
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => this.toggleSheet(name));
    }
    // Close buttons and the dimmed backdrop close whichever sheet is open.
    for (const b of this.ui.sheetClose) {
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => this.closeSheet());
    }
    this.ui.backdrop.addEventListener('click', () => this.closeSheet());
  }

  // ---------- data views ----------

  _scene() {
    return this.game?.scene || (typeof window !== 'undefined' && window.citysim?.scene) || null;
  }

  // Reflect the active view on the buttons and the legend (no scene call).
  setView(name) {
    const view = viewForOverlay(name) || viewForOverlay('none');
    this.view = view.name;
    if (!this.el) return;
    for (const b of this.ui.views.querySelectorAll('.hud-view')) {
      const on = b.dataset.view === this.view;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    const box = this.ui.legend;
    if (this.view === 'none') {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.innerHTML = `<h3><span class="hud-view-swatch js-legend-swatch" aria-hidden="true"></span>${view.label}</h3><p>${view.text}</p>`;
    box.querySelector('.js-legend-swatch').style.background = view.color;
  }

  // User clicked a view button: tell the scene (if it supports overlays).
  selectView(name) {
    const view = viewForOverlay(name);
    if (!view) return;
    this.setView(view.name);
    const scene = this._scene();
    if (scene && typeof scene.setOverlay === 'function') scene.setOverlay(view.name);
  }

  // ---------- first-run coach ----------

  _coachDismissed() {
    try { return localStorage.getItem(COACH_KEY) === '1'; } catch { return !!this._coachFlag; }
  }

  dismissCoach() {
    this._coachFlag = true;
    try { localStorage.setItem(COACH_KEY, '1'); } catch { /* storage unavailable: remember for this session */ }
    this._renderCoach();
  }

  _renderCoach() {
    if (!this.el) return;
    const show = shouldShowCoach({ population: this.game?.city?.population, dismissed: this._coachDismissed() });
    if (this.cache.get('coach') === show) return;
    this.cache.set('coach', show);
    this.ui.coach.hidden = !show;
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

  // Add a notification (level: info | warn | bad). Auto-fades after `ttl`
  // ms, unless ttl is 0 (a note that stays until it is dropped by a rule,
  // like a manager's line, which goes with its month). `tags` are kept on
  // the note (manager, month and year) for those rules.
  notify(text, level = 'info', ttl = 9000, tags = null) {
    if (text == null || text === '') return;
    const note = {
      text: String(text),
      level: level === 'warn' || level === 'bad' ? level : 'info',
      ...(tags || {}),
      month: this.game?.city?.month ?? 0,
      year: this.game?.city?.year ?? 1,
    };
    // One manager line a month: a new one replaces the month's earlier one.
    if (note.manager) {
      const i = this.notes.findIndex((n) => n.manager && n.year === note.year && n.month === note.month);
      if (i >= 0) this.notes.splice(i, 1);
    }
    this.notes.push(note);
    while (this.notes.length > this.maxNotes) {
      // Never the manager's line: it is the month's one, and dropping it
      // would leave the month without a manager line.
      const i = this.notes.findIndex((n) => !n.manager);
      this.notes.splice(i >= 0 ? i : 0, 1);
    }
    this._renderNotes();
    if (!ttl) return;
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
    this._set('date', formatDate(s.month, s.year), () => {
      const long = formatDate(s.month, s.year);
      this.ui.date.querySelector('.hud-date-long').textContent = long;
      this.ui.date.querySelector('.hud-date-short').textContent = formatShortDate(s.month, s.year);
      this.ui.date.setAttribute('aria-label', long);
    });
    const speed = this.game.speed | 0;
    if (this.cache.get('speed') !== speed) {
      this.cache.set('speed', speed);
      for (const b of this.ui.speed.children) {
        const on = Number(b.dataset.speed) === speed;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      this._syncSpeedLabel(speed);
    }
    // Power/water shortage tinting.
    this._shortage('power', s.powerDemand, s.powerSupply);
    this._shortage('water', s.waterDemand, s.waterSupply);
    this._syncLoan();
    this._syncManagers();
    if (this.managers?.isOpen) this.managers.render();
    this._renderProblems();
    this._syncView();
    this._syncLandmarks();
    this._renderCoach();
    this._renderInfo();
  }

  // ---------- internals ----------

  _set(key, value, write) {
    if (this.cache.get(key) === value) return false;
    this.cache.set(key, value);
    write();
    return true;
  }

  // The phone shows one speed button; it carries the current speed's label
  // ("1x", "2x", "3x"; "1x" while paused, the speed play resumes at).
  _syncSpeedLabel(speed) {
    const b = this.ui.speed.querySelector('[data-speed="1"]');
    if (!b) return;
    const n = speed >= 1 ? speed : 1;
    const label = SPEEDS[n].label;
    if (b.textContent !== label) b.textContent = label;
    b.title = this.isPhone ? `Speed ${label} — tap for ${SPEEDS[n >= 3 ? 1 : n + 1].label}` : SPEEDS[1].title;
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

  // Clicking the speed button that is already active pauses (and resumes
  // from the pause button); any other button simply selects that speed.
  _clickSpeed(n) {
    const current = this.game.speed | 0;
    // On the phone only the pause button and one speed button fit in the
    // bar: that button cycles 1x -> 2x -> 3x -> 1x.
    if (this.isPhone && n === 1) {
      const next = current >= 3 ? 1 : current + 1;
      return this._setSpeed(next);
    }
    if (n !== 0 && n === current) this._togglePause();
    else if (n === 0 && current === 0) this._setSpeed(this.cache.get('lastSpeed') || 1);
    else this._setSpeed(n);
  }

  // The scene owns the overlay; the buttons follow it (the scene may also
  // change it on its own, e.g. a future minimap click). DOM write on change.
  _syncView() {
    const name = activeViewName(this._scene());
    if (name === this.view) return;
    this.setView(name);
  }

  // ---------- settings ----------

  // One checkbox per entry of SETTINGS_META, saved on every change.
  _buildSettings() {
    this.ui.gear.addEventListener('click', () => this._showSettings(this.ui.settings.hidden));
    this.ui.settingsClose.addEventListener('click', () => this._showSettings(false));
    // Clicking the backdrop (the sheet itself, outside the card) closes it.
    this.ui.settings.addEventListener('mousedown', (e) => { if (e.target === this.ui.settings) this._showSettings(false); });
    this.ui.settingsReset.addEventListener('click', () => this._resetSettings());
    const body = this.ui.settingsBody;
    for (const meta of SETTINGS_META) {
      const row = document.createElement('label');
      row.className = 'hud-setting';
      row.innerHTML = `<input type="checkbox" data-setting="${escapeHtml(meta.id)}"><span><b>${escapeHtml(meta.label)}</b><small>${escapeHtml(meta.hint)}</small></span>`;
      body.appendChild(row);
    }
    body.addEventListener('change', (e) => {
      const id = e.target.dataset.setting;
      if (id) this._changeSetting(id, e.target.checked);
    });
  }

  // Push the settings into the audio engine and the scene. The scene may
  // not exist yet on first mount; main.js calls this again once it does.
  applySettings() {
    const s = this.settings;
    const audio = typeof window !== 'undefined' ? window.citysim?.audio : null;
    if (audio) {
      if (typeof audio.setMusicEnabled === 'function') audio.setMusicEnabled(s.music);
      if (typeof audio.setSfxEnabled === 'function') audio.setSfxEnabled(s.sfx);
    }
    document.body.classList.toggle('low-detail', s.gear === false);
    const scene = typeof window !== 'undefined' ? window.citysim?.scene : null;
    if (scene) {
      if (typeof scene.setDayNight === 'function') scene.setDayNight(s.dayNight);
      if (typeof scene.setShowGrid === 'function') scene.setShowGrid(s.showGrid);
      if (typeof scene.setDetail === 'function') scene.setDetail(s.gear);
    }
    for (const meta of SETTINGS_META) {
      const box = this.ui.settingsBody.querySelector(`[data-setting="${meta.id}"]`);
      if (box) box.checked = s[meta.id] !== false;
    }
  }

  _changeSetting(id, value) {
    if (!id || typeof this.settings[id] === 'undefined') return;
    this.settings = { ...this.settings, [id]: !!value };
    saveSettings(this.settings);
    this.applySettings();
  }

  _resetSettings() {
    this.settings = { ...DEFAULT_SETTINGS };
    saveSettings(this.settings);
    this.applySettings();
  }

  _showSettings(on) {
    const panel = this.ui.settings;
    if (!panel) return;
    panel.hidden = !on;
    this.ui.gear.setAttribute('aria-expanded', on ? 'true' : 'false');
    this.ui.gear.classList.toggle('is-active', on);
    if (on) this.applySettings();
  }

  _toggleSettings() {
    this._showSettings(this.ui.settings.hidden);
  }

  _onMonth(p) {
    const r = readReport(p?.report);
    this.monthly = { month: p?.month, year: p?.year, ...r, lines: budgetLines(p?.report, managerOf(this.game)) };
    // A new month: the manager's line of the month before goes (at most one
    // manager line a month is kept), the other notes stay.
    const kept = dropOldManagerNotes(this.notes, p?.month, p?.year);
    if (kept.length !== this.notes.length) {
      this.notes = kept;
      this._renderNotes();
    }
    this._renderBudget();
  }

  // The manager built something (or skipped, or asks): its line joins the
  // notifications like any other, tagged with the month so the next month
  // drops it (one manager line a month). The panel and the button follow
  // the state (a step changes the portrait's mood).
  _onManager(p) {
    const text = managerNoteText(p);
    if (text) this.notify(text, 'info', 0, { manager: true });
    this._syncManagers();
  }

  _renderBudget() {
    const box = this.ui.budget;
    if (!box) return;
    const m = this.monthly;
    if (!m) {
      box.innerHTML = '<div class="hud-empty">First monthly report arrives after 30 days.</div>';
      return;
    }
    const rows = (m.lines || budgetLines(m)).map((row) => {
      const cls = budgetRowClass(row);
      const zero = !row.amount;
      const signed = zero ? formatMoney(0) : row.kind === 'bad' ? formatMoney(-Math.abs(row.amount)) : formatMoney(row.amount, { sign: true });
      return `<div class="hud-budget-row${row.detail ? ' is-detail' : ''}${row.total ? ' is-total' : ''}"><span>${escapeHtml(row.label)}</span><b class="${zero ? 'is-zero' : cls}">${signed}</b></div>`;
    });
    box.innerHTML = rows.join('') + `<div class="hud-budget-date">${formatDate(m.month, m.year)}</div>`;
  }

  // The Problems panel: the sim's worst problems (problemRows), rebuilt only
  // when the list changes, hidden while it is empty.
  _renderProblems() {
    const panel = this.ui.problems;
    const list = this.ui.problemsList;
    if (!panel || !list) return;
    const rows = problemRows(this.game?.city);
    const key = rows.map((r) => `${r.id}:${r.count}`).join('|');
    if (this.cache.get('problems') === key) return;
    this.cache.set('problems', key);
    panel.hidden = rows.length === 0;
    list.innerHTML = rows.map((r) => `<li class="hud-problem is-${escapeHtml(r.id)}">${escapeHtml(problemText(r))}</li>`).join('');
  }

  _renderNotes() {
    const list = this.ui.notes;
    if (!list) return;
    list.innerHTML = '';
    for (const n of this.notes.slice(-this.maxNotes)) {
      const li = document.createElement('li');
      li.className = 'hud-note is-' + n.level + (n.manager ? ' is-manager' : '');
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
        body.innerHTML = ''; // nothing selected: no hint text here
      }
      return;
    }
    const d = describeTile(this.game.city, sel);
    if (!d) return;
    const key = JSON.stringify([d.x, d.y, d.terrain, d.zone, d.road, d.bridge, d.water, d.building?.id, d.building?.type, d.powered, d.watered, d.era]);
    if (!force && key === this.cache.get('sel')) return;
    this.cache.set('sel', key);
    panel.classList.add('has-selection');
    const rows = [];
    rows.push(`<div class="hud-info-row"><span>Tile</span><b>${d.x}, ${d.y}</b></div>`);
    rows.push(`<div class="hud-info-row"><span>Terrain</span><b>${terrainLabel(d.terrain)}</b></div>`);
    rows.push(`<div class="hud-info-row"><span>Zone</span><b>${zoneLabel(d.zone)}</b></div>`);
    rows.push(`<div class="hud-info-row"><span>Road</span><b>${d.road ? (d.bridge ? 'Yes, a bridge' : 'Yes') : 'No'}</b></div>`);
    if (d.building) {
      rows.push(`<div class="hud-info-head">${d.name}${d.density > 1 ? ` <small>level ${d.density}</small>` : ''}</div>`);
      const cat = BUILDINGS[d.building?.type];
      if (d.population) rows.push(`<div class="hud-info-row"><span>Residents</span><b>${fmtInt(d.population)}</b></div>`);
      if (d.jobs) rows.push(`<div class="hud-info-row"><span>Jobs</span><b>${fmtInt(d.jobs)}</b></div>`);
      if (cat && cat.kind === 'zone' && d.eraLabel) rows.push(`<div class="hud-info-row"><span>Era</span><b>${d.eraLabel}</b></div>`);
      if (d.waterSide) rows.push(`<div class="hud-info-row"><span>Waterfront</span><b class="is-good">Faces ${WATER_SIDE_LABEL[d.waterSide]}</b></div>`);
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
    // handles Space (pause) and Escape (close panel / back to the normal
    // view), and it backs off if another handler already claimed the key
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
      } else if (k === 'Escape') {
        // Escape backs out one step at a time, and the menu opens only when
        // there is nothing left to close: an open phone sheet, the settings
        // sheet, a data view, then the tool. With a build tool selected the
        // first press returns to Inspect; the next press (or the first one
        // with Inspect or no tool selected, and no view showing) opens the
        // menu, which listens for the key after the HUD and only acts when
        // the HUD did not claim it. The scene also listens (deselect) and
        // never claims, so the tile selection clears on every press.
        if (this.sheet) {
          e.__claimed = true;
          this.closeSheet();
        } else if (!this.ui.settings.hidden) {
          e.__claimed = true;
          this._showSettings(false);
        } else if (this.view && this.view !== 'none') {
          e.__claimed = true;
          this.selectView('none');
        } else if (this.activeTool && this.activeTool !== 'inspect') {
          e.__claimed = true;
          this.selectTool('inspect');
        }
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

