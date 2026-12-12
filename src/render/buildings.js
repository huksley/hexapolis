// Buildings and landmarks — part of the renderer split out of draw.js (see draw.js for
// the public contracts). 
import { TILE_W, TILE_H, BUILDINGS } from '../sim/core.js';
import { C, SIGN_COLORS, SMOKE, STEAM, normalizeZone } from './palette.js';
import { px, py, quad, tri, wall, slab, boxAt, faceRect, windowGrid, pitchedRoof, cylinder, tree, puffs, hash01, shade, F, maxZ, resetMaxZ, groundShadow } from './geometry.js';

const HALF_W = TILE_W / 2; // 32
const HALF_H = TILE_H / 2; // 16
const TAU = Math.PI * 2;

// Base pad under a building (lawn, concrete...), slightly inset.
function pad(ctx, cx, cy, w, h, fill) {
  slab(ctx, cx, cy, -w / 2 + 0.06, -h / 2 + 0.06, w / 2 - 0.06, h / 2 - 0.06, 0, fill);
}

// Window colors for the current light state.
function glassColor(o) {
  if (o.abandoned) return '#7a6a52'; // boarded up
  if (!o.night) return o.powered ? C.glass : C.glassDim;
  return o.powered ? C.windowLit : C.windowDark;
}

// Window grid on a face, handling day / night lighting: at night a stable
// random subset of windows is lit when powered, all dark otherwise.
function windowsOn(ctx, cx, cy, alongA, fixed, uMin, uMax, cols, rows, zb, zt, o, salt) {
  if (!o.night) {
    windowGrid(ctx, cx, cy, alongA, fixed, uMin, uMax, cols, rows, zb, zt, glassColor(o), null);
    return;
  }
  if (o.abandoned) {
    windowGrid(ctx, cx, cy, alongA, fixed, uMin, uMax, cols, rows, zb, zt, glassColor(o), null);
    return;
  }
  const key = o.key + salt + (alongA ? 0 : 1013);
  if (o.powered) {
    windowGrid(ctx, cx, cy, alongA, fixed, uMin, uMax, cols, rows, zb, zt, C.windowLit,
      (i, j) => hash01(key + i * 7 + j * 13) < 0.62);
  }
  // Everything that is not lit reads as dark glass.
  windowGrid(ctx, cx, cy, alongA, fixed, uMin, uMax, cols, rows, zb, zt, C.windowDark,
    (i, j) => !o.powered || hash01(key + i * 7 + j * 13) >= 0.62);
}

// Horizontal colored band around both visible faces, z0..z1.
function band(ctx, cx, cy, a1, b1, z0, z1, fill) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  faceRect(ctx, cx, cy, true, b1, -a1, a1, z0, z1);
  faceRect(ctx, cx, cy, false, a1, -b1, b1, z0, z1);
  ctx.fill();
}

const DRAW = {};

DRAW.house = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#8cc862');
  const wallH = 12 + o.density * 2;
  const walls = F(o.seed < 0.5 ? '#efe3c8' : '#e4d1b1');
  const roof = ['#b9483c', '#8a5a3c', '#5f7f9a'][(o.seed * 3) | 0];
  boxAt(ctx, cx, cy, 0, 0.05, 0.72, 0.62, 0, wallH, walls);
  pitchedRoof(ctx, cx, cy, 0, 0.05, 0.72, 0.62, wallH, 9, {
    slope: shade(roof, 1), back: shade(roof, 0.7), gable: shade(walls.right, 0.95), ridge: shade(roof, 0.55),
  });
  // Door on the lit face, window on the shaded face, chimney.
  ctx.fillStyle = C.trunk;
  ctx.beginPath();
  faceRect(ctx, cx, cy, true, 0.36, -0.22, -0.04, 0, 8);
  ctx.fill();
  ctx.fillStyle = glassColor(o);
  ctx.beginPath();
  faceRect(ctx, cx, cy, false, 0.36, 0.0, 0.2, 4, 9);
  ctx.fill();
  boxAt(ctx, cx, cy, -0.2, -0.16, 0.12, 0.12, wallH + 3, wallH + 13, F('#8d6b5a'));
};

DRAW.apartment = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b6afa2');
  const H = 30 + (o.density - 2) * 6;
  const base = o.seed < 0.5 ? '#c8744e' : '#b8694a';
  boxAt(ctx, cx, cy, 0, 0, 1.7, 1.7, 0, H, F(base));
  band(ctx, cx, cy, 0.85, 0.85, H / 2 - 1, H / 2 + 1, shade(base, 0.8));
  band(ctx, cx, cy, 0.85, 0.85, H - 2.5, H, shade(base, 1.15));
  windowsOn(ctx, cx, cy, true, 0.85, -0.75, 0.75, 3, 2, 3, H - 4, o, 1);
  windowsOn(ctx, cx, cy, false, 0.85, -0.75, 0.75, 3, 2, 3, H - 4, o, 2);
  boxAt(ctx, cx, cy, 0.45, -0.45, 0.5, 0.5, H, H + 5, F('#9a9a9a'));
};

