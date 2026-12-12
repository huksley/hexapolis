// STUB — owned by the graphics (tiles+sprites) agent. See PLAN.md §4.
// Draws a single ground tile at iso position (sx,sy) = tile diamond center.
//   tile    one of TILE.* from '../sim/core.js'
//   zone    0 | 1 residential | 2 commercial | 3 industrial (tint underlay)
//   road    boolean — draw a road surface on this tile
//   ctx     2D canvas context, already transformed by the camera
export function drawTile(ctx, sx, sy, tile, zone, road) {
  // placeholder: flat green diamond
  const w = 64, h = 32;
  ctx.beginPath();
  ctx.moveTo(sx, sy - h / 2);
  ctx.lineTo(sx + w / 2, sy);
  ctx.lineTo(sx, sy + h / 2);
  ctx.lineTo(sx - w / 2, sy);
  ctx.closePath();
  ctx.fillStyle = '#5aa84f';
  ctx.fill();
}

// Draw a building sprite with its base diamond centered at (sx,sy).
//   b       building record { type, x, y, w, h, density, powered, ... }
//   opts    { time, powered, zone, hovered }
export function drawBuilding(ctx, sx, sy, b, opts = {}) {
  const w = 64, h = 32;
  ctx.fillStyle = '#c33';
  ctx.fillRect(sx - 12, sy - 20, 24, 20);
}
