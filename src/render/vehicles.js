// Vehicles and pedestrians as isometric pixel art on the pixel grid
// (art direction: .agents/skills/pixel-art-iso/SKILL.md, docs/art-terrain.md).
//
// A vehicle is a small sprite: 14x8 px for a car (in its longest direction),
// 18x10 for a truck, 5x8 for a pedestrian. Sprites are painted once per
// (kind, dir, colour, frame) into a palette-only pixel buffer and blitted
// like buildings.js does: an offscreen canvas + drawImage in the browser,
// horizontal runs of whole art px (fillRect in even world units) under node.
// Directions: 0 = north (-b), 1 = east (+a), 2 = south (+b), 3 = west (-a).
// A sprite is painted heading east (along +a) and rotated by swapping the
// axes (dir 0/2) or mirrored (dir 3), so the lit face always faces upper left.
import { C, CAR_COLORS, PED_COLORS } from './palette.js';
import { PixBuf, cuboid, rowSpan } from './buildings.js';

// Darker / lighter partners of the car colours, all palette tones.
const DARKER = {
  [C.roofRed]: C.roofRedDark, [C.roofBlue]: C.roofBlueDark, [C.gold]: C.goldDark, [C.wallWhite]: C.wallWhiteShade,
  [C.steel]: C.steelDark, [C.foliage]: C.foliageDark, [C.windowDark]: C.windowDark, [C.brickDark]: C.brickShade,
};
const LIGHTER = {
  [C.roofRed]: C.copper, [C.roofBlue]: C.glassDark, [C.gold]: C.windowLit, [C.wallWhite]: C.wallWhite,
  [C.steel]: C.pavement, [C.foliage]: C.forestLight, [C.windowDark]: C.steelDark, [C.brickDark]: C.brick,
};
const darker = (c) => DARKER[c] || C.steelDark;
const lighter = (c) => LIGHTER[c] || C.rockLight;

// Car heading +a (east): 14 px long, 7 px wide: a low box with a cabin.
function carSprite(buf, color) {
  const lit = color, dark = darker(color), top = lighter(color);
  buf.span(1, -6, 8, C.shadow); buf.span(2, -5, 8, C.shadow); // shadow (translucent)
  // wheels peeking out below the body on both visible sides
  buf.rect(-5, -1, -3, 1, C.windowDark); buf.rect(3, -1, 5, 1, C.windowDark);
  // body (2 px tall), cabin (3 px) with windows on both visible faces
  cuboid(buf, 0, 0, 0.875, 0.4375, 1, 3, [lit, dark], top, null);
  cuboid(buf, 0, 0, 0.5, 0.4375, 3, 6, [C.windowDark, C.windowDark], top, null);
  // windshield and side window on the lit face, head/tail lights
  const sL = rowSpan(0.5, 0.4375, 0);
  buf.span(-5, sL[0] + 1, sL[0] + 4, C.glass);
  buf.span(-4, sL[0] + 1, sL[0] + 4, C.glass);
  buf.set(7, -2, C.gold); buf.set(-7, -2, C.roofRed);
}

// Truck heading +a: cab in front, container behind; 18 px long, 8 px wide.
function truckSprite(buf, color) {
  const lit = color, dark = darker(color), top = lighter(color);
  buf.span(1, -9, 11, C.shadow); buf.span(2, -8, 11, C.shadow);
  for (const x of [-7, -1, 5]) buf.rect(x, -1, x + 2, 1, C.windowDark);
  cuboid(buf, -4.5, 0, 0.625, 0.5, 1, 7, [lit, dark], top, null); // container
  cuboid(buf, 6, 0, 0.375, 0.5, 1, 3, [lit, dark], top, null); // cab body
  cuboid(buf, 6, 0, 0.375, 0.5, 3, 5, [C.windowDark, C.glassDim], top, null); // cab window band
  buf.set(9, -2, C.gold); buf.set(-8, -3, C.roofRed);
}

// Pedestrian: 5 px wide, 8 px tall; frame 0/2 legs apart, 1 together.
function pedSprite(buf, color, frame) {
  const skin = C.sand;
  buf.span(1, -2, 3, C.shadow);
  buf.span(0, -1, 2, C.windowDark); // legs
  if (frame !== 1) { buf.span(1, -2, 0, C.windowDark); buf.span(1, 1, 3, C.windowDark); }
  buf.rect(-1, -4, 2, -1, C.steelDark); // trousers
  buf.rect(-1, -6, 2, -4, color); // shirt
  buf.span(-8, -1, 2, skin); buf.span(-7, -1, 2, skin); // head
  buf.set(-1, -7, C.trunk); buf.set(0, -7, C.trunk); // hair
  if (frame === 0) buf.set(2, -5, skin); else if (frame === 2) buf.set(-2, -5, skin);
}

const KIND = {
  car: { w: 18, h: 12, ax: 8, ay: 10, paint: carSprite },
  truck: { w: 22, h: 14, ax: 10, ay: 12, paint: truckSprite },
  ped: { w: 9, h: 12, ax: 4, ay: 10, paint: pedSprite },
};

