// Portraits of the four city managers: flat-shaded low-poly busts, drawn in
// code with Canvas 2D (no image files). Art direction:
// .agents/skills/lowpoly-iso/SKILL.md (three tones from one light, palette
// colours only, no outlines, no gradients). How a portrait is built and how
// to add a fifth manager: docs/portraits.md.
//
//   drawPortrait(ctx, id, size, mood = 'ok', t)   into a square of `size` CSS
//                                                 px at (0, 0); `t` (seconds)
//                                                 is optional and adds the idle
//                                                 (a 1 px bob and a blink)
//   portraitCanvas(id, size, mood)                the same, rendered once into
//                                                 an offscreen canvas for the HUD
//
// Identity at 32 px comes from the hat's outline first, one accent colour
// second and one prop third; the face only charms at 128 px, so it is kept
// simple: two block eyes, a nose of two triangles, a mouth.
//
// The bust is built in 3D in "portrait units" (the frame is 128 units wide,
// x to the right, y toward the viewer, z up) and projected with a camera of
// its own: yawed 30 degrees toward the viewer so the face and one side wall
// both show, and pitched a little so hat tops and shoulders read. Shading is
// the kit's (lowpoly.js faceColour), so the light is the city's: from the
// upper left, the top lightest, the right-hand wall in shade.

import { C } from './palette.js';
import { faceColour, shade } from './lowpoly.js';

const YAW = Math.PI / 6; // the bust is turned 30 degrees toward the viewer
const PITCH = 0.2; // the camera sits a little above (about 11 degrees)
const CY = Math.cos(YAW), SY = Math.sin(YAW), CP = Math.cos(PITCH), SP = Math.sin(PITCH);
// From the scene toward the camera: a face is drawn when its normal points
// along this.
const VIEW = { x: SY * CP, y: CY * CP, z: SP };
const FRAME = 128; // design size, in portrait units

export const PORTRAIT_IDS = Object.freeze(['moolah', 'blossom', 'boris', 'prepper']);
export const PORTRAIT_MOODS = Object.freeze(['ok', 'happy', 'broke', 'busy']);

// Screen position (portrait units, the frame's top-left corner at 0, 0) of
// a 3D point. Right on screen is perpendicular to the view direction.
export function portraitProject(p) {
  return [p.x * CY - p.y * SY, FRAME * 1.02 - p.z * CP + (p.x * SY + p.y * CY) * SP];
}

// Outward normal of a polygon (Newell's method), unit length.
function normalOf(pts) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  }
  const l = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / l, y: ny / l, z: nz / l };
}

const P = (x, y, z) => ({ x, y, z });

// An octagon ring at height z centred on (cx, cy): half width rx, half depth
// ry. The eight points sit at 22.5 + 45k degrees, so the front (between the
// points at 67.5 and 112.5 degrees) is a flat face.
function ring(z, cx, cy, rx, ry) {
  const pts = [];
  for (let k = 0; k < 8; k++) {
    const a = Math.PI / 8 + (k * Math.PI) / 4;
    pts.push(P(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry, z));
  }
  return pts;
}

// The faces of one portrait, in paint order (back to front). Every face is
// projected to the frame and carries its final colour.
class Bust {
  constructor() { this.faces = []; }

  // A planar face from 3D points. Drawn when it faces the camera (unless
  // `force`), shaded by the kit's light unless `flat`.
  poly(pts, colour, o = {}) {
    const n = o.normal || normalOf(pts);
    if (!o.force && n.x * VIEW.x + n.y * VIEW.y + n.z * VIEW.z <= 0.01) return;
    this.faces.push({ pts: pts.map(portraitProject), colour: o.flat ? colour : faceColour(colour, n) });
  }

  // The sides between two rings of the same length (a frustum), each side
  // facing the camera. `skip` names indices to leave out (open shapes).
  sides(bot, top, colour, skip = []) {
    for (let i = 0; i < bot.length; i++) {
      if (skip.includes(i)) continue;
      this.poly([bot[i], bot[(i + 1) % bot.length], top[(i + 1) % bot.length], top[i]], colour);
    }
  }

