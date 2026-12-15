// Snippet for tools/grab.js: a horizontal and a vertical bridge over the
// village map's river, each with a road on both banks and a car on the deck.
// Usage: node tools/grab.js http://localhost:$PORT/ docs/img/bridges.png "$(cat tools/bridge-shot.js)" 900 560
//        node tools/grab.js http://localhost:$PORT/ docs/img/bridges-vertical.png "window.bridgeShotVertical = true; $(cat tools/bridge-shot.js)" 900 560
(() => {
  const g = window.citysim, s = g.scene, game = g.game, c = game.city;
  if (g.menu.isOpen) g.menu.close();
  game.setSpeed(0);
  c.funds = 1e7;
  const W = 64, water = (x, y) => x >= 0 && y >= 0 && x < W && y < W && c.terrain[y * W + x] === 'water';
  // Longest straight run of water along x (horizontal) or y (vertical) whose
  // tiles before and after the run are land.
  const bestRun = (horizontal, skip = []) => {
    let best = null;
    for (let k = 1; k < W - 1; k++) {
      if (skip.includes(k)) continue;
      let run = 0;
      for (let j = 1; j <= W - 1; j++) {
        const w = j < W - 1 && (horizontal ? water(j, k) : water(k, j));
        if (!w) {
          const len = run;
          if (len >= 3 && len <= 8 && j - len - 1 >= 0 && !(horizontal ? water(j - len - 1, k) : water(k, j - len - 1)) && !(horizontal ? water(j, k) : water(k, j))) {
            if (!best || len > best.len) best = { at: k, from: j - len, len };
          }
          run = 0;
        } else run++;
      }
    }
    return best;
  };
  const build = (r, horizontal) => {
    for (let d = -1; d <= r.len; d++) {
      const x = horizontal ? r.from + d : r.at, y = horizontal ? r.at : r.from + d;
      const i = y * W + x;
      c.road[i] = 1;
      if (c.terrain[i] === 'water') c.bridge[i] = 1;
    }
    // Longer roads on both banks.
    for (let d = -5; d <= r.len + 4; d++) {
      const x = horizontal ? r.from + d : r.at, y = horizontal ? r.at : r.from + d;
      if (c.terrain[y * W + x] !== 'water') c.road[y * W + x] = 1;
    }
  };
  // The two runs must not share a tile (a crossing) so each shows its ends.
  const h = bestRun(true);
  const crosses = (r) => r && r.at >= h.from && r.at <= h.from + h.len;
  let v = bestRun(false);
  for (let skip = 0; v && crosses(v) && skip < 4; skip++) { c._skip = (c._skip || []).concat(v.at); v = bestRun(false, c._skip); }
  build(h, true);
  build(v, false);
  game.traffic.agents.length = 0;
  const car = (id, x, y, dir, kind = 'car') => ({ id, x, y, kind, dir, tx: x + 2, ty: y, speed: 0, stuck: 0, px: x, py: y, age: 0, life: 999, turns: 0, slowed: false });
  // A car and a pedestrian on the horizontal deck, a truck on the vertical one.
  game.traffic.agents.push(car(3, h.from + h.len * 0.3, h.at + 0.2, 1));
  game.traffic.agents.push(car(4, h.from + h.len * 0.7, h.at - 0.2, 3, 'ped'));
  game.traffic.agents.push(car(5, v.at + 0.2, v.from + v.len * 0.55, 2, 'truck'));
  game.traffic.agents.push(car(6, h.from + 2.5, h.at + 0.2, 1));
  // Focus: the horizontal bridge (default) or the vertical one
  // (window.bridgeShotVertical = true before the grab).
  s.setZoom(2.5);
  const focus = window.bridgeShotVertical ? v : h;
  const mid = focus.from + focus.len / 2;
  s.centerOn(window.bridgeShotVertical ? focus.at + 0.8 : mid - 0.5, window.bridgeShotVertical ? mid : focus.at + 0.8);
  s.nightOverride = 0;
  s.render();
  return JSON.stringify({ h, v });
})()
