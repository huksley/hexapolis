// Game facade for Hexapolis: city + clock + traffic + budget + the build
// commands the scene dispatches. No DOM (PLAN.md §3); the main loop calls
// game.update(dtMs) with a fixed real-time step and this class scales it by
// game.speed.
//
// Clock: TICKS_PER_DAY ticks (24) of 250 ms make one day at speed 1, so a day
// lasts 6 s and a 30-day month 3 minutes. A tick is one simulated hour.
//
// Commands return true when they changed anything. They only charge for the
// tiles or buildings they actually change, so a road dragged across existing
// road or a zone over water costs nothing for those tiles. When funds run
// out mid-drag the tiles that can still be paid for are applied and the rest
// are left untouched.
import {
  MAP_W, MAP_H, TICKS_PER_DAY, TICKS_PER_MONTH, BUILDINGS, ZONE_COST, ROAD_COST, BRIDGE_COST, PIPE_COST, BULLDOZE_COST,
  LANDMARKS, UNLOCKS, LOAN_PAYMENT, LOAN_MONTHS, managerSpec,
} from './core.js';
import {
  createCity, canBuildAt, placementProblem, placeBuilding, removeBuilding, recompute, growStep, monthlyBudget, zoneId, zoneName, waterNeed,
  lockedReason, landmarkUnlocked, loanRunning, makeLoan, payLoanMonth,
} from './city.js';
import { TrafficSystem } from './traffic.js';
import { MANAGER_STEP_DAYS, createManagerState, managerStep, noteUnpaidMonth } from './managers.js';

const TICK_MS = 250;
const MAX_CATCHUP_TICKS = 64;      // never simulate more than this per update() call
const MAX_RECT = 64 * 64;          // sanity cap on rect/line command sizes
const ALERT_COOLDOWN_MONTHS = 3;   // the same shortage is not re-announced every month
const LOW_FUNDS = 1000;

// Tiles between two tiles, inclusive, for roads, pipes and zone lines: the
// scene's drag preview shows the same tiles (scene.js imports this).
//
// A drag at an angle must leave a road that traffic and water can follow,
// and they only move between tiles that share an edge. So a diagonal step
// does not jump corner to corner: it goes through one of the two tiles
// between (an L-shaped step), and every tile on the line touches the next
// along an edge. Straight drags are unchanged. Which corner tile is used
// alternates along the line so the road looks like a staircase rather
// than a long run with a hook at the end.
export function lineTiles(x0, y0, x1, y1) {
  if (![x0, y0, x1, y1].every(Number.isFinite)) return [];
  x0 = Math.trunc(x0); y0 = Math.trunc(y0); x1 = Math.trunc(x1); y1 = Math.trunc(y1);
  const out = [];
  let x = x0, y = y0;
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let flip = false; // which corner the next diagonal step cuts through
  for (let guard = 0; guard <= (dx - dy) * 2 + 1; guard++) {
    const push = (px, py) => {
      if (px >= 0 && py >= 0 && px < MAP_W && py < MAP_H) out.push([px, py, py * MAP_W + px]);
    };
    push(x, y);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    const stepX = e2 >= dy, stepY = e2 <= dx;
    if (stepX && stepY) {
      // A diagonal step: through the tile on the x leg first or the y leg
      // first, so the two ends of the step share an edge with it.
      if (flip) { push(x, y + sy); } else { push(x + sx, y); }
      flip = !flip;
      err += dy + dx; x += sx; y += sy;
    } else {
      if (stepX) { err += dy; x += sx; }
      if (stepY) { err += dx; y += sy; }
    }
  }
  return out;
}

function inRect(tx, ty, x, y, w, h) {
  return tx >= x && ty >= y && tx < x + w && ty < y + h;
}

// Player-facing text for a landmark that is not available: `reason` is the
// value lockedReason() returns ('population' | 'jobs' | 'landmarks' | 'built'
// | 'unknown'); anything else reads as an unknown landmark.
export function landmarkLockedMessage(city, type, reason) {
  const spec = BUILDINGS[type];
  const unlock = UNLOCKS[type];
  if (!spec || !unlock || !city || reason === 'unknown') return 'That landmark is not available.';
  const name = spec.name;
  const count = (v) => (Number.isFinite(v) ? Math.round(v) : 0);
  switch (reason) {
    case 'population': return `${name} unlocks at ${unlock.population} residents (you have ${count(city.population)}).`;
    case 'jobs': return `${name} unlocks at ${unlock.jobs} jobs (you have ${count(city.jobs)}).`;
    case 'landmarks': return `${name} unlocks after building ${unlock.landmarks} landmark${unlock.landmarks === 1 ? '' : 's'}.`;
    case 'built': return `There can be only one ${name}.`;
    default: return 'That landmark is not available.';
  }
}

