// Buildings and landmarks as isometric pixel art (art direction:
// .agents/skills/pixel-art-iso/SKILL.md, rules in docs/art-terrain.md).
//
// Every sprite is painted ONCE into a PixBuf (1 cell = 1 art px, palette
// colours only) by a procedural painter, then blitted:
//   browser   the buffer becomes an offscreen canvas (putImageData) cached
//             by (type, era, density, night, powered, abandoned, hovered,
//             variant, phase) and drawn with one drawImage at even world
//             coordinates (1 art px = 2 world units, so the blit is 1:1 and
//             cannot anti-alias);
//   no DOM    (unit tests) the buffer is replayed as horizontal runs of
//             whole art pixels (fillRect in even world units), which is what
//             test/draw.test.js rasterizes.
// Nothing here uses paths, strokes, arcs or fractional coordinates.
//
// Geometry: a w x h tile footprint is a rhombus of 16(w+h) x 8(w+h) art px
// around the footprint centre; its four edges are 2:1 step lines. A wall is
// the footprint edge lifted by the wall height; a face row is the span
// between the lifted edge and the ground edge (faceSpan). Light comes from
// the upper left: the left (south-west) face is lit, the right face shaded,
// the roof lightest with a 1 px lighter rim, and a 1 px outline closes the
// silhouette (PixBuf.outline).
import { BUILDINGS } from '../sim/core.js';
import { C, SIGN_COLORS, SMOKE, STEAM } from './palette.js';
import { hash01, groundShadow } from './geometry.js';

// ---------------------------------------------------------------------------
// Pixel buffer
// ---------------------------------------------------------------------------

// css colour -> packed little-endian RGBA (a<<24 | b<<16 | g<<8 | r); 0 = transparent.
const PACK = new Map();
const CSS_OF = new Map();
function pack(css) {
  let v = PACK.get(css);
  if (v !== undefined) return v;
  let r, g, b, a = 255;
  if (css[0] === '#') {
    r = parseInt(css.slice(1, 3), 16); g = parseInt(css.slice(3, 5), 16); b = parseInt(css.slice(5, 7), 16);
  } else {
    const m = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(css);
    if (!m) throw new Error('buildings: unsupported colour ' + css);
    r = +m[1]; g = +m[2]; b = +m[3]; a = Math.round(+m[4] * 255);
  }
  v = ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
  PACK.set(css, v);
  if (!CSS_OF.has(v)) CSS_OF.set(v, css);
  return v;
}