DRAW.tower = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#aab1ba');
  const H = 58 + (o.density - 3) * 8;
  boxAt(ctx, cx, cy, 0, 0, 1.6, 1.6, 0, H, F('#7fb5d6'));
  windowsOn(ctx, cx, cy, true, 0.8, -0.72, 0.72, 4, 7, 3, H - 3, o, 3);
  windowsOn(ctx, cx, cy, false, 0.8, -0.72, 0.72, 4, 7, 3, H - 3, o, 4);
  boxAt(ctx, cx, cy, 0, 0, 1.1, 1.1, H, H + 14, F('#a9cfe6'));
  ctx.strokeStyle = '#8a9199';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, cy - H - 14);
  ctx.lineTo(cx, cy - H - 28);
  ctx.stroke();
  if (o.powered && !o.abandoned && Math.sin(o.time * 4 + o.seed * TAU) > 0) {
    ctx.fillStyle = '#ff5a4d';
    ctx.beginPath();
    ctx.arc(cx, cy - H - 28, 1.6, 0, TAU);
    ctx.fill();
  }
};

DRAW.office = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b3bcc6');
  const H = 34 + (o.density - 2) * 6;
  boxAt(ctx, cx, cy, 0, 0, 1.8, 1.8, 0, H, F('#b4bdc7'));
  for (let k = 0; k < 3; k++) {
    const z0 = 5 + k * 10;
    const litBand = o.night && o.powered && !o.abandoned && hash01(o.key + k * 17) < 0.75;
    band(ctx, cx, cy, 0.9, 0.9, z0, z0 + 5, litBand ? C.windowLit : glassColor(o));
  }
  boxAt(ctx, cx, cy, 0.45, 0.3, 0.4, 0.4, H, H + 4, F('#8e979f'));
  boxAt(ctx, cx, cy, -0.45, -0.4, 0.35, 0.35, H, H + 3, F('#8e979f'));
};

DRAW.shop = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#bdb6a8');
  const sign = SIGN_COLORS[(o.seed * SIGN_COLORS.length) | 0];
  boxAt(ctx, cx, cy, 0, 0, 0.86, 0.8, 0, 14, F('#ece5d3'));
  band(ctx, cx, cy, 0.43, 0.4, 10.5, 14, sign);
  // Display window, door, awning.
  ctx.fillStyle = glassColor(o);
  ctx.beginPath();
  faceRect(ctx, cx, cy, true, 0.4, -0.34, 0.26, 2, 9);
  ctx.fill();
  ctx.fillStyle = '#5a4634';
  ctx.beginPath();
  faceRect(ctx, cx, cy, false, 0.43, -0.02, 0.24, 0, 9);
  ctx.fill();
  quad(ctx, px(cx, -0.4, 0.4), py(cy, -0.4, 0.4, 10), px(cx, 0.4, 0.4), py(cy, 0.4, 0.4, 10),
    px(cx, 0.4, 0.58), py(cy, 0.4, 0.58, 8), px(cx, -0.4, 0.58), py(cy, -0.4, 0.58, 8), shade(sign, 0.85));
};

DRAW.mall = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#c5beb0');
  boxAt(ctx, cx, cy, 0, 0, 2.8, 2.8, 0, 20, F('#ddd6c8'));
  band(ctx, cx, cy, 1.4, 1.4, 15, 19, '#c74d3b');
  boxAt(ctx, cx, cy, 0, 0, 2.4, 0.36, 20, 24, F('#a9d8ef'));
  // Entrance near the front corner of the lit face.
  ctx.fillStyle = glassColor(o);
  ctx.beginPath();
  faceRect(ctx, cx, cy, true, 1.4, 0.15, 1.1, 0, 12);
  ctx.fill();
  ctx.fillStyle = '#7d6a55';
  ctx.fillRect(px(cx, 0.6, 1.4) - 1, py(cy, 0.6, 1.4, 12), 2, 12);
};

DRAW.warehouse = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#a9aeb5');
  boxAt(ctx, cx, cy, 0, 0, 0.9, 0.8, 0, 12, F('#9ea6ae'));
  ctx.strokeStyle = shade('#9ea6ae', 1.25);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(px(cx, -0.45, -0.15), py(cy, -0.45, -0.15, 12));
  ctx.lineTo(px(cx, 0.45, -0.15), py(cy, 0.45, -0.15, 12));
  ctx.moveTo(px(cx, -0.45, 0.15), py(cy, -0.45, 0.15, 12));
  ctx.lineTo(px(cx, 0.45, 0.15), py(cy, 0.45, 0.15, 12));
  ctx.stroke();
  band(ctx, cx, cy, 0.45, 0.4, 9, 10.5, '#e09a2d');
  // Loading door on the shaded face.
  ctx.fillStyle = '#4b5058';
  ctx.beginPath();
  faceRect(ctx, cx, cy, false, 0.45, -0.3, 0.25, 0, 8);
  ctx.fill();
};

