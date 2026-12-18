# Managers: the engine and Moolah

The design is in `docs/managers-plan.md`, the interface in
`docs/managers-contract.md`. This note is for the bee that adds the other
three managers (Blossom, Boris, Pat): it explains the engine, Moolah's plan
as the worked example, and the exact steps for adding a manager.

Files: `src/sim/managers.js` (the engine and the styles), `src/sim/game.js`
(appoint, dismiss, the step hook, the resignation), `src/sim/city.js` (the
budget line), `src/sim/save.js` (the state travels with the city),
`test/managers.test.js`.

## The engine

### A manager is a list of goals

```
STYLES = {
  money:  { reserve: 3000, goals: [goal, goal, ...] },
  beauty: { goals: [...] },   // one waiting goal until the second bee fills it in
  ...
}
goal(ctx) -> change | null
```

Every `MANAGER_STEP_DAYS` (3) in-game days the Game calls
`managerStep(city, game, state)` after the day's growth. The step runs the
style's goals in order and returns the **first change** a goal produces
(`runGoals`); a goal that returns `null` hands over to the next one. The
change is `{ kind, text, x, y, w?, h?, count?, id }` with `kind` one of
`road | pipe | zone | place | bulldoze | skip | wait`; `text` is the
notifications line in the manager's voice (`say(ctx, kind, text, extra)`
builds it: `"Moolah: zoned 6 shops on the high street."`).

A goal acts **only** through the game's commands (`game.buildRoadLine`,
`game.layPipeLine`, `game.zoneRect`, `game.placeBuilding`,
`game.bulldozeRect`), so cost, placement, power and water rules apply to a
manager as to the player. The helpers below wrap those commands.

### What a goal sees: `ctx`

`makeContext(city, game, state, spec, style)` (exported, so a test can call
the helpers on a game) builds:

| field | meaning |
|---|---|
| `ctx.city`, `ctx.game`, `ctx.state`, `ctx.spec`, `ctx.style` | the city, the game, the manager's state, the catalog entry, the style |
| `ctx.budget` | money the manager may still spend this step: `funds - reserve` (0 at the least) |
| `ctx.reserve` | the style's reserve (Moolah: 3,000) |
| `ctx.emergency` | true when the city has no spare power or water: the reserve is dropped (a blackout outranks thrift) |
| `ctx.afford(cost)` | `funds - cost >= (emergency ? 0 : reserve)` — the one money test every helper uses |
| `ctx.who` | the manager's name, for the line |
| `ctx.protected` | `Uint8Array`, 1 on a tile the player owns (see below) |
| `ctx.free(x, y)`, `ctx.lotReady(x, y)` | bound copies of the two tile tests below |

### The protected set

`game.appointManager(id)` records in `city.managerProtected` every tile that
is zoned, roaded, piped or built on at that moment (the starter town counts
as the player's). `ctx.protected` is that set plus anything zoned, roaded,
piped or built since while no manager was in office. The Game marks every
tile a manager's step changed in `city.managerTiles` (a diff of the four
tile grids around the step), so the manager's own work is **not** protected
at the next appointment. Both grids are saved with the city.

The rule: a goal never builds on a protected tile. Two narrow, documented
exceptions, both in `roadLine` / `newStreet`:

* **A road over a road**: joining the player's street changes nothing on it.
* **A road over a pipe-only tile** (`roadMayCross`): the pipe stays (the game
  lets a road and a pipe share a tile, as the starter street does). Without
  this the starter street could never be extended: both of its ends are the
  starter's pipe stubs, and its sides are the starter's home rows.
* An **empty lot the manager zoned itself** (`ownEmptyLot`) may carry a road:
  the lot was the manager's to give. The player's lots never do.

Zones, roads and buildings of the player are never built over. Boris, who
may straighten a player's road after announcing it, is the one exception the
plan allows; the second bee adds his goal with a check of `ctx.protected`
and a first `skip` step that only announces it.