  // A closed slab between two rings: the sides plus the top.
  slab(bot, top, colour, topColour) {
    this.sides(bot, top, colour);
    this.poly(top, topColour || colour);
  }

  // A flat polygon lying on a ring (the top or bottom of a volume).
  cap(pts, colour) { this.poly(pts, colour); }
}

// ------------------------------------------------------------- transforms
// A part is built through a point mapper, so a hat can sag or tilt without
// rebuilding its numbers. Mappers compose: `map` is applied to every point.

const identity = (p) => p;
function shift(dx, dy, dz) { return (p) => P(p.x + dx, p.y + dy, p.z + dz); }
// Roll about the y axis through (cx, cz): the top leans sideways.
function roll(cx, cz, a) { const c = Math.cos(a), s = Math.sin(a); return (p) => P(cx + (p.x - cx) * c - (p.z - cz) * s, p.y, cz + (p.x - cx) * s + (p.z - cz) * c); }
// Pitch about the x axis through (cy, cz): the top leans toward or away from
// the viewer (a drooping top hat).
function pitch(cy, cz, a) { const c = Math.cos(a), s = Math.sin(a); return (p) => P(p.x, cy + (p.y - cy) * c - (p.z - cz) * s, cz + (p.y - cy) * s + (p.z - cz) * c); }
function compose(f, g) { return (p) => f(g(p)); }
const mapAll = (pts, f) => pts.map(f);

// ------------------------------------------------------------ shared parts
// Every part is added through the Bust in paint order; `H` maps the points
// of a part (a hat tilted or sagging with the mood), identity by default.

// The coat: the body from below the frame edge up to the shoulders, then
// the slope up to the collar. `cx` shifts the shoulders (a shrug).
function coat(b, o) {
  // The hem: a rounded chest line, this far above the frame's bottom.
  const hem = ring(o.zHem, 0, 0, o.bottomRx, o.bottomRy);
  const sh = ring(o.zShoulder, 0, 0, o.shoulderRx, o.shoulderRy);
  const neck = ring(o.zNeck, 0, 0, o.neckRx, o.neckRy);
  b.sides(hem, sh, o.colour);
  b.sides(sh, neck, o.colour);
  // The front of the coat at height z: the body's front plane below the
  // shoulders, the slope above them.
  const yS = o.shoulderRy * 0.924, yN = o.neckRy * 0.924;
  o.frontY = (z) => (z <= o.zShoulder ? yS : yS + ((yN - yS) * (z - o.zShoulder)) / (o.zNeck - o.zShoulder));
  return o;
}

// The shirt showing in the V of the coat, from the collar down the chest.
function shirtV(b, o, colour, depth = 14, half = 7) {
  const y = (z) => o.frontY(z) + 0.4;
  const zT = o.zNeck - 1;
  b.poly([P(-half, y(zT), zT), P(half, y(zT), zT), P(0, y(zT - depth) + 0.2, zT - depth)], colour, { flat: true });
}

// A collar standing around the neck: a ring of sides between two heights.
function collar(b, o, colour, z0, z1, r0, r1) {
  b.sides(ring(z0, 0, 0, r0, r0 * 0.9), ring(z1, 0, 0, r1, r1 * 0.9), colour);
}

// The neck between the collar and the chin.
function neck(b, z0, z1, r, colour) {
  b.sides(ring(z0, 0, 0, r, r * 0.9), ring(z1, 0, 0, r * 0.92, r * 0.85), colour, [3, 4, 5, 6]);
}

