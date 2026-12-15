// Picture of a bridge over a river with a car on its ramp: the west seam
// between the ramp's foot and the road, and the car tilted on the slope.
//   node tools/serve.js $PORT &
//   node tools/shot.js http://localhost:$PORT/ docs/bridge.png "$(cat tools/shot-bridge.js)" 1200 800
(async () => {
  const g = window.citysim;
  if (g.menu.isOpen) g.menu.close();
  g.game.setSpeed(0);
  const c = g.game.city;
  c.funds = 1e7;
  for (const el of document.querySelectorAll('.hud')) el.style.visibility = 'hidden';
  try { localStorage.setItem('hexapolis.coach.dismissed', '1'); } catch {}
  const { MAP_W: W, MAP_H: H, TILE } = await import('/src/sim/core.js');
  const { recompute } = await import('/src/sim/city.js');
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) c.terrain[y * W + x] = TILE.GRASS;
  for (let y = 0; y < 40; y++) for (let x = 31; x <= 33; x++) c.terrain[y * W + x] = TILE.WATER;
  for (let i = 0; i < W * H; i++) { c.road[i] = 0; c.bridge[i] = 0; c.water[i] = 0; c.zone[i] = 0; c.footprint[i] = 0; }
  c.buildings.length = 0; c.nextId = 1; g.game.traffic.agents.length = 0;
  recompute(c);
  g.game.buildRoadLine(28, 30, 36, 30);
  // A car on the west ramp, tilted with the slope (id 1 is the red car).
  g.game.traffic.agents.push({ id: 1, x: 30.75, y: 30.5, kind: 'car', dir: 1, tx: 36, ty: 30, speed: 0, stuck: 0, px: 30.75, py: 30.5, age: 0, life: 99, turns: 0, slowed: false });
  const s = g.scene;
  s.setZoom(3);
  s.centerOn(31, 30.5);
  s.nightOverride = 0;
  s.render();
  return 'bridges at x 31..33 y 30: ' + [31, 32, 33].map((x) => c.bridge[30 * W + x]).join('');
})()
