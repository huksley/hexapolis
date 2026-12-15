// Shot setup for tools/shot.js: a straight shore with a row of six
// promenades, two piers over the water (one of each parity) and a corner
// turns (a promenade with two water sides).
//   node tools/shot.js http://localhost:$PORT/ docs/waterfront-shore.png "$(cat tools/shot-waterfront-shore.js)" 1280 600
// The camera and the time of day are set after this script: for a night
// shot set window.shoreNight = 1 before it (see shot.js: the script runs
// before the shot).
(async () => {
  const g = window.citysim;
  if (g.menu.isOpen) g.menu.close();
  g.game.setSpeed(0);
  const c = g.game.city;
  const { MAP_W: W, MAP_H: H, TILE } = await import('/src/sim/core.js');
  const { recompute, placeBuilding } = await import('/src/sim/city.js');
  // A straight shore on the east bank of the village river (the river runs
  // north-south around x = 50 on this map): water for x > SX, sand on the
  // two bank columns.
  const SX = 48, Y0 = 22, ROWS = 6;
  // Hide the welcome card (it covers the shore).
  const gotIt = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Got it');
  if (gotIt) gotIt.click();
  for (let y = 0; y < H; y++) {
    for (let x = SX - 1; x < W; x++) {
      const i = y * W + x;
      c.terrain[i] = x > SX ? TILE.WATER : TILE.SAND;
      c.road[i] = 0; c.zone[i] = 0; c.bridge && (c.bridge[i] = 0);
    }
  }
  // Bulldoze what stands there (the starter town is near the centre, well
  // south of the rows).
  for (const b of [...c.buildings]) if (b.x >= SX - 1 && b.y >= Y0 - 2 && b.y <= Y0 + ROWS + 2) { c.buildings.splice(c.buildings.indexOf(b), 1); for (let j = 0; j < (b.h || 1); j++) for (let k = 0; k < (b.w || 1); k++) c.footprint[(b.y + j) * W + b.x + k] = 0; }
  // The corner: water also to the south of the last row, so the promenade
  // there has water on its east and south sides.
  for (let x = SX - 1; x < W; x++) c.terrain[(Y0 + ROWS) * W + x] = TILE.WATER;
  for (let y = Y0; y < Y0 + ROWS; y++) c.terrain[y * W + SX] = TILE.SAND;
  recompute(c);
  c.funds = 1e7;
  for (let y = Y0; y < Y0 + ROWS; y++) {
    const p = placeBuilding(c, 'promenade', SX, y);
    if (!p) console.warn('promenade refused at', SX, y);
  }
  for (const y of [Y0 + 1, Y0 + 4]) {
    const p = placeBuilding(c, 'pier', SX + 1, y);
    if (!p) console.warn('pier refused at', SX + 1, y);
  }
  // A second pier tile continues the first pier out into the water.
  const p2 = placeBuilding(c, 'pier', SX + 2, Y0 + 1);
  if (!p2) console.warn('pier refused at', SX + 2, Y0 + 1);
  const s = g.scene;
  s.camera.zoom = 2;

  s.centerOn(SX + 0.2, Y0 + ROWS / 2 - 0.5);
  s.setNightOverride(window.shoreNight || 0);
  s.render();
  return 'shore at x=' + SX + ' rows ' + Y0 + '..' + (Y0 + ROWS - 1) + ' buildings ' + c.buildings.length;
})()