export class PixBuf {
  constructor(w, h, ox = 0, oy = 0) {
    this.w = w; this.h = h;
    this.ox = ox; this.oy = oy; // sprite origin (the footprint centre) inside the buffer
    this.d = new Uint32Array(w * h);
    this.map = null; // optional colour mapper (dim / abandoned facades)
    this.mirror = false; // vehicles heading the other way
  }
  set(x, y, c) {
    x = Math.round(x + this.ox); y = Math.round(y + this.oy);
    if (this.mirror) x = this.w - 1 - x;
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.d[y * this.w + x] = pack(this.map ? this.map(c) : c);
  }
  // Pixels x0..x1-1 of row y.
  span(y, x0, x1, c) {
    y = Math.round(y + this.oy); x0 = Math.round(x0 + this.ox); x1 = Math.round(x1 + this.ox);
    if (this.mirror) { const a = this.w - x1, b = this.w - x0; x0 = a; x1 = b; }
    if (y < 0 || y >= this.h || x1 <= x0) return;
    if (x0 < 0) x0 = 0;
    if (x1 > this.w) x1 = this.w;
    if (x1 <= x0) return;
    const v = pack(this.map ? this.map(c) : c), row = y * this.w;
    for (let x = x0; x < x1; x++) this.d[row + x] = v;
  }
  rect(x0, y0, x1, y1, c) {
    for (let y = y0; y < y1; y++) this.span(y, x0, x1, c);
  }
  // 1 px outline around every opaque pixel (8 neighbours). Translucent
  // pixels (shadow, smoke) neither get nor receive an outline.
  outline(c) {
    const v = pack(this.map ? this.map(c) : c);
    const src = this.d.slice();
    const { w, h } = this;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (src[i] !== 0) continue;
        let n = false;
        for (let dy = -1; dy <= 1 && !n; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            if ((src[yy * w + xx] >>> 24) === 255) { n = true; break; }
          }
        }
        if (n) this.d[i] = v;
      }
    }
  }
  // Horizontal runs of equal colour for the rect path: [x, y, len, css].
  runs() {
    const out = [], { w, h, d } = this;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w;) {
        const v = d[row + x];
        if (v === 0) { x++; continue; }
        let x1 = x + 1;
        while (x1 < w && d[row + x1] === v) x1++;
        out.push([x, y, x1 - x, CSS_OF.get(v)]);
        x = x1;
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// Footprint geometry (art px, relative to the footprint centre at ground level)
// ---------------------------------------------------------------------------

const clampInt = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Row r of a w x h footprint: [x0, x1) pixel bounds, or null outside it.
// w, h may be fractions of a tile (use eighths: their corners stay whole).
export function rowSpan(w, h, r) {
  const half = 4 * (w + h); // the rhombus spans rows [-half, half)
  if (r < -half || r >= half) return null;
  const c = r + 0.5;
  const xl = c <= 4 * (h - w) ? -16 * w - 2 * c : -16 * h + 2 * c;
  const xr = c <= 4 * (w - h) ? 16 * h + 2 * c : 16 * w - 2 * c;
  return [Math.ceil(xl - 0.5), Math.ceil(xr - 0.5)];
}

// The two wall faces of the cuboid w x h (centred), z0..z1 high, at screen
// row Y: [xLeft, xCorner, xRight] pixel bounds, or null when the row misses.
// A face row is the union of the footprint rows lifted onto it; the widest
// point is the row nearest the left (resp. right) corner of the rhombus.
export function faceSpan(w, h, z0, z1, Y) {
  const half = 4 * (w + h);
  const lo = Math.max(Math.ceil(Y + z0), Math.ceil(-half));
  const hi = Math.min(Math.floor(Y + z1 - 1), Math.ceil(half) - 1);
  if (lo > hi) return null;
  const sl = rowSpan(w, h, clampInt(Math.round(4 * (h - w) - 0.5), lo, hi));
  const sr = rowSpan(w, h, clampInt(Math.round(4 * (w - h) - 0.5), lo, hi));
  if (!sl || !sr) return null;
  return [sl[0], Math.ceil(8 * (w - h) - 0.5), sr[1]];
}

// Extruded box centred at (ox, oy) px, w x h tiles, from height z0 to z1.
// wall = [lit, shade]; roof = colour of the top face (null: no top);
// rim = 1 px lighter edge of the roof.
export function cuboid(buf, ox, oy, w, h, z0, z1, wall, roof, rim) {
  const half = 4 * (w + h);
  for (let Y = Math.floor(-half - z1); Y < Math.ceil(half - z0); Y++) {
    const s = faceSpan(w, h, z0, z1, Y);
    if (!s) continue;
    buf.span(oy + Y, ox + s[0], ox + s[1], wall[0]);
    buf.span(oy + Y, ox + s[1], ox + s[2], wall[1]);
  }
  if (roof) {
    for (let r = Math.ceil(-half); r < half; r++) {
      const s = rowSpan(w, h, r);
      const Y = oy + r - z1;
      buf.span(Y, ox + s[0], ox + s[1], roof);
      if (rim) { buf.set(ox + s[0], Y, rim); buf.set(ox + s[1] - 1, Y, rim); }
    }
  }
}

// Convex polygon (px, relative to the footprint centre), scanline filled
// on pixel centres: every edge is a clean 1 px staircase.
export function poly(buf, ox, oy, pts, c) {
  let y0 = Infinity, y1 = -Infinity;
  for (const p of pts) { if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
  for (let Y = Math.floor(y0); Y < Math.ceil(y1); Y++) {
    const yc = Y + 0.5;
    let xmin = Infinity, xmax = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      if ((p[1] <= yc && q[1] > yc) || (q[1] <= yc && p[1] > yc)) {
        const x = p[0] + ((yc - p[1]) * (q[0] - p[0])) / (q[1] - p[1]);
        if (x < xmin) xmin = x;
        if (x > xmax) xmax = x;
      }
    }
    if (xmax > xmin) buf.span(oy + Y, ox + Math.ceil(xmin - 0.5), ox + Math.ceil(xmax - 0.5), c);
  }
}

// Iso ellipse (rx wide, rx/2 tall) centred at (ox, oy): the top of a cylinder.
export function ellipse(buf, ox, oy, rx, c) {
  const ry = Math.max(1, rx / 2);
  for (let k = -ry; k < ry; k++) {
    const t = (k + 0.5) / ry;
    const hw = rx * Math.sqrt(Math.max(0, 1 - t * t));
    if (hw >= 0.5) buf.span(oy + k, ox - Math.round(hw), ox + Math.round(hw), c);
  }
}

// Vertical cylinder of radius rx standing at (ox, oy), z0..z1 high.
// body = [lit, shade, highlight column], cap = top colour.
export function cylinder(buf, ox, oy, rx, z0, z1, body, cap) {
  for (let Y = -z1; Y < -z0; Y++) {
    buf.span(oy + Y, ox - rx, ox + rx, body[0]);
    buf.span(oy + Y, ox + Math.round(rx * 0.45), ox + rx, body[1]);
    if (body[2]) buf.span(oy + Y, ox - rx + 1, ox - rx + 2, body[2]);
  }
  if (cap) ellipse(buf, ox, oy - z1, rx, cap);
}

// Dome (quarter circle profile) of radius rx and height hd on top of z.
export function dome(buf, ox, oy, rx, hd, z, c, shade) {
  for (let k = 0; k < hd; k++) {
    const t = k / hd;
    const hw = rx * Math.sqrt(Math.max(0, 1 - t * t));
    const Y = oy - z - hd + k;
    buf.span(Y, ox - Math.round(hw), ox + Math.round(hw), c);
    if (shade) buf.span(Y, ox + Math.round(hw * 0.4), ox + Math.round(hw), shade);
  }
}

// Round blob (tree canopy, smoke puff) of radius r centred at (ox, oy).
export function blob(buf, ox, oy, r, mid, light, dark) {
  for (let k = -r; k < r; k++) {
    const t = (k + 0.5) / r;
    const hw = Math.round(r * Math.sqrt(Math.max(0, 1 - t * t)));
    const Y = oy + k;
    buf.span(Y, ox - hw, ox + hw, mid);
    if (light && k < 0) buf.span(Y, ox - hw, ox - hw + Math.max(1, Math.round(hw * 0.6)), light);
    if (dark && k > 0) buf.span(Y, ox + hw - Math.max(1, Math.round(hw * 0.5)), ox + hw, dark);
  }
}

// 1 px pixel line (Bresenham).
export function line(buf, x0, y0, x1, y1, c) {
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  let dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    buf.set(x0, y0, c);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

// ---------------------------------------------------------------------------
// Materials (palette tones: lit face, shaded face; roof base and lighter rim)
// ---------------------------------------------------------------------------

const WALL = {
  plaster: [C.wallCream, C.wallCreamShade],
  brick: [C.brick, C.brickShade],
  white: [C.wallWhite, C.wallWhiteShade],
  concrete: [C.pavement, C.rockDark],
  steel: [C.steel, C.steelDark],
  panels: [C.wallWhiteMid, C.wallWhiteShade],
  glass: [C.glass, C.glassDim],
  gold: [C.gold, C.goldDark],
  copper: [C.copper, C.copperDark],
  red: [C.roofRed, C.roofRedDark],
  blue: [C.roofBlue, C.roofBlueDark],
};
const ROOF = {
  red: [C.roofRedDark, C.roofRed], blue: [C.roofBlueDark, C.roofBlue], tar: [C.windowDark, C.steelDark],
  concrete: [C.pavementDark, C.pavement], copper: [C.copperDark, C.copper], glass: [C.glassDark, C.glass],
  white: [C.wallWhiteShade, C.wallWhite], gold: [C.goldDark, C.gold],
};

// One step darker for every wall tone: the facade of an unpowered building
// (dim, no glow) and of an abandoned one (faded, boarded).
const DIM = {
  [C.wallCream]: C.wallCreamMid, [C.wallCreamMid]: C.wallCreamShade, [C.wallCreamShade]: C.pavementDark,
  [C.wallWhite]: C.wallWhiteMid, [C.wallWhiteMid]: C.wallWhiteShade, [C.wallWhiteShade]: C.pavementDark,
  [C.brick]: C.brickDark, [C.brickDark]: C.brickShade, [C.brickShade]: C.brickShade,
  [C.glass]: C.glassDim, [C.glassDim]: C.glassDark, [C.glassDark]: C.windowDark,
  [C.pavement]: C.pavementDark, [C.pavementDark]: C.steelDark, [C.steel]: C.steelDark, [C.steelDark]: C.windowDark,
  [C.rockLight]: C.pavement, [C.rock]: C.rockDark, [C.rockDark]: C.steelDark,
  [C.roofRed]: C.roofRedDark, [C.roofRedDark]: C.brickShade, [C.roofBlue]: C.roofBlueDark, [C.roofBlueDark]: C.windowDark,
  [C.gold]: C.goldDark, [C.goldDark]: C.trunk, [C.copper]: C.copperDark, [C.copperDark]: C.windowDark,
  [C.grass]: C.grassAlt, [C.grassLight]: C.grass, [C.foliage]: C.foliageDark,
};
const dimColour = (c) => DIM[c] || c;

// ---------------------------------------------------------------------------
// Facade helpers
// ---------------------------------------------------------------------------

// Day glass on a face (face 0 = lit left face, 1 = shaded right face).
function glass(o, face) {
  if (o.abandoned) return C.trunk; // boarded up
  if (!o.night) return o.powered ? (face ? C.glassDim : C.glass) : C.glassDark;
  return C.windowDark;
}
// Lit at night, stable per building (variant) and per window cell.
function lit(o, i, j, face) {
  return o.night && o.powered && !o.abandoned
    && hash01(o.variant * 911 + o.salt * 17 + i * 7 + j * 13 + face * 101) < 0.7;
}
function windowColour(o, i, j, face) {
  return lit(o, i, j, face) ? C.windowLit : glass(o, face);
}

// Window grid on both faces of the cuboid (ox, oy, w x h, z0..z1): up to
// `cols` windows per face row and `rows` rows, winW x winH px blocks with at
// least 1 px of wall between and around them. colour(i, j, face) or null.
export function windows(buf, ox, oy, w, h, z0, z1, cols, rows, winW, winH, colour) {
  const sL = rowSpan(w, h, Math.round(4 * (h - w) - 0.5));
  const sR = rowSpan(w, h, Math.round(4 * (w - h) - 0.5));
  const xc = Math.ceil(8 * (w - h) - 0.5);
  const H = z1 - z0;
  const kb0 = 2, kb1 = H - 2 - winH;
  const nRows = Math.min(rows, Math.floor((kb1 - kb0) / (winH + 1)) + 1);
  if (nRows < 1) return;
  const rowPitch = nRows > 1 ? (kb1 - kb0) / (nRows - 1) : 0;
  for (let face = 0; face < 2; face++) {
    const base = face ? xc : sL[0], end = face ? sR[1] : xc;
    const avail = end - base - 2;
    const n = Math.min(cols, Math.floor(avail / (winW + 1)));
    if (n < 1) continue;
    const pitch = avail / n;
    for (let i = 0; i < n; i++) {
      const x = base + 1 + Math.round(i * pitch + (pitch - winW) / 2);
      for (let j = 0; j < nRows; j++) {
        const kb = Math.round(kb0 + j * rowPitch);
        const yTop = -z0 - kb - winH, yBot = -z0 - kb - 1; // rows relative to the centre
        const fT = faceSpan(w, h, z0, z1, yTop), fB = faceSpan(w, h, z0, z1, yBot);
        if (!fT || !fB) continue;
        const lo = Math.min(fT[face ? 1 : 0], fB[face ? 1 : 0]);
        const hi = Math.max(fT[face ? 2 : 1], fB[face ? 2 : 1]);
        if (x < lo + 1 || x + winW > hi - 1) continue;
        const c = colour(i, j, face);
        if (c) buf.rect(x, oy + yTop, x + winW, oy + yBot + 1, c);
      }
    }
  }
}

// Horizontal glass band around both faces between heights z0 and z1
// (ribbon windows), inset 1 px. colour(face) or null.
function ribbon(buf, ox, oy, w, h, z0, z1, colour) {
  for (let Y = -z1; Y < -z0; Y++) {
    const s = faceSpan(w, h, 0, 1e3, Y);
    if (!s) continue;
    const cl = colour(0), cr = colour(1);
    if (cl) buf.span(oy + Y, ox + s[0] + 1, ox + s[1] - 1, cl);
    if (cr) buf.span(oy + Y, ox + s[1] + 1, ox + s[2] - 1, cr);
  }
}

// rowSpan relative to a centre offset by ox.
function rowSpanAt(w, h, r, ox) { const s = rowSpan(w, h, r); return [s[0] + ox, s[1] + ox]; }
// ribbon around a box centred at (ox, oy).
function ribbonAt(buf, ox, oy, w, h, z0, z1, colour) {
  for (let Y = -z1; Y < -z0; Y++) {
    const s = faceSpan(w, h, 0, 1e3, Y);
    if (!s) continue;
    const cl = colour(0), cr = colour(1);
    if (cl) buf.span(oy + Y, ox + s[0] + 1, ox + s[1] - 1, cl);
    if (cr) buf.span(oy + Y, ox + s[1] + 1, ox + s[2] - 1, cr);
  }
}

// Pitched roof over a box whose wall top is at height z: ridge along the a
// axis (down-right) through the centre, `rise` px above the walls. The
// eaves sit one row below the wall top so the roof overhangs the wall.
// col = { slope, back, gable, ridge }.
export function pitchedRoof(buf, ox, oy, w, h, z, rise, col) {
  const A = [-8 * (w + h), 4 * (h - w) - z + 1]; // eave, left corner
  const B = [8 * (w - h), 4 * (w + h) - z + 1]; // eave, bottom corner
  const P0 = [8 * (h - w), -4 * (w + h) - z + 1]; // eave, top corner
  const P1 = [8 * (w + h), 4 * (w - h) - z + 1]; // eave, right corner
  const Rl = [-8 * w, -4 * w - z - rise], Rr = [8 * w, 4 * w - z - rise];
  poly(buf, ox, oy, [P0, P1, Rr, Rl], col.back); // sliver above the ridge
  poly(buf, ox, oy, [A, B, Rr, Rl], col.slope); // front slope
  poly(buf, ox, oy, [P1, B, Rr], col.gable); // gable end
  line(buf, ox + Rl[0], oy + Rl[1], ox + Rr[0], oy + Rr[1], col.ridge);
  line(buf, ox + Rl[0] + 1, oy + Rl[1], ox + Rr[0] + 1, oy + Rr[1], col.ridge);
}

// Flat roof with a parapet: the roof diamond plus a 1 px lighter rim.
function flatRoof(buf, ox, oy, w, h, z, roof) {
  const half = 4 * (w + h);
  for (let r = Math.ceil(-half); r < half; r++) {
    const s = rowSpan(w, h, r);
    const Y = oy + r - z;
    buf.span(Y, ox + s[0], ox + s[1], roof[0]);
    buf.set(ox + s[0], Y, roof[1]); buf.set(ox + s[1] - 1, Y, roof[1]);
  }
}

// Ground shadow: the footprint rhombus shifted toward the lower right,
// translucent. Taller buildings throw a longer shadow.
function shadow(buf, ox, oy, w, h, k) {
  const half = 4 * (w + h);
  for (let r = Math.ceil(-half); r < half; r++) {
    const s = rowSpan(w, h, r);
    buf.span(oy + r + k, ox + s[0] + 2 * k, ox + s[1] + 2 * k, C.shadow);
  }
}

// 1 px outline around the whole footprint (hover highlight).
function footprintRing(buf, ox, oy, w, h, c) {
  const half = 4 * (w + h);
  for (let r = Math.ceil(-half); r < half; r++) {
    const s = rowSpan(w, h, r);
    buf.set(ox + s[0], oy + r, c);
    buf.set(ox + s[1] - 1, oy + r, c);
  }
}

// Tree with trunk and shadow; r = canopy radius (px).
function tree(buf, x, y, r, o, variant) {
  if (o.detail) ellipse(buf, x + 2, y + 1, r, C.shadow);
  buf.rect(x - 1, y - r * 0.6, x + 1, y + 1, C.trunk);
  blob(buf, x, y - r * 1.3, r, variant ? C.foliageDark : C.foliage, C.forestLight, C.foliageDark);
}

// Rising smoke / steam puffs; o.phase in [0, 1) drives the animation.
function puffs(buf, x, y, o, n, colours, rise) {
  for (let k = 0; k < n; k++) {
    const ph = (o.phase + k / n) % 1;
    const px = x + Math.round(ph * 6), py = y - Math.round(ph * rise);
    const c = colours[Math.min(colours.length - 1, Math.floor(ph * colours.length))];
    blob(buf, px, py, 1 + (ph > 0.45 ? 1 : 0), c, null, null);
  }
}

// ---------------------------------------------------------------------------
// Eras: wall material, roof, window style and height per era (core.js ERAS)
// ---------------------------------------------------------------------------

// Wall height of a zone building: density sets the tier, the era adds a
// little (1890 farm house .. 2026 glass tower).
function eraHeight(o, base, step) {
  return base + (o.density - 1) * 6 + o.era * step;
}

// Walls, roof and windows of a zone block w x h tiles (inset 1 px) whose
// walls run from z0 to H. Materials and window style follow the era:
//   0  1890  plaster or brick, small 1x2 windows, pitched or tar roof
//   1  1922  brick, white cornice, small windows, bay window on houses
//   2  1940  white art deco: vertical glass band, stepped top
//   3  1980  concrete with dark glass ribbons
//   4  2000  pale panels, large 2x2 windows, glass corner
//   5  2026  glass curtain wall with mullions, taper and a lit crown
function eraBlock(buf, o, w, h, z0, H, kind) {
  const era = o.era;
  const brickKinds = kind === 'office' || kind === 'apartment' || kind === 'tower' || kind === 'mall' || kind === 'industry';
  let wall = era === 0 ? (brickKinds ? WALL.brick : WALL.plaster) : era === 1 ? WALL.brick
    : era === 2 ? WALL.white : era === 3 ? WALL.concrete : era === 4 ? WALL.panels : WALL.glass;
  let roof = era <= 1 ? ROOF.tar : era === 2 ? ROOF.white : era === 3 ? ROOF.concrete : era === 4 ? ROOF.glass : ROOF.glass;
  if (era === 0 && kind === 'house') roof = ROOF.red;
  const z1 = z0 + H;
  cuboid(buf, 0, 0, w, h, z0, z1, wall, null, null);

  if (era <= 1) {
    // small windows in a regular grid; 1922 adds a white cornice
    const rows = Math.max(1, Math.floor((H - 4) / 4));
    const cols = Math.max(1, Math.floor(16 * Math.min(w, h) / 5));
    windows(buf, 0, 0, w, h, z0, z1, cols, rows, 1, 2, (i, j, f) => windowColour(o, i, j, f));
    if (era === 1) ribbon(buf, 0, 0, w, h, z1 - 2, z1 - 1, () => C.wallWhite);
    flatRoof(buf, 0, 0, w, h, z1, roof);
    return z1;
  }
  if (era === 2) {
    // vertical glass band up each face, small windows beside it, stepped top
    ribbon(buf, 0, 0, w, h, z0 + 1, z1 - 1, (f) => glass(o, f) && (lit(o, 0, 0, f) ? C.windowLit : glass(o, f)));
    const sL = rowSpan(w, h, Math.round(4 * (h - w) - 0.5)), sR = rowSpan(w, h, Math.round(4 * (w - h) - 0.5));
    const xc = Math.ceil(8 * (w - h) - 0.5);
    const bandL = Math.round((sL[0] + xc) / 2) - 1, bandR = Math.round((xc + sR[1]) / 2) - 1;
    // repaint the band as a 2 px column (ribbon above is the backdrop)
    for (let Y = -z1 + 2; Y < -z0 - 1; Y++) {
      const s = faceSpan(w, h, z0, z1, Y);
      if (!s) continue;
      buf.span(Y, bandL, bandL + 2, lit(o, 0, 0, 0) ? C.windowLit : glass(o, 0));
      buf.span(Y, bandR, bandR + 2, lit(o, 1, 0, 1) ? C.windowLit : glass(o, 1));
    }
    windows(buf, 0, 0, w, h, z0, z1, 3, Math.max(1, Math.floor((H - 4) / 5)), 1, 2, (i, j, f) => windowColour(o, i, j, f));
    flatRoof(buf, 0, 0, w, h, z1, roof);
    // stepped top: a smaller block on the roof
    cuboid(buf, 0, 0, Math.max(0.5, w - 0.5), Math.max(0.5, h - 0.5), z1, z1 + 3, WALL.white, roof[0], roof[1]);
    return z1 + 3;
  }
  if (era === 3) {
    // dark glass ribbons between concrete spandrels
    for (let zb = z0 + 3; zb + 2 <= z1 - 2; zb += 4) {
      ribbon(buf, 0, 0, w, h, zb, zb + 2, (f) => (lit(o, zb, 0, f) ? C.windowLit : glass(o, f)));
    }
    flatRoof(buf, 0, 0, w, h, z1, roof);
    return z1;
  }
  if (era === 4) {
    // large windows in a grid, mullion lines, a glass corner column
    windows(buf, 0, 0, w, h, z0, z1, 6, Math.max(1, Math.floor((H - 3) / 4)), 2, 2, (i, j, f) => windowColour(o, i, j, f));
    flatRoof(buf, 0, 0, w, h, z1, roof);
    return z1;
  }
  // 2026 glass curtain wall in three setbacks: mullions every 3 px,
  // lit cells at night, a lit crown rim.
  const lit0 = o.night && o.powered && !o.abandoned;
  const tiers = [[0, 0.6, 0], [0.6, 0.85, 0.5], [0.85, 1, 0.875]];
  for (const [f0, f1, inset] of tiers) {
    const za = z0 + Math.round(H * f0), zb = z0 + Math.round(H * f1);
    const ts = w - inset;
    for (let Y = -zb; Y < -za; Y++) {
      const sp = faceSpan(ts, ts, za, zb, Y);
      if (!sp) continue;
      const kb = -Y + za;
      for (let f = 0; f < 2; f++) {
        const a = sp[f ? 1 : 0], b = sp[f ? 2 : 1];
        for (let x = a + 1; x < b - 1; x++) {
          if ((x - a) % 3 === 0 || kb % 3 === 0) buf.set(x, Y, C.glassDark);
          else if (o.abandoned) buf.set(x, Y, (x & 1) ? C.trunk : C.windowDark);
          else if (o.night) buf.set(x, Y, o.powered && lit(o, x, kb, f) ? C.windowLit : C.windowDark);
          else buf.set(x, Y, f ? C.glassDim : C.glass);
        }
      }
    }
    flatRoof(buf, 0, 0, ts, ts, zb, [C.wallWhiteMid, lit0 && f1 === 1 ? C.windowLit : C.wallWhite]);
  }
  return z1;
  cuboid(buf, 0, 0, Math.max(0.5, w - 0.5), Math.max(0.5, h - 0.5), z0 + H2, z1, WALL.glass, roof[0], o.night && o.powered && !o.abandoned ? C.windowLit : C.wallWhite);
  return z1;
}

// ---------------------------------------------------------------------------
// Painters: each draws its sprite into buf around (ax, ay) = footprint centre
// at ground level. o = { w, h, era, density, night, powered, abandoned,
// hovered, time, phase, variant, seed, salt, detail }.
// ---------------------------------------------------------------------------

const DRAW = {};

DRAW.house = (buf, o) => {
  const H = eraHeight(o, 13, 1);
  const s = 0.875; // 1 px inside the tile
  if (o.era <= 1) {
    cuboid(buf, 0, 0, s, s, 0, H, o.era ? WALL.brick : WALL.plaster, null, null);
    pitchedRoof(buf, 0, 0, s, s, H, 5 + o.era, o.era
      ? { slope: C.roofBlue, back: C.roofBlueDark, gable: C.wallCreamShade, ridge: C.roofBlueDark }
      : { slope: C.roofRed, back: C.roofRedDark, gable: C.wallCreamShade, ridge: C.roofRedDark });
    // chimney
    cuboid(buf, 5, 0, 0.125, 0.125, H, H + 7, WALL.brick, C.brickShade, null);
    // door on the lit face, windows on both faces, a bay window in 1922
    windows(buf, 0, 0, s, s, 0, H, o.era ? 1 : 2, 1, 1, 2, (i, j, f) => windowColour(o, i, j, f));
    const sL = rowSpan(s, s, 0);
    buf.rect(sL[0] + 2, -4, sL[0] + 4, 0, C.trunk);
    if (o.era === 1) {
      ribbon(buf, 0, 0, s, s, H - 1, H, () => C.wallWhite);
      buf.rect(-2, -H + 1, 0, -2, C.wallWhite); buf.rect(-1, -H + 2, -1 + 1, -4, glass(o, 0));
    }
  } else {
    eraBlock(buf, o, s, s, 0, H, 'house');
    const sL = rowSpan(s, s, 0);
    buf.rect(sL[0] + 2, -4, sL[0] + 4, 0, C.trunk);
  }
  // front path
  buf.span(8, -2, 2, C.sand); buf.span(9, -1, 3, C.sand); buf.span(10, 0, 4, C.sand);
};

DRAW.shop = (buf, o) => {
  const H = eraHeight(o, 14, 1);
  const s = 0.875;
  const sign = SIGN_COLORS[o.variant % SIGN_COLORS.length];
  eraBlock(buf, o, s, s, 1, H, 'shop');
  flatRoof(buf, 0, 0, s, s, 1, ROOF.concrete); // pavement pad
  // sign band, awning and a display window on the lit face
  ribbon(buf, 0, 0, s, s, H - 3, H - 1, () => sign);
  const sL = rowSpan(s, s, 0);
  buf.rect(sL[0] + 3, -3, sL[0] + 7, -1, glass(o, 0));
  buf.span(-1, sL[0] + 2, sL[0] + 9, sign); buf.span(0, sL[0] + 1, sL[0] + 9, sign);
  buf.rect(sL[0] + 9, -5, sL[0] + 11, -1, C.trunk);
};

DRAW.apartment = (buf, o) => {
  const H = eraHeight(o, 30, 3);
  const s = 1.875;
  eraBlock(buf, o, s, s, 1, H, 'apartment');
  flatRoof(buf, 0, 0, s + 0.125, s + 0.125, 1, ROOF.concrete);
  // roof access box
  cuboid(buf, -6, -4, 0.375, 0.375, H + (o.era === 2 ? 3 : 0), H + (o.era === 2 ? 3 : 0) + 4, WALL.concrete, ROOF.tar[0], null);
};

DRAW.office = (buf, o) => {
  const H = eraHeight(o, 34, 3);
  const s = 1.875;
  const top = eraBlock(buf, o, s, s, 1, H, 'office');
  flatRoof(buf, 0, 0, s + 0.125, s + 0.125, 1, ROOF.concrete);
  // plant room and an antenna on the roof
  cuboid(buf, 5, -3, 0.375, 0.375, top, top + 4, WALL.steel, ROOF.tar[0], null);
  line(buf, -8, -top, -8, -top - 9, C.steelDark);
  if (o.night && o.powered && !o.abandoned && o.phase % 2 === 0) buf.set(-8, -top - 10, C.windowLit);
};

DRAW.tower = (buf, o) => {
  const H = eraHeight(o, 50, 4);
  const s = 1.875;
  const top = eraBlock(buf, o, s, s, 1, H, 'tower');
  flatRoof(buf, 0, 0, s + 0.125, s + 0.125, 1, ROOF.concrete);
  if (o.era < 4) {
    cuboid(buf, 0, 0, 0.625, 0.625, top, top + 5, WALL.steel, ROOF.tar[0], null);
    line(buf, 0, -top - 5, 0, -top - 12, C.steelDark);
  }
};

DRAW.mall = (buf, o) => {
  const H = eraHeight(o, 20, 2);
  const s = 2.875;
  const top = eraBlock(buf, o, s, s, 1, H, 'mall');
  flatRoof(buf, 0, 0, s + 0.125, s + 0.125, 1, ROOF.concrete);
  // entrance canopy on the lit face and skylights on the roof
  const sL = rowSpan(s, s, 0);
  buf.rect(sL[0] + 6, -5, sL[0] + 16, -1, glass(o, 0));
  buf.span(-6, sL[0] + 4, sL[0] + 18, C.steelDark); buf.span(-5, sL[0] + 5, sL[0] + 19, C.steelDark);
  for (let i = 0; i < 3; i++) {
    const y = -top - 10 + i * 5;
    buf.span(y, -14 + i * 2, -2 + i * 2, C.glassDark); buf.span(y + 1, -14 + i * 2, -2 + i * 2, C.glass);
  }
};

DRAW.warehouse = (buf, o) => {
  const H = eraHeight(o, 12, 1);
  const s = 0.875;
  const wall = o.era <= 1 ? WALL.brick : o.era === 3 ? WALL.concrete : o.era === 4 ? WALL.panels : WALL.steel;
  cuboid(buf, 0, 0, s, s, 1, H, wall, null, null);
  flatRoof(buf, 0, 0, s + 0.125, s + 0.125, 1, ROOF.concrete);
  // corrugation, a yellow stripe and a loading door on the shaded face
  const sR = rowSpan(s, s, 0);
  for (let x = sR[1] - 4; x > Math.ceil(8 * 0 - 0.5) + 2; x -= 3) buf.rect(x, -H + 2, x + 1, -1, C.steelDark);
  ribbon(buf, 0, 0, s, s, H - 3, H - 2, () => C.gold);
  buf.rect(2, -6, 7, -1, C.steelDark); buf.rect(3, -5, 6, -1, C.trunk);
};

DRAW.factory = (buf, o) => {
  const H = eraHeight(o, 16, 1);
  const s = 1.875;
  const wall = o.era <= 1 ? WALL.brick : o.era === 3 ? WALL.concrete : WALL.steel;
  // chimney behind the hall
  cuboid(buf, 12, -8, 0.25, 0.25, 1, H + 18, WALL.brick, C.brickShade, null);
  cuboid(buf, 0, 0, s, s, 1, H, wall, null, null);
  flatRoof(buf, 0, 0, s + 0.125, s + 0.125, 1, ROOF.concrete);
  // sawtooth roof: three teeth along a, glass on the vertical face of each
  const A0 = -8 * (s + s) + 1, tw = (16 * s) / 3;
  for (let i = 0; i < 3; i++) {
    const x0 = A0 + i * tw;
    poly(buf, 0, 0, [[x0, -H + 1 - 8 * s + 1], [x0 + tw, -H + 1 - 8 * s + 1 + tw / 2], [x0 + tw, -H + 1 + tw / 2], [x0, -H + 1]], C.rockLight);
    buf.rect(Math.round(x0 + tw) - 1, Math.round(-H + 1 - 8 * s + 1 + tw / 2), Math.round(x0 + tw) + 1, Math.round(-H + 1 + tw / 2) + 1, o.abandoned ? C.trunk : glass(o, 1));
  }
  windows(buf, 0, 0, s, s, 1, H, 3, 1, 2, 2, (i, j, f) => windowColour(o, i, j, f));
  if (o.powered && !o.abandoned) puffs(buf, 12, -H - 18, o, 3, SMOKE, 14);
};

DRAW.refinery = (buf, o) => {
  const s = 2.875;
  flatRoof(buf, 0, 0, s + 0.125, s + 0.125, 1, ROOF.concrete);
  const tank = o.era <= 1 ? [C.copper, C.copperDark, C.gold] : o.era === 3 ? [C.steel, C.steelDark, C.rockLight] : [C.wallWhite, C.wallWhiteShade, C.wallWhiteMid];
  // distillation column, pipes, then three tanks back to front
  cuboid(buf, 14, -10, 0.2, 0.2, 1, 34, WALL.steel, C.steelDark, null);
  cylinder(buf, -12, -6, 9, 1, 22, tank, C.wallWhiteShade);
  cylinder(buf, 10, -2, 7, 1, 16, tank, C.wallWhiteShade);
  cylinder(buf, -2, 10, 8, 1, 18, tank, C.wallWhiteShade);
  line(buf, -20, -3, 14, -3, C.steelDark); line(buf, -20, -2, 14, -2, C.steel);
  if (o.powered && !o.abandoned) puffs(buf, 14, -34, o, 2, STEAM, 12);
};

DRAW.coal = (buf, o) => {
  const s = 1.875;
  flatRoof(buf, 0, 0, s + 0.125, s + 0.125, 1, ROOF.concrete);
  // coal pile, the hall, then two cooling towers (stacked tapering drums)
  blob(buf, -14, 4, 4, C.windowDark, C.steelDark, null);
  cuboid(buf, 4, 0, 1.25, 1.25, 1, 14, WALL.steel, null, null);
  flatRoof(buf, 4, 0, 1.25, 1.25, 14, ROOF.tar);
  ribbon(buf, 4, 0, 1.25, 1.25, 10, 11, () => C.gold);
  for (const [x, y, r, hgt] of [[-10, -4, 8, 24], [6, 6, 6, 18]]) {
    cylinder(buf, x, y, r, 1, hgt * 0.4, [C.wallWhiteMid, C.wallWhiteShade, null], null);
    cylinder(buf, x, y, r - 1, hgt * 0.4, hgt * 0.75, [C.wallWhiteMid, C.wallWhiteShade, null], null);
    cylinder(buf, x, y, r - 2, hgt * 0.75, hgt, [C.wallWhiteMid, C.wallWhiteShade, null], C.rockDark);
    if (o.powered && !o.abandoned) puffs(buf, x, y - hgt - 2, o, 3, STEAM, 14);
  }
};

DRAW.wind = (buf, o) => {
  const H = 36;
  flatRoof(buf, 0, 0, 0.5, 0.5, 1, ROOF.concrete);
  cuboid(buf, 6, -2, 0.125, 0.125, 1, 5, WALL.steel, C.steelDark, null);
  // tapering mast: 4 px wide at the base, 2 px at the top
  for (let Y = -H; Y < -1; Y++) {
    const hw = Y > -H * 0.5 ? 2 : 1;
    buf.span(Y, -hw, hw, C.wallWhite);
    buf.span(Y, hw - 1, hw, C.wallWhiteShade);
  }
  buf.span(-H - 3, -3, 3, C.steel); buf.span(-H - 2, -3, 4, C.steelDark);
  const hx = 0, hy = -H - 3;
  const ang = (o.abandoned ? 0.3 : o.time * (o.powered ? 3 : 0.5)) + o.seed * 6.283;
  for (let k = 0; k < 3; k++) {
    const a = ang + (k * Math.PI * 2) / 3;
    const tx = Math.round(hx + Math.cos(a) * 10), ty = Math.round(hy + Math.sin(a) * 10);
    line(buf, hx, hy, tx, ty, C.wallWhite);
    if (k === 0) line(buf, hx, hy + 1, tx, ty + 1, C.wallWhiteShade);
  }
  buf.rect(hx - 1, hy - 1, hx + 1, hy + 1, C.steelDark);
};

DRAW.solar = (buf, o) => {
  flatRoof(buf, 0, 0, 1.875 + 0.125, 1.875 + 0.125, 1, [C.sandDark, C.sand]);
  const panel = o.abandoned ? C.windowDark : C.glassDark;
  for (let row = 0; row < 3; row++) {
    const y = -16 + row * 11;
    // tilted panel: a parallelogram rising toward the back, cell grid on top
    poly(buf, 0, 0, [[-22, y + 6], [6, y - 8], [22, y], [-6, y + 14]], panel);
    for (let i = 0; i < 4; i++) line(buf, -22 + i * 7, y + 6 - i * 3.5, -6 + i * 7, y + 14 - i * 3.5, C.steelDark);
    line(buf, -8, y - 1, 14, y + 10, C.steelDark);
    buf.span(y + 7, -14, -12, C.steelDark); buf.span(y + 1, 8, 10, C.steelDark);
  }
};

DRAW.watertower = (buf, o) => {
  const H = 22;
  flatRoof(buf, 0, 0, 0.75, 0.75, 1, ROOF.concrete);
  // legs and braces
  for (const [x, y] of [[-8, -2], [6, -4], [-2, 6]]) { buf.rect(x, y - H, x + 2, y + 1, C.steel); buf.rect(x + 1, y - H, x + 2, y + 1, C.steelDark); }
  line(buf, -8, -10, 6, -12, C.steelDark); line(buf, -8, -9, 7, -11, C.steel);
  line(buf, -7, -11, -1, 5, C.steelDark);
  // tank with a conical roof
  cylinder(buf, -1, -H - 2, 9, 0, 12, [C.steel, C.steelDark, C.rockLight], C.rockLight);
  ribbon(buf, 0, 0, 0, 0, 0, 0, () => null);
  for (let k = 0; k < 5; k++) buf.span(-H - 14 + k - 3, -1 - 8 + k * 2, -1 + 8 - k * 2, k < 2 ? C.roofRedDark : C.roofRed);
  line(buf, -1, -H - 18, -1, -H - 21, C.steelDark);
};

DRAW.fire = (buf, o) => {
  const s = 1.875;
  flatRoof(buf, 0, 0, s + 0.125, s + 0.125, 1, ROOF.concrete);
  cuboid(buf, 10, -8, 0.5, 0.5, 1, 36, WALL.red, ROOF.tar[0], ROOF.tar[1]); // hose tower
  cuboid(buf, 0, 0, s, s, 1, 18, WALL.red, null, null);
  flatRoof(buf, 0, 0, s, s, 18, ROOF.tar);
  ribbon(buf, 0, 0, s, s, 14, 16, () => C.wallWhite);
  // two garage doors on the lit face
  const sL = rowSpan(s, s, 0);
  for (const u of [sL[0] + 3, sL[0] + 13]) {
    buf.rect(u, -10, u + 8, -1, C.wallWhite);
    for (let y = -8; y < -1; y += 3) buf.rect(u + 1, y, u + 7, y + 1, C.wallWhiteShade);
  }
  windows(buf, 0, 0, s, s, 1, 18, 2, 1, 2, 2, (i, j, f) => windowColour(o, i, j, f));
  line(buf, 10, -37, 10, -42, C.steelDark);
  if (o.night && o.powered && !o.abandoned && o.phase % 2 === 0) buf.set(10, -43, C.windowLit);
};

DRAW.police = (buf, o) => {
  const s = 1.875;
  flatRoof(buf, 0, 0, s + 0.125, s + 0.125, 1, ROOF.concrete);
  cuboid(buf, 0, 0, s, s, 1, 18, WALL.white, null, null);
  flatRoof(buf, 0, 0, s, s, 18, ROOF.tar);
  ribbon(buf, 0, 0, s, s, 12, 14, () => C.roofBlue);
  windows(buf, 0, 0, s, s, 1, 18, 3, 1, 2, 2, (i, j, f) => windowColour(o, i, j, f));
  buf.rect(-1, -9, 3, -1, C.roofBlueDark);
  cuboid(buf, 6, -6, 0.375, 0.375, 18, 23, WALL.blue, C.roofBlueDark, null);
  if (o.night && o.powered && !o.abandoned) {
    buf.set(6, -24, o.phase % 2 ? C.windowLit : C.roofBlue);
    buf.set(6, -25, o.phase % 2 ? C.roofBlue : C.windowLit);
  }
};

DRAW.school = (buf, o) => {
  const s = 1.75;
  flatRoof(buf, 0, 0, s + 0.25, s + 0.25, 1, [C.sandDark, C.sand]);
  cuboid(buf, 0, 0, s, s, 1, 13, o.era >= 4 ? WALL.panels : WALL.plaster, null, null);
  pitchedRoof(buf, 0, 0, s, s, 13, 6, { slope: C.roofRed, back: C.roofRedDark, gable: C.wallCreamShade, ridge: C.roofRedDark });
  windows(buf, 0, 0, s, s, 1, 13, 4, 1, 2, 2, (i, j, f) => windowColour(o, i, j, f));
  // flag pole at the front corner, flag waving with the phase
  const sL = rowSpan(s, s, 0);
  const fx = sL[0] + 1, fy = -1;
  line(buf, fx, fy, fx, fy - 30, C.steelDark);
  const wave = Math.round(Math.sin(o.phase * 6.283) * 1);
  buf.rect(fx + 1, fy - 30, fx + 7, fy - 27, C.roofRed);
  buf.rect(fx + 1, fy - 27 + wave, fx + 5, fy - 25 + wave, C.roofRed);
};

DRAW.hospital = (buf, o) => {
  const s = 2.875;
  const H = 30;
  flatRoof(buf, 0, 0, s + 0.125, s + 0.125, 1, ROOF.concrete);
  cuboid(buf, 0, 0, s, s, 1, H, WALL.white, null, null);
  flatRoof(buf, 0, 0, s, s, H, ROOF.white);
  windows(buf, 0, 0, s, s, 1, H, 6, 4, 2, 2, (i, j, f) => windowColour(o, i, j, f));
  // red cross on the shaded face and a helipad on the roof
  const sR = rowSpan(s, s, 0), xc = Math.ceil(8 * 0 - 0.5);
  const cx = xc + 12;
  buf.rect(cx, -24, cx + 2, -12, C.roofRed); buf.rect(cx - 5, -20, cx + 7, -17, C.roofRed);
  ellipse(buf, 10, -H - 6, 8, C.pavementDark); ellipse(buf, 10, -H - 6, 6, C.pavement);
  buf.rect(8, -H - 8, 9, -H - 4, C.roofRed); buf.rect(11, -H - 8, 12, -H - 4, C.roofRed); buf.rect(9, -H - 7, 11, -H - 6, C.roofRed);
  // entrance canopy
  const sL = rowSpan(s, s, 0);
  buf.rect(sL[0] + 8, -7, sL[0] + 18, -1, glass(o, 0));
  buf.span(-8, sL[0] + 6, sL[0] + 20, C.roofBlue); buf.span(-7, sL[0] + 7, sL[0] + 21, C.roofBlueDark);
};

DRAW.park = (buf, o) => {
  o.noOutline = true;
  const s = 2;
  // lawn, a path from the front corner, a pond and trees
  for (let r = -16; r < 16; r++) { const sp = rowSpan(s, s, r); buf.span(r, sp[0], sp[1], (r + 16) % 4 < 2 ? C.grass : C.grassAlt); }
  for (let k = 0; k < 6; k++) { buf.span(2 + k, -10 + 2 * k, -4 + 2 * k, C.sand); }
  ellipse(buf, 10, -6, 7, C.water); ellipse(buf, 10, -6, 5, C.waterDark); buf.span(-8, 7, 10, C.wave);
  const spots = [[-14, -4], [2, -12], [-4, 6], [14, 2], [-12, -12]];
  spots.forEach(([x, y], i) => tree(buf, x, y, 4, o, i % 2));
  buf.rect(-2, 3, 2, 4, C.trunk);
};

DRAW.plaza = (buf, o) => {
  o.noOutline = true;
  flatRoof(buf, 0, 0, 0.875, 0.875, 1, [C.pavementDark, C.pavement]);
  // fountain: pool, pillar, a jet that changes with the phase
  ellipse(buf, 0, -1, 7, C.rockDark); ellipse(buf, 0, -1, 6, C.water); buf.span(-3, -3, 3, C.wave);
  buf.rect(-1, -8, 1, -2, C.wallWhiteShade); buf.rect(0, -8, 1, -2, C.wallWhiteMid);
  if (!o.abandoned) {
    const jet = 3 + (o.phase * 3 | 0) % 2;
    buf.rect(0, -8 - jet, 1, -8, C.wave);
    buf.set(-2, -8 - jet + 1, C.glass); buf.set(2, -8 - jet + 1, C.glass);
  }
  tree(buf, -10, -3, 3, o, 0); tree(buf, 9, 6, 3, o, 1);
};

DRAW.tree = (buf, o) => {
  o.noOutline = true;
  tree(buf, 0, 3, 7, o, o.variant % 2 === 1);
};

// --- landmarks -------------------------------------------------------------

// Salesforce Tower: a 3x3 glass column tapering in steps to a rounded crown.
DRAW.salesforce = (buf, o) => {
  flatRoof(buf, 0, 0, 2.875 + 0.125, 2.875 + 0.125, 1, ROOF.concrete);
  const tiers = [[2.875, 0, 30], [2.5, 30, 58], [2.125, 58, 82], [1.75, 82, 102], [1.375, 102, 116], [1, 116, 124]];
  for (const [s, z0, z1] of tiers) {
    cuboid(buf, 0, 0, s, s, z0 + 1, z1 + 1, WALL.glass, null, null);
    // mullions and lit cells
    for (let Y = -z1 - 1; Y < -z0 - 1; Y++) {
      const sp = faceSpan(s, s, z0 + 1, z1 + 1, Y);
      if (!sp) continue;
      for (let f = 0; f < 2; f++) {
        const x0 = sp[f ? 1 : 0], x1 = sp[f ? 2 : 1];
        for (let x = x0 + 1; x < x1 - 1; x++) {
          if ((x - x0) % 3 === 0 || (Y + z1) % 3 === 0) { buf.set(x, Y, C.glassDark); continue; }
          if (o.abandoned) { if ((x & 1) === 0) buf.set(x, Y, C.trunk); }
          else if (o.night) buf.set(x, Y, lit(o, x, Y, f) ? C.windowLit : C.windowDark);
        }
      }
    }
    flatRoof(buf, 0, 0, s, s, z1 + 1, [C.wallWhiteMid, o.night && o.powered && !o.abandoned ? C.windowLit : C.wallWhite]);
  }
  dome(buf, 0, 0, 8, 6, 125, C.glass, C.glassDim);
  line(buf, 0, -131, 0, -134, C.steelDark);
};

// Transamerica Pyramid: a white tapering spire with two wings.
DRAW.transamerica = (buf, o) => {
  flatRoof(buf, 0, 0, 1.875 + 0.125, 1.875 + 0.125, 1, ROOF.concrete);
  const tiers = [[1.875, 1, 26], [1.625, 26, 48], [1.25, 48, 68], [0.875, 68, 86], [0.5, 86, 100], [0.25, 100, 106]];
  for (const [s, z0, z1] of tiers) {
    cuboid(buf, 0, 0, s, s, z0, z1, WALL.white, null, null);
    const sL = rowSpan(s, s, 0), sR = rowSpan(s, s, 0), xc = 0;
    // vertical window bands at a third and two thirds of each face
    for (const [a, b, f] of [[sL[0], xc, 0], [xc, sR[1], 1]]) {
      for (const k of [1, 2]) {
        const x = Math.round(a + ((b - a) * k) / 3) - 1;
        for (let Y = -z1 + 1; Y < -z0; Y++) {
          const sp = faceSpan(s, s, z0, z1, Y);
          if (!sp || x < sp[f ? 1 : 0] + 1 || x + 1 > sp[f ? 2 : 1] - 1) continue;
          buf.span(Y, x, x + 2, o.abandoned ? C.trunk : (o.night ? (lit(o, k, Y, f) ? C.windowLit : C.windowDark) : C.windowDark));
        }
      }
    }
  }
  // wings: thin white fins rising from the base on both sides
  poly(buf, 0, 0, [[-8 * 3.75 - 1, 1], [-8 * 3.75 - 1, -12], [-8 * 3.75 + 4, -8], [-8 * 3.75 + 4, 1]], C.wallWhiteShade);
  poly(buf, 0, 0, [[8 * 3.75 + 1, 1], [8 * 3.75 + 1, -12], [8 * 3.75 - 4, -8], [8 * 3.75 - 4, 1]], C.wallWhiteMid);
  line(buf, 0, -107, 0, -118, C.steelDark);
};

// Ferry Building: a long low cream hall with an arcade and the clock tower.
DRAW.ferry = (buf, o) => {
  const w = 2.875, h = 0.875;
  flatRoof(buf, 0, 0, 3, 1, 1, ROOF.concrete);
  cuboid(buf, 0, 0, w, h, 1, 18, WALL.plaster, null, null);
  flatRoof(buf, 0, 0, w, h, 18, ROOF.copper);
  // arcade of tall arched windows along the long (lit) face
  windows(buf, 0, 0, w, h, 1, 18, 9, 1, 2, 5, (i, j, f) => windowColour(o, i, j, f));
  ribbon(buf, 0, 0, w, h, 16, 17, () => C.wallWhite);
  // clock tower from the middle of the hall
  cuboid(buf, 0, 0, 0.5, 0.5, 18, 50, WALL.white, null, null);
  windows(buf, 0, 0, 0.5, 0.5, 20, 44, 1, 3, 1, 3, (i, j, f) => windowColour(o, i, j, f));
  cuboid(buf, 0, 0, 0.625, 0.625, 50, 54, WALL.white, C.wallWhiteMid, C.wallWhite);
  // clock face on the lit face, copper cap
  const sL = rowSpan(0.5, 0.5, 0);
  buf.rect(sL[0] + 1, -48, sL[0] + 4, -45, C.wallWhite); buf.set(sL[0] + 2, -47, C.windowDark); buf.set(sL[0] + 3, -47, C.windowDark);
  for (let k = 0; k < 5; k++) buf.span(-55 - k, -5 + k, 5 - k, k < 2 ? C.copper : C.copperDark);
  line(buf, 0, -60, 0, -64, C.steelDark);
};

// Coit Tower: a fluted concrete cylinder on a green hill.
DRAW.coit = (buf, o) => {
  o.noOutline = true;
  // the hill: three stepped green tiers with bushes
  for (let Y = -6; Y < 6; Y++) buf.span(Y, -12 + Math.abs(Y), 12 - Math.abs(Y), Y < 0 ? C.grassLight : C.grass);
  for (let Y = -5; Y < 5; Y++) buf.span(Y - 3, -9 + Math.abs(Y), 9 - Math.abs(Y), C.grass);
  for (let Y = -4; Y < 4; Y++) buf.span(Y - 6, -6 + Math.abs(Y), 6 - Math.abs(Y), Y < 0 ? C.grassLight : C.grass);
  tree(buf, -10, -2, 3, o, 0); tree(buf, 9, 0, 3, o, 1);
  // base, fluted shaft, observation deck and cap
  cylinder(buf, 0, -8, 8, 0, 3, [C.wallCreamShade, C.wallCreamShade, null], C.wallCreamMid);
  cylinder(buf, 0, -8, 6, 3, 44, [C.wallWhite, C.wallWhiteShade, null], null);
  for (let x = -4; x <= 4; x += 2) buf.rect(x, -46, x + 1, -11, C.wallWhiteMid);
  cylinder(buf, 0, -8, 7, 44, 47, [C.wallWhite, C.wallWhiteShade, null], C.wallWhiteMid);
  cylinder(buf, 0, -8, 5, 47, 50, [C.wallWhite, C.wallWhiteShade, null], C.wallWhite);
  for (const x of [-4, 1]) buf.rect(x, -38, x + 2, -33, o.abandoned ? C.trunk : o.night ? (o.powered ? C.windowLit : C.windowDark) : C.glassDark);
  line(buf, 0, -51, 0, -55, C.steelDark);
};

// Gable roof whose ridge runs along the b axis (down-left), so the viewer
// sees a gable triangle on the lit SW face and a slope on the SE side.
// Ridge ends sit above the midpoints of the SW and NE faces.
export function gableRoofB(buf, ox, oy, w, h, z, rise, col) {
  const A = [-8 * (w + h), 4 * (h - w) - z + 1]; // eave, left corner
  const B = [8 * (w - h), 4 * (w + h) - z + 1]; // eave, bottom corner
  const P0 = [8 * (h - w), -4 * (w + h) - z + 1]; // eave, top corner
  const P1 = [8 * (w + h), 4 * (w - h) - z + 1]; // eave, right corner
  const R0 = [8 * h, -4 * h - z - rise + 1]; // ridge end above the NE face
  const R1 = [-8 * h, 4 * h - z - rise + 1]; // ridge end above the SW face
  poly(buf, ox, oy, [A, P0, R0, R1], col.back); // NW slope
  poly(buf, ox, oy, [B, R1, R0, P1], col.slope); // SE slope
  poly(buf, ox, oy, [A, R1, B], col.gable); // gable on the SW face
  line(buf, ox + R1[0], oy + R1[1], ox + R0[0], oy + R0[1], col.ridge);
  line(buf, ox + R1[0] + 1, oy + R1[1], ox + R0[0] + 1, oy + R0[1], col.ridge);
}

// Painted Ladies: six narrow pastel Victorian houses in a row along the a
// axis (the street runs down-right); each shows a gable to the street.
DRAW.paintedladies = (buf, o) => {
  const cols = [C.wallCream, C.gold, C.copper, C.roofBlue, C.wallWhite, C.brick];
  const shade = [C.wallCreamShade, C.goldDark, C.copperDark, C.roofBlueDark, C.wallWhiteShade, C.brickDark];
  const roofs = [C.roofRed, C.roofBlue, C.roofRedDark, C.roofRed, C.roofBlue, C.roofRedDark];
  flatRoof(buf, 0, 0, 2, 1, 1, [C.grassAlt, C.grass]);
  // A terrace of six pastel bays along the a axis (the street side), half a
  // tile deep, each bay with its own gable to the street.
  const bw = 1 / 3, bh = 0.5, H = 14;
  for (let i = 0; i < 6; i++) {
    const ox = 16 * (i - 2.5) * bw, oy = 8 * (i - 2.5) * bw;
    cuboid(buf, ox, oy, bw, bh, 1, H, [cols[i], shade[i]], null, null);
    ribbonAt(buf, ox, oy, bw, bh, H - 1, H, () => C.wallWhite); // eaves board
    gableRoofB(buf, ox, oy, bw, bh, H, 5, { slope: roofs[i] === C.roofBlue ? C.roofBlueDark : C.roofRedDark, back: roofs[i] === C.roofBlue ? C.roofBlueDark : C.roofRedDark, gable: roofs[i], ridge: C.wallWhite });
    // door and a window on the gable (SW) face
    const x0 = Math.round(ox - 8 * (bw + bh));
    buf.rect(x0 + 1, -4, x0 + 2, 0, C.trunk);
    buf.rect(x0 + 3, -10, x0 + 4, -7, glass(o, 0));
    if (o.night && o.powered && !o.abandoned && lit(o, i, 1, 0)) buf.rect(x0 + 1, -H + 3, x0 + 2, -H + 5, C.windowLit);
  }
  blob(buf, 20, 10, 3, C.foliage, C.forestLight, C.foliageDark); // a garden bush in front
};

// Palace of Fine Arts: a rotunda with columns and a dome, colonnades and the lagoon.
DRAW.palace = (buf, o) => {
  o.noOutline = true;
  // lagoon in front (toward the viewer), sand rim
  ellipse(buf, -10, 14, 14, C.sandDark); ellipse(buf, -10, 14, 12, C.water); buf.span(6, -18, -6, C.wave);
  ellipse(buf, 16, 10, 6, C.sandDark); ellipse(buf, 16, 10, 5, C.water);
  flatRoof(buf, 0, -4, 1.125, 1.125, 1, [C.sandDark, C.sand]);
  // colonnades left and right of the rotunda
  for (const sx of [-1, 1]) {
    cuboid(buf, sx * 22, -2, 0.5, 0.25, 1, 10, WALL.plaster, ROOF.copper[0], ROOF.copper[1]);
    for (let k = -2; k <= 2; k++) buf.rect(sx * 22 + k * 4 - 6, -9, sx * 22 + k * 4 - 5, -1, C.wallWhite);
  }
  // rotunda: base, columns, drum, dome, lantern
  cylinder(buf, 0, -4, 10, 1, 4, [C.gold, C.goldDark, null], C.gold);
  cylinder(buf, 0, -4, 8, 4, 12, [C.goldDark, C.brickShade, null], null);
  for (let k = -8; k <= 8; k += 3) buf.rect(k, -16, k + 1, -7, C.wallWhite);
  cylinder(buf, 0, -4, 7, 12, 24, [C.wallCream, C.wallCreamShade, null], C.wallCreamMid);
  for (const x of [-3, 1]) buf.rect(x, -22, x + 2, -16, o.abandoned ? C.trunk : o.night ? (o.powered ? C.windowLit : C.windowDark) : C.glassDark);
  dome(buf, 0, -4, 8, 10, 24, C.copper, C.copperDark);
  cylinder(buf, 0, -4, 2, 34, 38, [C.gold, C.goldDark, null], C.gold);
  line(buf, 0, -42, 0, -45, C.steelDark);
};

// ---------------------------------------------------------------------------
// Sprite assembly and cache
// ---------------------------------------------------------------------------

// Painters that move: phases per cycle (the cache holds one sprite per phase).
const ANIMATED = { wind: 1, factory: 8, coal: 8, refinery: 8, plaza: 6, police: 2, fire: 2, office: 2, school: 6 };
// Room above the footprint centre for the tallest part of each sprite.
const RISE = {
  house: 32, shop: 30, apartment: 56, office: 66, tower: 84, mall: 50, warehouse: 24, factory: 60, refinery: 52,
  coal: 52, wind: 60, solar: 24, watertower: 50, fire: 50, police: 46, school: 44, hospital: 48, park: 24, plaza: 22, tree: 24,
  salesforce: 142, transamerica: 126, ferry: 72, coit: 70, paintedladies: 36, palace: 52,
};

const TYPE_SALT = {};
Object.keys(BUILDINGS).forEach((k, i) => { TYPE_SALT[k] = i + 1; });

// Is the "detailed shadows" setting on? geometry.js keeps the flag private;
// groundShadow() draws only when it is on, so ask it with a probe context.
const PROBE = { fillStyle: null, drew: false, beginPath() { this.drew = true; }, moveTo() {}, lineTo() {}, closePath() {}, fill() {} };
function detailOn() {
  PROBE.drew = false;
  groundShadow(PROBE, 0, 0, 1, 1);
  return PROBE.drew;
}

// Normalised sprite options from a building record and draw opts.
function spriteOpts(b, opts, type, spec) {
  const w = Math.max(0.5, Number(b.w) || spec.w || 1);
  const h = Math.max(0.5, Number(b.h) || spec.h || 1);
  const powered = opts.powered !== undefined ? opts.powered !== false : b.powered !== false;
  const abandoned = opts.abandoned !== undefined ? opts.abandoned !== false : b.abandoned === true;
  const night = typeof opts.night === 'number' ? opts.night > 0.4 : false;
  const time = typeof opts.time === 'number' && opts.time > 0 ? opts.time : 0;
  const era = Math.max(0, Math.min(5, Number.isFinite(b.era) ? b.era | 0 : 0));
  const density = Math.max(1, Math.min(3, b.density || spec.density || 1));
  const key0 = Math.imul(((b.x | 0) + 1) | 0, 911) ^ Math.imul(((b.y | 0) + 1) | 0, 373) ^ Math.imul(TYPE_SALT[type] || 0, 83492791);
  const variant = Math.floor(hash01(key0) * 4);
  const o = {
    type, w, h, era, density, night, powered, abandoned,
    glow: !!opts.glow, // only the lit windows (drawn again above the night shade)
    hovered: !!opts.hovered,
    time, variant, seed: hash01(key0 + 7), salt: TYPE_SALT[type] || 0,
    detail: detailOn(),
    phase: 0,
  };
  o.dim = abandoned || (spec.power < 0 && !powered);
  const n = ANIMATED[type] || 0;
  o.phase = n ? Math.floor((time * (type === 'wind' ? 1 : 0.4) + variant * 0.37) * n) % n : 0;
  o.phase01 = n ? ((time * (type === 'wind' ? 1 : 0.4) + variant * 0.37) % 1) : 0;
  return o;
}

function spriteKey(o) {
  return [o.type, o.w, o.h, o.era, o.density, o.night ? 1 : 0, o.powered ? 1 : 0, o.abandoned ? 1 : 0,
    o.hovered ? 1 : 0, o.variant, o.phase, o.detail ? 1 : 0, o.glow ? 1 : 0].join('|');
}

// Paint one building sprite: { buf, ax, ay } with (ax, ay) = footprint centre.
export function renderBuildingPixels(b, opts = {}) {
  const type = b && BUILDINGS[b.type] ? b.type : 'house';
  const spec = BUILDINGS[type] || BUILDINGS.house;
  const o = spriteOpts(b || {}, opts, type, spec);
  const rise = RISE[type] || 40;
  const W = Math.ceil(16 * (o.w + o.h)) + 12, H = Math.ceil(8 * (o.w + o.h)) + rise + 12;
  const ax = W / 2, ay = H - Math.ceil(4 * (o.w + o.h)) - 5;
  const buf = new PixBuf(W, H, ax, ay);
  // The glow layer keeps only the lit window colour; everything else is
  // transparent so the night shade underneath stays visible.
  buf.map = o.glow ? (c) => (c === C.windowLit ? c : 'rgba(0,0,0,0)') : o.dim ? dimColour : null;
  // ground shadow (translucent), then the body, its outline and details
  if (o.detail && type !== 'tree' && type !== 'park') shadow(buf, 0, 0, o.w - 0.25, o.h - 0.25, type === 'wind' || type === 'watertower' ? 1 : 2);
  DRAW[type](buf, { ...o, phase: o.phase01 });
  if (!o.noOutline) buf.outline(C.outline);
  if (o.hovered) footprintRing(buf, 0, 0, o.w, o.h, C.windowLit);
  return { buf, ax, ay };
}

// The buffer's colours on the pixel grid (tests): runs of whole art px.
export function spriteRuns(sprite) {
  return sprite.buf.runs().map(([x, y, len, css]) => [x - sprite.ax, y - sprite.ay, len, css]);
}

// Sprite cache: browser canvases keyed by spriteKey; tests may install a
// canvas factory with setSprites(true, factory) to exercise the cached path.
let sprites = typeof document !== 'undefined' && typeof document.createElement === 'function' ? new Map() : null;
let makeCanvas = () => document.createElement('canvas');
let paintCount = 0;

export function setSprites(on, factory) {
  if (!on) { sprites = null; return; }
  sprites = new Map();
  makeCanvas = factory || (() => document.createElement('canvas'));
}
export function spriteCount() { return sprites ? sprites.size : 0; }
export function resetSprites() { if (sprites) sprites.clear(); }
// Sprites painted so far (checks that the cache is reused).
export function paintedSprites() { return paintCount; }

function spriteFor(key, paint) {
  let cv = sprites.get(key);
  if (!cv) {
    const { buf } = paint();
    cv = makeCanvas();
    cv.width = buf.w; cv.height = buf.h;
    const c = cv.getContext('2d');
    if (typeof ImageData === 'function') c.putImageData(new ImageData(new Uint8ClampedArray(buf.d.buffer), buf.w, buf.h), 0, 0);
    else c.putImageData({ data: new Uint8ClampedArray(buf.d.buffer), width: buf.w, height: buf.h }, 0, 0);
    if (sprites.size > 800) sprites.clear(); // bounded memory
    sprites.set(key, cv);
    paintCount++;
  }
  return cv;
}

// The lit windows of a building alone, to be drawn after the night shade so
// the lights stay bright at night. Same arguments as drawBuilding; draws
// nothing unless opts.night is set and the building is powered and occupied.
export function drawBuildingGlow(ctx, sx, sy, b, opts = {}) {
  if (!b || !(opts.night > 0.4) || opts.powered === false || opts.abandoned === true) return;
  drawBuilding(ctx, sx, sy, b, { ...opts, glow: true });
}

// Draw a building. (sx, sy) = centre of its footprint in world units (the
// scene applies the half-scale transform); opts = { time, powered, night,
// abandoned, hovered, zone, zoom }. See draw.js.
export function drawBuilding(ctx, sx, sy, b, opts = {}) {
  if (!b) return;
  const type = BUILDINGS[b.type] ? b.type : 'house';
  const spec = BUILDINGS[type] || BUILDINGS.house;
  const o = spriteOpts(b, opts, type, spec);
  const rise = RISE[type] || 40;
  const W = Math.ceil(16 * (o.w + o.h)) + 12, H = Math.ceil(8 * (o.w + o.h)) + rise + 12;
  const ax = W / 2, ay = H - Math.ceil(4 * (o.w + o.h)) - 5;
  // Whole art pixels only (1 art px = 2 world units).
  const cx = Math.round(sx / 2) * 2, cy = Math.round(sy / 2) * 2;
  ctx.save();
  if (o.hovered) { /* the ring is baked into the sprite */ }
  const x0 = cx - 2 * ax, y0 = cy - 2 * ay;
  if (sprites) {
    const key = spriteKey(o);
    const cv = spriteFor(key, () => renderBuildingPixels(b, opts));
    ctx.drawImage(cv, x0, y0, 2 * W, 2 * H);
  } else {
    const sprite = renderBuildingPixels(b, opts);
    for (const [x, y, len, css] of sprite.buf.runs()) {
      ctx.fillStyle = css;
      ctx.fillRect(x0 + 2 * x, y0 + 2 * y, 2 * len, 2);
    }
  }
  ctx.restore();
}
