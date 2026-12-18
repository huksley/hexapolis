// Picture of the four manager portraits (docs/managers.png): each manager at
// 128 px in the four moods, and the four at 32 px as the top bar shows them
// (next to a 3x blow-up), on the HUD's dark background. The script hides the
// game and fills a canvas through drawPortrait; labels are drawn in the
// canvas too, so the picture is one image.
//
//   node tools/serve.js $PORT . &
//   node tools/shot.js http://localhost:$PORT/ docs/managers.png "$(cat tools/shot-managers.js)" 1280 800
(async () => {
  const { drawPortrait, PORTRAIT_IDS, PORTRAIT_MOODS } = await import('/src/render/portraits.js');
  const { MANAGERS } = await import('/src/sim/core.js');
  const g = window.citysim;
  if (g.menu.isOpen) g.menu.close();
  g.game.setSpeed(0);
  for (const el of document.querySelectorAll('body > *:not(script)')) el.style.display = 'none';
  document.body.style.cssText = 'margin:0;background:#131e2b;overflow:hidden';
  const W = 1280, H = 600;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  canvas.style.cssText = `display:block;width:${W}px;height:${H}px`;
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  const text = (x, y, s, size = 14, colour = '#e6eef7', weight = 600) => {
    ctx.font = `${weight} ${size}px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif`;
    ctx.fillStyle = colour;
    ctx.fillText(s, x, y);
  };
  ctx.textBaseline = 'alphabetic';
  text(24, 30, 'The four managers: 128 px in the four moods, and 32 px as the top bar shows them', 20);
  text(24, 56, 'ok · happy · broke · busy', 14, '#9fb0c4', 400);

  // One row per manager: the name, then a tile per mood.
  const COL = 150, TILE = 128, GAP = 14;
  PORTRAIT_IDS.forEach((id, row) => {
    const spec = MANAGERS.find((m) => m.id === id);
    const y = 72 + row * 112;
    text(24, y + 40, spec.name, 17);
    text(24, y + 60, spec.title, 13, '#9fb0c4', 400);
    PORTRAIT_MOODS.forEach((mood, col) => {
      const x = COL + col * (TILE + 22);
      ctx.fillStyle = '#1b2a3d';
      ctx.fillRect(x, y, TILE, TILE);
      ctx.save();
      ctx.translate(x, y);
      drawPortrait(ctx, id, TILE, mood);
      ctx.restore();
      text(x + 4, y + TILE + 13, mood, 11, '#9fb0c4', 400);
    });
  });

  // The 32 px portraits as the top bar draws them (a button tile), each
  // with a 3x blow-up beside it, in the empty right half of the sheet.
  const x0 = COL + 4 * (TILE + 22) + 6;
  text(x0, 96, 'Top bar', 17);
  text(x0, 114, '32 px, and 3x', 13, '#9fb0c4', 400);
  const small = document.createElement('canvas');
  small.width = 40; small.height = 40;
  const sctx = small.getContext('2d');
  PORTRAIT_IDS.forEach((id, i) => {
    const mood = i % 2 ? 'busy' : 'ok';
    const y = 136 + i * 108;
    sctx.clearRect(0, 0, 40, 40);
    sctx.fillStyle = '#2b3a50';
    sctx.fillRect(0, 0, 40, 40);
    sctx.save();
    sctx.translate(4, 4);
    drawPortrait(sctx, id, 32, mood);
    sctx.restore();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, 0, 0, 40, 40, x0, y, 40, 40);
    ctx.drawImage(small, 0, 0, 40, 40, x0 + 60, y - 40, 120, 120);
    ctx.imageSmoothingEnabled = true;
    text(x0, y + 56, `${MANAGERS.find((m) => m.id === id).name}, ${mood}`, 12, '#9fb0c4', 400);
  });
  return PORTRAIT_IDS.map((id) => `${id}: drawn`).join(', ');
})()
