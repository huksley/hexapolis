// Road vehicles and pedestrians. Pure data: the sim calls update(dt) with dt
// in SECONDS, the scene reads this.agents and draws each one.
//
// Agent shape (PLAN.md §Traffic):
//   { id, x, y, kind, dir, tx, ty, speed, stuck }
//   x,y     float tile coordinates; always on the line between two adjacent
//           road-tile centres, or on a centre itself
//   kind    'car' | 'truck' | 'ped'
//   dir     0=N, 1=E, 2=S, 3=W (tile y grows southward, so N is -y)
//   tx,ty   tile the agent is heading to (integers)
//   speed   nominal speed in tiles per second
//   stuck   seconds the agent has been blocked without moving
// Extra bookkeeping fields (px,py = tile it came from, age, life, turns,
// slowed) are internal; the renderer only needs x, y, kind and dir.
//
// Design: no pathfinding. An agent moves from tile centre to tile centre and
// decides locally where to go next: straight if possible, otherwise a random
// road neighbour, never backwards unless the tile is a dead end. Vehicles wait
// behind same-direction traffic and slow down for pedestrians on the road,
// which is what the congestion statistic measures. Agents are recycled at dead
// ends, when stuck, or after a long life, and respawned (a few per update)
// while the count is below targetCount.
import { MAP_W, MAP_H, makeRng } from './core.js';

// Direction vectors, indexed by dir (0=N, 1=E, 2=S, 3=W).
const DX = [0, 1, 0, -1];
const DY = [-1, 0, 1, 0];

const MAX_AGENTS = 150;      // hard cap on the agent count
const PED_SHARE = 1 / 7;     // about 1 pedestrian per 6 cars
const TRUCK_SHARE = 0.2;     // about 1 truck per 5 vehicles
const SPEED = { car: 2.0, truck: 1.25, ped: 0.55 }; // tiles per second
const STRAIGHT_BIAS = 0.7;   // chance to keep going straight at a junction
const PED_TURN_BACK = 0.25;  // chance a pedestrian turns around to amble back
const FOLLOW_GAP = 0.75;     // tiles: wait behind a same-direction vehicle
const PED_SLOW = 0.4;        // speed factor near a pedestrian on the road
const LIFETIME = 150;        // seconds: agents recycle after about this long
const STUCK_LIMIT = 2.5;     // seconds without moving before a respawn
const SCAN_INTERVAL = 1;     // seconds between pedestrian-site scans

export class TrafficSystem {
  constructor(city) {
    this.city = city;
    this.agents = [];
    this.congestion = 0; // 0..1: share of agents currently slowed or stuck
    this.rng = makeRng(city && city.seed); // deterministic: same seed, same traffic
    this.time = 0;       // simulated seconds since construction
    this._nextId = 1;
    this._roadTiles = []; // indices of road tiles, refreshed every update
    this._pedTiles = [];  // road tiles next to a building (pedestrian spawn sites)
    this._occ = new Map(); // tile index -> agents on that tile (this update)
    this._scanAt = -Infinity;
    this._scanRoads();
    this._scanPedTiles();
  }

  // Target agent count: population/12 plus 4 once any road exists, capped.
  // Without roads nobody can drive or walk, so the target is 0.
  get targetCount() {
    if (!this._roadTiles.length) return 0; // without roads nobody can move
    const pop = Math.max(0, Math.floor(Number(this.city.population) || 0));
    return Math.min(MAX_AGENTS, Math.floor(pop / 12) + 4);
  }

  // Advance the simulation by dt seconds. Cheap by construction: every agent
  // does O(1) work per update and the agent count is capped at MAX_AGENTS.
  update(dt) {
    dt = Number(dt);
    if (!(dt > 0)) return; // paused or garbage: nothing to do
    if (dt > 0.5) dt = 0.5; // never jump far in one step
    this.time += dt;

    this._scanRoads(); // one typed-array pass (~3us): keeps targetCount honest
    if (this.time - this._scanAt >= SCAN_INTERVAL) this._scanPedTiles();
    this._buildOccupancy();
    this._spawnToTarget();
    this._trimToTarget();

    const agents = this.agents;
    for (let i = agents.length - 1; i >= 0; i--) {
      const a = agents[i];
      a.age += dt;
      if (a.age > a.life) { // long life: recycle
        agents.splice(i, 1);
        continue;
      }
      if (!this._step(a, dt)) { // dead end or trapped: recycle
        agents.splice(i, 1);
        continue;
      }
      if (a.stuck > STUCK_LIMIT) { // blocked far too long: respawn elsewhere
        agents.splice(i, 1);
      }
    }

    let slowed = 0;
    for (const a of agents) if (a.slowed) slowed++;
    this.congestion = agents.length ? slowed / agents.length : 0;
  }