// The head: a frustum from the chin ring (narrow) up to the hat ring (wide).
// A wide chin ring gives a square jaw. Returns the face plane helper.
function head(b, o, colour) {
  const chin = ring(o.zChin, 0, 0, o.chinRx, o.chinRy);
  const top = ring(o.zTop, 0, 0, o.rx, o.ry);
  // The side of the head (toward the camera's right) in the skin's shade,
  // the front of the face (drawn after it, below) in the skin's own tone.
  b.sides(chin, top, shade(colour, 0.9), [1]);
  const yC = o.chinRy * 0.924, yT = o.ry * 0.924;
  const faceQuad = [chin[1], chin[2], top[2], top[1]];
  b.poly(faceQuad, shade(colour, 1.0), { flat: true });
  // The face plane at height z (the front face leans out toward the top).
  return (z) => yC + ((yT - yC) * (z - o.zChin)) / (o.zTop - o.zChin);
}

// Eyes as two blocks, brows above them (thick for a stern face). `blink`
// closes the eyes to a line.
function eyes(b, fy, z, o) {
  const y = fy(z) + 0.5, w = o.eyeW || 6, h = o.blink ? 1.2 : o.eyeH || 5, dx = o.eyeDx || 8;
  for (const s of [-1, 1]) {
    const x0 = s * dx - w / 2, x1 = s * dx + w / 2;
    b.poly([P(x0, y, z - h / 2), P(x1, y, z - h / 2), P(x1, y, z + h / 2), P(x0, y, z + h / 2)], C.outline, { flat: true, force: true });
    if (o.brow) {
      const bh = o.browH || 2, bz = z + h / 2 + 3;
      const tilt = s * (o.browTilt || 0);
      b.poly([P(x0, y, bz + tilt), P(x1, y, bz - tilt), P(x1, y, bz + bh - tilt), P(x0, y, bz + bh + tilt)], o.brow, { flat: true, force: true });
    }
  }
}

// The nose: two triangles meeting at the bridge, the left one lit.
function nose(b, fy, z, colour) {
  const y = fy(z) + 0.3, w = 3.5, out = 4.5;
  const top = P(0, y, z + 5), tip = P(0, y + out, z), l = P(-w, y, z - 1), r = P(w, y, z - 1);
  b.poly([top, l, tip], colour, { normal: { x: -0.6, y: 0.8, z: 0 }, force: true });
  b.poly([top, tip, r], colour, { normal: { x: 0.6, y: 0.8, z: 0 }, force: true });
}

// The mouth: a line (ok), a smile (happy) or a frown (broke). A polygon on
// the face plane: the arc is a crescent of eight points.
function mouth(b, fy, z, colour, mood, w = 5) {
  const y = fy(z) + 0.5;
  if (mood === 'ok') {
    b.poly([P(-w, y, z), P(w, y, z), P(w, y, z + 1.6), P(-w, y, z + 1.6)], colour, { flat: true, force: true });
    return;
  }
  const up = mood === 'happy' ? 1 : -1, h = 4 * up;
  b.poly([P(-w, y, z), P(-w / 2, y, z + h * 0.8), P(0, y, z + h), P(w / 2, y, z + h * 0.8), P(w, y, z),
    P(w / 2, y, z + h * 0.8 - 1.8 * up), P(0, y, z + h - 2.2 * up), P(-w / 2, y, z + h * 0.8 - 1.8 * up)], colour, { flat: true, force: true });
}

// An ear on the visible flank of the head, with the x of the flank.
function ear(b, x, z, colour) {
  b.poly([P(x, -3, z), P(x, 5, z), P(x, 5, z + 9), P(x, -3, z + 9)], colour, { flat: true, normal: { x: 1, y: 0, z: 0 } });
}

// A top hat: brim, gold band and a tall crown whose top may sag to one side.
function topHat(b, H, o) {
  const zb = o.z, rxb = o.brim, rxc = o.crown;
  b.slab(mapAll(ring(zb, 0, 0, rxb, rxb * 0.9), H), mapAll(ring(zb + 3, 0, 0, rxb, rxb * 0.9), H), o.colour);
  b.sides(mapAll(ring(zb + 3, 0, 0, rxc + 1.5, (rxc + 1.5) * 0.9), H), mapAll(ring(zb + 10, 0, 0, rxc + 1.5, (rxc + 1.5) * 0.9), H), o.band);
  const sag = o.sag || 0;
  const top = ring(zb + o.height - sag * 6, sag * 9, 0, rxc + 1, (rxc + 1) * 0.9);
  b.slab(mapAll(ring(zb + 3, 0, 0, rxc, rxc * 0.9), H), mapAll(top, H), o.colour);
  return o.z + o.height;
}