// Sprite cache (browser: canvases keyed by kind|dir|colour|frame).
let sprites = typeof document !== 'undefined' && typeof document.createElement === 'function' ? new Map() : null;
let makeCanvas = () => document.createElement('canvas');
export function setSprites(on, factory) {
  if (!on) { sprites = null; return; }
  sprites = new Map();
  makeCanvas = factory || (() => document.createElement('canvas'));
}
export function spriteCount() { return sprites ? sprites.size : 0; }

// Orientation. The painters draw a vehicle heading +a (down-right, nose to
// the right). dir 0/2 travel along b: the sprite is transposed (x <-> y),
// which turns the lit SW face into the shaded SE face, so the colour pairs
// are swapped to keep the light from the upper left. dir 2/3 are mirrored
// so the nose points the other way. The buffer's square, so transpose is
// lossless; the sprite's anchor stays its centre.
function transpose(buf) {
  const { w, h, d } = buf, out = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[x * h + y] = d[y * w + x];
  buf.d = out;
}
function orient(buf, dir, color) {
  if (dir === 0 || dir === 2) {
    transpose(buf);
    // keep the lit face on the upper left after the transpose
    const a = packColor(color), b = packColor(darker(color));
    for (let i = 0; i < buf.d.length; i++) {
      const v = buf.d[i];
      if (v === a) buf.d[i] = b; else if (v === b) buf.d[i] = a;
    }
  }
  if (dir === 2 || dir === 3) flipX(buf);
}
function flipX(buf) {
  const { w, h, d } = buf;
  for (let y = 0; y < h; y++) for (let x = 0; x < w / 2; x++) {
    const i = y * w + x, j = y * w + (w - 1 - x), v = d[i]; d[i] = d[j]; d[j] = v;
  }
}
function packColor(css) {
  const m = /^#([0-9a-f]{6})$/i.exec(css);
  const n = parseInt(m[1], 16);
  return (((n & 255) << 24) | (n & 0xff00) | ((n >> 16) & 255) | 255) >>> 0;
}

// Paint one vehicle sprite; exported for tests and tools.
export function renderVehiclePixels(agent, opts = {}) {
  const kind = KIND[agent && agent.kind] ? agent.kind : 'car';
  const dir = (((agent && agent.dir) | 0) % 4 + 4) % 4;
  const id = Math.abs((agent && agent.id) | 0);
  const palette = kind === 'ped' ? PED_COLORS : CAR_COLORS;
  const color = palette[id % palette.length];
  const frame = kind === 'ped' ? Math.floor((typeof opts.time === 'number' ? opts.time : 0) * 6 + id) % 3 : 0;
  const K = KIND[kind];
  const buf = new PixBuf(K.w, K.h, K.ax, K.ay);
  K.paint(buf, color, frame);
  if (dir !== 1) orient(buf, dir, color);
  return { buf, ax: K.ax, ay: K.ay };
}

// Draw a traffic agent. (sx, sy) = its position in world units (the scene
// applies the half-scale transform, 1 art px = 2 world units); opts.time
// drives the walk cycle. Signature unchanged (see draw.js).
export function drawVehicle(ctx, sx, sy, agent, opts = {}) {
  if (!agent) return;
  const kind = KIND[agent.kind] ? agent.kind : 'car';
  const dir = (((agent.dir | 0) % 4) + 4) % 4;
  const id = Math.abs(agent.id | 0);
  const palette = kind === 'ped' ? PED_COLORS : CAR_COLORS;
  const color = palette[id % palette.length];
  const frame = kind === 'ped' ? Math.floor((typeof opts.time === 'number' ? opts.time : 0) * 6 + id) % 3 : 0;
  const K = KIND[kind];
  const x0 = Math.round(sx / 2) * 2 - 2 * K.ax, y0 = Math.round(sy / 2) * 2 - 2 * K.ay;
  ctx.save();
  if (sprites) {
    const key = `${kind}|${dir}|${color}|${frame}`;
    let cv = sprites.get(key);
    if (!cv) {
      const sprite = renderVehiclePixels(agent, opts);
      cv = makeCanvas();
      cv.width = sprite.buf.w; cv.height = sprite.buf.h;
      const c = cv.getContext('2d');
      if (typeof ImageData === 'function') c.putImageData(new ImageData(new Uint8ClampedArray(sprite.buf.d.buffer), cv.width, cv.height), 0, 0);
      else c.putImageData({ data: new Uint8ClampedArray(sprite.buf.d.buffer), width: cv.width, height: cv.height }, 0, 0);
      if (sprites.size > 400) sprites.clear();
      sprites.set(key, cv);
    }
    ctx.drawImage(cv, x0, worldY(y0), 2 * K.w, 2 * K.h);
  } else {
    for (const [x, y, len, css] of renderVehiclePixels(agent, opts).buf.runs()) {
      ctx.fillStyle = css;
      ctx.fillRect(x0 + 2 * x, y0 + 2 * y, 2 * len, 2);
    }
  }
  ctx.restore();
}
function worldY(y) { return y; }
