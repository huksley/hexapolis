# Portraits: how a manager's bust is built

`src/render/portraits.js` draws the four city managers as flat-shaded
low-poly busts, in code, with the kit's light and the palette. The picture
is `docs/managers.png` (128 px in the four moods, and 32 px as the top bar
shows them). Art direction: `.agents/skills/lowpoly-iso/SKILL.md`.

```
drawPortrait(ctx, id, size, mood = 'ok', t)   into size CSS px at (0, 0)
portraitCanvas(id, size, mood)                offscreen canvas, cached
portraitFaces(id, mood, blink)                the projected faces (tests)
```

`t` is optional: the panel passes the time in seconds for a 1 px bob and a
blink; the HUD leaves it out and gets a still frame. `portraitCanvas`
renders each (id, size, mood) once and hands back the same canvas after
that, so four portraits a frame cost four `drawImage` calls.

## What the research found, and how the code follows it

At 32 px a face is recognised by the **hat's outline** first, then by **one
accent colour**, then by **one prop**; the facial features barely matter
there and only add charm at 128 px. So the budget goes to the hat, the
accent and the prop, and the face is four things: two block eyes, a nose of
two triangles, a mouth, and (for three of the four) a brow.

| id | Outline | Accent | Prop | Coat |
|---|---|---|---|---|
| `moolah` | tall narrow top hat, high collar, narrow shoulders, a higher head | `gold` band | a gold coin over the hat (busy) | `roofBlue` |
| `blossom` | very wide picture hat, bob hair, white boa, the widest shoulders, a lower head | `copper` hat, `roofRed` flower | the flower | `roofRed` |
| `boris` | tilted hard hat, square jaw, a lab coat flaring at the hem | `water` | a pencil behind the ear, a `steel` wrench over the far shoulder (busy) | `wallWhite` |
| `prepper` | steel cap with an antenna, stubble, popped collar, a backpack strap, sloped shoulders | `steel`, `roofRed` tip | the antenna | `wood` |

Each portrait is 43 to 47 faces. Skin is `wallCream`, hair `trunk`, the
face's features `outline` and `brickDark`; the zone colours (R/C/I) are not
used.

## How a bust is built

1. **A camera of its own.** The bust is built in 3D in portrait units (the
   frame is 128 units wide, x to the right, y toward the viewer, z up) and
   projected by `portraitProject`: the view is yawed 30 degrees so the face
   and the head's side wall both show, and pitched 11 degrees so hat tops
   and shoulders read. The projection is a plain rotation, not the city's
   isometric one, so a portrait is a head-on bust and not a tile.
2. **Rings and slabs.** A volume is two octagon rings joined by their
   sides (`Bust.sides`, `Bust.slab`); the front ring edge is flat, so the
   face plane is one polygon. A face is drawn when its normal points toward
   the camera, shaded by the kit's `faceColour` (the light from the upper
   left: top lightest, the left wall lit, the right wall in shade).
3. **Paint order is build order.** Parts are added back to front: the prop
   behind the shoulders (Boris's wrench), the coat, the shirt, the collar,
   the neck, the hair, the head, the features, the hat, then the prop over
   the hat and the sweat drop. Each part is a function in the file
   (`coat`, `shirtV`, `collar`, `neck`, `head`, `eyes`, `nose`, `mouth`,
   `ear`, `topHat`, `pictureHat`, `domeHat`, `antenna`, `sweatDrop`).
4. **Moods move parts, they do not rebuild them.** Every 3D point of a hat
   passes through a mapper before it is projected: `roll` (lean sideways),
   `pitch` (lean toward or away from the viewer), `shift`, composed with
   `compose`. `ok` is the identity. `happy` turns the mouth up, `broke`
   turns it down and hands the hat a mapper (Moolah's top hat droops, with
   its crown shifted and lowered; Blossom's hat tips to the side and down
   over one eye; Boris's hard hat slides down and to the right; Pat's cap
   slides and the antenna bends). `busy` adds the prop (the coin, the
   wrench) and a sweat drop (`wave`) on the temple.
5. **Scale once.** The faces are projected in portrait units once per
   (id, mood, blink) and cached; `drawPortrait` multiplies by `size / 128`
   and paints them as one path per run of equal colour, clipped to the
   square. The 32 px and the 128 px portraits are the same shapes.

## The palette rule

Every colour is a palette colour or a shade of one (`shade()` from
`lowpoly.js`), which the palette test allows. The face plane and the cheek
are shaded by hand (the skin's own tone and a slightly darker one), since
the kit's light would leave a face turned toward the camera at its darkest
tone. No colour was added to the palette for the portraits.

## Adding a fifth manager

1. Add the id to `MANAGERS` in `src/sim/core.js` (part B owns the catalog);
   `PORTRAIT_IDS` in `portraits.js` lists the same ids in order.
2. Write a builder function `someone(b, mood)` next to the four, and add it
   to `BUILDERS`. Give it, in this order: the coat (`coat` with its own
   shoulder width and hem height, so its silhouette differs from the
   others), the shirt and collar, the neck, the head (`head` with a chin
   width: a wide chin ring is a square jaw), the features, then a hat.
   Reuse `topHat`, `pictureHat`, `domeHat` or write a new hat from rings;
   give the manager one accent colour and one prop.
3. Keep to about 40 to 55 faces: the test counts them.
4. Add the moods: turn the mouth (the `mood` argument of `mouth`), map the
   hat for `broke`, and add the prop and a sweat drop for `busy`.
5. Add the id to the expected list in `test/portraits.test.js` (the
   tallest and the widest are checked by name), then regenerate the
   picture: `node tools/serve.js $PORT .` and
   `node tools/shot.js http://localhost:$PORT/ docs/managers.png "$(cat tools/shot-managers.js)" 1280 800`.
