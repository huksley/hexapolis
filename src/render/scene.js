// STUB — owned by the scene agent. See PLAN.md §4.
// Owns the canvas, camera (pan/zoom), the render order, and input.
import { drawTile, drawBuilding } from './draw.js';
import { isoToScreen, TILE_W, TILE_H, MAP_W, MAP_H } from '../sim/core.js';

export class Scene {
  constructor(canvas, game, bus) {
    this.canvas = canvas;
    this.game = game;
    this.bus = bus;
    this.camera = { x: 0, y: 0, zoom: 1 };
    this.tool = 'inspect';
    this.hover = { x: -1, y: -1 };
    this.dragging = false;
  }

  setTool(tool) { this.tool = tool; }

  // Center the camera on a tile.
  centerOn(tx, ty) {
    const p = isoToScreen(tx, ty);
    this.camera.x = p.x;
    this.camera.y = p.y;
  }

  render() {}

  // Main loop calls this each frame; it renders and prunes hover state.
  frame(timeMs) { this.render(); }
}
