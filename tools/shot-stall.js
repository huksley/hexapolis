// The first session from docs/design-review.md: a street and a spur zoned
// off the starter road, pipes along the street, 60 days. On main the lots
// past the turbine's reach used to stay empty with nothing to say why.
//   node tools/shot.js http://localhost:$PORT/ docs/first-session.png "$(cat tools/shot-stall.js)" 1280 800
(async () => {
  const g = window.citysim;
  if (g.menu.isOpen) g.menu.close();
  g.game.setSpeed(0);
  try { localStorage.setItem('hexapolis.coach.dismissed', '1'); } catch {}
  const { MAP_W } = await import('/src/sim/core.js');
  const c = g.game.city;
  const at = (x, y) => y * MAP_W + x;
  let rx = 0, ry = 0;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) if (c.road[at(x, y)] && x > rx) { rx = x; ry = y; }
  g.game.buildRoadLine(rx + 1, ry, rx + 8, ry);
  g.game.buildRoadLine(rx + 4, ry + 1, rx + 4, ry + 5);
  g.game.buildRoadLine(rx + 1, ry + 1, rx + 8, ry + 1);
  g.game.layPipeLine(rx + 1, ry, rx + 8, ry);
  for (let x = rx + 1; x <= rx + 8; x++) { g.game.zoneRect(x, ry - 1, 1, 1, 'residential'); g.game.zoneRect(x, ry + 2, 1, 1, 'commercial'); }
  for (let y = ry + 2; y <= ry + 5; y++) { g.game.zoneRect(rx + 3, y, 1, 1, 'residential'); g.game.zoneRect(rx + 5, y, 1, 1, 'industrial'); }
  g.game.setSpeed(1);
  for (let d = 0; d < 60; d++) for (let t = 0; t < 24; t++) g.game.update(250);
  g.game.setSpeed(0);
  const s = g.scene; s.setZoom(1.3); s.centerOn(rx + 3.5, ry + 2.5); s.nightOverride = 0;
  s.render();
  const kinds = {};
  for (const b of c.buildings) kinds[b.type] = (kinds[b.type] || 0) + 1;
  return `pop ${c.population} jobs ${c.jobs} funds ${Math.round(c.funds)} happy ${c.happiness} ${JSON.stringify(kinds)}`;
})()
