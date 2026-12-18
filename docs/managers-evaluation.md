# City managers: before and after the rework

Measured with `node tools/measure-managers.js --days 600 --seeds 1,2,3`:
each manager alone on the starter town of three maps, 600 in-game days.
The baseline is `docs/managers-baseline.tsv`; the maps after the rework
are in `docs/managers-maps/` (one character per tile: `#` a street, `B`
a building, `w` a turbine, `t` a tower, `L` a landmark, `p` a park, `r c
i` zoned lots).

## What was wrong

Every plan zoned whichever tiles already had a road, power and water, so
a manager filled the one street it had laid and then extended from its
end. The cities were thin rows of buildings along single streets, most of
the map stayed empty, and growth stopped once the money or the demand ran
out.

## The rework

A block planner (`src/sim/managers-blocks.js`, `docs/managers-blocks.md`)
lays each neighbourhood as short connected blocks: two rows of lots
between parallel streets, a connector at each end, pipes under the
streets, power and water brought to the lots before zoning, the next
block placed beside the streets that exist. The rules come from a
research pass on city-building strategy and urban planning: short blocks
whose lots all touch a street, roads then utilities then zoning, growth
outward from the core, industry away from homes, jobs within reach of
homes, services in the centre of each neighbourhood.

Each manager's plan decides where the next block goes and what it holds:
Moolah over-zones jobs until they exceed his residents; Blossom keeps
homes among green with industry nine tiles out; Boris lays every block on
one lattice so the streets line up into avenues; Pat doubles the
utilities and rings the homes with industry.

## The numbers (600 days, seeds 1, 2, 3)

| Manager | Residents before → after | Buildings before → after | Growth in the last 200 days before → after | Dead-end roads before → after |
|---|---|---|---|---|
| Moolah | 632–816 → 944 | 133–180 → 239–246 | 0–8 → 72–81 | 3–6 → 0 |
| Blossom | 2072–3296 → 1888–2296 | 102–261 → 191–200 | 0–18 → 56–74 | 4–13 → 2 |
| Boris | 744–760 → 944–992 | 174–179 → 208–217 | 43–48 → 66–71 | 21 → 1–3 |
| Pat | 1664–3040 → 3264–4104 | 70–232 → 172–203 | 0–50 → 51–72 | 3–22 → 1 |

What each city is like now:

* **Moolah**: 1,070 to 1,088 jobs for 944 residents, 59 to 60 shops and
  57 to 58 industrial buildings, no parks (a statue pays no rent), funds
  never below his $3,000 reserve.
* **Blossom**: 86 to 91 parks, trees and plazas, 2 to 3 landmarks, 13 to
  17 industrial buildings (none before), happiness 79 to 84, the highest
  of the four.
* **Boris**: every block on one lattice, the streets in long straight
  avenues with crossings, 319 roads of which 3 are dead ends (the starter
  town owns two).
* **Pat**: 25 to 28 turbines and 18 to 20 towers for twice the demand,
  51 to 68 industrial buildings in a ring, 3 landmarks, the loan taken.

Blossom's resident count is lower than before on two maps: her old plan
built homes without end and nothing else (no industry, no jobs), which
grew the population and then stalled. Her new city has a third fewer
residents and keeps growing, with work for them.

## What it took

The first planner had to be corrected a dozen times, each time from a
run: pipes cut through lots, towers bought that fed nothing, a pipe stub
of the starter town that held a block open for ever, blocks planned
again and again at the same place, a turbine search that gave up when
the game refused its nearest site. Two rules of the game itself were
wrong and are fixed: a water tower on a tile another tower already served
pumped nothing, and a second tower's flood stopped at the first pipe
another tower had made live.

## In the game

`docs/managers-city-<id>.png` shows each city after 600 days, seen whole
(`tools/shot-managers-city.js`): Moolah's dense commerce, Blossom's green
towers by the river, Boris's regular grid, Pat's wall of towers with the
landmarks. The planner's lines are in each manager's own words (Moolah:
"laid 8 tiles of a new street. Streets bring customers."; Boris: "laid 6
tiles of a new street. Symmetry is happiness."), so the notifications
read as the manager speaking.

## Still open

* Boris's grid is regular but small (13% of the map after 600 days): each
  block waits for its streets, pipes and utilities before it is zoned.
* Pat's jobs are about 40% of the workforce at the end, so some home lots
  stand zoned and empty until the work arrives.
* The four plans were measured on three maps; a longer run and more maps
  would show whether any of them stalls after day 600.
