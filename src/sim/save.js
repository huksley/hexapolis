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
// The game autosaves every AUTOSAVE_DAYS in-game days (game.totalDays) and
// whenever the menu is opened; the HUD shows a small "saved" note.
import { Game } from './game.js';
import { createCity, recompute } from './city.js';

export const SAVE_KEY = 'hexapolis.save.v1';
export const AUTOSAVE_DAYS = 10;

function storage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

// City fields that are typed arrays; saved as plain arrays.
const ARRAYS = ['terrain', 'zone', 'road', 'water', 'footprint', 'powerCover', 'waterCover', 'waterLive', 'parkCover', 'landValue', 'pollution'];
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
  put('footprint', Int32Array); put('powerCover', Uint8Array); put('waterCover', Uint8Array);
  put('waterLive', Uint8Array); put('parkCover', Uint8Array);
  city.landValue.set(Float32Array.from(data.landValue));
  city.pollution.set(Float32Array.from(data.pollution));
  for (const k of SERVICE_KEYS) if (data.serviceCover?.[k]) city.serviceCover[k].set(Uint8Array.from(data.serviceCover[k]));
  city.buildings = (data.buildings || []).map((b) => ({ ...b }));
  for (const k of ['nextId', 'funds', 'population', 'jobs', 'happiness', 'day', 'month', 'year', 'starter']) {
    if (data[k] !== undefined) city[k] = data[k];
  }
  if (data.power) city.power = { ...data.power };
  if (data.waterSupply) city.waterSupply = { ...data.waterSupply };
  if (data.services) city.services = { ...data.services };
  city.stats = { history: Array.isArray(data.stats?.history) ? data.stats.history : [] };
  if (typeof data.rngState === 'number' && typeof city.rng?.setState === 'function') city.rng.setState(data.rngState);
  return city;
}

export function saveGame(game) {
  const st = storage();
  if (!st || !game?.city) return false;
  try {
    const doc = { v: 1, savedAt: Date.now(), totalDays: game.totalDays, tick: game.tick, city: serializeCity(game.city) };
    st.setItem(SAVE_KEY, JSON.stringify(doc));
    game.bus?.emit('saved', { totalDays: game.totalDays });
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