// Player-facing text for a placement problem.
export function placementMessage(problem, spec) {
  const name = spec?.name || spec?.label || spec?.id || 'Building';
  switch (problem) {
    case 'money': return `Not enough funds for ${name} (costs $${spec.cost}).`;
    case 'water': return `${name} cannot be built on water.`;
    case 'shore': return spec?.shore === 'water' ? `${name} needs water next to land.` : `${name} needs a bank next to water.`;
    case 'road': return `${name} needs a clear site: a road is in the way.`;
    case 'occupied': return `${name} needs a clear site: something is already built there.`;
    case 'edge': return `${name} does not fit at the edge of the map.`;
    default: return `${name} cannot be built there.`;
  }
}

// Does a pipe tile lie side by side with this lot? Water leaves a water
// tower only through a pipe next to its footprint (the WATER RULE in
// city.js); the corners of the lot do not count, and neither does a pipe
// farther away.
function touchesPipe(city, b) {
  for (let ty = b.y - 1; ty <= b.y + b.h; ty++) {
    const insideY = ty >= b.y && ty < b.y + b.h;
    for (let tx = b.x - 1; tx <= b.x + b.w; tx++) {
      if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) continue;
      const insideX = tx >= b.x && tx < b.x + b.w;
      if (insideX === insideY) continue; // inside the lot, or a corner tile
      if (city.water[ty * MAP_W + tx]) return true;
    }
  }
  return false;
}

// Why a water tower pumps nothing, as a line for the player; null when it
// works. A tower needs power of its own and a pipe beside its lot.
export function towerProblem(city, b) {
  if (b.abandoned) return null;
  if (!b.powered) return 'This water tower has no power, so it pumps nothing. Build a wind turbine or a power plant within its reach.';
  if (!touchesPipe(city, b)) return 'No pipe touches this water tower, so its water cannot flow. Lay a pipe on a tile beside it.';
  return null;
}

export class Game {
  constructor({ seed = 1, bus, starter = true } = {}) {
    this.bus = bus || null;
    this.city = createCity(seed, { starter });
    this.speed = 1;              // 0 paused, 1 normal, 2 fast, 3 fastest
    this.tick = 0;               // ticks (hours) since the start
    this.totalDays = 0;          // days since the start
    this.traffic = new TrafficSystem(this.city);
    this._acc = 0;               // fractional tick milliseconds carried over
    this._lastAlertMonth = {};   // alert key -> absolute month it was last raised
    this._announced = new Set();  // landmark types whose unlock was announced
  }

  // -------------------------------------------------------------------------
  // City managers (docs/managers-plan.md, docs/managers-sim.md)

  // The manager in office: { id, since, step, plan, unpaid, lastStep } or null.
  // The state lives on the city so it travels with the save; this getter is
  // the contract the HUD and the tests read.
  get manager() { return this.city.manager || null; }

  // Appoint a manager. Refused, with a toast saying why, when the id is not
  // in the catalog, the fee is not affordable or that manager is already in
  // office. Otherwise the fee is charged once, the tiles the player owns are
  // recorded (the manager builds around them), and any manager in office is
  // replaced.
  appointManager(id) {
    const city = this.city;
    const spec = managerSpec(id);
    if (!spec) {
      this._emit('toast', { text: 'There is no such manager.', level: 'warn' });
      return false;
    }
    if (city.manager?.id === id) {
      this._emit('toast', { text: `${spec.name} is already in office.`, level: 'warn' });
      return false;
    }
    if (city.funds < spec.fee) {
      this._emit('toast', { text: `Not enough funds to appoint ${spec.name} (fee $${spec.fee}).`, level: 'warn' });
      return false;
    }
    city.funds -= spec.fee;
    if (city.manager) this._emit('toast', { text: `${managerSpec(city.manager.id)?.name || 'The manager'} has left office.`, level: 'info' });
    city.manager = createManagerState(id, this.totalDays);
    this._protectPlayerTiles();
    this._emit('manager', { kind: 'appoint', id, text: `${spec.name} takes office.` });
    return true;
  }

