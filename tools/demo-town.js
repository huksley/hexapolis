// A JavaScript snippet for tools/shot.js that grows a show-case town in the
// running game: roads and pipes around the starter town, a coal plant, three
// zoned blocks, 400 in-game days of growth and the six landmarks. Usage:
//
//   node tools/shot.js http://localhost:$PORT/ shot.png "$(cat tools/demo-town.js)"
//
// The snippet ends with a few tunables (zoom, centre, night) that a caller
// can rewrite with sed for other shots.
(() => {
  const g = window.citysim, s = g.scene, c = g.game.city, game = g.game;
  if (g.menu.isOpen) g.menu.close();
  game.setSpeed(0);
  c.funds = 1e7;
  // Clear the starter footprint area and lay out a town around the centre.
  const st = c.starter || { x: 30, y: 30, w: 8, h: 8 };
  const x0 = st.x - 4, y0 = st.y - 4;
  // Roads: a ring plus two crossings, with pipes along the main street.
  game.buildRoadLine(x0, y0, x0 + 20, y0);
  game.buildRoadLine(x0, y0 + 10, x0 + 20, y0 + 10);
  game.buildRoadLine(x0, y0, x0, y0 + 10);
  game.buildRoadLine(x0 + 20, y0, x0 + 20, y0 + 10);
  game.buildRoadLine(x0 + 10, y0, x0 + 10, y0 + 10);
  game.buildRoadLine(x0 + 5, y0, x0 + 5, y0 + 10);
  game.buildRoadLine(x0 + 15, y0, x0 + 15, y0 + 10);
  game.layPipeLine(x0, y0, x0 + 20, y0);
  game.layPipeLine(x0 + 10, y0, x0 + 10, y0 + 10);
  game.layPipeLine(x0 + 20, y0, x0 + 20, y0 + 10);
  game.layPipeLine(x0, y0, x0, y0 + 10);
  // Power and water.
  game.placeBuilding('coal', x0 + 21, y0 + 1);
  game.placeBuilding('watertower', x0 + 21, y0 + 4);
  game.placeBuilding('wind', x0 - 2, y0 + 1);
  // Zones between the roads.
  game.zoneRect(x0 + 1, y0 + 1, 4, 4, 1);
  game.zoneRect(x0 + 6, y0 + 1, 4, 4, 2);
  game.zoneRect(x0 + 11, y0 + 1, 4, 4, 3);
  game.zoneRect(x0 + 16, y0 + 1, 4, 4, 1);
  game.zoneRect(x0 + 1, y0 + 6, 9, 4, 2);
  game.zoneRect(x0 + 11, y0 + 6, 9, 4, 1);
  // Services.
  game.placeBuilding('fire', x0 + 21, y0 + 7);
  game.placeBuilding('police', x0 + 21, y0 + 9);
  game.placeBuilding('school', x0 - 2, y0 + 4);
  game.placeBuilding('park', x0 + 12, y0 + 8);
  // Let it grow.
  for (let d = 0; d < 400; d++) for (let t = 0; t < 24; t++) game.step();
  // Landmarks in a row below the town.
  ['coit', 'transamerica', 'ferry', 'paintedladies', 'palace', 'salesforce'].forEach((t, i) => game.placeBuilding(t, x0 + 1 + i * 4, y0 + 13));
  for (let d = 0; d < 2; d++) for (let t = 0; t < 24; t++) game.step();
  // Camera.
  s.setZoom(1.5);
  s.centerOn(x0 + 10.5, y0 + 9);
  s.nightOverride = 0;
  s.render();
  return 'buildings ' + c.buildings.length;
})()
