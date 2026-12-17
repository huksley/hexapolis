// Picture of the lot markers (docs/markers.png): a street with a pipe under
// it, a wind turbine and a water tower, and zoned rows on both sides where the
// lots far from the turbine have no power, the lots past the end of the pipe
// are dry, and the shops are not in demand because a factory offers more jobs
// than the village has workers. Nothing is hidden: the HUD stays.
//
//   node tools/serve.js $PORT &
//   node tools/shot.js http://localhost:$PORT/ docs/markers.png "$(cat tools/shot-markers.js)" 1280 800
(async () => {
  const g = window.citysim;
  if (g.menu.isOpen) g.menu.close();
  g.game.setSpeed(0);
  try { localStorage.setItem('hexapolis.coach.dismissed', '1'); } catch {}
  const { MAP_W: W, MAP_H: H, TILE } = await import('/src/sim/core.js');
  const { placeBuilding, recompute } = await import('/src/sim/city.js');
  const game = g.game, c = game.city;
  c.funds = 1e7;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) c.terrain[y * W + x] = TILE.GRASS;
  for (let i = 0; i < W * H; i++) { c.road[i] = 0; c.bridge[i] = 0; c.water[i] = 0; c.zone[i] = 0; c.footprint[i] = 0; }
  c.buildings.length = 0; c.nextId = 1; game.traffic.agents.length = 0;
  recompute(c);

  // Two streets 4 tiles apart (y = 32 and y = 36) joined by a short link at
  // x = 26; a pipe under the north street runs from x = 22 to x = 36 and
  // down the link to the water tower, so everything east of x = 38 is dry.
  // The turbine (reach 10) stands north of the streets at x = 30, so the
  // lots from x = 41 on have no power either.
  game.buildRoadLine(22, 32, 48, 32);
  game.buildRoadLine(22, 36, 48, 36);
  game.buildRoadLine(26, 32, 26, 36);
  game.layPipeLine(22, 32, 36, 32);
  game.layPipeLine(26, 32, 26, 37);
  game.placeBuilding('wind', 30, 29);
  game.placeBuilding('watertower', 26, 37);
  // Homes along the north street (both sides), shops along the south one.
  game.zoneRect(22, 31, 27, 1, 'residential');
  game.zoneRect(22, 33, 27, 1, 'residential');
  game.zoneRect(22, 35, 8, 1, 'commercial');
  // A powered factory on the south side of the south street, inside the
  // reach: 60 jobs against a village of a few workers, so the shops along
  // that street are not in demand even where they are served.
  game.placeBuilding('factory', 26, 38);
  // Houses on the served lots next to the markers, so the picture shows how
  // the badges sit beside grown buildings.
  for (const x of [23, 25, 27]) placeBuilding(c, 'house', x, 31);
  for (const x of [29, 31, 33]) placeBuilding(c, 'house', x, 33);
  recompute(c);

  const s = g.scene;
  s.setZoom(1); s.centerOn(34, 34); s.nightOverride = 0;
  // The scene notes the stuck lots on the first frame (day 0); four days
  // later they have been stuck for long enough to be marked.
  game.tick = 0;
  s.render();
  game.tick = 4 * 24;
  s.render();
  return 'ok';
})()
