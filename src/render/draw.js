// Public drawing API of the renderer (low poly isometric art). The sprites
// live in separate modules; this file keeps the contracts the scene and the
// tests use:
//
//   drawTile(ctx, sx, sy, tile, zone, road, neighbors?)      tiles.js
//   drawTileShade(ctx, sx, sy, darkness)                      tiles.js
//   drawPipe(ctx, sx, sy, neighbors, underRoad?)              tiles.js
//   drawBridge(ctx, sx, sy, neighbors)                       tiles.js
//   drawBridgeWater(ctx, sx, sy, neighbors)  reflection      tiles.js
//   drawBridgeRampFoot(ctx, sx, sy, neighbors)  ramp's foot  tiles.js
//   drawRoadMarks(ctx, sx, sy, neighbors)  lane markings     tiles.js
//   setGridVisible(on)  setAnimTime(t)  setDetail(on)         tiles.js
//   setPixelRatio(dpr)  display px per CSS px, for the tile LOD   tiles.js
//   drawBuilding(ctx, sx, sy, b, opts)                        buildings.js
//   drawBuildingGlow(ctx, sx, sy, b, opts)  lit windows only  buildings.js
//   drawVehicle(ctx, sx, sy, agent, opts)                     vehicles.js
//   normalizeZone(zone)                                       palette.js
//
// Art direction: .agents/skills/lowpoly-iso/SKILL.md
export {
  drawTile, drawTileShade, drawPipe, drawRoadMarks, drawBridge, drawBridgeWater, drawBridgeRampFoot, setGridVisible, setAnimTime, setDetail, setPixelRatio, setMap, drawNightTint,
} from './tiles.js';
export { drawBuilding, drawBuildingGlow } from './buildings.js';
export { drawVehicle, drawVehicleGlow } from './vehicles.js';
export { normalizeZone } from './palette.js';
