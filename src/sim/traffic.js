// STUB — owned by the sim agent. See PLAN.md §3.
// Road vehicles and pedestrians. Pure data; the renderer draws them.
// Each agent: { id, x, y, kind, dir, speed, tx, ty, progress }
//   x,y     tile coordinates (float) of the agent's position
//   kind    'car' | 'truck' | 'ped'
//   dir     0=N,1=E,2=S,3=W  (tile direction of travel)
//   tx,ty   next tile it is heading toward
//   speed   tiles per second
//   path    optional array of {x,y} waypoints (traffic agent may drop it)
export class TrafficSystem {
  constructor(city) { this.city = city; this.agents = []; }

  // Advance by dt seconds. Must stay cheap: cap agents, pool them, and
  // respawn near the visible camera when the scene provides a focus.
  update(dt) {}

  // Target population scaled by city.population; keeps the streets lively.
  get targetCount() { return Math.min(120, Math.floor(this.city.population / 10) + (this.city.road.some((v) => v) ? 3 : 0)); }
}
