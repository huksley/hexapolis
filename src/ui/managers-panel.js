// City managers: the hiring panel, and the pure readers the top-bar button
// and the budget share with it (docs/managers-plan.md, docs/managers-contract.md).
//
// The helpers at the top read the sim's state and are tested without a
// browser (test/ui.test.js); nothing here touches the document until
// ManagersPanel.mount() runs. hud.js owns the button in the top bar and the
// sheet state; this module owns the panel's markup and its portraits.
//
// The portraits come from src/render/portraits.js (part A). That module is
// loaded lazily so this part builds and runs before it exists: until it is
// loaded every portrait is a plain disc in the manager's accent colour with
// their initial. tools/build.js does not follow import(), so the built game
// keeps the fallback; once portraits.js is on main, replace loadPortraits()
// with a static import of portraitCanvas.
import { MANAGERS, MANAGER_IDS, managerSpec } from '../sim/core.js';
import { PALETTE } from '../render/palette.js';

// The same names as MONTHS in hud.js. The panel does not import the HUD (the
// dependency runs one way), and test/ui.test.js pins the two lists together.
export const MANAGER_MONTHS = Object.freeze([
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]);

// In-game days after a manager's step during which the portrait is `busy`.
export const MANAGER_BUSY_DAYS = 3;

// The accent of each manager while the portrait module is missing (the
// portrait module has the real colours): Moolah's gold band, Blossom's red
// coat, Boris's blue hard hat, Pat's steel cap.
export const MANAGER_ACCENT = Object.freeze({
  moolah: PALETTE.gold,
  blossom: PALETTE.roofRed,
  boris: PALETTE.water,
  prepper: PALETTE.steel,
});

export function managerAccent(id) {
  return MANAGER_ACCENT[id] || PALETTE.steel;
}

// ---------- the manager in office ----------

// The manager in office, or null: `game.manager` as the contract says, or
// the state the sim keeps on the city (`city.manager`, what
// managers.managerSalary reads) when the game has no getter yet.
export function managerOf(game) {
  if (!game) return null;
  const g = game.manager ?? game.city?.manager ?? null;
  return g && typeof g === 'object' ? g : null;
}

// ---------- calendar ----------

// Days since the start of the game for a city. The calendar counts months
// of 30 days from January of year 1 (city.day is the day of the month,
// 1..30), so day 0 is January 1 of year 1.
export function cityDay(city) {
  const c = city || {};
  const year = Math.max(1, Math.trunc(Number(c.year)) || 1);
  const month = Math.max(0, Math.trunc(Number(c.month)) || 0);
  const day = Math.max(1, Math.trunc(Number(c.day)) || 1);
  return (year - 1) * 360 + month * 30 + (day - 1);
}

// The month and year of an absolute day (see cityDay).
export function dayToDate(day) {
  const d = Math.max(0, Math.trunc(Number(day)) || 0);
  return { year: 1 + Math.floor(d / 360), month: Math.floor((d % 360) / 30) };
}

// When the manager took office, as { month, year } (a zero-based month, like
// city.month), or null for a record without a date. The state's `since` is
// the absolute day of the appointment; `sinceMonth` and `sinceYear` on the
// state are used when the sim stores the calendar instead.
export function managerSinceDate(manager) {
  const m = manager || {};
  if (Number.isFinite(m.sinceYear) && Number.isFinite(m.sinceMonth)) {
    return { year: Math.trunc(m.sinceYear), month: Math.trunc(m.sinceMonth) };
  }
  if (Number.isFinite(m.since)) return dayToDate(m.since);
  return null;
}

// "January 1": the date a manager took office, '' for a record without one.
export function managerSince(manager) {
  const d = managerSinceDate(manager);
  if (!d) return '';
  return `${MANAGER_MONTHS[((d.month % 12) + 12) % 12]} ${Math.max(0, d.year)}`;
}

// ---------- the button ----------

// "Boris, the Grid. $40 a month": the tooltip of the top-bar button for the
// manager in office, or "Appoint a city manager" while the chair is empty.
export function managerButtonTitle(spec) {
  if (!spec) return 'Appoint a city manager';
  const title = String(spec.title || '');
  const lower = title ? title.charAt(0).toLowerCase() + title.slice(1) : '';
  return `${spec.name}${lower ? `, ${lower}` : ''}. ${money(spec.salary)} a month`;
}

// ---------- the mood ----------

