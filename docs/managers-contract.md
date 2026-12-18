# Managers: the contract between the parts

`docs/managers-plan.md` has the design. This file is the interface the
three parts build against. It is settled before the work starts.

## Catalog (src/sim/core.js, on main)

```
MANAGERS = [{ id, name, title, style, salary, fee, blurb, refuses }, ...]
MANAGER_IDS
managerSpec(id) -> the entry or null
```

`id` is one of `moolah`, `blossom`, `boris`, `prepper`. `salary` is paid
every in-game month, `fee` once when appointed. `style` names the
planner's behaviour in `src/sim/managers.js`.

## The managers module (part B owns src/sim/managers.js)

```
export const MANAGER_STEP_DAYS = 3;      // in-game days between two steps
export function createManagerState(id, day) -> { id, since: day, step: 0, plan: [] }
export function managerStep(city, game, state) -> change | null
   // one step of the manager's plan, through the game's commands; returns
   // what it did: { kind: 'road' | 'pipe' | 'zone' | 'place' | 'skip' | 'wait',
   //                text, x, y, w?, h?, count? }
   // `text` is the notifications line, e.g. "Boris: laid 8 road tiles on row 31."
export function managerSalary(city) -> number    // the salary in the budget
export function noteUnpaidMonth(city) -> boolean // true when the manager resigns
```

Rules every manager keeps:

* One step every `MANAGER_STEP_DAYS` in-game days, called from
  `Game.step()` after the day's growth.
* Only through the game's commands (`buildRoadLine`, `layPipeLine`,
  `zoneRect`, `placeBuilding`, `bulldozeRect`), so cost, placement, power
  and water rules all apply.
* Never zone a lot with no power or water in reach (`lotProblem`), never
  build on a tile the player zoned or built on, except Boris, who may
  straighten a player's road after a first step that only announces it.
* The others build around what the player made.
* Keeps a line in the notifications (through the change's `text`), at
  most one a month is kept by the HUD.
* Salary: a `managerSalary` line in `monthlyBudget` (expenses). When the
  city's funds stay below zero for three months in a row, the manager
  resigns (a toast says so) and nothing is demolished.

## The game (part B owns src/sim/game.js, src/sim/save.js)

```
game.manager          // { id, since, step, plan, unpaid } or null
game.appointManager(id)  // true when appointed (the fee is charged);
                         // false and a toast when the fee is not affordable
                         // or the manager is already in office
game.dismissManager()    // true when there was a manager to dismiss
```

The state is saved with the city (`src/sim/save.js`); a save without it
loads with no manager.

## Portraits (part A owns src/render/portraits.js)

```
export function drawPortrait(ctx, id, size, mood = 'ok')
   // draws into a square of `size` CSS px at (0, 0), for
   // id in MANAGER_IDS and mood in 'ok' | 'happy' | 'broke' | 'busy'
export function portraitCanvas(id, size, mood) -> HTMLCanvasElement
   // the same, rendered once into an offscreen canvas for the HUD
```

Flat-shaded low-poly busts built from the kit in `src/render/lowpoly.js`,
palette colours only, no image files. Identity from the hat's outline,
one accent colour and one prop: a tall top hat with a gold band (Moolah),
a wide copper hat with a red flower (Blossom), a tilted blue hard hat
(Boris), a steel cap with a red-tipped antenna (Pat). `docs/managers.png`
shows the four at 128 px and at 32 px.

## The panel (part C owns src/ui/hud.js, src/ui/managers-panel.js, styles/main.css)

* A Managers button in the top bar: the portrait of the manager in
  office at 32 px, or an empty chair when there is none. On the phone it
  lives in the stats sheet.
* The panel lists the four managers (portrait at 96 px, name, title,
  blurb, what they refuse, salary and fee) with "Appoint" on each, and
  "Dismiss" on the one in office. Appointing another replaces the one in
  office.
* The notifications panel keeps one manager line a month.
* The budget shows the manager's salary under Expenses.
* The portrait's mood follows the city: `broke` when funds are below
  zero, `busy` in the three days after a step, `happy` when happiness is
  70 or more, else `ok`.

## Checks

Each part runs `npm test` (and `npm run smoke` for the panel) before it
reports. The integration check (queen) runs each manager alone on the
starter town for 200 days and verifies the seven acceptance checks in
the plan.
