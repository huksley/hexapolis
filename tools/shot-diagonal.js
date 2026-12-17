// Roads and pipes dragged at an angle connect at every step (corner tiles
// between the diagonal ones), so traffic and water can follow them.
//   node tools/shot.js http://localhost:$PORT/ docs/diagonal.png "$(cat tools/shot-diagonal.js)" 1200 700
(async () => {
  const g = window.citysim;
  if (g.menu.isOpen) g.menu.close();
  g.game.setSpeed(0);
  for (const el of document.querySelectorAll('.hud')) el.style.visibility = 'hidden';
  const { MAP_W: W, MAP_H: H, TILE } = await import('/src/sim/core.js');
  const { recompute } = await import('/src/sim/city.js');
  const c = g.game.city;
  c.funds = 1e7;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) c.terrain[y * W + x] = TILE.GRASS;
  for (let i = 0; i < W * H; i++) { c.road[i] = 0; c.bridge[i] = 0; c.water[i] = 0; c.zone[i] = 0; c.footprint[i] = 0; }
  c.buildings.length = 0; c.nextId = 1; g.game.traffic.agents.length = 0;
  recompute(c);
  g.game.buildRoadLine(24, 30, 36, 34);   // a shallow angle
  g.game.buildRoadLine(24, 36, 36, 40);   // the same angle, dragged the other way
  g.game.layPipeLine(24, 32, 36, 36);     // a pipe along the second road
  recompute(c);
  g.game.traffic.update(4);
  const s = g.scene; s.setZoom(2); s.centerOn(30, 35.5); s.nightOverride = 0; s.render();
  return 'ok';
})()
