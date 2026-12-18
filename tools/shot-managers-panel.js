// Picture of the hiring panel (docs/managers-panel.png on the desktop,
// docs/phone-managers.png on the phone): the menu and the coach closed, a
// manager appointed through game.appointManager, the panel open. Returns
// a short report ending in 'ok'.
//
// Boris is appointed through the game's own appointManager, which charges
// his fee and puts him in office.
//
//   node tools/serve.js $PORT &
//   node tools/shot.js http://localhost:$PORT/ docs/managers-panel.png "$(cat tools/shot-managers-panel.js)" 1280 800
//   node tools/shot.js http://localhost:$PORT/ docs/phone-managers.png "$(cat tools/shot-managers-panel.js | sed 's/PHONE = 0/PHONE = 1/')" 500 844
(async () => {
  const PHONE = 0;
  const g = window.citysim;
  if (!g) return 'no citysim';
  try { if (g.menu.isOpen) g.menu.close(); } catch {}
  try { localStorage.setItem('hexapolis.coach.dismissed', '1'); } catch {}
  try { g.hud.dismissCoach(); } catch {}
  g.game.setSpeed(0);
  if (PHONE) {
    // The phone layout is chosen by the viewport; headless Chrome has a
    // fine pointer, so force it (the same as tools/shot-phone.js).
    document.body.classList.add('is-phone');
    g.hud._syncPhone(true);
  }
  const before = g.game.city.funds;
  const appointed = g.game.appointManager('boris') === true;
  g.hud._syncManagers(true);
  g.hud.openSheet('managers');
  await new Promise((r) => setTimeout(r, 400)); // the portraits module, if any, lands async
  const el = document.getElementById('hud-sheet-managers');
  const tiles = el.querySelectorAll('.hud-manager-tile');
  return `managers: ${tiles.length} tiles, in office ${[...tiles].filter((t) => t.classList.contains('is-office')).map((t) => t.dataset.manager).join(',') || 'none'}, appointed ${appointed}, fee ${before - g.game.city.funds}, errors ${(window.__errors || []).length} — ok`;
})()
