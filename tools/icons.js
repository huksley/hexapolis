// The site icons, drawn in code: favicon.ico (16, 32 and 48 px) and
// apple-touch-icon.png (180 px). Both are the page's 16x16 design, a blue
// tile with three white towers, scaled by whole pixels so every edge stays
// sharp. Link-preview crawlers and iOS do not read a data: URL icon, so the
// page links these files and the build copies them into dist/.
// Usage: node tools/icons.js   rewrites both files in the project root.
import { deflateSync } from 'node:zlib';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const BLUE = [0x2b, 0x6c, 0xb0];
const WHITE = [0xff, 0xff, 0xff];
// Towers on the 16x16 grid: [left, top, width]; each stands on row 13.
const TOWERS = [[3, 7, 3], [7, 3, 3], [11, 9, 2]];
const GROUND = 13;

function white(gx, gy) {
  return TOWERS.some(([x, top, w]) => gx >= x && gx < x + w && gy >= top && gy < GROUND);
}

// RGBA pixels of the icon at size x size: the 16 grid scaled by the largest
// whole factor that fits, centred, on a full-bleed blue square.
export function iconPixels(size) {
  const s = Math.floor(size / 16);
  const o = Math.floor((size - 16 * s) / 2);
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const gx = Math.floor((x - o) / s);
      const gy = Math.floor((y - o) / s);
      const c = x >= o && y >= o && white(gx, gy) ? WHITE : BLUE;
      px.set([...c, 255], (y * size + x) * 4);
    }
  }
  return px;
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

// The icon at size x size as a PNG file (8-bit RGBA).
export function iconPng(size) {
  const px = iconPixels(size);
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) px.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA, deflate, no filter, no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// favicon.ico holding one PNG image per size.
export function faviconIco(sizes = [16, 32, 48]) {
  const images = sizes.map(iconPng);
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2); // icon
  head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((size, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size % 256, e); // 256 is written as 0
    head.writeUInt8(size % 256, e + 1);
    head.writeUInt16LE(1, e + 4); // colour planes
    head.writeUInt16LE(32, e + 6); // bits per pixel
    head.writeUInt32LE(images[i].length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += images[i].length;
  });
  return Buffer.concat([head, ...images]);
}

export const ICON_FILES = {
  'favicon.ico': () => faviconIco(),
  'apple-touch-icon.png': () => iconPng(180),
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [name, make] of Object.entries(ICON_FILES)) {
    await writeFile(join(root, name), make());
    console.log('icons: wrote ' + name);
  }
}
