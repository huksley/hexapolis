// Palette — the one shared colour list of the renderer, shared by tiles,
// buildings and vehicles. Art direction: .agents/skills/lowpoly-iso/SKILL.md
// ("Palette"): muted, slightly desaturated, three tones per material, light
// from the upper left.
//
// Every opaque colour the game draws is one of PALETTE_COLORS or a shade of
// one (lowpoly.js face shading); shadows, the night tint, smoke, steam and
// the tile grid are translucent (TRANSLUCENT).
import { ZONE, ZONE_COLOR } from '../sim/core.js';

export const PALETTE = Object.freeze({
  // ground
  grass: '#8fcf6f', grassLight: '#9bd97b', grassAlt: '#86c666', grassDark: '#79b85c',
  forest: '#5fa857', forestDark: '#4f9448', forestLight: '#74b868',
  sand: '#e9dca8', sandDark: '#d9c98e',
  rock: '#b4b7bd', rockDark: '#96999f', rockLight: '#c8cbd0',
  water: '#4f9fe0', waterDark: '#3f8ccc', waterDeep: '#3579b5', wave: '#8cccf2',
  // built
  road: '#4a4e57', curb: '#d8d6cf', lane: '#f2d16b',
  pavement: '#c9c4b8', pavementDark: '#b3ae a2'.replace(' ', ''),
  roofRed: '#d9855f', roofRedDark: '#b86a47', roofBlue: '#5b6570', roofBlueDark: '#464e57',
  wallCream: '#f1e6d2', wallCreamMid: '#e2d5bd', wallCreamShade: '#c8baa0',
  wallWhite: '#f7f3ea', wallWhiteMid: '#e4dfd5', wallWhiteShade: '#c9c4b9',
  brick: '#c96f5a', brickDark: '#a85743', brickShade: '#8a4635',
  glass: '#9fd0ea', glassDim: '#84b2cc', glassDark: '#5f88a8',
  windowLit: '#ffd98a', windowDark: '#3a4b63',
  steel: '#aeb6bf', steelDark: '#8a929b',
  wood: '#a98a62', // decks, boardwalks and jetty planks by the water
  bridgeDeck: '#5a5e66', bridgeDeckDark: '#4e525a', // the slab of a bridge, a step lighter than asphalt
  bridgeWall: '#b9b4a9', bridgeWallDark: '#a39e93', // deck sides, abutments, piers (concrete)
  bridgeRail: '#c9c4b8', bridgeRailDark: '#9a958a', bridgeRailLight: '#d9d5cb', // railings along the deck
  bridgePier: '#9d9890', // piers standing in the water
  waterLight: '#6fb3ea', // shallows around piers, the deck's reflection
  pipeGlow: '#bfe9ff', pipeGlowEdge: '#e6f6ff', // pipe network outlined while the pipe tool is selected
  pipeDry: '#e2a86e', pipeDryEdge: '#f6dfc0', // the outline of a pipe that carries no water
  gold: '#e3b94f', goldDark: '#bf9637',
  copper: '#5fa58c', copperDark: '#4a8672',
  foliage: '#4f9f4a', foliageDark: '#3d8a3d', foliageLight: '#6fbf5e', trunk: '#7a5539',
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
  shadow: 'rgba(20,30,50,0.18)',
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
