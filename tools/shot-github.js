// The top-right HUD as a player sees it: the GitHub link beside the gear.
// Nothing is hidden; the start menu only closes if it happens to be open
// (its backdrop would cover the HUD).
//   node tools/shot.js http://localhost:$PORT/ docs/github-icon.png "$(cat tools/shot-github.js)" 1280 800
(() => {
  const g = window.citysim;
  if (g.menu.isOpen) g.menu.close();
  return 'ok';
})()
