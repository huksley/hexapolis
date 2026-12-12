// Palette — part of the renderer split out of draw.js (see draw.js for
// the public contracts). Colours shared by tiles, buildings and vehicles.
import { ZONE, ZONE_COLOR } from '../sim/core.js';
// Palette
// ---------------------------------------------------------------------------

export const C = {
  water: '#3f7fc4',
  wave: '#9ccdee',
  grass: '#6db04e',
  grassAlt: '#63a447',
  forest: '#4b8c3d',
  forestDark: '#2f6e2c',
  forestLight: '#5aa34a',
  sand: '#e3d39a',
  sandDark: '#cdbb80',
  rock: '#9aa0a8',
  rockLight: '#bcc1c7',
  rockDark: '#6f767e',
  flowers: ['#f26d7d', '#ffd84a', '#ffffff', '#f79a3e', '#c77dff'],
  outline: 'rgba(0,0,0,0.18)',
  curb: '#8f949b',
  asphalt: '#4a4d55',
  lane: '#f2d14b',
  shadow: 'rgba(20,30,20,0.28)',
  glass: '#a9cfe6',
  glassDim: '#8ea3b1',
  windowLit: '#ffd97a',
  windowDark: '#2a3140',
  trunk: '#6b4a2b',
};
export const SIGN_COLORS = ['#d8433b', '#2f8f5b', '#e0a52d', '#3a7bd5'];
export const CAR_COLORS = ['#d93a2b', '#2f6fd0', '#f2c230', '#f2f2f2', '#8c949c', '#3fae5a', '#1f2a36'];
export const PED_COLORS = ['#e04a3a', '#3a7bd5', '#f0b429', '#8e44ad', '#2e8b57', '#f2f2f2'];
export const SMOKE = ['rgba(120,125,130,0.55)', 'rgba(140,145,150,0.42)', 'rgba(160,165,170,0.3)', 'rgba(180,185,190,0.18)'];
export const STEAM = ['rgba(245,248,250,0.75)', 'rgba(245,248,250,0.6)', 'rgba(245,248,250,0.42)', 'rgba(245,248,250,0.22)'];

// Zone id (1 residential, 2 commercial, 3 industrial) -> zone string.
export const ZONE_BY_ID = { 1: ZONE.RESIDENTIAL, 2: ZONE.COMMERCIAL, 3: ZONE.INDUSTRIAL };

// Translucent zone tints, derived from ZONE_COLOR at load time.
export const ZONE_TINT = {};
for (const z of Object.values(ZONE)) {
  if (ZONE_COLOR[z]) ZONE_TINT[z] = hexToRgba(ZONE_COLOR[z], 0.3);
}

// Night tile shades, quantized so no color string is built per tile.
export const SHADE = [];
for (let i = 0; i <= 20; i++) SHADE.push('rgba(8,12,36,' + (i / 20 * 0.62).toFixed(3) + ')');

export function hexToRgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
}

// Resolve the `zone` argument: 0 / null / undefined / ZONE.NONE -> null;
// 1|2|3 -> the matching ZONE string; a known ZONE string is returned as-is.
export function normalizeZone(zone) {
  if (!zone || zone === ZONE.NONE) return null;
  if (typeof zone === 'number') return ZONE_BY_ID[zone] || null;
  if (typeof zone === 'string' && ZONE_COLOR[zone]) return zone;
  return null;
}
