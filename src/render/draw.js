// Public drawing API of the renderer. The sprites live in separate modules
// (see below); this file keeps the contracts the scene and the tests use:
//
//   drawTile(ctx, sx, sy, tile, zone, road, neighbors?)      tiles.js
//   drawTileShade(ctx, sx, sy, darkness)                      tiles.js
//   setGridVisible(on)  setDetail(on)  setAnimTime(t)         tiles.js
//   drawBuilding(ctx, sx, sy, b, opts)                        buildings.js
//   drawBuildingGlow(ctx, sx, sy, b, opts)  lit windows only   buildings.js
//   drawVehicle(ctx, sx, sy, agent, opts)                     vehicles.js
//   normalizeZone(zone)                                       palette.js
//
// Art direction: .agents/skills/pixel-art-iso/SKILL.md
export {
  drawTile, drawTileShade, setGridVisible, setAnimTime,
} from './tiles.js';
export { setDetail } from './geometry.js';
export { drawBuilding, drawBuildingGlow } from './buildings.js';
export { drawVehicle } from './vehicles.js';
export { normalizeZone } from './palette.js';
