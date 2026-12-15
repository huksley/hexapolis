// The start menu over the city, as a player sees it first.
//   node tools/shot.js http://localhost:$PORT/ docs/menu.png "$(cat tools/shot-menu.js)" 1280 800
(() => {
  const g = window.citysim;
  if (!g.menu.isOpen) g.menu.open();
  return 'menu open: ' + g.menu.isOpen;
})()
