// A new game from the menu: the choice of a city manager opens by itself
// (the managers grid and "I'll build it myself").
//   node tools/shot.js http://localhost:$PORT/ docs/new-game.png "$(cat tools/shot-new-game.js)" 1280 800
(async () => {
  const g = window.citysim;
  const PHONE = 0;
  if (PHONE) { document.body.classList.add('is-phone'); g.hud._syncPhone(true); }
  try { localStorage.setItem('hexapolis.coach.dismissed', '1'); } catch {}
  try { g.hud.dismissCoach(); } catch {}
  g.game.setSpeed(0);
  window.citysimMenu.open();
  window.citysimMenu._startScenario('village');
  await new Promise((r) => setTimeout(r, 500));
  const el = document.getElementById('hud-sheet-managers');
  return `new game: panel ${el.hidden ? 'hidden' : 'open'}, manager ${g.game.manager ? g.game.manager.id : 'none'}, errors ${(window.__errors || []).length}`;
})()