  // Dismiss the manager in office. Returns true when there was one.
  dismissManager() {
    const city = this.city;
    if (!city.manager) return false;
    const spec = managerSpec(city.manager.id);
    city.manager = null;
    this._emit('manager', { kind: 'dismiss', text: `${spec?.name || 'The manager'} has been dismissed.` });
    return true;
  }

  // The tiles the player owns: everything zoned, roaded, piped or built at
  // the moment of appointment (the starter town counts as the player's). A
  // manager never builds on these; the tiles it changes itself are tracked
  // in city.managerTiles so its own earlier work stays editable for it.
  _protectPlayerTiles() {
    const city = this.city;
    const n = MAP_W * MAP_H;
    if (!city.managerTiles || city.managerTiles.length !== n) city.managerTiles = new Uint8Array(n);
    const owned = city.managerProtected;
    if (!owned || owned.length !== n) city.managerProtected = new Uint8Array(n);
    else owned.fill(0);
    for (let i = 0; i < n; i++) {
      if (city.managerTiles[i]) continue;
      if (city.zone[i] || city.road[i] || city.water[i] || city.footprint[i]) city.managerProtected[i] = 1;
    }
  }

  // -------------------------------------------------------------------------
  // Time

  get day() { return this.city.day; }
  get month() { return this.city.month; }
  get year() { return this.city.year; }

  setSpeed(n) {
    this.speed = Math.max(0, Math.min(3, Math.trunc(Number(n) || 0)));
    if (this.speed > 0) this._speedBeforePause = this.speed;
    return this.speed;
  }

  // Pausing remembers the speed so unpausing resumes it.
  togglePause() {
    this.speed = this.speed > 0 ? 0 : (this._speedBeforePause || 1);
    return this.speed;
  }

  // Advance the simulation by dtMs of real time, scaled by speed.
  update(dtMs) {
    const ms = Math.max(0, Number(dtMs) || 0) * this.speed;
    if (ms <= 0) return;
    this._acc += ms;
    let ticks = Math.floor(this._acc / TICK_MS);
    this._acc -= ticks * TICK_MS;
    if (ticks > MAX_CATCHUP_TICKS) { ticks = MAX_CATCHUP_TICKS; this._acc = 0; }
    for (let i = 0; i < ticks; i++) this.step();
  }

  // One simulated hour: traffic moves in real time, the city grows once a day.
  step() {
    const city = this.city;
    this.tick++;
    this.traffic.update(TICK_MS / 1000);

    if (this.tick % TICKS_PER_DAY !== 0) return; // day rollover only

    this.totalDays++;
    city.day++;
    if (city.day > 30) {
      city.day = 1;
      city.month++;
      if (city.month > 11) { city.month = 0; city.year++; }
    }
    this._announce(growStep(city));
    recompute(city);
    this._checkUnlocks();
    this._checkAlerts();
    this._managerStep();
    if (this.tick % TICKS_PER_MONTH === 0) this._endOfMonth();
  }

  _emit(type, payload) { if (this.bus) this.bus.emit(type, payload); }

  // Turns growStep's change list into bus events.
  _announce(changes) {
    const bus = this.bus;
    if (!bus || !changes || !changes.length) return;
    for (const c of changes) {
      if (c.kind === 'grown') bus.emit('built', { type: c.type, x: c.x, y: c.y });
      else if (c.kind === 'levelup') bus.emit('levelup', { type: c.type, x: c.x, y: c.y });
      else if (c.kind === 'demolished') bus.emit('demolished', { type: c.type, x: c.x, y: c.y });
      else if (c.kind === 'era') bus.emit('era', { id: c.b.id, type: c.type, x: c.x, y: c.y, era: c.era });
    }
  }

  // Once per day, right after recompute(): a landmark that has just become
  // buildable is announced once per game.
  _checkUnlocks() {
    if (!this.bus) return;
    for (const type of LANDMARKS) {
      if (this._announced.has(type)) continue;
      if (!landmarkUnlocked(this.city, type)) continue;
      this._announced.add(type);
      this._emit('unlocked', { type });
    }
  }

  _absoluteMonth() { return (this.city.year - 1) * 12 + this.city.month; }

