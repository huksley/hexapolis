---
name: lowpoly-iso
description: Art direction for Hexapolis: flat-shaded isometric low poly, procedural meshes drawn with Canvas 2D, three-tone faces, soft shadows, a cohesive muted palette, smooth zoom. Read before touching anything in src/render.
---

# Low poly isometric art direction

Hexapolis looks like a polished low poly diorama (think Pocket City or Mini
Motorways, not Minecraft): clean anti-aliased shapes, flat shading with a
clear light, a restrained palette, soft contact shadows, smooth camera
zoom. Everything is drawn in code with Canvas 2D; no images.

## Camera and projection

* Fixed isometric camera, 2:1 ground diamonds (64x32 world units per tile
  at zoom 1). World space: x and y on the ground plane, z up. A point is
  projected with `iso(x, y, z)` from `src/render/lowpoly.js`:
  screen = ((x - y) * 32, (x + y) * 16 - z). Never hand-build screen
  coordinates for a 3D shape; build the mesh and let the kit project it.
* The camera pans and zooms smoothly (continuous zoom 0.5..2, no
  snapping, no integer scale). Canvas is anti-aliased; `imageSmoothingEnabled`
  stays true.
* Buildings rise from the ground; the painter's algorithm draws back to
  front (sort by footprint x + y + h), and a mesh sorts its own faces by
  depth so nothing inside a building shows through.

## Light and shading

* One directional light from the upper left: the two vertical faces of a
  box get different tones (left/top face lighter, right/bottom face darker),
  the top face is lightest. Use `shade(colour, factor)` from the kit; never
  pick ad-hoc colours for a face.
* Three tones per material: base, light (about +12% lightness), dark (about
  -18%). Outlines are never drawn; a shape is read by its shading and its
  silhouette. Dark creases only where two faces meet inside one object.
* Contact shadows: every building, tree and vehicle has a soft translucent
  shadow (rgba(20, 30, 50, 0.18)) hugging its footprint toward the lower
  right. No cast shadow lengths, no gradients on faces.
* Night: the scene tints the world with a blue shade; lit windows are drawn
  again above it (warm yellow, varied per window), so lights stay bright.

## Palette

The palette lives in `src/render/palette.js` (single source; a unit test
checks every drawn pixel against it). Muted, slightly desaturated, with
enough contrast between neighbours:

* ground: grass `#8fcf6f` / `#86c666`, forest floor `#5fa857`, sand
  `#e9dca8`, rock `#b4b7bd`, water `#4f9fe0` with lighter waves `#8cccf2`
* roads: asphalt `#4a4e57`, curb `#d8d6cf`, lane `#f2d16b`
* walls: cream `#f1e6d2`, brick `#c96f5a`, plaster `#e9e1cf`, concrete
  `#c9c9c4`, glass `#9fd0ea`, steel `#aeb6bf`
* roofs: terracotta `#d9855f`, slate `#5b6570`, flat `#b9b4a9`, copper
  `#5fa58c`, gold `#e3b94f`
* accents: foliage `#4f9f4a` / `#6fbf5e` / `#3d8a3d`, trunk `#7a5539`,
  lit window `#ffd98a`, dark window `#3a4b63`

## Shapes

* Buildings are simple volumes: a box, an L of two boxes, a box with a
  pitched (gable) roof, a cylinder or a stepped tower. Details are added as
  small volumes (chimneys, balconies, awnings, rooftop units), never as
  texture noise. Windows are flat quads on the face, slightly inset.
* Era is read from the shape and the materials: 1890 brick boxes with
  pitched roofs and small windows; 1922 plaster with ribbons of windows;
  1940 and 1980 concrete slabs and flat roofs; 2000 and 2026 glass towers
  with setbacks. Density sets the number of floors.
* Trees: a trunk box plus a faceted canopy (a cone or a low sphere of 6-8
  facets), two or three sizes, in three greens. Forests are clusters, not
  one tree per tile.
* Vehicles: a low box body with a cabin box and four wheel cylinders,
  pedestrians as a small capsule with a head sphere, both in palette colours.
* Water: flat with slow moving lighter polygon waves and a lighter rim on
  the shore.