// A wide picture hat: a broad brim and a low dome, with a flower on the
// visible side of the brim.
function pictureHat(b, H, o) {
  const zb = o.z, r = o.brim;
  b.slab(mapAll(ring(zb, 0, 0, r, r * 0.82), H), mapAll(ring(zb + 3, 0, 0, r, r * 0.82), H), o.colour, o.top);
  b.slab(mapAll(ring(zb + 3, 0, 0, o.crown, o.crown * 0.9), H), mapAll(ring(zb + o.height, 0, 0, o.crown * 0.8, o.crown * 0.75), H), o.colour);
  // Flower: a red faceted blossom standing on the visible side of the brim
  // against the crown, five petals around a gold heart. Its disc faces
  // front-right, so the camera sees it whole, and it is shaded like a
  // volume (a lit half and a shaded half).
  const fx = o.fx, fy = o.fy, z0 = zb + 3;
  const N = { x: 0.55, y: 0.835, z: 0 }, R = { x: 0.835, y: -0.55, z: 0 };
  // The disc's own axes: u along the screen, v up; w is toward the viewer.
  const at = (u, v, w) => H(P(fx + R.x * u + N.x * w, fy + R.y * u + N.y * w, z0 + 11 + v));
  const face = (pts, colour, n) => b.poly(pts, colour, { normal: n, force: true });
  const ringAt = (r, w) => { const p = []; for (let k = 0; k < 10; k++) { const a = (k / 10) * Math.PI * 2 + Math.PI / 10; p.push(at(Math.cos(a) * r, Math.sin(a) * r, w)); } return p; };
  const disc = ringAt(10, 0), tip = ringAt(14.5, 0);
  // Five petals: a zigzag rim around the disc, lit from the upper left.
  for (let k = 0; k < 5; k++) {
    const a = k * 2, a1 = (k * 2 + 1) % 10, a2 = (k * 2 + 2) % 10;
    face([disc[a], tip[a1], disc[a2]], o.flower, { x: -0.3, y: 0.6, z: 0.74 });
  }
  // The heart of the flower.
  const heart = ringAt(6.5, 1.2);
  b.poly(heart, C.gold, { flat: true, force: true });
}

// A hard hat or a steel cap: a dome on a rim, with a short peak at the front.
function domeHat(b, H, o) {
  const zb = o.z, r = o.rim, rc = o.crown;
  b.slab(mapAll(ring(zb - 3, 0, 0, r, r * 0.9), H), mapAll(ring(zb, 0, 0, r, r * 0.9), H), o.colour, o.top);
  b.slab(mapAll(ring(zb, 0, 0, rc, rc * 0.9), H), mapAll(ring(zb + o.height, 0, 0, rc * 0.62, rc * 0.58), H), o.colour, o.top);
  if (o.peak) b.poly(mapAll([P(-o.peak * 0.75, rc * 0.9, zb - 2), P(o.peak * 0.75, rc * 0.9, zb - 2), P(o.peak, r * 0.9 + 5, zb - 4), P(-o.peak, r * 0.9 + 5, zb - 4)], H), shade(o.colour, 0.8), { normal: { x: 0, y: 0.3, z: 1 } });
}

// A rod with a coloured tip, standing on a hat (the antenna).
function antenna(b, H, from, to, colour, tip) {
  const w = 1.6;
  b.poly([H(P(from.x - w, from.y, from.z)), H(P(from.x + w, from.y, from.z)), H(P(to.x + w, to.y, to.z)), H(P(to.x - w, to.y, to.z))], colour, { flat: true, force: true });
  const disc = [];
  for (let k = 0; k < 8; k++) disc.push(H(P(to.x + Math.cos(k * Math.PI / 4) * 3.6, to.y, to.z + 2 + Math.sin(k * Math.PI / 4) * 3.6)));
  b.poly(disc, tip, { flat: true, force: true });
}

