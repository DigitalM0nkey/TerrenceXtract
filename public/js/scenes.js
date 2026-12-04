// TerrenceXtract scene library.
//
// A scene describes WHERE every pixel wants to be at a moment in time.
// The engine morphs and swirls pixels from one scene to the next.
//
// Each scene has:
//   describe : one line explaining what it looks like (shown in docs/SCENES.md)
//   params   : default values that a song.json entry can override
//   fill(o, n, ctx) : writes, for every particle i in 0..n-1,
//       o.x[i], o.y[i]  position. y goes from -1 (bottom) to 1 (top),
//                       x from -ctx.A (left) to ctx.A (right).
//       o.c[i]          colour, 0..1 along the song's palette (0 = first colour)
//       o.b[i]          brightness, about 0..1.2
//       o.s[i]          size, about 0.5..2 (1 = normal pixel)
//
//   ctx.t   song time in seconds        ctx.lt  seconds since this scene started
//   ctx.A   width / height of screen    ctx.p   params (defaults merged with song.json entry)
//   ctx.r   five arrays of fixed random numbers 0..1 per particle: r[0][i] .. r[4][i]
//   ctx.audio {energy, bass, treble}  smooth 0..1 loudness curves at this moment
//             (beat and accent also exist but are sharp spikes; avoid them, they look jittery)
//   ctx.intensity  the entry's intensity (1 normal, 1.3-1.6 for choruses)
//
// RULE: fill() must only depend on its inputs (no Math.random, no Date, no
// variables that change between frames). That keeps scrubbing and video
// rendering exact.

const TAU = Math.PI * 2;
const { sin, cos, sqrt, abs, floor, pow, min, max, PI } = Math;
const fract = (v) => v - floor(v);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, v) => { const x = clamp01((v - a) / (b - a)); return x * x * (3 - 2 * x); };
const hash = (n) => fract(sin(n * 127.1 + 311.7) * 43758.5453);

// ---------- text sampling (used by the "text" scene) ----------
const textCache = new Map();
function sampleText(str) {
  if (textCache.has(str)) return textCache.get(str);
  const cw = 1400, ch = 320;
  const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(cw, ch) : Object.assign(document.createElement('canvas'), { width: cw, height: ch });
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#000'; g.fillRect(0, 0, cw, ch);
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  let size = 220;
  g.font = `800 ${size}px "Syne", "Arial Black", Arial, sans-serif`;
  const w = g.measureText(str).width;
  if (w > cw * 0.95) { size = floor(size * (cw * 0.95) / w); g.font = `800 ${size}px "Syne", "Arial Black", Arial, sans-serif`; }
  g.fillText(str, cw / 2, ch / 2);
  const img = g.getImageData(0, 0, cw, ch).data;
  const pts = [];
  for (let y = 0; y < ch; y += 2) for (let x = 0; x < cw; x += 2) {
    if (img[(y * cw + x) * 4] > 128) pts.push((x - cw / 2) / ch, -(y - ch / 2) / ch);
  }
  if (!pts.length) pts.push(0, 0);
  // width of the text in the same units, for fitting
  let wmax = 0;
  for (let i = 0; i < pts.length; i += 2) wmax = max(wmax, abs(pts[i]));
  const res = { pts: new Float32Array(pts), count: pts.length / 2, half: wmax };
  textCache.set(str, res);
  return res;
}

// ---------- cartoon kit (used by gas, face, point, dog, chair, couch, shoe) ----------
// A cartoon is a list of simple parts. Each part is one of:
//   { k: 'circ', x, y, rx, ry, c }               ellipse centred on x,y (ry defaults to rx)
//   { k: 'rect', x, y, w, h, c }                 box centred on x,y
//   { k: 'line', x1, y1, x2, y2, w, c }          thick line from (x1,y1) to (x2,y2)
//   { k: 'arc',  x, y, rx, ry, a0, a1, w, c }    piece of an ellipse outline, angles in radians
//   { k: 'tri',  x1, y1, x2, y2, x3, y3, c }     filled triangle (roofs, spires, mountains, sails)
// circ also takes half: true to keep only its top half (a dome or a hill standing on the ground).
// Optional on every part: b (brightness, default 1), fill (0..1 share of its pixels spread
// inside instead of on the outline, default 0.45), rot (turn, radians), wt (how many pixels it
// gets compared with the others; default from its size).
// place(parts, {x, y, s, rot, fx}) moves/scales/turns/mirrors (fx: -1) a whole group.
// drawParts(o, n, r, parts, i0) puts pixels i0 .. i0+n-1 (i0 defaults to 0) on the parts. Parts should keep the same sizes over
// time (move or turn them freely) so pixels do not jump between parts.
function place(parts, g) {
  const s = g.s ?? 1, R = g.rot ?? 0, fx = g.fx ?? 1, gx = g.x ?? 0, gy = g.y ?? 0;
  const cr = cos(R), sr = sin(R);
  const pt = (x, y) => { x *= fx * s; y *= s; return [gx + x * cr - y * sr, gy + x * sr + y * cr]; };
  return parts.map((q) => {
    const p = { ...q };
    if (q.k === 'line') {
      [p.x1, p.y1] = pt(q.x1, q.y1); [p.x2, p.y2] = pt(q.x2, q.y2); p.w = q.w * s;
    } else if (q.k === 'tri') {
      [p.x1, p.y1] = pt(q.x1, q.y1); [p.x2, p.y2] = pt(q.x2, q.y2); [p.x3, p.y3] = pt(q.x3, q.y3);
    } else {
      [p.x, p.y] = pt(q.x, q.y);
      p.rot = R + fx * (q.rot || 0); p.fx = fx * (q.fx || 1);
      for (const key of ['rx', 'ry', 'w', 'h']) if (q[key] !== undefined) p[key] = q[key] * s;
    }
    if (q.wt !== undefined) p.wt = q.wt * s;
    return p;
  });
}

function partWeight(q) {
  if (q.wt !== undefined) return q.wt;
  if (q.k === 'circ') { const ry = q.ry ?? q.rx; return PI * (q.rx + ry) + 2.5 * PI * q.rx * ry; }
  if (q.k === 'rect') return 2 * (q.w + q.h) + 2.5 * q.w * q.h;
  if (q.k === 'line') return Math.hypot(q.x2 - q.x1, q.y2 - q.y1) * (1 + q.w * 6);
  if (q.k === 'tri') {
    const area = abs((q.x2 - q.x1) * (q.y3 - q.y1) - (q.x3 - q.x1) * (q.y2 - q.y1)) / 2;
    return Math.hypot(q.x2 - q.x1, q.y2 - q.y1) + Math.hypot(q.x3 - q.x2, q.y3 - q.y2) + Math.hypot(q.x1 - q.x3, q.y1 - q.y3) + 2.5 * area;
  }
  if (q.k === 'circ' && q.half) { const ry = q.ry ?? q.rx; return (PI * (q.rx + ry) + 2.5 * PI * q.rx * ry) / 2; }
  const ry = q.ry ?? q.rx;
  return abs(q.a1 - q.a0) * (q.rx + ry) * 0.5 * (1 + q.w * 6);
}

function drawParts(o, n, r, parts, i0 = 0) {
  const [r0, r1, r2, r3, r4] = r;
  const m = parts.length;
  const cum = new Float32Array(m);
  let tot = 0;
  for (let j = 0; j < m; j++) { tot += partWeight(parts[j]); cum[j] = tot; }
  for (let i = i0; i < i0 + n; i++) {
    const v = r0[i] * tot;
    let lo = 0, hi = m - 1; // first part whose running total reaches v
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < v) lo = mid + 1; else hi = mid; }
    const j = lo;
    const q = parts[j];
    const fill = q.fill ?? 0.45;
    const edge = r2[i] >= fill;
    const B = q.b ?? 1;
    let lx, ly, b, x, y;
    if (q.k === 'line') {
      const u = r1[i], w = (r3[i] - 0.5) * q.w;
      const dx = q.x2 - q.x1, dy = q.y2 - q.y1, L = Math.hypot(dx, dy) || 1;
      x = q.x1 + dx * u - (dy / L) * w; y = q.y1 + dy * u + (dx / L) * w;
      b = B * (0.75 + 0.25 * r4[i]);
    } else if (q.k === 'tri') {
      if (edge) {
        const e = r1[i] * 3, k = floor(e), u = e - k;
        const ax = k === 0 ? q.x1 : k === 1 ? q.x2 : q.x3, ay = k === 0 ? q.y1 : k === 1 ? q.y2 : q.y3;
        const bx = k === 0 ? q.x2 : k === 1 ? q.x3 : q.x1, by = k === 0 ? q.y2 : k === 1 ? q.y3 : q.y1;
        x = ax + (bx - ax) * u + (r3[i] - 0.5) * 0.008; y = ay + (by - ay) * u + (r4[i] - 0.5) * 0.008;
        b = B;
      } else {
        let u = r1[i], w = r3[i];
        if (u + w > 1) { u = 1 - u; w = 1 - w; }
        x = q.x1 + (q.x2 - q.x1) * u + (q.x3 - q.x1) * w; y = q.y1 + (q.y2 - q.y1) * u + (q.y3 - q.y1) * w;
        b = B * 0.3;
      }
    } else {
      if (q.k === 'circ') {
        const ry = q.ry ?? q.rx, th = r1[i] * (q.half ? PI : TAU);
        const rho = edge ? 1 + (r3[i] - 0.5) * 0.04 : sqrt(r3[i]);
        lx = q.rx * rho * cos(th); ly = ry * rho * sin(th);
        b = edge ? B : B * (0.18 + 0.3 * rho);
      } else if (q.k === 'rect') {
        if (edge) {
          const per = 2 * (q.w + q.h);
          let d = r1[i] * per;
          if (d < q.w) { lx = d - q.w / 2; ly = q.h / 2; }
          else if ((d -= q.w) < q.h) { lx = q.w / 2; ly = q.h / 2 - d; }
          else if ((d -= q.h) < q.w) { lx = q.w / 2 - d; ly = -q.h / 2; }
          else { d -= q.w; lx = -q.w / 2; ly = -q.h / 2 + d; }
          lx += (r3[i] - 0.5) * 0.008; ly += (r4[i] - 0.5) * 0.008;
          b = B;
        } else {
          lx = (r1[i] - 0.5) * q.w; ly = (r3[i] - 0.5) * q.h;
          b = B * 0.3;
        }
      } else { // arc
        const ry = q.ry ?? q.rx, a = q.a0 + (q.a1 - q.a0) * r1[i];
        const w = (r3[i] - 0.5) * q.w;
        lx = (q.rx + w) * cos(a); ly = (ry + w) * sin(a);
        b = B * (0.75 + 0.25 * r4[i]);
      }
      lx *= q.fx || 1;
      const R = q.rot || 0, cr = cos(R), sr = sin(R);
      x = q.x + lx * cr - ly * sr; y = q.y + lx * sr + ly * cr;
    }
    o.x[i] = x; o.y[i] = y; o.b[i] = b; o.c[i] = q.c; o.s[i] = 0.6 + 0.7 * r4[i];
  }
}

// A little green gas cloud made of parts, for blaming things ("gas": true on dog/chair/couch/shoe).
function gasPuff(x, y, s, lt, c = 0.83) {
  const parts = [];
  for (let j = 0; j < 5; j++) {
    const a = j * 1.3 + 0.4;
    const wob = 0.15 * sin(lt * 2.2 + j * 1.7);
    parts.push({ k: 'circ', x: x + cos(a) * 0.07 * s, y: y + sin(a) * 0.05 * s, rx: (0.07 + 0.015 * (j % 2)) * s * (1 + wob), c, b: 0.9, fill: 0.6, wt: 0.5 * s });
  }
  for (let j = 0; j < 3; j++) {
    const xx = x + (j - 1) * 0.07 * s;
    const ph = lt * 4 + j * 2;
    parts.push({ k: 'arc', x: xx + 0.015 * s * sin(ph), y: y + 0.2 * s, rx: 0.02 * s, ry: 0.06 * s, a0: -PI / 2, a1: PI / 2, w: 0.012 * s, c: c - 0.05, b: 0.8, rot: 0.3 * sin(ph), wt: 0.12 * s });
  }
  return parts;
}

// The parts of a cartoon face (used by the face and point scenes). p: eyes, mouth, nose, halo, sweat.
function faceParts(p, lt) {
  const parts = [{ k: 'circ', x: 0, y: 0, rx: 0.45, ry: 0.47, c: 0.66, fill: 0.35 }];
  const wide = p.eyes === 'wide';
  const dart = 0.6 * sin(lt * 1.5);
  for (const sx of [-1, 1]) {
    const ex = sx * 0.16, ey = 0.1;
    if (p.eyes === 'closed') {
      parts.push({ k: 'arc', x: ex, y: ey + 0.03, rx: 0.07, ry: 0.045, a0: PI * 1.1, a1: PI * 1.9, w: 0.025, c: 0.2, wt: 0.15 });
    } else {
      const er = wide ? 0.11 : 0.075;
      parts.push({ k: 'circ', x: ex, y: ey, rx: er * 0.85, ry: er, c: 1, fill: 0.5 });
      parts.push({ k: 'circ', x: ex + dart * er * 0.4, y: ey - er * 0.1, rx: er * (wide ? 0.3 : 0.45), c: 0.22, fill: 0.85, b: 1.4, wt: 0.08 });
    }
    const browY = ey + (wide ? 0.17 : 0.12);
    parts.push({ k: 'arc', x: ex, y: browY - 0.03, rx: 0.08, ry: 0.035, a0: PI * 0.2, a1: PI * 0.8, w: 0.02, c: 0.33, rot: sx * (wide ? -0.15 : 0.1), wt: 0.1 });
  }
  parts.push({ k: 'circ', x: 0, y: -0.05, rx: 0.055, ry: 0.045, c: 0.5, fill: 0.5 });
  if (p.nose === 'wrinkle') {
    for (let k = 0; k < 3; k++) {
      const w = 0.01 * sin(lt * 8 + k);
      parts.push({ k: 'arc', x: 0, y: 0.03 + k * 0.035 + w, rx: 0.045 - k * 0.006, ry: 0.015, a0: PI * 0.1, a1: PI * 0.9, w: 0.012, c: 0.33, wt: 0.06 });
    }
  }
  const my = -0.24;
  if (p.mouth === 'o') parts.push({ k: 'circ', x: 0, y: my, rx: 0.06, ry: 0.08, c: 0.33, fill: 0.3 });
  else if (p.mouth === 'flat') parts.push({ k: 'line', x1: -0.12, y1: my, x2: 0.12, y2: my + 0.01 * sin(lt * 3), w: 0.025, c: 0.33 });
  else if (p.mouth === 'whistle') {
    parts.push({ k: 'circ', x: 0.08, y: my, rx: 0.035, c: 0.33, fill: 0.3 });
    parts.push({ k: 'circ', x: 0.5 + 0.03 * sin(lt * 2), y: 0.12 + fract(lt * 0.5) * 0.25, rx: 0.025, c: 0.8, fill: 0.8, wt: 0.06 });
    parts.push({ k: 'line', x1: 0.525, y1: 0.12 + fract(lt * 0.5) * 0.25, x2: 0.525, y2: 0.24 + fract(lt * 0.5) * 0.25, w: 0.012, c: 0.8, wt: 0.05 });
  } else if (p.mouth === 'laugh') {
    parts.push({ k: 'arc', x: 0, y: my + 0.05, rx: 0.2, ry: 0.15, a0: PI, a1: TAU, w: 0.025, c: 0.33 });
    parts.push({ k: 'line', x1: -0.2, y1: my + 0.05, x2: 0.2, y2: my + 0.05, w: 0.02, c: 0.33 });
    parts.push({ k: 'circ', x: 0, y: my - 0.05, rx: 0.08, ry: 0.04, c: 0.38, fill: 0.7 });
  } else parts.push({ k: 'arc', x: 0, y: my + 0.06, rx: 0.19, ry: 0.11, a0: PI * 1.15, a1: PI * 1.85, w: 0.025, c: 0.33 });
  if (p.halo) parts.push({ k: 'arc', x: 0, y: 0.64 + 0.02 * sin(lt * 2), rx: 0.26, ry: 0.06, a0: 0, a1: TAU, w: 0.025, c: 0.68, b: 1.2 });
  if (p.sweat) {
    const d = fract(lt * 0.45);
    parts.push({ k: 'circ', x: 0.36, y: 0.32 - d * 0.25, rx: 0.03, ry: 0.045, c: 0.95, fill: 0.6, b: 1 - d * 0.5, wt: 0.08 });
  }
  return parts;
}

// An open hand, palm facing us, fingers up (used by face hands:true).
function handParts(lt) {
  const parts = [{ k: 'circ', x: 0, y: 0, rx: 0.13, ry: 0.15, c: 0.62, fill: 0.4 }];
  for (let k = 0; k < 4; k++) {
    const a = PI / 2 + (k - 1.5) * 0.25 + 0.05 * sin(lt * 5 + k);
    parts.push({ k: 'line', x1: (k - 1.5) * 0.06, y1: 0.12, x2: (k - 1.5) * 0.06 + cos(a) * 0.16, y2: 0.12 + sin(a) * 0.16, w: 0.045, c: 0.62 });
  }
  parts.push({ k: 'line', x1: 0.11, y1: -0.02, x2: 0.24, y2: 0.08, w: 0.05, c: 0.62 });
  return parts;
}

// A fist with the index finger pointing right (+x), wrist at the left (used by the point scene).
function pointParts() {
  const parts = [
    { k: 'rect', x: -0.42, y: 0, w: 0.2, h: 0.28, c: 0.33, fill: 0.35 },
    { k: 'circ', x: -0.15, y: -0.02, rx: 0.19, ry: 0.15, c: 0.62, fill: 0.4 },
    { k: 'line', x1: -0.02, y1: 0.08, x2: 0.42, y2: 0.08, w: 0.075, c: 0.64 },
    { k: 'circ', x: 0.42, y: 0.08, rx: 0.038, c: 0.64, fill: 0.5, wt: 0.12 },
    { k: 'line', x1: -0.14, y1: 0.1, x2: 0.06, y2: 0.16, w: 0.06, c: 0.6 },
  ];
  for (let k = 0; k < 3; k++) parts.push({ k: 'arc', x: 0.0, y: -0.04 - k * 0.055, rx: 0.06, ry: 0.025, a0: -PI / 2, a1: PI / 2, w: 0.015, c: 0.5, wt: 0.08 });
  return parts;
}

// ---------- world cities (used by the skyline scene) ----------
// Each city draws its landmark as cartoon parts standing on the ground at y = 0, about 1 unit
// tall and 1.3 wide, centred on x = 0. Colours are spots on the palette (0 darkest .. 1 brightest),
// and each city leans on different spots so the colours shift from city to city.
// sky: what fills the sky when the song does not choose ('stars', 'sun', 'moon', 'rain', 'snow',
// 'haze' or 'none'); water: true puts the city on a river or sea with a reflection; bg: faint
// tower blocks behind it.
const K1 = 1 / 6, K2 = 1 / 3, K3 = 0.5, K4 = 2 / 3, K5 = 5 / 6, K6 = 1;
const Rb = (x, y0, w, h, c, o) => ({ k: 'rect', x, y: y0 + h / 2, w, h, c, fill: 0.5, ...o });
const Ln = (x1, y1, x2, y2, w, c, o) => ({ k: 'line', x1, y1, x2, y2, w, c, ...o });
const Tr = (x1, y1, x2, y2, x3, y3, c, o) => ({ k: 'tri', x1, y1, x2, y2, x3, y3, c, fill: 0.5, ...o });
const Ci = (x, y, rx, ry, c, o) => ({ k: 'circ', x, y, rx, ry, c, ...o });
const Ac = (x, y, rx, ry, a0, a1, w, c, o) => ({ k: 'arc', x, y, rx, ry, a0, a1, w, c, ...o });

function palmParts(x, h, lt, c1, c2, ph = 0) {
  const sw = 0.03 * sin(lt * 1.1 + ph);
  const tx = x + 0.06 + sw, ty = h;
  const parts = [Ln(x, 0, x + 0.02, h * 0.5, 0.03, c1), Ln(x + 0.02, h * 0.5, tx, ty, 0.025, c1)];
  for (let k = 0; k < 7; k++) {
    const a = PI * (0.05 + k * 0.15) + 0.08 * sin(lt * 1.4 + k + ph);
    const mx = tx + cos(a) * 0.12, my = ty + sin(a) * 0.07;
    parts.push(Ln(tx, ty, mx, my, 0.02, c2), Ln(mx, my, mx + cos(a) * 0.08, my - 0.06, 0.016, c2, { b: 0.8 }));
  }
  return parts;
}

function prangParts(x, s, c) {
  const parts = [];
  let y = 0;
  for (let k = 0; k < 7; k++) {
    const w = (0.36 - k * 0.045) * s, h = (0.11 - k * 0.005) * s;
    parts.push(Rb(x, y, w, h, c, { fill: 0.4, b: 0.9 - k * 0.03 }));
    y += h;
  }
  parts.push(Ci(x, y + 0.08 * s, 0.05 * s, 0.11 * s, c, { fill: 0.5 }), Ln(x, y + 0.18 * s, x, y + 0.36 * s, 0.012 * s, K6));
  return parts;
}

const CITIES = {
  generic: { sky: 'stars', water: false, bg: true, draw: () => [Rb(0, 0, 0.2, 0.7, K3), Rb(-0.3, 0, 0.18, 0.5, K4), Rb(0.3, 0, 0.16, 0.6, K5)] },

  tokyo: { sky: 'stars', water: false, bg: true, draw: () => [
    Ln(-0.22, 0, -0.05, 0.55, 0.035, K4), Ln(0.22, 0, 0.05, 0.55, 0.035, K4),
    Ln(-0.05, 0.55, -0.012, 0.95, 0.025, K4), Ln(0.05, 0.55, 0.012, 0.95, 0.025, K4),
    Ln(0, 0.95, 0, 1.15, 0.012, K6), Ac(0, 0, 0.12, 0.14, 0, PI, 0.02, K4),
    Rb(0, 0.33, 0.26, 0.06, K5, { fill: 0.6, b: 1.2 }), Rb(0, 0.76, 0.1, 0.04, K5, { b: 1.2 }),
    Ln(-0.17, 0.12, 0.13, 0.3, 0.008, K4, { b: 0.6 }), Ln(0.17, 0.12, -0.13, 0.3, 0.008, K4, { b: 0.6 }),
    Ln(-0.09, 0.42, 0.07, 0.54, 0.007, K4, { b: 0.6 }), Ln(0.09, 0.42, -0.07, 0.54, 0.007, K4, { b: 0.6 }),
    Rb(-0.58, 0, 0.22, 0.72, K1, { fill: 0.65, b: 0.7 }), Rb(-0.36, 0, 0.14, 0.5, K1, { fill: 0.65, b: 0.7 }),
    Rb(0.42, 0, 0.2, 0.62, K1, { fill: 0.65, b: 0.7 }), Rb(0.64, 0, 0.16, 0.85, K1, { fill: 0.65, b: 0.7 }),
    Rb(-0.5, 0.22, 0.035, 0.34, K3, { fill: 0.9, b: 1.3 }), Rb(0.5, 0.25, 0.035, 0.28, K2, { fill: 0.9, b: 1.3 }),
    Rb(-0.6, 0.56, 0.13, 0.035, K2, { fill: 0.9, b: 1.3 }), Rb(0.64, 0.62, 0.11, 0.035, K3, { fill: 0.9, b: 1.3 }),
    Rb(-0.36, 0.38, 0.09, 0.03, K3, { fill: 0.9, b: 1.2 }), Rb(0.66, 0.35, 0.03, 0.2, K5, { fill: 0.9, b: 1.2 }),
  ] },

  paris: { sky: 'sun', water: true, bg: false, draw: () => {
    const parts = [Ln(0, 1.0, 0, 1.16, 0.012, K6), Ac(0, 0.0, 0.17, 0.2, 0.12, PI - 0.12, 0.022, K5)];
    for (const s of [-1, 1]) {
      parts.push(Ln(s * 0.3, 0, s * 0.13, 0.32, 0.05, K5), Ln(s * 0.13, 0.32, s * 0.05, 0.68, 0.034, K5), Ln(s * 0.05, 0.68, s * 0.012, 1.02, 0.02, K5));
      parts.push(Ln(s * 0.12, 0.35, -s * 0.07, 0.62, 0.008, K5, { b: 0.55 }), Ln(s * 0.045, 0.71, -s * 0.025, 0.96, 0.006, K5, { b: 0.55 }));
      parts.push(Ln(s * 0.26, 0.04, s * 0.16, 0.22, 0.008, K5, { b: 0.5 }));
    }
    parts.push(Ln(-0.2, 0.32, 0.2, 0.32, 0.03, K6), Ln(-0.09, 0.66, 0.09, 0.66, 0.025, K6), Ci(0, 1.02, 0.02, 0.02, K6, { b: 1.3 }));
    for (const x of [-0.6, -0.48, 0.5, 0.62]) parts.push(Ci(x, 0.06, 0.07, 0.06, K2, { fill: 0.6, b: 0.6, half: true }));
    return parts;
  } },

  rome: { sky: 'sun', water: false, bg: false, draw: () => {
    const parts = [];
    const top = (x) => (x < 0.25 ? 0.56 : 0.56 - (x - 0.25) * 0.4);
    for (let k = 0; k < 4; k++) parts.push(Ln(-0.63, k * 0.15, k === 3 ? 0.25 : 0.63, k * 0.15, 0.018, K5, { b: 0.9 }));
    parts.push(Ln(-0.63, 0.56, 0.25, 0.56, 0.02, K5), Ln(0.25, 0.56, 0.63, 0.4, 0.02, K4));
    for (let j = 0; j <= 9; j++) {
      const x = -0.63 + j * 0.14;
      parts.push(Ln(x, 0, x, min(top(x), 0.56), 0.02, K4));
      if (j < 9) for (let k = 0; k < 3; k++) {
        const ax = x + 0.07;
        if (k === 2 && ax > 0.45) continue;
        parts.push(Ac(ax, k * 0.15 + 0.06, 0.045, 0.06, 0, PI, 0.014, K4, { b: 0.85 }));
        parts.push(Ln(ax - 0.045, k * 0.15 + 0.06, ax - 0.045, k * 0.15 + 0.01, 0.01, K4, { b: 0.6, wt: 0.03 }), Ln(ax + 0.045, k * 0.15 + 0.06, ax + 0.045, k * 0.15 + 0.01, 0.01, K4, { b: 0.6, wt: 0.03 }));
      }
    }
    parts.push(Rb(-0.19, 0.45, 0.88, 0.1, K4, { fill: 0.55, b: 0.6 }));
    return parts;
  } },

  rio: { sky: 'sun', water: true, bg: false, draw: (lt) => {
    const u = 0.5 - 0.5 * cos(lt * 0.35);
    return [
      Tr(-0.85, 0, -0.38, 0.6, 0.05, 0, K1, { fill: 0.6 }),
      Ln(-0.38, 0.6, -0.38, 0.95, 0.05, K6), Ln(-0.56, 0.87, -0.2, 0.87, 0.035, K6), Ci(-0.38, 0.99, 0.032, 0.035, K6, { fill: 0.6 }),
      Tr(-0.44, 0.62, -0.38, 0.72, -0.32, 0.62, K6, { b: 0.8 }),
      Ci(0.5, 0, 0.2, 0.6, K1, { fill: 0.6, half: true }),
      Tr(0.1, 0, 0.25, 0.26, 0.42, 0, K1, { fill: 0.6 }),
      Ln(0.25, 0.26, 0.5, 0.6, 0.006, K5, { b: 0.7 }),
      Rb(0.25 + 0.25 * u, 0.26 + 0.34 * u - 0.06, 0.05, 0.04, K3, { fill: 0.8, b: 1.2 }),
    ];
  } },

  marrakech: { sky: 'haze', water: false, bg: false, draw: (lt) => {
    const parts = [
      Rb(0, 0, 0.2, 0.8, K4, { fill: 0.55 }), Rb(0, 0.8, 0.23, 0.035, K5), Rb(0, 0.835, 0.09, 0.16, K4),
      Ci(0, 1.0, 0.035, 0.03, K5, { half: true }), Ln(0, 1.02, 0, 1.12, 0.008, K5),
      Ci(0, 1.06, 0.014, 0.014, K6, { fill: 0.8 }), Ci(0, 1.09, 0.011, 0.011, K6, { fill: 0.8 }),
      Ac(0, 0.6, 0.04, 0.05, -0.3, PI + 0.3, 0.012, K5), Ac(0, 0.36, 0.04, 0.05, -0.3, PI + 0.3, 0.012, K5),
      Rb(-0.55, 0, 0.5, 0.32, K1, { fill: 0.6 }), Rb(0.55, 0, 0.5, 0.32, K1, { fill: 0.6 }),
    ];
    for (const x of [-0.72, -0.55, -0.38, 0.38, 0.55, 0.72]) parts.push(Ac(x, 0.14, 0.06, 0.08, -0.45, PI + 0.45, 0.02, K4));
    [-0.62, -0.3, 0.3, 0.62].forEach((x, k) => {
      const sw = 0.025 * sin(lt * 1.1 + k * 1.7);
      parts.push(Ln(x, 0.62, x + sw, 0.48, 0.005, K5, { b: 0.6 }), Ci(x + sw, 0.44, 0.028, 0.04, k % 2 ? K5 : K3, { fill: 0.8, b: 1.3 }));
    });
    return parts;
  } },

  newyork: { sky: 'stars', water: true, bg: true, draw: () => [
    Rb(0, 0, 0.34, 0.3, K4), Rb(0, 0.3, 0.25, 0.26, K4), Rb(0, 0.56, 0.17, 0.24, K4), Rb(0, 0.8, 0.1, 0.08, K5), Rb(0, 0.88, 0.05, 0.06, K5),
    Ln(0, 0.94, 0, 1.15, 0.012, K6),
    Rb(0.4, 0, 0.16, 0.62, K3), Ac(0.4, 0.62, 0.08, 0.1, 0, PI, 0.015, K5), Ac(0.4, 0.62, 0.06, 0.14, 0, PI, 0.015, K5), Ac(0.4, 0.62, 0.04, 0.18, 0, PI, 0.015, K5),
    Ln(0.4, 0.8, 0.4, 0.95, 0.01, K6),
    Rb(-0.38, 0, 0.18, 0.66, K2), Rb(-0.6, 0, 0.14, 0.45, K3), Rb(0.62, 0, 0.16, 0.5, K2), Rb(-0.2, 0, 0.1, 0.4, K3),
  ] },

  london: { sky: 'stars', water: true, bg: false, draw: (lt) => {
    const parts = [
      Rb(-0.25, 0, 0.14, 0.62, K3), Rb(-0.25, 0.62, 0.17, 0.17, K3, { fill: 0.3 }), Ci(-0.25, 0.705, 0.065, 0.065, K6, { fill: 0.25 }),
      Ln(-0.25, 0.705, -0.25 + 0.04 * sin(lt * 0.2), 0.705 + 0.04 * cos(lt * 0.2), 0.008, K6), Ln(-0.25, 0.705, -0.25 + 0.025 * sin(lt * 0.02 + 2), 0.705 + 0.025 * cos(lt * 0.02 + 2), 0.01, K6),
      Rb(-0.25, 0.79, 0.12, 0.06, K3), Tr(-0.31, 0.85, -0.25, 1.05, -0.19, 0.85, K3), Ln(-0.25, 1.05, -0.25, 1.13, 0.008, K5),
      Rb(-0.55, 0, 0.45, 0.22, K3, { fill: 0.6, b: 0.7 }), Ln(0.35, 0.42, 0.2, 0, 0.02, K5), Ln(0.35, 0.42, 0.5, 0, 0.02, K5),
      Ci(0.35, 0.42, 0.38, 0.38, K5, { fill: 0.04 }),
    ];
    for (let k = 0; k < 16; k++) {
      const a = k / 16 * TAU + lt * 0.07;
      if (k % 2 === 0) parts.push(Ln(0.35, 0.42, 0.35 + 0.38 * cos(a), 0.42 + 0.38 * sin(a), 0.004, K5, { b: 0.5 }));
      parts.push(Ci(0.35 + 0.38 * cos(a), 0.42 + 0.38 * sin(a) - 0.02, 0.018, 0.02, K6, { fill: 0.7, wt: 0.05 }));
    }
    return parts;
  } },

  sydney: { sky: 'sun', water: true, bg: false, draw: () => {
    const parts = [Rb(-0.12, 0, 0.92, 0.08, K6, { fill: 0.4 })];
    for (const [x0, w, h] of [[-0.55, 0.3, 0.42], [-0.38, 0.26, 0.34], [-0.23, 0.2, 0.24], [-0.05, 0.27, 0.36], [0.1, 0.22, 0.27], [0.22, 0.16, 0.18]]) {
      parts.push(Tr(x0, 0.08, x0 + w * 0.3, 0.08 + h, x0 + w, 0.08, K6, { fill: 0.45 }));
      parts.push(Ln(x0 + w * 0.3, 0.08 + h, x0 + w * 0.55, 0.08, 0.006, K5, { b: 0.6 }));
    }
    parts.push(Ln(0.35, 0.22, 1.0, 0.22, 0.02, K2), Ac(0.67, 0.08, 0.3, 0.36, 0.08, PI - 0.08, 0.025, K2), Ac(0.67, 0.08, 0.27, 0.3, 0.12, PI - 0.12, 0.012, K2, { b: 0.6 }));
    parts.push(Rb(0.38, 0, 0.06, 0.3, K2), Rb(0.96, 0, 0.06, 0.3, K2));
    for (let k = 1; k < 7; k++) { const x = 0.4 + k * 0.077, yy = 0.08 + 0.36 * sqrt(max(0, 1 - pow((x - 0.67) / 0.3, 2))); if (yy > 0.24) parts.push(Ln(x, 0.22, x, yy, 0.004, K2, { b: 0.5 })); }
    return parts;
  } },

  capetown: { sky: 'sun', water: true, bg: true, draw: (lt) => {
    const parts = [
      Tr(-0.95, 0, -0.62, 0.47, -0.62, 0, K4, { fill: 0.6 }), Rb(-0.09, 0, 1.06, 0.47, K4, { fill: 0.6 }), Tr(0.44, 0, 0.44, 0.47, 0.75, 0, K4, { fill: 0.6 }),
      Tr(0.55, 0, 0.8, 0.44, 1.02, 0, K3, { fill: 0.6 }), Ln(-0.62, 0.47, 0.44, 0.48, 0.018, K5),
    ];
    for (let k = 0; k < 10; k++) parts.push(Ln(-0.55 + k * 0.1, 0.44, -0.56 + k * 0.1, 0.18, 0.006, K5, { b: 0.35, wt: 0.05 }));
    for (let k = 0; k < 6; k++) parts.push(Ci(-0.55 + k * 0.18 + 0.04 * sin(lt * 0.3 + k), 0.51, 0.08, 0.035, K6, { fill: 0.7, b: 0.5 }));
    return parts;
  } },

  berlin: { sky: 'stars', water: false, bg: true, draw: () => {
    const parts = [
      Ln(0.25, 0, 0.25, 0.64, 0.05, K2), Ci(0.25, 0.73, 0.09, 0.09, K2, { fill: 0.5 }), Ln(0.16, 0.73, 0.34, 0.73, 0.012, K5, { b: 1.2 }),
      Ln(0.25, 0.82, 0.25, 0.92, 0.025, K2), Ln(0.25, 0.92, 0.25, 1.15, 0.012, K3),
      Rb(-0.35, 0.3, 0.62, 0.07, K5), Rb(-0.35, 0.37, 0.3, 0.06, K5), Ci(-0.35, 0.45, 0.05, 0.04, K5, { fill: 0.6 }),
    ];
    for (let k = 0; k < 6; k++) parts.push(Ln(-0.6 + k * 0.1, 0, -0.6 + k * 0.1, 0.3, 0.028, K5));
    return parts;
  } },

  bangkok: { sky: 'stars', water: true, bg: false, draw: () => {
    const parts = [...prangParts(0, 1, K5), ...prangParts(-0.5, 0.55, K5), ...prangParts(0.5, 0.55, K5)];
    for (let k = 0; k <= 24; k++) {
      const u = k / 24, x = -0.95 + 1.9 * u, y = 0.52 - 0.18 * sin(PI * u) + 0.12 * abs(x);
      parts.push(Ci(x, y, 0.014, 0.014, k % 2 ? K3 : K2, { fill: 0.8, b: 1.3, wt: 0.03 }));
    }
    return parts;
  } },

  barcelona: { sky: 'sun', water: true, bg: false, draw: () => {
    const parts = [Rb(0, 0, 0.62, 0.3, K5, { fill: 0.5 }), Ac(0, 0, 0.09, 0.22, 0, PI, 0.02, K6), Tr(-0.07, 0.3, 0, 1.1, 0.07, 0.3, K5), Ln(-0.03, 1.1, 0.03, 1.1, 0.008, K6), Ln(0, 1.08, 0, 1.14, 0.008, K6)];
    for (const [x, h] of [[-0.25, 0.75], [-0.13, 0.92], [0.13, 0.92], [0.25, 0.75]]) {
      parts.push(Tr(x - 0.045, 0.28, x, h, x + 0.045, 0.28, K5), Ci(x, h + 0.025, 0.02, 0.02, K6, { fill: 0.7 }));
      for (let k = 1; k < 4; k++) parts.push(Ln(x - 0.03 + k * 0.004, 0.28 + k * 0.12, x + 0.03 - k * 0.004, 0.28 + k * 0.12, 0.006, K6, { b: 0.5, wt: 0.03 }));
    }
    return parts;
  } },

  lisbon: { sky: 'sun', water: true, bg: false, draw: (lt) => {
    const hill = (x, h) => h * sqrt(max(0, 1 - pow((x + 0.1) / 0.85, 2)));
    const parts = [Ci(-0.1, 0, 0.85, 0.45, K1, { half: true, fill: 0.6 }), Ac(-0.1, 0, 0.85, 0.2, 0.25, PI - 0.1, 0.008, K5, { b: 0.6 })];
    for (let k = 0; k < 12; k++) {
      const x = -0.8 + k * 0.125, y = hill(x, 0.45) - 0.03 - 0.06 * (k % 2);
      parts.push(Rb(x, y - 0.1, 0.1, 0.1, k % 3 === 0 ? K6 : k % 3 === 1 ? K4 : K5, { fill: 0.45 }), Tr(x - 0.06, y, x, y + 0.05, x + 0.06, y, K3, { fill: 0.6 }));
    }
    const x = -0.8 + 0.4 * smooth(0, 12, lt), y = hill(x, 0.2);
    const ang = Math.atan2(hill(x + 0.05, 0.2) - hill(x - 0.05, 0.2), 0.1);
    parts.push(...place([Rb(0, 0.0, 0.24, 0.1, K5, { fill: 0.55, b: 1.2 }), Rb(0, 0.04, 0.19, 0.03, K6, { fill: 0.9 }), Ln(0, 0.1, 0.05, 0.18, 0.005, K6)], { x, y, rot: ang }));
    return parts;
  } },

  vancouver: { sky: 'rain', water: true, bg: false, draw: () => [
    Tr(-0.95, 0, -0.5, 0.7, -0.05, 0, K1, { fill: 0.6 }), Tr(-0.3, 0, 0.15, 0.82, 0.6, 0, K1, { fill: 0.6 }), Tr(0.3, 0, 0.7, 0.6, 1.0, 0, K1, { fill: 0.6 }),
    Tr(-0.6, 0.55, -0.5, 0.7, -0.4, 0.55, K6, { b: 0.8 }), Tr(0.04, 0.62, 0.15, 0.82, 0.26, 0.62, K6, { b: 0.8 }), Tr(0.62, 0.48, 0.7, 0.6, 0.78, 0.48, K6, { b: 0.8 }),
    Rb(-0.3, 0, 0.12, 0.45, K2), Rb(-0.13, 0, 0.1, 0.56, K2), Rb(0.04, 0, 0.14, 0.4, K2), Rb(0.24, 0, 0.1, 0.5, K2), Rb(0.42, 0, 0.12, 0.32, K2),
  ] },

  toronto: { sky: 'snow', water: true, bg: true, draw: () => [
    Ln(0.1, 0, 0.1, 0.72, 0.045, K6), Tr(0.02, 0, 0.1, 0.28, 0.18, 0, K6), Ci(0.1, 0.74, 0.085, 0.045, K6, { fill: 0.5 }),
    Ci(0.1, 0.92, 0.03, 0.02, K6, { fill: 0.6 }), Ln(0.1, 0.76, 0.1, 1.15, 0.015, K6),
    Ac(-0.42, 0, 0.25, 0.16, 0, PI, 0.02, K2), Rb(-0.42, 0, 0.5, 0.05, K2), Rb(0.45, 0, 0.12, 0.4, K2), Rb(0.62, 0, 0.1, 0.52, K2), Rb(0.3, 0, 0.1, 0.3, K2),
  ] },

  mexico: { sky: 'sun', water: false, bg: false, draw: () => {
    const parts = [];
    for (let k = 0; k < 9; k++) parts.push(Rb(0, k * 0.065, 0.95 - k * 0.09, 0.065, K4, { fill: 0.45 }));
    parts.push(Rb(0, 0.585, 0.17, 0.13, K4, { fill: 0.5 }), Ln(-0.05, 0, -0.025, 0.585, 0.012, K5), Ln(0.05, 0, 0.025, 0.585, 0.012, K5));
    for (const x of [-0.75, 0.72]) parts.push(Ln(x, 0, x, 0.3, 0.035, K2), Ln(x, 0.12, x - 0.07, 0.14, 0.025, K2), Ln(x - 0.07, 0.14, x - 0.07, 0.22, 0.025, K2), Ln(x, 0.16, x + 0.06, 0.18, 0.025, K2), Ln(x + 0.06, 0.18, x + 0.06, 0.26, 0.025, K2));
    return parts;
  } },

  dubai: { sky: 'haze', water: false, bg: true, draw: () => {
    const parts = [];
    let y = 0;
    for (let k = 0; k < 7; k++) { const w = 0.17 - k * 0.022, h = 0.16 - k * 0.008; parts.push(Rb(0, y, w, h, K5, { fill: 0.45 })); y += h; }
    parts.push(Ln(0, y, 0, y + 0.22, 0.008, K6));
    parts.push(Rb(-0.32, 0, 0.12, 0.45, K4), Rb(-0.5, 0, 0.1, 0.34, K4), Rb(-0.2, 0, 0.08, 0.3, K4));
    parts.push(Ac(0.35, 0, 0.25, 0.62, 0, PI / 2, 0.02, K4), Ln(0.35, 0, 0.35, 0.68, 0.02, K4), Ln(0.35, 0.3, 0.55, 0.3, 0.006, K4, { b: 0.5 }));
    parts.push(Ci(-0.6, 0, 0.4, 0.08, K5, { half: true, fill: 0.7, b: 0.6 }), Ci(0.6, 0, 0.45, 0.06, K5, { half: true, fill: 0.7, b: 0.6 }));
    return parts;
  } },

  havana: { sky: 'sun', water: false, bg: false, draw: (lt) => {
    const cx = -0.35 + 0.05 * min(lt, 12);
    const parts = [
      Rb(-0.4, 0.04, 0.6, 0.22, K3, { fill: 0.45 }), Rb(-0.4, 0.26, 0.16, 0.1, K3), Ci(-0.4, 0.36, 0.09, 0.12, K3, { half: true, fill: 0.5 }), Ln(-0.4, 0.48, -0.4, 0.6, 0.012, K5),
      Rb(0.25, 0, 0.2, 0.34, K4), Rb(0.47, 0, 0.2, 0.28, K2), Rb(0.69, 0, 0.2, 0.36, K5),
    ];
    for (let k = 0; k < 6; k++) parts.push(Ln(-0.65 + k * 0.1, 0.04, -0.65 + k * 0.1, 0.26, 0.015, K6, { b: 0.7 }));
    for (const [x, h] of [[0.25, 0.34], [0.47, 0.28], [0.69, 0.36]]) parts.push(Ac(x, h * 0.55, 0.04, 0.06, 0, PI, 0.01, K6, { b: 0.7 }), Ln(x - 0.1, h * 0.55, x + 0.1, h * 0.55, 0.008, K6, { b: 0.5 }));
    parts.push(...place([Ci(0, 0.08, 0.22, 0.045, K2, { fill: 0.6 }), Ci(-0.02, 0.12, 0.1, 0.055, K2, { fill: 0.4, half: true }), Ln(0.2, 0.07, 0.24, 0.09, 0.02, K6),
      Ci(-0.13, 0.035, 0.035, 0.035, K6, { fill: 0.4 }), Ci(0.13, 0.035, 0.035, 0.035, K6, { fill: 0.4 }), Tr(-0.22, 0.09, -0.24, 0.14, -0.16, 0.1, K2)], { x: cx, y: 0, s: 1.4 }));
    return parts;
  } },

  santorini: { sky: 'sun', water: true, bg: false, draw: () => {
    const parts = [Rb(-0.65, 0, 0.6, 0.5, K1, { fill: 0.6 }), Tr(-0.35, 0, -0.35, 0.5, 0.55, 0, K1, { fill: 0.6 })];
    const houses = [[-0.85, 0.5], [-0.7, 0.52], [-0.55, 0.5], [-0.4, 0.5], [-0.25, 0.38], [-0.1, 0.3], [0.05, 0.21], [0.2, 0.13], [-0.78, 0.38], [-0.6, 0.36], [-0.45, 0.34], [-0.3, 0.22]];
    houses.forEach(([x, y], k) => {
      parts.push(Rb(x, y - 0.1, 0.11, 0.1, K6, { fill: 0.5 }));
      if (k % 3 === 0) parts.push(Ci(x, y, 0.045, 0.05, K2, { half: true, fill: 0.7, b: 1.2 }), Ln(x, y + 0.05, x, y + 0.08, 0.006, K6));
    });
    parts.push(Rb(-0.2, 0.38, 0.06, 0.18, K6), Ci(-0.2, 0.56, 0.035, 0.04, K2, { half: true, fill: 0.7, b: 1.2 }));
    return parts;
  } },

  mumbai: { sky: 'stars', water: true, bg: false, draw: () => {
    const parts = [Rb(0, 0, 0.5, 0.55, K5, { fill: 0.45 }), Ac(0, 0, 0.11, 0.38, 0, PI, 0.025, K6), Rb(0, 0.55, 0.5, 0.03, K6)];
    for (const s of [-1, 1]) {
      parts.push(Rb(s * 0.2, 0.58, 0.07, 0.13, K5), Ci(s * 0.2, 0.71, 0.04, 0.05, K5, { half: true }), Rb(s * 0.06, 0.58, 0.05, 0.08, K5), Ci(s * 0.06, 0.66, 0.028, 0.035, K5, { half: true }));
      parts.push(Rb(s * 0.38, 0, 0.24, 0.36, K4, { fill: 0.45 }), Ac(s * 0.38, 0.06, 0.05, 0.16, 0, PI, 0.015, K6, { b: 0.8 }), Rb(s * 0.38, 0.36, 0.05, 0.08, K4), Ci(s * 0.38, 0.44, 0.03, 0.04, K4, { half: true }));
    }
    return parts;
  } },

  la: { sky: 'haze', water: false, bg: false, draw: (lt) => {
    const parts = [Tr(-1.0, 0, -0.4, 0.42, 0.2, 0, K1, { fill: 0.6 }), Tr(-0.15, 0, 0.45, 0.55, 1.05, 0, K1, { fill: 0.6 })];
    for (let k = 0; k < 9; k++) parts.push(Rb(0.08 + k * 0.05, 0.3 + k * 0.012, 0.035, 0.065, K6, { fill: 0.6, b: 1.1 }));
    [[-0.78, 0.72], [-0.52, 0.85], [0.62, 0.8], [0.86, 0.66]].forEach(([x, h], k) => parts.push(...palmParts(x, h, lt, K4, K3, k * 1.3)));
    return parts;
  } },

  dublin: { sky: 'stars', water: true, bg: false, draw: (lt) => {
    const parts = [Ac(0, -0.32, 0.75, 0.52, 1.02, PI - 1.02, 0.022, K5), Ac(0, -0.26, 0.75, 0.52, 1.02, PI - 1.02, 0.012, K5, { b: 0.7 })];
    for (let k = -5; k <= 5; k++) { const x = k * 0.07, y = -0.32 + 0.52 * sqrt(max(0, 1 - pow(x / 0.75, 2))); parts.push(Ln(x, y, x, y + 0.06, 0.006, K5, { b: 0.6, wt: 0.03 })); }
    for (const x of [-0.25, 0, 0.25]) { const y = -0.26 + 0.52 * sqrt(1 - pow(x / 0.75, 2)); parts.push(Ln(x, y, x, y + 0.14, 0.008, K5), Ci(x, y + 0.16, 0.025, 0.025, K6, { fill: 0.8, b: 1.3 })); }
    for (const s of [-1, 1]) for (let k = 0; k < 3; k++) parts.push(Rb(s * (0.6 + k * 0.14), 0, 0.13, 0.42 - k * 0.04, k % 2 ? K3 : K4, { fill: 0.5 }), Ac(s * (0.6 + k * 0.14), 0.08, 0.025, 0.04, 0, PI, 0.008, K6));
    for (let k = 0; k < 4; k++) {
      const f = fract(lt * 0.12 + k / 4), x = -0.3 + k * 0.2 + 0.05 * sin(lt + k), y = 0.35 + f * 0.6, bb = sin(PI * f);
      parts.push(Ci(x, y, 0.025, 0.02, K6, { fill: 0.8, b: bb, wt: 0.05 }), Ln(x + 0.022, y, x + 0.022, y + 0.08, 0.008, K6, { b: bb, wt: 0.04 }));
    }
    return parts;
  } },

  singapore: { sky: 'stars', water: true, bg: true, draw: () => {
    const parts = [];
    for (const x of [-0.05, 0.17, 0.39]) parts.push(Rb(x, 0, 0.1, 0.55, K2, { fill: 0.45 }), Tr(x + 0.05, 0, x + 0.05, 0.55, x + 0.09, 0, K2, { fill: 0.4, b: 0.6 }));
    parts.push(Rb(0.2, 0.55, 0.78, 0.035, K6, { fill: 0.6, b: 1.1 }), Ln(0.59, 0.57, 0.66, 0.53, 0.02, K6));
    for (const [x, h] of [[-0.75, 0.32], [-0.6, 0.42], [-0.45, 0.28]]) parts.push(Ln(x, 0, x, h, 0.02, K4), Ac(x, h + 0.06, 0.09, 0.07, PI + 0.2, TAU - 0.2, 0.015, K3, { b: 1.2 }), Ln(x - 0.07, h + 0.03, x, h, 0.006, K3), Ln(x + 0.07, h + 0.03, x, h, 0.006, K3));
    return parts;
  } },

  prague: { sky: 'stars', water: true, bg: false, draw: () => {
    const parts = [Rb(0, 0.12, 0.18, 0.32, K4)];
    for (const x of [-0.13, 0.13]) {
      parts.push(Rb(x, 0.12, 0.11, 0.46, K4), Tr(x - 0.075, 0.58, x, 1.0, x + 0.075, 0.58, K4));
      for (const s of [-1, 1]) parts.push(Ln(x + s * 0.065, 0.58, x + s * 0.065, 0.72, 0.01, K4), Ci(x + s * 0.065, 0.73, 0.012, 0.012, K5, { fill: 0.8 }));
      parts.push(Ci(x, 1.01, 0.015, 0.015, K5, { fill: 0.8 }));
    }
    parts.push(Ln(-1.0, 0.12, 1.0, 0.12, 0.022, K5));
    for (let k = -4; k <= 4; k++) parts.push(Ac(k * 0.24, 0, 0.1, 0.1, 0, PI, 0.02, K5, { b: 0.8 }));
    parts.push(Rb(-0.85, 0.12, 0.12, 0.3, K5), Tr(-0.92, 0.42, -0.85, 0.55, -0.78, 0.42, K5));
    return parts;
  } },

  seoul: { sky: 'stars', water: true, bg: true, draw: () => [
    Ci(0, 0, 0.6, 0.32, K1, { half: true, fill: 0.6 }), Ln(0, 0.3, 0, 0.7, 0.03, K3), Ci(0, 0.72, 0.065, 0.04, K3, { fill: 0.5 }),
    Ln(0, 0.76, 0, 1.05, 0.01, K3), Ci(0, 0.62, 0.035, 0.02, K6, { b: 1.2 }),
    Rb(-0.62, 0, 0.1, 0.32, K2), Rb(-0.5, 0, 0.08, 0.42, K2), Rb(0.52, 0, 0.1, 0.38, K2), Rb(0.66, 0, 0.09, 0.28, K2),
  ] },

  kyoto: { sky: 'rain', water: false, bg: false, draw: () => {
    const parts = [];
    let y = 0;
    for (let k = 0; k < 5; k++) {
      const w = 0.42 - k * 0.055, h = 0.11 - k * 0.006;
      parts.push(Rb(0, y, w * 0.55, h, K3, { fill: 0.45 }));
      y += h;
      parts.push(Tr(-w / 2, y, 0, y + 0.06, w / 2, y, K3, { fill: 0.55 }), Ln(-w / 2, y, -w / 2 - 0.03, y + 0.035, 0.012, K3), Ln(w / 2, y, w / 2 + 0.03, y + 0.035, 0.012, K3));
      y += 0.02;
    }
    parts.push(Ln(0, y + 0.03, 0, y + 0.25, 0.01, K5));
    for (let k = 0; k < 5; k++) parts.push(Ln(-0.025, y + 0.07 + k * 0.03, 0.025, y + 0.07 + k * 0.03, 0.006, K5, { wt: 0.02 }));
    parts.push(Ln(0.5, 0, 0.5, 0.42, 0.035, K4), Ln(0.82, 0, 0.82, 0.42, 0.035, K4), Ln(0.43, 0.45, 0.89, 0.45, 0.04, K4), Ln(0.46, 0.35, 0.86, 0.35, 0.02, K4));
    return parts;
  } },
};

