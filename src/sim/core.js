// Shared constants and interfaces for Hexapolis.
// Everything here is DOM-free so it can be unit-tested with `npm test`.
//
// Module map (see PLAN.md for the full contracts):
//   src/sim/game.js     Game facade: city + clock + budget + commands (sim agent)
//   src/sim/city.js     City grid state, zoning, buildings, growth (sim agent)
//   src/sim/traffic.js  Vehicles/pedestrians moving on roads (traffic agent)
//   src/render/tiles.js Terrain tile + zone tint drawing (tiles agent)
//   src/render/sprites.js Building/vehicle sprites (tiles agent)
//   src/render/scene.js Canvas scene: camera, input, overlays, minimap (scene agent)
//   src/ui/hud.js       DOM HUD: toolbar, top bar, panels, toasts (ui agent)
//   src/audio/audio.js  WebAudio music + sfx (audio agent)
//   src/main.js         Bootstrap and main loop (queen)

export const MAP_W = 64;
export const MAP_H = 64;

// Isometric projection: tile (tx,ty) -> screen point at the CENTER of the
// tile diamond. The camera transform is applied by the scene, not here.
export const TILE_W = 64;
export const TILE_H = 32;

export function isoToScreen(tx, ty) {
  return { x: (tx - ty) * (TILE_W / 2), y: (tx + ty) * (TILE_H / 2) };
}

// Inverse of isoToScreen. Returns fractional tile coordinates; callers floor()
// them and bounds-check before indexing the grid.
export function screenToIso(sx, sy) {
  return {
    x: (sx / (TILE_W / 2) + sy / (TILE_H / 2)) / 2,
    y: (sy / (TILE_H / 2) - sx / (TILE_W / 2)) / 2,
  };
}

export const TICKS_PER_HOUR = 1;
export const TICKS_PER_DAY = 24;
export const TICKS_PER_MONTH = 24 * 30;

export const TILE = Object.freeze({
  WATER: 'water',
  GRASS: 'grass',
  FOREST: 'forest',
  SAND: 'sand',
  ROCK: 'rock',
  FLOWERS: 'flowers',
});

export const ZONE = Object.freeze({
  NONE: 'none',
  RESIDENTIAL: 'residential',
  COMMERCIAL: 'commercial',
  INDUSTRIAL: 'industrial',
});

export const ZONE_COLOR = Object.freeze({
  [ZONE.RESIDENTIAL]: '#3f9e4d',
  [ZONE.COMMERCIAL]: '#2f6fd0',
  [ZONE.INDUSTRIAL]: '#d2a018',
});

// Buildings that grow on zoned land, by zone and density (1..3).
export const ZONE_BUILDINGS = Object.freeze({
  [ZONE.RESIDENTIAL]: ['house', 'apartment', 'tower'],
  [ZONE.COMMERCIAL]: ['shop', 'office', 'mall'],
  [ZONE.INDUSTRIAL]: ['warehouse', 'factory', 'refinery'],
});

