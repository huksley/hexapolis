// A manager's city after 600 days, seen whole: docs/managers-city-<id>.png
//   node tools/shot.js http://localhost:$PORT/ docs/managers-city-moolah.png "$(cat tools/shot-managers-city.js | sed 's/ID = .*/ID = "moolah"/')" 1280 800
(async () => {
  const ID = 'moolah';
  const g = window.citysim;
  if (g.menu.isOpen) g.menu.close();
  try { g.hud.dismissCoach(); } catch {}
  for (const el of document.querySelectorAll('.hud')) el.style.visibility = 'hidden';
  g.game.setSpeed(1);
  g.game.appointManager(ID);
  for (let d = 0; d < 600; d++) g.game.update(24 * 250);
  g.game.setSpeed(0);
  const s = g.scene; s.setZoom(0.62); s.centerOn(32, 33); s.nightOverride = 0; s.render();
  return `${ID}: pop ${g.game.city.population} buildings ${g.game.city.buildings.length}`;
})()