### The shared helpers

| helper | what it does |
|---|---|
| `free(ctx, x, y)` | land, in the map, no road / pipe / zone / building, not protected |
| `lotReady(ctx, x, y)` | a one-tile lot here can grow today: road access, power cover with a unit to spare, live water with a unit to spare (the same tests as `lotProblem`, before zoning) |
| `covered(ctx, x, y)` | inside the power cover and the live water |
| `readyTiles(ctx, rank)` | every free, ready tile sorted by `rank(x, y)` (small first) |
| `zoneTiles(ctx, tiles, zone)` | zones the tiles one by one through `game.zoneRect`, skipping the ones that are not free and ready, stopping at the budget; returns the count |
| `roadLine(ctx, x0, y0, x1, y1)` | a straight road run through `game.buildRoadLine`, stopping at the first tile that is not free (or road, or pipe-only, or the manager's own lot); returns the tiles laid |
| `pipeLine(ctx, x0, y0, x1, y1)` | a straight pipe run through `game.layPipeLine` (a pipe may run under a road); returns the tiles laid |
| `pipeAlong(ctx, x, y, bx, by)` | a pipe from the live pipe nearest (x, y) to (bx, by), along x then y |
| `siteFree(ctx, x, y, w, h)` | a whole footprint is free |
| `placeAt(ctx, type, sites)` | places `type` on the first free, affordable site in `sites` (best first); returns `[x, y]` or null |
| `serviceSite(ctx, type)` | a free site for a service building next to a road, nearest the centre |
| `say(ctx, kind, text, extra)` | the change with `text` prefixed by the manager's name |

The lot rule is enforced before a lot is zoned (`zoneTiles` checks
`lotReady`), so a manager never zones a lot that `lotProblem` would report
as stuck for road, power or water. When a street's far end is beyond the
utilities' reach, the utilities are built there **first** (Moolah's
`moneyUtilities`); the lots along the street are zoned once the end is
covered.

### Money rules

* No step takes the funds below zero (`ctx.afford`).
* A style may keep a reserve (`style.reserve`): Moolah keeps $3,000. The
  reserve is dropped only in an emergency (no spare power or water).
* The commands charge only for the tiles they change, and the helpers count
  the cost per tile before calling the command, so a run never starts a
  command it cannot pay for.

## Moolah's plan (style `money`)

Goals in order (`STYLES.money.goals`):

1. **Shops on the high street** (`moneyShops`): free, ready tiles next to
   existing shops or zoned commercial lots, nearest the centre first; up to
   `HIGH_STREET_TILES` (6) a step. The starter's lots east of the street are
   the first shops.
2. **Utilities for the street end** (`moneyUtilities`): when the plan asks
   for them (`plan.needsUtilities = [x, y]`), a wind turbine at the end of
   the new street if the end has no power cover or the city has no spare
   power; then a water tower beside the street (inside the power cover),
   with a pipe laid first from the live pipe nearest the end to a tile beside
   the tower's lot (the tower floods its own pipes). A dead end with no room
   for a tower is given up (`plan.streetEnd = null`), and the next street
   starts elsewhere.
3. **Industry or homes** (`moneyWorkforceFirst`): when jobs are plentiful
   (at least 1.5 x the workforce) homes come first, else industry. Either
   way the other goal is tried when the first finds nothing.
   * `moneyIndustry`: the free, ready tiles furthest from the centre, up to
     `INDUSTRY_TILES` (6) a step; when none is left, a street goes toward
     the edge (`moneyRoadToEdge`).
   * `moneyHomes`: only when `jobs >= 0.6 x population`
     (`JOBS_PER_RESIDENT`); the ready tiles near existing homes first, else
     nearest the centre; up to `HOMES_TILES` (6) a step.
4. **Power** (`moneyPower`): a wind turbine when the spare power is below
   `POWER_SPARE` (2), on a free site outside every plant's reach first.
