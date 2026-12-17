# Phone touch controls

How the map is driven with fingers (implemented in `src/render/scene.js`,
tested in `test/scene.test.js`). The mouse and trackpad behave exactly as
before: left drag uses the tool, right or middle drag pans, the wheel zooms,
a trackpad two-finger drag pans and a trackpad pinch zooms.

## Gesture table (as implemented)

| Gesture | What it does |
| --- | --- |
| **One finger drag** (any tool) | **Pans** the map. The camera follows the finger from the first pixel, with no threshold and no lag (the same camera move as a right-button drag). Nothing is ever built by a one-finger drag. |
| **Tap** (one finger, moved < 10 CSS px, released within 400 ms) | **Uses the tool on the tile under the finger**, like a desktop click: a building tool places one building, bulldoze clears one tile, a zone tool zones the one tile, the road or pipe tool lays a one-tile line. With **Inspect** (or no tool) the tap **selects** the tile; a tap on the sky deselects. |
| **Long press** (one finger held still for 500 ms, click tool) | Shows the placement ghost under the finger without placing; **releasing places** the building (the tap duration limit is waived for a long press). If the finger moves first, it is a pan. |
| **Two-finger pinch** (the distance between the fingers changes by more than 12 %) | **Zooms** around the midpoint of the two fingers, continuously and by the fingers' own ratio (100 px apart → 150 px apart is 1.5×), clamped to the normal zoom range 0.5..2. A pinch never pans or builds. |
| **Two-finger drag, no line tool selected** (inspect, a building tool, bulldoze, a zone tool) | **Pans**: the map follows the midpoint of the two fingers, exactly like the one-finger pan. |
| **Two-finger drag, line tool selected** (road, water pipe) | **Lays the line** from where the gesture began to where the midpoint ends: the start tile is the midpoint's tile when the second finger landed, the end tile is the midpoint's tile on release. The connected line (`tileLine`, the same staircase the desktop drag previews) is shown while dragging and applied on release with the same call the desktop makes (`buildRoadLine`, `layPipeLine`). |
| Pinch during a line gesture | If the fingers spread or close by more than 12 %, the gesture becomes a pinch: the line is dropped and nothing is built. |

So a stray touch with a build tool selected places nothing, a two-finger
gesture never zooms when the player meant to move, and a pinch never builds.

## Why the pinch has a small hysteresis

One finger's move event always arrives before the other's, so for one event
the distance between the fingers changes in the middle of any two-finger
drag. The pinch therefore only starts when the distance is past 12 % for two
consecutive move events; the zoom then catches up with the whole change
since the gesture began, so the first 12 % are not lost.

## How it is implemented

- Fingers arrive as **pointer events with `pointerType === 'touch'`** (iOS 13+
  and Android send them for every finger). The scene keeps the active
  fingers in a `Map` by pointer id. The **touch events** of the same gesture
  (`touchstart/move/end/cancel`) are cancelled with `preventDefault()` (the
  listeners are non-passive) and otherwise ignored, so nothing is counted
  twice. In a browser that leaves the pointer events out for fingers, the
  touch events drive the very same gesture code instead.
- The scene sets `touch-action: none`, `user-select: none` and
  `-webkit-touch-callout: none` on the canvas from its constructor (the
  stylesheet is not this module's to change), so the browser neither scrolls
  nor zooms the page behind the map, and iOS shows no selection magnifier or
  callout. Every touch event is cancelled on top of that, which also stops
  the double-tap zoom and the compatibility mouse events after a tap.
- There is no hover on a touch screen: `scene.hover` follows the finger only
  while a finger is down (it drives the tile under a tap and the line
  preview), and goes back to `(-1, -1)` when the last finger lifts.
- `scene.panning` is true while a finger is down in a pan (one finger, or
  two fingers without a line tool); `scene.dragging` is true during a
  two-finger line gesture. The flags behave as for a mouse drag.
- A cancelled touch (`pointercancel` / `touchcancel`, e.g. the browser took
  the gesture back) ends the gesture without a tap.
- The window losing focus forgets the fingers that are down.

## Tests

`test/scene.test.js` drives the fake canvas with synthetic pointer events
(`pointerType: 'touch'`) and synthetic touch events (`touches` /
`changedTouches` lists):

- a one-finger drag of 100 px pans the camera to the same position as a
  right-button drag of 100 px (any tool, including a build tool), with the
  map following from the first pixel and nothing built;
- a pinch from 100 px to 150 px zooms by 1.5× around the midpoint (the tile
  under the midpoint stays put), back to 1× when closing, clamped at the
  maximum; two fingers moving together pan by the midpoint's travel and do
  not zoom; a pinch whose midpoint also moves follows the midpoint;
- a tap with a build tool calls `placeBuilding` once for the tile under the
  finger (8 px of jitter is still a tap); with inspect it selects the tile;
  a tap that moves 40 px pans and places nothing; a slow release is not a
  tap but a long press is; a tap in the sky deselects; zone, bulldoze and
  road tools tap like a desktop click;
- a two-finger drag with the road tool calls `buildRoadLine` once with the
  start and end tiles of the midpoint's path, with the `tileLine` preview
  while dragging; with the pipe tool `layPipeLine`; with inspect, a building
  tool or a zone tool it pans and builds nothing; a pinch during the line
  drops it;
- pointer events and touch events for one gesture are counted once; touch
  events alone drive every gesture;
- the canvas gets `touch-action: none` and non-passive, cancelling touch
  listeners;
- the mouse tests (left drag builds, right drag pans, wheel zooms, trackpad
  pinch and pan) pass unchanged.

A headless Chrome check with real touch events (CDP
`Input.dispatchTouchEvent`, a phone viewport) confirms the same sequences
end to end in the running game: the one-finger pan moves the camera by the
finger's travel, a tap places exactly one park on the tile under the finger,
a 40 px drag places nothing, a pinch from 100 to 150 px zooms 1.0 → 1.5
around its midpoint and back, a two-finger drag pans by the midpoint's
travel, and a two-finger drag with the road tool builds the road along the
midpoint's path.
