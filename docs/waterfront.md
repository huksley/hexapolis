# Waterfront properties — proposal

Status: proposal, waiting for @human's choice of scope. Not built yet.

## What exists today

- Land value gets a flat `WATERFRONT_BONUS = 15` on any land tile within
  two tiles of water (`nearWater`, a 5x5 look-around in `src/sim/city.js`).
  A lot two tiles from the shore and one right on it get the same bonus.
- The bank tiles around every water tile are sand (`TILE.SAND`).
- A building by the water looks exactly like one inland. Buildings have no
  facing: the facade (windows, balconies, shopfronts) is the same on every
  side. There is no pier, boardwalk, boathouse or promenade.
- Bridges already draw a deck on piers over water with a late pass for the
  water effects (`drawBridgeWater`), which a pier can reuse.

## The design, in three layers

Each layer ships on its own. Layers 2 and 3 touch different files and can be
built in parallel once the small contract in layer 1 is on `main`.

### 1. Sim: make the waterfront real (small, queen)

- Waterfront bonus by distance: a lot that touches water (a water tile next
  to any of its tiles, diagonals count) gets +25; land within two tiles
  gets +10 (today: +15 for both). Homes on the water grow faster and taller,
  which is what "waterfront property" means to a player.
- Each building records which side faces the water (`b.waterSide`:
  `'n' | 'e' | 's' | 'w' | null`, the side with the most water next to it),
  set when it is placed or grows, derived from the terrain, saved with the
  city. Old saves get it recomputed on load.
- Tile info panel: a lot that touches water says "Waterfront" and shows the
  bonus; the land value data view already colours the map.
- Tests: the bonus by distance, `waterSide` for each shape and orientation,
  old saves without the field.

### 2. Look: buildings that face the water (medium, buildings bee)

`src/render/buildings.js` only; reads `b.waterSide` from layer 1.

- Homes (density 1): a wooden deck or porch with a railing on the water
  side, steps down to the bank; every third house or so gets a small pier
  with a rowing boat instead of a lawn. Roof and walls stay the era's.
- Apartments and towers (density 2–3): balconies and the window columns
  turn to the water; glass facades on the water side in the 2000 and 2026
  eras.
- Shops (commercial): a boardwalk cafe: an awning and tables on the water
  side, a sign facing the water.
- Industry stays as it is (a warehouse by the water is a warehouse).
- A building with `waterSide = null` draws exactly as today, so nothing
  changes inland and every existing picture and test still holds.

### 3. Tools: promenade and pier (medium, terrain bee)

`src/sim/core.js` (two building entries, queen adds them first),
`src/sim/city.js` placement rule, `src/render/tiles.js` drawing.

- **Promenade** (1x1, placed on a bank tile next to water, cost 40, upkeep
  1): a paved walk with a railing and a lamp along the water, benches. It
  raises land value like a plaza (+20 within 4 tiles) and happiness. Placed
  in a row along the shore it reads as one continuous boardwalk: railings
  join between neighbours, a lamp every other tile.
- **Pier** (1x1, placed on a water tile next to land, cost 60, upkeep 2): a
  wooden deck on posts over the water with a boat at the end, drawn with
  the bridge deck and pier code; the water effect pass runs under it. A
  small land value bonus for the lots next to its land end (+10 within 3).
- Toolbar: a "Waterfront" group with the two tools, keys shown as for the
  other tools; the tooltip names the price.

## Order and size

1. Layer 1 first (about an hour, with tests): it is the contract the other
   two read.
2. Layers 2 and 3 in parallel as two bees with disjoint files, about half a
   day each including pictures.
3. Pictures for @human: a shore with homes at each density, a boardwalk
   row, piers, day and night; a before/after pair like `docs/bridges.png`.

## Choices for @human

- Scope: all three layers, or just 1 + 2 (visible payoff first, tools later)?
- Bonus values: +25 on the water and +10 near it, or keep it modest?
- Should industry by the water also get a look (docks, cranes), or stay plain?