  _alertOnce(key, text, level) {
    const now = this._absoluteMonth();
    const last = this._lastAlertMonth[key];
    if (last !== undefined && now - last < ALERT_COOLDOWN_MONTHS) return;
    this._lastAlertMonth[key] = now;
    this._emit('alert', { text, level });
  }

  // Evaluated once per day, right after recompute().
  _checkAlerts() {
    const c = this.city;
    if (c.funds < 0) this._alertOnce('funds', 'The city is out of money! Upkeep exceeds taxes.', 'bad');
    else if (c.funds < LOW_FUNDS) this._alertOnce('lowfunds', `City funds are low ($${Math.round(c.funds)} left).`, 'warn');
    if (c.power.demand > c.power.supply) {
      this._alertOnce('power', `Power shortage: demand ${c.power.demand} exceeds supply ${c.power.supply}. Zones stop growing without spare power: build a power plant.`, 'warn');
    }
    // A tower pumps only with power of its own, and its water leaves only
    // through a pipe beside its lot. A tower that lacks either still counts
    // as supply, so the figures can look healthy while every building is
    // dry: when someone is dry and no tower pumps into a pipe, say which of
    // the two is missing (the player would otherwise build more towers and
    // see nothing change).
    const towers = c.buildings.filter((b) => b.type === 'watertower' && !b.abandoned);
    const pumping = towers.filter((b) => towerProblem(c, b) === null);
    const someoneDry = c.buildings.some((b) => !b.abandoned && waterNeed(b) > 0 && !b.watered);
    if (towers.length && pumping.length === 0 && someoneDry) {
      if (!towers.some((b) => b.powered)) {
        this._alertOnce('water', `Water towers have no power: demand ${c.waterSupply.demand}, supply ${c.waterSupply.supply}. A tower pumps only inside a power plant's reach: build a plant or a wind turbine near it.`, 'warn');
      } else {
        this._alertOnce('water', `No pipe touches a working water tower: supply ${c.waterSupply.supply}, demand ${c.waterSupply.demand}, but water leaves a tower only through a pipe beside it. Lay a pipe next to a tower and on to the zones.`, 'warn');
      }
    } else if (c.waterSupply.demand > c.waterSupply.supply) {
      this._alertOnce('water', `Water shortage: demand ${c.waterSupply.demand} exceeds supply ${c.waterSupply.supply}. Zones stop growing without spare water: build a water tower within power's reach, with pipes to the zones.`, 'warn');
    }
  }

  _endOfMonth() {
    const city = this.city;
    const report = monthlyBudget(city);
    // The loan payment is part of report.net (an expense), so the treasury
    // has paid it once funds change; the debt itself is booked here.
    const hadLoan = loanRunning(city);
    city.funds += report.net;
    payLoanMonth(city);
    report.funds = city.funds;
    city.stats.history.push({
      month: city.month, year: city.year,
      population: city.population, jobs: city.jobs, funds: city.funds,
      happiness: city.happiness, net: report.net,
    });
    if (city.stats.history.length > 240) city.stats.history.splice(0, city.stats.history.length - 240);
    this._emit('month', { month: city.month, year: city.year, report });
    if (hadLoan && !city.loan) this._emit('toast', { text: 'The loan is fully repaid.', level: 'info' });
    // The salary went out with the budget: funds below zero now count as an
    // unpaid month, and three in a row make the manager resign.
    if (city.manager && noteUnpaidMonth(city)) this._managerResigns();
  }

  // One step of the manager's plan, every MANAGER_STEP_DAYS days counted from
  // the day it was appointed, after the day's growth. The change is emitted
  // as a 'manager' event with the notification line in `text`.
  _managerStep() {
    const city = this.city;
    const m = city.manager;
    if (!m) return;
    if ((this.totalDays - m.since) % MANAGER_STEP_DAYS !== 0) return;
    const before = this._tileSnapshot();
    const change = managerStep(city, this, m);
    if (!change) return;
    this._noteManagerTiles(before);
    this._emit('manager', change);
  }

  // The four tile grids a manager command can change, before a step.
  _tileSnapshot() {
    const c = this.city;
    return { zone: c.zone.slice(), road: c.road.slice(), water: c.water.slice(), footprint: c.footprint.slice() };
  }

