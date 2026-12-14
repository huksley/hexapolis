// Snippet for tools/grab.js: a street with sidewalks on both sides (zoned lots
// north and south of a road running along tx), a car and a pedestrian on it.
// Usage: node tools/grab.js http://localhost:$PORT/ out.png "$(cat tools/peds-wheels-shot.js)" 640 400
// Then crop/scale with tools/peds-wheels-crop.py.
(() => {
  const g = window.citysim, s = g.scene, game = g.game, c = g.game.city;
  if (g.menu.isOpen) g.menu.close();
  game.setSpeed(0);
  c.funds = 1e7;
  const y = 33, x0 = 30;
  for (let x = x0; x < x0 + 9; x++) c.road[y * 64 + x] = 1;
  // Zoned lots north and south -> sidewalks on the N and S sides of the road.
  game.zoneRect(x0, y - 2, 9, 2, 1);
  game.zoneRect(x0, y + 1, 9, 2, 1);
  for (let d = 0; d < 20; d++) for (let t = 0; t < 24; t++) game.step();
  game.setSpeed(0);
  game.traffic.agents.length = 0;
  game.traffic.agents.push({ id: 3, x: 34.0, y: y, kind: 'car', dir: 1, tx: 35, ty: y, speed: 0, stuck: 0, px: 33, py: y, age: 0, life: 999, turns: 0, slowed: false });
  game.traffic.agents.push({ id: 4, x: 34.9, y: y, kind: 'ped', dir: 1, tx: 36, ty: y, speed: 0, stuck: 0, px: 34, py: y, age: 0, life: 999, turns: 0, slowed: false });
  game.traffic.agents.push({ id: 9, x: 32.4, y: y, kind: 'ped', dir: 3, tx: 31, ty: y, speed: 0, stuck: 0, px: 33, py: y, age: 0, life: 999, turns: 0, slowed: false });
  game.traffic.agents.push({ id: 12, x: 36.5, y: y, kind: 'truck', dir: 1, tx: 37, ty: y, speed: 0, stuck: 0, px: 36, py: y, age: 0, life: 999, turns: 0, slowed: false });
  s.setZoom(2);
  s.centerOn(34.6, y + 1.6);
  s.nightOverride = 0;
  s.render();
  const r = s.canvas.getBoundingClientRect();
  const at = (a) => { const p = s.tileToScreen(a.x, a.y); return [Math.round(p.x), Math.round(p.y)]; };
  return JSON.stringify({ zoom: s.camera.zoom, dpr: s._dpr, agents: game.traffic.agents.map((a) => [a.kind, a.x, a.y, a.dir, at(a)]) });
})()
