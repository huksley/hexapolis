# Hexapolis

A city simulator that runs in the browser, built by a hive of AI agents.
Isometric map, zoning that grows into a town, power, water, services,
budget, traffic, day and night, and generative music. No dependencies:
plain JavaScript, Canvas 2D, DOM and WebAudio.

## Run

```
npm start
```

Open http://localhost:8080/ and click the page once so the music can start.
(Node 18 or newer is the only requirement.)

## Play

You start with a small village core: a road, a few zoned lots, a wind
turbine and a water tower. Houses, shops and factories grow on zoned tiles
that are next to a road and supplied with power and water.

1. **Roads** (key 3): drag on the map to lay streets out from the village.
2. **Zones** (keys 4, 5, 6): drag over tiles beside the roads to zone
   homes, shops and industry. Buildings appear over the following days and
   grow taller where land is valuable.
3. **Power** (keys 7, 8, 9): wind turbines, solar farms and coal plants
   each supply the buildings within their reach.
4. **Water** (key 0 for the tower, the pipe tool for pipes): a water tower
   serves the buildings it can reach through adjacent water pipes.
5. **Services and parks**: fire, police, schools and hospitals raise land
   value and happiness, as do parks, plazas and trees. Industry and coal
   plants pollute their surroundings.

The top bar shows funds, population, jobs, happiness, power and water. At
the end of each month you pay upkeep and collect taxes. Buildings without
power or water are abandoned after a while and eventually fall into ruin.

Controls:

- Left drag: use the selected tool. Right or middle drag, arrow keys or
  WASD: pan. Mouse wheel: zoom.
- Space: pause. The speed buttons set 1x, 2x or 3x.
- Inspect (key 1): click a tile to see its details in the bottom-right panel.
- Data views (bottom-left buttons): power, water, land value, pollution,
  fire, police and traffic. Esc returns to the normal view.
- M mutes the music.

## Checks

```
npm test           # unit tests
npm run smoke      # boots the game in headless Chrome, drags roads and
                   # zones, runs 100 in-game days; fails on JS errors
```

`npm run smoke` needs the game served (`npm start` in another terminal)
and Google Chrome.

## Layout

    src/sim/      city, game commands, traffic, music mood (no DOM)
    src/render/   tiles and sprites (draw.js), camera and input (scene.js)
    src/ui/       the HUD
    src/audio/    music and sound effects
    tools/        dev server and the headless smoke check
    test/         unit tests

See PLAN.md for the contracts between the modules.