  // Every tile that differs from the snapshot was changed by the manager's
  // step: mark it in city.managerTiles so the next appointment leaves it
  // out of the protected set (the manager's own work stays editable).
  _noteManagerTiles(before) {
    const c = this.city;
    const n = MAP_W * MAP_H;
    if (!c.managerTiles || c.managerTiles.length !== n) c.managerTiles = new Uint8Array(n);
    for (const key of ['zone', 'road', 'water', 'footprint']) {
      const grid = c[key], was = before[key];
      for (let i = 0; i < n; i++) if (grid[i] !== was[i]) c.managerTiles[i] = 1;
    }
  }

  // The manager resigns because the salary could not be paid for three
  // months. Nothing is demolished; the city keeps what was built.
  _managerResigns() {
    const city = this.city;
    const m = city.manager;
    if (!m) return;
    const spec = managerSpec(m.id);
    city.manager = null;
    this._emit('toast', { text: `${spec?.name || 'The manager'} resigns: the city could not pay the salary for three months.`, level: 'warn' });
    this._emit('manager', { kind: 'resign', id: m.id, text: `${spec?.name || 'The manager'} resigns.` });
  }

  // Take the loan: LOAN_PRINCIPAL at once, repaid from the monthly budget
  // (loanPayment) over LOAN_MONTHS months. One loan at a time: while one is
  // being repaid the request is refused and the player hears why, like the
  // other refusals. Returns true when the money arrived.
  takeLoan() {
    const city = this.city;
    if (loanRunning(city)) {
      const left = Math.round(city.loan.left);
      this._emit('toast', { text: `The city is still repaying its loan ($${left.toLocaleString('en-US')} left). It can borrow again once that is paid off.`, level: 'warn' });
      return false;
    }
    city.loan = makeLoan();
    city.funds += city.loan.principal;
    this._emit('toast', { text: `Loan taken: $${city.loan.principal.toLocaleString('en-US')}, repaid $${LOAN_PAYMENT} a month for ${LOAN_MONTHS} months ($${city.loan.left.toLocaleString('en-US')} in all).`, level: 'info' });
    return true;
  }

  // -------------------------------------------------------------------------
  // Commands

  // Zone a rectangle. `zone` is a ZONE string ('residential' | 'commercial' |
  // 'industrial'); a zone id 1..3 is accepted too. Charges ZONE_COST per tile
  // that changes zone. Water, roads and building lots are skipped.
  zoneRect(x, y, w, h, zone) {
    const z = zoneId(zone);
    const tiles = rectTiles(x, y, w, h);
    if (!z || !tiles) return false;
    return this._zoneTiles(tiles, z);
  }

  zoneLine(x0, y0, x1, y1, zone) {
    const z = zoneId(zone);
    if (!z) return false;
    return this._zoneTiles(lineTiles(x0, y0, x1, y1), z);
  }

  // [x, y, index] triples -> zoned tiles, charged per tile that changes.
  _zoneTiles(tiles, z) {
    const city = this.city;
    const cost = ZONE_COST[zoneName(z)];
    let charged = 0, changed = 0;
    for (const [, , i] of tiles) {
      if (city.zone[i] === z || !isZonable(city, i) || city.funds - charged < cost) continue;
      city.zone[i] = z;
      charged += cost;
      changed++;
    }
    if (!changed) return false;
    city.funds -= charged;
    return true;
  }

  // Build a road along a line. Land tiles cost ROAD_COST; the water tiles on
  // the line become a bridge (BRIDGE_COST each) when the line is a proper
  // crossing (bridgeProblem below). A line that touches water and is not one
  // is refused as a whole, so the banks are left as they were and the player
  // hears why, instead of getting a road that stops at the river.
  buildRoadLine(x0, y0, x1, y1) {
    const tiles = lineTiles(x0, y0, x1, y1);
    const city = this.city;
    if (tiles.some(([, , i]) => city.terrain[i] === 'water' && !city.road[i])) {
      const problem = bridgeProblem(city, tiles);
      if (problem) {
        this._emit('toast', { text: problem, level: 'bad' });
        return false;
      }
    }
    let charged = 0, changed = 0;
    for (const [, , i] of tiles) {
      if (city.road[i] || city.footprint[i]) continue;
      const cost = city.terrain[i] === 'water' ? BRIDGE_COST : ROAD_COST;
      if (city.funds - charged < cost) continue;
      city.road[i] = 1;
      if (cost === BRIDGE_COST) city.bridge[i] = 1;
      city.zone[i] = 0;
      charged += cost;
      changed++;
    }
    if (!changed) return false;
    city.funds -= charged;
    return true;
  }

