// Player settings for Hexapolis: what the game remembers between visits.
//
// One plain object, loaded from localStorage under SETTINGS_KEY and saved
// on every change. Everything that can be switched off reads this object
// (directly, or through the copy the HUD keeps in sync), so a setting is
// applied the same way whether it changes at runtime or was stored.
//
//   music      boolean  generative town theme on/off
//   sfx        boolean  build/demolish/level-up/alert/month sounds on/off
//   gear       boolean  detailed shadows and highlights (off on slow computers)
//   dayNight   boolean  day/night cycle (off by default): false = always daytime
//   showGrid   boolean  faint lines between tiles

export const SETTINGS_KEY = 'hexapolis.settings.v1';

export const DEFAULT_SETTINGS = Object.freeze({
  music: true,
  sfx: true,
  gear: true,
  dayNight: false,
  showGrid: false,
});

export const SETTINGS_META = Object.freeze([
  { id: 'music', label: 'Music', hint: 'Generative town theme' },
  { id: 'sfx', label: 'Sound effects', hint: 'Build, demolish and alert sounds' },
  {
    id: 'gear',
    label: 'Detailed shadows and highlights',
    hint: 'Switch off on a slow computer',
  },
  { id: 'dayNight', label: 'Day/night cycle', hint: 'Off by default. Switch on for night to fall' },
  { id: 'showGrid', label: 'Tile grid', hint: 'Faint lines between tiles' },
]);

// Every known setting id, in the order the panel shows them.
export const SETTING_IDS = Object.freeze(SETTINGS_META.map((s) => s.id));

// Merge stored values over the defaults. Unknown keys and wrong types are
// dropped, so an old or hand-edited record cannot break the game.
export function loadSettings(storage) {
  const out = { ...DEFAULT_SETTINGS };
  let raw = null;
  try {
    raw = (storage || (typeof localStorage !== 'undefined' ? localStorage : null))?.getItem(SETTINGS_KEY);
  } catch {
    raw = null;
  }
  if (!raw) return out;
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!data || typeof data !== 'object') return out;
  for (const id of SETTING_IDS) {
    if (typeof data[id] === 'boolean') out[id] = data[id];
  }
  return out;
}

// Persist (best effort: storage may be unavailable or full).
export function saveSettings(settings, storage) {
  try {
    (storage || (typeof localStorage !== 'undefined' ? localStorage : null))?.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* keep running with in-memory settings */
  }
}

// True when every setting still has its default value (used by "Reset").
export function isDefaultSettings(settings) {
  return SETTING_IDS.every((id) => settings[id] === DEFAULT_SETTINGS[id]);
}
