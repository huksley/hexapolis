# Hexapolis

![Hexapolis: a town with a bridge over the water](docs/img/citysim.jpg)

A city simulator that runs in the browser, built by a hive of AI agents.
Isometric map, zoning that grows into a town, power, water, services,
budget, traffic, day and night, and generative music. No dependencies:
plain JavaScript, Canvas 2D, DOM and WebAudio.

## Run

```
npm run build   # once: writes the game to dist/
npm start       # serves dist/ at http://localhost:8080/
```

Open http://localhost:8080/ and click the page once so the music can start.
(Node 18 or newer is the only requirement.)

`npm start` serves the built game in `dist/`; run `npm run build` again
after a code change to see it. To work on the code, `npm run dev` serves
the source files themselves at the same address, so a reload picks up
every edit. Neither server caches: every file is sent with
`Cache-Control: no-store`.

## Static build

```
npm run build
```

Writes a self-contained copy of the game to `dist/`: one script, one
stylesheet, the icons (`favicon.ico`, `apple-touch-icon.png`, drawn by
`node tools/icons.js`) and the page, all with relative paths. Serve the folder from
anywhere (GitHub Pages, nginx, `python3 -m http.server -d dist`) or open
`dist/index.html` directly. `npm run smoke:build` builds it and runs the
headless check on the built copy.

**Analytics (optional).** The page loads nothing from outside unless you
ask for it. To add a Plausible tracker to the built page, set two
variables when you build:

```
PLAUSIBLE_URL=https://stats.example.com APP_URL=https://your-site.example npm run build
```

`dist/index.html` then carries
`<script defer data-domain="your-site.example" src="https://stats.example.com/js/collecte.js"></script>`
before the game's script. Without `PLAUSIBLE_URL` nothing is added, and
the dev page (`npm run dev`) never carries the tracker, and `npm start`
serves whatever was last built. A value that is not
a web address stops the build with the reason.

## Play

You start with a small village core: a road, a few zoned lots, a wind
turbine and a water tower. Houses, shops and factories grow on zoned tiles
that are next to a road and supplied with power and water.

1. **Roads** (key 3): drag on the map to lay streets out from the village.
2. **Zones** (keys R, C, I): drag over tiles beside the roads to zone
   homes, shops and industry. Buildings appear over the following days and
   grow taller where land is valuable.
3. **Power** (keys L for coal, N for wind, O for solar): each plant supplies
   the buildings within its reach.
4. **Water** (key T for a tower, key 4 for pipes): a water tower serves
   only the buildings it reaches through adjacent water pipes, so lay
   pipes from the tower along the streets; lots beside a pipe get water.
5. **Services and parks** (keys F, P, K, H, G, Z, E): fire, police, schools
   and hospitals raise land value and happiness, as do parks, plazas and
   trees. Industry and coal plants pollute their surroundings.

The top bar shows funds, population, jobs, happiness, power and water. At
the end of each month you pay upkeep and collect taxes. Buildings without
power or water are abandoned after a while and eventually fall into ruin.

Controls:

- Left drag: use the selected tool. Right or middle drag, arrow keys or
  WASD: pan. Mouse wheel: zoom.
- Trackpad: two-finger drag pans, pinch zooms around the cursor.
- Space: pause. The speed buttons set 1x, 2x or 3x.
- Settings (the gear button at the top right): music, sound effects,
  detailed shadows, the day/night cycle and the tile grid. Choices are
  remembered between visits. The day/night cycle is off by default
  (always daytime); switch it on for night to fall.
- Inspect (key 1): click a tile to see its details in the bottom-right panel.
- Every tool shows its key on its toolbar button.
- Data views (buttons at the bottom-left): power, water, land value,
  pollution, fire, police and traffic colour the map, and a legend along
  the bottom edge explains the colours. Esc returns to the normal view.
- A short getting-started hint appears until your first residents move in
  (or you click "Got it").
- Budget panel (top-right): funds, and after each month the income,
  expenses and net result of the month with a breakdown.
- Esc closes the settings sheet and returns from a data view to the map.

## Checks

```
npm test             # unit tests
npm run smoke        # boots the game in headless Chrome, drags roads and
                     # zones, runs 100 in-game days; fails on JS errors
npm run smoke:build  # the same check on the built copy in dist/
```

`npm run smoke` needs the game served (`npm start` or `npm run dev` in
another terminal) and Google Chrome.

## Layout

    src/sim/      city, game commands, traffic, music mood (no DOM)
    src/render/   tiles and sprites (draw.js), camera and input (scene.js)
    src/ui/       the HUD
    src/audio/    music and sound effects
    tools/        dev server and the headless smoke check
    test/         unit tests

See PLAN.md for the contracts between the modules.