// Fill pixels i0 .. n-1 with a sky above y = floor (used by skyline, dunes, mountains).
// kind: 'stars', 'sun', 'moon', 'rain', 'snow', 'haze' or 'none'.
function skyFill(o, i0, n, r, { t, lt, A, kind, floor: F }) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < n; i++) {
    let x = (r1[i] * 2 - 1) * A * 1.05, y = F + r3[i] * (1.05 - F), c = 1, b, s = 0.5 + 0.6 * r4[i];
    const tw = 0.5 + 0.5 * sin(t * (0.6 + r2[i] * 1.5) + r0[i] * 40);
    if (kind === 'rain') {
      const f = fract(r3[i] + lt * (0.55 + 0.25 * r2[i]));
      y = 1.1 - f * 2.3 + r0[i] * 0.05; x += (1 - f) * 0.15;
      c = K6; b = 0.1 + 0.25 * r2[i]; s *= 0.7;
    } else if (kind === 'snow') {
      const f = fract(r3[i] + lt * (0.05 + 0.05 * r2[i]));
      y = 1.1 - f * 2.3; x += 0.05 * sin(lt * 0.8 + r0[i] * 20);
      c = K6; b = 0.25 + 0.4 * r2[i]; s *= 1.2;
    } else if (kind === 'sun' || kind === 'moon') {
      const disc = r0[i] < 0.7, sun = kind === 'sun';
      if (disc) {
        const rho = sqrt(r2[i]), th = r1[i] * TAU, R = sun ? 0.22 : 0.12;
        x = (sun ? 0.62 : 0.6) * min(A, 1.4) + R * rho * cos(th); y = (sun ? F + 0.28 : 0.68) + R * rho * sin(th);
        if (y < F) y = F + (F - y) * 0.05;
        c = sun ? 0.7 + 0.2 * (1 - rho) : 1; b = (sun ? 0.4 : 0.45) + 0.4 * (1 - rho) + (rho > 0.95 ? 0.4 : 0);
      } else { b = 0.06 + 0.3 * tw * tw * (y > 0.3 ? 1 : 0.3); s *= 0.8; c = 0.9; }
    } else if (kind === 'haze') {
      x += 0.08 * sin(lt * 0.15 + r0[i] * 30); y = F + pow(r3[i], 1.5) * (1 - F) + 0.04 * sin(lt * 0.2 + r2[i] * 20);
      c = K5; b = 0.06 + 0.22 * tw * (1 - (y - F) / (1.05 - F)); s *= 1.1;
    } else if (kind === 'none') { b = 0; }
    else { b = 0.06 + 0.45 * tw * tw * smooth(F, F + 0.5, y); s *= 0.8; c = 0.92 + 0.08 * r2[i]; }
    o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
  }
}

// ---------- gentle kids kit (used by koala, princess, friends, bus, house, toys) ----------
// Colour spots (K0 .. K6) for a 7-colour palette ordered: dark features, koala grey-blue,
// pink, mint green, warm yellow, cream, white. Other palettes still work, just recoloured.
const K0 = 0;

// A sitting koala, about 0.8 wide and 1.2 tall, centred on 0,0. open 0..1 opens the eyes;
// hug 0..1 lifts the right paw out to the side for a hug.
// shake 0..1 turns the head gently from side to side ("no, no, no").
function koalaParts({ open = 1, wave = false, mouth = 'smile', hug = 0, shake = 0 }, lt) {
  const body = [
    Ci(0, -0.36, 0.25, 0.22, K1, { fill: 0.4 }), Ci(0, -0.38, 0.14, 0.13, K5, { fill: 0.7, b: 0.7 }),
    Ci(-0.13, -0.57, 0.08, 0.045, K1, { fill: 0.6 }), Ci(0.13, -0.57, 0.08, 0.045, K1, { fill: 0.6 }),
  ];
  const parts = [Ci(0, 0.12, 0.34, 0.29, K1, { fill: 0.42 })];
  for (const sx of [-1, 1]) {
    parts.push(Ac(sx * 0.32, 0.33, 0.17, 0.16, sx < 0 ? 0.11 * PI : -0.39 * PI, sx < 0 ? 1.39 * PI : 0.89 * PI, 0.02, K1), Ci(sx * 0.32, 0.33, 0.16, 0.15, K1, { fill: 1, b: 0.8, wt: 0.12 }), Ci(sx * 0.32, 0.33, 0.095, 0.09, K2, { fill: 0.8, b: 0.85 }));
    const er = 0.04, ey = 0.18;
    parts.push(Ci(sx * 0.13, ey, er * 0.85, er * max(0.12, open), K6, { fill: 0.15, b: 1.8, wt: 0.1 }));
    parts.push(Ci(sx * 0.21, 0.04, 0.05, 0.034, K2, { fill: 0.9, b: 0.9, wt: 0.05 }));
  }
  parts.push(Ci(0, 0.08, 0.075, 0.1, K0, { fill: 0.95, b: 1.8 }), Ci(-0.02, 0.12, 0.018, 0.022, K6, { fill: 1, b: 0.9, wt: 0.015 }));
  if (mouth === 'o') parts.push(Ci(0, -0.06, 0.028, 0.034, K2, { fill: 0.4, wt: 0.05 }));
  else parts.push(Ac(0, -0.01, 0.07, 0.045, PI * 1.15, PI * 1.85, 0.018, K2, { wt: 0.05 }));
  const sh = shake * sin(lt * 4.2);
  parts.splice(0, parts.length, ...body, ...place(parts, { x: 0.07 * sh, y: 0, rot: -0.1 * sh }));
  parts.push(Ln(-0.2, -0.27, -0.3, -0.45, 0.07, K1), Ci(-0.3, -0.46, 0.045, 0.045, K1, { fill: 0.6 }));
  let ex = 0.3, ey2 = -0.45;
  if (wave) { const a = 0.6 + 0.35 * sin(lt * 2.8); ex = 0.2 + 0.27 * cos(a); ey2 = -0.24 + 0.27 * sin(a); }
  else if (hug) { ex = 0.3 + 0.12 * hug; ey2 = -0.45 + 0.22 * hug; }
  parts.push(Ln(0.2, -0.26, ex, ey2, 0.07, K1), Ci(ex, ey2, 0.045, 0.045, K1, { fill: 0.6 }));
  return parts;
}

// A little princess, about 0.6 wide and 1.25 tall, centred on 0,0. hug 0..1 reaches the left arm out.
function princessParts({ wave = true, hug = 0 }, lt) {
  const parts = [
    Tr(0, -0.08, -0.27, -0.55, 0.27, -0.55, K2, { fill: 0.55 }), Ln(-0.27, -0.55, 0.27, -0.55, 0.025, K6, { b: 0.8 }),
    Ci(0, -0.11, 0.07, 0.03, K6, { fill: 0.6, b: 0.8 }),
    Ln(-0.08, -0.55, -0.08, -0.65, 0.04, K5), Ln(0.08, -0.55, 0.08, -0.65, 0.04, K5),
    Ci(-0.09, -0.67, 0.045, 0.025, K2, { fill: 0.7 }), Ci(0.09, -0.67, 0.045, 0.025, K2, { fill: 0.7 }),
    Ci(-0.29, 0.08, 0.08, 0.1, K4, { fill: 0.6 }), Ci(0.29, 0.08, 0.08, 0.1, K4, { fill: 0.6 }),
    Ci(0, 0.14, 0.24, 0.25, K5, { fill: 0.4 }),
    Ac(0, 0.15, 0.25, 0.26, PI * 0.02, PI * 0.98, 0.06, K4), Ac(0, 0.2, 0.19, 0.13, PI * 0.12, PI * 0.88, 0.05, K4),
    Rb(0, 0.36, 0.26, 0.045, K6, { b: 1.2 }),
    Tr(-0.13, 0.4, -0.09, 0.51, -0.05, 0.4, K6, { b: 1.2, fill: 0.6 }), Tr(-0.04, 0.4, 0, 0.54, 0.04, 0.4, K6, { b: 1.2, fill: 0.6 }), Tr(0.05, 0.4, 0.09, 0.51, 0.13, 0.4, K6, { b: 1.2, fill: 0.6 }),
    Ci(0, 0.38, 0.018, 0.018, K2, { fill: 1, b: 1.3, wt: 0.02 }), Ci(0, 0.555, 0.014, 0.014, K2, { fill: 1, b: 1.3, wt: 0.02 }),
    Ac(0, 0.08, 0.07, 0.04, PI * 1.15, PI * 1.85, 0.016, K2, { wt: 0.05 }),
  ];
  for (const sx of [-1, 1]) {
    parts.push(Ci(sx * 0.09, 0.15, 0.028, 0.038, K0, { fill: 0.15, b: 2.2, wt: 0.08 }));
    parts.push(Ci(sx * 0.15, 0.06, 0.045, 0.03, K2, { fill: 0.9, b: 0.9, wt: 0.04 }));
  }
  // the sparkle on the crown, turning slowly
  const sa = lt * 1.2;
  parts.push(Ln(0.14 + 0.03 * cos(sa), 0.53 + 0.03 * sin(sa), 0.14 - 0.03 * cos(sa), 0.53 - 0.03 * sin(sa), 0.008, K6, { b: 1.2, wt: 0.02 }),
    Ln(0.14 - 0.03 * sin(sa), 0.53 + 0.03 * cos(sa), 0.14 + 0.03 * sin(sa), 0.53 - 0.03 * cos(sa), 0.008, K6, { b: 1.2, wt: 0.02 }));
  let lx = -0.25, ly = -0.33;
  if (hug) { lx = -0.25 - 0.1 * hug; ly = -0.33 + 0.2 * hug; }
  parts.push(Ln(-0.08, -0.17, lx, ly, 0.045, K5), Ci(lx, ly, 0.035, 0.035, K5, { fill: 0.6 }));
  let rx = 0.25, ry = -0.33;
  if (wave) { const a = 0.55 + 0.35 * sin(lt * 2.6); rx = 0.08 + 0.28 * cos(a); ry = -0.17 + 0.28 * sin(a); }
  parts.push(Ln(0.08, -0.17, rx, ry, 0.045, K5), Ci(rx, ry, 0.035, 0.035, K5, { fill: 0.6 }));
  return parts;
}

// A small cartoon heart (two circles and a point) centred on x,y, s about its half width.
function heartParts(x, y, s, c, b = 1) {
  return [
    Ci(x - 0.48 * s, y + 0.2 * s, 0.52 * s, 0.52 * s, c, { fill: 0.6, b, wt: 0.2 * s / 0.1 }),
    Ci(x + 0.48 * s, y + 0.2 * s, 0.52 * s, 0.52 * s, c, { fill: 0.6, b, wt: 0.2 * s / 0.1 }),
    Tr(x - 0.97 * s, y + 0.08 * s, x + 0.97 * s, y + 0.08 * s, x, y - 1.05 * s, c, { fill: 0.6, b, wt: 0.2 * s / 0.1 }),
  ];
}

// A cosy house standing on y = 0, about 1.15 wide and 1 tall. night 0..1 makes the windows glow more.
function houseParts(lt, night = 0, heart = true, dim = 1) {
  const win = 0.85 + 0.6 * night;
  const parts = [
    Rb(0.3, 0.6, 0.1, 0.26, K1, { fill: 0.5 }),
    Rb(0, 0, 0.9, 0.55, K5, { fill: 0.3, b: 0.8 }),
    Tr(-0.6, 0.53, 0.6, 0.53, 0, 0.95, K2, { fill: 0.5 }),
    Rb(0, 0, 0.18, 0.32, K1, { fill: 0.6 }), Ci(0.05, 0.15, 0.014, 0.014, K4, { fill: 1, b: 1.3, wt: 0.015 }),
    Ci(0, 0.32, 0.09, 0.04, K1, { half: true, fill: 0.6 }),
  ];
  for (const sx of [-1, 1]) {
    parts.push(Rb(sx * 0.27, 0.16, 0.2, 0.18, K4, { fill: 0.85, b: win }), Ln(sx * 0.27, 0.16, sx * 0.27, 0.34, 0.012, K5, { b: 0.7 }), Ln(sx * 0.27 - 0.1, 0.25, sx * 0.27 + 0.1, 0.25, 0.012, K5, { b: 0.7 }));
    parts.push(Ci(sx * 0.47, 0.03, 0.04, 0.04, sx < 0 ? K2 : K4, { fill: 0.8, wt: 0.03 }), Ci(sx * 0.4, 0.03, 0.03, 0.03, K3, { fill: 0.8, wt: 0.02 }));
  }
  parts.push(Ci(0, 0.7, 0.085, 0.085, K4, { fill: 0.75, b: win * 0.9 }));
  if (heart) parts.push(...heartParts(0, 0.7, 0.04, K2, 1.3));
  for (let k = 0; k < 4; k++) {
    const f = fract(lt * 0.16 + k / 4);
    parts.push(Ci(0.3 + 0.06 * sin(f * 5 + k), 0.9 + f * 0.45, 0.04 + 0.05 * f, 0.035 + 0.04 * f, K6, { fill: 0.6, b: 0.55 * sin(PI * f), wt: 0.04 }));
  }
  if (dim !== 1) for (const q of parts) q.b = (q.b ?? 1) * dim;
  return parts;
}

// A big yellow bus, about 1.75 wide, wheels standing on y = 0 (wheel centres at y = 0).
function busParts(lt, beep) {
  const parts = [
    Rb(-0.07, -0.02, 1.4, 0.52, K4, { fill: 0.45 }), Rb(0.73, -0.02, 0.26, 0.32, K4, { fill: 0.5 }),
    Ln(-0.77, 0.15, 0.86, 0.15, 0.02, K0, { b: 1.5 }),
    Rb(0.53, 0.18, 0.12, 0.2, K6, { fill: 0.8, b: 0.7 }),
    Ci(0.86, 0.1, 0.03, 0.03, K6, { fill: 1, b: 1.5, wt: 0.03 }), Rb(0.86, -0.02, 0.06, 0.04, K2, { fill: 1, wt: 0.02 }),
    Ci(-0.78, 0.08, 0.022, 0.022, K2, { fill: 1, b: 1.2, wt: 0.02 }),
  ];
  for (let k = 0; k < 5; k++) parts.push(Rb(-0.64 + k * 0.23, 0.24, 0.17, 0.16, K6, { fill: 0.8, b: 0.7 }));
  for (const wx of [-0.45, 0.5]) {
    parts.push(Ci(wx, 0, 0.13, 0.13, K0, { fill: 0.45, b: 1.6 }), Ci(wx, 0, 0.05, 0.05, K6, { fill: 0.7, b: 0.9 }));
    for (let k = 0; k < 3; k++) {
      const a = -lt * 3.2 + k * TAU / 3;
      parts.push(Ln(wx + 0.05 * cos(a), 0.05 * sin(a), wx + 0.12 * cos(a), 0.12 * sin(a), 0.014, K6, { b: 0.8, wt: 0.02 }));
    }
  }
  for (let k = 0; k < 3; k++) {
    const f = fract(lt * 0.7 + k / 3), rr = 0.07 + 0.3 * f;
    parts.push(Ac(0.9, 0.12, rr, rr, -0.55, 0.55, 0.016, K6, { b: beep ? 1.1 * sin(PI * f) : 0, wt: beep ? 0.04 : 0.0001 }));
  }
  return parts;
}

// A teddy bear, a stack of books, a rolling ball and toy blocks on a shelf line at y = -0.52.
function toyParts(lt) {
  const ty = -0.15, tx = -0.38;
  const parts = [
    Ln(-1.1, -0.53, 1.1, -0.53, 0.02, K1, { b: 0.6, wt: 0.25 }),
    Ci(tx, ty - 0.1, 0.21, 0.2, K4, { fill: 0.45, b: 0.85 }), Ci(tx, ty - 0.12, 0.11, 0.11, K5, { fill: 0.7, b: 0.7 }),
    Ci(tx - 0.13, ty - 0.33, 0.08, 0.06, K4, { fill: 0.6, b: 0.85 }), Ci(tx + 0.13, ty - 0.33, 0.08, 0.06, K4, { fill: 0.6, b: 0.85 }),
    Ci(tx - 0.22, ty - 0.05, 0.06, 0.09, K4, { fill: 0.6, b: 0.85, rot: 0.4 }), Ci(tx + 0.22, ty - 0.05, 0.06, 0.09, K4, { fill: 0.6, b: 0.85, rot: -0.4 }),
    Ci(tx, ty + 0.22, 0.17, 0.15, K4, { fill: 0.45, b: 0.9 }),
    Ci(tx - 0.14, ty + 0.35, 0.06, 0.06, K4, { fill: 0.6 }), Ci(tx + 0.14, ty + 0.35, 0.06, 0.06, K4, { fill: 0.6 }),
    Ci(tx - 0.14, ty + 0.35, 0.03, 0.03, K2, { fill: 0.9, wt: 0.02 }), Ci(tx + 0.14, ty + 0.35, 0.03, 0.03, K2, { fill: 0.9, wt: 0.02 }),
    Ci(tx, ty + 0.17, 0.07, 0.05, K5, { fill: 0.7 }), Ci(tx, ty + 0.19, 0.022, 0.016, K0, { fill: 1, b: 1.8, wt: 0.02 }),
    Ci(tx - 0.06, ty + 0.26, 0.018, 0.022, K0, { fill: 1, b: 1.8, wt: 0.02 }), Ci(tx + 0.06, ty + 0.26, 0.018, 0.022, K0, { fill: 1, b: 1.8, wt: 0.02 }),
    Tr(tx, ty + 0.06, tx - 0.07, ty + 0.1, tx - 0.07, ty + 0.02, K2, { fill: 0.8 }), Tr(tx, ty + 0.06, tx + 0.07, ty + 0.1, tx + 0.07, ty + 0.02, K2, { fill: 0.8 }),
    // books
    Rb(0.3, -0.52, 0.5, 0.1, K2), Rb(0.28, -0.42, 0.46, 0.1, K1), Rb(0.31, -0.32, 0.42, 0.09, K3),
    Ln(0.08, -0.47, 0.5, -0.47, 0.006, K6, { b: 0.6, wt: 0.03 }), Ln(0.08, -0.37, 0.48, -0.37, 0.006, K6, { b: 0.6, wt: 0.03 }),
    { k: 'rect', x: 0.2, y: -0.17, w: 0.21, h: 0.13, c: K6, fill: 0.35, rot: 0.16 }, { k: 'rect', x: 0.41, y: -0.17, w: 0.21, h: 0.13, c: K6, fill: 0.35, rot: -0.16 },
    Ln(0.14, -0.15, 0.25, -0.13, 0.008, K1, { wt: 0.02 }), Ln(0.36, -0.13, 0.47, -0.15, 0.008, K1, { wt: 0.02 }),
    Ln(0.14, -0.19, 0.25, -0.17, 0.008, K1, { wt: 0.02 }), Ln(0.36, -0.17, 0.47, -0.19, 0.008, K1, { wt: 0.02 }),
    // blocks
    Rb(0.68, -0.52, 0.13, 0.13, K4, { fill: 0.6 }), Rb(0.83, -0.52, 0.13, 0.13, K1, { fill: 0.6 }), Rb(0.755, -0.39, 0.13, 0.13, K2, { fill: 0.6, rot: 0.08 * sin(lt * 0.9) }),
  ];
  const bx = -0.82 + 0.07 * sin(lt * 0.8), a = -bx / 0.1;
  parts.push(Ci(bx, -0.43, 0.1, 0.1, K2, { fill: 0.55 }), Ln(bx + 0.1 * cos(a), -0.43 + 0.1 * sin(a), bx - 0.1 * cos(a), -0.43 - 0.1 * sin(a), 0.03, K6, { b: 0.9 }));
  return parts;
}

// Soft pastel line drawings get too white where many pixels pile up: dim pixels i0 .. i0+cnt-1.
function soften(o, i0, cnt, f) { for (let i = i0; i < i0 + cnt; i++) o.b[i] *= f; }

// Twinkling soft stars over the whole screen (pixels i0 .. i0+cnt-1).
function sparkles(o, i0, cnt, r, { t, A }) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + cnt; i++) {
    const tw = 0.5 + 0.5 * sin(t * (0.5 + r2[i] * 1.2) + r0[i] * 40);
    o.x[i] = (r1[i] * 2 - 1) * A * 1.05 + 0.03 * sin(t * 0.1 + r4[i] * 9); o.y[i] = (r3[i] * 2 - 1) * 1.05;
    o.c[i] = r4[i] < 0.5 ? K6 : K4; o.b[i] = 0.05 + 0.35 * tw * tw; o.s[i] = 0.5 + 0.6 * r4[i];
  }
}

// A sun rising behind the picture at x, rise 0..1, with gentle rays and a warm glow.
function sunrise(o, i0, cnt, r, { lt, A, x, rise }) {
  const [r0, r1, r2, r3, r4] = r;
  const cy = -0.45 + 0.95 * rise, R = 0.17;
  for (let i = i0; i < i0 + cnt; i++) {
    let px, py, c, b, s = 0.6 + 0.7 * r4[i];
    const v = r0[i];
    if (v < 0.45) { const th = r1[i] * TAU, rho = sqrt(r2[i]); px = x + R * rho * cos(th); py = cy + R * rho * sin(th); c = K4 + 0.1 * (1 - rho); b = 0.35 + 0.5 * (1 - rho) + (rho > 0.93 ? 0.5 : 0); }
    else if (v < 0.75) { const k = floor(r1[i] * 12), a = k * TAU / 12 + lt * 0.12, u = R * 1.3 + r2[i] * 0.14; px = x + u * cos(a); py = cy + u * sin(a); c = K4; b = 0.55 * (1 - r2[i]); }
    else { px = (r1[i] * 2 - 1) * A * 1.05; py = -1 + pow(r2[i], 2) * 0.9; c = K5; b = 0.05 + 0.18 * (1 - r2[i]) * rise; }
    o.x[i] = px; o.y[i] = py; o.c[i] = c; o.b[i] = b; o.s[i] = s;
  }
}

// Little hearts drifting up and fading (count of them), pixels i0 .. i0+cnt-1.
function floatHearts(o, i0, cnt, r, { lt, A, count }) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + cnt; i++) {
    const k = floor(r0[i] * count), hx = (hash(k + 3) * 2 - 1) * A * 0.85, f = fract(lt * 0.11 + hash(k + 11));
    const sc = 0.0045 * (0.8 + 0.5 * hash(k + 5)), th = r1[i] * TAU, s3 = sin(th);
    const out = r2[i] < 0.5, rho = out ? 1 : sqrt(r3[i]);
    o.x[i] = hx + 0.05 * sin(lt * 0.7 + k) + 16 * s3 * s3 * s3 * sc * rho;
    o.y[i] = -0.65 + f * 1.75 + (13 * cos(th) - 5 * cos(2 * th) - 2 * cos(3 * th) - cos(4 * th)) * sc * rho;
    o.c[i] = K2; o.b[i] = (out ? 0.9 : 0.4) * sin(PI * f); o.s[i] = 0.6 + 0.6 * r4[i];
  }
}

// Soft grass with a few little flowers below y = floor.
function grassFill(o, i0, cnt, r, { t, A, floor: F }) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + cnt; i++) {
    const x = (r1[i] * 2 - 1) * A * 1.05, d = pow(r3[i], 1.6) * (1.05 + F);
    let c = K3, b = 0.08 + 0.2 * (1 - d) * r2[i], y = F - d;
    if (r0[i] > 0.93) { c = r0[i] > 0.965 ? K2 : K4; b = 0.8; y = F - 0.02 - r3[i] * 0.25; }
    else if (r0[i] < 0.25) { y = F + r2[i] * 0.05; b = 0.4; }
    o.x[i] = x + (y > F ? 0.01 * sin(t * 1.2 + x * 5) : 0); o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = 0.5 + 0.6 * r4[i];
  }
}