5. **A service building** (`moneyService`): only when happiness is below
   `HAPPINESS_FLOOR` (50): a school first, then a fire station, then a
   police station, one of each, beside a road.
6. **Never a park** (`moneyNoParks`): when the Problems panel would ask for
   a park, Moolah says once a month "skipped a park. Statues do not pay
   rent." (a `skip` change).

### Streets toward the edge

`moneyRoadToEdge` lays one straight street at a time
(`plan.street = { start, dir, run, length }`): `ROAD_RUN` (8) tiles per
step, away from the centre, until it is `EDGE_STREET_LONG` (12) tiles long
or its far end is no longer covered by the utilities. The far end then asks
for the utilities (`plan.needsUtilities`); once they stand,
`plan.streetEnd` remembers the end and the next street starts from there,
or from the road tile nearest that end with a free tile beside it
(`newStreet`). A run that lays nothing (the map edge, the player's work)
gives that end up.

### What he built in 200 days on the starter town (seed 1, $30,000)

About 100 to 200 buildings: 50 to 120 houses, 30 to 70 warehouses, 5 to 9
wind turbines, 8 to 16 water towers, a school when happiness dips; 600 to
1,000 residents and as many jobs; funds never below the reserve. The
streets run west, east, north and south from the village, each with a
turbine and a tower at its end, and the warehouses line them.

## The game's side

* `game.manager` is `city.manager`: `{ id, since, step, plan, unpaid,
  lastStep }`. `since` is `game.totalDays` at appointment, `step` counts the
  steps, `plan` is the style's JSON record, `unpaid` the unpaid months in a
  row, `lastStep` the day of the last step (the HUD shows the portrait busy
  for three days after it).
* `game.appointManager(id)`: false with a toast for an unknown id, a fee
  that is not affordable, or a manager already in office; otherwise the fee
  is charged once, `city.managerProtected` is recorded, a manager in office
  is replaced (a toast says they left) and a `manager` event
  `{ kind: 'appoint', id, text }` is emitted.
* `game.dismissManager()`: true when there was a manager; emits
  `{ kind: 'dismiss', text }`.
* `Game.step()`: after the day's growth, `recompute` and the alerts, when
  `(totalDays - since) % MANAGER_STEP_DAYS === 0`, `managerStep` runs and its
  change is emitted as a `manager` event (the HUD lists `text` as a
  notification, one manager line a month).
* The month rollover applies `monthlyBudget`, which now includes
  `managerSalary` (the catalog salary of the manager in office, 0 without
  one) in the expenses, then `noteUnpaidMonth(city)`: funds below zero count
  as an unpaid month, three in a row and the manager resigns
  (`game.manager` cleared, a toast and a `{ kind: 'resign' }` event; nothing
  is demolished). A paid month resets the count.
* Saving: `serializeCity` writes `manager`, `managerTiles` and
  `managerProtected`; `applySave` restores them (a save without them loads
  with no manager). `step` and `plan` survive as they were, so the street
  being laid continues after a load. `gameSignature` includes the manager
  id and step so an appointment or a step is autosaved.

## Boris, the Grid (style `grid`), as built

His grid is anchored on the starter street: streets along every third row
from row 31 and every third column from column 32 (three apart, so every lot
of a block touches a street), within a radius of the centre that grows by
one ring every 200 residents. The order he tries: the utilities when power
or water runs short (and one at the outermost crossing of the grid, so the
next ring's streets can be laid inside the cover), the lots of the blocks
that have their street and pipe (one lot per step, in the pattern 3 shops,
2 industrial lots, then 5 homes per block, with the jobs first), the pipe
under the last street, and the next street. A street is laid only when its
middle is inside the power cover and within two tiles of a live pipe.

The crooked road of the player's: a corner of the player's (exactly two
perpendicular road neighbours) that lies on a grid line inside the radius.
The first step that would touch it only asks ("that road is crooked. May
I?"); a later step cuts back the run that turns into the corner and lays
the grid line straight through it. A straight road of the player's, or a
corner far from the grid, is never touched.

In 400 days he builds about 130 buildings for 570 residents; he is slower
than Moolah because he lays one lot per step to keep his pattern exact.
Tests: `test/managers-boris.test.js`.

## Adding a manager (the second bee's steps)

1. **Catalog**: the entry is already in `src/sim/core.js` (`MANAGERS`) with
   its `style`; do not edit core.js. If a fifth manager were added, the
   queen adds the entry.
2. **Style**: each manager's goals live in their own small file:
   `src/sim/manager-blossom.js` (`beautyGoals`), `manager-boris.js`
   (`gridGoals`), `manager-pat.js` (`prepperGoals`), which `managers.js`
   imports into `STYLES`. Replace the waiting goal in that file with your
   goal list, in the order the manager should try them. Add `reserve` to
   the `STYLES` entry in managers.js if the style keeps one. The helpers
   are exported from `src/sim/managers-kit.js` (`free`, `lotReady`,
   `readyTiles`, `zoneTiles`, `roadLine`, `pipeLine`, `pipeAlong`,
   `siteFree`, `placeAt`, `serviceSite`, `utilitySite`, `newStreet`,
   `centreDist`, `buildingAt`, `say`, `inMap`); use `say(ctx, kind, text)`
   for the line.
3. **Plan memory**: keep what the style remembers in `ctx.state.plan` as
   plain JSON (arrays, numbers, strings): it is saved with the city. Moolah's
   keys are `street`, `streetEnd`, `needsUtilities`, `parked`,
   `parkedYear`, `lastKind`; prefix yours with the manager's name or keep
   them distinct.
4. **Refusals**: a style simply never has a goal that builds what it
   refuses; when the city asks for it (a problem in `cityProblems`), return
   a `skip` change with the manager's line, at most once a month (see
   `moneyNoParks`).
5. **Protected tiles**: use `free` / `siteFree` / `zoneTiles` / `roadLine`;
   they keep the rule. Boris's straightening of a player's road is the one
   goal that may touch a protected tile: announce it in a first `skip`
   step, then bulldoze and rebuild the road on the next step.
6. **Test to copy**: `test/managers.test.js`, "Moolah alone for 200 days"
   and "the unbuilt styles return a wait change": run your manager alone on
   the starter town for 200 days with `game.update(TICKS_PER_DAY * 250)` per
   day, funds high, and check what makes it recognisable (Blossom: the most
   parks and trees, no coal; Boris: only right-angled roads; Pat: extra
   power and water, landmarks when unlocked). Also run the lot-rule test
   with your manager (it checks every zoned lot right after a zoning step).
7. Run `npm test`; the whole file should stay under 20 s (it is under 1 s).

## Checks

`test/managers.test.js`:

1. No manager, 200 days: the player's roads, pipes and buildings are
   untouched, no road, pipe or lot is added.
2. Moolah alone for 200 days: jobs outnumber the residents, the jobs
   buildings outnumber every other kind, no park, tree, promenade, pier or
   landmark, funds never below $3,000 while the city had power and water.
3. No home is abandoned in his run.
4. A player-roaded and player-zoned area is left alone for 100 days (the
   pipe stub may get a road over it; the pipe stays).
5. The salary is in the budget; kept below zero, the manager resigns after
   three months with a toast and nothing is demolished; appoint and dismiss
   return the right values and charge the fee once; a second manager
   replaces the first.
6. Save and reload keep the manager, its step and its plan, and the steps
   stay on the cadence; a save without a manager loads with none.
7. The cadence: steps on the multiples of 3 from the appointment only.
8. The unbuilt styles return a wait change and build nothing.
9. The lot rule: right after a zoning step, the lot zoned can grow.
10. `managerSalary` and `noteUnpaidMonth` on their own.