// A drop of sweat on the temple, flat on the face plane.
function sweatDrop(b, x, y, z) {
  b.poly([P(x, y, z + 7), P(x + 3.2, y, z + 2), P(x + 3.2, y, z - 1), P(x, y, z - 4), P(x - 3.2, y, z - 1), P(x - 3.2, y, z + 2)], C.wave, { flat: true, force: true });
}

// ------------------------------------------------------------- the four
// Shared heights: the shoulders, the chin, the hat line.
const Z_SHOULDER = 30, Z_NECK = 40, Z_CHIN = 46, Z_TOP = 84, Z_HAT = 82;
// The face plane faces the camera with the yaw, so it keeps the skin's tone.
const FACE_NORMAL = { x: 0, y: 1, z: 0 };
const SKIN = C.wallCream;

// Moolah: a tall narrow top hat with a gold band, a high collar, narrow
// shoulders, a dark slate coat, a moustache. Busy: a gold coin over the hat.
function moolah(b, mood) {
  const broke = mood === 'broke';
  const o = coat(b, { colour: C.roofBlue, bottomRx: 30, bottomRy: 15, shoulderRx: 27, shoulderRy: 14, neckRx: 11, neckRy: 10, zShoulder: Z_SHOULDER - 4, zNeck: Z_NECK, zHem: 2 });
  // A gold watch chain across the vest: one glint of the accent at 32 px.
  shirtV(b, o, C.wallWhite, 9, 5);
  b.poly([P(-4, o.frontY(Z_NECK - 2) + 0.8, Z_NECK - 2), P(4, o.frontY(Z_NECK - 2) + 0.8, Z_NECK - 2), P(3, o.frontY(Z_NECK - 7) + 0.9, Z_NECK - 7), P(-3, o.frontY(Z_NECK - 7) + 0.9, Z_NECK - 7)], C.gold, { flat: true, force: true });
  collar(b, o, C.roofBlue, Z_NECK - 1, Z_NECK + 12, 12, 10);
  neck(b, Z_NECK + 8, Z_CHIN + 2, 7.5, SKIN);
  const fy = head(b, { zChin: Z_CHIN, zTop: Z_TOP, chinRx: 12, chinRy: 14, rx: 19, ry: 20 }, SKIN);
  ear(b, 17.6, Z_TOP - 14, C.wallCreamShade);
  eyes(b, fy, Z_TOP - 14, { brow: C.trunk, eyeDx: 7.5 });
  nose(b, fy, Z_TOP - 9, SKIN);
  // Moustache: two triangles under the nose.
  const ym = fy(Z_TOP - 14) + 0.6;
  b.poly([P(0, ym, Z_TOP - 13), P(-8, ym, Z_TOP - 14.5), P(-1, ym, Z_TOP - 16)], C.trunk, { flat: true, force: true });
  b.poly([P(0, ym, Z_TOP - 13), P(1, ym, Z_TOP - 16), P(8, ym, Z_TOP - 14.5)], C.trunk, { flat: true, force: true });
  mouth(b, fy, Z_TOP - 22, C.brickDark, mood, 5.5);
  const top = topHat(b, identity, { z: Z_HAT, brim: 30, crown: 21, height: 30, colour: C.roofBlueDark, band: C.gold, sag: broke ? 1 : 0 });
  if (mood === 'busy') {
    // The coin: a gold disc with a dark rim and a bright heart.
    const cx = 7, cz = top + 11, disc = (r, dz) => { const p = []; for (let k = 0; k < 8; k++) p.push(P(cx + Math.cos(k * Math.PI / 4 + Math.PI / 8) * r, 2, cz + dz + Math.sin(k * Math.PI / 4 + Math.PI / 8) * r)); return p; };
    b.poly(disc(8.5, 0), C.goldDark, { flat: true, force: true });
    b.poly(disc(7, 0.6), C.gold, { flat: true, force: true });
    b.poly(disc(3.2, 0.9), C.goldDark, { flat: true, force: true });
    sweatDrop(b, 14, fy(Z_TOP - 21) + 0.6, Z_TOP - 24);
  }
}