// The street under the bus: road, sliding dashes, little houses and trees going past, a few stars.
function streetFill(o, i0, cnt, r, { t, lt, A }) {
  const [r0, r1, r2, r3, r4] = r;
  const W = A * 1.2, wrap = (v) => v - 2 * W * floor((v + W) / (2 * W));
  const road = -0.47;
  for (let i = i0; i < i0 + cnt; i++) {
    let x, y, c, b, s = 0.5 + 0.6 * r4[i];
    const v = r0[i];
    if (v < 0.12) { x = (r1[i] * 2 - 1) * W; y = road - r2[i] * 0.012; c = K1; b = 0.5; }
    else if (v < 0.24) { // dashes in the middle of the road
      const k = floor(r1[i] * 14), xx = wrap(k * (2 * W / 14) - lt * 0.75) + r2[i] * 0.1;
      x = xx; y = road - 0.2 + (r3[i] - 0.5) * 0.015; c = K6; b = 0.55;
    } else if (v < 0.32) { x = (r1[i] * 2 - 1) * W; y = road - 0.42 - r2[i] * 0.01; c = K1; b = 0.35; }
    else if (v < 0.78) { // houses and trees sliding by behind
      const k = floor(r1[i] * 9), hx = wrap(k * (2 * W / 9) - lt * 0.22), h = 0.16 + 0.08 * hash(k), u = r2[i], w = r3[i];
      if (k % 3 === 2) { // tree
        if (u < 0.25) { x = hx + (w - 0.5) * 0.03; y = road + 0.1 + u * 0.4 * h; c = K1; }
        else { const th = w * TAU, rho = sqrt(u); x = hx + 0.1 * rho * cos(th); y = road + 0.1 + h + 0.09 * rho * sin(th); c = K3; }
        y += 0.0; b = 0.32;
      } else if (u < 0.65) { x = hx + (w - 0.5) * 0.24; y = road + 0.1 + (u / 0.65) * h; c = K5; b = (w < 0.03 || w > 0.97) ? 0.45 : 0.14; }
      else { const q = (u - 0.65) / 0.35; x = hx + (w - 0.5) * 0.3 * (1 - q); y = road + 0.1 + h + q * 0.12; c = k % 2 ? K2 : K1; b = 0.3; }
      y += 0.0;
    } else { const tw = 0.5 + 0.5 * sin(t * (0.5 + r2[i]) + r1[i] * 30); x = (r1[i] * 2 - 1) * A * 1.05; y = 0.35 + r3[i] * 0.7; c = K6; b = 0.05 + 0.3 * tw * tw; }
    o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
  }
}

// Sky behind the house: stars, a sun or moon (or both taking turns), and a soft hill.
function homeSky(o, i0, cnt, r, { t, lt, A, kind, period, floor: F }) {
  const [r0, r1, r2, r3, r4] = r;
  let sa, night;
  if (kind === 'cycle') { sa = PI / 2 - 0.9 + TAU * lt / period; night = 0.5 - 0.5 * cos(TAU * lt / period); }
  else if (kind === 'moon') { sa = -PI / 2; night = 1; }
  else { sa = PI / 2 - 0.55; night = 0; }
  const bodyAt = (a) => [0.95 * min(A, 1.5) * cos(a), F + 1.25 * sin(a)];
  for (let i = i0; i < i0 + cnt; i++) {
    let x, y, c, b, s = 0.5 + 0.6 * r4[i];
    const v = r0[i];
    if (v < 0.3) { // sun (first 18%) or moon
      const sun = v < 0.18, a = sun ? sa : sa + PI, [cx, cy0] = kind === 'moon' && !sun ? [-0.62 * min(A, 1.5), 0.55] : bodyAt(a);
      const cy = cy0, R = sun ? 0.16 : 0.12, th = r1[i] * TAU, rho = sqrt(r2[i]);
      if (sun && r3[i] < 0.3) { const k = floor(r1[i] * 10), aa = k * TAU / 10 + lt * 0.15, u = R * 1.35 + r2[i] * 0.1; x = cx + u * cos(aa); y = cy + u * sin(aa); b = 0.45 * (1 - r2[i]); }
      else { x = cx + R * rho * cos(th); y = cy + R * rho * sin(th); b = 0.35 + 0.5 * (1 - rho) + (rho > 0.93 ? 0.45 : 0); }
      c = sun ? K4 : K6;
      const show = kind === 'sun' ? (sun ? 1 : 0) : kind === 'moon' ? (sun ? 0 : 1) : smooth(F + 0.05, F + 0.35, cy);
      b *= show;
    } else if (v < 0.72) { const tw = 0.5 + 0.5 * sin(t * (0.6 + r2[i] * 1.4) + r1[i] * 50); x = (r1[i] * 2 - 1) * A * 1.05; y = F + 0.1 + r3[i] * (1.05 - F); c = r4[i] < 0.7 ? K6 : K4; b = (0.04 + 0.45 * tw * tw) * (0.15 + 0.85 * night); }
    else { // hill
      x = (r1[i] * 2 - 1) * A * 1.05; const top = F + 0.03 * cos(x * 1.3), d = pow(r3[i], 1.5) * (top + 1.05);
      y = top - d; c = r2[i] > 0.94 ? (r2[i] > 0.97 ? K2 : K4) : K3; b = r2[i] > 0.94 ? 0.8 : (d < 0.02 ? 0.5 : 0.12 + 0.25 * (1 - d));
    }
    o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
  }
}

