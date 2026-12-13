// In-process model viewer (no browser): draws a model with the game's real
// draw functions through tools/eye/raster.mjs and prints it as ASCII, so a
// screenless bee can inspect geometry and shading.
//
//   node tools/eye/view.mjs <what> [zoom] [cols] [night]
//     what:  <type>[,era=<0..5>][,density=<1..3>]     a building
//            car|truck|ped[,dir=<0..3>][,id=<n>]       a vehicle
//            list                                    list catalog types
//   zoom: game zoom, CSS px per world px (default: fit the view); cols: characters (default 64)
//
// Output: hue letters (R O Y G C B P W N K; lower case = dark; '.' sky)
// with 2:1 rows, then the dominant colours with their palette names.
import { readFileSync } from 'node:fs';
import { BUILDINGS } from '../../src/sim/core.js';
import { PALETTE, CAR_COLORS, PED_COLORS } from '../../src/render/palette.js';
import { drawBuilding, drawBuildingGlow } from '../../src/render/buildings.js';
import { drawVehicle, drawVehicleGlow } from '../../src/render/vehicles.js';
import { drawTile, drawTileShade } from '../../src/render/tiles.js';
import { recordingCtx, rasterize } from './raster.mjs';

const arg = process.argv[2] || 'house';
const zoom = Number(process.argv[3] || 40); // px per tile unit
const cols = Number(process.argv[4] || 64);
const night = process.argv[5] === '1';
const mode = process.argv[6] || 'hue';

const NAMES = {};
for (const [k, v] of Object.entries(PALETTE)) NAMES[v] = NAMES[v] || k;

function hueChar(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (0.3 * r + 0.59 * g + 0.11 * b) / 255;
  let ch;
  if (mx - mn < 18) ch = l > 0.72 ? 'W' : l < 0.33 ? 'K' : 'N';
  else if (mx === r) ch = g > r * 0.72 ? 'Y' : g > r * 0.45 ? 'O' : 'R';
  else if (mx === g) ch = b < g * 0.8 ? 'G' : 'C';
  else ch = r > b * 0.75 && g < b * 0.6 ? 'P' : r < g ? 'B' : 'C';
  return ch;
}
// three lightness bands: dark, mid, bright -> lower, upper, upper + '*'
function char(r, g, b) {
  const l = (0.3 * r + 0.59 * g + 0.11 * b) / 255;
  const c = hueChar(r, g, b);
  return l < 0.42 ? c.toLowerCase() : c;
}

