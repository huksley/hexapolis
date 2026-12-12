// Vehicles and pedestrians as isometric pixel art on the pixel grid
// (art direction: .agents/skills/pixel-art-iso/SKILL.md, docs/art-terrain.md).
//
// A vehicle is a small iso box along the road with a cabin: car 14x8 px,
// truck 18x10 px, pedestrian 5x8 px (longest direction, art px). Every sprite
// is painted ONCE per (kind, dir, colour, frame) into a PixBuf (1 cell =
// 1 art px, palette colours only) and blitted like buildings.js does: an
// offscreen canvas + one drawImage in the browser, horizontal runs of whole
// art px (fillRect in even world units) under node.
//
// Directions: 0 = north (-b), 1 = east (+a), 2 = south (+b), 3 = west (-a).
// Every direction is painted directly in its own travel frame (see FRAMES),
// so the lit side always faces the upper left and the nose always points
// the way of travel; nothing is transposed or colour-swapped afterwards.
import { C, CAR_COLORS, PED_COLORS } from './palette.js';
import { PixBuf } from './buildings.js';

const DARKER = {
  [C.roofRed]: C.roofRedDark, [C.roofBlue]: C.roofBlueDark, [C.gold]: C.goldDark,
  [C.wallWhite]: C.wallWhiteShade, [C.steel]: C.steelDark, [C.foliage]: C.foliageDark,
  [C.windowDark]: C.brickShade,
};
export const darker = (c) => DARKER[c] || C.steelDark;

// ---------------------------------------------------------------------------
// Travel-frame geometry
// ---------------------------------------------------------------------------
// A vehicle is described in a travel frame: s along the road (+s toward the
// nose), t across it (+t toward the viewer). Each direction has its own pair
// of 2:1 step vectors (art px per unit):
//   east   s = (2, 1)   t = (-2, 1)      west   s = (-2, -1)  t = (-2, 1)
//   south  s = (-2, 1)  t = (2, 1)       north  s = (2, -1)   t = (2, 1)
// The +t face (the long side toward the viewer) is lit for east/west and
// shaded for north/south; the visible end face is the nose for east/south
// and the tail for west/north. So every direction is painted directly with
// the right tones and nothing is transposed or colour-swapped afterwards.

export const FRAMES = [
  { s: [2, -1], t: [2, 1], end: 'tail' },   // 0 north (-b)
  { s: [2, 1], t: [-2, 1], end: 'nose' },  // 1 east (+a)
  { s: [-2, 1], t: [2, 1], end: 'nose' },  // 2 south (+b)
  { s: [-2, -1], t: [-2, 1], end: 'tail' }, // 3 west (-a)
];

// Screen px of travel-frame point (s, t) at height z for a frame f.
const SX = (f, s, t) => s * f.s[0] + t * f.t[0];
const SY = (f, s, t, z) => s * f.s[1] + t * f.t[1] - z;

// Scanline fill of a polygon on pixel centres (every edge a clean
// staircase). A row inside the polygon always gets at least 1 px, so the
// tip rows of a 2:1 diamond stay connected.
function quad(buf, pts, col) {
  let y0 = Infinity, y1 = -Infinity;
  for (const p of pts) { if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
  for (let Y = Math.floor(y0); Y < Math.ceil(y1); Y++) {
    const yc = Y + 0.5;
    let xl = Infinity, xr = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      if ((p[1] <= yc && q[1] > yc) || (q[1] <= yc && p[1] > yc)) {
        const x = p[0] + ((yc - p[1]) * (q[0] - p[0])) / (q[1] - p[1]);
        if (x < xl) xl = x;
        if (x > xr) xr = x;
      }
    }
    if (xr > xl) buf.span(Y, Math.ceil(xl - 0.5), Math.ceil(xr - 0.5), col);
  }
}

