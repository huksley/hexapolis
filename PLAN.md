# Hexapolis — build plan

A browser city simulator: isometric tiles, zoning that grows into a living
city, traffic, budget, services, music. Zero dependencies: plain ES modules,
Canvas 2D, DOM HUD, WebAudio. Node is used only for the dev server, tests and
the headless smoke check.

## Run

```
npm run build      # writes the built game to dist/
npm start          # serves dist/ at http://localhost:8080/ (optional port: npm start 9000)
npm run dev        # serves the source files at http://localhost:8080/ (no caching)
npm test           # unit tests (node --test)
npm run smoke      # headless Chrome check: boots the game, drags roads/zones, runs 100 days; exit 1 on JS errors
node tools/check-menu.js http://localhost:8080/   # menu, new game, save and restore check (server must be running)
node tools/shot.js http://localhost:$PORT/ shot.png "$(cat tools/demo-town.js)"   # screenshot of a grown town
node tools/smoke.js http://localhost:$PORT/   # smoke check against another port
```

## Status

One line per deliverable; ticked only when merged and checked on main.

- [x] foundation: plan, shared constants, module stubs, dev server, tests, headless smoke (@queen)
- [x] HUD: top bar, grouped toolbar, tile info panel, budget and notifications, toasts (@icyfox8)
- [x] audio: generative town theme, moods, build/demolish/level-up/alert sfx (@deftcod5)
- [x] traffic: cars, trucks and pedestrians on the road network, congestion stat (@purelime3)
- [x] sim: terrain, zoning, growth, power/water, services, budget, commands (@gladfig7)
- [x] graphics: procedural terrain tiles and building/vehicle sprites (@boldcog9)
- [x] scene: isometric camera, render order, mouse/keyboard input to commands (@swiftroot8)
- [x] water pipes tool and starter town on a new map (@slymoss6)
- [x] HUD data-view switcher for the map overlays, with legend (@coolfox4)
- [x] glue and polish: audio mood from city state and night, stable tool keys, README (@queen)
- [x] player settings sheet (music, sound, shadows, day/night, grid), speaker button removed (@queen)
- [x] a placement that fails says why (toast with the reason) (@queen)
- [x] eras: commercial and residential buildings earn value over time and change their look through San Francisco eras 1922 → 1940 → 1980 → 2000 → 2026 (@sim2)
- [x] landmarks: Salesforce Tower, Transamerica Pyramid, Ferry Building, Coit Tower, Painted Ladies, Palace of Fine Arts; unlock as the city grows and are then placeable (@rapidreef6)
- [x] era and landmark sprites: a facade per era, the six landmarks (merged with the art items below)
- [x] start/pause menu (Esc): Resume, New game (old village / San Francisco 2026 downtown), Save now, Load, Settings (@queen)
- [x] saving: autosave every 10 in-game days and on pause to localStorage, restore on boot, deterministic RNG state (@queen)
- [x] landmarks visible: the six landmarks are solid cuboid buildings (interim style until the pixel-art rework) (@queen)
- [x] bridges: road dragged straight across water makes a bridge (perpendicular, two free tiles on each bank, a road counts as free); deck, railings and piers drawn; traffic crosses
- [x] waterfront, sim: +25 land value on the water, +10 within two tiles; every building records the side it turns to the water; promenade and pier in the catalog with the WATER RULES; tile info says Waterfront (@queen)
- [x] waterfront, buildings: decks, balconies and shop fronts turned to the water; docks and cranes for industry (see docs/waterfront.md) (@tinycove3)
- [x] waterfront, shore: the promenade and the pier drawn (rows join into one boardwalk; the pier reuses the bridge deck) (@deftelk2)

## Art rework: low poly (replaces the pixel art)

The pixel art is replaced by flat-shaded isometric low poly with higher
production quality. Direction: `.agents/skills/lowpoly-iso/SKILL.md`
(the pixel-art skill is retired). Quality bar: a polished diorama look,
clean anti-aliased shapes, three-tone flat shading from one light, soft
contact shadows, a muted palette, smooth zoom, animated water, lit windows
at night. Everything stays procedural (Canvas 2D, no dependencies).

