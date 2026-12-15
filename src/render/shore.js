// Waterfront models: the promenade (a paved walk with a railing along the
// water) and the pier (a wooden deck on posts over the water). Both are
// 1x1 park buildings from the catalog (kind 'park', see the Waterfront
// contract in PLAN.md) and are drawn from the buildings list like the
// other buildings: buildings.js routes their types here.
//
// The scene hands each of them a `shore` mask (bits 1 N, 2 E, 4 S, 8 W:
// water next to the tile) and a `parity` ((x + y) & 1), so a row of
// promenades alternates its lamps and the pier knows where the land is.
//
//   promenadeModel(v, x0, y0, x1, y1, shore, parity) -> height of the top
//   pierModel(v, x0, y0, x1, y1, shore, parity)      -> height of the top
//
// `v` is the mesh builder (lowpoly.js); coordinates are tile units with the
// tile spanning -0.5..0.5, z up. The stubs below only lay a surface so the
// game runs; the real models are the shore bee's work.
import { C } from './palette.js';

export function promenadeModel(v, x0, y0, x1, y1, shore = 0, parity = 0) {
  v.top(x0 - 0.05, y0 - 0.05, x1 + 0.05, y1 + 0.05, 0.012, C.pavement);
  return 0.1;
}

export function pierModel(v, x0, y0, x1, y1, shore = 0, parity = 0) {
  v.top(x0, y0, x1, y1, 0.3, C.pavement);
  return 0.3;
}
