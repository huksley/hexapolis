# Brief for one manager's plan on the block planner

Each manager's plan is one file: `src/sim/manager-<name>.js`, exporting
`<style>Goals` (a list of goals). The engine runs the first goal that
returns a change.

Read, in this order, and nothing more of the simulation:

1. `docs/managers-blocks.md`: the block planner and its rules.
2. `src/sim/manager-moolah.js`: a complete plan on the planner (the model).
3. `src/sim/managers-blocks.js`, the functions `developBlock`, `startBlock`,
   `blockMid`, `cx`, `cy`: the shared goal and what it needs.
4. `src/sim/managers-kit.js`: the exported helpers (`say`, `serviceSite`,
   `placeAt`, `siteFree`, `readyTiles`, `free`, `centreDist`, `buildingAt`).

The shape of a plan:

```
import { say, serviceSite } from './managers-kit.js';
import { developBlock, startBlock, blockMid, cx, cy } from './managers-blocks.js';
import { ZONE_IDS } from './city.js';

function mix(city) { return [[ZONE_IDS.residential, 7]]; }   // what a block holds
function prefer(ctx) { return [cx(), cy()]; }                 // where the next block goes
function develop(ctx) { return developBlock(ctx, { mix, len: 8, prefer, perStep: 5 }); }

export const <style>Goals = [ownGoal, develop];
```

`developBlock(ctx, { mix, len, prefer, perStep })` carries the current block
from its streets to zoned lots, one thing per step, and starts the next
block (nearest `prefer`, or nearest the centre) when the current one is
done. `mix` is a function of the city returning `[[zone, count], ...]`
(zones: `ZONE_IDS.residential`, `.commercial`, `.industrial`). A goal
returns a change (`say(ctx, kind, text, extra)`) or null when it can do
nothing now.

The rules every manager keeps are enforced by the planner and the helpers:
the game's commands only, nothing on the player's tiles (`ctx.protected`),
no zoning without road, power and water, no step below the funds (a style
may keep a reserve, `ctx.afford`). Money: `ctx.afford(cost)`.

The measurement: `node tools/measure-managers.js --days 600 --seeds 1,2,3`
prints one line per manager and map (residents, jobs, buildings, parks,
landmarks, growth in the last 200 days, dead ends, the share of the map
developed). Run it for your manager before and after; say what changed.
`--shots <dir>` writes a text map per run.

Tests: `test/managers-<name>.test.js` is yours; keep the existing cases
that still describe the manager, and change the ones the new plan makes
untrue only with a reason in the test. Do not weaken a test to hide a
regression: a manager must build more and keep growing, never less.

Report to the queen: what the manager builds on the three maps (the
measurement lines), what is distinct about the city, and the test count.
Commit early and push.