const SYMBOLS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
// Cells of the image: averaged rgb per character cell.
function cells(buf, W, H) {
  const sx = Math.max(1, Math.floor(W / cols)), sy = sx * 2;
  const out = [];
  for (let y = 0; y + sy <= H; y += sy) {
    const row = [];
    for (let x = 0; x + sx <= W; x += sx) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y; yy < y + sy; yy += 2) for (let xx = x; xx < x + sx; xx += 2) {
        const i = (yy * W + xx) * 3; r += buf[i]; g += buf[i + 1]; b += buf[i + 2]; n++;
      }
      row.push(n ? [r / n, g / n, b / n] : null);
    }
    out.push(row);
  }
  return out;
}
const parseHex = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const hexOf = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
// Shading factor k against the nearest palette colour (same hue direction).
function kOf(r, g, b) {
  const s = r + g + b || 1;
  let best = null, bd = Infinity;
  for (const hex of Object.values(PALETTE)) {
    const n = parseInt(hex.slice(1), 16), pr = (n >> 16) & 255, pg = (n >> 8) & 255, pb = n & 255;
    const ps = pr + pg + pb || 1;
    const d = Math.abs(r / s - pr / ps) + Math.abs(g / s - pg / ps) + Math.abs(b / s - pb / ps);
    if (d < bd) { bd = d; best = [pr, pg, pb]; }
  }
  return { k: s / (best[0] + best[1] + best[2]), d: bd };
}
const isBg = (r, g, b) => (Math.abs(r - 21) < 4 && Math.abs(g - 51) < 4 && Math.abs(b - 80) < 4) || (g > 120 && g > b + 30 && g >= r);
function show(buf, W, H) {
  let rows = cells(buf, W, H);
  // trim to the bounding box of the non-background cells
  const filled = rows.map((r) => r.map((c) => c && !isBg(...c)));
  const rowOn = filled.map((r) => r.some(Boolean));
  let c0 = Infinity, c1 = -1;
  for (const r of filled) r.forEach((f, i) => { if (f) { c0 = Math.min(c0, i); c1 = Math.max(c1, i); } });
  if (c1 < 0) { console.log('(empty)'); return; }
  rows = rows.filter((_, i) => rowOn[i]).map((r) => r.slice(c0, c1 + 1));
  const counts = new Map();
  for (const row of rows) for (const c of row) if (c) { const h = hexOf(...c); counts.set(h, (counts.get(h) || 0) + 1); }
  let top = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (mode === 'idx') {
    const sym = new Map(top.slice(0, 62).map(([hex], i) => [hex, SYMBOLS[i]]));
    for (const row of rows) console.log(row.map((c) => (c && !isBg(...c) ? sym.get(hexOf(...c)) || '?' : '.')).join(''));
    console.log(top.slice(0, 62).map(([hex, n], i) => `${SYMBOLS[i]}=${hex}${NAMES[hex] ? '(' + NAMES[hex] + ')' : ''}:${n}`).join(' '));
    return;
  }
  if (mode === 'pal') {
    // nearest palette colour per cell, as a letter (upper = lit, lower = dark)
    const keys = Object.keys(PALETTE);
    const letter = new Map(keys.map((k, i) => [k, SYMBOLS[i]]));
    for (const row of rows) console.log(row.map((c) => {
      if (!c || isBg(...c)) return '.';
      let best = null, bd = Infinity;
      for (const k of keys) {
        const [pr, pg, pb] = parseHex(PALETTE[k]);
        const d = (c[0] - pr) ** 2 + (c[1] - pg) ** 2 + (c[2] - pb) ** 2;
        if (d < bd) { bd = d; best = k; }
      }
      return letter.get(best);
    }).join(''));
    console.log(keys.map((k, i) => `${SYMBOLS[i]}=${k}`).join(' '));
    return;
  }
  for (const row of rows) console.log(row.map((c) => (!c || isBg(...c) ? '.' : (c[0] + c[1] + c[2] < 40) ? ' ' : char(...c))).join(''));
  console.log(top.filter(([hex]) => !isBg(...parseHex(hex))).slice(0, 12).map(([hex, n]) => `${hex}${NAMES[hex] ? '(' + NAMES[hex] + ')' : ''}:${n}`).join(' '));
}

function view(draw, worldW, worldH, ox, oy) {
  // ox, oy: device px of world (0, 0)
  // draw functions work in world px (1 tile = 64 x 32); ox/oy are world px
  const W = Math.round(worldW * zoom), H = Math.round(worldH * zoom);
  const ctx = recordingCtx((x, y) => [ox + x * zoom, oy + y * zoom]);
  draw(ctx);
  show(rasterize(W, H, ctx.ops, [21, 51, 80]), W, H);
}

const parts = arg.split(',').map((s) => s.trim());
const what = parts[0];
const opt = Object.fromEntries(parts.slice(1).map((p) => p.split('=')));
const isVehicle = ['car', 'truck', 'ped'].includes(what);

