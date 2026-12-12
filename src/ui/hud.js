// STUB — owned by the UI agent. See PLAN.md §5.
// DOM-based HUD around the canvas: top bar, toolbar, panels, toasts.
export class Hud {
  constructor(root, game, bus) {
    this.root = root;
    this.game = game;
    this.bus = bus;
  }
  mount() {}
  update() {}
  setActiveTool(toolId) {}
  toast(text, level = 'info') {}
  destroy() {}
}
