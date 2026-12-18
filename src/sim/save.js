// Saving and loading: the whole city as one JSON document in localStorage.
//
// The city holds typed arrays (terrain, zones, roads, ...) and a list of
// buildings. Everything that changes during play is written; the parts that
// are derived from the seed (terrain, the growth RNG state) are rebuilt by
// createCity(seed) and then overwritten with the saved values, so a loaded
// city is exactly the saved city.
//
//   saveGame(game)      -> true/false   writes SAVE_KEY
//   loadGame(bus)       -> Game | null  the saved game, or null when there is none
//   hasSave()           -> boolean
//   clearSave()                        removes the saved game
//   SAVE_KEY            'hexapolis.save.v1'
//
// The game autosaves every AUTOSAVE_DAYS in-game days (game.totalDays), at
// most every AUTOSAVE_MS of wall-clock play, when the page is hidden or
// closed, and whenever the menu is opened; the HUD shows a small "saved"
// note (bus event 'saved').
//
// The timers live in Autosave below, free of DOM so they can be tested: the
// main loop calls autosave.update(game, now) once per frame, the page
// handlers call autosave.flush(game), and after a swap (new game, load)
// autosave.saveNow(game). A save is skipped when nothing changed since the
// last one (gameSignature), and a write that fails never throws.
import { Game } from './game.js';
import { createCity, recompute, waterSideOf } from './city.js';

export const SAVE_KEY = 'hexapolis.save.v1';
export const AUTOSAVE_DAYS = 10;
export const AUTOSAVE_MS = 20000;

function storage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

// City fields that are typed arrays; saved as plain arrays.
const ARRAYS = ['terrain', 'zone', 'road', 'bridge', 'water', 'footprint', 'powerCover', 'waterCover', 'waterLive', 'parkCover', 'landValue', 'pollution'];
const SERVICE_KEYS = ['fire', 'police', 'school', 'health'];

export function serializeCity(city) {
  const out = {};
  for (const k of ARRAYS) out[k] = Array.from(city[k]);
  out.serviceCover = {};
  for (const k of SERVICE_KEYS) out.serviceCover[k] = Array.from(city.serviceCover[k]);
  out.buildings = city.buildings.map((b) => ({ ...b }));
  for (const k of ['seed', 'nextId', 'funds', 'population', 'jobs', 'happiness', 'day', 'month', 'year', 'starter']) {
    out[k] = city[k];
  }
  out.power = { ...city.power };
  out.waterSupply = { ...city.waterSupply };
  out.services = { ...city.services };
  // The loan being repaid, or null when there is none.
  out.loan = city.loan && typeof city.loan === 'object' ? { ...city.loan } : null;
  // The manager in office (docs/managers-contract.md): the state and the two
  // tile grids that tell its work from the player's. `plan` is JSON by
  // contract (plain objects, arrays, numbers), so it is written as it is.
  out.manager = city.manager ? JSON.parse(JSON.stringify(city.manager)) : null;
  if (city.managerTiles && city.managerProtected) {
    out.managerTiles = Array.from(city.managerTiles);
    out.managerProtected = Array.from(city.managerProtected);
  }
  out.stats = { history: (city.stats.history || []).slice(-24) };
  if (typeof city.rng?.state === 'function') out.rngState = city.rng.state();
  return out;
}

