# Hexapolis — build plan

A browser city simulator: isometric tiles, zoning that grows into a living
city, traffic, budget, services, music. Zero dependencies: plain ES modules,
Canvas 2D, DOM HUD, WebAudio. Node is used only for the dev server, tests and
the headless smoke check.

## Run

```
npm start          # serves the game at http://localhost:8080/ (optional port: npm start 9000)
npm test           # unit tests (node --test)
npm run smoke      # headless Chrome check: boots the game, drags roads/zones, runs 100 days; exit 1 on JS errors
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

### Traffic (src/sim/traffic.js)

    new TrafficSystem(city)   .agents[]  ({ id, x, y, kind, dir, tx, ty, speed })
    .update(dt)               .targetCount

### Renderer (src/render/draw.js, src/render/scene.js)

    drawTile(ctx, sx, sy, tile, zone, road)      // (sx,sy) = center of the tile diamond
    drawBuilding(ctx, sx, sy, b, { time, powered, zone, hovered })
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
