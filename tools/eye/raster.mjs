// Software rasterizer for a screenless bee: runs the real draw functions with
// a recording context, rasterizes every filled polygon (painter's order, like
// Canvas) into an RGB buffer with 3x3 supersampling and writes a PNG (zlib).
//
//   import { render, save } from './raster.mjs';
//   save('out.png', render(W, H, scale, ox, oy, (ctx) => drawBuilding(ctx, 0, 0, b, {})));
//
// scale is px per world unit; the world origin (0, 0) lands at (ox, oy) px.
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

export function recordingCtx(transform = null) {
  const ops = [];
  let current = null;
  const T = transform || ((x, y) => [x, y]);
  const ctx = {
    ops,
    fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, lineJoin: 'miter',
    setLineDash() {},
    beginPath() { current = { pts: [] }; },
    moveTo(x, y) { const [px, py] = T(x, y); current.pts.push([px, py]); },
    lineTo(x, y) { const [px, py] = T(x, y); current.pts.push([px, py]); },
    closePath() {},
    fill() { ops.push({ kind: 'fill', colour: ctx.fillStyle, pts: current.pts, alpha: ctx.globalAlpha }); },
    stroke() { ops.push({ kind: 'stroke', colour: ctx.strokeStyle, pts: current ? current.pts : [], alpha: ctx.globalAlpha, lw: ctx.lineWidth }); },
    fillRect(x, y, w, h) { ops.push({ kind: 'fill', colour: ctx.fillStyle, pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(T), alpha: ctx.globalAlpha }); },
    arc() {}, drawImage() {},
  };
  return ctx;
}

export function parseColour(c) {
  if (c.startsWith('#')) {
    const n = parseInt(c.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const m = /rgba?\(([^)]+)\)/.exec(c);
  if (m) {
    const p = m[1].split(',').map((s) => parseFloat(s));
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  }
  return [255, 0, 255, 1];
}

function blend(buf, W, H, px, py, cover, r, g, b, a) {
  const k = (cover) * a;
  const i = (py * W + px) * 3;
  buf[i] = buf[i] * (1 - k) + r * k;
  buf[i + 1] = buf[i + 1] * (1 - k) + g * k;
  buf[i + 2] = buf[i + 2] * (1 - k) + b * k;
}

export function rasterize(W, H, ops, bg = [21, 51, 80]) {
  const buf = new Float32Array(W * H * 3);
  for (let i = 0; i < W * H; i++) { buf[i * 3] = bg[0]; buf[i * 3 + 1] = bg[1]; buf[i * 3 + 2] = bg[2]; }
  const SS = 3; // supersampling grid per pixel edge
  const inv = 1 / (SS * SS);
  for (const op of ops) {
    if (op.kind !== 'fill' && op.kind !== 'stroke') continue;
    const [r, g, b, a0] = parseColour(op.colour);
    const a = a0 * (op.alpha == null ? 1 : op.alpha);
    if (a <= 0) continue;
    const pts = op.pts;
    if (!pts || pts.length < 3) continue;
    let polys = [pts];
    if (op.kind === 'stroke') {
      // The outline as a quad along every edge.
      polys = [];
      const hw = (op.lw || 1) / 2;
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
        const dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy) || 1;
        const nx = (-dy / l) * hw, ny = (dx / l) * hw;
        polys.push([[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]]);
      }
    }
    for (const poly of polys) {
      let minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity;
      for (const [x, y] of poly) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
      const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(H - 1, Math.ceil(maxY));
      const x0 = Math.max(0, Math.floor(minX)), x1 = Math.min(W - 1, Math.ceil(maxX));
      for (let py = y0; py <= y1; py++) {
        for (let px = x0; px <= x1; px++) {
          let cover = 0;
          for (let sy = 0; sy < SS; sy++) {
            for (let sx = 0; sx < SS; sx++) {
              const x = px + (sx + 0.5) / SS, y = py + (sy + 0.5) / SS;
              let inside = false;
              for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
                const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
                if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
              }
              if (inside) cover++;
            }
          }
          if (cover) blend(buf, W, H, px, py, cover * inv, r, g, b, a);
        }
      }
    }
  }
  return buf;
}

// Minimal PNG writer (8-bit RGB, non-interlaced, filter 0).
export function encodePNG(W, H, buf) {
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W * 3; x++) raw[y * (W * 3 + 1) + 1 + x] = Math.max(0, Math.min(255, Math.round(buf[y * W * 3 + x])));
  }
  const crcTable = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const cr = Buffer.alloc(4); cr.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, cr]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export function render(W, H, scale, ox, oy, draw, bg) {
  const ctx = recordingCtx((x, y) => [ox + x * scale, oy + y * scale]);
  draw(ctx);
  return encodePNG(W, H, rasterize(W, H, ctx.ops, bg));
}

export function save(path, png) { writeFileSync(path, png); }