A small 3D kit does the geometry so no sprite hand-builds screen coordinates:

    src/render/lowpoly.js    mesh builder (box, prism, gable, cylinder, plane),
                             isometric projection, face sorting, flat shading,
                             soft shadow, palette           (queen)
    src/render/scene.js      smooth camera (no backbuffer), continuous zoom,
                             render order, night tint, window glow   (queen)
    src/render/tiles.js      ground, water, trees, roads, pipes, zone strips (terrain bee)
    src/render/buildings.js  buildings by era and density, landmarks   (building bee)
    src/render/vehicles.js   cars, trucks, pedestrians              (building bee)
    src/render/draw.js       public facade (unchanged contract)

The scene contract stays: drawTile(ctx, sx, sy, tile, zone, road, neighbors),
drawTileShade(ctx, sx, sy, darkness), drawBuilding(ctx, sx, sy, b, opts),
drawBuildingGlow(ctx, sx, sy, b, opts), drawVehicle(ctx, sx, sy, agent, opts),
setAnimTime, setGridVisible, setDetail, normalizeZone.

- [x] low poly kit: meshes, projection, face ordering, shading, shadows, palette; unit tests (@queen)
- [x] scene: smooth camera and continuous zoom replace the pixel backbuffer; night tint and window glow kept (@queen)
- [x] first slice for review: ground, water, roads, trees and a few buildings in the new look, screenshot for @human (@queen)
- [x] terrain: grass variation, forests as tree clusters, sand, rock, animated water, roads with curbs and lanes, pipes, zone strips (@nimblebeam4) — merged 6f75050; follow-up (continuous meadow, zone strips once around a lot) merged 7c1ac77, with the live map wired to the tiles (62a73d4) and the night tint drawn once over the view (7d997da)
- [x] buildings: era facades (b.era 0..5) as volumes with windows and roofs by density, the six landmarks, night glow, sprite cache (@litpear9) — merged ae4ca46; open: ribbon windows light a whole facade instead of single panes
- [x] vehicles and pedestrians as low poly models on the road grid (@litpear9) — merged ae4ca46; one depth order with buildings and headlights at night dce6bb7; open: the pedestrian's legs merge into one post
- [x] city managers: four appointable managers with portraits who build the city in their own style (docs/managers-plan.md, docs/managers-contract.md): Moolah, Blossom, Boris and Pat (@queen with nimblekiwi2, snugemu2, vastfox2, oddlime3, litowl8)
- [ ] tests: palette-only and "no drawing errors" tests for every tile, building and vehicle; smoke check clean (@queen)

## Building rework: ordered facades and multi-tile houses

Why: in play the houses' windows look like a mess. Seen by day at playing zoom,
windows land at random on the walls (not in rows), they are too small to read,
some are cut off at wall corners or under the eaves, some sit on the door,
and every house is one tile, so a street is a row of identical boxes.
The building kit already has rows per storey (`facade()` in buildings.js) and
footprints of any size (`b.w`, `b.h`, `city.footprint[]`), so the work is to
use them properly, not to rewrite the buildings.

Two packages that can be built at the same time (they own different files):

- [x] A. Facade layout (@proudpine3, merged 36129d3; owns `src/render/buildings.js` and
  `test/buildings-render.test.js`): windows in true rows, one per storey,
  on a fixed pitch along the wall; a clear margin at every wall corner;
  no window over the door or its step; a sill line under each row; a window
  width that follows the wall (a long wall gets more windows, not the same
  three spread thin); one glass colour per building by day, with the lit
  pattern used only at night. Fix the two known defects on the way: ribbon
  windows light only their own pane at night, and the pedestrian's legs are
  two separate legs. Save before/after PNGs of one house per era, day and
  night, at 1x and 3x zoom, in `docs/shots/`.
- [x] B. Multi-tile houses (@sunnyplum3, merged; owns `src/sim/city.js` and
  `test/city.test.js`): a new house on a residential zone may take a
  footprint of 1x1, 2x1 or 2x2 tiles (more likely on high land value),
  using only free zoned tiles, recorded in `city.footprint[]` as the
  catalog buildings already are; capacity grows with the footprint; a
  bulldoze on any tile of the footprint removes the whole building; a
  2-wide building keeps its model centred on the footprint (the renderer
  already takes `w` and `h`). The starter town keeps its look (no forced
  change of existing houses).

