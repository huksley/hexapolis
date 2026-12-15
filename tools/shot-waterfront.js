// Picture of the finished waterfront (docs/waterfront.png): a bank of the
// village river with houses, a café and a warehouse turned to the water, a
// promenade row with benches, planters and lamps, and two piers over the
// water (one of them two tiles long, one with a moored rowing boat).
//
//   node tools/serve.js $PORT &
//   node tools/shot.js http://localhost:$PORT/ docs/waterfront.png "$(cat tools/shot-waterfront.js)" 1600 900
//   node tools/shot.js http://localhost:$PORT/ /tmp/waterfront-night.png "$(cat tools/shot-waterfront.js | sed 's/NIGHT = 0/NIGHT = 1/')" 1600 900
(async () => {
  const NIGHT = 0;
  const g = window.citysim;
  if (g.menu.isOpen) g.menu.close();
  g.game.setSpeed(0);
  const c = g.game.city;
  c.funds = 1e7;
  for (const el of document.querySelectorAll('.hud')) el.style.visibility = 'hidden';
  try { localStorage.setItem('hexapolis.coach.dismissed', '1'); } catch {}
  const { MAP_W: W, MAP_H: H, TILE } = await import('/src/sim/core.js');
  const { recompute, placeBuilding, waterSideOf } = await import('/src/sim/city.js');
  const { hash01 } = await import('/src/render/lowpoly.js');
  // A straight bank: water east of x = SX, sand on the two bank columns,
  // grass behind. The start town and its roads are cleared.
  const SX = 30, Y0 = 18;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    c.terrain[y * W + x] = x > SX ? TILE.WATER : x >= SX - 1 ? TILE.SAND : TILE.GRASS;
  }
  for (let i = 0; i < W * H; i++) { c.road[i] = 0; c.bridge[i] = 0; c.water[i] = 0; c.zone[i] = 0; c.footprint[i] = 0; }
  c.buildings.length = 0; c.nextId = 1; g.game.traffic.agents.length = 0;
  recompute(c);
  // The same variant hash the renderer uses (variantOf in buildings.js).
  const variantOf = (b) => {
    const n = Math.imul(b.x + 11, 73856093) ^ Math.imul(b.y + 7, 19349663) ^ Math.imul(b.id + 1, 83492791);
    return Math.floor(hash01(n) * 6);
  };
  const put = (type, x, y, era, want = () => true) => {
    const b = placeBuilding(c, type, x, y);
    if (!b) throw new Error('cannot place ' + type + ' at ' + x + ',' + y);
    for (let id = b.id; id < b.id + 400; id++) { b.id = id; if (want(variantOf(b) % 6)) break; }
    b.era = era; b.waterSide = waterSideOf(c, b.x, b.y, b.w, b.h); b.powered = true;
    return b;
  };
  // The bank row, north to south: a jetty house, a deck house, a café, a
  // warehouse quay with a crane, then the promenade with two piers.
  put('house', SX, Y0, 0, (v) => v % 3 === 0);
  put('house', SX, Y0 + 1, 1, (v) => v % 3 !== 0);
  put('apartment', SX - 1, Y0 + 2, 4);
  put('shop', SX, Y0 + 4, 1);
  put('warehouse', SX, Y0 + 5, 0, (v) => v % 3 !== 2);
  put('house', SX, Y0 + 7, 0, (v) => v % 3 !== 0);
  // The promenade row shows all six variants of its furniture (variant 0..5
  // from north to south), then a lamp tile of each, so the row never repeats.
  const VARIANTS = [0, 1, 2, 3, 4, 5, 1, 3];
  for (let i = 0; i < VARIANTS.length; i++) {
    const b = put('promenade', SX, Y0 + 9 + i, 0, (v) => v === VARIANTS[i]);
    if (variantOf(b) !== VARIANTS[i]) throw new Error('variant miss at ' + i + ': ' + variantOf(b));
  }
  placeBuilding(c, 'pier', SX + 1, Y0 + 9);
  placeBuilding(c, 'pier', SX + 2, Y0 + 9);
  placeBuilding(c, 'pier', SX + 1, Y0 + 16);
  const s = g.scene;
  s.setZoom(3);
  s.centerOn(SX + 0.5, Y0 + 6.5);
  s.nightOverride = NIGHT;
  s.render();
  return 'buildings ' + c.buildings.length + ', water sides ' + [...new Set(c.buildings.map((b) => b.waterSide))].join('/');
})()
