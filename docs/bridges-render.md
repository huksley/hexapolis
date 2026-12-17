# How a bridge is painted

A bridge is drawn in three moments, so that it sits correctly between the
things behind it and the things in front of it.

1. **The ground pass** (`drawBridge`, with the tiles): the water, the piers,
   the deck slab and its lane line, the far railing (the side away from the
   camera) and the far ramp walls.
2. **After every tile** (`drawBridgeRampFoot`, before buildings and
   vehicles are sorted and drawn): the ramps' feet on the bank tiles, and
   the **near** railing with the near ramp walls (`bridgeNearShapes()`).
3. **The sprite pass**: buildings and vehicles, back to front.

So a car behind the deck was painted before the near railing and is
covered by it; a car on the deck or in front covers the near railing; a
building on the far bank is covered by the far railing and the deck,
which were painted before it.

Which side is near: the camera looks from the south-east, so the near
side of an east-west run is +y and of a north-south run +x (in both cases
the `+p` side of the run's axes, `bridgeAxes`).

The lane line is painted as ground quads on the flat deck and baked into
the meshes along the ramps and their feet (`rampLaneDashes`), so it runs
unbroken from one bank's road to the other.

Pictures: `docs/bridge.png` (`tools/shot-bridge.js`) and
`docs/bridge-behind.png` (`tools/shot-bridge-behind.js`, a school behind
the bridge and a fire station in front of it).
