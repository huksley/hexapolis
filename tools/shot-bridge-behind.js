// A building on the far bank behind the bridge's far railing, and a car on
// the west ramp: the far railing must cover the building's foot, the near
// railing must cover the car's wheels, and the lane line must run unbroken.
//   node tools/shot.js http://localhost:$PORT/ docs/bridge-behind.png "$(cat tools/shot-bridge-behind.js)" 1200 600
(async () => {
  const g = window.citysim;
  if (g.menu.isOpen) g.menu.close();
  g.game.setSpeed(0);
  const c = g.game.city; c.funds = 1e7;
  for (const el of document.querySelectorAll('.hud')) el.style.visibility = 'hidden';
  const { MAP_W: W, MAP_H: H, TILE } = await import('/src/sim/core.js');
  const { recompute, placeBuilding } = await import('/src/sim/city.js');
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) c.terrain[y * W + x] = TILE.GRASS;
  for (let y = 0; y < 40; y++) for (let x = 31; x <= 33; x++) c.terrain[y * W + x] = TILE.WATER;
  for (let i = 0; i < W * H; i++) { c.road[i] = 0; c.bridge[i] = 0; c.water[i] = 0; c.zone[i] = 0; c.footprint[i] = 0; }
  c.buildings.length = 0; c.nextId = 1; g.game.traffic.agents.length = 0;
  recompute(c);
  g.game.buildRoadLine(28, 30, 36, 30);
  // A house on the far bank, directly behind the bridge's far railing.
  c.funds = 1e7;
  const put = (t, x, y) => { const ok = g.game.placeBuilding(t, x, y); return t + '@' + x + ',' + y + ':' + ok; };
  const log = [put('fire', 35, 27), put('school', 29, 27)];
  c.funds = 1e7;
  recompute(c);
  const s = g.scene; s.setZoom(2); s.centerOn(32, 29.4); s.nightOverride = 0;
  s.render();
  return log.join(' ') + ' buildings ' + c.buildings.length;
})()
