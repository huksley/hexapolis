# How a manager lays out a city

The block planner (`src/sim/managers-blocks.js`) is the part of a city
manager's mind that lays out a neighbourhood the way an experienced player
does. A research pass on city-building strategy and urban planning
(`docs/managers-evaluation.md` has the sources) settled its rules:

1. **Short connected blocks.** A block is a rectangle of lots between two
   parallel streets, two tiles deep at most, closed by a connector street at
   each end. Every lot touches a street, and no street is a dead end.
2. **Utilities before zoning.** The planner lays a block's streets, pipes
   them, brings power and water to the lots (a turbine inside the cover
   nearest the block, a tower beside the block's pipes), and only then
   zones the lots.
3. **Growth from the core outward.** The next block is the free one nearest
   the centre that joins the streets already there, so the city fills in
   beside itself instead of leapfrogging to the far edge.
4. **A mix per block.** The manager says what a block holds (for example 5
   homes and 2 shops); the planner fills the lots in that order, a few per
   step, so a block grows in step with the city's demand.

## The interface

```
startBlock(ctx, { len, prefer })   // choose the next block; false when none fits
layBlock(ctx)                      // one street per step; null when they are all laid
blockNeeds(ctx)                    // 'power' | 'water' | null
serveBlock(ctx, need)              // a turbine or a tower for the block
pipeBlock(ctx)                     // pipes under the block's streets
blockReady(ctx)                    // streets laid, power and water at every lot
zoneBlock(ctx, mix)                // mix: [[zone, count], ...]; a few lots per step
blockDone(ctx)                     // every lot zoned, built, or unusable
blockMid(block)                    // the block's middle, to place the next one beside it
```

The block is kept in `state.plan.block` (plain JSON, saved with the city).

## What changed against the old plans

The old plans zoned whichever tiles already had a road, power and water,
so a manager filled the one street it had laid and then extended from its
end: thin ribbons along single streets, most of the map left empty, and
stalls once the money or the demand ran out. With the planner, the same
manager builds blocks that join into a town (measured in
`docs/managers-evaluation.md`).
