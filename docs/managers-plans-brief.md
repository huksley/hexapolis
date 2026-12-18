# Brief for one manager's plan

Each of the three remaining managers is built by one bee in its own file:
`src/sim/manager-blossom.js`, `manager-boris.js` or `manager-pat.js`. The
plan is the goal list exported from that file (`beautyGoals`, `gridGoals`,
`prepperGoals`), already imported into `STYLES` by `src/sim/managers.js`.

Read, in this order, and nothing more of the simulation:

1. `docs/managers-sim.md`, the sections "The engine" and "Adding a manager".
2. `src/sim/managers-kit.js`: the exported helpers. A goal is
   `(ctx) => change | null`; it acts only through these helpers, which keep
   the rules (the game's commands only, no zoning without road, power and
   water in reach, nothing on the player's tiles in `ctx.protected`, no step
   below zero funds, or below `ctx.afford`'s reserve).
3. Your own file, and `moneyHomes`, `moneyPower`, `moneyUtilities` in
   `src/sim/managers.js` (lines around `function moneyHomes`) as the model
   for a goal.

`ctx` has: `ctx.city`, `ctx.game`, `ctx.state` (with `plan`, a JSON record
you may use for memory; prefix your keys), `ctx.who` (the manager's name),
`ctx.protected` (a Set of tile indices), `ctx.afford(cost)`,
`ctx.emergency` (true when the city is out of power or water).

A change is `{ kind, text, x, y, ... }` made with `say(ctx, kind, text,
extra)`; `kind` is one of `road`, `pipe`, `zone`, `place`, `skip`, `wait`.
Return null when the goal can do nothing now (the next goal is tried).

Tests go in `test/managers-<name>.test.js` (a new file of yours), using the
real `Game` on the starter town: `new Game({ seed: 1 })`,
`game.city.funds = 30000`, `game.appointManager('<id>')`, then one day per
`game.update(24 * 250)`. The model is "Moolah alone for 200 days" in
`test/managers.test.js`.

Report to the queen: what the manager built in 200 days (buildings by
type, population, jobs, lowest funds), the test count, and anything odd.
Commit early and push.
