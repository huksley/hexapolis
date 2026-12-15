// Picture of the water-facing buildings (docs/waterfront-buildings.png):
// a shore with homes of every shape, an apartment, a tower, a shop, an
// office, a warehouse and a factory, each touching the water on the side
// the camera sees (their east or south side). A night version of the same
// scene checks the glow of the café fronts.
//
//   node tools/serve.js $PORT &
//   node tools/shot.js http://localhost:$PORT/ docs/waterfront-buildings.png "$(cat tools/shot-waterfront-buildings.js)" 1600 900
//   node tools/shot.js http://localhost:$PORT/ /tmp/night.png "$(cat tools/shot-waterfront-buildings.js | sed 's/NIGHT = 0/NIGHT = 1/')" 1600 900
(async () => {
  const NIGHT = 0;
  const g = window.citysim, s = g.scene, game = g.game, c = game.city;
  if (g.menu.isOpen) g.menu.close();
  game.setSpeed(0);
  c.funds = 1e7;
  // The picture shows the scene, not the HUD: hide the DOM panels.
  for (const el of document.querySelectorAll('.hud')) el.style.visibility = 'hidden';
  try { localStorage.setItem('hexapolis.coach.dismissed', '1'); } catch {};
  const { MAP_W: W, MAP_H: H, TILE, BUILDINGS } = await import('/src/sim/core.js');
  const { recompute, placeBuilding, waterSideOf } = await import('/src/sim/city.js');
  const { hash01 } = await import('/src/render/lowpoly.js');
  // Clear ground: a water block toward the camera (x >= 30, y >= 24), sand
  // along its bank, grass behind it.
  for (let y = 12; y < 44; y++) for (let x = 18; x < 50; x++) {
    const water = x >= 30 && y >= 24;
    const bank = !water && ((x >= 28 && y >= 22) || (y <= 23 && x >= 28));
    c.terrain[y * W + x] = water ? TILE.WATER : bank ? TILE.SAND : TILE.GRASS;
  }
  // no roads, bridges or pipes of the start town in the picture
  for (let i = 0; i < W * H; i++) { c.road[i] = 0; c.bridge[i] = 0; c.water[i] = 0; }
  game.traffic.agents.length = 0;
  c.buildings.length = 0;
  c.footprint.fill(0);
  c.zone.fill(0);
  recompute(c);
  // The same variant hash the renderer uses (variantOf in buildings.js).
  const variantOf = (b) => {
    const n = Math.imul(b.x + 11, 73856093) ^ Math.imul(b.y + 7, 19349663) ^ Math.imul(b.id + 1, 83492791);
    return Math.floor(hash01(n) * 6);
  };
  // Place a building and give it an id whose variant satisfies `want`.
  const put = (type, x, y, era, want = () => true, shape) => {
    const b = placeBuilding(c, type, x, y);
    if (!b) throw new Error('cannot place ' + type + ' at ' + x + ',' + y);
    if (shape) { b.w = shape[0]; b.h = shape[1]; }
    for (let id = b.id; id < b.id + 400; id++) {
      b.id = id;
      if (want(variantOf(b) % 6)) break;
    }
    b.era = era;
    b.waterSide = waterSideOf(c, b.x, b.y, b.w, b.h);
    b.powered = true;
    return b;
  };
  const sides = [];
  // West of the water block: the treatment on the east side.
  sides.push(put('house', 29, 24, 0, (v) => v % 3 === 0).type + ' dock');            // 1x1, private dock and rowing boat
  sides.push(put('house', 28, 25, 1, () => true, [2, 1]).type + ' 2x1');             // 2x1
  sides.push(put('house', 29, 26, 0, (v) => v % 3 !== 0, [1, 2]).type + ' 1x2');     // 1x2
  sides.push(put('house', 28, 28, 1, (v) => v % 3 !== 0).type + ' 2x2');             // 2x2
  sides.push(put('apartment', 28, 30, 4).type + ' ' + c.buildings.at(-1).waterSide); // glass facade
  sides.push(put('tower', 28, 32, 5).type + ' ' + c.buildings.at(-1).waterSide);
  // North of the water block: the treatment on the south side.
  sides.push(put('shop', 31, 23, 1).type + ' ' + c.buildings.at(-1).waterSide);
  sides.push(put('office', 33, 22, 4).type + ' ' + c.buildings.at(-1).waterSide);
  sides.push(put('warehouse', 36, 23, 0, (v) => v % 3 !== 2).type + ' ' + c.buildings.at(-1).waterSide);
  sides.push(put('factory', 38, 22, 3, (v) => v % 3 === 2).type + ' cargo ' + c.buildings.at(-1).waterSide);
  s.setZoom(2);
  s.centerOn(32, 26.5);
  s.nightOverride = NIGHT;
  s.render();
  return sides.join(', ');
})()