// Blossom: a very wide copper picture hat with a red flower, a bob, a white
// boa, wide shoulders, a red coat.
function blossom(b, mood) {
  const o = coat(b, { colour: C.roofRed, bottomRx: 50, bottomRy: 17, shoulderRx: 48, shoulderRy: 17, neckRx: 12, neckRy: 11, zShoulder: Z_SHOULDER + 6, zNeck: Z_NECK + 4, zHem: 8 });
  // The bob falls around the head; the face shows in front of it.
  b.sides(ring(Z_CHIN + 14, 0, -1, 24, 22), ring(Z_TOP, 0, 0, 25, 23), C.trunk);
  // The boa: a soft ring of white over the shoulders.
  b.slab(ring(Z_NECK + 2, 0, 0, 20, 18), ring(Z_CHIN + 9, 0, 0, 15, 14), C.wallWhite);
  const fy = head(b, { zChin: Z_CHIN, zTop: Z_TOP, chinRx: 12, chinRy: 14, rx: 19, ry: 20 }, SKIN);
  ear(b, 17.6, Z_TOP - 14, C.wallCreamShade);
  // The fringe under the brim.
  const yf = fy(Z_TOP - 2) + 0.4;
  b.poly([P(-15, yf, Z_TOP + 1), P(-15, yf, Z_TOP - 5), P(-9, yf, Z_TOP - 3), P(-4, yf, Z_TOP - 7), P(1, yf, Z_TOP - 3), P(7, yf, Z_TOP - 7), P(12, yf, Z_TOP - 3), P(15, yf, Z_TOP - 5), P(15, yf, Z_TOP + 1)], C.trunk, { flat: true, force: true });
  eyes(b, fy, Z_TOP - 14, { brow: C.trunk, eyeDx: 7.5, eyeH: 5.5 });
  nose(b, fy, Z_TOP - 9, SKIN);
  mouth(b, fy, Z_TOP - 21, C.roofRedDark, mood, 6);
  // Broke: the hat tips down over one eye.
  const H = mood === 'broke' ? compose(shift(0, 3, -7), roll(0, Z_HAT, 0.2)) : identity;
  pictureHat(b, H, { z: Z_HAT, brim: 62, crown: 24, height: 15, colour: C.copper, flower: C.roofRed, fx: 36, fy: 30 });
  if (mood === 'busy') sweatDrop(b, 14, fy(Z_TOP - 21) + 0.6, Z_TOP - 24);
}

