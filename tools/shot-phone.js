// Phone shot: close the menu, dismiss the first-run coach, force the phone
// layout (headless Chrome reports a fine pointer), return 'ok'.
//   node tools/shot.js http://localhost:$PORT/ docs/phone-portrait.png "$(cat tools/shot-phone.js)" 390 844
// Optional extra steps, one per line after this file's own: a sheet to open
// ('city' or 'info'), a tool to select ('road', 'zone-residential', ...):
//   node tools/shot.js ... "$(cat tools/shot-phone.js) window.citysim.hud.openSheet('city')" 390 844
(() => {
  const g = window.citysim;
  if (!g) return 'no citysim';
  try { if (g.menu.isOpen) g.menu.close(); } catch {}
  try { localStorage.setItem('hexapolis.coach.dismissed', '1'); } catch {}
  try { g.hud.dismissCoach(); } catch {}
  try {
    // The phone layout is normally chosen by the viewport; headless Chrome
    // has a fine pointer and a 500px minimum window, so force it.
    document.body.classList.add('is-phone');
    g.hud._syncPhone(true);
  } catch {}
  return 'ok';
})()