DRAW.factory = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#9ea4ab');
  const X = (a, b) => px(cx, a, b);
  const Y = (a, b, z) => py(cy, a, b, z);
  // Chimney first so the hall hides its foot; smoke goes on top of all.
  boxAt(ctx, cx, cy, 0.6, -0.5, 0.22, 0.22, 0, 34, F('#6f7780'));
  boxAt(ctx, cx, cy, 0, 0.1, 1.8, 1.5, 0, 14, F('#8f9ba7'));
  // Sawtooth roof: three teeth along the a axis, glass on the vertical face.
  const b0 = -0.65, b1 = 0.85, tw = 1.8 / 3;
  for (let i = 0; i < 3; i++) {
    const a0 = -0.9 + i * tw, a1 = a0 + tw - 0.1;
    quad(ctx, X(a0, b0), Y(a0, b0, 14), X(a0, b1), Y(a0, b1, 14), X(a1, b1), Y(a1, b1, 22), X(a1, b0), Y(a1, b0, 22), '#c3cad1');
    wall(ctx, cx, cy, a1, b1, a1, b0, 14, 22, o.abandoned ? '#8d8378' : o.night && o.powered ? C.windowLit : '#bfe0f2');
  }
  if (o.powered && !o.abandoned) puffs(ctx, X(0.6, -0.5), Y(0.6, -0.5, 34), o.time, 3, SMOKE, 26, 3, o.seed);
};

DRAW.refinery = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b4b9bf');
  const X = (a, b) => px(cx, a, b);
  const Y = (a, b, z) => py(cy, a, b, z);
  cylinder(ctx, X(1.1, 0.6), Y(1.1, 0.6, 0), 3, 0, 30, '#8c949c', '#a9b1b8');
  // Pipes at the back, then tanks from back to front.
  ctx.strokeStyle = '#6f767d';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(X(-0.9, -0.9), Y(-0.9, -0.9, 10));
  ctx.lineTo(X(0.95, -0.9), Y(0.95, -0.9, 10));
  ctx.moveTo(X(-1.1, -0.9), Y(-1.1, -0.9, 6));
  ctx.lineTo(X(-1.1, 0.9), Y(-1.1, 0.9, 6));
  ctx.stroke();
  cylinder(ctx, X(-0.8, -0.6), Y(-0.8, -0.6, 0), 15, 0, 22, '#cfd6dc', '#e6ebef');
  cylinder(ctx, X(0.95, -0.55), Y(0.95, -0.55, 0), 11, 0, 15, '#c9d0d6', '#e0e6ea');
  cylinder(ctx, X(-0.5, 0.85), Y(-0.5, 0.85, 0), 9, 0, 12, '#d4dade', '#e9edf0');
  if (o.powered && !o.abandoned) puffs(ctx, X(1.1, 0.6), Y(1.1, 0.6, 30), o.time, 2, STEAM, 20, 2.5, o.seed);
};

// Cooling tower: tapered body, rim and dark opening.
function coolingTower(ctx, x, y, rb, rt, height, body, rim) {
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.moveTo(x - rb, y);
  ctx.lineTo(x - rt, y - height);
  ctx.lineTo(x + rt, y - height);
  ctx.lineTo(x + rb, y);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(x, y, rb, rb * 0.5, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = rim;
  ctx.beginPath();
  ctx.ellipse(x, y - height, rt, rt * 0.5, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#3a3f45';
  ctx.beginPath();
  ctx.ellipse(x, y - height, rt * 0.68, rt * 0.34, 0, 0, TAU);
  ctx.fill();
}

DRAW.coal = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#6e737a');
  const X = (a, b) => px(cx, a, b);
  const Y = (a, b, z) => py(cy, a, b, z);
  boxAt(ctx, cx, cy, 0.3, -0.5, 1.3, 0.9, 0, 14, F('#5c6168'));
  band(ctx, cx, cy, 0.95, -0.05, 11, 12.5, '#e09a2d');
  // Coal pile.
  ctx.fillStyle = '#2d2f33';
  ctx.beginPath();
  ctx.ellipse(X(-0.95, 0.75), Y(-0.95, 0.75, 0), 7, 3.5, 0, 0, TAU);
  ctx.fill();
  coolingTower(ctx, X(-0.45, 0.45), Y(-0.45, 0.45, 0), 12, 15, 28, '#b9c0c7', '#d4dade');
  coolingTower(ctx, X(0.65, 0.5), Y(0.65, 0.5, 0), 9, 11, 22, '#aeb5bc', '#c9cfd5');
  if (o.powered) {
    puffs(ctx, X(-0.45, 0.45), Y(-0.45, 0.45, 28), o.time, 3, STEAM, 26, 5, o.seed);
    puffs(ctx, X(0.65, 0.5), Y(0.65, 0.5, 22), o.time, 2, STEAM, 20, 4, o.seed + 0.5);
  }
};

DRAW.wind = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#9fa5ad');
  const H = 46;
  ctx.fillStyle = C.shadow;
  ctx.beginPath();
  ctx.ellipse(cx + 6, cy + 1, 10, 4, 0, 0, TAU);
  ctx.fill();
  quad(ctx, cx - 3.5, cy, cx - 1.5, cy - H, cx + 1.5, cy - H, cx + 3.5, cy, '#e8ecef');
  ctx.fillStyle = '#d5d9dd';
  ctx.fillRect(cx - 3, cy - H - 5, 9, 5);
  const hx = cx, hy = cy - H - 2.5;
  const ang = o.time * (o.powered ? 3 : 0.5) + o.seed * TAU;
  ctx.fillStyle = '#f7f9fa';
  ctx.beginPath();
  for (let k = 0; k < 3; k++) {
    const a = ang + (k * TAU) / 3;
    const c = Math.cos(a), s = Math.sin(a), len = 18;
    ctx.moveTo(hx - s * 2.2, hy + c * 2.2);
    ctx.lineTo(hx + c * len, hy + s * len);
    ctx.lineTo(hx + s * 2.2, hy - c * 2.2);
    ctx.closePath();
  }
  ctx.fill();
  ctx.fillStyle = '#9aa3ab';
  ctx.beginPath();
  ctx.arc(hx, hy, 2.6, 0, TAU);
  ctx.fill();
};