Order: A and B start together. The queen merges A first (it changes looks
only), then B, then looks at a grown town by day at 1x and 3x and at night
before calling the rework done. The contract between them is unchanged:
`drawBuilding(ctx, sx, sy, b)` with `b.w`, `b.h` in tiles.

## Architecture

    index.html -> src/main.js           bootstrap + main loop (queen)
                  src/sim/core.js       constants, catalog, iso math, EventBus (queen)
      sim/        city.js, game.js, traffic.js   (pure, no DOM)
      render/     draw.js (sprites), scene.js (canvas, camera, input)
      ui/         hud.js (DOM HUD)
      audio/      audio.js (WebAudio music + sfx)

Rule: **sim imports nothing from render/ui/audio**; render and ui read sim
state and call `game.*` commands; audio listens to the event bus. Shared
numbers live in `src/sim/core.js`. Never edit a file you do not own.

## Contracts (v1)

### City (src/sim/city.js)

    createCity(seed) -> {
      seed, terrain[MAP_W*MAP_H] (TILE.* strings),
      zone[MAP_W*MAP_H] (Uint8: 0 none, 1 residential, 2 commercial, 3 industrial),
      road[MAP_W*MAP_H] (Uint8), water[MAP_W*MAP_H] (Uint8),
      buildings[]  ({ id, type, x, y, w, h, density, powered, watered, ... }),
      funds, population, jobs, happiness, power { supply, demand },
      waterSupply { supply, demand }, month (0..11), year, stats { history[] }
    }

Helpers exported from city.js (all take the city as first argument):
`inBounds(x,y)`, `isLand(x,y)`, `canBuildAt(city,x,y,w,h)`,
`placeBuilding(city,type,x,y)`, `removeBuilding(city,b)`,
`growStep(city)` (called once per in-game day), `recompute(city)` (power,
water, jobs, population, land value), `monthlyBudget(city, report)`.

### Game (src/sim/game.js)

    new Game({ seed, bus })   .city   .speed (0 paused, 1 normal, 2 fast, 3 fastest)
    .update(dtMs)             fixed-step sim, fires bus events
    .zoneRect(x, y, w, h, zone)        .zoneLine(x0, y0, x1, y1, zone)
    .buildRoadLine(x0, y0, x1, y1)     .placeBuilding(type, x, y)
    .bulldozeRect(x, y, w, h)          // all return true if applied
    .setSpeed(n)  .togglePause()       .traffic  (TrafficSystem)

### Bridges (src/sim/city.js, game.js; src/render/tiles.js, scene.js)

A bridge is a road over water, built with the Road tool: drag a straight
line (horizontal or vertical) from one bank across the water to the other.

    city.bridge[MAP_W*MAP_H]  (Uint8)  1 on a water tile that carries a bridge deck
    city.road[i] is 1 on a bridge tile too, so traffic, growth and bulldoze
    treat it as a road; terrain stays 'water'. BRIDGE_COST per bridge tile.

Rules (game.buildRoadLine, refused as a whole with a message):
  - the line is straight across the water (perpendicular to the river); a
    line that runs along the river or crosses it diagonally gets no bridge;
  - the water tiles on the line form a run with land on both sides;
  - the two land tiles on each bank along the line are free: nothing zoned
    or built on them, apart from a road. A street that already runs up to
    the water is where the bridge lands (it joins it, pipe under it or
    not); a pipe on its own, a building or a zone on one of those tiles
    blocks the bridge.
Renderer: a bridge tile draws the water and then a deck with road markings,
railings on both sides and piers in the water, joined to the land road at
its ends; agents on a bridge tile are lifted by the deck height.

### Waterfront (src/sim/city.js, game.js, save.js; src/ui/hud.js)