// Catalog of every building the game can place or grow.
//  w,h       footprint in tiles
//  kind      'zone' | 'power' | 'water' | 'service' | 'park'
//  cost/upkeep  money
//  power     supply (positive) or demand (negative) per month-tick; 0 = none
//  jobs      workers; population  residents (zone buildings only)
//  pollution 0..10 emitted; radius  service/power/water coverage in tiles
export const BUILDINGS = Object.freeze({
  house:     { name: 'House', kind: 'zone', zone: ZONE.RESIDENTIAL, w: 1, h: 1, density: 1, cost: 0, upkeep: 0, power: -1, jobs: 0, population: 8, pollution: 0 },
  apartment: { name: 'Apartment', kind: 'zone', zone: ZONE.RESIDENTIAL, w: 2, h: 2, density: 2, cost: 0, upkeep: 0, power: -4, jobs: 0, population: 40, pollution: 0 },
  tower:     { name: 'Tower', kind: 'zone', zone: ZONE.RESIDENTIAL, w: 2, h: 2, density: 3, cost: 0, upkeep: 0, power: -10, jobs: 0, population: 160, pollution: 0 },
  shop:      { name: 'Shop', kind: 'zone', zone: ZONE.COMMERCIAL, w: 1, h: 1, density: 1, cost: 0, upkeep: 0, power: -1, jobs: 6, population: 0, pollution: 0 },
  office:    { name: 'Office', kind: 'zone', zone: ZONE.COMMERCIAL, w: 2, h: 2, density: 2, cost: 0, upkeep: 0, power: -5, jobs: 40, population: 0, pollution: 0 },
  mall:      { name: 'Mall', kind: 'zone', zone: ZONE.COMMERCIAL, w: 3, h: 3, density: 3, cost: 0, upkeep: 0, power: -12, jobs: 120, population: 0, pollution: 0 },
  warehouse: { name: 'Warehouse', kind: 'zone', zone: ZONE.INDUSTRIAL, w: 1, h: 1, density: 1, cost: 0, upkeep: 0, power: -1, jobs: 12, population: 0, pollution: 2 },
  factory:   { name: 'Factory', kind: 'zone', zone: ZONE.INDUSTRIAL, w: 2, h: 2, density: 2, cost: 0, upkeep: 0, power: -6, jobs: 60, population: 0, pollution: 5 },
  refinery:  { name: 'Refinery', kind: 'zone', zone: ZONE.INDUSTRIAL, w: 3, h: 3, density: 3, cost: 0, upkeep: 0, power: -14, jobs: 150, population: 0, pollution: 8 },
  coal:      { name: 'Coal Plant', kind: 'power', w: 2, h: 2, cost: 3000, upkeep: 40, power: 120, jobs: 8, pollution: 6, radius: 14 },
  wind:      { name: 'Wind Turbine', kind: 'power', w: 1, h: 1, cost: 500, upkeep: 5, power: 30, jobs: 0, pollution: 0, radius: 10 },
  solar:     { name: 'Solar Farm', kind: 'power', w: 2, h: 2, cost: 1200, upkeep: 10, power: 60, jobs: 0, pollution: 0, radius: 12 },
  watertower:{ name: 'Water Tower', kind: 'water', w: 1, h: 1, cost: 600, upkeep: 8, power: -1, jobs: 2, radius: 12 },
  fire:      { name: 'Fire Station', kind: 'service', w: 2, h: 2, cost: 2500, upkeep: 30, power: -2, jobs: 10, service: 'fire', radius: 14 },
  police:    { name: 'Police Station', kind: 'service', w: 2, h: 2, cost: 2500, upkeep: 30, power: -2, jobs: 10, service: 'police', radius: 14 },
  school:    { name: 'School', kind: 'service', w: 2, h: 2, cost: 2000, upkeep: 20, power: -2, jobs: 12, service: 'school', radius: 12 },
  hospital:  { name: 'Hospital', kind: 'service', w: 3, h: 3, cost: 6000, upkeep: 60, power: -4, jobs: 30, service: 'health', radius: 14 },
  park:      { name: 'Park', kind: 'park', w: 2, h: 2, cost: 200, upkeep: 5, power: 0, jobs: 0, radius: 6 },
  plaza:     { name: 'Plaza', kind: 'park', w: 1, h: 1, cost: 100, upkeep: 1, power: 0, jobs: 0, radius: 4 },
  tree:      { name: 'Tree', kind: 'park', w: 1, h: 1, cost: 10, upkeep: 0, power: 0, jobs: 0, radius: 2 },
  // Waterfront: a promenade is laid on a bank tile next to water, a pier
  // stands on a water tile next to land (see WATER_RULES in city.js).
  promenade: { name: 'Promenade', kind: 'park', w: 1, h: 1, cost: 40, upkeep: 1, power: 0, jobs: 0, radius: 4, shore: 'land' },
  pier:      { name: 'Pier', kind: 'park', w: 1, h: 1, cost: 60, upkeep: 2, power: 0, jobs: 0, radius: 3, shore: 'water' },
  // San Francisco landmarks. kind 'landmark': one per city, unlocked by the
  // city's size (see UNLOCKS); each raises land value in its radius and adds
  // civic pride to happiness.
  coit:      { name: 'Coit Tower', kind: 'landmark', icon: '🗼', w: 1, h: 1, cost: 4000, upkeep: 20, power: -1, jobs: 4, radius: 8, pride: 2 },
  transamerica: { name: 'Transamerica Pyramid', kind: 'landmark', icon: '🕋', w: 2, h: 2, cost: 9000, upkeep: 40, power: -4, jobs: 60, radius: 10, pride: 3 },
  ferry:     { name: 'Ferry Building', kind: 'landmark', icon: '🏛️', w: 3, h: 1, cost: 14000, upkeep: 60, power: -3, jobs: 80, radius: 10, pride: 4 },
  paintedladies: { name: 'Painted Ladies', kind: 'landmark', icon: '🏘️', w: 2, h: 1, cost: 18000, upkeep: 80, power: -2, jobs: 10, radius: 8, pride: 4 },
  palace:    { name: 'Palace of Fine Arts', kind: 'landmark', icon: '🎭', w: 3, h: 2, cost: 30000, upkeep: 120, power: -3, jobs: 30, radius: 12, pride: 5 },
  salesforce: { name: 'Salesforce Tower', kind: 'landmark', icon: '🏙️', w: 3, h: 3, cost: 60000, upkeep: 300, power: -12, jobs: 400, radius: 14, pride: 8 },
});

