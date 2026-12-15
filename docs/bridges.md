# Bridges — how they are drawn

A bridge is a road over water. The sim marks every water tile of a
bridge with `city.bridge[i] = 1` (and `city.road[i] = 1`); the terrain
stays `'water'`. Runs are straight (E–W or N–S), 1–8 tiles long, and
two runs may cross on one tile.

The renderer turns each marked tile into one piece of a raised deck:
a slab with concrete side walls, railings on posts, piers standing in
the river, and a ramp down to the bank at each end. Vehicles and
pedestrians on the tile are lifted onto the deck.

Pictures: `docs/img/bridges.png` (E–W run), `docs/img/bridges-vertical.png`
(N–S run), `docs/img/bridges-before.png` (the flat road on water this
replaces).

    node tools/grab.js http://localhost:$PORT/ docs/img/bridges.png "$(cat tools/bridge-shot.js)" 900 560
    node tools/grab.js http://localhost:$PORT/ docs/img/bridges-vertical.png \
      "window.bridgeShotVertical = true; $(cat tools/bridge-shot.js)" 900 560

`tools/bridge-shot.js` scans the village river for straight runs, builds
one E–W and one N–S bridge with roads on both banks, and puts a few
vehicles and a pedestrian on the decks.

## Shapes (`src/render/tiles.js`)

Everything is baked once per neighbour mask (the lowpoly kit in
`lowpoly.js`: boxes, prisms, flat faces, three-tone shading) and then
painted per tile with `drawBridge`. The mask uses the road bits
(1 N, 2 E, 4 S, 8 W); `bridgeAxes(mask)` picks the run axis from the
bits. A tile with bits on both axes is a crossing: it gets a full slab
and no railings, so the two runs merge into one deck.

| part | what is drawn |
| --- | --- |
| deck | slab, `BRIDGE_DECK_Z = 0.5` above the water, `BRIDGE_HALF = 0.4` wide, 0.14 thick; asphalt on top (`bridgeDeck`), a lit side wall (`bridgeWall`) and a shaded one (`bridgeWallDark`); lane markings as on roads |
| railings | a low bar with a lighter cap (`bridgeRail`, `bridgeRailLight`) on square posts; posts are fine detail and vanish at far zoom |
| piers | round columns (`bridgePier`) with a wider cap, standing from the river bed to under the deck, one per tile on the run axis |
| ramp | on an end tile the deck slopes down over the last tile to `RAMP_END_Z = 0.03` at the bank edge, with tapered side walls and a railing that follows the slope |
| shadow | a soft dark contact shadow baked under the slab (`rgba(20,30,50,α)`, layer −1) |

Colours live in `palette.js`: `bridgeDeck`, `bridgeDeckDark`,
`bridgeWall`, `bridgeWallDark`, `bridgeRail`, `bridgeRailLight`,
`bridgePier`, `waterLight`.

### Water around the bridge

`drawBridgeWater(ctx, sx, sy, mask)` is called by the scene in a second
pass after the tiles, so its translucent fills reach the next row. It
lays:

- a pale band along the near side of the deck on the water (the deck's
  reflection, `waterLight` at 0.42 → 0.18 alpha over three strips);
- a lighter rim around each pier (`waterLight`), the shallows where the
  water runs against the column;
- the wave strokes that the water tile would have drawn under the deck,
  so the river does not go flat around the bridge.

## Scene (`src/render/scene.js`)

- `_drawTiles`: a tile with `city.bridge[i]` is drawn with
  `drawBridge` instead of `drawTile`; the plain water, its waves and the
  tile grid are painted first inside `drawBridge`.
- After the tile loop every bridge tile gets `drawBridgeWater` at the
  same screen position.
- `Scene._bridgeNeighbors(bridge, tx, ty)` builds the mask from the
  four neighbours of a bridge tile.
- `_deckLift(city, x, y)` returns `BRIDGE_DECK_Z` on a bridge tile and
  0 elsewhere; vehicles, pedestrians and the vehicle glow are lifted by
  that amount (`HH * 2` px per tile height).
- Dragging a road over water previews the water tiles in the bridge's
  concrete colour (`bridgeWall`); land tiles keep the tool's grey.

## Tests

`test/tiles.test.js`: the sixteen baked shapes are palette-only; the
deck is above the water with a wall, railings, piers and a shadow; an
end tile has a ramp and a middle tile stays flat; `drawBridge` paints
water first and the lane on top; far zoom drops the posts but keeps
the deck; `drawBridgeWater` uses only `waterLight` and translucent
fills.

`test/scene.test.js`: bridge tiles go through `drawBridge` with masks
2, 10, 8 along a run and the bank roads stay plain tiles; a vehicle on
a bridge tile is drawn `BRIDGE_DECK_Z` tile-heights higher than one on
a land road; the drag preview tints water tiles in the bridge colour.