  // Lay water pipes along a line. Charges PIPE_COST per tile that gets a new
  // pipe; existing pipes, water terrain and building footprints are skipped.
  // A pipe may share a tile with a road (the pipe runs under the street) but
  // roads alone never carry water. Water actually reaches a building only when
  // the pipe network connects it to a powered water tower (see city.js).
  layPipeLine(x0, y0, x1, y1) {
    const tiles = lineTiles(x0, y0, x1, y1);
    const city = this.city;
    let charged = 0, changed = 0;
    for (const [, , i] of tiles) {
      if (city.water[i] || city.footprint[i] || city.terrain[i] === 'water' || city.funds - charged < PIPE_COST) continue;
      city.water[i] = 1;
      charged += PIPE_COST;
      changed++;
    }
    if (!changed) return false;
    city.funds -= charged;
    recompute(city);
    return true;
  }

  // Build a catalog building with its footprint's origin tile at (x, y).
  // On failure the player hears why (bus event 'toast'), so a click never
  // just does nothing.
  placeBuilding(type, x, y) {
    const spec = BUILDINGS[type];
    const city = this.city;
    // A locked landmark (city too small, or one already standing) is refused
    // before the site is even looked at, and the player hears which
    // condition is still missing.
    if (spec?.kind === 'landmark') {
      const reason = lockedReason(city, type);
      if (reason !== null) {
        this._emit('toast', { text: landmarkLockedMessage(city, type, reason), level: 'warn' });
        return false;
      }
    }
    const problem = placementProblem(city, x, y, spec);
    if (problem) {
      this._emit('toast', { text: placementMessage(problem, spec), level: problem === 'money' ? 'warn' : 'bad' });
      return false;
    }
    const b = placeBuilding(city, type, x, y);
    if (!b) return false;
    city.funds -= spec.cost;
    recompute(city);
    this._emit('built', { type, x, y });
    // A water tower that cannot work looks the same as one that does (its
    // supply counts either way), so say at once why it pumps nothing.
    if (spec.kind === 'water') {
      const problem = towerProblem(city, b);
      if (problem) this._emit('toast', { text: problem, level: 'warn' });
    }
    this._checkUnlocks(); // a landmark may complete the condition for the next one
    return true;
  }

  // Clear buildings, roads, zones and water pipes on a rectangle. Charges
  // BULLDOZE_COST per tile that had something on it. A building is removed
  // only when the rectangle covers its whole footprint (every tile counts).
  bulldozeRect(x, y, w, h) {
    const city = this.city;
    const x0 = Math.trunc(x), y0 = Math.trunc(y);
    const tiles = rectTiles(x0, y0, w, h);
    if (!tiles) return false;

    let budget = city.funds; // what the treasury can still pay for
    let charged = 0, changed = false;

    const seen = new Set();
    for (const [, , i] of tiles) {
      const id = city.footprint[i];
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const b = city.buildings.find((bb) => bb.id === id);
      if (!b) { city.footprint[i] = 0; continue; }
      const cost = BULLDOZE_COST * b.w * b.h;
      if (budget - cost < 0 || !covers(x0, y0, w, h, b)) continue;
      if (!removeBuilding(city, b)) continue;
      budget -= cost;
      charged += cost;
      changed = true;
      this._emit('demolished', { type: b.type, x: b.x, y: b.y });
    }

    for (const [, , i] of tiles) {
      let cost = 0;
      if (city.road[i]) cost += BULLDOZE_COST;
      if (city.zone[i]) cost += BULLDOZE_COST;
      if (city.water[i]) cost += BULLDOZE_COST;
      if (!cost || budget - cost < 0) continue;
      if (city.road[i]) { city.road[i] = 0; changed = true; }
      if (city.bridge[i]) { city.bridge[i] = 0; changed = true; } // a bridge tile is a road over water
      if (city.zone[i]) { city.zone[i] = 0; changed = true; }
      if (city.water[i]) { city.water[i] = 0; changed = true; }
      budget -= cost;
      charged += cost;
    }

    if (!changed) return false;
    city.funds -= charged;
    recompute(city);
    this._checkUnlocks(); // a bulldozed landmark changes the count the others need
    return true;
  }
}