DRAW.solar = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b9bcb8');
  const X = (a, b) => px(cx, a, b);
  const Y = (a, b, z) => py(cy, a, b, z);
  ctx.strokeStyle = '#8fb6e8';
  ctx.lineWidth = 1;
  for (let row = 0; row < 3; row++) {
    const b = -0.62 + row * 0.62;
    // Legs.
    ctx.fillStyle = '#6b7078';
    ctx.fillRect(X(-0.6, b - 0.2) - 1, Y(-0.6, b - 0.2, 9), 2, 9);
    ctx.fillRect(X(0.6, b - 0.2) - 1, Y(0.6, b - 0.2, 9), 2, 9);
    // Tilted panel: low edge toward +b, high edge toward -b.
    quad(ctx, X(-0.85, b + 0.2), Y(-0.85, b + 0.2, 2), X(0.85, b + 0.2), Y(0.85, b + 0.2, 2),
      X(0.85, b - 0.2), Y(0.85, b - 0.2, 9), X(-0.85, b - 0.2), Y(-0.85, b - 0.2, 9), o.abandoned ? '#4a4a48' : o.powered ? '#2c4f8f' : '#3d4652');
    // Cell grid.
    ctx.beginPath();
    ctx.moveTo(X(-0.85, b), Y(-0.85, b, 5.5));
    ctx.lineTo(X(0.85, b), Y(0.85, b, 5.5));
    for (let i = 1; i < 4; i++) {
      const a = -0.85 + (1.7 * i) / 4;
      ctx.moveTo(X(a, b + 0.2), Y(a, b + 0.2, 2));
      ctx.lineTo(X(a, b - 0.2), Y(a, b - 0.2, 9));
    }
    ctx.stroke();
  }
};

DRAW.watertower = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#a7acb3');
  const H = 28;
  const X = (a, b) => px(cx, a, b);
  const Y = (a, b, z) => py(cy, a, b, z);
  ctx.strokeStyle = '#7b838b';
  ctx.lineWidth = 2;
  ctx.beginPath();
  // Four legs and two braces.
  ctx.moveTo(X(-0.32, -0.32), Y(-0.32, -0.32, 0)); ctx.lineTo(X(-0.2, -0.2), Y(-0.2, -0.2, H));
  ctx.moveTo(X(0.32, -0.32), Y(0.32, -0.32, 0)); ctx.lineTo(X(0.2, -0.2), Y(0.2, -0.2, H));
  ctx.moveTo(X(0.32, 0.32), Y(0.32, 0.32, 0)); ctx.lineTo(X(0.2, 0.2), Y(0.2, 0.2, H));
  ctx.moveTo(X(-0.32, 0.32), Y(-0.32, 0.32, 0)); ctx.lineTo(X(-0.2, 0.2), Y(-0.2, 0.2, H));
  ctx.moveTo(X(-0.29, -0.29), Y(-0.29, -0.29, 9)); ctx.lineTo(X(0.29, 0.29), Y(0.29, 0.29, 9));
  ctx.moveTo(X(0.29, -0.29), Y(0.29, -0.29, 9)); ctx.lineTo(X(-0.29, 0.29), Y(-0.29, 0.29, 9));
  ctx.stroke();
  const ty = cy - H;
  cylinder(ctx, cx, ty, 13, 0, 16, '#c4ccd2', '#d9e0e5');
  ctx.fillStyle = '#aeb7be';
  ctx.fillRect(cx - 13, ty - 8, 26, 1.5);
  tri(ctx, cx - 13, ty - 15.5, cx + 13, ty - 15.5, cx, ty - 24, '#7d6a55');
};

