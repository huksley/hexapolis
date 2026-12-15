// The water close up, at two moments a second apart, to see it move:
// docs/water.png is the first frame, docs/water-b.png the second.
//   node tools/shot.js http://localhost:$PORT/ docs/water.png "$(cat tools/shot-water.js)" 1200 600
//   node tools/shot.js http://localhost:$PORT/ docs/water-b.png "$(cat tools/shot-water.js | sed 's/T = 0/T = 1.3/')" 1200 600
(async () => {
  const T = 0;
  const g = window.citysim;
  if (g.menu.isOpen) g.menu.close();
  g.game.setSpeed(0);
  for (const el of document.querySelectorAll('.hud')) el.style.visibility = 'hidden';
  const { MAP_W: W, MAP_H: H, TILE } = await import('/src/sim/core.js');
  const { recompute } = await import('/src/sim/city.js');
  const c = g.game.city;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) c.terrain[y * W + x] = (x >= 30 && x <= 35) ? TILE.WATER : TILE.GRASS;
  for (let i = 0; i < W * H; i++) { c.road[i] = 0; c.bridge[i] = 0; c.zone[i] = 0; c.footprint[i] = 0; c.water[i] = 0; }
  c.buildings.length = 0; g.game.traffic.agents.length = 0;
  recompute(c);
  const s = g.scene; s.setZoom(2); s.centerOn(32.5, 32); s.nightOverride = 0;
  const tiles = await import('/src/render/tiles.js');
  s.time = T * 1000; tiles.setAnimTime(T); s.render();
  return 't=' + T;
})()