// What the city must reach before a landmark can be built. Keys are
// landmark types; every listed condition must be met.
export const UNLOCKS = Object.freeze({
  transamerica: Object.freeze({ population: 300, jobs: 150 }),
  coit:         Object.freeze({ population: 600, jobs: 300 }),
  ferry:        Object.freeze({ population: 1200, jobs: 600, landmarks: 1 }),
  paintedladies: Object.freeze({ population: 2000, jobs: 1000, landmarks: 2 }),
  palace:       Object.freeze({ population: 4000, jobs: 2000, landmarks: 3 }),
  salesforce:   Object.freeze({ population: 8000, jobs: 5000, landmarks: 4 }),
});

// Landmarks in unlock order (easiest conditions first).
export const LANDMARKS = Object.freeze(['transamerica', 'coit', 'ferry', 'paintedladies', 'palace', 'salesforce']);

// Building eras: a zone building earns value while it stands and moves to
// the next era's look at minValue (and minDensity). Index = era.
export const ERAS = Object.freeze([
  Object.freeze({ id: '1890', label: '1890', minDensity: 1, minValue: 0 }),
  Object.freeze({ id: '1922', label: '1922', minDensity: 1, minValue: 400 }),
  Object.freeze({ id: '1940', label: '1940', minDensity: 1, minValue: 1200 }),
  Object.freeze({ id: '1980', label: '1980', minDensity: 2, minValue: 3000 }),
  Object.freeze({ id: '2000', label: '2000', minDensity: 2, minValue: 7000 }),
  Object.freeze({ id: '2026', label: '2026', minDensity: 3, minValue: 16000 }),
]);

// City managers (docs/managers-plan.md): a character the player appoints
// who builds the city in their own style (src/sim/managers.js). `salary`
// is paid every month and `fee` once when appointed; `refuses` lists what
// they never build, for the panel.
export const MANAGERS = Object.freeze([
  Object.freeze({
    id: 'moolah', name: 'Moolah', title: 'The tycoon', style: 'money',
    salary: 90, fee: 400,
    blurb: 'Money above all. Shops first, industry at the far edge, homes only when the jobs are there. Parks are statues, and statues do not pay rent.',
    refuses: 'parks, trees and landmarks',
  }),
  Object.freeze({
    id: 'blossom', name: 'Blossom', title: 'The showman', style: 'beauty',
    salary: 60, fee: 250,
    blurb: 'Beauty and fun first. Homes among trees, a plaza, parks and a promenade, and a landmark the day it unlocks. Industry may wait at the edge of the map.',
    refuses: 'coal, and industry next to homes',
  }),
  Object.freeze({
    id: 'boris', name: 'Boris', title: 'The Grid', style: 'grid',
    salary: 40, fee: 150,
    blurb: 'Everything in its place, on the grid. Identical blocks, pipes under every street, power at the corners. A crooked road offends him; he will ask before he straightens yours.',
    refuses: 'diagonal roads and anything off the grid',
  }),
  Object.freeze({
    id: 'prepper', name: 'Pat', title: 'The prepper', style: 'prepper',
    salary: 25, fee: 0,
    blurb: 'Something is coming, and Pat is ready. Extra power and water, towers and landmarks for the view, walls of industry. Savings are for people who are not prepared.',
    refuses: 'nothing; it may all be needed',
  }),
]);
export const MANAGER_IDS = Object.freeze(MANAGERS.map((m) => m.id));
export function managerSpec(id) { return MANAGERS.find((m) => m.id === id) || null; }