// Boris: a tilted blue hard hat, a square jaw, a white coat, a pencil behind
// the ear. Busy: a steel wrench over the far shoulder.
function boris(b, mood) {
  const broke = mood === 'broke';
  if (mood === 'busy') {
    // The wrench: a handle and an open jaw, behind the far shoulder.
    b.poly([P(-31, -8, 36), P(-26.5, -8, 36), P(-38.5, -8, 82), P(-43, -8, 82)], C.steel, { normal: { x: 0, y: 1, z: 0 }, force: true });
    b.poly([P(-50, -8, 78), P(-50, -8, 95), P(-45, -8, 95), P(-45, -8, 87), P(-39, -8, 87), P(-39, -8, 95), P(-34, -8, 95), P(-34, -8, 78)], C.steelDark, { flat: true, force: true });
  }
  const o = coat(b, { colour: C.wallWhite, bottomRx: 48, bottomRy: 17, shoulderRx: 43, shoulderRy: 16, neckRx: 12, neckRy: 10, zShoulder: Z_SHOULDER - 2, zNeck: Z_NECK, zHem: 0 });
  shirtV(b, o, C.wallWhiteShade, 13, 8);
  shirtV(b, o, C.water, 16, 3);
  collar(b, o, C.wallWhite, Z_NECK - 1, Z_NECK + 7, 13, 12);
  neck(b, Z_NECK + 5, Z_CHIN + 2, 7.5, SKIN);
  const fy = head(b, { zChin: Z_CHIN - 3, zTop: Z_TOP - 1, chinRx: 19, chinRy: 18, rx: 21, ry: 21 }, SKIN);
  // The pencil behind the ear, then the ear over its lower end.
  const xe = 18.9;
  b.poly([P(xe, 5, Z_TOP - 2), P(xe, 7.5, Z_TOP - 1), P(xe, -4, Z_TOP + 12), P(xe, -6.5, Z_TOP + 11)], C.wood, { flat: true, force: true });
  b.poly([P(xe, -4, Z_TOP + 12), P(xe, -6.5, Z_TOP + 11), P(xe, -5.2, Z_TOP + 15.5)], C.outline, { flat: true, force: true });
  ear(b, xe - 0.2, Z_TOP - 15, C.wallCreamShade);
  eyes(b, fy, Z_TOP - 14, { brow: C.trunk, browH: 3, browTilt: 1.2, eyeDx: 8, eyeH: 4.5 });
  nose(b, fy, Z_TOP - 9, SKIN);
  mouth(b, fy, Z_TOP - 22, C.brickDark, mood, 5);
  // The hard hat sits at an angle; broke, it slides down over the brow.
  const H = broke ? compose(shift(7, 0, -7), roll(0, Z_HAT, -0.3)) : roll(0, Z_HAT, -0.16);
  domeHat(b, H, { z: Z_HAT + 1, rim: 32, crown: 27, height: 13, colour: C.water, peak: 15 });
  if (mood === 'busy') sweatDrop(b, 15, fy(Z_TOP - 21) + 0.6, Z_TOP - 24);
}

// Prepper (Pat): a steel cap with a red-tipped antenna, stubble, a popped
// collar, a backpack strap, a brown coat.
function prepper(b, mood) {
  const broke = mood === 'broke';
  const o = coat(b, { colour: C.wood, bottomRx: 36, bottomRy: 16, shoulderRx: 34, shoulderRy: 15, neckRx: 12, neckRy: 10, zShoulder: Z_SHOULDER + 5, zNeck: Z_NECK + 3, zHem: 10 });
  shirtV(b, o, C.roofBlue, 12, 6);
  // The backpack strap over the visible shoulder, with a buckle.
  b.poly([P(6, o.frontY(Z_NECK - 1) + 0.5, Z_NECK - 1), P(13, o.frontY(Z_NECK - 1) + 0.5, Z_NECK - 1), P(22, o.frontY(Z_SHOULDER) + 0.5, Z_SHOULDER), P(15, o.frontY(Z_SHOULDER) + 0.5, Z_SHOULDER)], C.trunk, { flat: true, force: true });
  b.poly([P(15, o.frontY(Z_SHOULDER) + 0.5, Z_SHOULDER), P(22, o.frontY(Z_SHOULDER) + 0.5, Z_SHOULDER), P(28, o.frontY(-2) + 0.5, -2), P(21, o.frontY(-2) + 0.5, -2)], C.trunk, { flat: true, force: true });
  b.poly([P(17.5, o.frontY(26) + 0.9, 26), P(22, o.frontY(26) + 0.9, 26), P(23.5, o.frontY(19) + 0.9, 19), P(19, o.frontY(19) + 0.9, 19)], C.steel, { flat: true, force: true });
  collar(b, o, C.wood, Z_NECK - 1, Z_NECK + 11, 15, 13);
  neck(b, Z_NECK + 8, Z_CHIN + 2, 7.5, SKIN);
  const fy = head(b, { zChin: Z_CHIN + 2, zTop: Z_TOP - 2, chinRx: 13, chinRy: 14, rx: 17.5, ry: 18.5 }, SKIN);
  // Stubble on the jaw.
  b.poly([P(-11, fy(Z_CHIN + 1) + 0.4, Z_CHIN + 1), P(11, fy(Z_CHIN + 1) + 0.4, Z_CHIN + 1), P(13, fy(Z_CHIN + 10) + 0.4, Z_CHIN + 10), P(-13, fy(Z_CHIN + 10) + 0.4, Z_CHIN + 10)], C.wallCreamShade, { flat: true, force: true });
  ear(b, 17.6, Z_TOP - 14, C.wallCreamShade);
  eyes(b, fy, Z_TOP - 14, { brow: C.trunk, eyeDx: 7.5 });
  nose(b, fy, Z_TOP - 9, SKIN);
  mouth(b, fy, Z_TOP - 22, C.brickDark, mood, 5);
  // The antenna stands behind the cap; broke, the cap slides and it bends.
  const H = broke ? compose(shift(5, 0, -5), roll(0, Z_HAT, 0.16)) : identity;
  antenna(b, H, P(-11, -12, Z_HAT + 6), broke ? P(-2, -12, Z_HAT + 17) : P(-15, -12, Z_HAT + 19), C.steel, C.roofRed);
  domeHat(b, H, { z: Z_HAT + 1, rim: 27, crown: 24, height: 9, colour: C.steel, peak: 12 });
  if (mood === 'busy') sweatDrop(b, 14, fy(Z_TOP - 21) + 0.6, Z_TOP - 24);
}