// The portrait's mood follows the city (docs/managers-contract.md): `broke`
// while the funds are below zero, `busy` for the three in-game days after
// the manager's last step (`manager.lastStep`, the absolute day of that
// step), `happy` at 70 happiness or more, otherwise `ok`.
export function managerMood(city, manager) {
  const c = city || {};
  if ((Number(c.funds) || 0) < 0) return 'broke';
  if (manager && Number.isFinite(manager.lastStep)) {
    const ago = cityDay(c) - manager.lastStep;
    if (ago >= 0 && ago < MANAGER_BUSY_DAYS) return 'busy';
  }
  if ((Number(c.happiness) || 0) >= 70) return 'happy';
  return 'ok';
}

// ---------- the list ----------

// The terms line of a manager: "$40 a month, $150 to appoint", or "$25 a
// month, no fee" when appointing is free.
export function managerTerms(spec) {
  const s = spec || {};
  const fee = Math.max(0, Math.trunc(Number(s.fee)) || 0);
  return `${money(s.salary)} a month, ${fee > 0 ? `${money(fee)} to appoint` : 'no fee'}`;
}

// One row of the hiring list per catalog entry (a manager added to MANAGERS
// appears here by itself): the catalog fields plus `terms`, and `inOffice`
// for the manager with the given id.
export function managerRows(inOfficeId) {
  const officeId = typeof inOfficeId === 'object' && inOfficeId ? inOfficeId.id : inOfficeId;
  return MANAGERS.map((spec) => ({
    id: spec.id,
    name: spec.name,
    title: spec.title,
    blurb: spec.blurb,
    refuses: spec.refuses,
    salary: spec.salary,
    fee: spec.fee,
    terms: managerTerms(spec),
    inOffice: spec.id === officeId,
  }));
}

// What the HUD does after game.appointManager(id): the game has already
// said why on a refusal (the panel stays open); on success the panel closes
// and a toast names the new manager and the fee.
export function managerAppointResult(ok, spec) {
  if (!ok) return { close: false, toast: null };
  const fee = Math.max(0, Math.trunc(Number(spec?.fee)) || 0);
  return {
    close: true,
    toast: `${spec?.name || 'The manager'} is now the city manager (${fee > 0 ? `${money(fee)} hiring fee` : 'no hiring fee'}).`,
  };
}

// What the HUD does after game.dismissManager(): a toast when a manager
// left, nothing when there was none. The panel stays open either way: the
// list is right there to appoint another.
export function managerDismissResult(ok, spec) {
  if (!ok || !spec) return { toast: null };
  return { toast: `${spec.name} has left office.` };
}

// ---------- notifications ----------

// The notifications line of a `manager` bus event: the change's text (the
// contract: the event carries the change), or the text itself.
export function managerNoteText(payload) {
  if (typeof payload === 'string') return payload;
  const p = payload || {};
  const n = p.notification;
  return p.change?.text ?? (typeof n === 'string' ? n : n?.text) ?? p.text ?? null;
}

// The notes left when a new month begins: a manager's line is kept for the
// month it was said in (one a month, see Hud.notify) and goes with the
// month; other notes stay.
export function dropOldManagerNotes(notes, month, year) {
  const list = Array.isArray(notes) ? notes : [];
  const y = Math.trunc(Number(year)) || 0;
  const m = Math.trunc(Number(month)) || 0;
  return list.filter((n) => {
    if (!n || !n.manager) return true;
    const ny = n.year || 0;
    const nm = n.month || 0;
    return !(ny < y || (ny === y && nm < m));
  });
}

// ---------- budget ----------

// "Manager (Boris)": the label of the budget row for a manager's salary;
// "Manager" when the report does not say which one.
export function managerRowLabel(manager) {
  const id = typeof manager === 'object' && manager ? manager.id : manager;
  const spec = managerSpec(id);
  return spec ? `Manager (${spec.name})` : 'Manager';
}

// ---------- portraits ----------

function money(n) {
  const v = Number(n) || 0;
  const abs = Math.abs(Math.round(v)).toLocaleString('en-US');
  return v < 0 ? '-$' + abs : '$' + abs;
}

// The portrait module, loaded once per page (null when it is not there).
let portraitsPromise = null;
export function loadPortraits() {
  if (!portraitsPromise) {
    portraitsPromise = import('../render/portraits.js').catch(() => null);
  }
  return portraitsPromise;
}

