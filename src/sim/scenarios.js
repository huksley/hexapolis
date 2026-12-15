// New-game scenarios: a prepared piece of a city on a fresh map.
//
//   buildDowntown(city)   San Francisco 2026: a piece of downtown with a
//                         few towers, landmarks, streets, pipes and services,
//                         as the modern-day start. Funds are set to a
//                         starting budget. Only free land is used, never water.
import { BUILDINGS, MAP_W, MAP_H, START_FUNDS } from './core.js';
import { canBuildAt, placeBuilding, recompute } from './city.js';

export const DOWNTOWN_FUNDS = 40000;

export function buildDowntown(city) {
  const cx = MAP_W / 2 | 0, cy = MAP_H / 2 | 0;
  const put = (type, x, y) => {
    const spec = BUILDINGS[type];
    if (!spec || !canBuildAt(city, x, y, spec.w, spec.h)) return false;
    return !!placeBuilding(city, type, x, y);
  };
  // Streets: rows every 5 tiles, columns every 6, through the centre.
  for (let y = cy - 5; y <= cy + 5; y++) for (let x = cx - 9; x <= cx + 9; x++) {
    if (city.terrain[y * MAP_W + x] === 'water') continue;
    if ((y - cy) % 5 === 0 || (x - cx) % 6 === 0) city.road[y * MAP_W + x] = 1;
  }
  // Pipes under every street of the grid, as a piece of downtown has them:
  // a lot gets water only from a pipe next to it, so the lots along every
  // street can grow. (With pipes on two streets only, most of the land the
  // player zones next to the others had no water and never grew.)
  for (let y = cy - 5; y <= cy + 5; y++) for (let x = cx - 9; x <= cx + 9; x++) {
    if (city.road[y * MAP_W + x]) city.water[y * MAP_W + x] = 1;
  }

  // Landmarks first, so the skyline is complete whatever the terrain: each
  // on its own lot outside the street grid or on a reserved block.
  put('coit', cx - 7, cy - 8);
  put('paintedladies', cx - 2, cy - 8);
  put('palace', cx - 9, cy - 4);
  put('ferry', cx - 9, cy + 1);
  put('transamerica', cx + 1, cy - 4);   // the north-east block's west corner
  put('mall', cx - 5, cy + 1);           // the south-west block's west corner

  // Services outside the grid.
  put('coal', cx - 9, cy + 6);
  // The water tower stands on the north-east block, south of the pyramid,
  // next to the street that crosses the grid. It must be inside the coal
  // plant's reach (a circle of 14 tiles from the plant at the south-west
  // corner), since a tower without power floods no pipe: the lots then have
  // no water and nothing grows in the zones the player paints. From here its
  // own reach (12 tiles) covers nearly the whole grid. Water floods from a
  // tower into the pipes that touch its lot.
  put('watertower', cx + 1, cy - 2);
  // A second tower north of the grid's west end: one tower supplies 60 units
  // of water and the start's own buildings draw 86, so with one tower the
  // last of them went dry and no zone could grow for lack of spare water.
  put('watertower', cx - 7, cy - 6);
  // A third tower beside the coal plant: downtown land is valuable, so the
  // first buildings a player's zones grow upgrade within weeks (a house to an
  // apartment draws five times its water), and two towers left the start's
  // own shops dry and abandoned soon after.
  put('watertower', cx - 7, cy + 6);
  // Two wind turbines on the grid's east edge, which the coal plant's reach
  // (a circle of 14 tiles from the south-west corner) does not cover.
  put('wind', cx + 8, cy - 4);
  put('wind', cx + 8, cy + 4);
  put('fire', cx + 1, cy + 6);
  put('police', cx - 5, cy + 6);
  put('school', cx + 4, cy - 8);
  put('hospital', cx + 7, cy + 1);

  // Downtown blocks are 5 wide (x: cx-5..cx-1 and cx+1..cx+5) and 4 tall
  // (y: cy-4..cy-1 and cy+1..cy+4) between the streets. Corners not taken
  // by a landmark get a 2x2 tower or office; the back row gets 1x1 shops
  // and homes.
  const blocks = [
    [cx - 5, cy - 4, 'tower', 'office', ['shop', 'shop', 'house']],
    [cx + 1, cy - 4, null, 'office', ['shop', 'house', 'shop']],
    [cx - 5, cy + 1, null, 'office', ['shop', 'shop', 'apartment']],
    [cx + 1, cy + 1, 'apartment', 'tower', ['shop', 'shop', 'apartment']],
  ];
  for (const [bx, by, a, b, singles] of blocks) {
    if (a) put(a, bx, by);      // 2x2 on the west corner
    put(b, bx + 3, by);         // 2x2 on the east corner
    singles.forEach((t, i) => put(t, bx + 1 + i, by + 3));
  }
  city.funds = DOWNTOWN_FUNDS;
  city.starter = { x: cx - 9, y: cy - 7, w: 19, h: 14 };
  recompute(city);
  return city;
}
