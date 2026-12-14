// Shot setup for tools/shot.js: a fixed town for before/after comparison of the
// ground (grass, zone strips). Parameters are substituted by shot-compare.sh:
//   __ZOOM__  camera zoom (1 or 2),  __NIGHT__ 0 day / 1 night
(() => {
  const g = window.citysim, s = g.scene, c = g.game.city, game = g.game;
  if (g.menu.isOpen) g.menu.close();
  game.setSpeed(0);
  c.funds = 1e7;
  const st = c.starter || { x: 30, y: 30, w: 8, h: 8 };
  const x0 = st.x - 4, y0 = st.y - 4;
  // A road ring with two crossings, pipes on the ring.
  game.buildRoadLine(x0, y0, x0 + 12, y0);
  game.buildRoadLine(x0, y0 + 6, x0 + 12, y0 + 6);
  game.buildRoadLine(x0, y0, x0, y0 + 6);
  game.buildRoadLine(x0 + 12, y0, x0 + 12, y0 + 6);
  game.buildRoadLine(x0 + 6, y0, x0 + 6, y0 + 6);
  game.layPipeLine(x0, y0, x0 + 12, y0);
  game.layPipeLine(x0, y0, x0, y0 + 6);
  game.layPipeLine(x0 + 12, y0, x0 + 12, y0 + 6);
  // Three lots: one grown residential, one grown commercial, one left empty
  // (so the zone strips of an unbuilt parcel are visible too).
  game.zoneRect(x0 + 1, y0 + 1, 4, 4, 1);
  game.zoneRect(x0 + 7, y0 + 1, 4, 4, 2);
  for (let d = 0; d < 40; d++) for (let t = 0; t < 24; t++) game.step();
  game.zoneRect(x0 + 7, y0 + 1, 4, 4, 2);
  s.setZoom(__ZOOM__);
  s.centerOn(x0 + 6.5, y0 + 3.5);
  s.setNightOverride(__NIGHT__);
  s.render();
  return 'zoom ' + s.camera.zoom + ' night ' + __NIGHT__ + ' buildings ' + c.buildings.length;
})()