DRAW.fire = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b5aea1');
  // Hose tower behind the station block.
  boxAt(ctx, cx, cy, 0.55, -0.55, 0.6, 0.6, 0, 32, F('#a63b2a'));
  boxAt(ctx, cx, cy, 0, 0, 1.8, 1.8, 0, 18, F('#b8422f'));
  band(ctx, cx, cy, 0.9, 0.9, 14, 17, '#f1ebe0');
  // Two garage doors on the lit face.
  ctx.fillStyle = '#ece7dc';
  ctx.beginPath();
  faceRect(ctx, cx, cy, true, 0.9, -0.78, -0.12, 0, 11);
  faceRect(ctx, cx, cy, true, 0.9, 0.12, 0.78, 0, 11);
  ctx.fill();
  ctx.fillStyle = '#b9b2a4';
  ctx.beginPath();
  for (const u of [-0.78, 0.12]) {
    faceRect(ctx, cx, cy, true, 0.9, u, u + 0.66, 3.6, 4.2);
    faceRect(ctx, cx, cy, true, 0.9, u, u + 0.66, 7.2, 7.8);
  }
  ctx.fill();
};

DRAW.police = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b5aea1');
  boxAt(ctx, cx, cy, 0, 0, 1.8, 1.8, 0, 18, F('#e2e6ea'));
  band(ctx, cx, cy, 0.9, 0.9, 12, 15, '#2f6fd0');
  windowsOn(ctx, cx, cy, true, 0.9, -0.75, 0.75, 3, 1, 3, 10, o, 5);
  ctx.fillStyle = '#1f4f9c';
  ctx.beginPath();
  faceRect(ctx, cx, cy, false, 0.9, -0.2, 0.25, 0, 10);
  ctx.fill();
  boxAt(ctx, cx, cy, 0, -0.3, 0.9, 0.3, 18, 23, F('#2f6fd0'));
  if (o.powered && !o.abandoned && Math.sin(o.time * 6) > 0.3) {
    ctx.fillStyle = '#7fb0ff';
    ctx.beginPath();
    ctx.arc(cx, cy - 25, 2, 0, TAU);
    ctx.fill();
  }
};

DRAW.school = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b9b2a4');
  boxAt(ctx, cx, cy, 0, -0.1, 1.8, 1.5, 0, 15, F('#c99362'));
  pitchedRoof(ctx, cx, cy, 0, -0.1, 1.8, 1.5, 15, 9, { slope: '#7b5236', back: '#5e3f29', gable: '#a8764f', ridge: '#4a3121' });
  windowsOn(ctx, cx, cy, true, 0.65, -0.7, 0.7, 3, 1, 4, 11, o, 6);
  // Flag pole at the front corner with a waving flag.
  const fx = px(cx, 0.95, 0.95), fy = py(cy, 0.95, 0.95, 0);
  ctx.strokeStyle = '#8a9199';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(fx, fy);
  ctx.lineTo(fx, fy - 34);
  ctx.stroke();
  const wave = Math.sin(o.time * 5) * 1.5;
  quad(ctx, fx, fy - 34, fx + 9, fy - 32.5 + wave, fx + 9, fy - 28 + wave, fx, fy - 27, '#d94b3a');
};

DRAW.hospital = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#c3c6ca');
  boxAt(ctx, cx, cy, 0, 0, 2.8, 2.8, 0, 30, F('#eef1f4'));
  windowsOn(ctx, cx, cy, true, 1.4, -1.2, 1.2, 4, 3, 4, 27, o, 7);
  windowsOn(ctx, cx, cy, false, 1.4, -1.2, 1.2, 4, 3, 4, 27, o, 8);
  // Red cross on the shaded face.
  ctx.fillStyle = '#e23b31';
  ctx.beginPath();
  faceRect(ctx, cx, cy, false, 1.4, -0.18, 0.18, 12, 26);
  faceRect(ctx, cx, cy, false, 1.4, -0.6, 0.6, 16.5, 21.5);
  ctx.fill();
  slab(ctx, cx, cy, -0.55, -0.14, 0.55, 0.14, 30.5, '#e23b31');
  slab(ctx, cx, cy, -0.14, -0.55, 0.14, 0.55, 30.5, '#e23b31');
  // Entrance canopy.
  quad(ctx, px(cx, 0.1, 1.4), py(cy, 0.1, 1.4, 10), px(cx, 1.0, 1.4), py(cy, 1.0, 1.4, 10),
    px(cx, 1.0, 1.7), py(cy, 1.0, 1.7, 10), px(cx, 0.1, 1.7), py(cy, 0.1, 1.7, 10), '#cfd4d9');
};

