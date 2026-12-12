// In-process model viewer (no browser): draws a model with the game's real
// draw functions through tools/eye/raster.mjs and prints it as ASCII, so a
// screenless bee can inspect geometry and shading.
//
//   node tools/eye/view.mjs <what> [zoom] [cols] [night]
//     what:  <type>[,era=<0..5>][,density=<1..3>]     a building
//            car|truck|ped[,dir=<0..3>][,id=<n>]       a vehicle
//            list                                    list catalog types
//   zoom: px per world unit (default 48); cols: characters (default 64)
//
// Output: hue letters (R O Y G C B P W N K; lower case = dark; '.' sky)
// with 2:1 rows, then the dominant colours with their palette names.
import { readFileSync } from 'node:fs';
import { BUILDINGS } from '../../src/sim/core.js';
import { PALETTE, CAR_COLORS, PED_COLORS } from '../../src/render/palette.js';
import { drawBuilding, drawBuildingGlow } from '../../src/render/buildings.js';
import { drawVehicle } from '../../src/render/vehicles.js';
import { drawTile, drawTileShade } from '../../src/render/tiles.js';
import { recordingCtx, rasterize } from './raster.mjs';

const arg = process.argv[2] || 'house';
const zoom = Number(process.argv[3] || 40); // px per tile unit
const cols = Number(process.argv[4] || 64);
const night = process.argv[5] === '1';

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

function show(buf, W, H) {
  const sx = Math.max(1, Math.floor(W / cols));
  const sy = sx * 2;
  const counts = new Map();
  for (let y = 0; y + sy <= H; y += sy) {
    let line = '';
    for (let x = 0; x + sx <= W; x += sx) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y; yy < y + sy; yy += 2) for (let xx = x; xx < x + sx; xx += 2) {
        const i = (yy * W + xx) * 3; r += buf[i]; g += buf[i + 1]; b += buf[i + 2]; n++;
      }
      r /= n; g /= n; b /= n;
      const hex = '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
      counts.set(hex, (counts.get(hex) || 0) + 1);
      line += (r + g + b < 40) ? ' ' : char(r, g, b);
    }
    console.log(line);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14);
  console.log(top.map(([hex, n]) => `${hex}${NAMES[hex] ? '(' + NAMES[hex] + ')' : ''}:${n}`).join(' '));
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
  view((ctx) => {
    for (let t = -2; t <= 2; t++) {
      const tx = (dir === 1 || dir === 3) ? t : 0, ty = (dir === 1 || dir === 3) ? 0 : t;
      const x = (tx - ty) * 32, y = (tx + ty) * 16;
      drawTile(ctx, x, y, 'grass', 0, true, (dir === 1 || dir === 3) ? (1 | 8) : (2 | 4));
    }
    drawVehicle(ctx, 0, 0, { id, kind, dir }, { time: Number(opt.phase || 0) / 6 });
  }, 300, 170, 150, 105);
} else {
  const def = BUILDINGS[what] || BUILDINGS.house;
  const w = def.w, h = def.h;
  // height of the model in tile units (for the frame); `top=` overrides
  const TOPS = { coit: 1.9, transamerica: 3.3, salesforce: 3.5, palace: 1.2, ferry: 1.7, paintedladies: 0.9, watertower: 1.4, wind: 1.6, coal: 1.2, hospital: 1.1, tree: 1, park: 0.9, plaza: 0.9 };
  const top = Number(opt.top ?? TOPS[what] ?? Math.max(0.9, 0.3 * (Number(opt.density || def.density || 1) + Number(opt.era ?? 2))));
  const b = { id: Number(opt.id || 3), type: what, x: 3, y: 3, w, h, density: Number(opt.density || def.density || 1), era: Number(opt.era ?? 2), powered: true };
  // frame in world px: the footprint diamond plus a margin, the roof top
  // plus a margin; z = device px per world px (zoom = px per tile unit)
  const halfW = 16 * (w + h) + 36;
  const footH = 16 * (w + h);
  const worldH = top * 32 + footH + 40;
  const z = zoom / 32;
  const W = Math.round(2 * halfW * z), H = Math.round(worldH * z);
  const baseY = top * 32 + 24; // world px of the base centre
  const g = recordingCtx((x, y) => [halfW * z + x * z, baseY * z + y * z]);
  const cx = ((w - 1) / 2 - (h - 1) / 2) * 32, cy = ((w - 1) / 2 + (h - 1) / 2) * 16;
  const R = w + h + 2;
  for (let ty = -R; ty <= R; ty++) for (let tx = -R; tx <= R; tx++) drawTile(g, (tx - ty) * 32, (tx + ty) * 16, 'grass', 0, false, 0);
  drawBuilding(g, cx, cy, b, { night: night ? 1 : 0, powered: true });
  if (night) {
    for (let ty = -R; ty <= R; ty++) for (let tx = -R; tx <= R; tx++) drawTileShade(g, (tx - ty) * 32, (tx + ty) * 16, 1);
    drawBuildingGlow(g, cx, cy, b, { night: 1, powered: true });
  }
  show(rasterize(W, H, g.ops, [21, 51, 80]), W, H);
}
