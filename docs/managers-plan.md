# Plan: four city managers

A manager is a character the player appoints from the top bar. While one
is in office the city builds itself: every few in-game days the manager
zones land, lays roads and pipes, and places buildings, each in its own
style. The player can dismiss a manager at any time and appoint another;
their styles differ in what they build, in what order, and in what they
refuse to build. A manager is paid a salary every month.

Nothing here is built yet. This plan is for approval; the numbers are
proposals.

## What the research found

* Players want an adviser they can consult, not one that interrupts them
  (SimCity 4's pop-ups and SimCity 2013's Dr Vu are the most complained
  about; Cities: Skylines II keeps its hints in a panel). So a manager
  reports through a short line in the notifications panel and an optional
  line in the budget, never a pop-up, and never more than one message a
  month.
* A good automatic builder is predictable: it builds in a fixed order
  (roads along the streets that exist, then power and water, then zones),
  it does not touch what the player made, and it says what it just did
  (the CityWorks Autopilot mod and the "AI mayor" experiment are praised
  for exactly this).
* What makes one character different from another is what it builds and
  what it visibly refuses to build. Differences in speed or cost are
  almost invisible to players.
* Every manager has to check water and power before it zones: a script
  that zones jobs first loses every home to a water shortage.
* A face is recognised by its outline first: hat and shoulders carry a
  portrait at 32 px, and one accent colour tells two portraits apart.

## The four managers

| | Moolah | Blossom | Boris "the Grid" | Doodle |
|---|---|---|---|---|
| **Idea** | Money above all | Beauty and fun first | Everything in a perfect grid | Builds whatever feels right |
| **Builds first** | Shops along the existing street, then industry at the far edge of the map | Homes, then trees and a plaza, then a park and a promenade | A grid of identical blocks: roads, pipes under every street, then zones in a fixed pattern | A ring road, then zones in shapes: a flower of homes, a smiley of shops |
| **Then** | A wind turbine; homes only when there are enough jobs | Fire and police cover; the first landmark the day it unlocks | Power and water at the corners of the grid | A landmark on the highest ground, a bridge whenever there is water |
| **Refuses** | Parks, trees, landmarks ("statues") | Coal; industry next to homes; never bulldozes a park | Diagonal roads; anything off the grid | Nothing |
| **Quirk** | Keeps $3,000 in reserve and celebrates every record month | Names every park and misses every tree that goes | Asks before straightening a crooked road of yours | Spends to the last dollar and takes the loan |
| **Salary per month** | $90 | $60 | $40 | $25 |
| **Hiring fee, once** | $400 | $250 | $150 | none |
| **Portrait** | Tall top hat with a gold band, dark coat, narrow shoulders | Very wide copper hat with a red flower, red coat | Tilted blue hard hat, white coat, a pencil behind the ear | Steel cap, a flower in the band, a paintbrush over the shoulder |

The two goofy managers are Boris, who cannot abide a crooked road, and
Doodle, who cannot abide a straight one. The portrait research suggested
a doomsday prepper as the fourth; Doodle fits "goofy" better and gives
the player more variety to look at.

Salaries sit against a starter income of about $600 a month and a
school's upkeep of $20, so the tycoon is a real cost and Doodle is
almost free.

## How it plays

* **Appoint**: a Managers button in the top bar (a portrait when one is
  in office, an empty chair otherwise) opens a panel with the four
  portraits, each with a line on its style, its salary and its hiring
  fee. Choosing one appoints it and charges the fee.
* **Dismiss or replace**: the same panel has "Dismiss" for the manager
  in office; choosing another replaces it (the new one's fee is charged,
  the old one's salary stops).
* **What it does**: once every three in-game days the manager takes one
  step of its plan, through the same commands the player uses (so every
  rule of the game applies: cost, placement, power and water). Nothing
  is built on a tile the player zoned, roaded or built on, unless the
  manager's style says it may straighten it (Boris asks first).
* **What it says**: each step adds one line to the notifications, for
  example "Boris: laid 8 road tiles on row 31" or "Moolah: skipped a
  park. Statues do not pay rent." At most one such line a month is kept.
* **Salary**: a "Managers" line in the monthly budget. If the city cannot
  pay the salary for three months in a row, the manager resigns with a
  message; nothing is demolished.
* **Saving**: the manager in office and its progress are saved with the
  city.

## Acceptance checks

1. With no manager, nothing is ever built by itself (a 200-day run leaves
   the player's tiles untouched).
2. Each manager, alone on the starter town for 200 days, builds a
   recognisably different city: Moolah has the most jobs and no parks;
   Blossom the most parks and trees; Boris only right-angled roads in a
   regular pattern; Doodle at least one road that is neither straight
   nor a staircase.
3. No manager ever zones a lot that has no power or water in reach.
4. No manager ever builds on a tile the player zoned or built on.
5. The budget shows the salary; after three unpaid months the manager
   resigns.
6. Dismiss, appoint another, save and reload: the right manager is in
   office.
7. A screenshot of the top bar at 1280 px and on the phone shows the
   portrait; a screenshot of the hiring panel shows four readable,
   distinguishable portraits.

## How the work is split

Four parts on separate files, so they can be built in parallel after the
plan is approved:

| Part | Owner | Files | Check |
|---|---|---|---|
| **A. Portraits**: the four busts, drawn procedurally in the low-poly kit, with a blinking idle and three moods; rendered into small canvases for the HUD | one bee | `src/render/portraits.js`, `test/portraits.test.js`, `docs/managers.png` | `npm test` |
| **B. The managers' minds**: the four styles as data, the planner that takes one step every three days through the game's commands, the salary, the resignation, saving | one bee | `src/sim/managers.js`, `src/sim/game.js`, `src/sim/city.js` (budget line only), `src/sim/save.js`, `src/sim/core.js` (catalog entry), `test/managers.test.js` | `npm test` |
| **C. The panel and the button**: the top-bar button, the hiring panel with the portraits and terms, the notifications line, the phone layout | one bee | `src/ui/hud.js`, `src/ui/managers-panel.js`, `styles/main.css`, `test/ui.test.js` | `npm test`, `npm run smoke` |
| **D. Integration**: the wiring between B and C, the 200-day runs of all four managers, the screenshots, the README section | queen | `README.md`, `PLAN.md` | all checks above |

Contract between B and C, settled before the work starts:

```
MANAGERS = [{ id, name, title, style, salary, fee, refuses, blurb }, ...]   // src/sim/core.js
game.manager            // the manager in office: { id, since, step, plan } or null
game.appointManager(id) // true if appointed (fee charged); false with a toast why
game.dismissManager()   // true if there was one to dismiss
monthlyBudget          // adds `managerSalary` to the expenses
drawPortrait(ctx, id, size, mood)  // src/render/portraits.js; mood 'ok' | 'happy' | 'broke' | 'busy'
```

## Open questions

1. **The fourth manager**: Doodle the artist (this plan) or a doomsday
   prepper who overbuilds towers and walls?
2. **Boris and your roads**: may he straighten a crooked road of yours
   after asking (this plan), or should he never touch what you built?
3. **Salaries**: are $25 to $90 a month with hiring fees of up to $400
   the right scale? A manager should cost about as much as one service
   building's upkeep.