DRAW.park = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#7fc75a');
  const X = (a, b) => px(cx, a, b);
  const Y = (a, b, z) => py(cy, a, b, z);
  // Path from the front corner toward the middle.
  slab(ctx, cx, cy, -0.3, 0.7, 0.95, 0.95, 0, '#d9cfae');
  // Pond.
  ctx.fillStyle = '#4f93d1';
  ctx.beginPath();
  ctx.ellipse(X(0.4, 0.3), Y(0.4, 0.3, 0), 13, 6.5, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#86bde8';
  ctx.beginPath();
  ctx.ellipse(X(0.3, 0.2), Y(0.3, 0.2, 0), 6, 2.5, 0, 0, TAU);
  ctx.fill();
  const spots = [[-0.65, -0.65], [0.65, -0.55], [-0.65, 0.1], [-0.1, -0.75], [0.75, 0.75]];
  for (let i = 0; i < spots.length; i++) {
    const [a, b] = spots[i];
    tree(ctx, X(a, b), Y(a, b, 0), 5.5, o.seed + i * 0.37);
  }
};

DRAW.plaza = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#cfc8ba');
  ctx.strokeStyle = '#b8b0a0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - 28, cy);
  ctx.lineTo(cx + 28, cy);
  ctx.moveTo(cx, cy - 14);
  ctx.lineTo(cx, cy + 14);
  ctx.stroke();
  // Fountain.
  ctx.fillStyle = '#a9a396';
  ctx.beginPath();
  ctx.ellipse(cx, cy, 9, 4.5, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#5aa3e0';
  ctx.beginPath();
  ctx.ellipse(cx, cy, 7, 3.3, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#c9c2b4';
  ctx.fillRect(cx - 1.5, cy - 6, 3, 6);
  const jet = 9 + Math.sin(o.time * 3) * 1.5;
  ctx.strokeStyle = '#cfe9f8';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 6);
  ctx.lineTo(cx, cy - 6 - jet);
  ctx.stroke();
  ctx.fillStyle = '#e3f3fb';
  ctx.beginPath();
  ctx.arc(cx - 2.5, cy - 4 - jet * 0.6, 1.2, 0, TAU);
  ctx.arc(cx + 2.5, cy - 4 - jet * 0.6, 1.2, 0, TAU);
  ctx.fill();
};

DRAW.tree = (ctx, cx, cy, w, h, o) => {
  tree(ctx, cx, cy + 3, 8, o.seed);
};

const TYPE_INDEX = {};
Object.keys(BUILDINGS).forEach((k, i) => { TYPE_INDEX[k] = i + 1; });

// Draw a building. See the header for the arguments and conventions.

// Each is recognisable by its outline alone: a tapered spire, a round tower
// on a hill, a long arcade with a clock tower, a row of painted gables, a
// rotunda under a dome, a glass high-rise with a crown. Scale follows the
// footprint; `o.seed` varies small details only.

const LM_WHITE_HEX = '#f7f3ea', LM_STONE_HEX = '#d9cdb4';
const LM = {
  cream: F('#f1e6cf'),
  white: F('#f7f3ea'),
  stone: F('#d9cdb4'),
  stoneDark: F('#bfb096'),
  copper: '#5f9a8c',
  copperDark: '#3f7468',
  gold: '#d8b24a',
  glass: '#8fb8d8',
  glassDark: '#5d84a6',
  brickRed: '#a8453a',
  brickDark: '#7e332b',
  ink: '#2a3140',
};

DRAW.transamerica = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#cfc9bd');
  // A 2x2 tapering white tower: a tall slab that steps in four times to a
  // spire, with vertical window bands on both faces.
  const H = 96;
  const tiers = [[1.0, 0], [0.78, 0.22], [0.58, 0.46], [0.4, 0.68]];
  for (const [s, f] of tiers) {
    const z0 = H * f, z1 = H * (f + 0.24);
    boxAt(ctx, cx, cy, 0, 0, s, s, z0, z1, F(LM_WHITE_HEX));
    windowsOn(ctx, cx, cy, true, s / 2, -s / 2 + 0.08, s / 4, 6, Math.max(1, (z1 - z0) / 7) | 0, z0 + 2, z1 - 3, o, 11);
    windowsOn(ctx, cx, cy, false, s / 2, -s / 2 + 0.08, s / 4, 6, Math.max(1, (z1 - z0) / 7) | 0, z0 + 2, z1 - 3, o, 17);
  }
  boxAt(ctx, cx, cy, 0, 0, 0.26, 0.26, H * 0.92, H, LM.stone);
  ctx.fillStyle = LM.ink;
  ctx.fillRect(cx - 1, cy - H - 14, 2, 14);
};