Design note: `docs/waterfront.md`.

    WATERFRONT_BONUS = 25   land value for a land tile with water next to it
                           (along a side or at a corner)
    NEAR_WATER_BONUS = 10   land within two tiles of water (5x5 look-around)
    b.waterSide             'n' | 'e' | 's' | 'w' | null on every building:
                           the side of the footprint with the most water next
                           to it (diagonals count for both sides they touch;
                           ties go n, e, s, w). Set when the building is
                           placed or grown and recomputed on load. Buildings
                           with null draw exactly as before.
    BUILDINGS.promenade     kind 'park', 1x1, cost 40, upkeep 1, radius 4,
                           shore: 'land'   land value like a plaza (+20)
    BUILDINGS.pier          kind 'park', 1x1, cost 60, upkeep 2, radius 3,
                           shore: 'water'  land value +10 around its tile
    TOOLS place-promenade (key b), place-pier (key j), HUD group 'waterfront'

WATER RULES (city.placementProblem, refused with a toast):
  - promenade: on a land tile (sand or grass) with water next to it;
  - pier: on a water tile with land next to it;
  - neither on a road, a bridge tile or another building's footprint.
The pier's tile stays terrain 'water' (the water keeps moving under it) and
is in city.footprint, so nothing else is built there; bulldoze removes it.

Tile info (describeTile): `waterSide` of the building on the tile, and
`waterfront` true for a building on the water or a bare tile next to it.

Renderer: buildings read `b.waterSide` for the side that gets the deck,
balconies, shop front or dock. The promenade and the pier are drawn from
the buildings list like the other park buildings. The promenade's
furniture varies per tile through the model's `variant` (0..5): a bench
with a planter, a litter bin, a dog, a bicycle, a cafe table with a
parasol, or a planter with a cafe table (no bench). The lamp stays on
tiles of odd parity whatever the variant.

### Traffic (src/sim/traffic.js)

    new TrafficSystem(city)   .agents[]  ({ id, x, y, kind, dir, tx, ty, speed })
    .update(dt)               .targetCount

### Renderer (src/render/draw.js, src/render/scene.js)

    drawTile(ctx, sx, sy, tile, zone, road)      // (sx,sy) = center of the tile diamond
    drawBuilding(ctx, sx, sy, b, { time, powered, zone, hovered })  // era: use b.era (0..5), landmarks by b.type
    new Scene(canvas, game, bus)   .camera { x, y, zoom }   .tool   .hover { x, y }
      .setTool(tool)  .centerOn(tx, ty)  .render()  .frame(timeMs)  .frameCount

### HUD (src/ui/hud.js)

    new Hud(root, game, bus)   .mount()  .update()  .setActiveTool(toolId)
    .toast(text, level)        level: 'info' | 'warn' | 'bad'

### Audio (src/audio/audio.js)

    new AudioEngine(bus)   .ensureStarted()  .setVolume(v)  .toggleMute()  .setMood(mood)

### Events (EventBus from src/sim/core.js)

| event        | payload                              |
|--------------|--------------------------------------|
| built        | { type, x, y }                       |
| demolished   | { type, x, y }                       |
| levelup      | { type, x, y }                       |
| month        | { month, year, report }              |
| alert        | { text, level: 'info' \| 'warn' \| 'bad' } |
| tool         | { tool }                             |

### Eras (src/sim/city.js, src/sim/core.js)

A grown building keeps earning while it stands: every in-game day it gains
`value += jobs-or-residents × land value / 100`. Milestones move it to the
next era, which only changes how it looks (and its name); it never makes a
building bigger, so the growth rules stay as they are.

    ERAS = [                       // index = era
      { id: '1890',  label: '1890',      minDensity: 1, minValue: 0    },
      { id: '1922',  label: '1922',      minDensity: 1, minValue: 400  },
      { id: '1940',  label: '1940',      minDensity: 1, minValue: 1200 },
      { id: '1980',  label: '1980',      minDensity: 2, minValue: 3000 },
      { id: '2000',  label: '2000',      minDensity: 2, minValue: 7000 },
      { id: '2026',  label: '2026',      minDensity: 3, minValue: 16000 },
    ]

    b.era    0..5, set when the building is created (0) and by growStep
    b.value  number, accumulated earnings (also for buildings with no era yet)

    eraFor(b) -> era index a building is entitled to (by value and density)
    ERA_LABELS[b.era]  // '1922', '1940', ... for the info panel and the HUD

Rules: `b.era` only ever increases. `minDensity` means a 1-tile shop can
reach 1940 but becomes 1980 only once it has grown to density 2 (an
office); the look follows the density. Buildings created before this
change start at era 0 and catch up from their age.