// Top face of a box: a 2:1 diamond (rows grow 2 px per row from each tip).
// Filled row by row between the two edges so every row is connected. With a
// rim, the first and last pixel of every row take it (buildings.js
// flatRoof), so the rim runs along all four edges and keeps the top apart
// from both visible sides.
function topFace(buf, f, s0, s1, t0, t1, z, col, rim) {
  const pt = (s, t) => [SX(f, s, t), SY(f, s, t, z)];
  const c = [pt(s0, t0), pt(s1, t0), pt(s1, t1), pt(s0, t1)];
  let y0 = Infinity, y1 = -Infinity;
  for (const p of c) { if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
  for (let Y = Math.floor(y0); Y < Math.ceil(y1); Y++) {
    const yc = Y + 0.5;
    let xl = Infinity, xr = -Infinity;
    for (let i = 0; i < 4; i++) {
      const p = c[i], q = c[(i + 1) % 4];
      if ((p[1] <= yc && q[1] > yc) || (q[1] <= yc && p[1] > yc)) {
        const x = p[0] + ((yc - p[1]) * (q[0] - p[0])) / (q[1] - p[1]);
        if (x < xl) xl = x;
        if (x > xr) xr = x;
      }
    }
    if (xr < xl) continue;
    let x0 = Math.round(xl), x1 = Math.round(xr);
    if (x1 <= x0) x1 = x0 + 1;
    buf.span(Y, x0, x1, col);
    if (rim) { buf.set(x0, Y, rim); if (x1 - 1 > x0) buf.set(x1 - 1, Y, rim); }
  }
}

// Iso box in the travel frame: s0..s1 along, t0..t1 across, z0..z1 high.
// cols = { top, front, end }: top face, +t long side, visible end face.
export function tbox(buf, f, s0, s1, t0, t1, z0, z1, cols) {
  const pt = (s, t, z) => [SX(f, s, t), SY(f, s, t, z)];
  if (cols.top) topFace(buf, f, s0, s1, t0, t1, z1, cols.top, cols.rim);
  if (cols.front) quad(buf, [pt(s0, t1, z0), pt(s1, t1, z0), pt(s1, t1, z1), pt(s0, t1, z1)], cols.front);
  if (cols.end) {
    const e = f.end === 'nose' ? s1 : s0;
    quad(buf, [pt(e, t0, z0), pt(e, t1, z0), pt(e, t1, z1), pt(e, t0, z1)], cols.end);
  }
}

// A flat panel on the +t side of a box (windows, ribs): across position t,
// between s0..s1 and z0..z1, drawn 1 unit in front of the face so it shows.
function panel(buf, f, t, s0, s1, z0, z1, col) {
  const tt = t + 0.25;
  quad(buf, [[SX(f, s0, tt), SY(f, s0, tt, z0)], [SX(f, s1, tt), SY(f, s1, tt, z0)], [SX(f, s1, tt), SY(f, s1, tt, z1)], [SX(f, s0, tt), SY(f, s0, tt, z1)]], col);
}

// ---------------------------------------------------------------------------
// Sprite painters. Each takes the frame f and the body colour; the lit and
// shaded tones follow the frame so the light always comes from the upper left.
// ---------------------------------------------------------------------------

// Tones for a frame: the +t side is lit for east/west, shaded for north/south.
function tones(f, color) {
  const lit = color, dark = darker(color);
  return f.t[0] < 0 ? { lit, dark, front: lit, end: dark } : { lit, dark, front: dark, end: lit };
}

// Wheels: dark blocks under the body along the +t side.
function wheels(buf, f, s0, s1, t, z) {
  for (const s of [s0, s1]) {
    quad(buf, [[SX(f, s, t), SY(f, s, t, z)], [SX(f, s + 1.5, t), SY(f, s + 1.5, t, z)], [SX(f, s + 1.5, t), SY(f, s + 1.5, t, z + 1)], [SX(f, s, t), SY(f, s, t, z + 1)]], C.windowDark);
  }
}

// Car: 14 px long (s -3.5..3.5), 7 px wide, body 3 px + cabin 2 px.
export function carSprite(buf, f, color) {
  const T = tones(f, color);
  tbox(buf, f, -4, 4, -2, 2, -1, 0, { top: C.shadow });
  wheels(buf, f, -2.5, 1.5, 1.75, 0);
  // Like a building's flat roof (buildings.js flatRoof): the top is the
  // shade tone with a 1 px rim of the lit tone, so the hood reads apart
  // from the lit side whatever the direction.
  const roof = { top: T.dark, front: T.front, end: T.end, rim: T.lit };
  tbox(buf, f, -3.5, 3.5, -1.75, 1.75, 0, 3, roof);
  tbox(buf, f, -3.5, 0.5, -1.5, 1.5, 3, 5, roof);
  panel(buf, f, 1.5, -2.5, -0.5, 3, 5, C.glass);
  // window on the visible end of the cabin
  const e = f.end === 'nose' ? 0.5 : -3.5;
  quad(buf, [[SX(f, e, 0.25), SY(f, e, 0.25, 3)], [SX(f, e, 1.5), SY(f, e, 1.5, 3)], [SX(f, e, 1.5), SY(f, e, 1.5, 5)], [SX(f, e, 0.25), SY(f, e, 0.25, 5)]], C.glassDim);
  // lights on the visible end face: the headlight when the nose faces the
  // viewer (east/south), the tail light when the back does (west/north)
  const le = f.end === 'nose' ? 3.25 : -3.25;
  buf.set(SX(f, le, 0), SY(f, le, 0, 1.5), f.end === 'nose' ? C.gold : C.roofRed);
}

// Truck: 18 px long (s -4.5..4.5), 8 px wide. A tall neutral container
// behind a lower cab in the body colour.
export function truckSprite(buf, f, color) {
  const T = tones(f, color);
  tbox(buf, f, -5, 5, -2.25, 2.25, -1, 0, { top: C.shadow });
  wheels(buf, f, -3.5, 2.5, 2.25, 0);
  tbox(buf, f, -4.5, 4.5, -2, 2, 0, 1, { top: C.steelDark, front: C.steelDark, end: C.windowDark });
  // container: 11 px long, 4 px tall, light grey with ribs on the +t side
  // (ribs one step darker than the face they sit on, like the factory's
  // corrugation: shade on the lit face, pavementDark on the shaded one)
  const box = f.t[0] < 0 ? { front: C.wallWhiteMid, end: C.wallWhiteShade, rib: C.wallWhiteShade } : { front: C.wallWhiteShade, end: C.wallWhiteMid, rib: C.pavementDark };
  tbox(buf, f, -4.5, 1, -2, 2, 1, 5, { top: C.wallWhiteShade, front: box.front, end: box.end, rim: C.wallWhiteMid });
  for (const s of [-3.5, -2, -0.5]) panel(buf, f, 2, s, s + 0.5, 1, 5, box.rib);
  // cab: 3 px long, 3 px tall, with a window band
  tbox(buf, f, 1.5, 4.5, -2, 2, 1, 4, { top: T.dark, front: T.front, end: T.end, rim: T.lit });
  panel(buf, f, 2, 2, 3.5, 2, 3, C.glass);
  const e = f.end === 'nose' ? 4.5 : 1.5;
  quad(buf, [[SX(f, e, 0.5), SY(f, e, 0.5, 2)], [SX(f, e, 2), SY(f, e, 2, 2)], [SX(f, e, 2), SY(f, e, 2, 3)], [SX(f, e, 0.5), SY(f, e, 0.5, 3)]], C.glassDim);
  // one light at the bottom centre of the visible end face: the headlight
  // when the nose faces the viewer, the red tail light when the back does
  const le = f.end === 'nose' ? 4.25 : -4.25;
  buf.set(SX(f, le, 0), SY(f, le, 0, 1.5), f.end === 'nose' ? C.gold : C.roofRed);
}

// Pedestrian: 5 px wide, 8 px tall, drawn upright in screen space. The
// walker faces +x when travelling east/south and -x when travelling
// west/north (the two are the same seen from above).
export function pedSprite(buf, f, color, frame) {
  const skin = C.sand, hair = C.trunk;
  const flip = f.s[0] < 0 ? -1 : 1; // facing -x when travelling west/north
  // horizontal span x0..x1 (exclusive), mirrored when facing left
  const R = (x0, x1, y0, y1, col) => {
    const a = Math.min(flip * x0, flip * x1), b = Math.max(flip * x0, flip * x1);
    buf.rect(a, y0, b, y1, col);
  };
  buf.span(0, -2, 3, C.shadow);
  // legs: 2 px wide each, 3 px tall; frame 0 left leg forward, 1 together,
  // 2 right leg forward (one stride = frames 0, 1, 2, 1)
  const sp = frame === 0 ? -1 : frame === 2 ? 1 : 0;
  R(-1 + sp, 1 + sp, -3, 0, C.windowDark);
  R(sp, 2 + sp, -3, 0, C.steelDark);
  // torso (shirt) 4 px wide, 3 px tall; the arm swings opposite to the legs
  R(-1, 3, -6, -3, color);
  const arm = sp === 0 ? 2 : -sp * 2;
  R(arm, arm + 1, -6, -4, color);
  buf.set(flip * arm, -4, skin);
  // head (2x2) with hair on top, face toward the direction of travel
  R(0, 2, -8, -6, skin);
  R(0, 2, -9, -8, hair);
  buf.set(flip * 2, -7, skin);
  buf.set(flip * 2, -8, hair);
}

// ---------------------------------------------------------------------------
// Sprite cache and drawing
// ---------------------------------------------------------------------------
// Square buffers so the transpose keeps the anchor (the ground centre under
// the agent) at the buffer centre.
const KIND = {
  car: { size: 32, paint: carSprite, palette: CAR_COLORS },
  truck: { size: 32, paint: truckSprite, palette: CAR_COLORS },
  ped: { size: 16, paint: pedSprite, palette: PED_COLORS },
};

let sprites = typeof document !== 'undefined' && typeof document.createElement === 'function' ? new Map() : null;
let makeCanvas = () => document.createElement('canvas');
export function setSprites(on, factory) {
  if (!on) { sprites = null; return; }
  sprites = new Map();
  makeCanvas = factory || (() => document.createElement('canvas'));
}
export function spriteCount() { return sprites ? sprites.size : 0; }

function agentStyle(agent, opts) {
  const kind = KIND[agent && agent.kind] ? agent.kind : 'car';
  const dir = (((agent && agent.dir) | 0) % 4 + 4) % 4;
  const id = Math.abs((agent && agent.id) | 0);
  const palette = KIND[kind].palette;
  const color = palette[id % palette.length];
  const frame = kind === 'ped' ? Math.floor((typeof opts.time === 'number' ? opts.time : 0) * 6 + id) % 3 : 0;
  return { kind, dir, id, color, frame };
}

// Paint one vehicle sprite; exported for tests and tools. Returns the
// PixBuf (1 cell = 1 art px, the agent's ground position at the centre).
export function renderVehiclePixels(agent, opts = {}) {
  const { kind, dir, color, frame } = agentStyle(agent, opts);
  const K = KIND[kind];
  const buf = new PixBuf(K.size, K.size, K.size / 2, K.size / 2);
  K.paint(buf, FRAMES[dir], color, frame);
  return buf;
}

// Right-hand traffic: every agent is shifted 2 units to its right so
// oncoming vehicles pass on their own side of the road (a road tile is 8
// units across its centre, a car 3.5 and a truck 4 wide, so the lane centres
// sit at +-2 with a gap between two passing vehicles). The sim keeps agents
// on the tile centre line; the right of dirs 0/1 is +t, of dirs 2/3 is -t
// (see FRAMES), i.e. the sign of the frame's s[0]. Two units of t are whole
// art px on screen ((-+4, 2) for east), so the shift never resamples.
const LANE = 2;
export function laneOffset(dir) {
  const f = FRAMES[((dir | 0) % 4 + 4) % 4];
  const k = f.s[0] > 0 ? LANE : -LANE;
  return { x: 2 * k * f.t[0], y: 2 * k * f.t[1] }; // world units (1 art px = 2)
}

// Draw a traffic agent. (sx, sy) = its position in world units (the scene
// applies the half-scale transform, 1 art px = 2 world units); opts.time
// drives the walk cycle. Signature unchanged (see draw.js).
export function drawVehicle(ctx, sx, sy, agent, opts = {}) {
  if (!agent) return;
  const { kind, dir, color, frame } = agentStyle(agent, opts);
  const K = KIND[kind];
  const lane = laneOffset(dir);
  sx += lane.x; sy += lane.y;
  const x0 = Math.round(sx / 2) * 2 - K.size, y0 = Math.round(sy / 2) * 2 - K.size;
  ctx.save();
  if (sprites) {
    const key = `${kind}|${dir}|${color}|${frame}`;
    let cv = sprites.get(key);
    if (!cv) {
      const sprite = renderVehiclePixels(agent, opts);
      cv = makeCanvas();
      cv.width = sprite.w; cv.height = sprite.h;
      const c = cv.getContext('2d');
      const data = new Uint8ClampedArray(sprite.d.buffer.slice(0));
      if (typeof ImageData === 'function') c.putImageData(new ImageData(data, cv.width, cv.height), 0, 0);
      else c.putImageData({ data, width: cv.width, height: cv.height }, 0, 0);
      if (sprites.size > 400) sprites.clear();
      sprites.set(key, cv);
    }
    ctx.drawImage(cv, x0, y0, 2 * K.size, 2 * K.size);
  } else {
    for (const [x, y, len, css] of renderVehiclePixels(agent, opts).runs()) {
      ctx.fillStyle = css;
      ctx.fillRect(x0 + 2 * x, y0 + 2 * y, 2 * len, 2);
    }
  }
  ctx.restore();
}