if (what === 'list') {
  console.log(Object.entries(BUILDINGS).map(([k, v]) => `${k}(${v.kind} ${v.w}x${v.h})`).join('\n'));
} else if (isVehicle) {
  const kind = what, dir = Number(opt.dir || 1), id = Number(opt.id || 0);
  // ground: a road strip along the travel direction
  const world = Number(opt.world || 0);
  view((ctx) => {
    if (!world) for (let t = -2; t <= 2; t++) {
      const tx = (dir === 1 || dir === 3) ? t : 0, ty = (dir === 1 || dir === 3) ? 0 : t;
      const x = (tx - ty) * 32, y = (tx + ty) * 16;
      drawTile(ctx, x, y, 'grass', 0, true, (dir === 1 || dir === 3) ? (1 | 8) : (2 | 4));
    }
    drawVehicle(ctx, 0, 0, { id, kind, dir }, { time: Number(opt.phase || 0) / 6, shadow: opt.shadow !== '0' });
    if (opt.glow) drawVehicleGlow(ctx, 0, 0, { id, kind, dir }, { time: 0, night: 1 });
  }, world || 300, world ? world * 0.6 : 170, world ? world / 2 : 150, world ? world * 0.36 : 105);
} else {
  // One or more models ("a,era=1;b,era=2") side by side along x.
  const items = arg.split(';').map((a) => {
    const parts = a.split(',').map((t) => t.trim());
    const o = Object.fromEntries(parts.slice(1).map((p) => p.split('=')));
    return { type: parts[0], o };
  });
  const models = items.map((it, i) => {
    const def = BUILDINGS[it.type] || BUILDINGS.house;
    const o = it.o;
    const w = Number(o.w || def.w || 1), h = Number(o.h || def.h || 1);
    const b = { id: Number(o.id || 3), type: it.type, x: i * 4, y: 0, w, h, density: Number(o.density || def.density || 1), era: Number(o.era ?? 2), powered: o.unpowered ? false : true };
    const probe = recordingCtx();
    const top = Number(o.top ?? drawBuilding(probe, 0, 0, b, { night: 0, powered: true }));
    return { b, def, w, h, top, tx: i * 4 };
  });
  const maxX = models[models.length - 1].tx + 3;
  const maxTop = Math.max(...models.map((m) => m.top));
  const zoomOpt = Number(process.argv[3] || 0);
  const maxRows = Number(process.env.EYE_ROWS || 34);
  // Record once at scale 1 to measure the picture, then fit it in the view.
  const scene = (T) => {
    const g = recordingCtx(T);
    const R = maxX + 4;
    for (let ty = -R; ty <= R; ty++) for (let tx = -R; tx <= R; tx++) drawTile(g, (tx - ty) * 32, (tx + ty) * 16, 'grass', 0, false, 0);
    for (const m of models) {
      const cx = (m.tx + (m.w - 1) / 2) * 32, cy = (m.w - 1) / 2 * 16;
      drawBuilding(g, cx, cy, m.b, { night: night ? 1 : 0, powered: m.b.powered, zoom: 2 });
    }
    return g;
  };
  const only = (T) => { const g = recordingCtx(T); for (const m of models) drawBuilding(g, (m.tx + (m.w - 1) / 2) * 32, (m.w - 1) / 2 * 16, m.b, { night: 0, powered: m.b.powered, zoom: 2 }); return g; };
  const probe = only((x, y) => [x, y]);
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (const op of probe.ops) { if (op.colour.startsWith('rgba')) continue; for (const [x, y] of op.pts || []) { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); by0 = Math.min(by0, y); by1 = Math.max(by1, y); } }
  // keep the ground margin: a tile around the models
  bx0 -= 40; bx1 += 40; by0 -= 8; by1 += 34;
  const zFit = Math.min((cols * 2) / (bx1 - bx0), (maxRows * 4) / (by1 - by0));
  const z = zoomOpt || zFit; // px per world px (= game zoom)
  const W = Math.ceil((bx1 - bx0) * z) + 1, H = Math.ceil((by1 - by0) * z) + 1;
  const g = scene((x, y) => [(x - bx0) * z, (y - by0) * z]);
  if (night) {
    const R = maxX + 4;
    for (let ty = -R; ty <= R; ty++) for (let tx = -R; tx <= R; tx++) drawTileShade(g, (tx - ty) * 32, (tx + ty) * 16, 1);
    for (const m of models) { const cx = (m.tx + (m.w - 1) / 2) * 32, cy = (m.w - 1) / 2 * 16; drawBuildingGlow(g, cx, cy, m.b, { night: 1, powered: m.b.powered, zoom: 2 }); }
  }
  console.log(items.map((it) => it.type + ' ' + Object.entries(it.o).map(([k, v]) => k + '=' + v).join(' ')).join(' | '));
  show(rasterize(W, H, g.ops, [21, 51, 80]), W, H);
}

