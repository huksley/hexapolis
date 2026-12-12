// Palette — the one shared colour list of the renderer, shared by tiles,
// buildings and vehicles. Art direction: .agents/skills/pixel-art-iso/SKILL.md
// ("Palette"): limited, warm, light from the upper left, 3 tones per material.
//
// Every opaque pixel the game draws is one of PALETTE_COLORS (the ground tiles
// are checked by test/palette.test.js). Only shadows, the night tint, smoke,
// steam and the tile grid are translucent (TRANSLUCENT).
import { ZONE, ZONE_COLOR } from '../sim/core.js';

export const PALETTE = Object.freeze({
  // ground
  grass: '#6ab04c', grassLight: '#7bc35a', grassAlt: '#5e9d42', grassDark: '#4e8a37',
  forest: '#3d7a3a', forestDark: '#356b33', forestLight: '#5a9a4f',
  sand: '#e8d5a3', sandDark: '#d9c28b',
  rock: '#9a9a9a', rockDark: '#7d7d7d', rockLight: '#b5b5b5',
  water: '#4a90d9', waterDark: '#3d7fc2', waterDeep: '#2f6aa8', wave: '#9cc8ee',
  // built
  road: '#5b5b60', curb: '#77777c', lane: '#e9d56b',
  pavement: '#b9b4a8', pavementDark: '#a8a397',
  roofRed: '#b5453a', roofRedDark: '#8f342c', roofBlue: '#4f6f8f', roofBlueDark: '#3d5a75',
  wallCream: '#efe3c8', wallCreamMid: '#d6c8a8', wallCreamShade: '#b9ab8c',
  wallWhite: '#f7f3ea', wallWhiteMid: '#ddd8cd', wallWhiteShade: '#bfbab0',
  brick: '#a8453a', brickDark: '#8a372e', brickShade: '#6b2a23',
  glass: '#a9cfe6', glassDim: '#8ea3b1', glassDark: '#5d84a6',
  windowLit: '#ffd97a', windowDark: '#2a3140',
  steel: '#8d949c', steelDark: '#6b727a',
  gold: '#d8b24a', goldDark: '#b08c2e',
  copper: '#5f9a8c', copperDark: '#3f7468',
  foliage: '#3f8f3a', foliageDark: '#2f6f2c', trunk: '#6b4a2b',
  outline: '#1f1f26',
  // Zone strips and the HUD legend share these signal colours.
  zoneResidential: ZONE_COLOR[ZONE.RESIDENTIAL],
  zoneCommercial: ZONE_COLOR[ZONE.COMMERCIAL],
  zoneIndustrial: ZONE_COLOR[ZONE.INDUSTRIAL],
});

// Every opaque colour of the palette, as a Set for the tests.
export const PALETTE_COLORS = new Set(Object.values(PALETTE));

// The only translucent colours: ground shadows, the tile grid, the night
// tint (SHADE), smoke and steam.
export const C = Object.freeze({
  ...PALETTE,
  // Names kept from the first renderer so buildings.js and vehicles.js keep
  // working until their rework.
  asphalt: PALETTE.road,
  shadow: 'rgba(20,30,20,0.28)',
  grid: 'rgba(0,0,0,0.18)',
  // Flower dots on the FLOWERS tile, all palette colours.
  flowers: [PALETTE.roofRed, PALETTE.gold, PALETTE.wallWhite, PALETTE.copper],
});
export const TRANSLUCENT = new Set([C.shadow, C.grid]);

export const SIGN_COLORS = [PALETTE.roofRed, PALETTE.foliage, PALETTE.gold, PALETTE.roofBlue];
export const CAR_COLORS = [PALETTE.roofRed, PALETTE.roofBlue, PALETTE.gold, PALETTE.wallWhite, PALETTE.steel, PALETTE.foliage, PALETTE.windowDark];
export const PED_COLORS = [PALETTE.roofRed, PALETTE.roofBlue, PALETTE.gold, PALETTE.brickDark, PALETTE.foliage, PALETTE.wallWhite];
export const SMOKE = ['rgba(120,125,130,0.55)', 'rgba(140,145,150,0.42)', 'rgba(160,165,170,0.3)', 'rgba(180,185,190,0.18)'];
export const STEAM = ['rgba(245,248,250,0.75)', 'rgba(245,248,250,0.6)', 'rgba(245,248,250,0.42)', 'rgba(245,248,250,0.22)'];
for (const c of [...SMOKE, ...STEAM]) TRANSLUCENT.add(c);

// Zone id (1 residential, 2 commercial, 3 industrial) -> zone string.
export const ZONE_BY_ID = { 1: ZONE.RESIDENTIAL, 2: ZONE.COMMERCIAL, 3: ZONE.INDUSTRIAL };

// Zone strip colours (opaque, drawn as a 2 px strip along the upper edges).
export const ZONE_TINT = {
  [ZONE.RESIDENTIAL]: PALETTE.zoneResidential,
  [ZONE.COMMERCIAL]: PALETTE.zoneCommercial,
  [ZONE.INDUSTRIAL]: PALETTE.zoneIndustrial,
};

// Night tile tints, quantized so no color string is built per tile. A flat
// rgba(20,30,60,a) overlay per tile (skill: "Rendering").
export const SHADE = [];
for (let i = 0; i <= 20; i++) SHADE.push('rgba(20,30,60,' + ((i / 20) * 0.62).toFixed(3) + ')');
for (const s of SHADE) TRANSLUCENT.add(s);

// True when `color` (a fillStyle string) may be drawn by the renderer.
export function isAllowedColor(color) {
  return PALETTE_COLORS.has(color) || TRANSLUCENT.has(color);
}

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