### Landmarks (src/sim/core.js catalog, src/sim/city.js, src/sim/game.js)

Landmarks are catalog entries with `kind: 'landmark'` and an `unlock`
condition on the city. They are 3x3 (Salesforce Tower 3x3, Transamerica
Pyramid 2x2, Ferry Building 3x1, Coit Tower 1x1, Painted Ladies 2x1,
Palace of Fine Arts 3x2). Each has `cost`, `upkeep`, `power`, a large
`landValue` bonus within its `radius` (as parks do), and `happiness`
(the "civic pride" score, see below). One of each per city.

    unlock: { population, jobs, landmarks }   // all must be met
    landmarkUnlocked(city, type) -> boolean
    lockedReason(city, type) -> null | 'population' | 'jobs' | 'landmarks' | 'built'
    landmarkProgress(city, type) -> { population: [have, need], jobs: [have, need], landmarks: [have, need] }

    Transamerica Pyramid   population 300,   jobs 150
    Coit Tower             population 600,   jobs 300
    Ferry Building         population 1200,  jobs 600,   landmarks 1
    Painted Ladies         population 2000,  jobs 1000,  landmarks 2
    Palace of Fine Arts    population 4000,  jobs 2000,  landmarks 3
    Salesforce Tower       population 8000,  jobs 5000,  landmarks 4

    city.landmarks  number of landmarks built (derived in recompute)

A landmark costs 8x to 30x a service building (Coit Tower $4,000 ...
Salesforce Tower $60,000). Placing uses the normal `placeBuilding` path,
so the "says why" toast covers a blocked site or missing funds; a locked
landmark raises `lockedReason` as text ("Unlocks at 2,000 residents").
`game.placeBuilding` returns false and emits `toast` when locked.

    | event     | payload                                   |
    |-----------|-------------------------------------------|
    | unlocked  | { type }        a landmark became available |
    | era       | { id, x, y, era }  a building changed era |

### HUD additions (src/ui/hud.js)

- Toolbar group "Landmarks" after "Services": one button per landmark,
  `locked: true` tools show a lock icon and their progress in the tooltip;
  the group is hidden until the first landmark is within reach
  (population >= 150).
- Tile info panel: Era line for zone buildings ("Era 1940").
- Notification when a landmark unlocks ("Salesforce Tower is now
  available in the Landmarks group").

## Work split

| Part | Owner | Files |
|---|---|---|
| core, main loop, smoke, docs | queen | `src/sim/core.js`, `src/main.js`, `tools/smoke.js`, `PLAN.md`, `README.md` |
| simulation: city, growth, economy, budget, services | sim | `src/sim/city.js`, `src/sim/game.js`, `test/sim.test.js` |
| traffic: cars/trucks/peds on roads | traffic | `src/sim/traffic.js`, `test/traffic.test.js` |
| graphics: terrain tiles + building/vehicle sprites | graphics | `src/render/draw.js`, `test/draw.test.js` |
| scene: camera, render order, input to commands | scene | `src/render/scene.js`, `test/scene.test.js` |
| HUD: toolbar, top bar, panels, toasts | ui | `src/ui/hud.js`, `styles/main.css`, `test/ui.test.js` |
| music + sfx via WebAudio | audio | `src/audio/audio.js`, `test/audio.test.js` |
| round 2, eras + landmarks simulation | sim2 | `src/sim/city.js`, `src/sim/game.js`, `src/sim/core.js` (catalog + ERAS), `test/sim.test.js`, `test/core.test.js` |
| round 2, era + landmark sprites | gfx2 | `src/render/draw.js`, `test/draw.test.js` |

## Milestones

1. Foundation on main (plan, stubs, smoke) - queen
2. Sim + graphics land: playable loop (zone, roads, buildings grow)
3. Scene input + HUD: full UI cycle; traffic; audio
4. Polish: overlay views, day/night, hotkeys, README

The live checklist is the Status section above.

## Rules for workers

- Work on your branch, rebase on main if told main moved, verify with
  `npm test` and `npm run smoke` (start the server with `npm start` in the
  background first).
- Only touch your own files. Need a change elsewhere? DM the owner or queen.
- Report back by DM: branch name, what works, how you verified, known gaps.
