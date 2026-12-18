// Moolah, the tycoon (style `money`): money above all.
//
// He builds with the shared block planner (docs/managers-blocks.md), the
// way an experienced player who is in it for the tax income would:
//   * jobs first: every block holds shops and industry until the city has
//     more jobs than residents to fill them, then homes until the residents
//     catch up, so no shop or warehouse ever stands empty for long and no
//     home lacks a job;
//   * industry at the edge of town: the industrial blocks are the ones
//     furthest from the centre (the pollution stays away from the homes,
//     and the land value, which drives the tax, stays high in the middle);
//   * a park is a statue, and statues do not pay rent: he says so once a
//     month when the city asks for one;
//   * a service building (a school, fire or police) only when happiness
//     drops below 50, because unhappy citizens pay less tax;
//   * $3,000 stays in the bank (style.reserve) unless the city is short of
//     power or water.
import { say, serviceSite } from './managers-kit.js';
import { BUILDINGS } from './core.js';
import { ZONE_IDS } from './city.js';
import { cx, cy, developBlock, shortage } from './managers-blocks.js';

const HAPPINESS_FLOOR = 50;
const JOBS_PER_RESIDENT = 0.6;
// Homes are zoned only while the jobs (built and zoned) exceed the
// workforce by this share (Moolah never lets a home lack a job).
const JOBS_AHEAD = 1.15;

// The share of the city's jobs that are filled: jobs against the workforce.
function jobsAhead(city) {
  const workforce = city.population * JOBS_PER_RESIDENT;
  return workforce > 0 ? city.jobs / workforce : Infinity;
}

// What the next block holds: with few jobs, a jobs block (shops on the
// street, industry behind); with jobs to spare, a homes block.
// The mix of the next block. Moolah alternates a jobs block and a homes
// block while the jobs are not well ahead of the workforce (the jobs of a
// block are only counted once its buildings have grown, so the filled jobs
// alone would always ask for more homes). A jobs block holds shops on the
// street and industry behind them; a homes block holds homes.
// The jobs and the homes the city will have once every zoned lot has
// grown: a shop lot 6 jobs, an industrial lot 12, a home lot 8 residents
// (the smallest building of each zone), on top of the buildings that
// stand. The filled jobs alone lag behind the lots by the time a building
// takes to grow, which made the plan zone homes while its jobs blocks
// were still empty.
function prospects(city) {
  let jobs = city.jobs, residents = city.population;
  for (let i = 0; i < city.zone.length; i++) {
    if (!city.zone[i] || city.footprint[i]) continue;
    if (city.zone[i] === ZONE_IDS.commercial) jobs += 6;
    else if (city.zone[i] === ZONE_IDS.industrial) jobs += 12;
    else if (city.zone[i] === ZONE_IDS.residential) residents += 8;
  }
  return { jobs, residents };
}

function makeMix() {
  return (city) => {
    if (city.population < 40) return jobsMix;
    const p = prospects(city);
    // Jobs ahead of the residents themselves (a tycoon over-zones commerce
    // and industry: more jobs than there are people, so every resident
    // works and the shops never wait for custom): homes until the
    // residents catch up. Otherwise jobs.
    return p.jobs >= p.residents * JOBS_AHEAD ? homesMix : jobsMix;
  };
}
const jobsMix = [[ZONE_IDS.commercial, 3], [ZONE_IDS.industrial, 4]];
const homesMix = [[ZONE_IDS.residential, 7]];

// Where the next block goes: homes near the centre (the valuable land),
// jobs toward the edge. A point a few tiles away from the centre in the
// direction the city is growing.
// Where the next block goes: never further than a job's reach from the
// homes (a shop or a warehouse grows only with residents within 8 tiles),
// and a few tiles out from the centre so the town spreads. The direction
// turns with each block, so the blocks ring the centre.
function prefer(ctx) {
  const r = 7;
  const a = (ctx.state.step * 2.4) % (Math.PI * 2);
  return [cx() + Math.cos(a) * r, cy() + Math.sin(a) * r];
}

// A service building when happiness is low: happy citizens pay their taxes.
function service(ctx) {
  const c = ctx.city;
  if (c.happiness >= HAPPINESS_FLOOR) return null;
  for (const type of ['school', 'fire', 'police']) {
    if (c.buildings.some((b) => b.type === type && !b.abandoned)) continue;
    if (!ctx.afford(BUILDINGS[type].cost)) return null;
    const at = serviceSite(ctx, type);
    if (!at) continue;
    return say(ctx, 'place', `built a ${BUILDINGS[type].name.toLowerCase()}. Happy citizens pay their taxes.`, { x: at[0], y: at[1] });
  }
  return null;
}

// Never a park. When the city wants one Moolah says so once a month.
function noParks(ctx) {
  const c = ctx.city;
  const wantsPark = (c.services?.parks ?? 1) < 0.2 && c.population > 0;
  if (!wantsPark) return null;
  const plan = ctx.state.plan;
  if (plan.parked === c.month && plan.parkedYear === c.year) return null;
  plan.parked = c.month;
  plan.parkedYear = c.year;
  return { kind: 'skip', text: `${ctx.who}: skipped a park. Statues do not pay rent.` };
}

// Power or water before anything else when the city runs short.
function utilities(ctx) {
  const need = shortage(ctx.city);
  if (!need) return null;
  return null; // developBlock brings the block's utility; a city-wide
  // shortage is met by the next block's turbine or tower
}

const mix = makeMix();
function develop(ctx) {
  return developBlock(ctx, { mix, len: 8, prefer, perStep: 5 });
}

export const moneyGoals = [service, noParks, develop];