// A tile can be zoned when it is land without a road or a building on it.
function isZonable(city, i) {
  return city.terrain[i] !== 'water' && !city.road[i] && !city.footprint[i];
}

// In-bounds [x, y, index] triples of a rectangle; negative sizes are flipped
// (a drag that goes up-left is the same rectangle as its mirror).
export function rectTiles(x, y, w, h) {
  x = Math.trunc(x); y = Math.trunc(y); w = Math.trunc(w); h = Math.trunc(h);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  if (w < 0) { x += w + 1; w = -w; }
  if (h < 0) { y += h + 1; h = -h; }
  if (w < 1 || h < 1 || w * h > MAX_RECT) return null;
  const out = [];
  for (let ty = y; ty < y + h; ty++) {
    for (let tx = x; tx < x + w; tx++) {
      if (tx >= 0 && ty >= 0 && tx < MAP_W && ty < MAP_H) out.push([tx, ty, ty * MAP_W + tx]);
    }
  }
  return out;
}

// A bulldoze drag takes a building when it touches its footprint: the drag
// rectangle and the footprint overlap. (Containing the whole footprint was
// the one-tile rule; it made a click on a 2x2 house do nothing.) The whole
// building goes, and is paid for in full.
function covers(x, y, w, h, b) {
  return x < b.x + b.w && b.x < x + w && y < b.y + b.h && b.y < y + h;
}

// Can a bridge land on this tile: the two tiles on each bank next to the
// water must be free. A road may already be there (the bridge joins it,
// whatever runs under the street); a pipe on its own, a building or a zone
// still blocks.
function isFreeBank(city, i) {
  if (city.terrain[i] === 'water') return false;
  if (city.road[i]) return true;
  return !city.water[i] && !city.footprint[i] && !city.zone[i];
}

// Why the water tiles of a road line cannot become a bridge, as a line for
// the player; null when they can. A bridge is a straight crossing: the line
// runs along one axis (perpendicular to the river; a line along the river
// never has land at both ends), every run of water tiles on it has land at
// both ends inside the drag, the two land tiles beyond each end are empty,
// and the whole line is affordable at once.
export function bridgeProblem(city, tiles) {
  if (!tiles || !tiles.length) return null;
  const [x0, y0] = tiles[0];
  const vertical = tiles.every(([x]) => x === x0);
  const horizontal = tiles.every(([, y]) => y === y0);
  if (!vertical && !horizontal) {
    return 'A bridge must cross the water in a straight line, perpendicular to the river: drag the road straight across.';
  }
  const stepX = vertical ? 0 : 1, stepY = vertical ? 1 : 0;
  const onMap = (x, y) => x >= 0 && y >= 0 && x < MAP_W && y < MAP_H;
  const isWater = (i) => city.terrain[i] === 'water';
  for (let k = 0; k < tiles.length; k++) {
    const i = tiles[k][2];
    if (!isWater(i) || city.road[i]) continue; // land, or a bridge that already stands there
    // The run of water tiles around this one.
    let a = k, b = k;
    while (a > 0 && isWater(tiles[a - 1][2])) a--;
    while (b < tiles.length - 1 && isWater(tiles[b + 1][2])) b++;
    k = b;
    if (a === 0 || b === tiles.length - 1) {
      return 'A bridge runs from one bank to the other: drag the road across the whole river, onto the land on both sides.';
    }
    for (const [end, dir] of [[a - 1, -1], [b + 1, 1]]) {
      const [ex, ey] = tiles[end];
      for (let n = 0; n < 2; n++) {
        const tx = ex + dir * stepX * n, ty = ey + dir * stepY * n;
        if (!onMap(tx, ty) || !isFreeBank(city, ty * MAP_W + tx)) {
          return 'A bridge needs two free tiles on each bank next to the water: nothing zoned or built on them, apart from a road. Clear those tiles, then drag the road straight across again.';
        }
      }
    }
  }
  // A bridge stopped half-way for lack of funds would stand in the water
  // and reach no bank, so the line must be paid in full.
  let total = 0;
  for (const [, , i] of tiles) {
    if (city.road[i] || city.footprint[i]) continue;
    total += isWater(i) ? BRIDGE_COST : ROAD_COST;
  }
  if (city.funds < total) return `Not enough funds: this road with its bridge costs $${total}.`;
  return null;
}
