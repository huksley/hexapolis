// Vehicles and pedestrians — part of the renderer split out of draw.js (see draw.js for
// the public contracts). 
import { TILE_W, TILE_H } from '../sim/core.js';
import { C, CAR_COLORS, PED_COLORS } from './palette.js';
import { boxAt, shade, F } from './geometry.js';

const HALF_W = TILE_W / 2; // 32
const HALF_H = TILE_H / 2; // 16
const TAU = Math.PI * 2;

export function drawVehicle(ctx, sx, sy, agent, opts = {}) {
  if (!agent) return;
  const kind = agent.kind || 'car';
  const dir = agent.dir | 0;
  const time = typeof opts.time === 'number' ? opts.time : 0;
  const id = agent.id | 0;
  const alongA = dir === 1 || dir === 3; // travelling along the a (+tx) axis
  const sign = dir === 1 || dir === 2 ? 1 : -1; // +1 toward +a / +b
  ctx.save();
  if (kind === 'ped') {
    const bob = Math.sin(time * 8 + id) * 0.6;
    const x = sx, y = sy + bob;
    ctx.fillStyle = C.shadow;
    ctx.beginPath();
    ctx.ellipse(x, sy + 1, 3, 1.5, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = PED_COLORS[Math.abs(id) % PED_COLORS.length];
    ctx.fillRect(x - 1.5, y - 6, 3, 5);
    ctx.fillStyle = '#f0c9a5';
    ctx.beginPath();
    ctx.arc(x, y - 7.5, 1.8, 0, TAU);
    ctx.fill();
  } else if (kind === 'truck') {
    const color = CAR_COLORS[Math.abs(id) % CAR_COLORS.length];
    ctx.fillStyle = C.shadow;
    ctx.beginPath();
    ctx.ellipse(sx + 2, sy + 1, alongA ? 11 : 6, alongA ? 6 : 11, 0, 0, TAU);
    ctx.fill();
    // Cab in front, container behind (swap the axes for b-axis travel).
    const place = (fwd, len, wid, z0, z1, col) => alongA
      ? boxAt(ctx, sx, sy, fwd, 0, len, wid, z0, z1, col)
      : boxAt(ctx, sx, sy, 0, fwd, wid, len, z0, z1, col);
    place(-sign * 0.08, 0.38, 0.26, 0, 9, F('#e8e8e8'));
    place(sign * 0.25, 0.22, 0.25, 0, 7, F(color));
    place(sign * 0.25, 0.14, 0.22, 7, 9, F(color));
  } else {
    const color = CAR_COLORS[Math.abs(id) % CAR_COLORS.length];
    ctx.fillStyle = C.shadow;
    ctx.beginPath();
    ctx.ellipse(sx + 2, sy + 1, alongA ? 9 : 5, alongA ? 5 : 9, 0, 0, TAU);
    ctx.fill();
    const faces = F(color);
    if (alongA) {
      boxAt(ctx, sx, sy, 0, 0, 0.44, 0.22, 0, 4.5, faces);
      boxAt(ctx, sx, sy, -sign * 0.03, 0, 0.24, 0.2, 4.5, 7.5, { left: shade(color, 0.75), right: shade(color, 0.55), top: '#c7e0ef' });
    } else {
      boxAt(ctx, sx, sy, 0, 0, 0.22, 0.44, 0, 4.5, faces);
      boxAt(ctx, sx, sy, 0, -sign * 0.03, 0.2, 0.24, 4.5, 7.5, { left: shade(color, 0.75), right: shade(color, 0.55), top: '#c7e0ef' });
    }
  }
  ctx.restore();
}
