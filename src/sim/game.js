// STUB — owned by the sim agent. See PLAN.md §3.
// Game facade over a City: clock, fixed-step loop, commands from the UI.
// No DOM; the main loop in src/main.js calls game.update(dtMs).
import { createCity } from './city.js';

export class Game {
  constructor({ seed = 1, bus } = {}) {
    this.bus = bus;
    this.city = createCity(seed);
    this.speed = 1; // 0 paused, 1, 2, 3 = fast
  }

  update(dtMs) {}

  // Commands (return true if applied). The scene dispatches these.
  zoneRect(x, y, w, h, zone) { return false; }
  zoneLine(x0, y0, x1, y1, zone) { return false; }
  buildRoadLine(x0, y0, x1, y1) { return false; }
  placeBuilding(type, x, y) { return false; }
  bulldozeRect(x, y, w, h) { return false; }
  setSpeed(n) { this.speed = n; }
  togglePause() {}
}