  // ---------------------------------------------------------------- private

  _isRoad(x, y) {
    if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) return false;
    return this.city.road[y * MAP_W + x] > 0;
  }

  // Refresh the list of road tiles and of road tiles next to buildings.
  // One pass over the map, at most once per SCAN_INTERVAL.
  // Indices of all road tiles. One pass over the road array per update so
  // targetCount and spawning always see the live road network.
  _scanRoads() {
    const road = this.city.road || [];
    const roadTiles = [];
    for (let i = 0; i < road.length && i < MAP_W * MAP_H; i++) {
      if (road[i] > 0) roadTiles.push(i);
    }
    this._roadTiles = roadTiles;
  }

  // Road tiles next to a building: where pedestrians appear. Rebuilt once a
  // second because it walks the building list.
  _scanPedTiles() {
    this._scanAt = this.time;
    // Tiles occupied by buildings, so a road tile can test "next to a
    // building" in O(1) instead of scanning the building list.
    const built = new Set();
    for (const b of this.city.buildings || []) {
      const w = b.w || 1, h = b.h || 1;
      for (let y = b.y; y < b.y + h; y++) {
        for (let x = b.x; x < b.x + w; x++) built.add(y * MAP_W + x);
      }
    }
    const pedTiles = [];
    for (const idx of this._roadTiles) {
      const x = idx % MAP_W, y = (idx / MAP_W) | 0;
      for (let d = 0; d < 4; d++) {
        if (built.has((y + DY[d]) * MAP_W + x + DX[d])) { pedTiles.push(idx); break; }
      }
    }
    this._pedTiles = pedTiles;
  }

  // Tile index -> agents standing on that tile, rebuilt every update.
  _buildOccupancy() {
    const occ = this._occ;
    occ.clear();
    for (const a of this.agents) {
      const key = Math.round(a.y) * MAP_W + Math.round(a.x);
      const bucket = occ.get(key);
      if (bucket) bucket.push(a); else occ.set(key, [a]);
    }
  }

  // Road neighbours of a tile, as direction indices.
  _roadDirs(x, y) {
    const dirs = [];
    for (let d = 0; d < 4; d++) {
      if (this._isRoad(x + DX[d], y + DY[d])) dirs.push(d);
    }
    return dirs;
  }

  _spawnToTarget() {
    const need = this.targetCount - this.agents.length;
    if (need <= 0) return;
    // A few per update keeps the work bounded; a larger deficit fills faster
    // so a growing city does not wait for its traffic.
    const n = Math.min(need, 2 + Math.ceil(need / 6));
    for (let i = 0; i < n; i++) this._spawnOne();
  }

  // Remove the oldest agents when the target shrinks (population dropped or
  // roads were bulldozed). Same pacing as spawning.
  _trimToTarget() {
    const excess = this.agents.length - this.targetCount;
    if (excess <= 0) return;
    const n = Math.min(excess, 2 + Math.ceil(excess / 6));
    this.agents.sort((a, b) => b.age - a.age);
    this.agents.length -= n;
  }

  _spawnOne() {
    const kind = this._neededKind();
    // Pedestrians start next to buildings when the city has any, otherwise
    // they just walk along the roads.
    const sites = kind === 'ped' && this._pedTiles.length ? this._pedTiles : this._roadTiles;
    if (!sites.length) return null;

    for (let attempt = 0; attempt < 8; attempt++) {
      const idx = sites[(this.rng() * sites.length) | 0];
      const x = idx % MAP_W, y = (idx / MAP_W) | 0;
      if (!this._isRoad(x, y)) continue; // stale list: road was bulldozed
      const dirs = this._roadDirs(x, y);
      if (!dirs.length) continue; // isolated tile: nowhere to walk to
      const bucket = this._occ.get(idx);
      if (bucket && bucket.length) continue; // tile already taken
      const dir = dirs[(this.rng() * dirs.length) | 0];
      const agent = {
        id: this._nextId++,
        x, y,
        kind,
        dir,
        tx: x + DX[dir],
        ty: y + DY[dir],
        speed: SPEED[kind] * (0.85 + this.rng() * 0.3),
        stuck: 0,
        // internal bookkeeping
        px: x, py: y, // tile the agent came from
        age: 0,
        life: LIFETIME * (0.7 + this.rng() * 0.6),
        turns: 0, // turn-arounds at dead ends
        slowed: false,
      };
      this.agents.push(agent);
      return agent;
    }
    return null;
  }

  // Which kind the next agent should be: the one furthest below its share of
  // the target. Vehicles are recycled at dead ends far more often than
  // pedestrians, so a plain random roll would let pedestrians pile up; this
  // keeps the mix at about 1 pedestrian per 6 vehicles, 1 truck per 5 vehicles.
  _neededKind() {
    const target = this.targetCount;
    const want = {
      ped: target * PED_SHARE,
      truck: target * (1 - PED_SHARE) * TRUCK_SHARE,
      car: 0,
    };
    want.car = target - want.ped - want.truck;
    const have = { car: 0, truck: 0, ped: 0 };
    for (const a of this.agents) have[a.kind]++;
    let best = 'car', bestDeficit = -Infinity;
    for (const kind of ['car', 'truck', 'ped']) {
      const deficit = want[kind] - have[kind];
      if (deficit > bestDeficit + 1e-9) { best = kind; bestDeficit = deficit; }
    }
    return best;
  }

  // Move one agent for dt seconds. Returns false when it should be recycled.
  _step(a, dt) {
    // The road ahead was bulldozed: turn back to the tile we came from.
    if (!this._isRoad(a.tx, a.ty)) {
      if (!this._isRoad(a.px, a.py)) return false;
      a.tx = a.px; a.ty = a.py;
      a.dir = (a.dir + 2) % 4;
    }

    const factor = this._speedFactor(a);
    if (factor <= 0) { // waiting behind traffic
      a.stuck += dt;
      a.slowed = true;
      return true;
    }
    a.stuck = 0;
    a.slowed = factor < 1;

    let budget = a.speed * factor * dt; // tiles to travel this update
    for (let guard = 0; budget > 1e-9 && guard < 8; guard++) {
      const dx = a.tx - a.x, dy = a.ty - a.y;
      const dist = Math.hypot(dx, dy);
      if (dist > budget) {
        a.x += (dx / dist) * budget;
        a.y += (dy / dist) * budget;
        return true;
      }
      // Arrived at the tile centre: pick the next tile and keep going.
      a.x = a.tx; a.y = a.ty;
      budget -= dist;
      if (!this._pickNext(a)) return false; // dead end or trapped
    }
    return true;
  }

  // How much of its nominal speed the agent may use this update.
  // 0 = wait, 1 = free road. Only vehicles interact; pedestrians wander freely.
  _speedFactor(a) {
    if (a.kind === 'ped') return 1;
    const bucket = this._occ.get(a.ty * MAP_W + a.tx);
    if (!bucket) return 1;
    const fx = DX[a.dir], fy = DY[a.dir]; // unit vector of travel
    const tx = a.tx, ty = a.ty;
    let ped = false;
    for (const b of bucket) {
      if (b === a) continue;
      if (b.kind === 'ped') { ped = true; continue; }
      // Only same-direction traffic ahead of us blocks us; oncoming vehicles
      // pass on their own side of the road.
      if (b.dir !== a.dir) continue;
      // "Ahead" = closer to the target tile than we are, on our side of it.
      // Without this test two cars approaching the same dead end would each
      // see the other on the target tile and wait forever.
      const ahead = (b.x - a.x) * fx + (b.y - a.y) * fy;
      if (ahead <= 1e-6) continue;
      if ((tx - b.x) * fx + (ty - b.y) * fy < -1e-6) continue; // b is past the target
      if (Math.hypot(b.x - a.x, b.y - a.y) < FOLLOW_GAP) return 0;
    }
    return ped ? PED_SLOW : 1;
  }

  // Choose the next tile for an agent standing on a tile centre.
  // Returns false when the agent has nowhere to go and should be recycled.
  _pickNext(a) {
    const cx = Math.round(a.x), cy = Math.round(a.y);
    const back = (a.dir + 2) % 4;
    const canBack = this._isRoad(cx + DX[back], cy + DY[back]);

    // Pedestrians amble: sometimes turn around just to wander back.
    if (a.kind === 'ped' && canBack && this.rng() < PED_TURN_BACK) {
      this._headTo(a, cx, cy, back);
      return true;
    }

    const opts = []; // road neighbours, never the tile we came from
    for (let d = 0; d < 4; d++) {
      if (d !== back && this._isRoad(cx + DX[d], cy + DY[d])) opts.push(d);
    }
    if (opts.length > 0) {
      let d;
      if (opts.includes(a.dir) && this.rng() < STRAIGHT_BIAS) d = a.dir;
      else d = opts[(this.rng() * opts.length) | 0];
      this._headTo(a, cx, cy, d);
      return true;
    }

    // Dead end: turn around once; recycle if we end up here again so the
    // agent does not ping-pong forever on a stub road.
    if (canBack) {
      if (a.kind !== 'ped' && a.turns >= 1) return false;
      a.turns++;
      this._headTo(a, cx, cy, back);
      return true;
    }
    return false; // isolated tile: trapped
  }

  _headTo(a, cx, cy, d) {
    a.px = cx; a.py = cy;
    a.dir = d;
    a.tx = cx + DX[d];
    a.ty = cy + DY[d];
  }
}