export const SCENES = {
  dust: {
    describe: 'Faint pixels scattered across the whole screen, twinkling and drifting. Good for intros, outros and quiet gaps.',
    params: { brightness: 1 },
    fill(o, n, { t, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      for (let i = 0; i < n; i++) {
        o.x[i] = (r0[i] * 2 - 1) * A * 1.05 + 0.05 * sin(t * 0.13 * (0.5 + r2[i]) + r3[i] * TAU);
        o.y[i] = (r1[i] * 2 - 1) * 1.05 + 0.05 * cos(t * 0.11 * (0.5 + r3[i]) + r2[i] * TAU);
        const tw = 0.5 + 0.5 * sin(t * (0.6 + r4[i] * 1.6) + r0[i] * 40);
        o.b[i] = (0.12 + 0.5 * tw * tw) * p.brightness;
        o.c[i] = r2[i];
        o.s[i] = 0.5 + r3[i] * 0.9;
      }
    },
  },

  eye: {
    describe: 'A big almond eye with lashes. With close:true it starts open and gently closes ("close your eyes"). close:false stays open.',
    params: { size: 1, close: true, closeAt: 0.4, closeTime: 2.2 },
    fill(o, n, { t, lt, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = 0.9 * p.size;
      const open = p.close ? 1 - smooth(p.closeAt, p.closeAt + p.closeTime, lt) : 1;
      const up = (u) => (-0.08 + 0.5 * open) * S * (1 - u * u);
      const lo = (u) => (-0.08 - 0.2 * open) * S * (1 - u * u);
      const bob = 0.012 * sin(t * 1.1);
      const LASH = 11;
      for (let i = 0; i < n; i++) {
        const k = r0[i];
        let x, y, b, c, s = 0.6 + r3[i] * 0.7;
        if (k < 0.36) { // upper lid
          const u = r1[i] * 2 - 1;
          x = u * S; y = up(u) + (r2[i] - 0.5) * 0.014; b = 1; c = 0.45 + 0.25 * abs(u);
        } else if (k < 0.52) { // lower lid
          const u = r1[i] * 2 - 1;
          x = u * S; y = lo(u) + (r2[i] - 0.5) * 0.01; b = 0.55 * (0.3 + 0.7 * open) + 0.15; c = 0.4;
        } else if (k < 0.8) { // iris + pupil
          const rho = sqrt(r1[i]) * 0.24 * S, ph = r2[i] * TAU + lt * 0.2;
          x = rho * cos(ph); y = rho * sin(ph);
          const u = x / S;
          y = max(lo(u), min(up(u), y));
          const edge = rho / (0.24 * S);
          const pupil = edge < 0.38 ? 0.15 : 1;
          b = (0.25 + 0.75 * pow(edge, 1.5)) * pupil * (0.15 + 0.85 * open);
          c = 0.7 + 0.3 * edge;
        } else { // lashes, curling from up (open) to down (closed)
          const j = floor(r1[i] * LASH);
          const uj = (j / (LASH - 1)) * 1.5 - 0.75;
          const bx = uj * S, by = up(uj);
          const aDown = -PI / 2 + uj * 0.7, aUp = PI / 2 - uj * 0.9;
          const sAlong = r2[i];
          const a = aDown + (aUp - aDown) * open + sAlong * 0.5 * Math.sign(uj || 0.01) * (open > 0.5 ? -1 : 1);
          const len = 0.17 * S * (1 - 0.45 * abs(uj));
          x = bx + cos(a) * len * sAlong; y = by + sin(a) * len * sAlong; b = 0.85; c = 0.55;
        }
        o.x[i] = x; o.y[i] = y + bob; o.b[i] = b; o.c[i] = c; o.s[i] = s;
        void r4;
      }
    },
  },

  breeze: {
    describe: 'Flowing ribbons of wind streaming left to right across the screen. "Feel the air", breeze, whispers, freedom. Raise intensity for choruses.',
    params: { lines: 16, speed: 0.11, amp: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const L = p.lines, amp = p.amp * (0.8 + 0.2 * intensity);
      for (let i = 0; i < n; i++) {
        const j = floor(r0[i] * L);
        const u = fract(r1[i] + lt * p.speed * (0.6 + 0.8 * r2[i]) * (0.8 + 0.2 * intensity));
        const x = (u * 2.4 - 1.2) * A;
        const ph = j * 1.7;
        const yb = ((j + 0.5) / L * 2 - 1) * 0.78;
        const y = yb + amp * (0.14 * sin(x * 1.5 + t * 0.8 + ph) + 0.05 * sin(x * 3.7 - t * 1.3 + ph * 2)) + (r3[i] - 0.5) * 0.02;
        o.x[i] = x; o.y[i] = y;
        o.b[i] = pow(sin(PI * u), 0.8) * (0.35 + 0.65 * (0.5 + 0.5 * sin(x * 2 - t * 2.2 + ph)));
        o.c[i] = (j / L) * 0.55 + 0.25 * u;
        o.s[i] = 0.55 + 0.8 * r4[i];
      }
    },
  },

  breath: {
    describe: 'A glowing ring that slowly grows and shrinks like breathing in and out, with pixels flowing inside it. Calm, slow, meditative lines.',
    params: { period: 7.8, size: 1 },
    fill(o, n, { lt, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const ph = sin(TAU * lt / p.period - PI / 2);
      const R = (0.42 + 0.14 * ph) * p.size;
      for (let i = 0; i < n; i++) {
        const k = r0[i];
        let rad, th, b, c;
        if (k < 0.42) { rad = R * (1 + (r2[i] - 0.5) * 0.035); th = r1[i] * TAU + lt * 0.12; b = 1; c = 0.55; }
        else if (k < 0.8) {
          const f = pow(r2[i], 0.7);
          rad = R * (0.08 + 0.85 * f); th = r3[i] * TAU - lt * 0.1 + f * 2.2; b = 0.25 + 0.25 * f; c = 0.25 + 0.35 * f;
        } else {
          const ring = floor(r1[i] * 3);
          rad = R * (1.25 + ring * 0.28) * (1 + 0.06 * ph * (ring + 1)) + (r2[i] - 0.5) * 0.01;
          th = r3[i] * TAU + lt * 0.05 * (ring % 2 ? 1 : -1);
          b = 0.3 * (1 - ring / 3.2); c = 0.7 + ring * 0.08;
        }
        o.x[i] = rad * cos(th); o.y[i] = rad * sin(th); o.b[i] = b; o.c[i] = c; o.s[i] = 0.6 + 0.8 * r4[i];
      }
    },
  },

  flower: {
    describe: 'A flower that grows from the ground: stem first, then petals open. "Grow", bloom, peaceful, gentle, nature.',
    params: { petals: 7, grow: 4.5, size: 1 },
    fill(o, n, { t, lt, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const g = smooth(0, p.grow, lt);
      const sg = clamp01(g / 0.45), pg = smooth(0.3, 1, g);
      const S = p.size, cy = 0.15;
      const P = p.petals;
      for (let i = 0; i < n; i++) {
        const k = r0[i];
        let x, y, b, c, s = 0.6 + 0.8 * r4[i];
        if (k < 0.1) { // stem
          const u = r1[i];
          y = -1.1 + u * (cy + 1.1) * sg; x = 0.05 * sin(u * 3 + t * 0.5) * u + (r2[i] - 0.5) * 0.012;
          b = 0.55; c = 0.12;
        } else if (k < 0.18) { // two leaves
          const side = r1[i] < 0.5 ? -1 : 1, u = r2[i], w = r3[i] * 2 - 1;
          const L = 0.32 * S * smooth(0.25, 0.6, g), base = -0.5;
          const th = side > 0 ? 0.5 : PI - 0.5;
          const along = u * L, across = w * L * 0.3 * sin(PI * u);
          x = cos(th) * along - sin(th) * across; y = base + sin(th) * along + cos(th) * across;
          b = 0.35 + 0.5 * abs(w); c = 0.2;
        } else if (k < 0.3) { // golden spiral centre
          const idx = floor(r1[i] * 600);
          const rho = 0.1 * S * sqrt(idx / 600) * (0.3 + 0.7 * pg);
          const th = idx * 2.39996 + lt * 0.1;
          x = rho * cos(th); y = cy + rho * sin(th); b = 0.6 + 0.5 * (1 - idx / 600); c = 0.97;
        } else { // petals, two layers
          const layer = r2[i] < 0.6 ? 0 : 1;
          const j = floor(r1[i] * P);
          const th = j * TAU / P + layer * PI / P + lt * 0.04 * (layer ? -1 : 1) + PI / 2;
          const u = r3[i], w = r4[i] * 2 - 1;
          const L = (layer ? 0.27 : 0.5) * S * pg * (1 + 0.04 * sin(t * 2 + j));
          const along = 0.08 * S + u * L, across = w * L * 0.36 * pow(sin(PI * pow(u, 0.75)), 0.7);
          x = cos(th) * along - sin(th) * across; y = cy + sin(th) * along + cos(th) * across;
          b = (0.3 + 0.7 * pow(abs(w), 3) + 0.2 * (1 - u)) * (0.25 + 0.75 * pg);
          c = 0.6 + 0.3 * u + layer * 0.06;
        }
        o.x[i] = x; o.y[i] = y; o.b[i] = b; o.c[i] = c; o.s[i] = s;
      }
    },
  },

  waves: {
    describe: 'A sparkling ocean in perspective with rolling waves to the horizon. Sea, water, flow, waves.',
    params: { height: 1, speed: 1, horizon: 0.25 },
    fill(o, n, { t, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const ROWS = 70, H = p.height * (0.85 + 0.15 * intensity), sp = p.speed;
      for (let i = 0; i < n; i++) {
        if (r0[i] > 0.93) { // stars above the sea
          o.x[i] = (r1[i] * 2 - 1) * A; o.y[i] = p.horizon + 0.04 + r2[i] * 0.9;
          o.b[i] = 0.15 + 0.4 * pow(0.5 + 0.5 * sin(t * (1 + r3[i] * 2) + r4[i] * 30), 3); o.c[i] = 0.9; o.s[i] = 0.7;
          continue;
        }
        const j = floor((r0[i] / 0.93) * ROWS);
        const z = 1 + pow(j / ROWS, 1.6) * 16;
        const gx = (r1[i] * 2 - 1) * A * z * 1.15;
        const h = 0.26 * sin(gx * 0.55 + z * 0.9 - t * 1.2 * sp) + 0.12 * sin(gx * 1.3 - z * 0.5 + t * 0.7 * sp) + 0.05 * sin(gx * 2.9 + z * 2.1 - t * 2.1 * sp);
        o.x[i] = gx / z;
        o.y[i] = p.horizon - (1.35 - h * H) / z;
        const crest = clamp01((h + 0.1) / 0.45);
        o.b[i] = pow(1 / z, 0.45) * (0.25 + 0.9 * crest * crest);
        o.c[i] = 0.15 + 0.6 * crest;
        o.s[i] = 0.5 + 1.1 / sqrt(z) + 0.2 * r2[i];
      }
    },
  },

  mandala: {
    describe: 'Concentric rings of petals turning in opposite directions, perfectly symmetric. Harmony, calm, peace of mind, meditation.',
    params: { rings: 6, size: 1 },
    fill(o, n, { lt, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const folds = [3, 5, 6, 8, 10, 12, 16, 20];
      for (let i = 0; i < n; i++) {
        const ring = floor(pow(r0[i], 0.8) * p.rings);
        const rk = (0.1 + ring * 0.135) * p.size;
        const m = folds[ring % folds.length], dir = ring % 2 ? 1 : -1;
        const th = r1[i] * TAU;
        const spin = dir * lt * 0.06 * (1 + ring * 0.15);
        const petal = abs(cos(m * th / 2 + dir * lt * 0.25));
        const fill = r2[i] < 0.45;
        const rad = fill ? rk + 0.1 * p.size * petal * r3[i] : rk + 0.1 * p.size * petal;
        o.x[i] = rad * cos(th + spin); o.y[i] = rad * sin(th + spin);
        o.b[i] = fill ? 0.25 + 0.3 * petal : 0.6 + 0.4 * petal;
        o.c[i] = (ring / p.rings) * 0.8 + 0.15 * petal;
        o.s[i] = 0.55 + 0.8 * r4[i];
      }
    },
  },

  clouds: {
    describe: 'Puffy clouds drifting across the sky and gently bobbing. Clouds, sky, drifting, dreaming.',
    params: { count: 5, speed: 0.035 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const bx = [-0.9, -0.42, 0.08, 0.55, 0.95], by = [0, 0.32, 0.48, 0.3, 0.02], br = [0.42, 0.55, 0.65, 0.52, 0.38];
      const span = 2 * A + 1.6;
      for (let i = 0; i < n; i++) {
        if (r0[i] > 0.94) { // tiny sparkles in the sky
          o.x[i] = (r1[i] * 2 - 1) * A; o.y[i] = (r2[i] * 2 - 1);
          o.b[i] = 0.1 + 0.3 * pow(0.5 + 0.5 * sin(t * 1.3 + r3[i] * 50), 4); o.c[i] = 0.85; o.s[i] = 0.6;
          continue;
        }
        const j = floor((r0[i] / 0.94) * p.count);
        const sc = 0.22 + 0.08 * ((j * 7) % 3);
        const cx = fract(j * 0.37 + 0.1 + lt * p.speed * (0.7 + 0.3 * (j % 3))) * span - span / 2;
        const cy = 0.6 - (j % 3) * 0.42 + 0.05 * sin(lt * 0.7 + j * 2);
        const kb = floor(r1[i] * 5);
        const rad = sqrt(r2[i]) * br[kb] * sc, th = r3[i] * TAU;
        let py = by[kb] * sc + rad * sin(th);
        if (py < -0.12 * sc) py = -0.12 * sc - (py + 0.12 * sc) * 0.15;
        o.x[i] = cx + bx[kb] * sc + rad * cos(th); o.y[i] = cy + py;
        const edge = rad / (br[kb] * sc);
        o.b[i] = 0.25 + 0.75 * edge * edge; o.c[i] = 0.65 + 0.3 * r4[i]; o.s[i] = 0.6 + 0.7 * r4[i];
      }
    },
  },

  grass: {
    describe: 'A field of grass blades swaying above the ground, with fireflies. Ground, earth, feet, toes, nature, summer.',
    params: { blades: 170, wind: 1 },
    fill(o, n, { t, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const y0 = -0.5;
      for (let i = 0; i < n; i++) {
        const k = r0[i];
        if (k < 0.68) {
          const j = floor(r1[i] * p.blades);
          const bx = (hash(j) * 2 - 1) * A * 1.05, h = 0.14 + 0.34 * hash(j + 0.5), lean = (hash(j + 0.25) - 0.5) * 0.1;
          const u = r2[i];
          const sway = (0.07 * sin(t * 1.4 + bx * 2.3) + 0.03 * sin(t * 2.7 + bx * 5)) * p.wind;
          o.x[i] = bx + (sway + lean) * u * u + (r3[i] - 0.5) * 0.006 * (1 - u);
          o.y[i] = y0 + u * h; o.b[i] = 0.25 + 0.75 * u; o.c[i] = 0.18 + 0.3 * u; o.s[i] = 0.6 + 0.6 * r4[i];
        } else if (k < 0.9) {
          const d = r1[i];
          o.x[i] = (r2[i] * 2 - 1) * A; o.y[i] = y0 - 0.55 * d * d;
          o.b[i] = 0.12 + 0.12 * (1 - d); o.c[i] = 0.08; o.s[i] = 0.5 + 0.5 * r4[i];
        } else {
          o.x[i] = (r1[i] * 2 - 1) * A * 0.95 + 0.12 * sin(t * 0.4 + r3[i] * 9);
          o.y[i] = y0 + 0.1 + r2[i] * 0.75 + 0.06 * sin(t * 0.7 + r4[i] * 9);
          o.b[i] = 0.1 + 1.1 * pow(0.5 + 0.5 * sin(t * 1.8 + r3[i] * 20), 6); o.c[i] = 0.96; o.s[i] = 1.4;
        }
      }
    },
  },

  moon: {
    describe: 'A full moon over a still lake, its reflection shimmering on the water, stars above. Stillness, night, quiet, peace.',
    params: { size: 1 },
    fill(o, n, { t, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const R = 0.2 * p.size, mx = 0, my = 0.42, yh = -0.12;
      for (let i = 0; i < n; i++) {
        const k = r0[i];
        let x, y, b, c, s = 0.6 + 0.6 * r4[i];
        if (k < 0.34) {
          const rho = sqrt(r1[i]) * R, th = r2[i] * TAU;
          x = mx + rho * cos(th); y = my + rho * sin(th);
          b = (0.45 + 0.55 * pow(rho / R, 3)) * (0.82 + 0.18 * sin(x * 31) * sin(y * 23)); c = 0.88;
        } else if (k < 0.4) {
          const rho = R * (1.25 + 0.5 * r1[i]), th = r2[i] * TAU;
          x = mx + rho * cos(th); y = my + rho * sin(th); b = 0.18 * (1 - r1[i]); c = 0.8;
        } else if (k < 0.62) {
          const d = r1[i];
          const w = 0.05 + d * 0.28;
          y = yh - 0.02 - d * 0.85; x = mx + (r2[i] * 2 - 1) * w + 0.025 * sin(d * 40 - t * 1.4);
          b = (0.2 + 0.8 * pow(0.5 + 0.5 * sin(d * 70 - t * 2.2 + r3[i] * 2), 3)) * (1 - d * 0.6); c = 0.85;
        } else if (k < 0.7) {
          x = (r1[i] * 2 - 1) * A; y = yh + (r2[i] - 0.5) * 0.004; b = 0.3; c = 0.45;
        } else if (k < 0.86) {
          const d = r1[i];
          x = (r2[i] * 2 - 1) * A; y = yh - 0.05 - 0.9 * d * d + 0.008 * sin(x * 8 + t);
          b = 0.06 + 0.12 * pow(0.5 + 0.5 * sin(x * 12 - t * 0.8 + d * 30), 2); c = 0.3;
        } else {
          x = (r1[i] * 2 - 1) * A; y = yh + 0.05 + r2[i] * 1.0;
          b = 0.1 + 0.55 * pow(0.5 + 0.5 * sin(t * (0.8 + r3[i] * 2) + r4[i] * 40), 4); c = 0.95; s = 0.7;
        }
        o.x[i] = x; o.y[i] = y; o.b[i] = b; o.c[i] = c; o.s[i] = s;
      }
    },
  },

  globe: {
    describe: 'A spinning world made of dots with an orbiting ring. Set loud (0..1) to make it shake with the music. World, big, everything.',
    params: { loud: 0, size: 1 },
    fill(o, n, { lt, r, p, audio }) {
      const [r0, r1, r2, r3, r4] = r;
      const R = 0.55 * p.size, tilt = 0.42, ct = cos(tilt), st = sin(tilt);
      const shake = p.loud * (0.3 + audio.bass * 0.9);
      for (let i = 0; i < n; i++) {
        let x, y, b, c;
        if (r0[i] < 0.8) {
          let Y = r1[i] * 2 - 1;
          if (r3[i] < 0.45) Y = Math.round(Y * 9) / 9; // latitude lines
          const lon = r2[i] * TAU + lt * 0.3, cl = sqrt(1 - Y * Y);
          const X = cl * cos(lon), Z = cl * sin(lon);
          const Y2 = Y * ct - Z * st, Z2 = Y * st + Z * ct;
          const rr = R * (1 + shake * 0.12 * (r4[i] - 0.5));
          x = X * rr; y = Y2 * rr;
          b = Z2 > 0 ? 0.25 + 0.85 * Z2 : 0.08; c = 0.25 + 0.5 * (Y + 1) / 2;
        } else {
          const a = r1[i] * TAU + lt * 0.45, rad = R * (1.45 + 0.25 * r2[i]);
          x = rad * cos(a); y = rad * sin(a) * 0.22 - 0.02;
          const behind = sin(a) > 0 && abs(x) < R;
          b = behind ? 0.05 : 0.35 + 0.4 * r3[i]; c = 0.85;
        }
        o.x[i] = x; o.y[i] = y; o.b[i] = b; o.c[i] = c; o.s[i] = 0.55 + 0.8 * r4[i];
      }
    },
  },

  heart: {
    describe: 'A glowing heart that gently swells, like a slow heartbeat. Love, heart, strong, warmth.',
    params: { size: 1 },
    fill(o, n, { lt, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const sc = (0.55 / 17) * p.size * (1 + 0.035 * Math.sin(lt * 1.6));
      for (let i = 0; i < n; i++) {
        const th = r1[i] * TAU;
        const s3 = sin(th);
        const hx = 16 * s3 * s3 * s3;
        const hy = 13 * cos(th) - 5 * cos(2 * th) - 2 * cos(3 * th) - cos(4 * th);
        const outline = r0[i] < 0.45;
        const f = outline ? 1 + (r2[i] - 0.5) * 0.03 : sqrt(r2[i]);
        o.x[i] = hx * f * sc; o.y[i] = (hy * f + 2.5) * sc;
        o.b[i] = outline ? 1 : 0.2 + 0.45 * f;
        o.c[i] = 0.78 + 0.22 * f * (0.7 + 0.3 * r3[i]);
        o.s[i] = 0.6 + 0.8 * r4[i];
      }
    },
  },

  text: {
    describe: 'Pixels spell out a word or number. Use text:"HELLO", or words:["1","2","3"] with every:0.8 to step through several. Use sparingly, for a lyric that names something hard to draw.',
    params: { text: '', words: null, every: 1, size: 1.6 },
    fill(o, n, { lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const list = p.words && p.words.length ? p.words : [p.text || ' '];
      const idx = Math.max(0, Math.min(list.length - 1, floor(lt / p.every)));
      const e = idx > 0 ? smooth(0, Math.min(0.45, p.every * 0.6), lt - idx * p.every) : 1;
      const A2 = sampleText(list[idx]), B2 = idx > 0 ? sampleText(list[idx - 1]) : A2;
      const fit = (T) => Math.min(0.8 * p.size, (A * 0.85) / Math.max(0.01, T.half));
      const fa = fit(A2), fb = fit(B2);
      for (let i = 0; i < n; i++) {
        const ja = floor(r1[i] * A2.count), jb = floor(r1[i] * B2.count);
        const ax = A2.pts[ja * 2] * fa, ay = A2.pts[ja * 2 + 1] * fa;
        const bx = B2.pts[jb * 2] * fb, by = B2.pts[jb * 2 + 1] * fb;
        o.x[i] = bx + (ax - bx) * e + (r2[i] - 0.5) * 0.006;
        o.y[i] = by + (ay - by) * e + (r3[i] - 0.5) * 0.006;
        o.b[i] = r0[i] < 0.85 ? 0.9 : 0.3; o.c[i] = 0.55 + 0.4 * r4[i]; o.s[i] = 0.6 + 0.7 * r4[i];
      }
    },
  },

  galaxy: {
    describe: 'A slowly turning spiral galaxy with a bright core. Big endings, dreams, the universe, outros.',
    params: { arms: 3, size: 1, spin: 0.15 },
    fill(o, n, { lt, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      for (let i = 0; i < n; i++) {
        let x, y, b, c;
        if (r0[i] < 0.88) {
          const arm = floor(r1[i] * p.arms);
          const rr = (pow(r2[i], 0.7) * 0.95 + (r4[i] - 0.5) * 0.06) * p.size;
          const th = arm * TAU / p.arms + rr * 4.5 + lt * p.spin + (r3[i] - 0.5) * 0.55 * (1 - rr * 0.5);
          x = rr * cos(th); y = rr * sin(th) * 0.8; b = 0.25 + 0.75 * (1 - rr); c = rr;
        } else {
          const rho = 0.09 * r2[i] * r2[i] * p.size, th = r3[i] * TAU;
          x = rho * cos(th); y = rho * sin(th) * 0.8; b = 1.1; c = 0.95;
        }
        o.x[i] = x; o.y[i] = y; o.b[i] = b; o.c[i] = c; o.s[i] = 0.55 + 0.8 * r4[i];
      }
    },
  },

  // ---------- cartoon scenes (first used by "I Didn't Fart") ----------

  gas: {
    describe: 'A wobbly gas cloud puffs out and floats up, with wavy stink lines above it. Farts, smells, "the air goes bad". x/y move where it puffs from, drift makes it roll sideways (bouncing off the edges), color picks the palette colour (0..1).',
    params: { x: 0, y: -0.45, size: 1, puff: 1.2, drift: 0, lines: 3, color: 0.83 },
    fill(o, n, { lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size;
      const g = 1 - pow(1 - clamp01(lt / p.puff), 3);
      let cx = p.x + p.drift * lt;
      const lim = max(0.05, A - 0.4 * S);
      { const span = 2 * lim, u = ((cx + lim) % (2 * span) + 2 * span) % (2 * span); cx = (u < span ? u : 2 * span - u) - lim; }
      const cy = p.y + 0.22 * S * g + 0.03 * sin(lt * 1.4);
      const K = 7, lines = max(1, p.lines);
      for (let i = 0; i < n; i++) {
        let x, y, b, c;
        if (r0[i] < 0.8) {
          const j = floor((r0[i] / 0.8) * K);
          const a = j * TAU / (K - 1) + 0.5 + 0.15 * sin(lt * 0.9 + j);
          const dist = j === 0 ? 0 : 0.2 * S * g;
          const rad = (j === 0 ? 0.21 : 0.12 + 0.025 * (j % 3)) * S * g * (1 + 0.1 * sin(lt * 2.3 + j * 1.9));
          const px = cx + cos(a) * dist * 1.25, py = cy + sin(a) * dist * 0.75;
          const th = r1[i] * TAU, edge = r2[i] < 0.5;
          const rho = edge ? 1 + (r3[i] - 0.5) * 0.05 : sqrt(r3[i]);
          const wob = 1 + 0.07 * sin(th * 5 + lt * 3 + j);
          x = px + rad * rho * wob * cos(th); y = py + rad * rho * wob * sin(th) * 0.85;
          b = edge ? 0.95 : 0.2 + 0.35 * rho; c = p.color + 0.08 * (r4[i] - 0.5);
        } else {
          const j = floor(((r0[i] - 0.8) / 0.2) * lines);
          const u = r1[i], L = 0.42 * S * smooth(0.2, 1.4, lt / p.puff);
          x = cx + (j - (lines - 1) / 2) * 0.16 * S + 0.035 * S * sin(u * 11 - lt * 5 + j * 2);
          y = cy + 0.3 * S * g + u * L + (r2[i] - 0.5) * 0.01;
          b = (1 - u) * (0.35 + 0.65 * pow(0.5 + 0.5 * sin(u * 18 - lt * 7 + j), 2)); c = p.color - 0.05;
        }
        o.x[i] = x; o.y[i] = y; o.b[i] = b; o.c[i] = c; o.s[i] = 0.6 + 0.8 * r4[i];
      }
    },
  },

  face: {
    describe: 'A cartoon face. eyes: "normal", "wide" or "closed"; mouth: "smile", "o", "flat", "laugh" or "whistle"; shake 0..1 shakes the head "no"; nose:"wrinkle" scrunches the nose; halo:true for innocence; sweat:true adds a nervous drop; hands:true holds two open hands out ("hands held apart"). Faces, noses, eyes, shock, laughing, denying.',
    params: { size: 1, eyes: 'normal', mouth: 'smile', shake: 0, nose: 'normal', halo: false, sweat: false, hands: false },
    fill(o, n, { lt, r, p }) {
      const S = p.size * (p.hands ? 0.85 : 1);
      const shake = p.shake * sin(lt * 7);
      const bounce = p.mouth === 'laugh' ? 0.035 * abs(sin(lt * 6)) : 0.012 * sin(lt * 1.2);
      let parts = place(faceParts(p, lt), { x: 0.09 * shake * S, y: bounce + (p.hands ? 0.08 : 0), s: S, rot: -0.16 * shake });
      if (p.hands) {
        for (const fx of [-1, 1]) parts = parts.concat(place(handParts(lt), { x: fx * 0.78, y: -0.25, s: 0.75, fx, rot: fx * 0.12 * sin(lt * 2) }));
      }
      drawParts(o, n, r, parts);
    },
  },

  point: {
    describe: 'A cartoon hand pointing its finger. dir: "right", "left", "swap" (points left, then turns right, left, ... every `every` seconds), "both" (two hands pointing outwards), or "in" (`count` hands around the edge all pointing at a little face in the middle: blaming, pointing fingers).',
    params: { dir: 'swap', every: 1.6, count: 6, size: 1 },
    fill(o, n, { lt, A, r, p }) {
      const jab = 0.05 * pow(sin(lt * 4), 2);
      let parts = [];
      if (p.dir === 'in') {
        const N = max(2, p.count);
        for (let j = 0; j < N; j++) {
          const a = j * TAU / N + PI / 2 + 0.1 * sin(lt * 0.6);
          const R = 0.82 - 0.06 * pow(sin(lt * 4 + j), 2);
          parts = parts.concat(place(pointParts(), { x: cos(a) * R * min(A, 1.25), y: sin(a) * R * 0.95, rot: a + PI, s: 0.48 * p.size }));
        }
        parts = parts.concat(place(faceParts({ eyes: 'wide', mouth: 'o', sweat: true }, lt), { s: 0.38 * p.size, x: 0.02 * sin(lt * 7), y: 0 }));
      } else if (p.dir === 'both') {
        for (const fx of [-1, 1]) parts = parts.concat(place(pointParts(), { x: fx * (0.12 + jab), y: 0, fx, s: 0.85 * p.size }));
      } else {
        let f = p.dir === 'left' ? -1 : 1;
        if (p.dir === 'swap') {
          const k = floor(lt / p.every), u = lt - k * p.every, sg = k % 2 ? 1 : -1;
          f = k === 0 ? -1 : -sg + 2 * sg * smooth(0, 0.35, u);
        }
        parts = place(pointParts(), { x: f * (jab - 0.05), y: 0.02 * sin(lt * 1.5), fx: f, s: 1.15 * p.size });
      }
      drawParts(o, n, r, parts);
    },
  },

  dog: {
    describe: 'A cartoon dog trotting on the spot and wagging its tail, with a little gas cloud behind it (gas:false to remove it). Dogs, pets, "must have been the dog".',
    params: { size: 1, gas: true },
    fill(o, n, { lt, r, p }) {
      const wag = 2.1 + 0.55 * sin(lt * 9);
      const leg = (ph) => 0.05 * sin(lt * 6 + ph);
      const tx = -0.3 + 0.2 * cos(wag), ty = 0.06 + 0.2 * sin(wag);
      let parts = [
        { k: 'circ', x: 0, y: 0, rx: 0.32, ry: 0.18, c: 0.5, fill: 0.4 },
        { k: 'circ', x: -0.06, y: 0.05, rx: 0.08, ry: 0.06, c: 0.42, fill: 0.85 },
        { k: 'circ', x: 0.38, y: 0.22, rx: 0.15, ry: 0.14, c: 0.5, fill: 0.4 },
        { k: 'circ', x: 0.53, y: 0.16, rx: 0.09, ry: 0.06, c: 0.55, fill: 0.4 },
        { k: 'circ', x: 0.61, y: 0.19, rx: 0.028, c: 0.12, fill: 0.9, b: 1.2, wt: 0.12 },
        { k: 'circ', x: 0.43, y: 0.27, rx: 0.024, c: 1, fill: 0.9, b: 1.1, wt: 0.1 },
        { k: 'circ', x: 0.3, y: 0.2, rx: 0.05, ry: 0.12, c: 0.33, fill: 0.6, rot: 0.35 + 0.15 * sin(lt * 3) },
        { k: 'rect', x: 0.27, y: 0.12, w: 0.04, h: 0.15, c: 0.33, fill: 0.3, rot: -0.5 },
        { k: 'arc', x: 0.54, y: 0.13, rx: 0.05, ry: 0.03, a0: PI * 1.1, a1: PI * 1.9, w: 0.012, c: 0.33, wt: 0.06 },
        { k: 'line', x1: -0.3, y1: 0.06, x2: tx, y2: ty, w: 0.045, c: 0.5 },
      ];
      for (const [lx, ph] of [[0.22, 0], [0.15, PI], [-0.17, PI], [-0.24, 0]]) {
        parts.push({ k: 'line', x1: lx, y1: -0.1, x2: lx + leg(ph), y2: -0.38, w: 0.05, c: 0.48 });
      }
      if (p.gas) parts = parts.concat(gasPuff(-0.55, -0.02, 1.1, lt));
      drawParts(o, n, r, place(parts, { x: 0.1, y: 0.05 + 0.012 * abs(sin(lt * 6)), s: 1.15 * p.size }));
    },
  },

  chair: {
    describe: 'A cartoon chair rocking and creaking, with a little gas cloud puffing out of the seat (gas:false to remove it). Chairs, furniture, sitting, "must have been the chair".',
    params: { size: 1, gas: true },
    fill(o, n, { lt, r, p }) {
      let parts = [
        { k: 'rect', x: 0, y: 0.26, w: 0.5, h: 0.44, c: 0.33, fill: 0.3 },
        { k: 'line', x1: -0.1, y1: 0.06, x2: -0.1, y2: 0.46, w: 0.03, c: 0.4 },
        { k: 'line', x1: 0.1, y1: 0.06, x2: 0.1, y2: 0.46, w: 0.03, c: 0.4 },
        { k: 'rect', x: 0, y: -0.04, w: 0.62, h: 0.1, c: 0.5, fill: 0.5 },
        { k: 'line', x1: -0.27, y1: -0.09, x2: -0.3, y2: -0.52, w: 0.04, c: 0.33 },
        { k: 'line', x1: 0.27, y1: -0.09, x2: 0.3, y2: -0.52, w: 0.04, c: 0.33 },
        { k: 'line', x1: -0.19, y1: -0.09, x2: -0.2, y2: -0.42, w: 0.03, c: 0.25 },
        { k: 'line', x1: 0.19, y1: -0.09, x2: 0.2, y2: -0.42, w: 0.03, c: 0.25 },
      ];
      if (p.gas) parts = parts.concat(gasPuff(0.48, 0.05, 1, lt));
      drawParts(o, n, r, place(parts, { x: -0.05, y: 0.02, s: 1.15 * p.size, rot: 0.07 * sin(lt * 4.5) }));
    },
  },

  couch: {
    describe: 'A cartoon couch bouncing on its little legs, with a gas cloud rising from the cushions (gas:false to remove it). Couch, sofa, living room, "blame the couch".',
    params: { size: 1, gas: true },
    fill(o, n, { lt, r, p }) {
      let parts = [
        { k: 'rect', x: 0, y: 0.14, w: 0.96, h: 0.32, c: 0.33, fill: 0.35 },
        { k: 'rect', x: 0, y: -0.13, w: 1.12, h: 0.22, c: 0.3, fill: 0.35 },
        { k: 'rect', x: -0.24, y: 0.01, w: 0.46, h: 0.08, c: 0.5, fill: 0.45 },
        { k: 'rect', x: 0.24, y: 0.01, w: 0.46, h: 0.08, c: 0.5, fill: 0.45 },
        { k: 'circ', x: -0.56, y: -0.03, rx: 0.09, ry: 0.2, c: 0.42, fill: 0.4 },
        { k: 'circ', x: 0.56, y: -0.03, rx: 0.09, ry: 0.2, c: 0.42, fill: 0.4 },
        { k: 'line', x1: -0.45, y1: -0.24, x2: -0.47, y2: -0.33, w: 0.035, c: 0.25 },
        { k: 'line', x1: 0.45, y1: -0.24, x2: 0.47, y2: -0.33, w: 0.035, c: 0.25 },
      ];
      if (p.gas) parts = parts.concat(gasPuff(0.05, 0.42, 1, lt));
      drawParts(o, n, r, place(parts, { y: -0.08 + 0.03 * abs(sin(lt * 4)), s: 1.05 * p.size, rot: 0.02 * sin(lt * 4) }));
    },
  },

  shoe: {
    describe: 'A cartoon sneaker tapping its toe, with stinky gas rising out of it (gas:false to remove it). Shoes, feet, socks, "blame the shoe".',
    params: { size: 1, gas: true },
    fill(o, n, { lt, r, p }) {
      let parts = [
        { k: 'rect', x: 0, y: -0.2, w: 0.84, h: 0.07, c: 1, b: 0.9, fill: 0.3 },
        { k: 'arc', x: -0.02, y: -0.17, rx: 0.4, ry: 0.27, a0: 0, a1: PI, w: 0.025, c: 0.33 },
        { k: 'rect', x: -0.02, y: -0.06, w: 0.66, h: 0.18, c: 0.33, fill: 1, b: 0.8 },
        { k: 'arc', x: 0.3, y: -0.17, rx: 0.1, ry: 0.11, a0: 0, a1: PI / 2, w: 0.02, c: 0.5, wt: 0.15 },
        { k: 'circ', x: -0.24, y: 0.07, rx: 0.1, ry: 0.035, c: 0.2, fill: 0.5, rot: -0.15 },
        { k: 'line', x1: -0.1, y1: 0.04, x2: -0.03, y2: 0.2, w: 0.06, c: 0.5 },
      ];
      for (let k = 0; k < 3; k++) parts.push({ k: 'line', x1: -0.02 + k * 0.08, y1: 0.0 - k * 0.03, x2: 0.05 + k * 0.08, y2: 0.08 - k * 0.03, w: 0.02, c: 1 });
      if (p.gas) parts = parts.concat(gasPuff(-0.2, 0.25, 1.1, lt));
      const tap = 0.12 * pow(max(0, sin(lt * 5)), 2);
      drawParts(o, n, r, place(parts, { y: -0.05, s: 1.2 * p.size, rot: tap }));
    },
  },

  // ---------- summer / tropical scenes (added for Sun on Repeat) ----------
  sun: {
    describe: 'A big glowing sun with slowly turning rays. sea:true sets it low over a calm sea with a shimmering gold path on the water. Sun, summer, gold light, glow, warm days.',
    params: { size: 1, y: 0.12, rays: 18, sea: false },
    fill(o, n, { t, lt, A, r, p, intensity, audio }) {
      const [r0, r1, r2, r3, r4] = r;
      const H = -0.2; // horizon when sea:true
      const R = 0.3 * p.size * (1 + 0.05 * (audio.energy - 0.5));
      const cx = 0, cy = p.sea ? H + R * 0.7 : p.y;
      const seaShare = p.sea ? 0.32 : 0;
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        if (v < seaShare) { // sea with a shimmering path of sunlight
          const d = pow(r2[i], 1.7);
          const y = H - 0.02 - d * (1 + H);
          const row = floor(d * 46);
          const x = (r1[i] * 2 - 1) * A * 1.05 + 0.015 * sin(t * 0.8 + row * 1.7);
          const pathW = R * (0.5 + 2.2 * (H - y));
          const inPath = abs(x - cx) < pathW * (0.7 + 0.3 * sin(row * 2.3 + t * 0.6));
          const sh = 0.5 + 0.5 * sin(row * 3.1 + x * 9 - t * 1.6);
          o.x[i] = x; o.y[i] = y;
          if (inPath) { o.c[i] = 0.78 + 0.22 * r3[i]; o.b[i] = (0.55 + 0.9 * sh * sh) * (1 - 0.5 * abs(x - cx) / pathW); }
          else { o.c[i] = 0.25 + 0.2 * r3[i]; o.b[i] = 0.25 + 0.5 * sh * sh * (1 - d * 0.4); }
          o.s[i] = 0.5 + 0.8 * (1 - d) + 0.2 * r4[i];
          continue;
        }
        const u = (v - seaShare) / (1 - seaShare);
        let x, y, b, c;
        if (u < 0.42) { // the disc, brighter rim, slowly swirling texture
          const rim = r2[i] > 0.7;
          const rho = rim ? 1 + (r3[i] - 0.5) * 0.03 : sqrt(r3[i]);
          const th = r1[i] * TAU + lt * 0.05 * (1 - rho);
          x = cx + R * rho * cos(th); y = cy + R * rho * sin(th);
          c = 1 - 0.22 * rho; b = rim ? 1.1 : 0.55 + 0.4 * (1 - rho) + 0.15 * sin(th * 5 + rho * 9 - lt * 0.7);
        } else if (u < 0.82) { // rays
          const k = floor(r1[i] * p.rays);
          const len = 0.55 + 0.2 * sin(lt * 0.7 + k * 1.9);
          const q = r2[i];
          const a = (k / p.rays) * TAU + lt * 0.07 * intensity + (r3[i] - 0.5) * 0.11 * (1 - q * 0.7);
          const d = R * (1.15 + q * len * 2.2);
          x = cx + d * cos(a); y = cy + d * sin(a);
          c = 0.68 + 0.22 * (1 - q) + (k % 2) * 0.08; b = 0.25 + 0.8 * (1 - q);
        } else { // soft glow around it
          const th = r1[i] * TAU, d = R * (1.05 + 0.8 * pow(r2[i], 1.5));
          x = cx + d * cos(th); y = cy + d * sin(th);
          c = 0.75; b = 0.1 + 0.25 * (1 - r2[i]);
        }
        if (p.sea && y < H) { y = H - (H - y) * 0.35; b *= 0.45; } // squashed reflection below the horizon
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = 0.6 + 0.8 * r4[i];
      }
    },
  },

  palms: {
    describe: 'Palm trees swaying on a little sandy island, with a low sunset sun behind them (sun:false to hide it). Palm trees, beach, island, tropical, holidays.',
    params: { count: 2, wind: 1, sun: true },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const N = max(1, min(3, floor(p.count)));
      const trees = [[-0.42, 1.0, -1], [0.45, 0.82, 1], [0.05, 0.62, -1]].slice(0, N);
      if (N === 1) trees[0] = [0, 1.0, 1];
      const W = p.wind * (0.85 + 0.15 * intensity);
      const FR = [-0.35, 0.1, 0.55, 1.2, 1.95, 2.6, 3.05, 3.5];
      const sunShare = p.sun ? 0.14 : 0, sand = 0.12;
      for (let i = 0; i < n; i++) {
        let v = r0[i];
        let x, y, c, b, s = 0.6 + 0.7 * r4[i];
        if (v < sunShare) {
          const rho = sqrt(r2[i]), th = r1[i] * TAU;
          x = 0.05 + 0.42 * rho * cos(th); y = -0.38 + 0.42 * rho * sin(th);
          if (y < -0.62) y = -0.62 - (y + 0.62) * 0.2;
          c = 0.55 + 0.3 * (1 - rho); b = 0.35 + 0.35 * (1 - rho);
        } else if (v < sunShare + sand) { // island and a strip of sea
          const q = r1[i];
          if (r2[i] < 0.65) {
            x = (q * 2 - 1) * 1.15; const top = -0.7 - 0.12 * x * x;
            y = top - r3[i] * (1 + top) * 0.9;
            c = 0.78 + 0.1 * r4[i]; b = r3[i] < 0.08 ? 0.7 : 0.18 + 0.15 * r4[i];
          } else {
            x = (q * 2 - 1) * A * 1.05; y = -0.62 - r3[i] * 0.4 + 0.01 * sin(x * 12 + t * 1.2);
            c = 0.25 + 0.15 * r4[i]; b = 0.12 + 0.18 * (0.5 + 0.5 * sin(x * 20 - t * 1.5));
            if (abs(x) < 1.15 + 0.1 && y > -0.7 - 0.12 * x * x) { y = -0.62 - r3[i] * 0.05; }
          }
        } else {
          v = (v - sunShare - sand) / (1 - sunShare - sand);
          const ti = min(N - 1, floor(v * N));
          const [bx, h, lean] = trees[ti];
          const w = (v * N) - ti; // 0..1 inside this tree
          const ph = ti * 2.1;
          const sway = 0.05 * W * sin(lt * 1.1 + ph) + 0.02 * W * sin(lt * 2.3 + ph * 1.7);
          const by = -0.72 - 0.12 * bx * bx;
          const tx = bx + lean * 0.22 * h + sway, ty = by + 1.15 * h;
          const kx = bx + lean * 0.02, ky = by + 0.6 * h;
          if (w < 0.24) { // trunk: curved, ringed
            const u = r1[i];
            const px = (1 - u) * (1 - u) * bx + 2 * u * (1 - u) * kx + u * u * tx;
            const py = (1 - u) * (1 - u) * by + 2 * u * (1 - u) * ky + u * u * ty;
            const wd = 0.05 * h * (1 - 0.45 * u);
            x = px + (r2[i] - 0.5) * wd; y = py;
            c = 0.6 + 0.08 * r3[i]; b = 0.35 + 0.45 * pow(abs(sin(u * 28 * h)), 0.5);
          } else if (w < 0.95) { // fronds
            const k = floor(r1[i] * FR.length);
            const L = 0.4 * h * (0.85 + 0.15 * ((k * 5) % 3));
            const a = FR[k] + 0.12 * W * sin(lt * 1.4 + k * 0.9 + ph) + sway * 1.5;
            const q = r2[i];
            const droop = 0.5 + 0.25 * abs(cos(FR[k]));
            const mx = tx + L * q * cos(a), my = ty + L * q * sin(a) - droop * q * q * L;
            const dx = cos(a), dy = sin(a) - 2 * droop * q, dl = Math.hypot(dx, dy) || 1;
            if (r3[i] < 0.3) { x = mx; y = my; c = 0.36; b = 0.75; }
            else {
              const side = r3[i] < 0.65 ? -1 : 1;
              const lf = 0.11 * h * sin(PI * min(1, q * 1.15)) * r4[i];
              const nx = -dy / dl * side, ny = dx / dl * side;
              x = mx + (nx * 0.8 - dx / dl * 0.35) * lf; y = my + (ny * 0.8 - dy / dl * 0.35 - 0.3) * lf;
              c = 0.28 + 0.1 * q; b = 0.45 + 0.35 * (1 - r4[i]);
            }
          } else { // coconuts
            const k = floor(r1[i] * 3), th = r2[i] * TAU, rho = sqrt(r3[i]) * 0.035 * h;
            x = tx + (k - 1) * 0.04 * h + rho * cos(th); y = ty - 0.04 * h + rho * sin(th);
            c = 0.62; b = 0.6;
          }
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  footprints: {
    describe: 'A beach seen from above: footprints appear one by one walking up the golden sand while the tide rolls in and out beside them. Barefoot, walking, running, beach, tide, footsteps.',
    params: { step: 0.55, tide: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const NS = 12, stepLen = 0.24;
      const tideX = (y) => 0.3 * A + 0.1 * sin(y * 2.4 + t * 0.35) + 0.16 * p.tide * sin(lt * 0.75);
      const pathX = (y) => -0.1 + 0.12 * sin(y * 1.1);
      const sNow = lt / p.step, s0 = floor(sNow);
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.6 * r4[i];
        if (v < 0.36) { // sand with soft ripples
          y = r2[i] * 2.1 - 1.05; x = -A * 1.05 + r1[i] * (tideX(y) + A * 1.05);
          c = 0.74 + 0.14 * r3[i]; b = 0.4 + 0.35 * (0.5 + 0.5 * sin(x * 26 + y * 9 + sin(y * 3) * 3));
        } else if (v < 0.54) { // water
          y = r2[i] * 2.1 - 1.05; const tx = tideX(y);
          x = tx + r1[i] * (A * 1.05 - tx + 0.05);
          const sp = 0.5 + 0.5 * sin(x * 14 - t * 1.4 + y * 6 + r3[i] * 6);
          c = 0.28 + 0.12 * (1 - r1[i]); b = 0.3 + 0.55 * sp * sp;
        } else if (v < 0.62) { // foam on the edge of the tide
          y = r2[i] * 2.1 - 1.05; x = tideX(y) + (r3[i] - 0.3) * 0.06 + 0.02 * sin(y * 20 + t * 2);
          c = 0.95 + 0.05 * r4[i]; b = 0.5 + 0.5 * r3[i];
        } else { // footprints
          const k = floor(r1[i] * NS);
          const m = s0 - ((((s0 - k) % NS) + NS) % NS);
          const age = sNow - m;
          const side = (m & 1) ? 1 : -1;
          const py = 0.5 - age * stepLen;
          const px = pathX(py) + side * 0.075;
          // a foot: heel, ball and five toes (mirrored for the left foot)
          let lx, ly, part = r2[i];
          const toe = part < 0.34;
          if (toe) {
            const j = floor(r3[i] * 5);
            const tr = 0.021 - j * 0.0028, th = r4[i] * TAU, rho = sqrt(fract(r3[i] * 5)) * tr;
            lx = -0.04 + j * 0.021 + rho * cos(th); ly = 0.108 - j * j * 0.0035 + rho * sin(th);
          } else {
            const heel = part < 0.6, th = r3[i] * TAU, rim = r4[i] > 0.5;
            const rho = rim ? 1 : sqrt(r4[i] / 0.5);
            const rx = heel ? 0.027 : 0.042, ry = heel ? 0.03 : 0.045, oy = heel ? -0.055 : 0.025;
            lx = rx * rho * cos(th) + (heel ? 0 : 0.004); ly = oy + ry * rho * sin(th);
          }
          lx *= -side; // right foot: big toe on the left
          const S2 = 1.15; lx *= S2; ly *= S2;
          const rot = side * 0.12;
          x = px + lx * cos(rot) - ly * sin(rot); y = py + lx * sin(rot) + ly * cos(rot);
          const washed = clamp01((x - tideX(y) + 0.08) / 0.08);
          c = 0.48 + 0.08 * r4[i];
          b = (toe ? 1 : 0.5 + (r4[i] > 0.5 ? 0.45 : 0)) * smooth(0, 0.35, age) * (1 - 0.8 * washed) * (age > NS - 1.5 ? clamp01(NS - 0.5 - age) : 1);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  hands: {
    describe: 'Arms raised up from the bottom of the screen with open hands, waving slowly side to side, with stars twinkling above. Hands up, celebrating, alive, crowd, party.',
    params: { count: 3, size: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const N = max(1, min(5, floor(p.count)));
      const nArms = floor(n * 0.9);
      let parts = [];
      for (let k = 0; k < N; k++) {
        const bx = N === 1 ? 0 : (k / (N - 1) - 0.5) * min(1.6, 0.55 * N);
        const base = [bx * 1.1, -1.2];
        const L = (1.15 + 0.12 * ((k * 3) % 2)) * p.size;
        const ang = PI / 2 - bx * 0.2 + 0.2 * (0.8 + 0.2 * intensity) * sin(lt * 1.9 + k * 0.45);
        const wx = base[0] + L * cos(ang), wy = base[1] + L * sin(ang);
        parts.push({ k: 'line', x1: base[0], y1: base[1], x2: wx, y2: wy, w: 0.1 * p.size, c: 0.6, b: 0.75, wt: 0.6 });
        const hand = [{ k: 'circ', x: 0, y: 0, rx: 0.13, ry: 0.15, c: 0.64, fill: 0.45 }];
        for (let f = 0; f < 4; f++) {
          const fa = PI / 2 + (1.5 - f) * 0.24 + 0.06 * sin(lt * 2.5 + f + k);
          const fl = [0.17, 0.2, 0.19, 0.15][f], fx0 = (f - 1.5) * 0.065;
          hand.push({ k: 'line', x1: fx0, y1: 0.11, x2: fx0 + cos(fa) * fl, y2: 0.11 + sin(fa) * fl, w: 0.045, c: 0.66 });
        }
        hand.push({ k: 'line', x1: 0.1, y1: -0.03, x2: 0.24, y2: 0.1, w: 0.05, c: 0.66 });
        parts = parts.concat(place(hand, { x: wx, y: wy + 0.1, s: 1.0 * p.size, rot: ang - PI / 2, fx: k % 2 ? -1 : 1 }));
      }
      drawParts(o, nArms, r, parts);
      for (let i = nArms; i < n; i++) {
        o.x[i] = (r1[i] * 2 - 1) * A; o.y[i] = 0.2 + r2[i] * 0.85;
        o.b[i] = 0.15 + 0.6 * pow(0.5 + 0.5 * sin(t * (0.8 + r3[i] * 1.5) + r4[i] * 40), 3);
        o.c[i] = 0.85 + 0.15 * r3[i]; o.s[i] = 0.6 + 0.6 * r4[i];
      }
    },
  },

  radio: {
    describe: 'A cartoon boombox radio rocking gently, with music notes floating up out of its speakers. Radio, music, turn it up, good vibes, songs, party.',
    params: { size: 1, notes: 6 },
    fill(o, n, { lt, r, p, audio }) {
      let parts = [
        { k: 'rect', x: 0, y: 0, w: 1.1, h: 0.56, c: 0.33, fill: 0.35 },
        { k: 'arc', x: 0, y: 0.28, rx: 0.36, ry: 0.16, a0: 0.15, a1: PI - 0.15, w: 0.03, c: 0.4 },
        { k: 'line', x1: 0.4, y1: 0.28, x2: 0.66, y2: 0.62, w: 0.018, c: 0.5 },
        { k: 'circ', x: 0.66, y: 0.62, rx: 0.02, c: 1, fill: 0.8, wt: 0.03 },
        { k: 'rect', x: 0, y: 0.13, w: 0.26, h: 0.14, c: 0.83, fill: 0.5, b: 1.1 },
        { k: 'line', x1: -0.08, y1: 0.13, x2: 0.08, y2: 0.13, w: 0.015, c: 0.5, wt: 0.03 },
        { k: 'rect', x: 0, y: -0.12, w: 0.2, h: 0.08, c: 0.66, fill: 0.5 },
      ];
      for (let k = 0; k < 4; k++) parts.push({ k: 'rect', x: -0.3 + k * 0.2 + (k > 1 ? 0.2 : 0), y: 0.31, w: 0.07, h: 0.035, c: 0.66, fill: 0.6, wt: 0.03 });
      const cone = 1 + 0.06 * audio.energy;
      for (const sx of [-1, 1]) {
        parts.push({ k: 'circ', x: sx * 0.33, y: -0.02, rx: 0.19, c: 0.5, fill: 0.25 });
        parts.push({ k: 'circ', x: sx * 0.33, y: -0.02, rx: 0.1 * cone, c: 0.66, fill: 0.4 });
        parts.push({ k: 'circ', x: sx * 0.33, y: -0.02, rx: 0.035, c: 1, fill: 0.8, b: 1.2, wt: 0.05 });
      }
      const NN = max(0, floor(p.notes));
      for (let k = 0; k < NN; k++) {
        const f = fract(lt * 0.28 + k / NN);
        const sx = k % 2 ? 1 : -1;
        const x = sx * (0.38 + 0.25 * f) + 0.06 * sin(f * TAU * 1.5 + k);
        const y = 0.3 + f * 0.75;
        const b = sin(PI * f) * 1.1, c = [1, 0.5, 0.83][k % 3];
        const tilt = 0.25 * sin(f * TAU + k);
        parts = parts.concat(place([
          { k: 'circ', x: 0, y: 0, rx: 0.035, ry: 0.026, c, b, fill: 0.85, rot: 0.4, wt: 0.05 },
          { k: 'line', x1: 0.03, y1: 0.005, x2: 0.03, y2: 0.13, w: 0.012, c, b, wt: 0.04 },
          { k: 'line', x1: 0.03, y1: 0.13, x2: 0.08, y2: 0.09, w: 0.012, c, b, wt: 0.025 },
        ], { x, y, s: 1.2, rot: tilt }));
      }
      drawParts(o, n, r, place(parts, { y: -0.15 + 0.015 * sin(lt * 2.2), s: 1.05 * p.size, rot: 0.035 * sin(lt * 1.1) }));
    },
  },

  dancers: {
    describe: 'Three dancing figures with long shadows stretching across the ground, moving smoothly to the music. Dancing, shadows, party, freedom, letting go.',
    params: { count: 3, speed: 1 },
    fill(o, n, { lt, A, r, p, intensity }) {
      const N = max(1, min(4, floor(p.count)));
      const parts = [];
      const G = -0.5;
      for (let k = 0; k < N; k++) {
        const gx = N === 1 ? 0 : (k / (N - 1) - 0.5) * 1.3;
        const S = 0.85 - 0.06 * (k % 2);
        const ph = lt * 3.2 * p.speed * (0.9 + 0.1 * intensity) + k * 2.3;
        const hip = [0.05 * sin(ph), 0.46 + 0.025 * sin(2 * ph)];
        const neck = [hip[0] + 0.06 * sin(ph + 0.6), hip[1] + 0.33];
        const head = [neck[0] + 0.025 * sin(ph + 1), neck[1] + 0.1];
        const segs = [[hip, neck, 0.07]];
        for (const sd of [-1, 1]) {
          const sh = [neck[0] + sd * 0.04, neck[1] - 0.03];
          const a1 = PI / 2 + sd * (0.55 + 0.45 * sin(ph + sd * 1.3 + k)) * -1;
          const el = [sh[0] + 0.17 * cos(a1), sh[1] + 0.17 * sin(a1)];
          const a2 = a1 + sd * 0.7 * sin(ph * 1 + sd);
          const hd = [el[0] + 0.16 * cos(a2), el[1] + 0.16 * sin(a2)];
          segs.push([sh, el, 0.045], [el, hd, 0.04]);
          const lift = 0.06 * max(0, sin(ph + (sd > 0 ? 0 : PI)));
          const ft = [sd * 0.13 + 0.03 * sin(ph + sd), lift];
          const kn = [(hip[0] + ft[0]) / 2 + sd * 0.06, (hip[1] + ft[1]) / 2 + 0.02 + lift * 0.5];
          segs.push([[hip[0] + sd * 0.03, hip[1]], kn, 0.055], [kn, ft, 0.05]);
        }
        const fig = ([x, y]) => [gx + x * S, G + y * S];
        const shd = ([x, y]) => [gx + (x + y * 0.9) * S, G - y * S * 0.42];
        for (const [a, b2, w] of segs) {
          const [x1, y1] = fig(a), [x2, y2] = fig(b2);
          parts.push({ k: 'line', x1, y1, x2, y2, w: w * S, c: 0.5 + 0.08 * (k % 2), b: 1 });
          const [u1, v1] = shd(a), [u2, v2] = shd(b2);
          parts.push({ k: 'line', x1: u1, y1: v1, x2: u2, y2: v2, w: w * S * 0.8, c: 0.17, b: 0.45, wt: Math.hypot(u2 - u1, v2 - v1) * 0.9 });
        }
        const [hx, hy] = fig(head), [sx, sy] = shd(head);
        parts.push({ k: 'circ', x: hx, y: hy, rx: 0.075 * S, c: 0.55, fill: 0.6 });
        parts.push({ k: 'circ', x: sx, y: sy, rx: 0.07 * S, ry: 0.035 * S, c: 0.17, b: 0.45, fill: 0.6, rot: -0.3 });
      }
      parts.push({ k: 'line', x1: -A * 1.05, y1: G - 0.005, x2: A * 1.05, y2: G - 0.005, w: 0.01, c: 0.8, b: 0.6, wt: 0.4 });
      drawParts(o, n, r, parts);
    },
  },

  plane: {
    describe: 'A little cartoon plane flying along above clouds that stream past underneath. Planes, travel, flying away, holidays, leaving worries behind.',
    params: { size: 1 },
    fill(o, n, { lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const nPlane = floor(n * 0.6);
      const parts = [
        { k: 'circ', x: 0, y: 0, rx: 0.45, ry: 0.11, c: 0.95, fill: 0.4 },
        { k: 'circ', x: 0.33, y: 0.04, rx: 0.07, ry: 0.04, c: 0.33, fill: 0.7 },
        { k: 'line', x1: 0.06, y1: -0.05, x2: -0.16, y2: -0.32, w: 0.06, c: 0.66 },
        { k: 'line', x1: 0.02, y1: 0.06, x2: -0.1, y2: 0.2, w: 0.045, c: 0.55, b: 0.6 },
        { k: 'line', x1: -0.36, y1: 0.06, x2: -0.46, y2: 0.26, w: 0.06, c: 0.5 },
        { k: 'line', x1: -0.38, y1: -0.02, x2: -0.5, y2: -0.1, w: 0.05, c: 0.66 },
      ];
      for (let k = 0; k < 4; k++) parts.push({ k: 'circ', x: 0.17 - k * 0.12, y: 0.02, rx: 0.022, c: 0.33, fill: 0.7, wt: 0.05 });
      for (let k = 0; k < 2; k++) parts.push({ k: 'line', x1: -0.52, y1: 0.0 + k * 0.05, x2: -0.85, y2: 0.0 + k * 0.05, w: 0.01, c: 1, b: 0.4, wt: 0.12 });
      drawParts(o, nPlane, r, place(parts, { x: -0.05 + 0.06 * sin(lt * 0.45), y: 0.22 + 0.04 * sin(lt * 0.9), s: 1.1 * p.size, rot: 0.06 * sin(lt * 0.9 + 0.5) }));
      const span = 2 * A + 1.2;
      for (let i = nPlane; i < n; i++) { // clouds streaming past below
        const j = floor(r1[i] * 6);
        const cx = span / 2 - fract(j / 6 + lt * 0.07 * (0.8 + 0.2 * (j % 2))) * span;
        const cy = -0.45 - 0.22 * ((j * 5) % 3) / 2;
        const kb = floor(r2[i] * 4), off = [-0.18, -0.05, 0.08, 0.2][kb], rr = [0.11, 0.16, 0.14, 0.1][kb];
        const rho = sqrt(r3[i]) * rr, th = r4[i] * TAU;
        let py = rho * sin(th); if (py < -0.03) py = -0.03 + (py + 0.03) * 0.2;
        o.x[i] = cx + off + rho * cos(th); o.y[i] = cy + py;
        const e = rho / rr;
        o.b[i] = 0.2 + 0.6 * e * e; o.c[i] = 0.85 + 0.15 * r0[i]; o.s[i] = 0.6 + 0.6 * r0[i];
      }
    },
  },

  sunburst: {
    describe: 'An energetic spinning sunburst: a bright core, rays turning in both directions and streams of light flying outwards in spirals. For instrumental drops and big moments with no words. Fast but smooth, no flashing on the beat.',
    params: { speed: 1, rays: 12, size: 1 },
    fill(o, n, { lt, A, r, p, intensity, audio }) {
      const [r0, r1, r2, r3, r4] = r;
      const sp = p.speed * (0.75 + 0.25 * intensity), S = p.size * (1 + 0.06 * (audio.energy - 0.5));
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.6 + 0.8 * r4[i];
        if (v < 0.1) {
          const rho = sqrt(r2[i]), th = r1[i] * TAU;
          x = 0.13 * S * rho * cos(th); y = 0.13 * S * rho * sin(th);
          c = 1 - 0.15 * rho; b = 1.2 - 0.3 * rho;
        } else if (v < 0.42) {
          const k = floor(r1[i] * p.rays);
          const dir = k % 2 ? 1 : -0.6;
          const q = r2[i];
          const a = (k / p.rays) * TAU + lt * 0.45 * sp * dir + (r3[i] - 0.5) * 0.12 * (1 - 0.6 * q);
          const d = (0.16 + q * 1.5) * S;
          x = d * cos(a); y = d * sin(a);
          c = k % 2 ? 0.83 : 0.5; b = 0.25 + 0.95 * (1 - q);
        } else if (v < 0.9) {
          const f = fract(r1[i] + lt * 0.22 * sp);
          const d = (0.12 + pow(f, 1.5) * 2.0) * S;
          const a = r2[i] * TAU + d * 1.8 + lt * 0.6 * sp;
          x = d * cos(a); y = d * sin(a);
          c = 0.33 + 0.67 * r3[i]; b = 1.15 * sin(PI * f); s *= 0.7 + 0.8 * f;
        } else {
          const j = floor(r1[i] * 3);
          const f = fract(lt * 0.16 * sp + j / 3);
          const d = (0.2 + f * 1.7) * S, a = r2[i] * TAU;
          x = d * cos(a); y = d * sin(a);
          c = 0.4; b = 0.55 * (1 - f) * smooth(0, 0.1, f);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  skyline: {
    describe: 'A city skyline with its famous landmark, standing on the ground or on a river with a reflection. city picks the place: tokyo, paris, rome, rio, marrakech, newyork, london, sydney, capetown, berlin, bangkok, barcelona, lisbon, vancouver, toronto, mexico, dubai, havana, santorini, mumbai, la, dublin, singapore, prague, seoul, kyoto (or a list of two or three, like ["newyork","london"], side by side). Each city has its own colours and sky; sky ("stars", "sun", "moon", "rain", "snow", "haze", "none") and water (true/false) override them. train:true runs an elevated train across.',
    params: { city: 'tokyo', sky: 'auto', water: 'auto', train: false, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const names = (Array.isArray(p.city) ? p.city : [p.city]).slice(0, 3);
      const list = names.map((k) => CITIES[k] || CITIES.generic);
      const N = list.length;
      const sky = p.sky === 'auto' ? list[0].sky : p.sky;
      const water = p.water === 'auto' ? list[0].water : !!p.water;
      const G = water ? -0.45 : -0.55;
      const sc = (N === 1 ? 1.2 : N === 2 ? 0.85 : 0.62) * p.size;
      const d = N === 2 ? min(A * 0.42, 0.8) : min(A * 0.62, 1.15);
      const xs = N === 1 ? [0] : N === 2 ? [-d, d] : [-d, 0, d];
      const parts = [];
      if (list.some((c) => c.bg)) {
        const K = 14;
        for (let k = 0; k < K; k++) {
          const w = (2 * A / K), h = 0.12 + 0.38 * hash(k * 3.1 + 7);
          parts.push(Rb(-A + (k + 0.5) * w, G, w * 0.8, h, K1, { b: 0.45, fill: 0.6, wt: 0.12 }));
        }
      }
      list.forEach((c, j) => parts.push(...place(c.draw(lt), { x: xs[j], y: G, s: sc })));
      parts.push(Ln(-A * 1.05, G, A * 1.05, G, 0.008, K5, { b: 0.5, wt: 0.3 }));
      if (p.train) {
        const ty = G + 0.13, span = 2 * A + 1.4, cx = -span / 2 + fract(lt * 0.045 + 0.3) * span;
        parts.push(Ln(-A * 1.05, ty - 0.01, A * 1.05, ty - 0.01, 0.012, K5, { b: 0.6, wt: 0.25 }));
        for (let k = -4; k <= 4; k++) parts.push(Ln(k * A / 4, G, k * A / 4, ty - 0.01, 0.014, K1, { b: 0.6, wt: 0.04 }));
        parts.push(Rb(cx, ty, 0.95, 0.075, K6, { fill: 0.55, b: 1.1 }), Rb(cx, ty + 0.03, 0.88, 0.022, K5, { fill: 0.95, b: 1.3 }), Ci(cx + 0.47, ty + 0.035, 0.03, 0.038, K6, { fill: 0.6 }));
      }
      const nP = floor(n * (water ? 0.64 : 0.8)), nR = water ? floor(n * 0.16) : 0;
      drawParts(o, nP, r, parts);
      for (let i = nP; i < nP + nR; i++) { // reflection in the water
        const j = floor(r1[i] * nP);
        let x = o.x[j], y = o.y[j], b = o.b[j];
        if (y >= G) { y = G - (y - G) * 0.5; b *= 0.3 * (1 - min(1, (G - y) * 1.4)); }
        else { y = G - r3[i] * 0.4; b = 0.1; }
        x += 0.012 * sin(y * 60 + t * 2.2) * (1 + (G - y) * 2);
        o.x[i] = x; o.y[i] = y; o.b[i] = max(0.03, b); o.c[i] = o.c[j]; o.s[i] = o.s[j];
      }
      skyFill(o, nP + nR, n, r, { t, lt, A, kind: sky, floor: G });
    },
  },

  dunes: {
    describe: 'Golden desert dunes rolling to the horizon under a big low sun (moon:true for a night desert), with a camel caravan walking slowly along a ridge and gold spice haze drifting in the air. Desert, sand, dunes, heat, Marrakech, Dubai.',
    params: { camels: 3, moon: false },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const ridge = (k, x) => 0.05 - 0.19 * k + 0.07 * sin(x * (1.5 + 0.4 * k) + k * 1.7 + 0.02 * lt) + 0.035 * sin(x * 3.1 + k * 2.3);
      const nC = floor(n * 0.14), nS = floor(n * 0.12), nD = floor(n * 0.62);
      const parts = [];
      const C = max(0, min(5, floor(p.camels)));
      for (let k = 0; k < C; k++) {
        const cx = -0.55 + k * 0.24 + 0.025 * lt, cy = ridge(1, cx) + 0.005, ph = lt * 2.4 + k * 1.3;
        const cam = [
          Ci(0, 0.13, 0.1, 0.055, K6, { fill: 0.6 }), Ci(-0.01, 0.19, 0.05, 0.04, K6, { half: true, fill: 0.6 }),
          Ln(0.08, 0.15, 0.13, 0.24, 0.025, K6), Ci(0.15, 0.24, 0.03, 0.018, K6, { fill: 0.6 }),
          Ln(-0.09, 0.12, -0.12, 0.07, 0.01, K6, { wt: 0.02 }),
        ];
        for (const [lx, o2] of [[-0.06, 0], [-0.03, PI], [0.04, PI], [0.07, 0]]) cam.push(Ln(lx, 0.1, lx + 0.02 * sin(ph + o2), 0, 0.016, K6));
        parts.push(...place(cam, { x: cx, y: cy, s: 0.6 }));
      }
      if (C) drawParts(o, nC, r, parts);
      const i1 = C ? nC : 0;
      for (let i = i1; i < i1 + nS; i++) { // sun or moon
        const rho = sqrt(r2[i]), th = r1[i] * TAU;
        const R = p.moon ? 0.13 : 0.34, cx = p.moon ? 0.55 : 0.3, cy = p.moon ? 0.62 : 0.02;
        o.x[i] = cx + R * rho * cos(th); o.y[i] = cy + R * rho * sin(th);
        o.c[i] = p.moon ? 1 : 0.72 + 0.2 * (1 - rho); o.b[i] = (p.moon ? 0.7 : 0.45) + 0.3 * (1 - rho) + (rho > 0.97 ? 0.3 : 0); o.s[i] = 0.7 + 0.6 * r4[i];
      }
      for (let i = i1 + nS; i < i1 + nS + nD; i++) { // dunes, far to near
        const k = floor(pow(r0[i], 0.8) * 4.999), x = (r1[i] * 2 - 1) * A * 1.05;
        const top = ridge(k, x), dep = pow(r3[i], 1.6) * 0.3;
        const slope = ridge(k, x + 0.02) - ridge(k, x - 0.02);
        o.x[i] = x; o.y[i] = top - dep;
        o.c[i] = p.moon ? 0.25 + 0.1 * k : 0.6 + 0.06 * k + (slope < 0 ? 0.08 : 0);
        o.b[i] = (dep < 0.01 ? 0.85 : 0.18 + 0.25 * (1 - dep / 0.3)) * (slope < 0 ? 1.1 : 0.75) * (0.75 + 0.07 * k);
        o.s[i] = 0.55 + 0.6 * r4[i];
      }
      skyFill(o, i1 + nS + nD, n, r, { t, lt, A, kind: p.moon ? 'stars' : 'haze', floor: -0.2 });
    },
  },

  mountains: {
    describe: 'Snowy mountain peaks under a starry night sky. aurora:true fills the sky with slowly waving green-blue northern lights; train:true sends a little train across a stone viaduct in front; snow:true adds falling snow. Mountains, northern lights, Reykjavík, Switzerland, "mountains high".',
    params: { aurora: false, train: false, snow: false },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const G = p.train ? -0.5 : -0.62;
      const far = [[-1.5, 0.75, 0.6], [-0.75, 1.0, 0.55], [0.05, 0.82, 0.5], [0.8, 1.1, 0.6], [1.55, 0.8, 0.55]];
      const near = [[-1.1, 0.42, 0.7], [-0.2, 0.36, 0.6], [0.6, 0.45, 0.7], [1.4, 0.38, 0.6]];
      const ridge = (list, x) => {
        let y = 0;
        for (const [px, h, w] of list) y = max(y, h * (1 - abs(x - px) / w));
        return G + y + 0.012 * sin(x * 23) + 0.008 * sin(x * 47);
      };
      let i0 = 0;
      if (p.train) {
        const dy = G - 0.1, parts = [Ln(-A * 1.05, dy, A * 1.05, dy, 0.025, K4, { wt: 0.5 })];
        for (let k = -6; k <= 6; k++) parts.push(Ac(k * 0.3, dy - 0.4, 0.11, 0.34, 0, PI, 0.022, K4, { b: 0.7, wt: 0.12 }));
        const span = 2 * A + 1.2, cx = -span / 2 + fract(lt * 0.05 + 0.4) * span;
        for (let k = 0; k < 4; k++) parts.push(Rb(cx - k * 0.2, dy + 0.015, 0.18, 0.08, K3, { fill: 0.6, b: 1.1 }), Rb(cx - k * 0.2, dy + 0.06, 0.13, 0.02, K6, { fill: 0.9 }));
        i0 = floor(n * 0.16);
        drawParts(o, i0, r, parts);
      }
      const nM = floor(n * (p.aurora ? 0.42 : 0.62));
      for (let i = i0; i < i0 + nM; i++) {
        const isNear = r0[i] < 0.35, list = isNear ? near : far;
        const x = (r1[i] * 2 - 1) * A * 1.05, top = ridge(list, x), dep = pow(r3[i], 2.4) * (top - G + 0.02);
        const y = top - dep, hgt = top - G;
        const snow = !isNear && hgt > 0.45 && dep < 0.06 + 0.25 * (hgt - 0.45);
        o.x[i] = x; o.y[i] = y;
        o.c[i] = snow ? K6 : isNear ? K2 : K1 + 0.04;
        o.b[i] = snow ? 0.6 + 0.4 * (1 - dep / 0.3) : dep < 0.01 ? 0.8 : (isNear ? 0.2 : 0.38) + 0.15 * r2[i];
        o.s[i] = 0.55 + 0.6 * r4[i];
      }
      i0 += nM;
      if (p.aurora) {
        const nA = floor(n * 0.4);
        for (let i = i0; i < i0 + nA; i++) {
          const k = floor(r0[i] * 3), x = (r1[i] * 2 - 1) * A * 1.05;
          const base = 0.12 + 0.12 * k + 0.16 * sin(x * 1.1 + lt * 0.2 + k * 2) + 0.06 * sin(x * 2.9 - lt * 0.3 + k);
          const h = pow(r3[i], 1.4) * (0.5 + 0.15 * sin(x * 2 + lt * 0.3 + k));
          const ray = 0.3 + 0.7 * pow(0.5 + 0.5 * sin(x * 16 + k * 5 + lt * 0.35 + 0.8 * sin(x * 3 + lt * 0.2)), 2);
          o.x[i] = x + 0.02 * sin(lt * 0.5 + h * 6); o.y[i] = base + h;
          o.c[i] = h > 0.3 && r2[i] < 0.6 ? K3 : K2; o.b[i] = (0.2 + 0.8 * (1 - h / 0.65)) * ray * (0.85 + 0.15 * intensity);
          o.s[i] = 0.6 + 0.8 * r4[i];
        }
        i0 += nA;
      }
      skyFill(o, i0, n, r, { t, lt, A, kind: p.snow ? 'snow' : 'stars', floor: G + 0.2 });
    },
  },

  lounge: {
    describe: 'The Coconut Lounge: a hammock swinging gently between two palm trees, a deck chair with a coconut drink beside it, and a warm sunset sun sinking into a calm sea. Home, relaxing, island, the end of every journey.',
    params: { size: 1, sun: true },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const H = -0.18; // horizon
      const S = p.size;
      const parts = [];
      const p1 = [-0.95, -0.62], p2 = [-0.1, -0.62];
      const lean = [[-0.12, 1.12], [0.12, 1.0]];
      const tops = [];
      [p1, p2].forEach(([bx, by], k) => {
        const sw = 0.025 * sin(lt * 0.9 + k * 2);
        const tx = bx + lean[k][0] + sw, ty = by + lean[k][1];
        const mx = bx + lean[k][0] * 0.3, my = by + lean[k][1] * 0.5;
        parts.push(Ln(bx, by, mx, my, 0.045, K4, { b: 0.85 }), Ln(mx, my, tx, ty, 0.035, K4, { b: 0.85 }));
        for (let f = 0; f < 8; f++) {
          const a = PI * (-0.12 + f * 0.17) + 0.07 * sin(lt * 1.2 + f + k);
          const ex = tx + cos(a) * 0.2, ey = ty + sin(a) * 0.1;
          parts.push(Ln(tx, ty, ex, ey, 0.028, K2), Ln(ex, ey, ex + cos(a) * 0.13, ey - 0.1, 0.022, K2, { b: 0.85 }));
        }
        for (let c = 0; c < 3; c++) parts.push(Ci(tx + (c - 1) * 0.035, ty - 0.04, 0.025, 0.025, K4, { fill: 0.7 }));
        tops.push([bx + lean[k][0] * 0.22, by + lean[k][1] * 0.42]);
      });
      // hammock
      const [h1, h2] = tops, sway = 0.03 * sin(lt * 0.8);
      const hx = (h1[0] + h2[0]) / 2 + sway, hw = (h2[0] - h1[0]) / 2 - 0.08, hy = (h1[1] + h2[1]) / 2;
      parts.push(Ln(h1[0], h1[1], hx - hw, hy - 0.02, 0.008, K5, { b: 0.7 }), Ln(h2[0], h2[1], hx + hw, hy - 0.02, 0.008, K5, { b: 0.7 }));
      parts.push(Ac(hx, hy - 0.02, hw, 0.13, PI, TAU, 0.03, K3, { b: 1.1 }), Ac(hx, hy - 0.02, hw, 0.08, PI, TAU, 0.012, K3, { b: 0.7 }));
      for (let k = 1; k < 8; k++) { const a = PI + k / 8 * PI; parts.push(Ln(hx + hw * cos(a), hy - 0.02 + 0.13 * sin(a), hx + hw * cos(a), hy - 0.06 + 0.13 * sin(a), 0.006, K5, { b: 0.6, wt: 0.02 })); }
      // deck chair and drink
      const cx = 0.3, cy = -0.62;
      parts.push(Ln(cx - 0.06, cy + 0.09, cx + 0.2, cy + 0.09, 0.022, K6), Ln(cx - 0.06, cy + 0.09, cx - 0.2, cy + 0.32, 0.022, K6), // seat and back
        Ln(cx - 0.06, cy + 0.09, cx + 0.01, cy, 0.018, K6), Ln(cx + 0.19, cy + 0.09, cx + 0.21, cy, 0.018, K6), Ln(cx - 0.16, cy + 0.25, cx - 0.12, cy, 0.016, K6), // legs
        Ln(cx - 0.05, cy + 0.11, cx + 0.19, cy + 0.11, 0.035, K3, { b: 0.7 }), Ln(cx - 0.07, cy + 0.11, cx - 0.19, cy + 0.31, 0.035, K3, { b: 0.7 })); // striped cloth
      const dx = 0.56;
      parts.push(Ln(dx - 0.06, cy + 0.12, dx + 0.06, cy + 0.12, 0.015, K6), Ln(dx, cy, dx, cy + 0.12, 0.012, K6),
        Ci(dx, cy + 0.17, 0.045, 0.045, K4, { fill: 0.6 }), Ln(dx + 0.01, cy + 0.2, dx + 0.05, cy + 0.29, 0.007, K6), Tr(dx - 0.06, cy + 0.27, dx - 0.01, cy + 0.32, dx + 0.04, cy + 0.27, K3, { fill: 0.6 }));
      const nP = floor(n * 0.58);
      drawParts(o, nP, r, place(parts, { s: S, y: 0 }));
      const sx = 0.85, sR = 0.3, sy = H + 0.1;
      for (let i = nP; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.6 + 0.7 * r4[i];
        if (v < 0.3 && p.sun) { // sun above the horizon
          const rho = sqrt(r2[i]), th = r1[i] * TAU;
          x = sx + sR * rho * cos(th); y = sy + sR * rho * sin(th);
          c = 0.7 + 0.2 * (1 - rho); b = 0.55 + 0.5 * (1 - rho) + (rho > 0.95 ? 0.4 : 0);
          if (y < H) { // its reflection: shimmering stripes on the sea
            const d = (H - y) * 1.2, row = floor(d / 0.035);
            y = H - 0.01 - row * 0.035; x = sx + (x - sx) * (0.9 - d * 0.8) + 0.03 * sin(row * 3 + t * 1.2); b *= 0.45 * (1 - d * 1.5);
          }
        } else if (v < 0.72) { // sea with a gold path
          const yy = H - pow(r3[i], 1.3) * 0.45;
          const path = r2[i] < 0.45 && p.sun;
          const row = floor((H - yy) / 0.035);
          x = path ? sx + (r1[i] - 0.5) * 0.5 * (0.5 + 0.5 * sin(row * 2.3 + t * 0.9)) : (r1[i] * 2 - 1) * A * 1.05;
          y = path ? H - 0.01 - row * 0.035 : yy + 0.006 * sin(x * 30 + t * 1.6);
          const sh = 0.5 + 0.5 * sin(x * 22 - t * 1.3 + yy * 40);
          c = path ? 0.8 : 0.33; b = path ? 0.25 + 0.6 * sh * sh : 0.16 + 0.3 * sh;
        } else if (v < 0.9) { // sand
          x = (r1[i] * 2 - 1) * A * 1.05; const top = -0.6 + 0.04 * sin(x * 2.5);
          y = top - pow(r3[i], 1.4) * 0.45;
          c = 0.83; b = 0.12 + 0.18 * r2[i] + (y > top - 0.01 ? 0.3 : 0);
        } else { // first stars and warm sky glow
          x = (r1[i] * 2 - 1) * A; y = H + 0.1 + r3[i] * 0.9;
          const tw = 0.5 + 0.5 * sin(t * (0.7 + r2[i]) + r4[i] * 30);
          c = y > 0.5 ? 1 : 0.5; b = y > 0.5 ? 0.15 + 0.4 * tw * tw : 0.06 + 0.05 * tw; s *= 0.8;
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b * (0.9 + 0.1 * intensity); o.s[i] = s;
      }
    },
  },

  passport: {
    describe: 'An open passport seen from above. Travel stamps (rings, boxes and little planes) press down one after another in different colours, and every few seconds a page turns slowly. Passports, stamps, travel, "passport pages turning", "stamped".',
    params: { every: 0.9, turn: 6 },
    fill(o, n, { lt, r, p }) {
      const PW = 0.62, PH = 0.82;
      const parts = [
        Rb(-PW / 2 - 0.01, -PH / 2, PW, PH, K6, { fill: 0.25, b: 0.45 }), Rb(PW / 2 + 0.01, -PH / 2, PW, PH, K6, { fill: 0.25, b: 0.45 }),
        Ln(0, -PH / 2, 0, PH / 2, 0.012, K5, { b: 0.6 }),
      ];
      for (let k = 0; k < 4; k++) parts.push(Ln(-PW + 0.06, -0.33 + k * 0.03, -PW + 0.3, -0.33 + k * 0.03, 0.006, K6, { b: 0.3, wt: 0.03 }));
      const stamps = [[-0.36, 0.2, 0, K3], [0.3, 0.22, 1, K2], [-0.2, -0.12, 2, K4], [0.36, -0.15, 0, K5], [-0.42, -0.2, 1, K2], [0.15, 0.02, 2, K3], [-0.12, 0.26, 1, K5], [0.45, 0.28, 2, K4]];
      stamps.forEach(([x, y, type, c], k) => {
        const age = lt - 0.3 - k * p.every, on = smooth(0, 0.35, age), sc = 1 + 0.35 * (1 - on);
        const bb = 1.1 * on, rot = (hash(k + 3) - 0.5) * 0.6;
        const g = { x, y, s: sc * 0.85, rot };
        if (type === 0) parts.push(...place([Ci(0, 0, 0.11, 0.11, c, { fill: 0.05, b: bb, wt: 0.3 }), Ci(0, 0, 0.085, 0.085, c, { fill: 0.02, b: bb * 0.8, wt: 0.2 }), Ln(-0.05, 0.015, 0.05, 0.015, 0.012, c, { b: bb, wt: 0.05 }), Ln(-0.04, -0.02, 0.04, -0.02, 0.01, c, { b: bb, wt: 0.04 })], g));
        else if (type === 1) parts.push(...place([Rb(0, -0.06, 0.24, 0.12, c, { fill: 0.05, b: bb, wt: 0.3 }), Ln(-0.08, 0.02, 0.08, 0.02, 0.012, c, { b: bb, wt: 0.05 }), Ln(-0.06, -0.02, 0.06, -0.02, 0.01, c, { b: bb, wt: 0.04 })], g));
        else parts.push(...place([Ci(0, 0, 0.1, 0.1, c, { fill: 0.05, b: bb, wt: 0.25 }), Ln(-0.06, -0.01, 0.06, 0.01, 0.018, c, { b: bb, wt: 0.06 }), Ln(-0.01, -0.045, 0.02, 0.045, 0.014, c, { b: bb, wt: 0.05 }), Ln(-0.055, -0.02, -0.04, 0.015, 0.01, c, { b: bb, wt: 0.03 })], g));
      });
      const ph = fract(lt / p.turn), flip = smooth(0.55, 0.85, ph) * PI;
      const w = PW * cos(flip), cxp = w / 2 + 0.01 * Math.sign(w);
      parts.push(Rb(cxp, -PH / 2 + 0.01 * sin(flip), abs(w), PH, K6, { fill: 0.12, b: 0.25 + 0.35 * sin(flip), wt: 0.5 }));
      drawParts(o, n, r, place(parts, { s: 1.05, rot: -0.04 }));
    },
  },

  route: {
    describe: 'A spinning dotted globe with glowing flight paths arcing from city to city, a little plane gliding along each path in turn and pins where it lands. Travel, flight routes, "across the globe", "everywhere I roam", journeys.',
    params: { size: 1, spin: 0.15, leg: 2.2 },
    fill(o, n, { lt, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const R = 0.58 * p.size, tilt = 0.35, ct = cos(tilt), st = sin(tilt), rot = lt * p.spin;
      const proj = (X, Y, Z) => { // turn around the pole, tilt, return screen x, y and depth
        const c = cos(rot), s = sin(rot);
        const x1 = X * c + Z * s, z1 = -X * s + Z * c;
        return [x1 * R, (Y * ct - z1 * st) * R, Y * st + z1 * ct];
      };
      const ll = (la, lo) => [cos(la) * cos(lo), sin(la), cos(la) * sin(lo)];
      const cities = [[0.62, 2.4], [0.85, -0.1], [0.73, 0.2], [-0.4, 0.75], [-0.6, -2.6], [0.4, 1.4], [0.35, 0.4], [-0.1, -1.4], [0.62, 2.4]];
      const legs = cities.length - 1, cur = lt / p.leg;
      const land = (la, lo) => sin(lo * 2.2 + 1) * cos(la * 2.6) + 0.5 * sin(lo * 4.1 + la * 3.3) > 0.35;
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        let x, y, z, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.62) {
          const Y = r1[i] * 2 - 1, lo = r2[i] * TAU, la = Math.asin(Y);
          [x, y, z] = proj(...ll(la, lo));
          const L = land(la, lo);
          c = L ? K5 : K2; b = z > 0 ? (L ? 0.35 + 0.55 * z : 0.12 + 0.3 * z) : 0.05;
        } else if (v < 0.92) {
          const k = floor(r1[i] * legs), u = r2[i];
          const a = ll(...cities[k]), bb = ll(...cities[k + 1]);
          let X = a[0] + (bb[0] - a[0]) * u, Y = a[1] + (bb[1] - a[1]) * u, Z = a[2] + (bb[2] - a[2]) * u;
          const m = Math.hypot(X, Y, Z) || 1, lift = (1 + 0.22 * sin(PI * u)) / m;
          [x, y, z] = proj(X * lift, Y * lift, Z * lift);
          const shown = cur - k >= u;
          const dash = fract(u * 14) < 0.55 ? 1 : 0.3;
          c = K3 + (k % 2) * (K4 - K3); b = shown ? (z > -0.2 ? 0.95 : 0.2) * dash : 0;
        } else if (v < 0.97) { // pins at the cities reached
          const k = min(legs, floor(r1[i] * (legs + 1)));
          const [X, Y, Z] = ll(...cities[k]);
          [x, y, z] = proj(X * 1.02, Y * 1.02, Z * 1.02);
          const th = r2[i] * TAU, rr = 0.025 * sqrt(r3[i]);
          x += rr * cos(th); y += rr * sin(th);
          c = K6; b = z > 0 ? 1.1 * smooth(k, k + 0.3, cur) : 0;
        } else { // the plane at the head of the current path
          const k = min(legs - 1, floor(cur)), u = min(1, cur - k);
          const a = ll(...cities[k]), bb = ll(...cities[k + 1]);
          let X = a[0] + (bb[0] - a[0]) * u, Y = a[1] + (bb[1] - a[1]) * u, Z = a[2] + (bb[2] - a[2]) * u;
          const m = Math.hypot(X, Y, Z) || 1, lift = (1 + 0.22 * sin(PI * u)) / m;
          [x, y, z] = proj(X * lift, Y * lift, Z * lift);
          const th = r2[i] * TAU, rr = 0.03 * sqrt(r3[i]);
          x += rr * cos(th); y += rr * sin(th) * 0.6;
          c = K6; b = 1.3;
        }
        o.x[i] = x; o.y[i] = y + 0.02; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  // ---------- work and rest scenes (added for Work Hard Breathe Easy) ----------
  hammer: {
    describe: 'A cartoon hand swinging a hammer down onto a nail in a plank, in a slow smooth swing. Hammer, work, hustle, building, effort.',
    params: { size: 1, speed: 1 },
    fill(o, n, { lt, r, p }) {
      const R = PI / 2 - 1.05 * (0.5 + 0.5 * cos(lt * 3.0 * p.speed));
      const hammer = place([
        { k: 'line', x1: 0, y1: 0, x2: 0, y2: 0.56, w: 0.06, c: 0.68 },
        { k: 'rect', x: 0, y: 0.6, w: 0.3, h: 0.12, c: 0.4, fill: 0.5 },
        { k: 'arc', x: 0.17, y: 0.66, rx: 0.08, ry: 0.06, a0: -PI / 2, a1: 0.2, w: 0.03, c: 0.4, wt: 0.08 },
      ], { x: 0.55, y: -0.3, rot: R });
      const parts = [
        { k: 'rect', x: 0, y: -0.62, w: 1.3, h: 0.14, c: 0.75, fill: 0.4 },
        { k: 'line', x1: -0.55, y1: -0.6, x2: 0.5, y2: -0.6, w: 0.006, c: 0.6, b: 0.5, wt: 0.15 },
        { k: 'line', x1: -0.05, y1: -0.55, x2: -0.05, y2: -0.45, w: 0.02, c: 1, wt: 0.06 },
        { k: 'rect', x: -0.05, y: -0.445, w: 0.07, h: 0.015, c: 1, fill: 0.6, wt: 0.04 },
        ...hammer,
        { k: 'circ', x: 0.58, y: -0.32, rx: 0.1, ry: 0.09, c: 0.62, fill: 0.45 },
        { k: 'line', x1: 0.66, y1: -0.36, x2: 1.2, y2: -0.6, w: 0.1, c: 0.6, b: 0.7 },
      ];
      drawParts(o, n, r, place(parts, { x: -0.1, y: 0.1, s: 1.1 * p.size }));
    },
  },

  blocks: {
    describe: 'A tower of bricks building itself up one brick at a time, each brick dropping gently into place. Building, steady, one piece at a time, effort, design.',
    params: { every: 0.45, rows: 6, size: 1 },
    fill(o, n, { lt, r, p }) {
      const parts = [{ k: 'line', x1: -0.7, y1: -0.62, x2: 0.7, y2: -0.62, w: 0.015, c: 0.75, b: 0.7, wt: 0.3 }];
      const bw = 0.22, bh = 0.11;
      let idx = 0;
      for (let row = 0; row < p.rows; row++) {
        const cnt = row % 2 ? 2 : 3;
        for (let k = 0; k < cnt; k++, idx++) {
          const tx = (k - (cnt - 1) / 2) * (bw + 0.01), ty = -0.565 + row * (bh + 0.01);
          const age = lt - idx * p.every;
          const drop = pow(1 - clamp01(age / 0.7), 2);
          const shown = clamp01(age / 0.3);
          parts.push({ k: 'rect', x: tx, y: ty + drop * 0.9, w: bw, h: bh, c: 0.5 + 0.18 * ((row + k) % 3) / 2, fill: 0.4, b: shown, wt: 0.5 });
        }
      }
      drawParts(o, n, r, place(parts, { s: 1.15 * p.size, y: 0.05 }));
    },
  },

  tree: {
    describe: 'A big strong old tree with a round leafy crown, gently swaying in the breeze, with a few leaves blowing past. Trees, strength, roots, swaying, nature, calm.',
    params: { size: 1, wind: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size * 1.2, sway = 0.035 * p.wind * sin(lt * 0.9) + 0.012 * p.wind * sin(lt * 2.1);
      const crown = [[0, 0.32, 0.36], [-0.3, 0.2, 0.26], [0.3, 0.22, 0.27], [-0.15, 0.5, 0.24], [0.17, 0.5, 0.24]];
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.6 + 0.7 * r4[i];
        if (v < 0.06) { // ground
          x = (r1[i] * 2 - 1) * A; y = -0.68 - r2[i] * 0.3; c = 0.3 + 0.2 * r3[i]; b = r2[i] < 0.06 ? 0.6 : 0.15;
        } else if (v < 0.24) { // trunk and branches
          const u = r1[i];
          if (r2[i] < 0.6) {
            const wd = (0.09 - 0.045 * u) * (u < 0.08 ? 1 + (0.08 - u) * 6 : 1);
            x = (r3[i] - 0.5) * wd + sway * u * u; y = -0.68 + u * 0.85;
          } else {
            const k = floor(r3[i] * 4), ang = [2.3, 0.85, 1.9, 1.25][k], L = [0.3, 0.32, 0.22, 0.22][k];
            const by = [-0.05, -0.02, 0.08, 0.1][k];
            x = cos(ang) * L * u + (fract(r3[i] * 4) - 0.5) * 0.03 * (1 - u) + sway * 0.6; y = by + sin(ang) * L * u;
          }
          c = 0.62; b = 0.4 + 0.4 * r4[i];
        } else if (v < 0.95) { // leafy crown
          const k = floor(r1[i] * crown.length), [cx, cy, cr] = crown[k];
          const rho = sqrt(r2[i]), th = r3[i] * TAU;
          const flut = 0.012 * sin(t * 2 + r4[i] * 20);
          x = cx + cr * rho * cos(th) + sway * (1.2 + cy) + flut; y = cy + cr * rho * sin(th) * 0.85 + flut;
          c = 0.3 + 0.22 * rho * r4[i] + (r4[i] > 0.93 ? 0.5 : 0);
          b = 0.25 + 0.6 * pow(rho, 2.5) + (r4[i] > 0.93 ? 0.4 : 0);
        } else { // leaves blowing past
          const f = fract(r1[i] + lt * 0.08 * p.wind);
          x = -A - 0.1 + f * (2 * A + 0.2); y = (r2[i] - 0.3) * 1.2 + 0.08 * sin(f * 12 + r3[i] * 6);
          c = 0.33 + 0.4 * r3[i]; b = 0.5 * sin(PI * f);
        }
        o.x[i] = x * S; o.y[i] = y * S + (1 - S) * -0.68; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  hammock: {
    describe: 'Someone relaxing in a hammock strung between two palm trees, swinging slowly, hands behind their head, under a crescent moon (moon:false for a sun). Rest, ease, kick back, relax, a break, evening.',
    params: { moon: true, size: 1 },
    fill(o, n, { lt, A, r, p }) {
      const sw = 0.06 * sin(lt * 0.8);
      const parts = [
        { k: 'line', x1: -0.68, y1: -0.62, x2: -0.6, y2: 0.25, w: 0.05, c: 0.62 },
        { k: 'line', x1: 0.68, y1: -0.62, x2: 0.6, y2: 0.25, w: 0.05, c: 0.62 },
        { k: 'line', x1: -A * 1.05, y1: -0.63, x2: A * 1.05, y2: -0.63, w: 0.012, c: 0.75, b: 0.6, wt: 0.25 },
      ];
      for (const sx of [-1, 1]) for (let k = 0; k < 5; k++) {
        const a = [0.25, 0.85, 1.57, 2.3, 2.9][k] + 0.07 * sin(lt * 1.1 + k + sx);
        const tx = sx * 0.6, ty = 0.25, x1 = tx + 0.17 * cos(a), y1 = ty + 0.17 * sin(a);
        const x2 = x1 + 0.13 * cos(a), y2 = y1 + 0.13 * sin(a) - 0.12;
        parts.push({ k: 'line', x1: tx, y1: ty, x2: x1, y2: y1, w: 0.035, c: 0.32, b: 0.85, wt: 0.1 });
        parts.push({ k: 'line', x1, y1, x2, y2, w: 0.03, c: 0.36, b: 0.75, wt: 0.08 });
      }
      // the hammock and the person, swinging together around the two hooks
      const g = [
        { k: 'arc', x: 0, y: 0.02, rx: 0.56, ry: 0.32, a0: PI * 1.08, a1: PI * 1.92, w: 0.03, c: 0.83 },
        { k: 'arc', x: 0, y: 0.04, rx: 0.5, ry: 0.27, a0: PI * 1.15, a1: PI * 1.85, w: 0.015, c: 0.5, b: 0.6, wt: 0.25 },
        { k: 'circ', x: -0.36, y: -0.06, rx: 0.075, c: 0.66, fill: 0.5 },
        { k: 'line', x1: -0.28, y1: -0.12, x2: 0.1, y2: -0.25, w: 0.08, c: 0.5 },
        { k: 'line', x1: 0.1, y1: -0.25, x2: 0.4, y2: -0.1, w: 0.05, c: 0.58 },
        { k: 'line', x1: 0.1, y1: -0.23, x2: 0.42, y2: -0.16, w: 0.05, c: 0.58 },
        { k: 'arc', x: -0.38, y: -0.02, rx: 0.1, ry: 0.07, a0: 0.2, a1: PI - 0.2, w: 0.035, c: 0.66, wt: 0.12 },
      ];
      const moon = p.moon ? [
        { k: 'arc', x: 0.0, y: 0.68, rx: 0.13, a0: PI * 0.35, a1: PI * 1.65, w: 0.05, c: 1, b: 1.1, rot: -0.3 },
      ] : [{ k: 'circ', x: 0, y: 0.68, rx: 0.13, c: 0.85, fill: 0.6 }];
      drawParts(o, n, r, place([...parts, ...place(g, { y: 0, rot: sw * 0.3, x: sw * 0.4 }), ...moon], { s: 1.05 * p.size, y: -0.05 }));
    },
  },

  scale: {
    describe: 'An old-fashioned balance scale gently tipping back and forth and settling level, a brick on one side and a soft pillow on the other. Balance, work and rest, fairness, choosing.',
    params: { size: 1 },
    fill(o, n, { lt, r, p }) {
      const tilt = 0.2 * sin(lt * 0.7) * (0.35 + 0.65 * Math.exp(-lt * 0.12));
      const ct = cos(tilt), st = sin(tilt), L = 0.6, top = 0.42;
      const parts = [
        { k: 'rect', x: 0, y: -0.62, w: 0.5, h: 0.08, c: 0.5, fill: 0.5 },
        { k: 'line', x1: 0, y1: -0.58, x2: 0, y2: top, w: 0.05, c: 0.68 },
        { k: 'circ', x: 0, y: top + 0.04, rx: 0.05, c: 0.95, fill: 0.6 },
        { k: 'line', x1: -L * ct, y1: top - L * st, x2: L * ct, y2: top + L * st, w: 0.035, c: 0.83 },
      ];
      for (const sx of [-1, 1]) {
        const hx = sx * L * ct, hy = top + sx * L * st, py = hy - 0.45;
        parts.push({ k: 'line', x1: hx, y1: hy, x2: hx - 0.18, y2: py, w: 0.01, c: 0.75, b: 0.7, wt: 0.12 });
        parts.push({ k: 'line', x1: hx, y1: hy, x2: hx + 0.18, y2: py, w: 0.01, c: 0.75, b: 0.7, wt: 0.12 });
        parts.push({ k: 'arc', x: hx, y: py + 0.02, rx: 0.22, ry: 0.08, a0: PI, a1: TAU, w: 0.03, c: 0.83 });
        if (sx < 0) parts.push({ k: 'rect', x: hx, y: py + 0.03, w: 0.2, h: 0.1, c: 0.55, fill: 0.5 });
        else parts.push({ k: 'circ', x: hx, y: py + 0.04, rx: 0.13, ry: 0.06, c: 1, fill: 0.5 });
      }
      drawParts(o, n, r, place(parts, { s: 1.05 * p.size, y: 0.02 }));
    },
  },

  horn: {
    describe: 'A shiny brass horn seen from the side, bell to the right, rocking gently, with music notes floating out of the bell. Oompah, brass band, horns, trumpets, marching, happy chants.',
    params: { size: 1, notes: 5 },
    fill(o, n, { lt, r, p, audio }) {
      let parts = [
        { k: 'circ', x: 0.55, y: 0, rx: 0.07, ry: 0.28, c: 1, fill: 0.3 },
        { k: 'line', x1: 0.55, y1: 0.27, x2: 0.12, y2: 0.06, w: 0.025, c: 0.83 },
        { k: 'line', x1: 0.55, y1: -0.27, x2: 0.12, y2: -0.06, w: 0.025, c: 0.83 },
        { k: 'line', x1: 0.3, y1: 0.14, x2: 0.3, y2: -0.14, w: 0.012, c: 0.9, b: 0.5, wt: 0.1 },
        { k: 'line', x1: 0.12, y1: 0, x2: -0.42, y2: 0, w: 0.1, c: 0.8 },
        { k: 'arc', x: -0.12, y: -0.13, rx: 0.32, ry: 0.13, a0: PI * 0.5, a1: PI * 1.5, w: 0.06, c: 0.72 },
        { k: 'line', x1: -0.12, y1: -0.26, x2: 0.12, y2: -0.26, w: 0.06, c: 0.72 },
        { k: 'arc', x: 0.12, y: -0.17, rx: 0.08, ry: 0.09, a0: -PI / 2, a1: PI / 2, w: 0.05, c: 0.72, wt: 0.1 },
        { k: 'line', x1: -0.42, y1: 0.02, x2: -0.6, y2: 0.08, w: 0.03, c: 0.85, wt: 0.12 },
        { k: 'circ', x: -0.62, y: 0.09, rx: 0.035, c: 1, fill: 0.6, wt: 0.05 },
      ];
      for (let k = 0; k < 3; k++) {
        parts.push({ k: 'rect', x: -0.28 + k * 0.1, y: 0.11, w: 0.055, h: 0.16, c: 0.66, fill: 0.5 });
        parts.push({ k: 'circ', x: -0.28 + k * 0.1, y: 0.21, rx: 0.035, ry: 0.02, c: 1, fill: 0.7, wt: 0.04 });
      }
      const NN = max(0, floor(p.notes));
      for (let k = 0; k < NN; k++) {
        const f = fract(lt * 0.3 + k / NN);
        const x = 0.62 + f * 0.5 + 0.05 * sin(f * TAU + k), y = (k % 2 ? 0.1 : -0.15) + f * 0.6 + 0.05 * sin(f * 9 + k);
        const b = sin(PI * f) * 1.1, c = [1, 0.5, 0.83][k % 3];
        parts = parts.concat(place([
          { k: 'circ', x: 0, y: 0, rx: 0.035, ry: 0.026, c, b, fill: 0.85, rot: 0.4, wt: 0.05 },
          { k: 'line', x1: 0.03, y1: 0.005, x2: 0.03, y2: 0.13, w: 0.012, c, b, wt: 0.04 },
          { k: 'line', x1: 0.03, y1: 0.13, x2: 0.08, y2: 0.09, w: 0.012, c, b, wt: 0.025 },
        ], { x, y, s: 1.2, rot: 0.25 * sin(f * TAU + k) }));
      }
      drawParts(o, n, r, place(parts, { x: -0.15, y: -0.05 + 0.02 * sin(lt * 1.6), s: 1.15 * p.size * (1 + 0.03 * (audio.energy - 0.5)), rot: 0.07 * sin(lt * 1.6) }));
    },
  },

  steeldrum: {
    describe: 'A steel drum (a round metal drum seen at an angle from above), two mallets gliding over its note dents, which glow softly as the mallets pass, with notes floating up. Steel drums, calypso, island music, breaks and solos.',
    params: { size: 1 },
    fill(o, n, { lt, r, p }) {
      const T = 0.45; // squash for the tilted view
      const dents = [];
      for (let k = 0; k < 8; k++) { const a = k / 8 * TAU + 0.2; dents.push([0.4 * cos(a), 0.4 * sin(a) * T, 0.09]); }
      for (let k = 0; k < 3; k++) { const a = k / 3 * TAU + 0.5; dents.push([0.15 * cos(a), 0.15 * sin(a) * T, 0.07]); }
      const m1 = [0.32 * cos(lt * 1.3), 0.32 * sin(lt * 1.3) * T], m2 = [0.3 * cos(-lt * 1.05 + 2.5), 0.3 * sin(-lt * 1.05 + 2.5) * T];
      const parts = [
        { k: 'circ', x: 0, y: 0, rx: 0.62, ry: 0.62 * T, c: 0.85, fill: 0.15 },
        { k: 'line', x1: -0.62, y1: 0, x2: -0.6, y2: -0.32, w: 0.025, c: 0.75 },
        { k: 'line', x1: 0.62, y1: 0, x2: 0.6, y2: -0.32, w: 0.025, c: 0.75 },
        { k: 'arc', x: 0, y: -0.32, rx: 0.6, ry: 0.6 * T, a0: PI, a1: TAU, w: 0.025, c: 0.75 },
        { k: 'arc', x: 0, y: -0.16, rx: 0.61, ry: 0.61 * T, a0: PI * 1.05, a1: PI * 1.95, w: 0.012, c: 0.6, b: 0.5, wt: 0.3 },
      ];
      for (const [x, y, rr] of dents) {
        const d = min(Math.hypot(x - m1[0], (y - m1[1]) / T), Math.hypot(x - m2[0], (y - m2[1]) / T));
        const glow = Math.exp(-d * d * 30);
        parts.push({ k: 'circ', x, y, rx: rr, ry: rr * T * 1.2, c: 0.5 + 0.45 * glow, b: 0.55 + 0.7 * glow, fill: 0.35, wt: 0.12 });
      }
      for (const [mx, my] of [m1, m2]) {
        const lift = 0.06 + 0.03 * sin(lt * 2 + mx * 5);
        parts.push({ k: 'circ', x: mx, y: my + lift, rx: 0.04, c: 1, fill: 0.6, wt: 0.06 });
        parts.push({ k: 'line', x1: mx, y1: my + lift + 0.03, x2: mx + 0.12, y2: my + lift + 0.45, w: 0.02, c: 0.68, wt: 0.12 });
      }
      drawParts(o, n, r, place(parts, { s: 1.15 * p.size, y: 0.15 }));
    },
  },

  coconut: {
    describe: 'A coconut. open:true (default) shows it cracked into two halves: one facing you with its white flesh ring, one as a bowl with a straw and droplets hopping out. open:false shows a whole coconut with a straw and a little drink umbrella. Coconut, pure, natural, the drink itself.',
    params: { open: true, size: 1, straw: true },
    fill(o, n, { lt, r, p }) {
      let parts;
      if (p.open) {
        const a = [
          { k: 'circ', x: 0, y: 0, rx: 0.33, ry: 0.35, c: 0.62, b: 0.55, fill: 0.15 },
          { k: 'arc', x: 0, y: 0, rx: 0.285, ry: 0.305, a0: 0, a1: TAU, w: 0.07, c: 1, b: 1.1 },
          { k: 'circ', x: 0, y: 0, rx: 0.21, ry: 0.23, c: 0.9, b: 0.4, fill: 1 },
        ];
        for (let j = 0; j < 5; j++) { // hairy fibres on the shell rim
          const ang = 0.6 + j * 1.25;
          a.push({ k: 'line', x1: 0.33 * cos(ang), y1: 0.35 * sin(ang), x2: 0.38 * cos(ang + 0.08), y2: 0.4 * sin(ang + 0.08), w: 0.015, c: 0.6, b: 0.4, wt: 0.05 });
        }
        const bowl = [
          { k: 'arc', x: 0, y: 0, rx: 0.3, ry: 0.27, a0: PI, a1: TAU, w: 0.08, c: 0.62, b: 0.6 },
          { k: 'arc', x: 0, y: -0.02, rx: 0.17, ry: 0.15, a0: PI, a1: TAU, w: 0.16, c: 0.58, b: 0.28 },
          { k: 'circ', x: 0, y: 0, rx: 0.3, ry: 0.075, c: 1, b: 1.1, fill: 0.2 },
          { k: 'circ', x: 0, y: 0.002, rx: 0.25, ry: 0.055, c: 0.9, b: 0.6, fill: 0.95 },
        ];
        if (p.straw) {
          bowl.push({ k: 'line', x1: 0.06, y1: 0, x2: 0.2, y2: 0.52, w: 0.035, c: 0.5, b: 1 });
          bowl.push({ k: 'line', x1: 0.2, y1: 0.52, x2: 0.1, y2: 0.62, w: 0.035, c: 0.5, b: 1, wt: 0.1 });
        }
        for (let j = 0; j < 6; j++) { // droplets hopping out of the bowl
          const f = fract(lt * 0.42 + j / 6), side = (j % 2 ? 1 : -1) * (0.4 + 0.15 * (j % 3));
          bowl.push({ k: 'circ', x: -0.05 + side * 0.35 * f, y: 0.03 + 0.55 * f - 0.6 * f * f, rx: 0.022, c: 1, fill: 0.7, b: 1.1 * sin(PI * f), wt: 0.05 });
        }
        parts = place(a, { x: -0.33, y: 0.12 + 0.02 * sin(lt * 0.9), rot: -0.15 + 0.03 * sin(lt * 0.7) })
          .concat(place(bowl, { x: 0.33, y: -0.2 + 0.02 * sin(lt * 0.9 + 1.5), rot: 0.04 * sin(lt * 0.8 + 1) }));
      } else {
        parts = [
          { k: 'circ', x: 0, y: -0.05, rx: 0.4, ry: 0.42, c: 0.62, b: 0.6, fill: 0.45 },
          { k: 'circ', x: -0.08, y: 0.24, rx: 0.03, c: 0.2, fill: 0.8, wt: 0.05 },
          { k: 'circ', x: 0.04, y: 0.27, rx: 0.03, c: 0.2, fill: 0.8, wt: 0.05 },
          { k: 'circ', x: -0.03, y: 0.17, rx: 0.03, c: 0.2, fill: 0.8, wt: 0.05 },
          { k: 'circ', x: 0.15, y: 0.3, rx: 0.07, ry: 0.03, c: 1, b: 1.1, fill: 0.5, wt: 0.12 },
        ];
        for (let j = 0; j < 4; j++) parts.push({ k: 'arc', x: 0, y: -0.05, rx: 0.12 + j * 0.07, ry: 0.42, a0: PI * 0.6, a1: PI * 1.4, w: 0.012, c: 0.55, b: 0.4, wt: 0.12 });
        if (p.straw) {
          parts.push({ k: 'line', x1: 0.15, y1: 0.3, x2: 0.33, y2: 0.82, w: 0.04, c: 0.5, b: 1 });
          parts.push({ k: 'line', x1: -0.12, y1: 0.33, x2: -0.33, y2: 0.62, w: 0.02, c: 0.75, b: 0.8, wt: 0.1 });
          parts.push({ k: 'arc', x: -0.33, y: 0.6, rx: 0.2, ry: 0.13, a0: 0, a1: PI, w: 0.04, c: 0.83, b: 1, rot: 0.25 });
          for (let j = 1; j < 4; j++) {
            const ang = j * PI / 4 + 0.25;
            parts.push({ k: 'line', x1: -0.33, y1: 0.6, x2: -0.33 + 0.2 * cos(ang), y2: 0.6 + 0.13 * sin(ang), w: 0.012, c: 0.83, b: 0.6, wt: 0.06 });
          }
        }
        parts = place(parts, { x: 0, y: 0.02 * sin(lt * 1.0), rot: 0.05 * sin(lt * 0.8) });
      }
      drawParts(o, n, r, place(parts, { s: 1.1 * p.size }));
    },
  },

  glass: {
    describe: 'A tall glass of crystal white drink with ice, a straw and slow bubbles. sip:true makes the level drop and the drink rise up the straw, starting sipAt seconds after the scene begins. Glass, drink, chill, clean, sip, taste, refresh.',
    params: { sip: false, sipAt: 0.8, size: 1, ice: true },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, yb = -0.62 * S, yt = 0.5 * S, wb = 0.19 * S, wt = 0.27 * S;
      const hw = (y) => wb + (wt - wb) * (y - yb) / (yt - yb);
      const sipE = p.sip ? smooth(p.sipAt, p.sipAt + 2.6, lt) : 0;
      const level = (0.32 - 0.3 * sipE) * S;
      const sucking = p.sip ? smooth(p.sipAt - 0.3, p.sipAt + 0.4, lt) * (1 - smooth(p.sipAt + 2.4, p.sipAt + 3.2, lt)) : 0;
      const surf = (x) => level + 0.008 * S * sin(lt * 1.3 + x * 9);
      const sx0 = 0.07 * S, sx1 = 0.3 * S, sy1 = 0.85 * S;
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.22) { // the glass itself
          const q = r1[i];
          if (q < 0.55) { // sides
            const side = q < 0.275 ? -1 : 1;
            y = yb + r2[i] * (yt - yb); x = side * hw(y) + (r3[i] - 0.5) * 0.012;
            b = 0.45 + 0.4 * r4[i]; c = 0.85;
            if (side < 0 && r3[i] > 0.6) { x += 0.04 * S; b = 0.25 + 0.6 * smooth(0.3, 0.9, r2[i]); c = 1; } // highlight streak
          } else if (q < 0.8) { // thick base
            const th = r2[i] * TAU, rho = 0.9 + 0.1 * r3[i];
            x = wb * rho * cos(th); y = yb + 0.05 * S * rho * sin(th) - 0.03 * S * r4[i];
            b = 0.5 + 0.3 * r4[i]; c = 0.8;
          } else { // rim
            const th = r2[i] * TAU;
            x = wt * cos(th); y = yt + 0.06 * S * sin(th) + (r3[i] - 0.5) * 0.008;
            b = sin(th) > 0 ? 0.5 : 0.95; c = 0.9;
          }
        } else if (v < 0.62) { // the drink
          const top = level;
          if (r1[i] < 0.18) { // its surface, an ellipse
            const th = r2[i] * TAU, rho = sqrt(r3[i]);
            x = hw(top) * 0.97 * rho * cos(th); y = surf(x) + hw(top) * 0.17 * rho * sin(th);
            c = 1; b = 0.55 + 0.45 * (0.5 + 0.5 * sin(x * 18 + t * 1.5));
          } else {
            y = yb + 0.03 * S + r2[i] * (top - yb - 0.03 * S);
            x = (r3[i] * 2 - 1) * hw(y) * 0.94;
            c = 0.92 + 0.08 * r4[i]; b = 0.3 + 0.2 * (0.5 + 0.5 * sin(x * 7 + y * 5 + t * 0.6)) + 0.15 * smooth(top - 0.15 * S, top, y);
          }
        } else if (v < 0.74) { // ice cubes floating at the surface
          if (!p.ice) { x = (r1[i] * 2 - 1) * hw(level) * 0.8; y = level - r2[i] * 0.3 * S; c = 1; b = 0.3; }
          else {
            const k = floor(r1[i] * 3), sz = (0.1 - k * 0.012) * S;
            const cx = (k - 1) * 0.12 * S, cy = level - 0.02 * S - k * 0.05 * S + 0.01 * S * sin(lt * 1.1 + k * 2);
            const rot = 0.4 + k * 0.7 + 0.08 * sin(lt * 0.7 + k);
            let lx, ly;
            if (r2[i] < 0.7) { const d = r3[i] * 4, e = floor(d), f = d - e; const cs = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]]; lx = (cs[e][0] + (cs[e + 1][0] - cs[e][0]) * f) * sz / 2; ly = (cs[e][1] + (cs[e + 1][1] - cs[e][1]) * f) * sz / 2; b = 0.9; }
            else { lx = (r3[i] - 0.5) * sz; ly = (r4[i] - 0.5) * sz; b = 0.35; }
            x = cx + lx * cos(rot) - ly * sin(rot); y = cy + lx * sin(rot) + ly * cos(rot);
            c = 0.55 + 0.2 * r4[i];
          }
        } else if (v < 0.83) { // straw, with the drink climbing it while sipping
          const u = r1[i], sb = level - 0.25 * S;
          x = sx0 + (sx1 - sx0) * u + (r2[i] - 0.5) * 0.03 * S; y = sb + (sy1 - sb) * u;
          const inLiquid = y < level;
          const climb = sucking > 0 && !inLiquid && fract(u * 3 - lt * 1.4) < 0.5 * sucking + 0.2 * sucking;
          c = climb ? 1 : 0.5; b = inLiquid ? 0.35 : climb ? 1.1 : 0.9;
        } else if (v < 0.93) { // slow bubbles
          const f = fract(r1[i] + lt * (0.08 + 0.1 * r2[i]));
          y = yb + 0.05 * S + f * (level - yb - 0.06 * S);
          x = (r3[i] * 2 - 1) * hw(y) * 0.8 + 0.01 * sin(lt * 2 + r4[i] * 20);
          c = 1; b = 0.5 + 0.6 * sin(PI * f); s *= 0.8;
        } else { // cool sparkles and condensation around the glass
          const th = r1[i] * TAU, d = 0.32 * S + r2[i] * 0.6;
          x = d * 1.4 * cos(th); y = 0.0 + d * sin(th) * 0.95;
          c = 0.5 + 0.5 * r3[i]; b = 0.08 + 0.35 * pow(0.5 + 0.5 * sin(t * (0.6 + r4[i]) + r3[i] * 40), 4);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  splash: {
    describe: 'A slow-motion splash: a drop falls into a milky pool, a crown of liquid rises with droplets flying off it, ripples spread out. Repeats every period seconds. Drops, splash, refresh, taste.',
    params: { period: 3.6, size: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, ys = -0.3, NJ = 14;
      const f = fract(lt / p.period);
      const g = clamp01((f - 0.22) / 0.78); // time since impact, 0..1
      const hit = f >= 0.22;
      const h = hit ? 0.42 * S * (0.85 + 0.15 * intensity) * sin(PI * min(1, g * 1.35)) : 0;
      const rr0 = 0.26 * S + 0.12 * S * g;
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.38) { // the pool in perspective, with ripples
          const d = pow(r2[i], 1.4);
          y = ys + 0.02 - d * (ys + 1.05);
          x = (r1[i] * 2 - 1) * A * 1.05;
          const ex = x / (1 + d * 2.5), ey = (y - ys) / 0.3;
          const dist = sqrt(ex * ex + ey * ey);
          let rip = 0;
          for (let k = 0; k < 3; k++) {
            const R = (g - k * 0.12) * 1.1;
            if (hit && R > 0) rip += (1 - g) * Math.exp(-pow((dist - R - 0.25) / 0.035, 2));
          }
          c = 0.75 + 0.25 * r3[i]; b = 0.18 + 0.2 * (0.5 + 0.5 * sin(x * 6 + d * 30 - t * 0.8)) + 0.9 * rip;
        } else if (v < 0.68) { // the crown: a wall with jets
          const k = floor(r1[i] * NJ);
          const jet = r2[i] < 0.55;
          const th = jet ? (k + 0.5) / NJ * TAU : r1[i] * TAU;
          const q = r3[i];
          const hh = jet ? h : h * 0.55;
          const rr = rr0 + 0.12 * S * q * (hh / (0.42 * S + 1e-6));
          x = rr * cos(th) + (jet ? (r4[i] - 0.5) * 0.02 : 0); y = ys + rr * 0.28 * sin(th) + q * hh;
          const back = sin(th) > 0;
          c = 0.85 + 0.15 * q; b = (0.45 + 0.7 * q) * (back ? 0.55 : 1) * (hit ? 1 : 0.3);
        } else if (v < 0.8) { // droplets thrown from the jet tips
          const k = floor(r1[i] * NJ), th = (k + 0.5) / NJ * TAU;
          const tt = clamp01((g - 0.3) / 0.6);
          const out = rr0 + 0.12 * S + 0.45 * S * tt * (0.7 + 0.3 * hash(k));
          const lift = 0.42 * S * sin(PI * min(1, 0.3 * 1.35)) + 0.5 * S * tt - 0.95 * S * tt * tt;
          const th2 = r2[i] * TAU, rho = sqrt(r3[i]) * 0.022 * S;
          x = out * cos(th) + rho * cos(th2); y = ys + out * 0.28 * sin(th) + lift + rho * sin(th2);
          c = 1; b = tt > 0 && tt < 1 ? 1.1 * sin(PI * tt) + 0.1 : 0;
        } else if (v < 0.92) { // the falling drop, then the little rebound column
          const th2 = r1[i] * TAU, rho = sqrt(r2[i]);
          if (!hit) {
            const fy = f / 0.22;
            const cy = 0.95 - (0.95 - ys) * fy * fy;
            x = 0.05 * S * rho * cos(th2); y = cy + 0.07 * S * rho * sin(th2) * (sin(th2) > 0 ? 1.4 : 1);
            c = 1; b = 1.1 * smooth(0, 0.25, fy);
          } else {
            const hj = 0.38 * S * sin(PI * clamp01((g - 0.2) / 0.55));
            const top = r3[i] < 0.35;
            x = (top ? 0.035 * S * rho * cos(th2) : (r3[i] - 0.5) * 0.04 * S);
            y = ys + (top ? hj + 0.06 * S + 0.035 * S * rho * sin(th2) : r4[i] * hj);
            c = 1; b = hj > 0.01 ? (top ? 1.1 : 0.7) : 0;
          }
        } else { // mist and sparkles
          const th = r1[i] * TAU, d = 0.35 + 0.7 * r2[i];
          x = d * 1.5 * cos(th); y = 0.15 + d * 0.7 * sin(th);
          c = 0.6 + 0.4 * r3[i]; b = 0.06 + 0.3 * pow(0.5 + 0.5 * sin(t * (0.5 + r4[i]) + r3[i] * 50), 4);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  float: {
    describe: 'A striped swim ring floating on calm, glittering water, gently bobbing, with slow ripples spreading around it and a coconut drink resting on it (drink:false to remove). Floating, drifting, relaxing, warm and calm, "by the water".',
    params: { size: 1, drink: true },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, H = 0.35; // horizon
      const cx = 0.03 * sin(lt * 0.3), cy = -0.28 + 0.022 * sin(lt * 0.95);
      const tilt = 0.04 * sin(lt * 0.7 + 1);
      const R0 = 0.33 * S, RT = 0.115 * S, SQ = 0.36;
      const dShare = p.drink ? 0.06 : 0;
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.42) { // calm water to the horizon
          const j = floor(r2[i] * 60), z = 1 + pow(j / 60, 1.5) * 14;
          const gx = (r1[i] * 2 - 1) * A * z * 1.15;
          const hgt = 0.07 * sin(gx * 0.6 + z * 0.8 - t * 0.5) + 0.04 * sin(gx * 1.4 - z * 0.4 + t * 0.35);
          x = gx / z; y = H - (1.4 - hgt) / z;
          const glint = pow(0.5 + 0.5 * sin(gx * 3.1 + z * 2.3 - t * 0.9 + r3[i] * 2), 8);
          c = 0.22 + 0.3 * r3[i] + 0.5 * glint; b = pow(1 / z, 0.4) * (0.22 + 0.25 * r4[i] + 0.9 * glint);
        } else if (v < 0.5) { // sky haze above the horizon
          x = (r1[i] * 2 - 1) * A; y = H + 0.02 + pow(r2[i], 1.6) * 0.7;
          c = 0.75 + 0.25 * r3[i]; b = 0.08 + 0.22 * (1 - r2[i]) * (0.6 + 0.4 * sin(t * 0.4 + r4[i] * 30));
        } else if (v < 0.6) { // ripples spreading slowly from the ring
          const k = floor(r1[i] * 3), f = fract(lt * 0.12 + k / 3);
          const rr = R0 + RT + 0.05 + f * 0.95, th = r2[i] * TAU;
          x = cx + rr * cos(th); y = cy - 0.02 + rr * SQ * sin(th);
          c = 0.8 + 0.2 * r3[i]; b = 0.75 * sin(PI * f) * (0.5 + 0.5 * r4[i]);
        } else if (v < 1 - dShare) { // the swim ring: a striped torus
          const th = r1[i] * TAU, ph = r2[i] * PI * 1.25 - PI * 0.12;
          const rr = R0 + RT * cos(ph);
          let lx = rr * cos(th), ly = rr * SQ * sin(th) + RT * 0.95 * sin(ph);
          x = cx + lx * cos(tilt) - ly * sin(tilt); y = cy + lx * sin(tilt) + ly * cos(tilt);
          const stripe = floor(((th / TAU) * 8 + 0.25) % 8) % 2;
          c = stripe ? 0.98 : 0.67; b = (0.35 + 0.75 * max(0, sin(ph + 0.5))) * (sin(th) > 0 && cos(ph) < 0 ? 0.6 : 1);
        } else { // a little coconut drink resting on the ring
          const dx = cx + R0 * 0.75, dy = cy + 0.1;
          const q = r1[i];
          if (q < 0.65) { const th = r2[i] * TAU, rho = sqrt(r3[i]); x = dx + 0.09 * S * rho * cos(th); y = dy + 0.085 * S * rho * sin(th); c = 0.62; b = 0.4 + 0.3 * rho; }
          else if (q < 0.8) { const th = r2[i] * TAU; x = dx + 0.06 * S * cos(th); y = dy + 0.07 * S + 0.018 * S * sin(th); c = 1; b = 1; }
          else { const u = r2[i]; x = dx + 0.02 * S + u * 0.07 * S; y = dy + 0.07 * S + u * 0.2 * S; c = 0.5; b = 0.9; }
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  sailboat: {
    describe: 'A little sailboat with white sails drifting away across a calm sea, bobbing gently, getting smaller as it sails off to the right. A low golden sun on the horizon, or night:true for a moon in a starry velvet sky. Sailing away, drifting, freedom, leaving worries behind.',
    params: { night: false, drift: 1, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const H = -0.12; // horizon
      const go = smooth(0, 16, lt) * p.drift;
      const bx = -0.45 + 0.75 * go, sc = (0.75 - 0.22 * go) * p.size, by = H - 0.32 + 0.12 * go + 0.015 * sin(lt * 1.2);
      const sunX = 0.55, sunY = p.night ? 0.5 : H + 0.12, sunR = p.night ? 0.11 : 0.2;
      const nB = floor(n * 0.62);
      for (let i = 0; i < nB; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.58) { // calm sea with a glittering path under the sun or moon
          const j = floor(r2[i] * 55), z = 1 + pow(j / 55, 1.5) * 14;
          const gx = (r1[i] * 2 - 1) * A * z * 1.15;
          const hgt = 0.06 * sin(gx * 0.6 + z * 0.8 - t * 0.6) + 0.035 * sin(gx * 1.5 - z * 0.4 + t * 0.4);
          x = gx / z; y = H - (1.4 - hgt) / z;
          const path = abs(x - sunX) < (0.05 + 0.25 / z) * (0.7 + 0.3 * sin(j * 2.3 + t * 0.7));
          const glint = pow(0.5 + 0.5 * sin(gx * 3.1 + z * 2.3 - t * 0.9 + r3[i] * 2), 6);
          if (path) { c = p.night ? 0.95 : 0.72 + 0.2 * r3[i]; b = pow(1 / z, 0.3) * (0.4 + 0.8 * glint); }
          else { c = 0.3 + 0.2 * r3[i]; b = pow(1 / z, 0.35) * (0.32 + 0.25 * r4[i] + 0.6 * glint); }
        } else if (v < 0.78) { // sun or moon with a soft glow
          const rho = r2[i] < 0.6 ? sqrt(r3[i]) : 1 + pow(r3[i], 1.5) * 1.6, th = r1[i] * TAU;
          x = sunX + sunR * rho * cos(th); y = sunY + sunR * rho * sin(th);
          if (!p.night && y < H) y = H - (H - y) * 0.15;
          c = p.night ? 1 : (rho < 1 ? 0.9 + 0.1 * (1 - rho) : 0.68);
          b = rho < 1 ? 0.7 + 0.4 * (1 - rho) : 0.25 * (1 - (rho - 1) / 1.6);
          if (p.night && rho < 1) { const cx = cos(th) * rho + 0.45; b *= cx > 0.75 ? 0.25 : 1; } // a crescent shadow
        } else { // stars at night, warm haze by day
          x = (r1[i] * 2 - 1) * A; y = H + 0.03 + pow(r2[i], p.night ? 1 : 1.8) * (1.05 - H);
          if (p.night) { c = 0.85 + 0.15 * r3[i]; b = 0.2 + 0.9 * pow(0.5 + 0.5 * sin(t * (0.5 + r4[i]) + r3[i] * 40), 4); }
          else { c = 0.5 + 0.3 * r3[i]; b = 0.08 + 0.2 * (1 - r2[i]); }
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
      const boat = [
        { k: 'tri', x1: -0.42, y1: 0.03, x2: 0.42, y2: 0.03, x3: 0.3, y3: -0.1, c: 0.62, b: 0.75 },
        { k: 'tri', x1: -0.42, y1: 0.03, x2: 0.3, y2: -0.1, x3: -0.3, y3: -0.1, c: 0.62, b: 0.75 },
        { k: 'line', x1: 0, y1: 0.03, x2: 0, y2: 0.78, w: 0.02, c: 0.8, b: 0.9, wt: 0.25 },
        { k: 'tri', x1: 0.03, y1: 0.74, x2: 0.03, y2: 0.1, x3: 0.34, y3: 0.1, c: 1, b: 0.95, fill: 0.6 },
        { k: 'tri', x1: -0.03, y1: 0.66, x2: -0.03, y2: 0.12, x3: -0.28, y3: 0.12, c: 0.92, b: 0.85, fill: 0.6 },
        { k: 'tri', x1: 0, y1: 0.78, x2: 0, y2: 0.71, x3: 0.1, y3: 0.745, c: 0.5, b: 1, wt: 0.06 },
        { k: 'arc', x: 0, y: -0.12, rx: 0.5, ry: 0.035, a0: PI, a1: TAU, w: 0.02, c: 0.95, b: 0.5, wt: 0.2 }, // wake ripple
      ];
      drawParts(o, n - nB, r, place(boat, { x: bx, y: by, s: sc, rot: 0.04 * sin(lt * 1.1) }), nB);
    },
  },

  // ---------- gentle kids scenes (first used by "Safe at Home") ----------
  // Shared drawings: koalaParts, princessParts, houseParts, heartAt and homeSky live above SCENES.

  koala: {
    describe: 'A cute cartoon koala with big fluffy ears, a big nose and a little round belly, sitting and smiling. wake:true starts with sleepy closed eyes that open wakeAt seconds in, under a rising sun; wave:true waves one paw; mouth:"o" makes a small worried "oh"; shake (0..1) turns the head gently side to side for "no, no, no". Koala, Kiki, waking up, friends, animals.',
    params: { size: 1, wake: false, wakeAt: 1.6, wave: false, mouth: 'smile', shake: 0 },
    fill(o, n, { t, lt, A, r, p }) {
      const nK = p.wake ? floor(n * 0.72) : floor(n * 0.9);
      const open = p.wake ? smooth(p.wakeAt, p.wakeAt + 0.8, lt) : 1;
      const parts = place(koalaParts({ open, wave: p.wave, mouth: p.mouth, shake: p.shake }, lt), { y: 0.08, s: 1.25 * p.size, rot: 0.03 * sin(lt * 0.9) });
      drawParts(o, nK, r, parts); soften(o, 0, nK, 0.6);
      if (p.wake) sunrise(o, nK, n - nK, r, { lt, A, x: 0.78, rise: smooth(0, 5, lt) });
      else sparkles(o, nK, n - nK, r, { t, A });
    },
  },

  princess: {
    describe: 'A little cartoon princess (a toddler) with a sparkly crown, pigtails, rosy cheeks and a twirly dress, gently swaying and waving one hand. Princess, baby, girl, Becca, wanting to play.',
    params: { size: 1, wave: true },
    fill(o, n, { t, lt, A, r, p }) {
      const nP = floor(n * 0.9);
      drawParts(o, nP, r, place(princessParts({ wave: p.wave }, lt), { y: 0.02, s: 1.2 * p.size, rot: 0.035 * sin(lt * 1.1) })); soften(o, 0, nP, 0.6);
      sparkles(o, nP, n - nP, r, { t, A });
    },
  },

  friends: {
    describe: 'The koala and the little princess standing side by side on soft grass. hug:true makes them step together and hug hugAt seconds in, with a heart above; house:true puts a cosy little house behind them; hearts (a number) floats that many little hearts up around them. Friends, together, hugging, "nice and tight", "safe at home".',
    params: { size: 1, hug: false, hugAt: 1.2, house: false, hearts: 0 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size;
      const h = p.hug ? smooth(p.hugAt, p.hugAt + 1.6, lt) : 0;
      const gap = 0.42 - 0.2 * h;
      let parts = place(koalaParts({ open: 1, wave: !p.hug, mouth: 'smile' }, lt), { x: -gap * S, y: -0.05, s: 0.72 * S, rot: 0.03 * sin(lt) + 0.08 * h });
      parts = parts.concat(place(princessParts({ wave: !p.hug, hug: h }, lt), { x: gap * S, y: -0.05, s: 0.72 * S, rot: -0.03 * sin(lt + 1) - 0.08 * h }));
      if (p.hug) parts.push(...heartParts(0, 0.62 * S + 0.02 * sin(lt * 1.5), 0.17 * S * (0.6 + 0.4 * h), K2, 1.4 * h));
      parts.push(Ln(-1.3, -0.56, 1.3, -0.56, 0.02, K2, { b: 0.6, wt: 0.3 }));
      const nHouse = p.house ? floor(n * 0.22) : 0, nHearts = p.hearts > 0 ? floor(n * 0.1) : 0;
      const nF = floor(n * 0.62) - nHouse;
      drawParts(o, nF, r, parts); soften(o, 0, nF, 0.6);
      if (nHouse) drawParts(o, nHouse, r, place(houseParts(lt, 0.4, true, 0.45), { x: 0, y: -0.56, s: 1.25 }), nF);
      let i0 = nF + nHouse;
      if (nHearts) { floatHearts(o, i0, nHearts, r, { lt, A, count: p.hearts }); i0 += nHearts; }
      grassFill(o, i0, n - i0, r, { t, A, floor: -0.56 });
    },
  },

  bus: {
    describe: 'A big friendly yellow bus driving along a street, its wheels turning, with little houses and trees sliding past behind it. beep:true sends out soft "beep" sound rings from its horn; away:true makes it drive off slowly into the distance. Bus, wheels, street, "beep beep", driving, going far.',
    params: { size: 1, beep: false, away: false, speed: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size;
      const go = p.away ? smooth(0.5, 7, lt) : 0;
      const bx = 0.62 * go * A * 0.8, s = 1.05 * S * (1 - 0.55 * go), by = -0.32 + 0.22 * go + 0.008 * sin(lt * 6);
      const parts = busParts(lt * p.speed, p.beep);
      const nB = floor(n * 0.62);
      drawParts(o, nB, r, place(parts, { x: bx, y: by, s })); soften(o, 0, nB, 0.6);
      streetFill(o, nB, n - nB, r, { t, lt: lt * p.speed * (1 - 0.6 * go), A });
    },
  },

  house: {
    describe: 'A cosy little house with a pink roof, a front door, warm glowing windows and smoke curling from the chimney, on a soft green hill. sky picks what is above it: "sun", "moon" (stars, windows glow brighter) or "cycle" (the sun and moon take turns across the sky, every period seconds). heart:true puts a glowing heart in the round attic window. Home, safe, staying in, family, day and night.',
    params: { size: 1, sky: 'sun', period: 10, heart: true },
    fill(o, n, { t, lt, A, r, p }) {
      const night = p.sky === 'moon' ? 1 : p.sky === 'sun' ? 0 : 0.5 - 0.5 * cos(TAU * lt / p.period);
      const nH = floor(n * 0.6);
      drawParts(o, nH, r, place(houseParts(lt, night, p.heart), { x: 0, y: -0.52, s: 1.2 * p.size })); soften(o, 0, nH, 0.6);
      homeSky(o, nH, n - nH, r, { t, lt, A, kind: p.sky, period: p.period, floor: -0.52 });
    },
  },

  toys: {
    describe: 'A cosy pile of toys: a teddy bear sitting up, a stack of picture books, a striped ball rolling gently and toy blocks, with soft sparkles around. Toys, books, playing, playroom, care.',
    params: { size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const nT = floor(n * 0.9);
      drawParts(o, nT, r, place(toyParts(lt), { y: 0.02, s: 1.1 * p.size })); soften(o, 0, nT, 0.6);
      sparkles(o, nT, n - nT, r, { t, A });
    },
  },
  // ---------- cosmic spice scenes (first used by "Cosmic Salt Spice It Up") ----------
  // They all share a deep-space backdrop (spaceFill, at the end of this file).

  cosmos: {
    describe: 'Deep space: a dense field of twinkling stars, a big slowly turning spiral galaxy, a smaller one far away, soft nebula clouds and now and then a shooting star. Space, stars, cosmic, intros, outros, "magic", "higher".',
    params: { size: 1, spin: 0.08 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const nb = floor(n * 0.45);
      spaceFill(o, 0, nb, r, t, A, 1.6);
      for (let i = nb; i < n; i++) {
        const v = r1[i];
        let x, y, c, b, s = 0.55 + 0.8 * r4[i];
        if (v < 0.72) { // the big galaxy, tilted, left of centre
          const S = 0.72 * p.size, arm = floor(r2[i] * 2);
          const rr = pow(r3[i], 0.75) * S + (r0[i] - 0.5) * 0.05;
          const th = arm * PI + rr / S * 5 + lt * p.spin + (r4[i] - 0.5) * 1.1 * (1 - 0.4 * rr / S);
          const gx = rr * cos(th), gy = rr * sin(th) * 0.42;
          const core = r0[i] < 0.12;
          const cx = core ? 0.09 * S * sqrt(r3[i]) * cos(r2[i] * TAU * 7) : gx, cy = core ? 0.05 * S * sqrt(r3[i]) * sin(r2[i] * TAU * 7) : gy;
          const tilt = -0.35;
          x = -0.15 + cx * cos(tilt) - cy * sin(tilt); y = 0.08 + cx * sin(tilt) + cy * cos(tilt);
          c = core ? 0.92 + 0.08 * r4[i] : 0.25 + 0.55 * (rr / S) * (0.6 + 0.4 * r0[i]);
          b = core ? 1.1 : 0.2 + 0.7 * (1 - rr / S);
        } else if (v < 0.88) { // a small distant galaxy
          const rr = pow(r3[i], 0.8) * 0.2, th = floor(r2[i] * 3) * TAU / 3 + rr * 18 + lt * 0.12 + (r4[i] - 0.5) * 0.7;
          x = 0.62 * min(A, 1.6) + rr * cos(th); y = -0.48 + rr * sin(th) * 0.55;
          c = 0.5 + 0.45 * (1 - rr / 0.2); b = 0.25 + 0.6 * (1 - rr / 0.2);
        } else { // shooting stars, one every few seconds
          const k = floor(lt / 3.2), f = fract(lt / 3.2), q = r2[i];
          const sx = (hash(k + 1) * 1.4 - 0.2) * A, sy = 0.95 - hash(k + 7) * 0.3;
          const u = f * 1.6 - q * 0.35;
          x = sx - u * 0.9; y = sy - u * 0.45;
          c = 1 - 0.4 * q; b = u > 0 && u < 1 ? (1 - q) * 1.1 * sin(PI * min(1, f * 1.5)) : 0; s *= 1 - 0.5 * q;
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  shaker: {
    describe: 'A glass spice shaker tipped upside down, shaking smoothly from side to side, sprinkling glittering red, orange and gold grains that drift down and slowly turn into twinkling stars, in deep space. Sprinkle, shake, dash, spice, salt, "magic dust". shake is how fast it shakes (0 holds it still); x/y move it.',
    params: { size: 1, shake: 1, x: -0.3, y: 0.42 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, sh = p.shake;
      const pose = (tt) => {
        const w = sin(tt * 4.2 * sh), a = -PI * 0.8 + 0.16 * w * min(1, sh);
        return { a, gx: p.x + 0.07 * w * min(1, sh), gy: p.y + 0.025 * sin(tt * 8.4 * sh) * min(1, sh) };
      };
      const P = pose(lt);
      const nb = floor(n * 0.2), np = floor(n * 0.38);
      spaceFill(o, 0, nb, r, t, A, 1);
      const star = (cx, cy, R) => {
        const pts = [];
        for (let k = 0; k < 5; k++) { const a = PI / 2 + k * TAU / 5; pts.push([cx + R * cos(a), cy + R * sin(a)]); }
        return [0, 2, 4, 1, 3].map((k, j, arr) => { const a = pts[k], b2 = pts[arr[(j + 1) % 5]]; return { k: 'line', x1: a[0], y1: a[1], x2: b2[0], y2: b2[1], w: 0.012, c: 1, b: 1.2, wt: 0.06 }; });
      };
      const parts = [
        { k: 'rect', x: 0, y: -0.06, w: 0.3, h: 0.44, c: 0.9, b: 0.75, fill: 0.08 },
        { k: 'rect', x: 0, y: -0.12, w: 0.25, h: 0.3, c: 0.55, b: 0.5, fill: 0.95 },
        { k: 'rect', x: 0, y: -0.05, w: 0.305, h: 0.15, c: 0.83, b: 0.75, fill: 0.55 },
        { k: 'rect', x: 0, y: 0.185, w: 0.26, h: 0.05, c: 0.85, b: 0.6, fill: 0.3 },
        { k: 'rect', x: 0, y: 0.27, w: 0.32, h: 0.12, c: 0.72, b: 0.95, fill: 0.4 },
        { k: 'circ', x: 0, y: 0.33, rx: 0.16, ry: 0.025, c: 0.95, b: 1, fill: 0.2 },
        ...star(0, -0.05, 0.055),
      ];
      for (let k = -2; k <= 2; k++) parts.push({ k: 'circ', x: k * 0.05, y: 0.33, rx: 0.011, c: 0.17, b: 0.2, fill: 1, wt: 0.03 });
      drawParts(o, np, r, place(parts, { x: P.gx, y: P.gy, s: S, rot: P.a }), nb);
      // the grains: each one leaves the holes at its own moment and follows where the shaker was then
      const life = 3.4;
      for (let i = nb + np; i < n; i++) {
        const f = fract(r1[i] + lt / life), te = lt - f * life;
        const Q = pose(te), off = (r2[i] - 0.5) * 0.24 * S;
        const lx = off, ly = 0.34 * S, ca = cos(Q.a), sa = sin(Q.a);
        const nx = Q.gx + lx * ca - ly * sa, ny = Q.gy + lx * sa + ly * ca;
        const tau = f * life, d = (1 - Math.exp(-1.5 * tau)) / 1.5;
        const spd = (0.55 + 0.6 * r3[i]) * (0.85 + 0.15 * intensity);
        const ang = -PI / 2 + (r2[i] - 0.5) * 1.3 + 0.35 + 0.6 * (r4[i] - 0.5);
        let x = nx + spd * cos(ang) * d + 0.03 * sin(tau * 2 + r0[i] * 30);
        let y = ny + spd * sin(ang) * d - 0.03 * tau;
        const toStar = smooth(0.25, 0.75, f);
        const tw = 0.5 + 0.5 * sin(t * (2 + 3 * r4[i]) + r0[i] * 50);
        o.x[i] = x; o.y[i] = y;
        o.c[i] = (0.5 + 0.4 * r4[i]) * (1 - toStar) + (0.9 + 0.1 * r3[i]) * toStar;
        o.b[i] = (0.5 + 0.7 * tw) * smooth(0, 0.04, f) * (1 - smooth(0.85, 1, f) * 0.7);
        o.s[i] = (0.5 + 0.6 * r4[i]) * (1 + 0.5 * toStar * (r3[i] > 0.8 ? 1 : 0));
      }
    },
  },

  fries: {
    describe: 'A carton of hot fries with spice sprinkles glittering down onto them and steam curling up, in deep space. flames:true lights warm flames around the carton. Fries, food, "hot fries", a dish, bakin\', the meal.',
    params: { size: 1, flames: false, sprinkle: true },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, cy = -0.12 + 0.015 * sin(lt * 1.1);
      const nb = floor(n * 0.16), nf = p.flames ? floor(n * 0.2) : 0, ns = floor(n * 0.16), nc = n - nb - nf - ns;
      spaceFill(o, 0, nb, r, t, A, 1);
      if (nf) flameFill(o, nb, nf, r, lt, { x: 0, y: cy - 0.5 * S, w: 1.6 * S, h: 0.95 * S * (0.85 + 0.15 * intensity) });
      drawParts(o, nc, r, place(friesParts(lt), { x: 0, y: cy, s: S }), nb + nf);
      for (let i = nb + nf + nc; i < n; i++) {
        let x, y, c, b, s = 0.5 + 0.6 * r4[i];
        if (r0[i] < 0.7 && p.sprinkle) { // sprinkles falling onto the fries
          const f = fract(r1[i] + lt * (0.45 + 0.25 * r2[i]));
          x = ((r3[i] - 0.5) * (0.35 + 0.4 * f) + 0.04 * sin(f * 5 + r2[i] * 20)) * S; y = cy + (1.0 - f * 0.72) * S;
          c = 0.5 + 0.5 * r2[i]; b = (0.3 + 0.8 * pow(0.5 + 0.5 * sin(t * 6 + r0[i] * 60), 3)) * smooth(0, 0.35, f) * (1 - smooth(0.85, 1, f)) * (r1[i] < 0.6 ? 1 : 0.35);
        } else { // steam
          const k = floor(r3[i] * 4), f = fract(r1[i] + lt * 0.22);
          x = ((k - 1.5) * 0.14 + 0.05 * sin(f * 7 - lt * 1.6 + k * 2) * (0.3 + f)) * S; y = cy + (0.45 + f * 0.6) * S;
          c = 0.95; b = 0.28 * sin(PI * f);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  chili: {
    describe: 'A big curved red chili pepper with a little gold stem, gently rocking, with warm flames rising around it (flames 0 to 1.5, 0 for none) and sparks drifting up, in deep space. Heat, spice, hot, bold, fire, "turn up the heat".',
    params: { size: 1, flames: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size;
      const nb = floor(n * 0.15), nf = p.flames > 0 ? floor(n * 0.32) : 0, np = n - nb - nf;
      spaceFill(o, 0, nb, r, t, A, 1);
      if (nf) flameFill(o, nb, nf, r, lt, { x: 0, y: -0.85 * S, w: 1.7 * S, h: 1.2 * S * p.flames * (0.85 + 0.15 * intensity) });
      const parts = [];
      const body = (u) => { const a = PI * (0.95 - 0.75 * u); return [0.55 * cos(a) + 0.05, -0.05 + 0.32 * sin(a) - 0.25 * u * u]; };
      for (let j = 0; j < 14; j++) {
        const u = j / 13, [x, y] = body(u), rad = 0.13 * (1 - pow(u, 1.6)) + 0.018;
        parts.push({ k: 'circ', x, y, rx: rad, ry: rad * 0.95, c: 0.5 + 0.04 * (j % 2), b: 0.75, fill: 0.92 });
      }
      const [hx, hy] = body(0);
      parts.push({ k: 'arc', x: hx - 0.03, y: hy + 0.05, rx: 0.11, ry: 0.06, a0: -0.3, a1: 1.3, w: 0.05, c: 0.6, b: 0.9 }); // the calyx
      parts.push({ k: 'line', x1: hx - 0.04, y1: hy + 0.1, x2: hx - 0.13, y2: hy + 0.27, w: 0.04, c: 0.83, b: 1 }); // stem
      parts.push({ k: 'arc', x: 0.0, y: 0.12, rx: 0.35, ry: 0.12, a0: PI * 0.25, a1: PI * 0.75, w: 0.025, c: 1, b: 1.2, wt: 0.15 }); // shine
      drawParts(o, np, r, place(parts, { x: 0, y: 0.08 + 0.02 * sin(lt * 1.2), s: 1.1 * S, rot: 0.06 * sin(lt * 0.9) }), nb + nf);
    },
  },

  chefhat: {
    describe: 'A puffy white chef\'s hat tipping and bobbing proudly, with gold sparkles twinkling around it, in deep space. Chefs, cooking, "yes, chef!", game-changer, pride.',
    params: { size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, nb = floor(n * 0.18);
      spaceFill(o, 0, nb, r, t, A, 1);
      const parts = [
        { k: 'circ', x: -0.24, y: 0.16, rx: 0.19, c: 0.96, b: 0.7, fill: 0.8 },
        { k: 'circ', x: 0.24, y: 0.16, rx: 0.19, c: 0.96, b: 0.7, fill: 0.8 },
        { k: 'circ', x: 0, y: 0.28, rx: 0.24, c: 1, b: 0.75, fill: 0.8 },
        { k: 'circ', x: 0, y: 0.08, rx: 0.3, ry: 0.15, c: 0.95, b: 0.45, fill: 1 },
        { k: 'rect', x: 0, y: -0.1, w: 0.46, h: 0.26, c: 0.95, b: 0.5, fill: 0.85 },
        { k: 'rect', x: 0, y: -0.28, w: 0.5, h: 0.12, c: 0.83, b: 0.9, fill: 0.4 },
      ];
      for (const lx of [-0.13, 0, 0.13]) parts.push({ k: 'line', x1: lx, y1: -0.21, x2: lx * 1.2, y2: 0.06, w: 0.012, c: 0.75, b: 0.6, wt: 0.08 });
      for (let k = 0; k < 7; k++) { // twinkling four-point sparkles
        const a = k * 0.9 + 0.3, d = 0.62 + 0.12 * (k % 3), sx = d * 1.15 * cos(a), sy = 0.05 + d * 0.75 * sin(a);
        const tw = pow(0.5 + 0.5 * sin(lt * 2.1 + k * 1.9), 2), R = 0.05 + 0.03 * (k % 2);
        parts.push({ k: 'line', x1: sx - R, y1: sy, x2: sx + R, y2: sy, w: 0.012, c: 0.83 + 0.17 * (k % 2), b: 0.2 + 1.0 * tw, wt: 0.06 });
        parts.push({ k: 'line', x1: sx, y1: sy - R, x2: sx, y2: sy + R, w: 0.012, c: 0.83 + 0.17 * (k % 2), b: 0.2 + 1.0 * tw, wt: 0.06 });
      }
      const tip = 0.12 * sin(PI * smooth(0.2, 1.6, lt)) + 0.05 * sin(lt * 1.3);
      drawParts(o, n - nb, r, place(parts, { x: 0, y: 0.02 * sin(lt * 1.7), s: 1.15 * S, rot: tip }), nb);
    },
  },

  zing: {
    describe: 'A comic-book burst: a spiky gold star slowly turning, sparks flying out of its points and a shouted word in the middle (text, default "ZING!"; keep it short, like "GO!" or "YUM!"). Shouts, flavour hits, "Zing!", "Go!", big moments.',
    params: { text: 'ZING!', size: 1, spikes: 14 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size * (0.75 + 0.25 * smooth(0, 0.6, lt)), K = p.spikes;
      const rot = 0.12 * lt, R1 = 0.68 * S, R2 = 0.46 * S;
      const T = sampleText(p.text || ' '), fit = min(0.42 * S * 1.9, (R2 * 1.55) / max(0.01, T.half));
      const nb = floor(n * 0.1);
      spaceFill(o, 0, nb, r, t, A, 1);
      const pt = (k) => { const R = k % 2 ? R2 : R1 * (1 + 0.06 * sin(lt * 1.5 + k)); const a = rot + k * PI / K; return [R * cos(a) * 1.15, R * sin(a)]; };
      for (let i = nb; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.45) { // the word
          const j = floor(r1[i] * T.count);
          x = T.pts[j * 2] * fit + (r2[i] - 0.5) * 0.005; y = T.pts[j * 2 + 1] * fit + (r3[i] - 0.5) * 0.005;
          c = 0.92 + 0.08 * r4[i]; b = 1.05;
        } else if (v < 0.7) { // the spiky outline
          const k = floor(r1[i] * 2 * K), [ax, ay] = pt(k), [bx, by] = pt(k + 1), u = r2[i];
          x = ax + (bx - ax) * u + (r3[i] - 0.5) * 0.012; y = ay + (by - ay) * u + (r4[i] - 0.5) * 0.012;
          c = 0.83; b = 1;
        } else if (v < 0.84) { // a warm glow inside the burst
          const a = r1[i] * TAU, d = sqrt(r2[i]) * R2 * 0.95;
          x = d * cos(a) * 1.15; y = d * sin(a); c = 0.55 + 0.15 * r3[i]; b = 0.16 + 0.12 * r4[i];
        } else { // sparks flying out of the points
          const k = floor(r1[i] * K) * 2, a = rot + k * PI / K + (r3[i] - 0.5) * 0.25;
          const f = fract(r2[i] + lt * 0.55 * (0.8 + 0.2 * intensity)), d = R1 * (1.05 + f * 0.9);
          x = d * cos(a) * 1.15; y = d * sin(a); c = 0.6 + 0.4 * r3[i]; b = 1.1 * (1 - f);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  tongue: {
    describe: 'Big smiling cartoon lips with a tongue licking slowly across the top lip, and little gold sparkles of flavour popping around it, in deep space. lick is how many licks per second (0 keeps the tongue still, poking out). Tongue, taste, lick, yum, "taste buds tingle", crave.',
    params: { size: 1, lick: 0.6 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, nb = floor(n * 0.16);
      spaceFill(o, 0, nb, r, t, A, 1);
      const ph = p.lick > 0 ? sin(lt * PI * p.lick) : 0.4;
      const tx = 0.3 * ph, ty = 0.09 - 0.05 * ph * ph;
      const parts = [
        { k: 'circ', x: 0, y: -0.06, rx: 0.38, ry: 0.19, c: 0.12, b: 0.35, fill: 0.9 }, // inside the mouth
        { k: 'arc', x: 0, y: 0.06, rx: 0.48, ry: 0.36, a0: PI * 1.04, a1: PI * 1.96, w: 0.1, c: 0.5, b: 0.95 }, // lower lip
        { k: 'arc', x: 0, y: 0.12, rx: 0.48, ry: 0.1, a0: PI * 1.02, a1: PI * 1.98, w: 0.07, c: 0.5, b: 0.95 }, // upper lip
        { k: 'arc', x: -0.13, y: 0.04, rx: 0.14, ry: 0.06, a0: 0.15, a1: PI - 0.4, w: 0.05, c: 0.52, b: 0.9 }, // cupid's bow
        { k: 'arc', x: 0.13, y: 0.04, rx: 0.14, ry: 0.06, a0: 0.4, a1: PI - 0.15, w: 0.05, c: 0.52, b: 0.9 },
        { k: 'rect', x: 0, y: 0.0, w: 0.5, h: 0.055, c: 1, b: 0.45, fill: 0.9 }, // teeth
        { k: 'circ', x: tx, y: ty, rx: 0.15, ry: 0.1, c: 0.64, b: 1.1, fill: 0.75, rot: -0.5 * ph }, // tongue
        { k: 'line', x1: tx, y1: ty - 0.06, x2: tx * 0.4, y2: -0.08, w: 0.11, c: 0.58, b: 0.6 },
        { k: 'line', x1: tx - 0.05, y1: ty, x2: tx + 0.05, y2: ty + 0.005, w: 0.008, c: 0.45, b: 0.7, wt: 0.03 },
      ];
      for (let k = 0; k < 9; k++) { // flavour sparkles popping around the mouth
        const f = fract(lt * 0.35 + k / 9), a = k * 2.4 + 0.5, d = 0.55 + 0.25 * f;
        const sx = d * 1.2 * cos(a), sy = d * 0.8 * sin(a), R = 0.035 * sin(PI * f) + 0.01;
        parts.push({ k: 'line', x1: sx - R, y1: sy, x2: sx + R, y2: sy, w: 0.01, c: 0.83, b: sin(PI * f), wt: 0.05 });
        parts.push({ k: 'line', x1: sx, y1: sy - R, x2: sx, y2: sy + R, w: 0.01, c: 0.83, b: sin(PI * f), wt: 0.05 });
      }
      drawParts(o, n - nb, r, place(parts, { x: 0, y: 0.02 * sin(lt * 1.1), s: 1.25 * S, rot: 0.03 * sin(lt * 0.8) }), nb);
    },
  },

  launch: {
    describe: 'The meal takes off: a carton of fries rises up with a warm rocket flame under it while stars streak past faster and faster and glittering spice trails behind. "Take it higher", "to the stars", endings, lift-off. rise is the seconds it takes to climb.',
    params: { size: 1, rise: 6 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size * 0.8, e = smooth(0, p.rise, lt);
      const cy = -0.45 + 0.6 * e + 0.015 * sin(lt * 1.3), cx = 0.02 * sin(lt * 0.9);
      const warp = 0.15 + 1.4 * e;
      const ns = floor(n * 0.34), nf = floor(n * 0.2), nt = floor(n * 0.1), nc = n - ns - nf - nt;
      for (let i = 0; i < ns; i++) { // stars streaking down past us
        const y0 = 1.1 - fract(r3[i] + lt * warp * (0.15 + 0.35 * r2[i]) + lt * 0.02) * 2.2;
        const len = 0.02 + 0.25 * e * (0.3 + r2[i]);
        o.x[i] = (r1[i] * 2 - 1) * A * 1.05; o.y[i] = y0 + r4[i] * len;
        o.c[i] = r0[i] < 0.75 ? 0.95 : 0.33 + 0.5 * r2[i];
        o.b[i] = (0.15 + 0.5 * pow(0.5 + 0.5 * sin(t * (0.7 + r2[i]) + r0[i] * 40), 2)) * (1 - 0.6 * r4[i] * e);
        o.s[i] = 0.5 + 0.6 * r2[i];
      }
      flameFill(o, ns, nf, r, lt * 1.4, { x: cx, y: cy - 0.36 * S, w: 0.42 * S, h: -(0.55 + 0.35 * e) * S * (0.85 + 0.15 * intensity) });
      for (let i = ns + nf; i < ns + nf + nt; i++) { // glittering spice trail
        const f = fract(r1[i] + lt * 0.5);
        o.x[i] = cx + (r2[i] - 0.5) * 0.25 * S * (1 + 2 * f) + 0.04 * sin(f * 9 + r3[i] * 30);
        o.y[i] = cy - 0.4 * S - f * 1.2;
        o.c[i] = 0.5 + 0.5 * r3[i]; o.b[i] = (1 - f) * (0.5 + 0.6 * (0.5 + 0.5 * sin(t * 7 + r0[i] * 70))); o.s[i] = 0.5 + 0.6 * r4[i];
      }
      drawParts(o, nc, r, place(friesParts(lt), { x: cx, y: cy, s: S, rot: 0.03 * sin(lt * 1.1) }), ns + nf + nt);
    },
  },

  // ---------- outback scenes (first used by "Wrong Way Right Time" and "It's the Journey") ----------
  // Colour spots (K0 .. K6) for a 7-colour palette ordered: near black, deep red-brown,
  // eucalyptus green, ochre red, pub amber, gold, cream. Most share a red-dirt outback
  // backdrop (outbackFill), a bloke in a bush hat (blokeParts) and a pub glow (pubGlow),
  // all at the end of this file.

  outback: {
    describe: 'A wide outback landscape: red soil plains with spinifex tufts, flat-topped mesas on the horizon and a big sky. sky: "dawn" (the sun rises slowly; sunrise, new days, "set off early"), "sun" (a low golden sun), "noon" (sun high overhead) or "stars" (a starry night with the Milky Way). Red soil, open road, wide open spaces, "nowhere", calm endings.',
    params: { sky: 'dawn', rise: 9 },
    fill(o, n, { t, lt, A, r, p }) {
      outbackFill(o, 0, n, r, { t, lt, A, floor: -0.35, sky: p.sky, rise: smooth(0, p.rise, lt), big: true });
    },
  },

  map: {
    describe: 'A folded paper road map with a winding dotted route, little gum trees, a compass and an X marking the spot, held up over the red outback. flip:true slowly turns it upside down (the compass arrow ends up pointing down). Maps, plans, directions, "upside-down", "topsy-turvy", lost.',
    params: { size: 1, flip: true },
    fill(o, n, { t, lt, A, r, p }) {
      const nb = floor(n * 0.24);
      outbackFill(o, 0, nb, r, { t, lt, A, floor: -0.62, sky: 'sun' });
      const parts = [
        Rb(0, -0.38, 1.24, 0.76, K6, { fill: 0.25, b: 0.4 }),
        Ln(-0.207, -0.38, -0.207, 0.38, 0.008, K5, { b: 0.5, wt: 0.06 }), Ln(0.207, -0.38, 0.207, 0.38, 0.008, K5, { b: 0.5, wt: 0.06 }),
        Ln(-0.62, 0, 0.62, 0, 0.006, K5, { b: 0.35, wt: 0.05 }),
        Ac(-0.62, 0.38, 0.3, 0.22, -PI / 2, 0, 0.018, K2, { b: 0.9 }), // a coastline in the corner
      ];
      let px = 0, py = 0;
      for (let k = 0; k < 16; k++) {
        const u = k / 15, x = -0.48 + 0.86 * u, y = -0.18 + 0.2 * sin(u * 7.5) * (1 - 0.3 * u) + 0.1 * u;
        parts.push(Ci(x, y, 0.017, 0.017, K3, { fill: 0.8, b: 1.4, wt: 0.03 }));
        px = x; py = y;
      }
      parts.push(Ln(px - 0.05, py - 0.05, px + 0.05, py + 0.05, 0.022, K3, { b: 1.5 }), Ln(px - 0.05, py + 0.05, px + 0.05, py - 0.05, 0.022, K3, { b: 1.5 }));
      parts.push(Ci(-0.48, -0.18, 0.03, 0.03, K2, { fill: 0.6, b: 1.3, wt: 0.04 }));
      for (const [tx, ty] of [[-0.3, 0.2], [-0.12, -0.28], [0.08, 0.22], [0.3, -0.27], [-0.42, 0.05]]) {
        parts.push(Ci(tx, ty + 0.03, 0.04, 0.035, K2, { fill: 0.7, wt: 0.03 }), Ln(tx, ty - 0.03, tx, ty + 0.01, 0.008, K6, { b: 0.6, wt: 0.01 }));
      }
      const cx = 0.46, cy = 0.23;
      parts.push(Ci(cx, cy, 0.085, 0.085, K5, { fill: 0.05, wt: 0.07 }),
        Tr(cx, cy + 0.08, cx - 0.03, cy, cx + 0.03, cy, K5, { b: 1.6, wt: 0.06 }), Tr(cx, cy - 0.08, cx - 0.03, cy, cx + 0.03, cy, K3, { wt: 0.04 }),
        Ln(cx - 0.02, cy + 0.11, cx - 0.02, cy + 0.15, 0.01, K6, { b: 1.3, wt: 0.015 }), Ln(cx - 0.02, cy + 0.15, cx + 0.02, cy + 0.11, 0.01, K6, { b: 1.3, wt: 0.015 }), Ln(cx + 0.02, cy + 0.11, cx + 0.02, cy + 0.15, 0.01, K6, { b: 1.3, wt: 0.015 }));
      const rot = (p.flip ? PI * smooth(0.4, 2.8, lt) : 0) + 0.04 * sin(lt * 1.1);
      drawParts(o, n - nb, r, place(parts, { x: 0, y: 0.08 + 0.02 * sin(lt * 0.9), s: 1.1 * p.size, rot }), nb);
      soften(o, nb, n - nb, 0.85);
    },
  },

  chips: {
    describe: 'A puffed-up packet of chips gently swelling like it is mostly air, with golden chips tumbling out of the top and little air bubbles floating away, over the red outback at night. Snacks, chips, "mostly chips and air", road-trip food, treats.',
    params: { size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const nb = floor(n * 0.2);
      outbackFill(o, 0, nb, r, { t, lt, A, floor: -0.7, sky: 'stars' });
      const puff = 1 + 0.05 * sin(lt * 1.3), W2 = 0.3 * puff;
      const parts = [
        Ci(0, -0.02, W2 + 0.02, 0.44, K4, { fill: 0.3, b: 0.75 }), Rb(0, -0.4, 2 * W2, 0.8, K4, { fill: 0.25, b: 0.5 }),
        Ln(-W2, -0.24, W2, -0.24, 0.05, K3, { b: 1.1 }),
        Ci(0, -0.1, 0.09, 0.055, K5, { fill: 0.85, b: 1, rot: 0.3 }), Ci(0.08, -0.07, 0.07, 0.045, K5, { fill: 0.85, b: 0.9, rot: -0.4 }),
      ];
      for (let k = 0; k < 9; k++) {
        const x0 = (k / 9 - 0.5) * 2 * W2, x1 = ((k + 0.5) / 9 - 0.5) * 2 * W2;
        parts.push(Ln(x0, 0.4, x1, 0.45, 0.012, K5, { wt: 0.02 }), Ln(x0, -0.4, x1, -0.45, 0.012, K5, { wt: 0.02 }));
      }
      for (let k = 0; k < 6; k++) { // chips tumbling out of the top
        const f = fract(lt * 0.22 + k / 6), side = k % 2 ? 1 : -1;
        const x = 0.04 * (k - 2.5) + side * f * (0.35 + 0.08 * k), y = 0.45 + sin(PI * f * 0.9) * 0.42 - f * f * 0.25;
        parts.push(Ci(x, y, 0.065, 0.04, K5, { fill: 0.8, b: 0.15 + 1.0 * sin(PI * f), wt: 0.05, rot: f * 6 + k }));
      }
      for (let k = 0; k < 7; k++) { // air bubbles
        const f = fract(lt * 0.15 + k / 7), x = (hash(k + 1) - 0.5) * 1.3 + 0.05 * sin(lt + k), R = 0.03 + 0.04 * hash(k + 5);
        parts.push(Ci(x, -0.1 + f * 1.0, R, R, K6, { fill: 0.05, b: 0.6 * sin(PI * f), wt: 0.04 }));
      }
      const nt = floor(n * 0.08), g = { x: 0, y: 0.04 + 0.02 * sin(lt * 1.1), s: 1.1 * p.size, rot: 0.05 * sin(lt * 0.8) };
      drawParts(o, n - nb - nt, r, place(parts, g), nb);
      labelText(o, n - nt, nt, r, 'CHIPS', { x: g.x - sin(g.rot) * 0.1 * g.s, y: g.y + cos(g.rot) * 0.1 * g.s, h: 0.09 * g.s, c: K6, rot: g.rot });
    },
  },

  roadtrip: {
    describe: 'A little amber station wagon with an esky on the roof driving along a red dirt road through the outback, wheels turning, dust puffing behind and spinifex sliding past. goat:true makes it a bumpy goat track, rocking the car, with a winding track and goats watching. sign:"20 KM" sends a roadside sign sliding past. sky: "sun", "dawn" (for "set off early") or "stars". Road trips, driving, the journey, missed turns.',
    params: { size: 1, goat: false, sky: 'sun', speed: 1, sign: '' },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, F = -0.4, sp = p.speed;
      const nb = floor(n * 0.4), ns = p.sign ? floor(n * 0.08) : 0, nc = n - nb - ns;
      outbackFill(o, 0, nb, r, { t, lt, A, floor: F, sky: p.sky, move: lt * 0.55 * sp, rise: smooth(0, 9, lt) });
      const bump = p.goat ? 0.022 * sin(lt * 4.3) + 0.012 * sin(lt * 7.1 + 1) : 0.006 * sin(lt * 7);
      const rock = p.goat ? 0.07 * sin(lt * 2.3) + 0.03 * sin(lt * 3.7) : 0.01 * sin(lt * 3);
      const car = carParts(lt * sp);
      for (let k = 0; k < 5; k++) {
        const f = fract(lt * 0.8 * sp + k / 5);
        car.push(Ci(-0.58 - f * 0.55, 0.02 + f * 0.16, 0.04 + 0.09 * f, 0.03 + 0.07 * f, K3, { fill: 0.6, b: 0.7 * (1 - f), wt: 0.06 }));
      }
      let parts = place(car, { x: -0.1, y: F - 0.16 + 0.11 * 1.25 * S + bump, s: 1.25 * S, rot: rock });
      if (p.goat) {
        const track = [];
        for (let k = 0; k < 18; k++) {
          const u0 = k / 18, u1 = (k + 1) / 18, pt = (u) => [0.55 * A * 0.6 + 0.35 * sin(u * 8) * (1 - u) * 0.8, -0.95 + (F + 0.95 + 0.25) * pow(u, 0.8)];
          const [x0, y0] = pt(u0), [x1, y1] = pt(u1);
          track.push(Ln(x0, y0, x1, y1, 0.1 * (1 - u0) + 0.012, K3, { b: 0.35, fill: 0.5 }));
        }
        track.push(Tr(0.3 * A, F, 0.95 * A, F, 0.7 * A, F + 0.3, K3, { b: 0.6 }));
        for (const [gx, gy, fx] of [[-0.75, F - 0.25, 1], [0.62 * A, F + 0.31, -1], [-0.55 * A, F + 0.03, 1]]) {
          track.push(Ci(gx, gy - 0.06, 0.12, 0.06, K3, { half: true, fill: 0.5, b: 0.6 }), ...place(goatParts(lt), { x: gx, y: gy, s: 0.7, fx }));
        }
        parts = track.concat(parts);
      }
      drawParts(o, nc, r, parts, nb);
      if (ns) {
        const sx = A * 1.15 - fract(lt * 0.08 * sp) * A * 2.6, sy = F + 0.18;
        drawParts(o, floor(ns * 0.5), r, [Ln(sx, F - 0.15, sx, sy, 0.02, K3, { b: 1 }), Rb(sx, sy, 0.34, 0.14, K5, { fill: 0.15, b: 0.9 })], nb + nc);
        labelText(o, nb + nc + floor(ns * 0.5), ns - floor(ns * 0.5), r, p.sign, { x: sx, y: sy + 0.07, h: 0.06, c: K6 });
      }
    },
  },

  lookout: {
    describe: 'A scenic lookout high above a wide red gorge at sunset: layers of ranges fading into the distance, a river winding through the valley, a railing in front and two mates leaning on it from behind, cold beers in hand. The view, "scenic", "the view was mint", sunsets, taking it all in.',
    params: { size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const nb = floor(n * 0.62);
      const ridge = (L, x) => [0.12, -0.08, -0.3][L] + 0.06 * sin(x * (1.6 + L * 0.7) + L * 2.1) + 0.035 * sin(x * (4.1 + L) + L) + (L === 2 ? 0.08 * abs(x) : 0);
      for (let i = 0; i < nb; i++) {
        const v = r0[i];
        let x = (r1[i] * 2 - 1) * A * 1.05, y, c, b, s = 0.5 + 0.6 * r4[i];
        if (v < 0.62) { // three ranges
          const L = floor(v / 0.62 * 3), top = ridge(L, x), d = r3[i] < 0.3 ? r3[i] * 0.03 : pow(r3[i], 1.5) * 0.55;
          y = top - d; c = [K4, K3, K2][L]; b = r3[i] < 0.3 ? [0.55, 0.7, 0.6][L] : [0.2, 0.22, 0.2][L] * (1 - d);
        } else if (v < 0.78) { // sun
          const th = r1[i] * TAU, rho = sqrt(r3[i]), R = 0.14;
          x = 0.55 * min(A, 1.4) + R * rho * cos(th); y = 0.3 + R * rho * sin(th);
          c = K5 + 0.1 * (1 - rho); b = 0.35 + 0.45 * (1 - rho) + (rho > 0.94 ? 0.4 : 0);
        } else { // glowing sky band and a few early stars
          y = 0.1 + pow(r3[i], 2) * 0.95; c = y < 0.4 ? K4 : K6; b = y < 0.4 ? 0.1 * (1 - (y - 0.1) / 0.3) : 0.05 + 0.25 * pow(0.5 + 0.5 * sin(t * (0.6 + r2[i]) + r1[i] * 40), 3);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
      const parts = [Ln(-A, -0.62, A, -0.62, 0.025, K3, { b: 1.1 }), Ln(-A, -0.8, A, -0.8, 0.02, K3, { b: 0.8 })];
      for (let k = -3; k <= 3; k++) parts.push(Ln(k * 0.45, -1.05, k * 0.45, -0.6, 0.03, K3, { b: 0.9 }));
      for (const [mx, ph, fx] of [[-0.35, 0, 1], [0.3, 1.7, -1]]) {
        const lean = 0.03 * sin(lt * 0.7 + ph);
        parts.push(...place([
          Rb(0, -0.5, 0.3, 0.42, K2, { fill: 0.3, b: 0.9 }), Ci(0, 0.02, 0.09, 0.1, K4, { fill: 0.3 }),
          Ln(-0.17, 0.08, 0.17, 0.08, 0.025, K5), Rb(0, 0.08, 0.13, 0.07, K5, { fill: 0.4 }),
          Ln(-0.15, -0.14, -0.2, -0.17, 0.05, K2), Ln(0.15, -0.14, 0.2, -0.05, 0.05, K2),
          Rb(0.21, -0.07, 0.065, 0.11, K4, { fill: 0.75, b: 1 }), Ci(0.21, 0.05, 0.04, 0.02, K6, { fill: 0.7, b: 0.9 }),
        ], { x: mx * 1.4 + lean, y: -0.35 + 0.02 * sin(lt * 1.1 + ph), s: 1.6, rot: lean, fx }));
      }
      drawParts(o, n - nb, r, place(parts, { s: p.size }), nb);
    },
  },

  servo: {
    describe: 'An outback petrol station (a servo) on a red dirt road at dusk: a flat canopy with glowing lights, an old fuel pump with its hose, a little shop with a warm window and a PIES banner, and a tall sign reading text (default "SERVO"). Petrol, fuel, "stopped for fuel", the servo, snacks.',
    params: { size: 1, text: 'SERVO' },
    fill(o, n, { t, lt, A, r, p }) {
      const S = 0.95 * p.size, gy = -0.05, F = gy - 0.5 * S;
      const nb = floor(n * 0.24), nt = floor(n * 0.07), nt2 = floor(n * 0.04), nc = n - nb - nt - nt2;
      outbackFill(o, 0, nb, r, { t, lt, A, floor: F, sky: 'stars' });
      const parts = [
        Rb(-0.15, 0.15, 1.05, 0.08, K5, { fill: 0.4, b: 1 }),
        Ln(-0.58, -0.5, -0.58, 0.15, 0.03, K3), Ln(0.28, -0.5, 0.28, 0.15, 0.03, K3),
        Rb(-0.15, -0.5, 0.17, 0.36, K4, { fill: 0.35 }), Rb(-0.15, -0.3, 0.11, 0.07, K6, { fill: 0.8, b: 0.6 }),
        Ac(-0.03, -0.25, 0.06, 0.12, -PI / 2, PI / 2, 0.015, K6, { b: 0.7 }), Ln(-0.03, -0.37, 0.0, -0.42, 0.02, K6, { b: 0.8 }),
        Rb(0.7, -0.5, 0.5, 0.4, K3, { fill: 0.25, b: 0.8 }), Ln(0.43, -0.1, 0.97, -0.1, 0.025, K3, { b: 1 }),
        Rb(0.62, -0.38, 0.22, 0.16, K5, { fill: 0.85, b: 0.85 }), Rb(0.85, -0.5, 0.1, 0.24, K4, { fill: 0.6, b: 0.6 }),
        Rb(0.7, -0.04, 0.4, 0.12, K3, { fill: 0.1, b: 0.9 }),
        Ln(-0.9, -0.5, -0.9, 0.32, 0.03, K3), Rb(-0.9, 0.32, 0.46, 0.17, K4, { fill: 0.08, b: 1 }),
      ];
      for (let k = 0; k < 5; k++) parts.push(Ci(-0.55 + k * 0.2, 0.135, 0.025, 0.012, K6, { fill: 0.8, b: 1.3, wt: 0.03 }));
      for (let k = 0; k < 3; k++) { // a little steam from the pie warmer window
        const f = fract(lt * 0.25 + k / 3);
        parts.push(Ci(0.58 + 0.04 * k + 0.03 * sin(f * 6 + k), -0.2 + f * 0.25, 0.02 + 0.03 * f, 0.02 + 0.03 * f, K6, { fill: 0.4, b: 0.45 * sin(PI * f), wt: 0.03 }));
      }
      drawParts(o, nc, r, place(parts, { x: 0, y: gy, s: S }), nb);
      labelText(o, nb + nc, nt, r, p.text, { x: -0.9 * S, y: gy + 0.405 * S, h: 0.07 * S, c: K6 });
      labelText(o, nb + nc + nt, nt2, r, 'PIES', { x: 0.7 * S, y: gy + 0.02 * S, h: 0.055 * S, c: K5 });
    },
  },

  pie: {
    describe: 'A golden Aussie meat pie in its foil tray, with a crimped crust and a squiggle of red sauce, steam curling up, resting on an open hand (hand:false for none). count 1 to 3 pies. Pies, "pies in hand", "best meat pie", food, warm treats.',
    params: { size: 1, count: 1, hand: true },
    fill(o, n, { t, lt, A, r, p }) {
      const nb = floor(n * 0.15);
      outbackFill(o, 0, nb, r, { t, lt, A, floor: -0.8, sky: 'stars' });
      const N = max(1, min(3, floor(p.count))), S = p.size * (N === 1 ? 1.35 : N === 2 ? 1.0 : 0.8);
      let parts = [];
      for (let k = 0; k < N; k++) {
        const x = (k - (N - 1) / 2) * 0.8 * S, y = -0.05 + 0.02 * sin(lt * 1.2 + k * 1.3) + (N === 3 && k === 1 ? 0.12 : 0);
        parts = parts.concat(place(pieParts(lt + k * 1.7, p.hand), { x, y, s: S, rot: 0.04 * sin(lt * 0.9 + k) }));
      }
      drawParts(o, n - nb, r, parts, nb);
    },
  },

  shed: {
    describe: 'A corrugated-iron shed at dusk with its door open and warm light spilling out, and a cheerful bloke in a bush hat with a crooked grin waving you in. notes (a number) floats music notes out of the door. Sheds, "a bloke with a crooked grin", "come on in", hospitality, a new mate.',
    params: { size: 1, wave: true, notes: 0 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, F = -0.6;
      const nb = floor(n * 0.24);
      outbackFill(o, 0, nb, r, { t, lt, A, floor: F, sky: 'stars' });
      const shed = [
        Rb(-0.35, 0, 1.0, 0.62, K3, { fill: 0.15, b: 0.75 }),
        Tr(-0.9, 0.6, 0.2, 0.6, -0.35, 0.92, K3, { b: 0.8 }),
        Rb(-0.35, 0, 0.26, 0.42, K5, { fill: 0.92, b: 0.85 }),
        Ln(-0.22, 0, -0.08, 0.05, 0.015, K3, { b: 0.9 }), Ln(-0.08, 0.05, -0.08, 0.38, 0.015, K3, { b: 0.9 }), Ln(-0.08, 0.38, -0.22, 0.42, 0.015, K3, { b: 0.9 }),
        Tr(-0.48, 0, -0.22, 0, -0.1, -0.25, K5, { b: 0.3, wt: 0.12 }),
        Rb(-0.7, 0.3, 0.16, 0.13, K5, { fill: 0.85, b: 0.7 }),
      ];
      for (let k = 0; k < 11; k++) { const x = -0.83 + k * 0.096; if (abs(x + 0.35) > 0.15) shed.push(Ln(x, 0.02, x, 0.6, 0.006, K3, { b: 0.5, wt: 0.03 })); }
      const NN = max(0, floor(p.notes));
      for (let k = 0; k < NN; k++) {
        const f = fract(lt * 0.25 + k / NN), x = -0.35 + f * 0.5 * (k % 2 ? 1 : -0.6) + 0.04 * sin(f * 9), y = 0.25 + f * 0.75;
        shed.push(...place(noteParts(K5 + 0.17 * (k % 2), sin(PI * f) * 1.1), { x, y, s: 1.1, rot: 0.25 * sin(f * TAU + k) }));
      }
      const wv = p.wave ? 0.5 + 0.5 * sin(lt * 2.6) : 0;
      const bloke = blokeParts({ grin: true, shirt: K2, armR: p.wave ? [0.2 + 0.08 * wv, 0.42 + 0.04 * wv] : [0.2, -0.15], armL: [-0.28, 0.02] }, lt);
      const parts = place(shed, { x: -0.15 * S, y: F, s: S }).concat(place(bloke, { x: 0.45 * S, y: F + 0.6 * 1.05 * S, s: 1.05 * S, rot: 0.02 * sin(lt * 1.3) }));
      drawParts(o, n - nb, r, parts, nb);
    },
  },

  mates: {
    describe: 'A row of mates in bush hats, arms around each other\'s shoulders, swaying together and singing with mouths wide open while music notes float up, under the warm glow of pub fairy lights. glasses:true has each hold a beer up high. count 2 to 6. wrong (a number from 1) turns that mate around to face the wrong way. Mates, crew, singing, "favourite crew", pub crowd, call and response.',
    params: { count: 4, glasses: false, size: 1, notes: 4, wrong: 0 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const N = max(2, min(6, floor(p.count)));
      const nb = floor(n * 0.2);
      pubGlow(o, 0, nb, r, { t, lt, A });
      const S = p.size * min(1, 1.9 / (0.42 * N + 0.25)), gap = 0.42;
      let parts = [];
      for (let k = 0; k < N; k++) {
        const bx = (k - (N - 1) / 2) * gap, back = p.wrong === k + 1;
        const sing = 0.35 + 0.65 * (0.5 + 0.5 * sin(lt * 2.1 * (0.8 + 0.2 * intensity) + k * 1.3));
        const armL = k > 0 ? [-gap + 0.12, 0.09] : [-0.26, -0.18];
        let armR = k < N - 1 ? [gap - 0.12, 0.09] : [0.26, -0.18];
        if (p.glasses && !back) armR = [0.2 + 0.03 * sin(lt * 1.4 + k), 0.5];
        parts = parts.concat(place(blokeParts({ sing, shirt: [K2, K3, K5][k % 3], armL, armR, beerR: p.glasses && !back, back }, lt + k), { x: bx, y: 0.01 * sin(lt * 2.6 + k * 0.7) }));
      }
      const NN = max(0, floor(p.notes));
      for (let k = 0; k < NN; k++) {
        const f = fract(lt * 0.22 + k / NN), x = (hash(k + 2) - 0.5) * gap * N + 0.06 * sin(f * 8 + k), y = 0.55 + f * 0.6;
        parts.push(...place(noteParts(K5 + 0.17 * (k % 2), sin(PI * f)), { x, y, s: 1, rot: 0.25 * sin(f * TAU + k) }));
      }
      drawParts(o, n - nb, r, place(parts, { x: 0, y: -0.05, s: 1.15 * S, rot: 0.04 * sin(lt * 1.2) }), nb);
    },
  },

  cheers: {
    describe: 'Frothy pint glasses swinging in from the sides and clinking together in the middle (clinkAt seconds in), foam splashing up, bubbles rising, under warm pub fairy lights. count 2 or 3. Raise your glass, cheers, beers, "still cold", toasts, celebrations.',
    params: { size: 1, clinkAt: 1.2, count: 3 },
    fill(o, n, { t, lt, A, r, p }) {
      const nb = floor(n * 0.2);
      pubGlow(o, 0, nb, r, { t, lt, A });
      const N = p.count >= 3 ? 3 : 2, m = smooth(p.clinkAt - 1.0, p.clinkAt, lt);
      let parts = [];
      for (let k = 0; k < N; k++) {
        const u = N === 3 ? k - 1 : (k - 0.5) * 2;
        const x = u * (1.0 - 0.62 * m) + 0.015 * sin(lt * 1.3 + k), y = -0.3 + 0.2 * m + (u === 0 ? 0.08 * m : 0) + 0.015 * sin(lt * 1.1 + k);
        parts = parts.concat(place(pintParts(lt + k * 0.9), { x, y, s: 1.55 * p.size, rot: u * 0.3 * m, fx: u < 0 ? -1 : 1 }));
      }
      const f = clamp01((lt - p.clinkAt) / 1.4);
      if (f > 0 && f < 1) for (let k = 0; k < 10; k++) {
        const a = PI * (0.15 + 0.7 * k / 9), d = 0.1 + 0.6 * f;
        parts.push(Ci(d * cos(a) * 1.2, 0.38 + d * sin(a) - 0.35 * f * f, 0.02 + 0.01 * (k % 3), 0.02 + 0.01 * (k % 3), K6, { fill: 0.7, b: 1.2 * (1 - f), wt: 0.03 }));
      } else for (let k = 0; k < 10; k++) parts.push(Ci(0, 0.42, 0.02, 0.02, K6, { fill: 0.7, b: 0, wt: 0.03 }));
      drawParts(o, n - nb, r, place(parts, { s: p.size }), nb);
    },
  },

  gps: {
    describe: 'A phone GPS screen with a little street map, a dotted route and a navigation arrow that goes squirrely: wandering about and spinning in circles while question marks float up. spin sets how wild it is. GPS, directions, "squirrely", lost, recalculating, the wrong way.',
    params: { size: 1, spin: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, nb = floor(n * 0.16), nq = floor(n * 0.1), nc = n - nb - nq;
      outbackFill(o, 0, nb, r, { t, lt, A, floor: -0.8, sky: 'stars' });
      const parts = [
        Rb(0, -0.62, 0.66, 1.22, K6, { fill: 0.02, b: 0.8 }), Rb(0, -0.52, 0.56, 1.0, K1, { fill: 0.1, b: 0.5 }),
        Ci(0, -0.57, 0.03, 0.03, K6, { fill: 0.1, b: 0.6, wt: 0.03 }),
      ];
      for (let k = 0; k < 4; k++) parts.push(Ln(-0.27, -0.4 + k * 0.25, 0.27, -0.33 + k * 0.25, 0.012, K3, { b: 0.55, wt: 0.06 }));
      for (let k = 0; k < 3; k++) parts.push(Ln(-0.16 + k * 0.16, -0.5, -0.12 + k * 0.16, 0.46, 0.012, K3, { b: 0.55, wt: 0.06 }));
      parts.push(Ln(-0.27, 0.3, 0.27, -0.2, 0.03, K5, { b: 0.6 }));
      for (let k = 0; k < 10; k++) { const u = k / 9; parts.push(Ci(-0.2 + 0.3 * u + 0.08 * sin(u * 6), -0.42 + 0.8 * u, 0.012, 0.012, K4, { fill: 0.8, b: 1.2, wt: 0.02 })); }
      const sp = p.spin, ax = sp * (0.11 * sin(lt * 0.9) + 0.05 * sin(lt * 2.3)), ay = 0.02 + sp * 0.18 * sin(lt * 0.7 + 1);
      const arot = sp * (lt * 2.4 + 1.3 * sin(lt * 1.3));
      parts.push(...place([
        Ci(0, 0, 0.11, 0.11, K5, { fill: 0.3, b: 0.25, wt: 0.06 }),
        Tr(0, 0.1, -0.065, -0.07, 0, -0.02, K5, { b: 1.6 }), Tr(0, 0.1, 0.065, -0.07, 0, -0.02, K4, { b: 1.6 }),
      ], { x: ax, y: ay, rot: arot }));
      drawParts(o, nc, r, place(parts, { x: 0, y: 0.03 + 0.015 * sin(lt), s: S, rot: 0.05 * sin(lt * 0.8) }), nb);
      for (let k = 0; k < 3; k++) {
        const f = fract(lt * 0.3 + k / 3), i0 = nb + nc + floor(nq * k / 3), cnt = floor(nq / 3);
        labelText(o, i0, cnt, r, '?', { x: (k - 1) * 0.55 * S + 0.05 * sin(f * 7), y: 0.15 + f * 0.75, h: 0.1 * S, c: K5 + 0.17 * (k % 2), b: 1.1 * sin(PI * f), rot: 0.3 * sin(f * 5 + k) });
      }
    },
  },

  boots: {
    describe: 'A pair of worn leather work boots walking along a red dirt track, seen from the side, one step at a time, kicking up little puffs of dust, under the sun. Boots, walking, "boots in the dust", the road, setting out on foot.',
    params: { size: 1, speed: 1, sky: 'noon' },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, F = -0.55, sp = 0.9 * p.speed, stride = 0.62;
      const nb = floor(n * 0.4);
      outbackFill(o, 0, nb, r, { t, lt, A, floor: F + 0.1, sky: p.sky, move: lt * sp * stride * 2 * 0.5 * S });
      const hip = [0, 0.75];
      let parts = [];
      for (let k = 0; k < 2; k++) {
        const c = fract(lt * sp + k * 0.5);
        let fx, fy, tilt = 0;
        if (c < 0.5) { fx = stride / 2 - (c / 0.5) * stride; fy = 0; }
        else { const q = (c - 0.5) / 0.5; fx = -stride / 2 + smooth(0, 1, q) * stride; fy = 0.16 * sin(PI * q); tilt = 0.25 * sin(PI * q) * (q < 0.5 ? -1 : 0.6); }
        const ax = fx - 0.05, ay = F + 0.2 + fy;
        parts.push(Ln(hip[0], hip[1], ax, ay + 0.05, 0.16, K2, { fill: 0.6, b: k ? 0.8 : 0.55 }));
        parts.push(...place([
          Rb(-0.03, 0, 0.17, 0.3, K3, { fill: 0.4, b: 1 }), Ci(0.12, 0.05, 0.13, 0.08, K3, { fill: 0.5, b: 1 }),
          Ln(-0.12, 0.0, 0.25, 0.0, 0.035, K5, { b: 0.9 }), Ln(-0.08, 0.23, 0.04, 0.23, 0.012, K5, { b: 0.8, wt: 0.03 }),
          Ln(0.05, 0.17, 0.09, 0.12, 0.01, K6, { b: 0.7, wt: 0.02 }), Ln(0.05, 0.1, 0.1, 0.07, 0.01, K6, { b: 0.7, wt: 0.02 }),
        ], { x: ax, y: F + 0.02 + fy, s: 1, rot: tilt }));
        const dc = c < 0.5 ? c / 0.5 : 1, px = stride / 2 - dc * stride - 0.1;
        for (let j = 0; j < 3; j++) parts.push(Ci(px - 0.06 * j - dc * 0.15, F + 0.03 + dc * 0.1 * (1 + j * 0.4), 0.03 + 0.08 * dc, 0.025 + 0.05 * dc, K3, { fill: 0.6, b: 0.75 * (1 - dc), wt: 0.05 }));
      }
      drawParts(o, n - nb, r, place(parts, { x: 0, y: 0, s: S }), nb);
    },
  },

  gumtree: {
    describe: 'A tall ghost gum with a pale twisting trunk and clumps of eucalyptus leaves, swaying and dancing in the golden afternoon light, with leaves drifting down onto red soil (dance 0 for a gentle sway, 1 for a happy dance). Gum trees, eucalyptus, the bush, "a gum tree dancing", afternoon light.',
    params: { size: 1, dance: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, F = -0.6, nb = floor(n * 0.3);
      outbackFill(o, 0, nb, r, { t, lt, A, floor: F, sky: 'sun', sunX: -0.62 });
      const d = p.dance, b1 = d * (0.16 * sin(lt * 1.5) + 0.05 * sin(lt * 3.1)) + 0.04 * sin(lt * 0.8);
      const parts = [];
      let x = 0, y = F, a = PI / 2;
      const seg = (len, w, da) => { a += da; const nx = x + len * cos(a), ny = y + len * sin(a); parts.push(Ln(x, y, nx, ny, w, K6, { b: 0.6 })); x = nx; y = ny; };
      seg(0.32, 0.09, 0.05 + b1 * 0.3); seg(0.28, 0.075, -0.12 + b1 * 0.5);
      const fx = x, fy = y, fa = a;
      const branch = (da, l1, l2, da2, k) => {
        x = fx; y = fy; a = fa;
        seg(l1, 0.05, da + b1 * 0.6); seg(l2, 0.035, da2 + b1 * 0.8);
        const sw = 0.06 * sin(lt * 1.7 + k);
        parts.push(Ci(x, y + 0.04, 0.2, 0.12, K2, { fill: 0.75, b: 0.75, rot: sw + 0.2 * (da > 0 ? 1 : -1) }), Ci(x + 0.12 * cos(a - 0.9), y + 0.12 * sin(a - 0.9), 0.13, 0.08, K2, { fill: 0.75, b: 0.6, rot: sw }));
      };
      branch(0.7, 0.24, 0.22, 0.25, 0); branch(-0.65, 0.22, 0.25, -0.3, 1); branch(0.08, 0.3, 0.18, 0.1, 2);
      for (let k = 0; k < 8; k++) {
        const f = fract(lt * 0.12 + k / 8), lx = (hash(k + 3) - 0.5) * 1.4 + 0.15 * sin(f * 6 + k), ly = 0.55 - f * 1.15;
        parts.push(Ci(lx, ly, 0.03, 0.012, K2 + 0.15 * (k % 2), { fill: 0.8, b: 0.9 * sin(PI * f), rot: f * 8 + k, wt: 0.02 }));
      }
      drawParts(o, n - nb, r, place(parts, { x: 0.1, y: 0, s: S }), nb);
    },
  },

  campfire: {
    describe: 'A crackling campfire under a starry outback night, two people sitting on logs either side of it sharing a laugh, warm sparks drifting up into the stars. Campfires, "by the fire at night", sharing a laugh with a stranger, yarns and stories.',
    params: { size: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, F = -0.45;
      const nb = floor(n * 0.24), nf = floor(n * 0.2), ns = floor(n * 0.05), nc = n - nb - nf - ns;
      outbackFill(o, 0, nb, r, { t, lt, A, floor: F, sky: 'stars' });
      flameFill(o, nb, nf, r, lt, { x: 0, y: -0.62 * S, w: 0.42 * S, h: 0.55 * S });
      const parts = [Ln(-0.25, -0.67, 0.25, -0.6, 0.05, K3, { b: 0.9 }), Ln(-0.25, -0.6, 0.25, -0.67, 0.05, K3, { b: 0.9 })];
      for (const [sx, ph] of [[-0.62, 0], [0.62, 1.9]]) {
        const laugh = 0.5 + 0.5 * sin(lt * 1.6 + ph);
        parts.push(Ln(sx - 0.22, -0.72, sx + 0.22, -0.72, 0.07, K3, { b: 0.8 }));
        parts.push(...place(sitterParts(laugh, ph > 0), { x: sx, y: -0.66, s: 0.95, fx: sx < 0 ? 1 : -1 }));
      }
      drawParts(o, nc, r, place(parts, { s: S }), nb + nf);
      for (let i = nb + nf + nc; i < n; i++) {
        const f = fract(r1[i] + lt * (0.18 + 0.1 * r2[i]));
        o.x[i] = ((r3[i] - 0.5) * 0.25 + 0.15 * sin(f * 5 + r0[i] * 20) * f) * S; o.y[i] = (-0.35 + f * 1.3) * S;
        o.c[i] = K5 + 0.1 * r2[i]; o.b[i] = 1.1 * (1 - f) * smooth(0, 0.1, f); o.s[i] = 0.5 + 0.5 * r4[i];
      }
    },
  },

  campchair: {
    describe: 'A folding camp chair creaking gently back and forth next to a little campfire where a billy can is boiling, steam puffing out under its lid, a bush hat hanging on the chair, red soil underfoot and stars above. Camping, "camp chair creaking", "the billy on boil", resting in the bush.',
    params: { size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, F = -0.55;
      const nb = floor(n * 0.24), nf = floor(n * 0.12), ns = floor(n * 0.08), nc = n - nb - nf - ns;
      outbackFill(o, 0, nb, r, { t, lt, A, floor: F + 0.05, sky: 'stars' });
      flameFill(o, nb, nf, r, lt, { x: 0.5 * S, y: -0.72 * S, w: 0.32 * S, h: 0.3 * S });
      const chair = [
        Ln(-0.25, -0.35, 0.22, 0.0, 0.03, K3), Ln(0.22, -0.35, -0.25, 0.0, 0.03, K3),
        { k: 'rect', x: -0.02, y: -0.01, w: 0.46, h: 0.08, c: K2, fill: 0.6, b: 0.85 },
        { k: 'rect', x: -0.24, y: 0.25, w: 0.08, h: 0.5, c: K2, fill: 0.6, b: 0.85, rot: 0.25 },
        Ln(-0.32, 0.0, -0.15, 0.48, 0.025, K3), Ln(-0.2, 0.0, -0.03, 0.5, 0.012, K3, { b: 0.6, wt: 0.03 }),
        Ln(-0.27, 0.15, 0.22, 0.15, 0.025, K5, { b: 0.8 }), Ln(0.22, 0.15, 0.22, -0.02, 0.02, K3),
        Ln(-0.27, 0.53, -0.07, 0.53, 0.02, K5), Rb(-0.17, 0.53, 0.12, 0.07, K5, { fill: 0.45 }),
      ];
      const parts = place(chair, { x: -0.3, y: -0.35, s: 1.15, rot: 0.04 * sin(lt * 1.3) });
      parts.push(Ln(0.28, -0.75, 0.28, -0.22, 0.022, K3), Ln(0.72, -0.75, 0.72, -0.22, 0.022, K3), Ln(0.24, -0.24, 0.76, -0.24, 0.018, K3, { b: 1.1 }), Ln(0.5, -0.24, 0.5, -0.3, 0.008, K6, { b: 0.7, wt: 0.02 }),
        Rb(0.5, -0.56, 0.17, 0.18, K6, { fill: 0.4, b: 0.6 }), Ln(0.4, -0.38, 0.6, -0.38, 0.02, K6, { b: 0.8 }),
        Ac(0.5, -0.38, 0.09, 0.08, 0.1 * PI, 0.9 * PI, 0.008, K6, { b: 0.6, wt: 0.02 }));
      drawParts(o, nc, r, place(parts, { s: S }), nb + nf);
      for (let i = nb + nf + nc; i < n; i++) {
        const k = floor(r0[i] * 3), f = fract(r1[i] + lt * 0.3 + k / 3);
        o.x[i] = (0.5 + (k - 1) * 0.04 + 0.06 * sin(f * 7 - lt * 1.5 + k) * f + (r3[i] - 0.5) * 0.03 * (1 + 3 * f)) * S; o.y[i] = (-0.37 + f * 0.6) * S;
        o.c[i] = K6; o.b[i] = 0.4 * sin(PI * f); o.s[i] = 0.6 + 0.8 * r4[i];
      }
    },
  },

  town: {
    describe: 'A little outback town at golden hour: a two-storey pub with a wide verandah, a water tank on stilts, and in front an old wooden sign on two posts with a crack running through it, reading text (default "WELCOME"). Little towns, "a cracked old sign", arriving somewhere, country pubs.',
    params: { size: 1, text: 'WELCOME' },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, F = -0.6;
      const nb = floor(n * 0.24), nt = floor(n * 0.1), nc = n - nb - nt;
      outbackFill(o, 0, nb, r, { t, lt, A, floor: F, sky: 'sun', sunX: 0.75 });
      const town = [
        Rb(0.45, F, 0.9, 0.42, K3, { fill: 0.2, b: 0.6 }), Rb(0.45, F + 0.42, 0.9, 0.32, K3, { fill: 0.2, b: 0.6 }),
        Ln(-0.02, F + 0.42, 0.92, F + 0.42, 0.03, K5, { b: 0.8 }), Ln(-0.02, F + 0.4, -0.06, F + 0.36, 0.02, K5, { b: 0.6 }),
        Rb(0.45, F + 0.75, 0.5, 0.08, K5, { fill: 0.4, b: 0.8 }),
      ];
      for (let k = 0; k < 4; k++) {
        const wx = 0.12 + k * 0.22;
        town.push(Ln(wx - 0.08, F, wx - 0.08, F + 0.42, 0.015, K5, { b: 0.6 }), Rb(wx, F + 0.5, 0.1, 0.14, K5, { fill: 0.85, b: 0.75 }), Rb(wx, F + 0.08, 0.1, 0.2, K5, { fill: 0.85, b: 0.85 }));
      }
      town.push(Ln(-0.75, F, -0.7, F + 0.45, 0.015, K3, { b: 0.6 }), Ln(-0.45, F, -0.5, F + 0.45, 0.015, K3, { b: 0.6 }), Rb(-0.6, F + 0.45, 0.34, 0.22, K6, { fill: 0.2, b: 0.45 }));
      for (let k = 0; k < 4; k++) town.push(Ln(-0.77, F + 0.49 + k * 0.05, -0.43, F + 0.49 + k * 0.05, 0.006, K6, { b: 0.4, wt: 0.03 }));
      const sw = 0.02 * sin(lt * 0.9), sy = -0.05, sx = -0.25;
      const crack = (yy) => 0.04 + 0.03 * sin(yy * 60);
      const sign = [
        Ln(sx - 0.32, F - 0.2, sx - 0.32, sy + 0.12, 0.035, K3, { b: 0.9 }), Ln(sx + 0.32, F - 0.2, sx + 0.32, sy + 0.12, 0.035, K3, { b: 0.9 }),
        { k: 'rect', x: sx - 0.2 + 0.02, y: sy, w: 0.48 + 0.04, h: 0.24, c: K4, fill: 0.15, b: 0.75, rot: sw },
        { k: 'rect', x: sx + 0.25 + 0.02, y: sy - 0.012, w: 0.34, h: 0.24, c: K4, fill: 0.15, b: 0.75, rot: sw - 0.06 },
      ];
      for (let k = 0; k < 6; k++) { const y0 = sy + 0.12 - k * 0.04, y1 = y0 - 0.04; sign.push(Ln(sx + crack(y0), y0, sx + crack(y1), y1, 0.01, K6, { b: 0.35, wt: 0.02 })); }
      drawParts(o, nc, r, place(town.concat(sign), { s: S }), nb);
      const T = sampleText(p.text || ' '), fit = min(0.15 / 0.5, (0.36) / max(0.01, T.half)) * S;
      for (let i = nb + nc; i < n; i++) {
        const j = floor(r1[i] * T.count);
        let x = T.pts[j * 2] * fit, y = T.pts[j * 2 + 1] * fit;
        const right = x > crack(y) * S + 0.02 * S;
        if (right) { const R = -0.06, cr = cos(R), sr = sin(R); const xx = x * cr - y * sr, yy = x * sr + y * cr; x = xx + 0.01 * S; y = yy - 0.012 * S; }
        x += sx * S; y += sy * S;
        o.x[i] = x + (r2[i] - 0.5) * 0.005; o.y[i] = y + sw * x; o.c[i] = K6; o.b[i] = 0.95; o.s[i] = 0.55 + 0.6 * r4[i];
      }
    },
  },

  handhold: {
    describe: 'Two people seen from behind, walking side by side and holding hands, gently bobbing along, as the sun rises in front of them over the red plains. Holding hands, "every hand you hold", togetherness, friends, love, walking on together.',
    params: { size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, nb = floor(n * 0.42), F = -0.3;
      outbackFill(o, 0, nb, r, { t, lt, A, floor: F, sky: 'dawn', rise: 0.35 + 0.65 * smooth(0, 8, lt), sunX: 0 });
      const step = lt * 1.6;
      const a = place(blokeParts({ back: true, shirt: K2, armL: [-0.24, -0.16], armR: [0.27, -0.14] }, lt), { x: -0.29, y: 0.015 * abs(sin(step * PI)) });
      const b = place(blokeParts({ back: true, hat: false, shirt: K3, armL: [-0.27, -0.14], armR: [0.24, -0.16] }, lt), { x: 0.29, y: 0.015 * abs(sin(step * PI + PI / 2)) });
      const parts = a.concat(b, [Ci(0, -0.14, 0.045, 0.04, K4, { fill: 0.7, b: 1.1, wt: 0.04 })]);
      drawParts(o, n - nb, r, place(parts, { x: 0, y: -0.38, s: 1.05 * S }), nb);
    },
  },

};

// ---------- helpers for the cosmic spice scenes ----------

// Deep space behind a scene: twinkling stars, a far-off galaxy and a faint nebula.
// Fills pixels i0 .. i0+n-1. glow > 1 makes it brighter (for scenes that are only space).
function spaceFill(o, i0, n, r, t, A, glow = 1) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + n; i++) {
    const v = r0[i];
    let x, y, c, b, s = 0.45 + 0.6 * r4[i];
    if (v < 0.78) {
      x = (r1[i] * 2 - 1) * A * 1.05 + 0.01 * sin(t * 0.05 + r2[i] * 30); y = (r3[i] * 2 - 1) * 1.05;
      const tw = 0.5 + 0.5 * sin(t * (0.5 + 1.8 * r2[i]) + r4[i] * 60);
      c = r2[i] < 0.6 ? 0.95 + 0.05 * r4[i] : r2[i] < 0.85 ? 0.33 : 0.83;
      b = (0.05 + 0.35 * tw * tw) * glow * (r4[i] > 0.93 ? 2 : 1);
    } else if (v < 0.88) { // a little far galaxy, upper left
      const rr = pow(r3[i], 0.8) * 0.16, th = floor(r2[i] * 2) * PI + rr * 22 + t * 0.05 + (r4[i] - 0.5) * 0.6;
      x = -0.68 * min(A, 1.6) + rr * cos(th); y = 0.62 + rr * sin(th) * 0.45;
      c = 0.33 + 0.6 * (1 - rr / 0.16); b = (0.08 + 0.35 * (1 - rr / 0.16)) * glow;
    } else { // nebula haze, lower right
      const a = r1[i] * TAU, d = pow(r3[i], 0.7) * 0.5;
      x = 0.55 * min(A, 1.6) + d * 1.3 * cos(a) + 0.08 * sin(a * 3 + t * 0.07); y = -0.55 + d * 0.6 * sin(a);
      c = 0.17 + 0.4 * r2[i]; b = 0.07 * glow * (1 - d * 1.4);
    }
    o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
  }
}

// Warm flames: pixels i0 .. i0+n-1 rise from a base at (x, y), w wide and h tall,
// gold at the bottom fading to red at the tips. A negative h makes them point down (a rocket).
function flameFill(o, i0, n, r, lt, { x: X, y: Y, w, h }) {
  const [r0, r1, r2, r3, r4] = r;
  const NT = 9;
  for (let i = i0; i < i0 + n; i++) {
    const k = floor(r1[i] * NT), xk = ((k + 0.5) / NT - 0.5) * w * (0.85 + 0.1 * sin(k * 3.1));
    const edge = 1 - abs((k + 0.5) / NT - 0.5) * 1.3;
    const hk = edge * (0.55 + 0.45 * (0.5 + 0.5 * sin(lt * (1.3 + 0.4 * hash(k)) + k * 2.3)));
    const f = fract(r2[i] + lt * (0.8 + 0.4 * r3[i]));
    const wid = (w / NT) * 1.1 * pow(1 - f, 0.9) * (0.4 + 0.6 * edge);
    const sway = 0.06 * abs(h) * f * f * sin(lt * 2.2 + k * 1.7);
    o.x[i] = X + xk + (r4[i] - 0.5) * 2 * wid + sway;
    o.y[i] = Y + f * h * hk;
    o.c[i] = 0.9 - 0.42 * f - 0.08 * r0[i];
    o.b[i] = (1 - f) * (0.55 + 0.5 * r0[i]) * smooth(0, 0.05, f);
    o.s[i] = 0.6 + 0.8 * r0[i] * (1 - f);
  }
}

// A red fry carton with a gold star on it and a bunch of fries (used by fries and launch).
function friesParts(lt) {
  const parts = [
    { k: 'tri', x1: -0.3, y1: 0.08, x2: 0.3, y2: 0.08, x3: 0.22, y3: -0.36, c: 0.5, b: 0.6, fill: 1 },
    { k: 'tri', x1: -0.3, y1: 0.08, x2: 0.22, y2: -0.36, x3: -0.22, y3: -0.36, c: 0.5, b: 0.6, fill: 1 },
    { k: 'line', x1: -0.3, y1: 0.08, x2: -0.22, y2: -0.36, w: 0.025, c: 0.55, b: 1 },
    { k: 'line', x1: 0.3, y1: 0.08, x2: 0.22, y2: -0.36, w: 0.025, c: 0.55, b: 1 },
    { k: 'line', x1: -0.22, y1: -0.36, x2: 0.22, y2: -0.36, w: 0.025, c: 0.55, b: 1 },
    { k: 'arc', x: 0, y: 0.2, rx: 0.32, ry: 0.13, a0: PI * 1.15, a1: PI * 1.85, w: 0.03, c: 0.58, b: 1.1 },
  ];
  const pts = [];
  for (let k = 0; k < 5; k++) { const a = PI / 2 + k * TAU / 5; pts.push([0.09 * cos(a), -0.15 + 0.09 * sin(a)]); }
  [0, 2, 4, 1, 3].forEach((k, j, arr) => { const a = pts[k], b = pts[arr[(j + 1) % 5]]; parts.push({ k: 'line', x1: a[0], y1: a[1], x2: b[0], y2: b[1], w: 0.018, c: 0.83, b: 1.1, wt: 0.07 }); });
  for (let j = 0; j < 11; j++) { // fries, back row first
    const u = (j + 0.5) / 11 - 0.5, hgt = 0.26 + 0.14 * hash(j + 3), ang = u * 0.6 + 0.08 * (hash(j + 9) - 0.5) + 0.015 * sin(lt * 1.3 + j);
    const x0 = u * 0.48, y0 = 0.02 + (j % 2) * 0.04;
    parts.push({ k: 'line', x1: x0, y1: y0, x2: x0 + hgt * sin(ang), y2: y0 + hgt * cos(ang), w: 0.045, c: 0.8 + 0.06 * (j % 2), b: 0.85, wt: 0.12 });
  }
  return parts;
}

// ---------- helpers for the outback scenes ----------

// The outback behind a scene, pixels i0 .. i0+cnt-1: red soil below y = floor with spinifex
// tufts, flat-topped mesas on the horizon, and a sky. sky: 'sun' (low sun at sunX), 'noon'
// (sun high), 'dawn' (sun rising as rise goes 0..1), 'stars', or 'none'. move slides the
// ground to the left (pass lt * speed for a moving scene). big:true for a scene that is only landscape.
function outbackFill(o, i0, cnt, r, { t, lt, A, floor: F = -0.55, sky = 'sun', move = 0, rise = 1, sunX = 0.6, big = false }) {
  const [r0, r1, r2, r3, r4] = r;
  const W = A * 1.1, wrap = (v) => v - 2 * W * floor((v + W) / (2 * W));
  const D = F + 1.05;
  const mesa = (x) => 0.1 * smooth(0.15, 0.35, sin(x * 1.3 + 0.7)) + 0.06 * smooth(0.3, 0.45, sin(x * 2.9 + 2.2));
  const sunR = big ? 0.2 : 0.15;
  let sx = sunX * min(A, 1.5), sy = F + 0.3;
  if (sky === 'noon') { sx = 0.45 * min(A, 1.5); sy = 0.62; }
  if (sky === 'dawn') sy = F - 0.12 + 0.55 * rise;
  const day = sky === 'stars' || sky === 'none' ? 0 : sky === 'dawn' ? 0.4 + 0.6 * rise : 1;
  for (let i = i0; i < i0 + cnt; i++) {
    const v = r0[i];
    let x, y, c, b, s = 0.5 + 0.6 * r4[i];
    if (v < 0.36) { // red soil, nearer is lower and slides faster
      const d = pow(r3[i], 1.3) * D;
      y = F - d; x = wrap((r1[i] * 2 - 1) * W - move * (0.25 + 1.2 * d / D));
      c = r2[i] < 0.8 ? K3 : K1 + 0.1; b = (r2[i] < 0.08 ? 0.6 : 0.12 + 0.35 * (1 - d / D) * r2[i]) * (0.6 + 0.4 * max(day, 0.4));
      if (r3[i] < 0.06) { y = F + (r2[i] - 0.5) * 0.008; c = K4; b = 0.35 + 0.2 * day; }
    } else if (v < 0.47) { // spinifex tufts
      const k = floor(r1[i] * 16), dk = hash(k + 7), base = wrap((hash(k) * 2 - 1) * W - move * (0.25 + 1.2 * dk * 0.6));
      const a = (r2[i] - 0.5) * 2.2, len = 0.07 * (0.6 + dk) * r3[i];
      x = base + sin(a) * len + 0.01 * sin(t * 1.3 + k); y = F - dk * 0.6 * D + cos(a) * len * 0.8;
      c = K2; b = 0.45 + 0.2 * day;
    } else if (v < 0.58) { // mesas on the horizon
      x = (r1[i] * 2 - 1) * W; const h = mesa(x - move * 0.04);
      const top = r3[i] < 0.35; y = F + (top ? h : r3[i] * h); c = top ? K3 : K1 + 0.1;
      b = h < 0.01 ? 0 : (top ? 0.5 : 0.18) * (0.5 + 0.5 * day);
    } else { // sky
      x = (r1[i] * 2 - 1) * A * 1.05; y = F + r3[i] * (1.05 - F);
      const tw = 0.5 + 0.5 * sin(t * (0.6 + r2[i] * 1.5) + r0[i] * 40);
      if ((sky === 'sun' || sky === 'noon' || sky === 'dawn') && v < 0.76) {
        if (v < 0.68) { const rho = sqrt(r2[i]), th = r1[i] * TAU; x = sx + sunR * rho * cos(th); y = sy + sunR * rho * sin(th); c = K5 + 0.12 * (1 - rho); b = 0.35 + 0.45 * (1 - rho) + (rho > 0.94 ? 0.4 : 0); }
        else { const k = floor(r1[i] * 14), aa = k * TAU / 14 + lt * 0.06, u = sunR * 1.35 + r2[i] * 0.16; x = sx + u * cos(aa); y = sy + u * sin(aa); c = K5; b = 0.4 * (1 - r2[i]); }
        if (y < F) b = 0;
      } else if (sky === 'none') { b = 0; }
      else if (sky === 'stars' && v > 0.9) { // the Milky Way
        const u = r1[i] * 2 - 1, w = (r2[i] - 0.5) * (0.18 + 0.1 * sin(u * 5));
        x = u * A * 1.05; y = 0.45 + 0.35 * u * 0.5 + w + 0.15; c = r3[i] < 0.6 ? K6 : K5; b = 0.06 + 0.22 * tw * (1 - abs(w) * 4);
      } else {
        const glow = smooth(F + 0.5, F, y);
        c = glow > 0.3 && day > 0 ? K4 : K6; b = day > 0 ? 0.04 + 0.16 * glow * day + 0.12 * tw * tw * (1 - day) * smooth(F + 0.4, F + 0.9, y) : 0.05 + 0.4 * tw * tw * smooth(F, F + 0.4, y);
      }
    }
    o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
  }
}

// Warm pub glow behind a scene: two strings of fairy lights across the top and a soft amber haze.
function pubGlow(o, i0, cnt, r, { t, lt, A }) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + cnt; i++) {
    let x, y, c, b, s = 0.5 + 0.6 * r4[i];
    if (r0[i] < 0.5) {
      const row = r0[i] < 0.25 ? 0 : 1, k = floor(r1[i] * 18), u = (k + 0.5) / 18 * 2 - 1;
      const bx = u * A * 1.02, by = 0.92 - row * 0.12 - 0.1 * (1 - u * u);
      const tw = 0.6 + 0.4 * sin(t * 0.8 + k * 2.1 + row);
      if (r2[i] < 0.3) { x = (r3[i] * 2 - 1) * A * 1.02; const uu = x / (A * 1.02); y = 0.92 - row * 0.12 - 0.1 * (1 - uu * uu) + 0.025; c = K1 + 0.1; b = 0.25; }
      else { const th = r3[i] * TAU, rho = sqrt(r2[i]) * 0.025; x = bx + rho * cos(th); y = by + rho * sin(th); c = (k % 3) === 0 ? K6 : K5; b = (0.5 + 0.6 * (1 - rho / 0.025)) * tw; }
    } else {
      x = (r1[i] * 2 - 1) * A * 1.05; y = (r3[i] * 2 - 1) * 1.05;
      c = K4; b = 0.03 + 0.08 * pow(r2[i], 2) * (0.5 + 0.5 * sin(t * 0.4 + r1[i] * 12));
    }
    o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
  }
}

// A label in pixels (pixels i0 .. i0+cnt-1): str centred on x, y, letters about h tall.
function labelText(o, i0, cnt, r, str, { x, y, h, c = K6, b = 1, rot = 0 }) {
  const [, r1, r2, r3, r4] = r;
  const T = sampleText(str || ' '), s = h / 0.5, cr = cos(rot), sr = sin(rot);
  for (let i = i0; i < i0 + cnt; i++) {
    const j = floor(r1[i] * T.count), lx = T.pts[j * 2] * s, ly = T.pts[j * 2 + 1] * s;
    o.x[i] = x + lx * cr - ly * sr + (r2[i] - 0.5) * 0.004; o.y[i] = y + lx * sr + ly * cr + (r3[i] - 0.5) * 0.004;
    o.c[i] = c; o.b[i] = b; o.s[i] = 0.55 + 0.6 * r4[i];
  }
}

// A music note (about 0.1 tall) at 0,0.
function noteParts(c, b) {
  return [
    { k: 'circ', x: 0, y: 0, rx: 0.035, ry: 0.026, c, b, fill: 0.85, rot: 0.4, wt: 0.05 },
    { k: 'line', x1: 0.03, y1: 0.005, x2: 0.03, y2: 0.13, w: 0.012, c, b, wt: 0.04 },
    { k: 'line', x1: 0.03, y1: 0.13, x2: 0.08, y2: 0.09, w: 0.012, c, b, wt: 0.025 },
  ];
}

// A bloke in a bush hat, shorts and boots, about 0.45 wide and 1.2 tall, feet at y = -0.6.
// armL / armR: where each hand is, [x, y]. sing 0..1 opens the mouth; grin:true gives a crooked
// grin; beerR puts a pint in the right hand; back:true shows him from behind (facing the wrong way).
function blokeParts({ sing = 0, grin = false, armL = [-0.26, -0.18], armR = [0.26, -0.18], beerR = false, shirt = K2, back = false, hat = true }, lt) {
  const parts = [
    Ln(-0.075, -0.32, -0.085, -0.55, 0.05, K4), Ln(0.075, -0.32, 0.085, -0.55, 0.05, K4),
    Ci(-0.1, -0.57, 0.065, 0.035, K3, { fill: 0.6, b: 1.2 }), Ci(0.1, -0.57, 0.065, 0.035, K3, { fill: 0.6, b: 1.2 }),
    Rb(0, -0.34, 0.28, 0.14, K3, { fill: 0.4, b: 0.9 }),
    Rb(0, -0.2, 0.3, 0.32, shirt, { fill: 0.35 }),
    Ci(0, 0.27, 0.13, 0.15, K4, { fill: 0.35 }),
  ];
  if (hat) parts.push(Ln(-0.19, 0.385, 0.19, 0.385, 0.026, K5), Ci(0, 0.39, 0.11, 0.1, K5, { half: true, fill: 0.45 }), Ln(-0.1, 0.41, 0.1, 0.41, 0.014, K3, { b: 1.2, wt: 0.03 }));
  else parts.push(Ac(0, 0.28, 0.15, 0.17, -0.25 * PI, 1.25 * PI, 0.05, K5, { b: 0.9 }), Ln(-0.13, 0.2, -0.15, 0.02, 0.06, K5, { b: 0.8 }), Ln(0.13, 0.2, 0.15, 0.02, 0.06, K5, { b: 0.8 }));
  if (!back) {
    parts.push(Ci(-0.05, 0.3, 0.016, 0.02, K6, { fill: 0.15, b: 1.8, wt: 0.03 }), Ci(0.05, 0.3, 0.016, 0.02, K6, { fill: 0.15, b: 1.8, wt: 0.03 }), Ci(0, 0.25, 0.02, 0.025, K5, { fill: 0.6, wt: 0.02 }));
    if (grin) parts.push(Ac(0.02, 0.215, 0.07, 0.04, PI * 1.1, PI * 1.95, 0.016, K6, { rot: 0.25, b: 1.2, wt: 0.04 }));
    else parts.push(Ci(0, 0.185, 0.045, 0.012 + 0.035 * sing, K6, { fill: 0.2, b: 0.9, wt: 0.04 }));
  } else parts.push(Ln(-0.07, 0.17, 0.07, 0.17, 0.02, K5, { b: 0.7, wt: 0.03 }));
  for (const [sx, [hx, hy]] of [[-1, armL], [1, armR]]) {
    parts.push(Ln(sx * 0.14, 0.08, hx, hy, 0.055, K4, { b: 0.9 }), Ci(hx, hy, 0.035, 0.035, K4, { fill: 0.6, wt: 0.03 }));
  }
  if (beerR) parts.push(Rb(armR[0] + 0.02, armR[1] - 0.06, 0.12, 0.19, K4, { fill: 0.75, b: 1 }), Ci(armR[0] + 0.02, armR[1] + 0.14, 0.07, 0.032, K6, { fill: 0.7, b: 0.95, wt: 0.05 }), Ac(armR[0] + 0.08, armR[1] + 0.03, 0.04, 0.06, -PI / 2, PI / 2, 0.015, K6, { b: 0.6, wt: 0.03 }));
  return parts;
}

// Someone sitting on a log facing right, hips at 0,0. laugh 0..1 tips the head back with an open mouth.
function sitterParts(laugh, hat) {
  const hx = 0.02 - 0.03 * laugh, hy = 0.43;
  const parts = [
    Ln(0, 0.0, 0.2, 0.03, 0.07, K3), Ln(0.2, 0.03, 0.22, -0.2, 0.06, K3), Ci(0.25, -0.22, 0.06, 0.03, K3, { fill: 0.6, b: 1.2 }),
    { k: 'rect', x: 0.0, y: 0.15, w: 0.2, h: 0.32, c: K2, fill: 0.35, rot: -0.1 - 0.08 * laugh },
    Ln(0.04, 0.27, 0.19, 0.06, 0.05, K4), Ci(0.19, 0.05, 0.03, 0.03, K4, { fill: 0.6, wt: 0.03 }),
    Ci(hx, hy, 0.1, 0.11, K4, { fill: 0.35, rot: 0.3 * laugh }),
    Ci(hx + 0.05, hy + 0.02, 0.014, 0.016, K6, { fill: 0.15, b: 1.8, wt: 0.03 }),
    Ci(hx + 0.07, hy - 0.05, 0.025, 0.008 + 0.022 * laugh, K6, { fill: 0.2, b: 1, wt: 0.03 }),
  ];
  if (hat) parts.push(Ln(hx - 0.15, hy + 0.08 + 0.04 * laugh, hx + 0.15, hy + 0.08 - 0.02 * laugh, 0.022, K5), Rb(hx, hy + 0.08, 0.14, 0.07, K5, { fill: 0.45 }));
  else parts.push(Ac(hx, hy + 0.01, 0.11, 0.12, PI * 0.15, PI * 1.1, 0.04, K5, { b: 0.9 }));
  return parts;
}

// A pint glass of beer about 0.25 wide, handle on the right, bottom at y = -0.25.
function pintParts(lt) {
  const parts = [
    Rb(0, -0.25, 0.22, 0.42, K4, { fill: 0.75, b: 0.7 }),
    Ln(-0.11, -0.25, -0.11, 0.17, 0.012, K6, { b: 0.7, wt: 0.05 }), Ln(0.11, -0.25, 0.11, 0.17, 0.012, K6, { b: 0.7, wt: 0.05 }),
    Ci(0, 0.19, 0.125, 0.05, K6, { fill: 0.7, b: 0.85 }), Ci(-0.06, 0.22, 0.05, 0.035, K6, { fill: 0.7, b: 0.8, wt: 0.04 }), Ci(0.05, 0.23, 0.055, 0.035, K6, { fill: 0.7, b: 0.8, wt: 0.04 }),
    Ac(0.11, -0.04, 0.08, 0.11, -PI / 2, PI / 2, 0.03, K6, { b: 0.55 }),
  ];
  for (let k = 0; k < 5; k++) { const f = fract(lt * 0.35 + k / 5); parts.push(Ci(-0.06 + 0.03 * k, -0.22 + f * 0.37, 0.01, 0.01, K6, { fill: 0.2, b: 0.9 * sin(PI * f), wt: 0.012 })); }
  return parts;
}

// A meat pie in a foil tray, about 0.65 wide, centred on 0,0, steam above; hand:true holds it on a palm.
function pieParts(lt, hand) {
  const parts = [
    Tr(-0.31, 0, 0.31, 0, 0.25, -0.15, K6, { b: 0.4 }), Tr(-0.31, 0, 0.25, -0.15, -0.25, -0.15, K6, { b: 0.4 }),
    Ln(-0.31, 0, -0.25, -0.15, 0.012, K6, { b: 0.8, wt: 0.03 }), Ln(0.31, 0, 0.25, -0.15, 0.012, K6, { b: 0.8, wt: 0.03 }),
    Ci(0, 0.02, 0.3, 0.1, K5, { fill: 0.75, b: 0.75 }), Ci(0, 0.035, 0.22, 0.065, K4, { fill: 0.8, b: 0.55 }),
    Ac(0.0, 0.05, 0.09, 0.03, 0, PI * 1.7, 0.022, K3, { b: 1.5, wt: 0.05 }), Ac(0.04, 0.045, 0.05, 0.018, PI, PI * 2.6, 0.02, K3, { b: 1.5, wt: 0.03 }),
  ];
  for (let k = 0; k < 14; k++) { const a = k * TAU / 14; parts.push(Ci(0.3 * cos(a), 0.02 + 0.1 * sin(a), 0.028, 0.02, K5, { fill: 0.7, b: 1, wt: 0.025 })); }
  for (let k = 0; k < 3; k++) {
    for (let j = 0; j < 4; j++) {
      const f = fract(lt * 0.28 + k / 3 + j * 0.07), x = (k - 1) * 0.1 + 0.04 * sin(f * 8 + k * 2 - lt), y = 0.13 + f * 0.55;
      parts.push(Ci(x, y, 0.02 + 0.03 * f, 0.02 + 0.03 * f, K6, { fill: 0.3, b: 0.45 * sin(PI * f), wt: 0.03 }));
    }
  }
  if (hand) parts.push(Ci(0, -0.2, 0.27, 0.08, K4, { fill: 0.5, b: 0.85 }), Ln(-0.26, -0.18, -0.34, -0.03, 0.06, K4, { b: 0.85 }), Ln(0.26, -0.18, 0.33, -0.08, 0.06, K4, { b: 0.85 }), Ln(0.12, -0.26, 0.5, -0.75, 0.16, K4, { fill: 0.5, b: 0.6 }));
  return parts;
}

// A little amber station wagon about 1 wide, wheel centres at y = 0, facing right, an esky on the roof.
function carParts(lt) {
  const parts = [
    Rb(0, 0.02, 1.0, 0.17, K4, { fill: 0.4 }),
    Rb(-0.09, 0.19, 0.58, 0.17, K4, { fill: 0.25 }), Tr(0.2, 0.19, 0.2, 0.36, 0.34, 0.19, K4, { b: 0.8 }),
    Rb(-0.25, 0.22, 0.19, 0.11, K6, { fill: 0.8, b: 0.45 }), Rb(0.04, 0.22, 0.22, 0.11, K6, { fill: 0.8, b: 0.45 }),
    Ln(-0.37, 0.37, 0.18, 0.37, 0.012, K3, { b: 1 }), Rb(-0.12, 0.38, 0.3, 0.1, K6, { fill: 0.55, b: 0.7 }), Ln(-0.16, 0.5, -0.08, 0.5, 0.012, K6, { b: 0.8, wt: 0.02 }),
    Ci(0.49, 0.13, 0.026, 0.026, K6, { fill: 1, b: 1.5, wt: 0.03 }), Ci(-0.49, 0.13, 0.02, 0.025, K3, { fill: 1, b: 1.5, wt: 0.02 }),
  ];
  for (const wx of [-0.31, 0.31]) {
    parts.push(Ci(wx, 0, 0.11, 0.11, K3, { fill: 0.45, b: 1.1 }), Ci(wx, 0, 0.04, 0.04, K6, { fill: 0.7, b: 0.8 }));
    for (let k = 0; k < 3; k++) { const a = -lt * 5 + k * TAU / 3; parts.push(Ln(wx + 0.04 * cos(a), 0.04 * sin(a), wx + 0.1 * cos(a), 0.1 * sin(a), 0.014, K6, { b: 0.7, wt: 0.02 })); }
  }
  return parts;
}

// A little goat facing right, about 0.3 wide, standing on y = 0.
function goatParts(lt) {
  const nod = 0.04 * sin(lt * 1.4);
  return [
    Ci(0, 0.14, 0.12, 0.06, K6, { fill: 0.5, b: 0.6 }),
    Ln(-0.08, 0.1, -0.08, 0, 0.018, K6, { b: 0.6 }), Ln(-0.04, 0.1, -0.04, 0, 0.018, K6, { b: 0.6 }), Ln(0.05, 0.1, 0.05, 0, 0.018, K6, { b: 0.6 }), Ln(0.09, 0.1, 0.09, 0, 0.018, K6, { b: 0.6 }),
    Ln(0.1, 0.17, 0.15, 0.24 + nod, 0.03, K6, { b: 0.6 }), Ci(0.17, 0.25 + nod, 0.045, 0.03, K6, { fill: 0.6, b: 0.65, rot: -0.4 }),
    Ac(0.14, 0.3 + nod, 0.05, 0.04, 0, PI * 0.9, 0.012, K5, { b: 1, wt: 0.02 }), Ln(0.19, 0.22 + nod, 0.19, 0.18 + nod, 0.01, K6, { b: 0.7, wt: 0.01 }),
    Ln(-0.12, 0.16, -0.16, 0.2, 0.015, K6, { b: 0.6, wt: 0.01 }),
  ];
}