export function applySave(city, data) {
  const n = city.terrain.length;
  const put = (key, Type) => {
    const a = data[key];
    if (!Array.isArray(a) || a.length !== n) return;
    if (Type) city[key].set(Type.from(a));
    else if (ArrayBuffer.isView(city[key])) city[key].set(a);
    else city[key] = a.slice();
  };
  put('terrain'); put('zone', Uint8Array); put('road', Uint8Array); put('water', Uint8Array);
  put('bridge', Uint8Array); // saves from before bridges have none: the grid stays empty
  put('footprint', Int32Array); put('powerCover', Uint8Array); put('waterCover', Uint8Array);
  put('waterLive', Uint8Array); put('parkCover', Uint8Array);
  city.landValue.set(Float32Array.from(data.landValue));
  city.pollution.set(Float32Array.from(data.pollution));
  for (const k of SERVICE_KEYS) if (data.serviceCover?.[k]) city.serviceCover[k].set(Uint8Array.from(data.serviceCover[k]));
  city.buildings = (data.buildings || []).map((b) => ({ ...b }));
  // The side a building turns to the water depends only on the terrain, so
  // saves from before it (and a terrain edited since) get it fresh.
  for (const b of city.buildings) b.waterSide = waterSideOf(city, b.x, b.y, b.w, b.h);
  for (const k of ['nextId', 'funds', 'population', 'jobs', 'happiness', 'day', 'month', 'year', 'starter']) {
    if (data[k] !== undefined) city[k] = data[k];
  }
  if (data.power) city.power = { ...data.power };
  if (data.waterSupply) city.waterSupply = { ...data.waterSupply };
  if (data.services) city.services = { ...data.services };
  // A save from before loans has no loan: the city owes nothing.
  city.loan = null;
  if (data.loan && typeof data.loan === 'object') {
    const left = Number(data.loan.left), months = Number(data.loan.months);
    if (left > 0 && months > 0) {
      city.loan = {
        principal: Number.isFinite(Number(data.loan.principal)) ? Number(data.loan.principal) : left,
        left: Math.round(left),
        months: Math.trunc(months),
      };
    }
  }
  city.stats = { history: Array.isArray(data.stats?.history) ? data.stats.history : [] };
  // The manager in office; a save without one (or from before managers)
  // loads with no manager.
  city.manager = null;
  city.managerTiles = new Uint8Array(n);
  city.managerProtected = new Uint8Array(n);
  if (data.manager && typeof data.manager === 'object' && typeof data.manager.id === 'string') {
    city.manager = { ...data.manager, plan: (data.manager.plan && typeof data.manager.plan === 'object') ? { ...data.manager.plan } : {}, unpaid: data.manager.unpaid || 0 };
  }
  if (Array.isArray(data.managerTiles)) city.managerTiles.set(Uint8Array.from(data.managerTiles));
  if (Array.isArray(data.managerProtected)) city.managerProtected.set(Uint8Array.from(data.managerProtected));
  if (typeof data.rngState === 'number' && typeof city.rng?.setState === 'function') city.rng.setState(data.rngState);
  return city;
}

export function saveGame(game) {
  const st = storage();
  if (!st || !game?.city) return false;
  try {
    const doc = { v: 1, savedAt: Date.now(), totalDays: game.totalDays, tick: game.tick, city: serializeCity(game.city) };
    st.setItem(SAVE_KEY, JSON.stringify(doc));
    game.bus?.emit('saved', { totalDays: game.totalDays, reason: pendingReason });
    return true;
  } catch {
    return false;
  }
}

export function loadGame(bus) {
  const st = storage();
  if (!st) return null;
  let doc;
  try { doc = JSON.parse(st.getItem(SAVE_KEY) || 'null'); } catch { doc = null; }
  if (!doc || doc.v !== 1 || !doc.city) return null;
  try {
    const game = new Game({ seed: doc.city.seed, bus });
    applySave(game.city, doc.city);
    game.totalDays = doc.totalDays || 0;
    game.tick = doc.tick || 0;
    recompute(game.city);
    game.traffic = new game.traffic.constructor(game.city); // rebuild agents on the loaded roads
    game.bus?.emit('loaded', { totalDays: game.totalDays });
    return game;
  } catch {
    return null;
  }
}

export function hasSave() {
  const st = storage();
  if (!st) return false;
  try { return !!st.getItem(SAVE_KEY); } catch { return false; }
}

export function clearSave() {
  const st = storage();
  try { st?.removeItem(SAVE_KEY); } catch { /* ignore */ }
}

// A cheap fingerprint of everything a save would write: the clock (tick,
// totalDays) plus what the player can change while the clock stands still
// (funds, buildings, zones, roads, pipes, footprints). Two games with the
// same signature need no second save. One pass over the tile arrays, a few
// microseconds, far below the few milliseconds a save costs.
export function gameSignature(game) {
  const c = game.city;
  const { zone, road, water, footprint } = c;
  let tiles = 0;
  for (let i = 0; i < zone.length; i++) {
    tiles += zone[i] + 4 * road[i] + 16 * water[i] + (footprint[i] ? 256 : 0);
  }
  return `${game.tick}|${game.totalDays}|${c.funds}|${c.buildings.length}|${c.nextId}|${tiles}|${c.manager?.id || ''}|${c.manager?.step || 0}`;
}

