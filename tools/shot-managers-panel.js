// Picture of the hiring panel (docs/managers-panel.png on the desktop,
// docs/phone-managers.png on the phone): the menu and the coach closed, a
// manager appointed through game.appointManager, the panel open. Returns
// a short report ending in 'ok'.
//
// The game's appointManager (part B) charges the fee and sets game.manager;
// until it lands on the branch, the shot puts the state there itself, the
// way the sim stores it (id, since, step, plan, unpaid), so the picture
// shows the panel and not a stub's refusal.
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
  // Appoint Boris through the game when it can, otherwise stand in for it
  // (the sim keeps the state on the city: city.manager).
  const before = g.game.city.funds;
  let appointed = false;
  try { appointed = g.game.appointManager('boris') === true; } catch {}
  if (!appointed) {
    const state = { id: 'boris', since: g.game.totalDays | 0, step: 0, plan: {}, unpaid: 0, lastStep: null };
    g.game.city.manager = state;
    if (!g.game.manager) g.game.manager = state;
  }
  g.hud._syncManagers(true);
  g.hud.openSheet('managers');
  await new Promise((r) => setTimeout(r, 400)); // the portraits module, if any, lands async
  const el = document.getElementById('hud-sheet-managers');
  return `managers: ${el.querySelectorAll('.hud-manager-row').length} rows, office ${el.querySelector('.js-manager-office').hidden ? 'hidden' : 'shown'}, appointed ${appointed}, fee ${before - g.game.city.funds}, errors ${(window.__errors || []).length} — ok`;
})()