// Every landmark with its catalog entry and unlock condition, in unlock order.
export function landmarkSpecs() {
  return LANDMARKS.map((type) => ({ type, ...BUILDINGS[type], unlock: UNLOCKS[type] }));
}

export const ZONE_COST = Object.freeze({
  [ZONE.RESIDENTIAL]: 100,
  [ZONE.COMMERCIAL]: 150,
  [ZONE.INDUSTRIAL]: 100,
});
export const ROAD_COST = 10;
export const BRIDGE_COST = 80;      // per water tile of a bridge (road tool dragged straight across water)
export const PIPE_COST = 5;       // per new water pipe tile (game.layPipeLine)
export const BULLDOZE_COST = 5;
export const POWER_RADIUS = 10; // default coverage radius when catalog omits it
export const START_FUNDS = 20000;

// The loan (game.takeLoan): one at a time, taken when funds run low and
// repaid from the monthly budget. The payment is chosen so the loan is gone
// in LOAN_MONTHS: 12,000 over 24 months is exactly $500 a month.
export const LOAN_PRINCIPAL = 10000;   // what the city receives
export const LOAN_INTEREST = 0.2;      // 20%: the city pays back 12,000 in all
export const LOAN_TOTAL = LOAN_PRINCIPAL + Math.round(LOAN_PRINCIPAL * LOAN_INTEREST); // 12,000
export const LOAN_MONTHS = 24;
export const LOAN_PAYMENT = 500;       // per month, LOAN_TOTAL / LOAN_MONTHS
export const LOAN_THRESHOLD = 2000;    // the Loan button is offered below this