// The autosave timers of the main loop. `now` must be one clock for every
// call (the main loop passes the requestAnimationFrame timestamp, which is
// performance.now()); `save` is saveGame unless a test counts calls.
//
//   new Autosave({ now })
//     .reset(game)        a new game is in play and storage does not hold it
//     .noteSaved(game)    storage holds this game as it is now (a load, or a
//                         save made elsewhere, e.g. the menu's save on open)
//     .update(game, now)  once per frame; true when it wrote a save
//     .flush(game, now)   pagehide / hidden tab: writes only when changed
//     .saveNow(game, now) after a swap: writes even when it looks unchanged
//
// update() saves when a rule is due: the day rule (every AUTOSAVE_DAYS
// in-game days) or the interval rule (AUTOSAVE_MS of wall clock since the
// last save or skipped check). Every write, and every skipped check,
// restarts both timers, so the game is never written more often than
// AUTOSAVE_MS. lastReason tells which happened last: 'day', 'interval',
// 'leave', 'swap', 'clean' (nothing to write) or 'failed' (the write was
// refused; the next due check tries again).
// Why the save in progress was made, for the 'saved' event it emits.
let pendingReason = null;
// Is a save with this reason one the game made by itself while playing (the
// timed and the day rule)? A save on leaving, a new or loaded game and a
// save the player asked for are not.
export function isAutosave(reason) {
  return reason === 'interval' || reason === 'day';
}

export class Autosave {
  constructor({ now = () => Date.now(), intervalMs = AUTOSAVE_MS, everyDays = AUTOSAVE_DAYS, save = saveGame } = {}) {
    this.now = now;
    this.intervalMs = intervalMs;
    this.everyDays = everyDays;
    this.save = save;
    this.lastSaveAt = 0;        // wall clock of the last write or skipped check
    this.lastSignature = null;  // gameSignature as last written; null = not saved
    this.nextDay = 0;           // first in-game day at or after which the day rule saves
    this.lastReason = null;
  }

  reset(game, now = this.now()) {
    this.lastSaveAt = now;
    this.lastSignature = null;
    this.nextDay = game.totalDays + this.everyDays;
  }

  noteSaved(game, now = this.now()) {
    this.lastSaveAt = now;
    this.lastSignature = gameSignature(game);
    this.nextDay = game.totalDays + this.everyDays;
  }

  // Which rule is due: 'day' | 'interval' | null.
  due(game, now = this.now()) {
    if (game.totalDays >= this.nextDay) return 'day';
    if (now - this.lastSaveAt >= this.intervalMs) return 'interval';
    return null;
  }

  update(game, now = this.now()) {
    const reason = this.due(game, now);
    if (!reason) return false;
    return this.write(game, now, reason);
  }

  flush(game, now = this.now()) { return this.write(game, now, 'leave'); }

  saveNow(game, now = this.now()) { return this.write(game, now, 'swap'); }

  write(game, now, reason) {
    const sig = gameSignature(game);
    this.lastSaveAt = now;
    this.nextDay = game.totalDays + this.everyDays;
    // Nothing changed since the last save (a paused game, a tab that comes
    // back): skip the write, the timers restart anyway. After a swap the
    // new game must replace the stored one even when it looks the same.
    if (reason !== 'swap' && sig === this.lastSignature) {
      this.lastReason = 'clean';
      return false;
    }
    let ok = false;
    // The reason travels with the 'saved' event (the save function emits it
    // before this method returns), so a listener can tell an automatic save
    // from one the player asked for.
    pendingReason = reason;
    try { ok = this.save(game) === true; } catch { ok = false; }
    pendingReason = null;
    this.lastSignature = ok ? sig : null;
    this.lastReason = ok ? reason : 'failed';
    return ok;
  }
}