const BUILDERS = { moolah, blossom, boris, prepper };
// The faces of a portrait in paint order, cached per (id, mood, blink).
const _faceCache = new Map();
export function portraitFaces(id, mood = 'ok', blink = false) {
  const key = `${id}|${mood}|${blink ? 1 : 0}`;
  let faces = _faceCache.get(key);
  if (!faces) {
    const b = new Bust();
    b.blink = blink;
    const build = BUILDERS[id];
    if (build) build(b, PORTRAIT_MOODS.includes(mood) ? mood : 'ok');
    faces = b.faces;
    _faceCache.set(key, faces);
  }
  return faces;
}

// Draw the portrait `id` in `mood` into the square of `size` CSS px at
// (0, 0). `t` (seconds) is optional: a 1 px bob and a blink now and then.
export function drawPortrait(ctx, id, size, mood = 'ok', t) {
  if (!(size > 0)) return;
  const live = typeof t === 'number' && Number.isFinite(t);
  const blink = live && (t % 3.4) < 0.12 && (t % 3.4) >= 0;
  const faces = portraitFaces(id, mood, blink);
  const s = size / FRAME;
  // The bob: 1 px down for a moment, then back.
  const bob = live && Math.sin(t * 2.3) > 0.6 ? 1 : 0;
  const ox = size / 2, oy = bob;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, size, size);
  ctx.clip();
  let colour = null;
  for (const f of faces) {
    if (f.colour !== colour) {
      if (colour !== null) ctx.fill();
      colour = f.colour;
      ctx.fillStyle = colour;
      ctx.beginPath();
    }
    const p = f.pts;
    ctx.moveTo(ox + p[0][0] * s, oy + p[0][1] * s);
    for (let i = 1; i < p.length; i++) ctx.lineTo(ox + p[i][0] * s, oy + p[i][1] * s);
    ctx.closePath();
  }
  if (colour !== null) ctx.fill();
  ctx.restore();
}

// The portrait rendered once into an offscreen canvas of `size` px (device
// px: the HUD sets the CSS size), reused for every frame.
const _canvasCache = new Map();
export function portraitCanvas(id, size, mood = 'ok') {
  const px = Math.max(1, Math.round(size));
  const key = `${id}|${px}|${mood}`;
  let canvas = _canvasCache.get(key);
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.width = px;
    canvas.height = px;
    drawPortrait(canvas.getContext('2d'), id, px, mood);
    _canvasCache.set(key, canvas);
  }
  return canvas;
}
