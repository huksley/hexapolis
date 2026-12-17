// The desktop HUD at a given width with the menu and the coach closed.
//   node tools/shot.js http://localhost:$PORT/ docs/desktop.png "$(cat tools/shot-desktop.js)" 1280 800
(() => {
  const g = window.citysim;
  if (g.menu.isOpen) g.menu.close();
  try { localStorage.setItem('hexapolis.coach.dismissed', '1'); } catch {}
  try { g.hud.dismissCoach(); } catch {}
  return 'phone layout: ' + document.body.classList.contains('is-phone') + ' width ' + window.innerWidth;
})()