DRAW.coit = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#9fbf74');
  // A 1x1 fluted concrete column with a wider crown on a stepped base.
  boxAt(ctx, cx, cy, 0, 0, 0.9, 0.9, 0, 4, LM.stone);
  cylinder(ctx, cx, cy, 8, 4, 40, '#efe6d6', '#e3d8c3');
  ctx.fillStyle = '#d6cbb5';
  for (let i = -3; i <= 3; i++) ctx.fillRect(cx + i * 2.2 - 0.5, cy - 40, 1, 36);
  // Windows: two narrow slits on each side.
  ctx.fillStyle = o.night && o.powered ? C.windowLit : C.glassDim;
  ctx.fillRect(cx - 5, cy - 30, 2, 8);
  ctx.fillRect(cx + 3, cy - 30, 2, 8);
  cylinder(ctx, cx, cy, 10, 40, 45, '#f4ecdd', '#e3d8c3');
  cylinder(ctx, cx, cy, 6.5, 45, 49, '#efe6d6', '#d6cbb5');
  ctx.fillStyle = LM.ink;
  ctx.fillRect(cx - 1, cy - 56, 2, 7);
};

DRAW.ferry = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#cfc9bd');
  // A 3x1 arcade in white stone with the clock tower rising from the middle.
  boxAt(ctx, cx, cy, 0, 0, 1.0, 0.86, 0, 22, F(LM_WHITE_HEX));
  windowsOn(ctx, cx, cy, true, 0.43, -0.42, 0.42, 8, 2, 3, 19, o, 23);
  windowsOn(ctx, cx, cy, false, 0.5, -0.38, 0.38, 2, 2, 3, 19, o, 29);
  boxAt(ctx, cx, cy, 0, -0.1, 0.34, 0.34, 22, 48, F(LM_WHITE_HEX));
  windowsOn(ctx, cx, cy, true, 0.07, -0.14, 0.14, 2, 3, 24, 45, o, 31);
  boxAt(ctx, cx, cy, 0, -0.1, 0.42, 0.42, 48, 52, LM.stone);
  // Clock face on the south-west face and the green pediment.
  ctx.fillStyle = '#f7f3ea';
  ctx.beginPath(); ctx.arc(px(cx, 0, 0.07), py(cy, 0, 0.07, 36), 3.5, 0, TAU); ctx.fill();
  ctx.strokeStyle = LM.ink; ctx.lineWidth = 0.8; ctx.stroke();
  ctx.fillStyle = '#3f7468';
  ctx.beginPath();
  ctx.moveTo(cx - 8, cy - 52); ctx.lineTo(cx, cy - 62); ctx.lineTo(cx + 8, cy - 52);
  ctx.closePath(); ctx.fill();
};

DRAW.paintedladies = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#9fbf74');
  // A row of four tall Victorian houses, each a cuboid with a pitched roof.
  const cols = ['#c94f6d', '#4f8fc9', '#e0a52d', '#5aa17f'];
  for (let i = 0; i < 4; i++) {
    const u = -0.36 + i * 0.24;
    boxAt(ctx, cx, cy, u, 0.05, 0.2, 0.5, 0, 18, F(cols[i]));
    windowsOn(ctx, cx, cy, true, 0.3, u - 0.08, u + 0.08, 1, 3, 2, 16, o, 37 + i);
    pitchedRoof(ctx, cx, cy, u, 0.05, 0.2, 0.5, 18, 6, { slope: F('#fff4e0').left, back: F('#fff4e0').right, gable: '#fff4e0', ridge: '#fff4e0' });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(px(cx, u, 0.3) - 1.5, cy - 9, 3, 8); // door
  }
};

DRAW.palace = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#b7cf93');
  // Colonnades on each side of a rotunda under a dome.
  for (const s of [-1, 1]) {
    boxAt(ctx, cx, cy, s * 0.55, 0.2, 0.5, 0.14, 0, 14, F(LM_STONE_HEX), false);
    for (let k = -1; k <= 1; k++) {
      boxAt(ctx, cx, cy, s * 0.55 + k * 0.14, 0.2, 0.06, 0.16, 0, 14, F('#efe6d6'), false);
    }
    ctx.fillStyle = '#e3d8c3';
    ctx.fillRect(px(cx, s * 0.55, 0.27) - 6, cy - 14, 12, 2);
  }
  boxAt(ctx, cx, cy, 0, 0, 0.62, 0.62, 0, 6, LM.stone);
  cylinder(ctx, cx, cy, 9, 6, 24, '#efe6d6', '#e3d8c3');
  ctx.fillStyle = o.night && o.powered ? C.windowLit : C.glassDim;
  for (const dx of [-4, 0, 4]) ctx.fillRect(cx + dx, cy - 20, 2, 8);
  ctx.fillStyle = '#c9a24a';
  ctx.beginPath(); ctx.ellipse(cx, cy - 24, 10, 8, 0, Math.PI, 0); ctx.fill();
  ctx.fillStyle = '#8c7a3a';
  ctx.fillRect(cx - 1, cy - 40, 2, 8);
};