// The empty chair of the top-bar button while no manager is in office: a
// front-view silhouette (back, seat, two legs) that still reads at 32 px.
export function drawChair(ctx, size) {
  const s = Math.max(1, Number(size) || 1);
  const u = s / 32;
  const rect = (x, y, w, h, colour, radius = 0) => {
    const rx = Math.round(x * u), ry = Math.round(y * u);
    const rw = Math.max(1, Math.round(w * u)), rh = Math.max(1, Math.round(h * u));
    ctx.fillStyle = colour;
    ctx.beginPath();
    if (radius > 0 && typeof ctx.roundRect === 'function') ctx.roundRect(rx, ry, rw, rh, radius * u);
    else ctx.rect(rx, ry, rw, rh);
    ctx.fill();
  };
  ctx.clearRect(0, 0, s, s);
  rect(0, 0, 32, 32, 'rgba(255,255,255,0.06)');
  rect(9, 5, 14, 10, PALETTE.wood, 2);   // the back
  rect(6, 15, 20, 4, PALETTE.wood);       // the seat
  rect(8, 19, 3, 9, PALETTE.trunk);       // the legs
  rect(21, 19, 3, 9, PALETTE.trunk);
}

// The fallback portrait: a disc in the manager's accent colour with their
// initial, so the four still tell apart before the portrait module lands.
function drawDisc(ctx, size, spec) {
  const s = Math.max(1, Number(size) || 1);
  const c = s / 2;
  ctx.clearRect(0, 0, s, s);
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.fillRect(0, 0, s, s);
  ctx.fillStyle = PALETTE.outline;
  ctx.beginPath();
  ctx.arc(c, c, c * 0.86, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = managerAccent(spec?.id);
  ctx.beginPath();
  ctx.arc(c, c, c * 0.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = PALETTE.wallWhite;
  ctx.font = `700 ${Math.round(s * 0.5)}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(spec?.name || '?').charAt(0).toUpperCase(), c, c + s * 0.02);
}

// The chair as a canvas for the button (the device ratio, like the portraits).
export function chairCanvas(size) {
  const s = Math.max(1, Math.round(Number(size)) || 1);
  const ratio = typeof window !== 'undefined' && window.devicePixelRatio > 1 ? Math.min(2, window.devicePixelRatio) : 1;
  const px = Math.round(s * ratio);
  const out = document.createElement('canvas');
  out.width = px;
  out.height = px;
  drawChair(out.getContext('2d'), px);
  return out;
}

// A canvas with a manager's portrait for a CSS size of `size` px: the
// portrait module's (portraitCanvas, asked for the device ratio so a 2x
// display stays crisp) or the fallback disc. `portraits` is what
// loadPortraits() resolved to. The picture is copied into a canvas of our
// own, so two places can show the same portrait at the same size.
export function portraitCanvas(portraits, id, size, mood = 'ok') {
  const s = Math.max(1, Math.round(Number(size)) || 1);
  const ratio = typeof window !== 'undefined' && window.devicePixelRatio > 1 ? Math.min(2, window.devicePixelRatio) : 1;
  const px = Math.round(s * ratio);
  const spec = managerSpec(id);
  const out = document.createElement('canvas');
  out.width = px;
  out.height = px;
  const ctx = out.getContext('2d');
  let drawn = false;
  try {
    if (portraits && spec) {
      if (typeof portraits.portraitCanvas === 'function') {
        const src = portraits.portraitCanvas(id, px, mood);
        if (src && src !== out) ctx.drawImage(src, 0, 0, px, px);
        drawn = !!src;
      } else if (typeof portraits.drawPortrait === 'function') {
        portraits.drawPortrait(ctx, id, px, mood);
        drawn = true;
      }
    }
  } catch {
    drawn = false; // a portrait that fails to draw falls back to the disc
  }
  if (!drawn) drawDisc(ctx, px, spec);
  // The canvas fills its face box at the box's CSS size (the box sets it).
  out.className = 'hud-manager-face-canvas';
  return out;
}

// ---------- the panel ----------

// The hiring panel: a sheet on the phone (hud.js opens it like the City
// sheet) and a panel under the top-bar button on the desktop. The manager
// in office sits at the top with a Dismiss button; below is the catalog,
// one row per manager with an Appoint button (the one in office shows "In
// office" instead). Nothing here opens or closes the sheet: hud.js owns
// that state and calls render().
export class ManagersPanel {
  constructor(root, game, bus, { onClose } = {}) {
    this.root = root; // the HUD root (the sheet is its child)
    this.game = game;
    this.bus = bus;
    this.onClose = onClose || null;
    this.el = null;
    this.ui = null;
    this.portraits = null; // the portrait module once loaded
    this._key = null; // the state the panel was last rendered for
    loadPortraits().then((mod) => {
      this.portraits = mod;
      this.render(true);
    });
  }

  template() {
    return `
      <header class="hud-sheet-head"><h3>City manager</h3><button class="hud-btn hud-sheet-close js-sheet-close" type="button" title="Close" aria-label="Close the city manager panel">✕</button></header>
      <div class="hud-sheet-body hud-managers-body">
        <div class="hud-manager-grid js-manager-grid" role="group" aria-label="Choose a city manager"></div>
        <section class="hud-manager-office js-manager-office" aria-label="In office" hidden></section>
        <ul class="hud-manager-list js-manager-list" aria-label="City managers"></ul>
      </div>`;
  }

  // The panel's section: the one the HUD template holds (#hud-sheet-managers)
  // or a new one. The template keeps the markup in one place next to the
  // other sheets; a panel built without a HUD (a test page) mounts its own.
  mount() {
    if (this.el) return this.el;
    const el = this.root.querySelector?.('#hud-sheet-managers') || null;
    if (el) {
      this.el = el;
      this.ui = { grid: el.querySelector('.js-manager-grid'), office: el.querySelector('.js-manager-office'), list: el.querySelector('.js-manager-list') };
      this._bind(el);
      return el;
    }
    const made = document.createElement('section');
    made.className = 'hud-sheet hud-managers js-sheet';
    made.id = 'hud-sheet-managers';
    made.dataset.sheet = 'managers';
    made.setAttribute('role', 'dialog');
    made.setAttribute('aria-label', 'City manager');
    made.hidden = true;
    made.innerHTML = this.template();
    this.root.appendChild(made);
    this.el = made;
    this.ui = {
      grid: made.querySelector('.js-manager-grid'),
      office: made.querySelector('.js-manager-office'),
      list: made.querySelector('.js-manager-list'),
    };
    this._bind(made);
    return made;
  }

  _bind(el) {
    // One click handler for the panel: Appoint on a row, Dismiss in the office.
    el.addEventListener('click', (e) => {
      const appoint = e.target.closest('.js-manager-appoint');
      if (appoint) return this.appoint(appoint.dataset.manager);
      if (e.target.closest('.js-manager-dismiss')) return this.dismiss();
      return undefined;
    });
    // Mouse focus stays off the buttons so the scene's shortcuts keep working.
    el.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  }

  // Appoint a manager through the game. A refusal has already been toasted
  // by the game and leaves the panel open; success closes it and confirms.
  appoint(id) {
    const spec = managerSpec(id);
    const game = this.game;
    if (!spec || !game || typeof game.appointManager !== 'function') return false;
    const ok = game.appointManager(id);
    const result = managerAppointResult(ok, spec);
    if (result.toast) this._toast(result.toast);
    if (result.close) this.close();
    else this.render(true);
    return ok;
  }

  // Dismiss the manager in office; the panel stays open.
  dismiss() {
    const game = this.game;
    if (!game || typeof game.dismissManager !== 'function') return false;
    const spec = managerSpec(managerOf(game)?.id);
    const ok = game.dismissManager();
    const result = managerDismissResult(ok, spec);
    if (result.toast) this._toast(result.toast);
    this.render(true);
    return ok;
  }

  close() {
    this.onClose?.();
  }

  // Rebuild the panel for the current state (the manager in office, the
  // catalog, the portraits' moods). Only the parts whose data changed are
  // rebuilt; a frame that changes nothing writes nothing.
  render(force = false) {
    const ui = this.ui;
    if (!ui) return;
    const manager = managerOf(this.game);
    const spec = manager ? managerSpec(manager.id) : null;
    const city = this.game?.city;
    const mood = (id) => managerMood(city, id === spec?.id ? manager : null);
    const moods = MANAGER_IDS.map(mood).join('/');
    const key = [spec?.id || '', manager?.since ?? '', moods, this.portraits ? 1 : 0].join('|');
    if (!force && key === this._key) return;
    this._key = key;
    this._renderGrid(spec, moods);
    this._renderOffice(spec, manager);
    this._renderList(spec, moods);
  }

  // The four portraits as a 2 x 2 grid at the top of the panel: a tile per
  // manager, their name under the face, the one in office outlined. A tile
  // appoints its manager (the row's Appoint button does the same).
  _renderGrid(spec, moods) {
    const grid = this.ui.grid;
    if (!grid) return;
    const officeId = spec?.id || null;
    const key = `${officeId}|${moods}|${this.portraits ? 1 : 0}`;
    if (grid.dataset.key === key) return;
    grid.dataset.key = key;
    grid.replaceChildren();
    const moodOf = (id) => moods.split('/')[MANAGER_IDS.indexOf(id)] || 'ok';
    for (const row of managerRows(officeId)) {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'hud-manager-tile' + (row.inOffice ? ' is-office' : '');
      tile.dataset.manager = row.id;
      tile.title = row.inOffice ? `${row.name} is in office` : `Appoint ${row.name}`;
      tile.setAttribute('aria-label', tile.title);
      tile.setAttribute('aria-pressed', row.inOffice ? 'true' : 'false');
      tile.innerHTML = `<span class="hud-manager-face js-manager-face" data-manager="${escape(row.id)}"></span><span class="hud-manager-tile-name">${escape(row.name)}</span>`;
      tile.addEventListener('click', () => this.appoint(row.id));
      this._face(tile.querySelector('.js-manager-face'), row, moodOf(row.id));
      grid.appendChild(tile);
    }
  }

  _renderOffice(spec, manager) {
    const box = this.ui.office;
    if (!spec) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    box.hidden = false;
    const since = managerSince(manager);
    box.innerHTML = `
      <div class="hud-manager-face js-manager-face" data-manager="${escape(spec.id)}"></div>
      <div class="hud-manager-office-text">
        <h4 class="hud-manager-name">${escape(spec.name)}<small>${escape(spec.title)}</small></h4>
        <p class="hud-manager-since">${since ? `In office since ${escape(since)}` : 'In office'}</p>
        <button class="hud-btn hud-btn-ghost hud-manager-dismiss js-manager-dismiss" type="button">Dismiss</button>
      </div>`;
    this._face(box.querySelector('.js-manager-face'), spec, managerMood(this.game?.city, manager));
  }

  _renderList(spec, moods) {
    const list = this.ui.list;
    const officeId = spec?.id || null;
    const key = `${officeId}|${moods}|${this.portraits ? 1 : 0}`;
    if (list.dataset.key === key) return;
    list.dataset.key = key;
    list.replaceChildren();
    const moodOf = (id) => moods.split('/')[MANAGER_IDS.indexOf(id)] || 'ok';
    for (const row of managerRows(officeId)) {
      const li = document.createElement('li');
      li.className = 'hud-manager-row' + (row.inOffice ? ' is-office' : '');
      li.dataset.manager = row.id;
      li.innerHTML = `
        <div class="hud-manager-face js-manager-face" data-manager="${escape(row.id)}"></div>
        <div class="hud-manager-text">
          <h4 class="hud-manager-name">${escape(row.name)}<small>${escape(row.title)}</small></h4>
          <p class="hud-manager-blurb" title="${escape(row.blurb)}">${escape(row.blurb)}</p>
          <p class="hud-manager-refuses" title="Never builds: ${escape(row.refuses)}">Never builds: ${escape(row.refuses)}</p>
          <div class="hud-manager-foot">
            <span class="hud-manager-terms">${escape(row.terms)}</span>
            <button class="hud-btn hud-manager-appoint js-manager-appoint" type="button" data-manager="${escape(row.id)}"${row.inOffice ? ' disabled' : ''}>${row.inOffice ? 'In office' : 'Appoint'}</button>
          </div>
        </div>`;
      this._face(li.querySelector('.js-manager-face'), row, moodOf(row.id));
      list.appendChild(li);
    }
  }

  // Put a portrait canvas into a face box (the mood drives the picture).
  _face(box, spec, mood) {
    const key = `${spec.id}/${mood}/${this.portraits ? 1 : 0}`;
    if (box.dataset.face === key) return;
    box.dataset.face = key;
    box.replaceChildren(portraitCanvas(this.portraits, spec.id, 96, mood));
  }

  _toast(text) {
    if (this.bus && typeof this.bus.emit === 'function') this.bus.emit('toast', { text, level: 'info' });
  }
}

function escape(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
