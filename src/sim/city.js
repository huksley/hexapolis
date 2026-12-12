// STUB — owned by the sim agent. See PLAN.md §3 for the full contract.
// Creates the initial city: terrain map, zones, roads, buildings, budget.
// Pure data + methods only: no DOM, no renderer imports.
import { MAP_W, MAP_H, TILE } from './core.js';

export function createCity(seed = 1) {
  return {
    seed,
    terrain: new Array(MAP_W * MAP_H).fill(TILE.GRASS),
    zone: new Uint8Array(MAP_W * MAP_H),
    road: new Uint8Array(MAP_W * MAP_H),
    water: new Uint8Array(MAP_W * MAP_H), // 1 where a water pipe exists
    buildings: [], // { id, type, x, y, w, h, density, powered, watered, ... }
    funds: 20000,
    population: 0,
    jobs: 0,
    happiness: 60,
    power: { supply: 0, demand: 0 },
    waterSupply: { supply: 0, demand: 0 },
    month: 0,
    year: 1,
    stats: { history: [] },
  };
}