DRAW.salesforce = (ctx, cx, cy, w, h, o) => {
  pad(ctx, cx, cy, w, h, '#cfc9bd');
  // A 3x3 glass high-rise that tapers in five steps to a rounded, lit crown.
  const H = 128;
  const tiers = [[1.0, 0], [0.86, 0.3], [0.72, 0.52], [0.58, 0.7], [0.42, 0.84]];
  for (const [sc, f] of tiers) {
    const z0 = H * f, z1 = H * (f + 0.2);
    boxAt(ctx, cx, cy, 0, 0, sc, sc, z0, z1, F('#8fb8d8'));
    const rows = Math.max(1, ((z1 - z0) / 6) | 0);
    windowsOn(ctx, cx, cy, true, sc / 2, -sc / 2 + 0.1, sc / 2 - 0.1, 7, rows, z0 + 2, z1 - 3, o, 41);
    windowsOn(ctx, cx, cy, false, sc / 2, -sc / 2 + 0.1, sc / 2 - 0.1, 7, rows, z0 + 2, z1 - 3, o, 43);
  }
  ctx.fillStyle = o.night ? '#e9f1f6' : '#cfd9e2';
  ctx.beginPath(); ctx.ellipse(cx, cy - H, 15, 6, 0, Math.PI, 0); ctx.fill();
  ctx.strokeStyle = '#cfd9e2'; ctx.lineWidth = 1;
  for (let i = -2; i <= 2; i++) {
    ctx.beginPath(); ctx.moveTo(cx + i * 7, cy - 4); ctx.lineTo(cx + i * 3, cy - H + 2); ctx.stroke();
  }
};


export function drawBuilding(ctx, sx, sy, b, opts = {}) {
  if (!b) return;
  const type = b.type || 'house';
  const spec = BUILDINGS[type] || BUILDINGS.house;
  const w = b.w || spec.w || 1;
  const h = b.h || spec.h || 1;
  const powered = opts.powered !== undefined ? opts.powered !== false : b.powered !== false;
  const abandoned = opts.abandoned !== undefined ? opts.abandoned !== false : b.abandoned === true;
  const o = {
    time: typeof opts.time === 'number' ? opts.time : 0,
    powered,
    abandoned,
    night: !abandoned && typeof opts.night === 'number' ? opts.night > 0.4 : false,
    zone: normalizeZone(opts.zone),
    density: b.density || spec.density || 1,
    key: Math.imul((b.x | 0) + 1, 911) ^ Math.imul((b.y | 0) + 1, 373) ^ Math.imul(TYPE_INDEX[type] || 0, 83492791),
  };
  o.seed = hash01(o.key);

  ctx.save();
  if (!powered && spec.power < 0 && !abandoned) {
    // Unpowered consumer: dim the whole sprite (its owner is out of power).
    ctx.globalAlpha = (typeof ctx.globalAlpha === 'number' ? ctx.globalAlpha : 1) * 0.55;
  }

  if (opts.hovered) {
    slab(ctx, sx, sy, -w / 2, -h / 2, w / 2, h / 2, 0, 'rgba(255,255,255,0.22)');
    ctx.strokeStyle = '#fff6b0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px(sx, -w / 2, -h / 2), py(sy, -w / 2, -h / 2, 0));
    ctx.lineTo(px(sx, w / 2, -h / 2), py(sy, w / 2, -h / 2, 0));
    ctx.lineTo(px(sx, w / 2, h / 2), py(sy, w / 2, h / 2, 0));
    ctx.lineTo(px(sx, -w / 2, h / 2), py(sy, -w / 2, h / 2, 0));
    ctx.closePath();
    ctx.stroke();
  }
  groundShadow(ctx, sx, sy, w, h);
  resetMaxZ();
  const fn = DRAW[type] || DRAW.house;
  fn(ctx, sx, sy, w, h, o);
  if (abandoned) derelictWash(ctx, sx, sy, w, h, maxZ());
  ctx.restore();
}

// Greys out an abandoned building: a translucent grey prism over everything
// the sprite drew (footprint lifted to its tallest wall), so the colors read
// faded and boarded without per-type color tables.
function derelictWash(ctx, cx, cy, w, h, z) {
  const g = 'rgba(96,92,84,0.42)';
  const a0 = -w / 2 + 0.04, a1 = w / 2 - 0.04, b0 = -h / 2 + 0.04, b1 = h / 2 - 0.04;
  wall(ctx, cx, cy, a0, b1, a1, b1, 0, z, g);
  wall(ctx, cx, cy, a1, b1, a1, b0, 0, z, g);
  slab(ctx, cx, cy, a0, b0, a1, b1, z, g);
}

// ---------------------------------------------------------------------------
// Vehicles and pedestrians
// ---------------------------------------------------------------------------

// Draw a traffic agent at ground position (sx, sy). See the header.
