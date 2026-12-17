# Design review: how Hexapolis plays, and what to fix first

A review of the game as it is on `main` (December 2026), against what
players and reviewers say about other small city builders. Written for
deciding the next round of work; nothing here is built yet.

## How this was checked

* A headless first session: the starter village, one street and a spur
  zoned off its road, a pipe along the street, 60 in-game days (six
  minutes at 1x). `tools/shot-stall.js` reproduces it in the browser.
* A benchmark of browser and open-source builders (micropolisJS, TheoTown,
  Citybound, IsoCity, the 2025–26 itch.io micro-builders) and of what
  reviews say makes Cities: Skylines, SimCity 4 and their peers satisfying.
* Reading the simulation (`src/sim/city.js`, `game.js`, `traffic.js`).

## What already works

* **The core loop is real.** Zoned lots grow buildings that need a road,
  power and water; buildings age, upgrade to denser types on valuable
  land, change era, are abandoned without utilities and are finally
  demolished. This is the SimCity loop, and many browser builders stop
  before it.
* **Money is balanced for a first hour.** The session made about +$290 a
  month against small upkeep. A wind turbine is $500 and a fire station
  $2,500, so the player can afford one meaningful thing every few
  minutes. That is the "tight but fair" pacing Cities: Skylines is
  praised for.
* **The city is alive to look at.** Moving water, cars that tilt on
  ramps, pedestrians, lit windows at night, generative music with moods.
  Reviews name exactly these as the cues that make a city feel lived in.
* **The information views exist**: power, water, land value, pollution,
  fire, police, traffic, each with a legend.
* **Placement explains a refusal**, there is an inspect tool, autosave,
  and a starter village instead of an empty map.

## The problems, most important first

### 1. The game does not say why a lot stays empty

In the session, 12 of the 17 still-empty lots were outside the wind
turbine's reach and 5 were two tiles from the pipe (water reaches only
tiles next to a pipe). The top bar showed `Power 25/30` and `Water 24/60`,
both healthy, because the alerts fire only on a city-wide shortage. The
city looked finished and simply stopped growing after about day 40.

Reviewers of Cities: Skylines, SimCity 4 and micropolisJS all name the
same complaint: "buildings are abandoned and I don't know why". The games
they praise put a small icon over the building with the reason on hover.

**Fix.** A reason marker over every zoned lot that has wanted a building
for a few days and cannot get one: no road, no power, no water, no demand.
Hover text says what to build. The power and water views should also show
lots that are zoned but out of reach. This is the one change most likely
to turn the first ten minutes from confusing into satisfying.

### 2. Water's rule is invisible

A pipe along the street waters the road tiles beside it, not the lots
across the road. A player who pipes the main street and zones both sides
sees one side grow and the other stay empty, with no cue.

**Fix.** Covered by the marker above. Also consider letting water reach
two tiles from a pipe (the lots across a road), which matches what
players expect and removes the trap without a rule change players must
learn.

### 3. Nothing is at stake

A negative balance only turns the funds red. Building is refused until
taxes bring the money back, so the worst case is waiting. Every peer the
reviews call a game has a recoverable failure: SimCity 2000's deficit,
fires in TheoTown and Cities: Skylines, bankruptcies in the micro-builders.

**Fix, in order of size.**
* Small: a loan (one click, $10,000, repaid from taxes over 24 months).
* Medium: fires. A building without fire cover has a small chance to
  burn; a station within reach sends a truck and limits the damage. This
  also gives the fire station a job beyond land value.
* Later: crime with police, in the same shape.

### 4. Happiness never moves in the first hour

It reads 50 from the first day to the last. It changes only with
services, parks and jobs, and the first hour has none, so players learn
to ignore the number.

**Fix.** A short list of the citizens' worst problems ("No jobs nearby",
"No fire cover"), as in SimCity's evaluation and Cities: Skylines' city
panel. It gives happiness a cause, and it tells the player what to build
next. Small changes to the base score are secondary to this.

### 5. Jobs never appear, so the RCI loop stalls

Shops and factories need a workforce and a place for it to shop and work;
in the session neither grew in 60 days. The first commercial and
industrial buildings need a gentler start (a shop should appear once
there are about 20 residents within reach).

### 6. Traffic is decoration

Cars pick a random road at every junction; nobody travels from home to
work. There is therefore no real congestion and no reason to plan a
second road or a bridge. This is the largest gap against Cities:
Skylines, TheoTown and Gridlock ("every trip is real"), and the most
expensive to close.

**Fix, in steps.** First give each vehicle a destination (a shop or a
factory) and route it along roads, so the count on a street comes from
where buildings are. Congestion then becomes a real consequence of
layout. Full pathfinding with jams can follow later.

### 7. Eras do not drive the game

A building's era changes its look only. SimCity's dated technology and
TheoTown's ranks gate what the player can build, which is the "there is
always something to unlock" pacing reviews praise.

**Fix.** Let the era or the population unlock the catalog: solar farms
after 1940, the hospital at 150 residents, and so on. The landmark
unlocks already work this way and can be the model.

## Smaller gaps the peers cover

* A task list for the first minutes that ticks off and can be reopened
  (Cities: Skylines II, Timberborn). The current three-step coach is
  dismissed once and gone.
* The matching data view opens when a tool is picked (Cities: Skylines II).
* Undo for the last road or zone drag.
* Touch and pen input.
* Weather and seasons; scaffolding while a building rises.

## Suggested order

1. Reason markers on stuck lots, and the two-tile water reach (fixes 1
   and 2). One small change, the largest gain.
2. The "worst problems" list and a gentler start for shops (fixes 4 and
   5).
3. Loans, then fires (fix 3).
4. Vehicle destinations (fix 6).
5. Catalog unlocks by era or population (fix 7).

Items 1 and 2 touch `src/sim/city.js`, `src/render/scene.js` and the
HUD; they can be built by one bee in a short round. Items 3 and 5 are
independent of each other and of item 4, so they can run in parallel
once the first round is merged.