// Toolbar tools. 'kind' says how the scene turns drags into commands:
//   click   single tile command        rect   drag a rectangle
//   line    drag a straight line       pan    camera drag (no command)
// 'key' is the keyboard shortcut shown on the toolbar button (lowercase;
// the scene matches it case-insensitively). Keys are stable: they do not
// depend on the tool's position in this list.
export const TOOLS = Object.freeze([
  { id: 'inspect', label: 'Inspect', icon: '🔍', kind: 'click', cost: 0, key: '1' },
  { id: 'bulldoze', label: 'Bulldoze', icon: '⛏️', kind: 'rect', cost: BULLDOZE_COST, key: '2' },
  { id: 'road', label: 'Road', icon: '🛣️', kind: 'line', cost: ROAD_COST, key: '3' },
  { id: 'pipe', label: 'Water Pipe', icon: '🔧', kind: 'line', cost: PIPE_COST, key: '4' },
  { id: 'zone-residential', label: 'Zone Homes', icon: '🏠', kind: 'rect', zone: ZONE.RESIDENTIAL, cost: ZONE_COST[ZONE.RESIDENTIAL], key: 'r' },
  { id: 'zone-commercial', label: 'Zone Shops', icon: '🏬', kind: 'rect', zone: ZONE.COMMERCIAL, cost: ZONE_COST[ZONE.COMMERCIAL], key: 'c' },
  { id: 'zone-industrial', label: 'Zone Industry', icon: '🏭', kind: 'rect', zone: ZONE.INDUSTRIAL, cost: ZONE_COST[ZONE.INDUSTRIAL], key: 'i' },
  { id: 'place-coal', label: 'Coal Plant', icon: '⚡', kind: 'click', building: 'coal', cost: BUILDINGS.coal.cost, key: 'l' },
  { id: 'place-wind', label: 'Wind Turbine', icon: '🌬️', kind: 'click', building: 'wind', cost: BUILDINGS.wind.cost, key: 'n' },
  { id: 'place-solar', label: 'Solar Farm', icon: '☀️', kind: 'click', building: 'solar', cost: BUILDINGS.solar.cost, key: 'o' },
  { id: 'place-watertower', label: 'Water Tower', icon: '💧', kind: 'click', building: 'watertower', cost: BUILDINGS.watertower.cost, key: 't' },
  { id: 'place-fire', label: 'Fire Station', icon: '🚒', kind: 'click', building: 'fire', cost: BUILDINGS.fire.cost, key: 'f' },
  { id: 'place-police', label: 'Police', icon: '🚓', kind: 'click', building: 'police', cost: BUILDINGS.police.cost, key: 'p' },
  { id: 'place-school', label: 'School', icon: '🏫', kind: 'click', building: 'school', cost: BUILDINGS.school.cost, key: 'k' },
  { id: 'place-hospital', label: 'Hospital', icon: '🏥', kind: 'click', building: 'hospital', cost: BUILDINGS.hospital.cost, key: 'h' },
  { id: 'place-park', label: 'Park', icon: '🌳', kind: 'click', building: 'park', cost: BUILDINGS.park.cost, key: 'g' },
  { id: 'place-plaza', label: 'Plaza', icon: '⛲', kind: 'click', building: 'plaza', cost: BUILDINGS.plaza.cost, key: 'z' },
  { id: 'place-tree', label: 'Tree', icon: '🌲', kind: 'click', building: 'tree', cost: BUILDINGS.tree.cost, key: 'e' },
  // Waterfront (keys b and j: free letters near the park tools).
  { id: 'place-promenade', label: 'Promenade', icon: '🚶', kind: 'click', building: 'promenade', cost: BUILDINGS.promenade.cost, key: 'b' },
  { id: 'place-pier', label: 'Pier', icon: '⛵', kind: 'click', building: 'pier', cost: BUILDINGS.pier.cost, key: 'j' },
  // Landmarks: one tool per landmark, in unlock order (keys 5-9 and 0).
  { id: 'place-transamerica', label: 'Pyramid', icon: '🕋', kind: 'click', building: 'transamerica', cost: BUILDINGS.transamerica.cost, key: '5' },
  { id: 'place-coit', label: 'Coit Tower', icon: '🗼', kind: 'click', building: 'coit', cost: BUILDINGS.coit.cost, key: '6' },
  { id: 'place-ferry', label: 'Ferry Bldg', icon: '🏛️', kind: 'click', building: 'ferry', cost: BUILDINGS.ferry.cost, key: '7' },
  { id: 'place-paintedladies', label: 'Painted Ladies', icon: '🏘️', kind: 'click', building: 'paintedladies', cost: BUILDINGS.paintedladies.cost, key: '8' },
  { id: 'place-palace', label: 'Palace of Fine Arts', icon: '🎭', kind: 'click', building: 'palace', cost: BUILDINGS.palace.cost, key: '9' },
  { id: 'place-salesforce', label: 'Salesforce Tower', icon: '🏙️', kind: 'click', building: 'salesforce', cost: BUILDINGS.salesforce.cost, key: '0' },
]);

// The tool a keyboard key selects (case-insensitive), or null.
export function toolForKey(key) {
  if (typeof key !== 'string' || key.length !== 1) return null;
  const k = key.toLowerCase();
  return TOOLS.find((t) => t.key === k) || null;
}

// Deterministic RNG (mulberry32). Simulation code must use this instead of
// Math.random so a seed reproduces the same city.
export function makeRng(seed) {
  let a = seed >>> 0;
  const rng = function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // The internal state, for saving: rng.state() and rng.setState(s).
  rng.state = () => a;
  rng.setState = (s) => { a = s >>> 0; };
  return rng;
}

// Minimal event emitter shared by sim, UI and audio.
export class EventBus {
  constructor() { this.map = new Map(); }
  on(type, fn) {
    if (!this.map.has(type)) this.map.set(type, new Set());
    this.map.get(type).add(fn);
    return () => this.off(type, fn);
  }
  off(type, fn) { this.map.get(type)?.delete(fn); }
  emit(type, payload) {
    for (const fn of this.map.get(type) || []) fn(payload);
    for (const fn of this.map.get('*') || []) fn({ type, payload });
  }
}

// Standard game events (payload shapes are documented in PLAN.md):
//   'built'      { type, x, y }        a building appeared
//   'demolished' { type, x, y }        a building was removed
//   'month'      { month, year, report } monthly budget report
//   'alert'      { text, level }       level: 'info' | 'warn' | 'bad'
//   'levelup'    { type, x, y }        a zoned building grew to a new density
//   'tool'       { tool }              active tool changed (UI -> scene)
