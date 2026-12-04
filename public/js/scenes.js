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

// Put pixels i0 .. i0+n-1 on a sampled text T (from sampleText), centred on cx,cy, scaled by sc.
function textAt(o, i0, n, r, T, cx, cy, sc, c, b) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + n; i++) {
    const j = floor(r1[i] * T.count);
    o.x[i] = cx + T.pts[j * 2] * sc + (r2[i] - 0.5) * 0.006; o.y[i] = cy + T.pts[j * 2 + 1] * sc + (r3[i] - 0.5) * 0.006;
    o.c[i] = c; o.b[i] = b * (r0[i] < 0.85 ? 1 : 0.35); o.s[i] = 0.6 + 0.7 * r4[i];
  }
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

// ---------- everyday-joy kit (added for It's Not What You Do) ----------
// figParts(g): a cartoon person standing on y = 0, about 1 unit tall, facing right (+x).
// g: ph walk phase (radians, grows with time), stride 0..1 (0 stands still), knee 0..1 (high-knee
// march), lean (radians, + leans forward), tilt (head, + looks down), armF / armB: [shoulder, elbow]
// for the front and back arm (shoulder 0 hangs down, PI/2 points forward, PI points straight up;
// elbow bends further the same way), legs: [[hip, knee], [hip, knee]] to pose the legs by hand,
// c body colour, skin, b brightness, smile: true for a smile.
// Returns { parts, hand: [front hand, back hand], head: [x, y], neck, hip }.
function figParts(g) {
  const st = g.stride ?? 0, ph = g.ph ?? 0, c = g.c ?? 0.5, b = g.b ?? 1, lean = g.lean ?? 0, kn = g.knee ?? 0;
  const bob = 0.02 * st * abs(sin(ph)) + (g.y ?? 0);
  const hip = [0, 0.46 + bob];
  const neck = [hip[0] + sin(lean) * 0.3, hip[1] + cos(lean) * 0.3];
  const ht = lean + (g.tilt ?? 0);
  const head = [neck[0] + sin(ht) * 0.12, neck[1] + cos(ht) * 0.12];
  const parts = [
    { k: 'line', x1: hip[0], y1: hip[1], x2: neck[0], y2: neck[1], w: 0.085, c, b },
    { k: 'circ', x: head[0], y: head[1], rx: 0.085, c: g.skin ?? 0.66, b, fill: 0.55 },
    { k: 'circ', x: head[0] + 0.045 * cos(ht), y: head[1] + 0.02 - 0.045 * sin(ht), rx: 0.014, c: 0.05, b: 1.2, fill: 0.9, wt: 0.03 },
  ];
  if (g.smile) parts.push({ k: 'arc', x: head[0] + 0.035, y: head[1] - 0.015, rx: 0.035, ry: 0.025, a0: PI * 1.1, a1: PI * 1.8, w: 0.012, c: 0.05, b: 1.1, wt: 0.03 });
  [1, -1].forEach((sd, j) => {
    const s = sin(ph + (sd > 0 ? 0 : PI));
    let a = st * 0.5 * s + kn * 1.1 * max(0, s);
    let a2 = a - (0.25 * st + kn * 1.5) * max(0, s);
    if (g.legs) { a = g.legs[j][0]; a2 = a + g.legs[j][1]; }
    const kp = [hip[0] + 0.23 * sin(a), hip[1] - 0.23 * cos(a)];
    const ft = [kp[0] + 0.23 * sin(a2), kp[1] - 0.23 * cos(a2)];
    const lc = c - 0.12, lb = b * (sd > 0 ? 1 : 0.8);
    parts.push({ k: 'line', x1: hip[0], y1: hip[1], x2: kp[0], y2: kp[1], w: 0.06, c: lc, b: lb });
    parts.push({ k: 'line', x1: kp[0], y1: kp[1], x2: ft[0], y2: ft[1], w: 0.055, c: lc, b: lb });
    parts.push({ k: 'line', x1: ft[0] - 0.01, y1: ft[1], x2: ft[0] + 0.07, y2: ft[1], w: 0.04, c: 0.17, b: lb, wt: 0.05 });
  });
  const sh = [neck[0] - sin(lean) * 0.04, neck[1] - cos(lean) * 0.04];
  const arms = [g.armF ?? [0.45 * st * sin(ph + PI), 0.3], g.armB ?? [0.45 * st * sin(ph), 0.3]];
  const hand = arms.map(([A1, A2], j) => {
    const el = [sh[0] + 0.17 * sin(A1), sh[1] - 0.17 * cos(A1)];
    const hd = [el[0] + 0.16 * sin(A1 + A2), el[1] - 0.16 * cos(A1 + A2)];
    const ab = b * (j ? 0.8 : 1);
    parts.push({ k: 'line', x1: sh[0], y1: sh[1], x2: el[0], y2: el[1], w: 0.045, c, b: ab });
    parts.push({ k: 'line', x1: el[0], y1: el[1], x2: hd[0], y2: hd[1], w: 0.04, c, b: ab });
    return hd;
  });
  return { parts, hand, head, neck, hip };
}

// A four-pointed twinkle (two crossed lines) that fades in and out. Its size never changes.
function sparkle(x, y, s, lt, c = 1, k = 0) {
  const b = 0.35 + 0.85 * pow(0.5 + 0.5 * sin(lt * 1.8 + k * 2.1), 2);
  return [
    { k: 'line', x1: x - s, y1: y, x2: x + s, y2: y, w: s * 0.2, c, b, wt: s * 0.7 },
    { k: 'line', x1: x, y1: y - s, x2: x, y2: y + s, w: s * 0.2, c, b, wt: s * 0.7 },
  ];
}

// A wavy line from x0 to x1 made of short segments (sea, foam, ground).
function waveLine(x0, x1, y, amp, kx, ph, w, c, b, segs = 20) {
  const parts = [];
  for (let j = 0; j < segs; j++) {
    const xa = x0 + (x1 - x0) * j / segs, xb = x0 + (x1 - x0) * (j + 1) / segs;
    parts.push({ k: 'line', x1: xa, y1: y + amp * sin(xa * kx + ph), x2: xb, y2: y + amp * sin(xb * kx + ph), w, c, b, wt: abs(x1 - x0) / segs * (1 + w * 6) });
  }
  return parts;
}

// N bubbles rising from y0 to y1 between x0 and x1, fading at both ends.
function bubbleParts(N, x0, x1, y0, y1, lt, sp, c, seed = 0) {
  const parts = [];
  for (let j = 0; j < N; j++) {
    const h1 = hash(j + seed), h2 = hash(j * 3.7 + seed + 1), f = fract(h1 + lt * sp * (0.6 + 0.4 * h2));
    const rx = 0.02 + 0.035 * hash(j * 7.1 + seed + 2);
    parts.push({ k: 'circ', x: x0 + (x1 - x0) * h2 + 0.03 * sin(lt * 2 + j), y: y0 + (y1 - y0) * f, rx, c, b: 0.95 * sin(PI * f), fill: 0.1, wt: rx * 4 });
  }
  return parts;
}

// An eighth note (head, stem and flag), about 0.2 tall, its head centred on x, y.
function noteParts(x, y, s, c, b) {
  return [
    { k: 'circ', x, y, rx: 0.045 * s, ry: 0.034 * s, c, b, fill: 0.85, rot: 0.4 },
    { k: 'line', x1: x + 0.04 * s, y1: y, x2: x + 0.04 * s, y2: y + 0.2 * s, w: 0.014 * s, c, b },
    { k: 'line', x1: x + 0.04 * s, y1: y + 0.2 * s, x2: x + 0.1 * s, y2: y + 0.12 * s, w: 0.018 * s, c, b },
  ];
}

// A small cartoon dog facing right, body centred on 0,0, feet at about y = -0.38. ph: trot phase.
function dogParts(ph, march, c = 0.5, b = 1) {
  const wag = 2.1 + 0.5 * sin(ph * 1.6);
  const tx = -0.3 + 0.2 * cos(wag), ty = 0.06 + 0.2 * sin(wag);
  const parts = [
    { k: 'circ', x: 0, y: 0, rx: 0.32, ry: 0.17, c, b, fill: 0.4 },
    { k: 'circ', x: 0.38, y: 0.22 + (march ? 0.04 : -0.06), rx: 0.15, ry: 0.14, c, b, fill: 0.4 },
    { k: 'circ', x: 0.53, y: 0.16 + (march ? 0.04 : -0.06), rx: 0.09, ry: 0.06, c: c + 0.05, b, fill: 0.4 },
    { k: 'circ', x: 0.61, y: 0.19 + (march ? 0.04 : -0.06), rx: 0.028, c: 0.05, b: 1.2, fill: 0.9, wt: 0.1 },
    { k: 'circ', x: 0.43, y: 0.27 + (march ? 0.04 : -0.06), rx: 0.022, c: 0.05, b: 1.2, fill: 0.9, wt: 0.08 },
    { k: 'circ', x: 0.3, y: 0.2 + (march ? 0.04 : -0.06), rx: 0.05, ry: 0.12, c: c - 0.15, b, fill: 0.6, rot: march ? -0.5 : 0.35 },
    { k: 'line', x1: -0.3, y1: 0.06, x2: tx, y2: march ? ty : 0.06 - 0.15, w: 0.045, c, b },
  ];
  for (const [lx, q] of [[0.22, 0], [0.15, PI], [-0.17, PI], [-0.24, 0]]) {
    const lift = march ? 0.1 * max(0, sin(ph + q)) : 0;
    parts.push({ k: 'line', x1: lx, y1: -0.1, x2: lx + 0.05 * sin(ph + q), y2: -0.38 + lift, w: 0.05, c: c - 0.03, b });
  }
  return parts;
}

// ---------- inner voice kit (used by glow, crossroads, chest, compass, leap, people, pathhome, lantern) ----------
// These scenes take warm (0..1): 0 draws with the cool middle of the palette, 1 with the warm
// top. With a palette that runs charcoal, navy, blue, soft blue, amber, gold, cream (Trust Your
// Gut), raising warm from scene to scene makes the song turn from blue to gold as it builds.
const warmC = (cool, hot, w) => cool + (hot - cool) * clamp01(w);

// A standing person, feet at 0,0, about 0.95 tall. Angles in radians measured from straight
// down, positive towards +x: armL/armR (upper arms), elL/elR (extra bend at the elbows),
// legL/legR (thighs), knL/knR (extra bend at the knees), lean (body tilt from upright).
// hy lifts the hips (0.47 standing). glow > 0 adds a light in the chest (its brightness).
// Every part has a fixed weight, so poses can change smoothly without pixels jumping.
function personParts(q, c, b = 1) {
  const lean = q.lean || 0, hx = q.hx || 0, hy = q.hy ?? 0.47;
  const dir = (a, L, [x, y]) => [x + L * sin(a), y - L * cos(a)];
  const hip = [hx, hy], neck = [hx + 0.33 * sin(lean), hy + 0.33 * cos(lean)];
  const head = [neck[0] + 0.12 * sin(lean) + (q.look || 0) * 0.02, neck[1] + 0.12 * cos(lean)];
  const parts = [Ln(hip[0], hip[1], neck[0], neck[1], 0.075, c, { b, wt: 0.5 }), Ci(head[0], head[1], 0.075, 0.08, c, { b, fill: 0.6, wt: 0.45 })];
  const sh = [neck[0] - 0.02 * sin(lean), neck[1] - 0.02];
  for (const [a, e] of [[q.armL ?? -0.15, q.elL || 0], [q.armR ?? 0.15, q.elR || 0]]) {
    const el = dir(lean + a, 0.17, sh), hd = dir(lean + a + e, 0.16, el);
    parts.push(Ln(sh[0], sh[1], el[0], el[1], 0.045, c, { b, wt: 0.2 }), Ln(el[0], el[1], hd[0], hd[1], 0.04, c, { b, wt: 0.18 }));
  }
  for (const [a, k] of [[q.legL ?? -0.1, q.knL || 0], [q.legR ?? 0.1, q.knR || 0]]) {
    const kn = dir(a, 0.24, hip), ft = dir(a + k, 0.24, kn);
    parts.push(Ln(hip[0], hip[1], kn[0], kn[1], 0.055, c, { b, wt: 0.26 }), Ln(kn[0], kn[1], ft[0], ft[1], 0.05, c, { b, wt: 0.24 }));
  }
  if (q.glow !== undefined) parts.push(Ci(neck[0] - 0.09 * sin(lean), neck[1] - 0.09 * cos(lean), 0.035, 0.035, q.glowC ?? 0.9, { b: q.glow * 1.6, fill: 0.85, wt: 0.12 }));
  return parts;
}

// A walking pose for personParts: ph is the step phase, amp how big the steps are.
function walkPose(ph, amp = 0.35) {
  const s1 = sin(ph);
  return { legL: -amp * s1, legR: amp * s1, knL: 0.5 * amp * max(0, sin(ph + 1.2)), knR: 0.5 * amp * max(0, -sin(ph + 1.2)), armL: 0.7 * amp * s1 - 0.08, armR: -0.7 * amp * s1 + 0.08, elL: -0.2, elR: 0.2 };
}

// Faint stars over the top of the screen, above y = floor (pixels i0 .. i0+cnt-1).
function nightStars(o, i0, cnt, r, { t, A, floor: F, c = 0.95 }) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + cnt; i++) {
    const tw = 0.5 + 0.5 * sin(t * (0.4 + r2[i] * 1.2) + r0[i] * 40);
    o.x[i] = (r1[i] * 2 - 1) * A * 1.05; o.y[i] = F + pow(r3[i], 0.8) * (1.05 - F);
    o.c[i] = c - 0.1 * r4[i]; o.b[i] = 0.04 + 0.32 * tw * tw; o.s[i] = 0.5 + 0.6 * r4[i];
  }
}

// A soft round glow at x,y of radius R (pixels i0 .. i0+cnt-1): bright core, fading halo.
function softGlow(o, i0, cnt, r, { lt, x, y, R, c, b = 1, halo = 3 }) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + cnt; i++) {
    const th = r1[i] * TAU + lt * 0.04 * (r3[i] - 0.5);
    let rho, bb, cc = c;
    if (r0[i] < 0.5) { rho = pow(r2[i], 0.7) * R; bb = 0.45 + 0.7 * (1 - rho / R); cc = min(1, c + 0.15 * (1 - rho / R)); }
    else { const u = pow(r2[i], 1.4); rho = R * (1 + halo * u); bb = 0.35 * (1 - u) * (1 - u); }
    o.x[i] = x + rho * cos(th); o.y[i] = y + rho * sin(th); o.c[i] = cc; o.b[i] = bb * b; o.s[i] = 0.6 + 0.8 * r4[i];
  }
}

// ---------- bright-side parade kit (added for Oom Pa Pa the Bright Side Way) ----------
// Colour spots for its palette: 0.17 deep blue, 0.33 sky blue, 0.5 cherry red, 0.67 brass gold,
// 0.83 bright gold, 1 cream. Other palettes still work, just recoloured.

// A string of little triangle flags hanging across the top of the screen at height y.
function buntingParts(y, lt, A, sag = 0.08, N = 13) {
  const W = A * 1.05, parts = [];
  const yy = (x) => y - sag * (1 - (x / W) * (x / W)) + 0.012 * sin(lt * 1.3 + x * 2.2);
  const S = 16;
  for (let j = 0; j < S; j++) {
    const xa = -W + 2 * W * j / S, xb = -W + 2 * W * (j + 1) / S;
    parts.push({ k: 'line', x1: xa, y1: yy(xa), x2: xb, y2: yy(xb), w: 0.008, c: 1, b: 0.6, wt: 2 * W / S * 0.6 });
  }
  for (let j = 0; j < N; j++) {
    const x = -W + (j + 0.5) * 2 * W / N, top = yy(x), sw = 0.015 * sin(lt * 1.7 + j);
    parts.push({ k: 'tri', x1: x - 0.055, y1: top, x2: x + 0.055, y2: top, x3: x + sw, y3: top - 0.13, c: [0.5, 0.33, 0.83][j % 3], b: 0.95, fill: 0.6, wt: 0.14 });
  }
  return parts;
}

// A top hat sitting on x, y (the brim), about 0.2 wide.
function topHatParts(x, y, s = 1, c = 0.17, band = 0.5) {
  return [
    { k: 'rect', x, y: y + 0.08 * s, w: 0.13 * s, h: 0.16 * s, c, b: 1.4, fill: 0.7 },
    { k: 'line', x1: x - 0.11 * s, y1: y, x2: x + 0.11 * s, y2: y, w: 0.022 * s, c, b: 1.5, wt: 0.06 * s },
    { k: 'line', x1: x - 0.065 * s, y1: y + 0.025 * s, x2: x + 0.065 * s, y2: y + 0.025 * s, w: 0.02 * s, c: band, b: 1.1, wt: 0.04 * s },
  ];
}

// A tuba held in front of a figPerson's chest (figure coordinates, facing right).
function tubaParts(c = 0.7) {
  return [
    { k: 'arc', x: 0.06, y: 0.6, rx: 0.13, ry: 0.13, a0: 0, a1: TAU, w: 0.045, c, b: 1 },
    { k: 'line', x1: 0.15, y1: 0.68, x2: 0.2, y2: 0.92, w: 0.06, c, b: 1 },
    { k: 'tri', x1: 0.17, y1: 0.9, x2: 0.08, y2: 1.08, x3: 0.36, y3: 1.06, c: c + 0.1, b: 1, fill: 0.5 },
    { k: 'circ', x: 0.22, y: 1.07, rx: 0.14, ry: 0.035, c: 1, b: 1, fill: 0.3, rot: -0.05 },
    { k: 'line', x1: 0.0, y1: 0.72, x2: 0.07, y2: 0.82, w: 0.02, c: c + 0.15, b: 1, wt: 0.04 },
  ];
}

// A clarinet from the mouth down and forward (figure coordinates, facing right).
function clarinetParts() {
  const parts = [
    { k: 'line', x1: 0.08, y1: 0.85, x2: 0.3, y2: 0.42, w: 0.035, c: 0.17, b: 1.7 },
    { k: 'tri', x1: 0.28, y1: 0.46, x2: 0.26, y2: 0.38, x3: 0.36, y3: 0.42, c: 0.17, b: 1.7, fill: 0.6, wt: 0.05 },
  ];
  for (let k = 0; k < 4; k++) { const u = 0.25 + k * 0.17; parts.push({ k: 'circ', x: 0.08 + 0.22 * u, y: 0.85 - 0.43 * u, rx: 0.012, c: 1, b: 1.2, fill: 0.9, wt: 0.02 }); }
  return parts;
}

// One drifting music note per k, rising from x0, y0 and fading.
function risingNotes(N, x0, y0, lt, dir = 1, sp = 0.3) {
  const parts = [];
  for (let k = 0; k < N; k++) {
    const f = fract(lt * sp + k / N);
    parts.push(...place(noteParts(0, 0, 1, [1, 0.5, 0.83, 0.33][k % 4], 1.05 * sin(PI * f)), { x: x0 + dir * (f * 0.45 + 0.05 * sin(f * TAU + k)), y: y0 + f * 0.65, s: 0.75, rot: 0.25 * sin(f * TAU + k) }));
  }
  return parts;
}

// Ground line with rounded cobbles below it (for parades and marches).
function cobbleParts(G, A, lt = 0, speed = 0) {
  const W = A * 1.05, parts = [{ k: 'line', x1: -W, y1: G, x2: W, y2: G, w: 0.015, c: 0.67, b: 0.7, wt: 0.6 }];
  for (let row = 0; row < 2; row++) {
    for (let k = 0; k < 11; k++) {
      const x = -W + 2 * W * fract((k + row * 0.5) / 11 - lt * speed);
      parts.push({ k: 'circ', x, y: G - 0.09 - row * 0.15, rx: 0.13, ry: 0.05, c: 0.17, b: 0.9, fill: 0.15, wt: 0.12 });
    }
  }
  return parts;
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
    describe: 'A cartoon sneaker tapping its toe, with stinky gas rising out of it (gas:false to remove it). sand:true instead tips it gently so a trickle of sand pours out of it onto a little pile, with dreamy sparkles around (use with gas:false). Shoes, feet, socks, "blame the shoe", "sand in my shoes".',
    params: { size: 1, gas: true, sand: false },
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
      if (p.sand) { // tip the shoe toe-down and let sand trickle out of the heel onto a pile
        const S = 1.2 * p.size, R = 0.45 + 0.05 * sin(lt * 0.9), cr = cos(R), sr = sin(R);
        const ex = (-0.32 * cr - 0.06 * sr) * S + 0.15, ey = (-0.32 * sr + 0.06 * cr) * S + 0.1;
        const out = place(parts, { x: 0.15, y: 0.1, s: S, rot: R });
        out.push({ k: 'circ', half: true, x: ex - 0.2, y: -0.72, rx: 0.3, ry: 0.12, c: 0.83, b: 0.8, fill: 0.6, wt: 0.6 });
        for (let j = 0; j < 18; j++) {
          const f = fract(lt * 0.7 + j / 18), y = ey + 0.03 * sin(PI * min(1, f * 4)) - f * f * (ey + 0.68);
          out.push({ k: 'circ', x: ex - 0.2 * sqrt(f) + 0.015 * sin(j * 2.3), y, rx: 0.012, c: 0.83, b: 1, fill: 0.6, wt: 0.03 });
        }
        for (let j = 0; j < 5; j++) out.push(...sparkle(-0.75 + j * 0.38, 0.55 + 0.12 * sin(j * 1.9), 0.04, lt, 1, j));
        drawParts(o, n, r, out);
        return;
      }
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
    describe: 'Arms raised up from the bottom of the screen with open hands, waving slowly side to side, with stars twinkling above. text:"11" writes a short word or number big above the crowd. Hands up, celebrating, alive, crowd, party, "crowd chanting".',
    params: { count: 3, size: 1, text: '' },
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
      let i1 = nArms;
      if (p.text) { // a big word above the crowd, made from some of the star pixels
        const T = sampleText(String(p.text)), nt = floor(n * 0.1);
        textAt(o, nArms, nt, r, T, 0, 0.6, min(1.0, (A * 0.5) / max(0.01, T.half)), 0.83, 1.15);
        i1 += nt;
      }
      for (let i = i1; i < n; i++) {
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
    describe: 'A big strong old tree with a round leafy crown, gently swaying in the breeze, with a few leaves blowing past. bend (0..1) adds a strong wind that bends the whole tree far over and lets it spring back, again and again, without breaking. Trees, strength, roots, swaying, nature, calm, "bend, don\'t break".',
    params: { size: 1, wind: 1, bend: 0 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size * 1.2, sway = 0.035 * p.wind * sin(lt * 0.9) + 0.012 * p.wind * sin(lt * 2.1)
        + (p.bend ? p.bend * (0.2 + 0.14 * sin(lt * 1.1 - PI / 2)) : 0);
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
          const f = fract(r1[i] + lt * 0.08 * (p.wind + 3 * p.bend));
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

  // ---------- pop-rap / arena scenes (added for Six Seven Swagger) ----------
  chant: {
    describe: 'A big "6" and "7" that burst in one after the other, then a "HEY!" flash below them, with streaks of light flying out on every hit. For chanted number hooks ("Six, seven! HEY!"). every = seconds per chant, start = seconds from the scene start to the first "6", seven and hey = where in each chant (0..1) the "7" and the "HEY!" land. a, b and shout change the words.',
    params: { every: 1.24, start: 0.6, seven: 0.35, hey: 0.62, a: '6', b: '7', shout: 'HEY!', size: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const E = max(0.3, p.every), T = lt - p.start;
      // seconds since the latest hit that lands at fraction f of each chant (99 = not yet)
      const since = (f) => { const d = T - f * E; return d < 0 ? 99 : d - floor(d / E) * E; };
      const pop = (d) => (d > 50 ? 0 : Math.exp(-d * 5.5));
      const d6 = since(0), d7 = since(p.seven), dh = since(p.hey);
      const flash = dh > 50 ? 0 : smooth(0, 0.05, dh) * Math.exp(-dh * 3.2);
      const S = p.size, X = min(0.56, A * 0.44), Y = 0.12;
      const n6 = floor(n * 0.33), n7 = floor(n * 0.33), nh = floor(n * 0.14);
      const big = (str, i0, cnt, cx, d, c) => {
        const P = pop(d), T2 = sampleText(str);
        const sc = min(1.3 * S, (A * 0.3) / max(0.01, T2.half)) * (1 + 0.18 * P);
        textAt(o, i0, cnt, r, T2, cx, Y, sc, c, 0.5 + 0.7 * P);
      };
      big(p.a, 0, n6, -X, d6, 0.67);
      big(p.b, n6, n7, X, d7, 0.83);
      const TH = sampleText(p.shout), sh = min(0.8 * S, (A * 0.5) / max(0.01, TH.half)) * (1 + 0.15 * flash);
      textAt(o, n6 + n7, nh, r, TH, 0, -0.62, sh, 1, 0.04 + 1.15 * flash);
      for (let i = n6 + n7 + nh; i < n; i++) { // light streaks flying out from each hit
        const which = r0[i] < 0.4 ? 0 : r0[i] < 0.8 ? 1 : 2;
        const d = which === 0 ? d6 : which === 1 ? d7 : dh;
        const cx = which === 0 ? -X : which === 1 ? X : 0, cy = which === 2 ? -0.62 : Y;
        const a = r1[i] * TAU, dd = d > 50 ? 0 : d;
        const rad = 0.42 + dd * (0.9 + 0.9 * r2[i]) * (0.9 + 0.1 * intensity) + r3[i] * 0.05;
        o.x[i] = cx + rad * cos(a) * 1.1; o.y[i] = cy + rad * sin(a) * 0.8;
        o.c[i] = which === 2 ? 1 : 0.42 + 0.2 * r4[i];
        o.b[i] = (d > 50 ? 0 : 0.8 * smooth(0, 0.08, dd) * Math.exp(-dd * 2.6)) + 0.03;
        o.s[i] = 0.6 + 0.8 * r4[i];
      }
    },
  },

  meter: {
    describe: 'A big rating meter: a half-circle gauge from 0 to 10 (purple, then orange, then lime) whose needle swings up, overshoots, wobbles and settles on value. label puts a word under it; pocket:true lights a glowing band around value ("in the pocket"). A value over 10 jams the needle past the end. Ratings, "not a ten on the meter", stuck in the middle, average, "perfectly in the pocket".',
    params: { value: 6.7, label: '', pocket: false, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, R = 0.62 * S, cx = 0, cy = -0.22;
      const ang = (v) => PI - (min(10.8, max(-0.3, v)) / 10) * PI;
      const v = p.value - p.value * Math.exp(-lt * 2.4) * cos(lt * 4.2) + 0.07 * sin(lt * 1.7);
      const aN = ang(v);
      const parts = [];
      const band = (v1, v2, c) => parts.push({ k: 'arc', x: cx, y: cy, rx: R, ry: R, a0: ang(v2), a1: ang(v1), w: 0.09 * S, c, b: 0.85 });
      band(0, 4, 0.42); band(4.05, 7.45, 0.67); band(7.5, 10, 0.83);
      for (let k = 0; k <= 10; k++) {
        const a = ang(k), L = k % 5 ? 0.06 : 0.11;
        parts.push({ k: 'line', x1: cx + (R - 0.07 * S) * cos(a), y1: cy + (R - 0.07 * S) * sin(a), x2: cx + (R - 0.07 * S - L * S) * cos(a), y2: cy + (R - 0.07 * S - L * S) * sin(a), w: 0.014 * S, c: 1, b: 0.8, wt: 0.05 });
      }
      if (p.pocket) {
        const g = 0.6 + 0.4 * sin(lt * 2.2);
        parts.push({ k: 'arc', x: cx, y: cy, rx: R + 0.09 * S, ry: R + 0.09 * S, a0: ang(p.value + 0.7), a1: ang(p.value - 0.7), w: 0.035 * S, c: 1, b: 0.7 + 0.5 * g, wt: 0.35 });
      }
      parts.push({ k: 'line', x1: cx, y1: cy, x2: cx + (R - 0.05 * S) * cos(aN), y2: cy + (R - 0.05 * S) * sin(aN), w: 0.035 * S, c: 1, b: 1.2, wt: 0.55 });
      parts.push({ k: 'circ', x: cx, y: cy, rx: 0.06 * S, c: 0.5, fill: 0.7, b: 1.1, wt: 0.12 });
      parts.push({ k: 'line', x1: cx - R - 0.12 * S, y1: cy - 0.035, x2: cx + R + 0.12 * S, y2: cy - 0.035, w: 0.012, c: 0.33, b: 0.7, wt: 0.15 });
      const nL = p.label ? floor(n * 0.2) : 0, nN = floor(n * 0.05);
      drawParts(o, n - nL - nN, r, parts);
      const T0 = sampleText('0'), T10 = sampleText('10'), k0 = floor(nN * 0.35);
      textAt(o, n - nL - nN, k0, r, T0, cx - R, cy - 0.11 * S, 0.22 * S, 0.5, 0.8);
      textAt(o, n - nL - nN + k0, nN - k0, r, T10, cx + R, cy - 0.11 * S, 0.22 * S, 0.83, 0.8);
      if (nL) {
        const TL = sampleText(String(p.label)), sc = min(0.75 * S, (A * 0.7) / max(0.01, TL.half));
        textAt(o, n - nL, nL, r, TL, cx, cy - 0.38 * S, sc, 0.9, 0.95);
      }
    },
  },

  sneakers: {
    describe: 'A pair of legs in baggy thrift-store jeans and big sneakers strutting along a sidewalk that slides past, with a little sparkle on every step. Walking, strutting, swagger, jeans, sneakers, "every step a small victory".',
    params: { speed: 1, size: 1 },
    fill(o, n, { lt, A, r, p }) {
      const S = p.size, G = -0.62, L = 0.4;
      const ph = lt * 4.0 * p.speed;
      const legs = [0, 1].map((s) => {
        const q = ph + s * PI;
        const th = 0.45 * sin(q), bend = 1.3 * max(0, cos(q)) * max(0, sin(q + 0.9));
        const k = [L * sin(th), -L * cos(th)];
        const f = [k[0] + L * sin(th - bend), k[1] - L * cos(th - bend)];
        return { th, bend, k, f, q };
      });
      const hipY = G + 0.06 - min(legs[0].f[1], legs[1].f[1]);
      const parts = [];
      const hx = -0.05;
      parts.push({ k: 'rect', x: hx, y: hipY + 0.08, w: 0.3, h: 0.16, c: 0.42, fill: 0.6 });
      parts.push({ k: 'rect', x: hx, y: hipY + 0.17, w: 0.31, h: 0.04, c: 0.67, fill: 0.6, b: 1 });
      for (const [j, lg] of legs.entries()) {
        const back = j === 1 ? 0.75 : 1, x0 = hx + (j ? 0.04 : -0.04);
        const K = [x0 + lg.k[0], hipY + lg.k[1]], F = [x0 + lg.f[0], hipY + lg.f[1]];
        parts.push({ k: 'line', x1: x0, y1: hipY, x2: K[0], y2: K[1], w: 0.16, c: 0.42, b: back });
        parts.push({ k: 'line', x1: K[0], y1: K[1], x2: F[0], y2: F[1] + 0.04, w: 0.15, c: 0.42, b: back });
        parts.push({ k: 'line', x1: K[0] - 0.05, y1: K[1] + 0.02, x2: K[0] + 0.03, y2: K[1] - 0.03, w: 0.012, c: 1, b: 0.9 * back, wt: 0.03 });
        const lift = max(0, F[1] - (G + 0.06));
        const shoe = [
          { k: 'rect', x: 0.06, y: -0.05, w: 0.32, h: 0.045, c: 1, fill: 0.5 },
          { k: 'circ', x: 0.04, y: -0.03, rx: 0.15, ry: 0.1, c: 0.67, fill: 0.5, half: true },
          { k: 'arc', x: 0.04, y: -0.03, rx: 0.09, ry: 0.05, a0: PI * 0.15, a1: PI * 0.85, w: 0.018, c: 0.83, wt: 0.05 },
          { k: 'line', x1: 0.06, y1: 0.05, x2: 0.12, y2: 0.0, w: 0.012, c: 1, wt: 0.02 },
          { k: 'line', x1: 0.0, y1: 0.06, x2: 0.07, y2: 0.02, w: 0.012, c: 1, wt: 0.02 },
        ];
        parts.push(...place(shoe, { x: F[0], y: F[1], s: 1.1, rot: -min(0.5, lift * 2.2) * (cos(lg.q) > 0 ? 1 : -0.4) }).map((q) => ({ ...q, b: (q.b ?? 1) * back })));
        const step = fract((lg.q - PI * 0.5) / TAU); // shortly after the heel lands
        const sp = step < 0.25 ? sin(PI * step / 0.25) : 0;
        for (let k = 0; k < 4; k++) {
          const a = k * PI / 2 + 0.4, d = 0.05 + 0.12 * step;
          parts.push({ k: 'line', x1: F[0] + 0.2 + cos(a) * d, y1: G + 0.05 + sin(a) * d, x2: F[0] + 0.2 + cos(a) * (d + 0.05), y2: G + 0.05 + sin(a) * (d + 0.05), w: 0.012, c: 0.83, b: 1.2 * sp, wt: 0.02 });
        }
      }
      const span = 2 * A + 0.4, v = 0.55 * p.speed;
      parts.push({ k: 'line', x1: -A * 1.05, y1: G, x2: A * 1.05, y2: G, w: 0.012, c: 0.5, b: 0.8, wt: 0.35 });
      for (let k = 0; k < 7; k++) {
        const x = span / 2 - fract(k / 7 + lt * v / span) * span;
        parts.push({ k: 'line', x1: x, y1: G - 0.02, x2: x - 0.12, y2: G - 0.24, w: 0.01, c: 0.33, b: 0.6, wt: 0.06 });
      }
      drawParts(o, n, r, place(parts, { y: 0.12, s: 1.3 * S }));
    },
  },

  hoop: {
    describe: 'A basketball player rises for a jump shot on the left; the ball arcs across into the hoop on the right, swishes through the net and bounces back to them. One shot every period seconds; the swish lands about 0.78 of the way through. Basketball, jump shot, "nothing but net", winning, sport.',
    params: { period: 2.6, size: 1 },
    fill(o, n, { lt, A, r, p }) {
      const S = p.size, G = -0.6, Pd = max(1.2, p.period);
      const u = fract(lt / Pd);
      const RIM = [0.55, 0.22], px = -0.5;
      const pose = (w) => {
        const jump = 0.2 * smooth(0.22, 0.38, w) * (1 - smooth(0.45, 0.62, w));
        const crouch = 0.06 * (smooth(0.08, 0.2, w) * (1 - smooth(0.22, 0.3, w)) + smooth(0.6, 0.65, w) * (1 - smooth(0.66, 0.8, w)));
        const hip = [px, G + 0.44 - crouch + jump], neck = [px + 0.02, hip[1] + 0.33];
        const arm = smooth(0.12, 0.38, w) * (1 - smooth(0.6, 0.85, w)); // 0 = ball at chest, 1 = arms up
        return { jump, crouch, hip, neck, head: [px + 0.03, neck[1] + 0.11], hand: [px + 0.1 + 0.03 * arm, neck[1] - 0.12 + 0.42 * arm] };
      };
      const { jump, crouch, hip, neck, head, hand } = pose(u);
      const held = (w) => { const h = pose(w).hand; return [h[0] + 0.02, h[1] + 0.08]; };
      // ball path
      const rel = 0.45, swish = 0.78;
      let bx, by, spin = 0;
      if (u < rel) [bx, by] = held(u);
      else if (u < swish) {
        const f = (u - rel) / (swish - rel), [sx, sy] = held(rel);
        bx = sx + (RIM[0] - sx) * f; by = sy + (RIM[1] + 0.06 - sy) * f + 0.55 * 4 * f * (1 - f); spin = f * 6;
      } else if (u < 0.86) { const f = (u - swish) / 0.08; bx = RIM[0]; by = RIM[1] + 0.06 - f * 0.3; spin = 6; }
      else {
        const f = smooth(0, 1, (u - 0.86) / 0.14), [ex, ey] = held(0);
        bx = RIM[0] + (ex - RIM[0]) * f; by = RIM[1] - 0.24 + (ey - RIM[1] + 0.24) * f + 0.25 * sin(PI * f); spin = 6 + f * 4;
      }
      const parts = [];
      const seg = (a, b, w, c) => parts.push({ k: 'line', x1: a[0], y1: a[1], x2: b[0], y2: b[1], w, c });
      seg(hip, neck, 0.07, 0.5);
      for (const sd of [-1, 1]) {
        const sh = [neck[0], neck[1] - 0.03], hd = [hand[0] + sd * 0.05, hand[1]];
        const el = [(sh[0] + hd[0]) / 2 + 0.08 + sd * 0.02, (sh[1] + hd[1]) / 2 - 0.03];
        seg(sh, el, 0.045, 0.5); seg(el, hd, 0.04, 0.5);
        const ft = [px + sd * 0.1, G + jump * 0.9];
        const kn = [(hip[0] + ft[0]) / 2 + 0.05 + crouch, (hip[1] + ft[1]) / 2];
        seg([hip[0] + sd * 0.03, hip[1]], kn, 0.055, 0.42); seg(kn, ft, 0.05, 0.42);
        parts.push({ k: 'rect', x: ft[0] + 0.03, y: ft[1] + 0.015, w: 0.1, h: 0.04, c: 0.83, fill: 0.6, wt: 0.05 });
      }
      parts.push({ k: 'circ', x: head[0], y: head[1], rx: 0.075, c: 0.55, fill: 0.6 });
      parts.push({ k: 'rect', x: hip[0] + 0.01, y: hip[1] + 0.2, w: 0.14, h: 0.2, c: 0.67, fill: 0.5, b: 0.8 });
      // hoop: pole, backboard, rim and a net that stretches when the ball drops through
      const net = u > swish - 0.02 && u < 0.9 ? sin(PI * (u - swish + 0.02) / 0.14) : 0;
      parts.push({ k: 'line', x1: 0.86, y1: G, x2: 0.86, y2: 0.42, w: 0.04, c: 0.33 });
      parts.push({ k: 'rect', x: 0.76, y: 0.38, w: 0.04, h: 0.38, c: 1, fill: 0.4, b: 0.9 });
      parts.push({ k: 'line', x1: 0.74, y1: RIM[1], x2: RIM[0] + 0.12, y2: RIM[1], w: 0.02, c: 0.67 });
      parts.push({ k: 'arc', x: RIM[0], y: RIM[1], rx: 0.12, ry: 0.03, a0: 0, a1: TAU, w: 0.02, c: 0.67, b: 1.1 });
      for (let k = 0; k < 5; k++) {
        const x1 = RIM[0] - 0.12 + k * 0.06, x2 = RIM[0] - 0.07 + k * 0.035;
        parts.push({ k: 'line', x1, y1: RIM[1], x2, y2: RIM[1] - 0.17 - 0.06 * net, w: 0.008, c: 1, b: 0.7, wt: 0.04 });
      }
      parts.push({ k: 'arc', x: RIM[0], y: RIM[1] - 0.1 - 0.03 * net, rx: 0.1, ry: 0.02, a0: PI, a1: TAU, w: 0.008, c: 1, b: 0.6, wt: 0.04 });
      parts.push({ k: 'line', x1: -A * 1.05, y1: G - 0.005, x2: A * 1.05, y2: G - 0.005, w: 0.01, c: 0.5, b: 0.6, wt: 0.3 });
      // the ball (drawn last-ish so it reads on top)
      parts.push({ k: 'circ', x: bx, y: by, rx: 0.075, c: 0.67, fill: 0.55, b: 1.1, wt: 0.3 });
      parts.push({ k: 'arc', x: bx, y: by, rx: 0.075, ry: 0.025, a0: 0, a1: TAU, w: 0.01, c: 0.17, b: 0.9, rot: spin, wt: 0.05 });
      parts.push({ k: 'arc', x: bx, y: by, rx: 0.025, ry: 0.075, a0: 0, a1: TAU, w: 0.01, c: 0.17, b: 0.9, rot: spin, wt: 0.05 });
      drawParts(o, n, r, place(parts, { s: 1.05 * S, x: 0 }));
    },
  },

  snack: {
    describe: 'A cool sprinkled donut wearing sunglasses and a big grin, rocking side to side with swagger. Snacks, treats, "swagger like a snack", fun food, confidence.',
    params: { size: 1 },
    fill(o, n, { lt, r, p }) {
      const parts = [
        { k: 'arc', x: 0, y: 0, rx: 0.32, ry: 0.3, a0: 0, a1: TAU, w: 0.24, c: 0.67, b: 0.55, wt: 1.2 },
        { k: 'arc', x: 0, y: 0.015, rx: 0.31, ry: 0.29, a0: 0, a1: TAU, w: 0.19, c: 0.5, b: 0.75, wt: 1.2 },
      ];
      for (let k = 0; k < 26; k++) {
        const a = hash(k + 3) * TAU, rr = 0.25 + 0.12 * hash(k + 40), tl = hash(k + 77) * PI;
        if (sin(a) > 0.25 && abs(cos(a)) < 0.7) continue; // keep the sunglasses clear
        const x = rr * cos(a), y = rr * 0.94 * sin(a);
        parts.push({ k: 'line', x1: x - 0.025 * cos(tl), y1: y - 0.025 * sin(tl), x2: x + 0.025 * cos(tl), y2: y + 0.025 * sin(tl), w: 0.022, c: [0.83, 1, 0.67][k % 3], b: 1.2, wt: 0.09 });
      }
      for (const sx of [-1, 1]) parts.push({ k: 'rect', x: sx * 0.13, y: 0.27, w: 0.19, h: 0.11, c: 0.83, fill: 0.85, b: 1.3, rot: sx * -0.08, wt: 0.55 });
      parts.push({ k: 'line', x1: -0.04, y1: 0.29, x2: 0.04, y2: 0.29, w: 0.02, c: 0.83, b: 1.3, wt: 0.06 });
      parts.push({ k: 'line', x1: -0.23, y1: 0.3, x2: -0.34, y2: 0.24, w: 0.018, c: 0.83, b: 1.2, wt: 0.06 }, { k: 'line', x1: 0.23, y1: 0.3, x2: 0.34, y2: 0.24, w: 0.018, c: 0.83, b: 1.2, wt: 0.06 });
      parts.push({ k: 'circ', x: 0.18, y: 0.29, rx: 0.02, c: 1, fill: 0.9, b: 1.3, wt: 0.02 });
      parts.push({ k: 'arc', x: 0.02, y: -0.2, rx: 0.13, ry: 0.07, a0: PI * 1.1, a1: PI * 1.9, w: 0.035, c: 1, b: 1.3, wt: 0.3 });
      const rock = 0.13 * sin(lt * 1.7), bob = 0.03 * sin(lt * 3.4);
      drawParts(o, n, r, place(parts, { y: 0.02 + bob, s: 1.45 * p.size, rot: rock }));
    },
  },

  stars: {
    describe: 'A rating of ten stars in two rows. They light up one after another up to lit (6.7 lights six and most of the seventh); the rest stay as dim outlines. Ratings, "ten stars", superstar, "pretty good", reviews.',
    params: { count: 10, lit: 6.7, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const N = max(1, min(10, floor(p.count))), perRow = N > 5 ? Math.ceil(N / 2) : N, rows = N > 5 ? 2 : 1;
      const S = p.size, gap = min(0.32, (A * 1.7) / perRow) * S, Ro = gap * 0.42;
      const nBg = floor(n * 0.08), nS = n - nBg;
      for (let i = 0; i < nS; i++) {
        const k = min(N - 1, floor(r0[i] * N)), row = floor(k / perRow), col = k % perRow;
        const inRow = row === rows - 1 ? N - perRow * (rows - 1) : perRow;
        const cx = (col - (inRow - 1) / 2) * gap, cy = rows === 2 ? (row === 0 ? 0.2 : -0.22) * S : 0;
        const show = smooth(0, 0.35, lt - 0.16 * k);
        const sc = Ro * (0.6 + 0.4 * show);
        const edge = r2[i] < 0.42;
        const j = floor(r1[i] * 10), uu = fract(r1[i] * 10);
        const va = PI / 2 + j * PI / 5, vb = va + PI / 5;
        const ra = j % 2 ? 0.42 : 1, rb = j % 2 ? 1 : 0.42;
        let x, y;
        if (edge) { x = (ra * cos(va)) * (1 - uu) + (rb * cos(vb)) * uu; y = (ra * sin(va)) * (1 - uu) + (rb * sin(vb)) * uu; }
        else {
          let a = r3[i], b = r4[i]; if (a + b > 1) { a = 1 - a; b = 1 - b; }
          x = ra * cos(va) * a + rb * cos(vb) * b; y = ra * sin(va) * a + rb * sin(vb) * b;
        }
        const fl = clamp01(p.lit - k), on = x < -1 + 2 * fl || fl >= 1;
        const tw = 0.85 + 0.15 * sin(t * 1.3 + k * 1.7);
        o.x[i] = cx + x * sc; o.y[i] = cy + y * sc;
        o.c[i] = on ? (edge ? 1 : 0.83) : 0.42;
        o.b[i] = (on ? (edge ? 1.1 : 0.55) * tw : (edge ? 0.45 : 0.04)) * (0.3 + 0.7 * show);
        o.s[i] = 0.6 + 0.7 * r4[i];
      }
      for (let i = nS; i < n; i++) {
        o.x[i] = (r1[i] * 2 - 1) * A; o.y[i] = r2[i] * 2 - 1;
        o.b[i] = 0.05 + 0.3 * pow(0.5 + 0.5 * sin(t * (0.7 + r3[i]) + r4[i] * 40), 4); o.c[i] = 0.5 + 0.5 * r3[i]; o.s[i] = 0.5 + 0.5 * r4[i];
      }
    },
  },
  // ---------- everyday chores turned into joy (added for It's Not What You Do) ----------
  // Most of these take joy:false for the boring version of a chore and joy:true for the happy
  // version. Put the two one after the other in a song and the pixels swirl from one to the other.
  dishes: {
    describe: 'Washing up. joy:false: a plate scrubbed slowly round and round in a dim sink under a dripping tap (a chore, punishment). joy:true: the sponge becomes a little pirate ship with a mast, a sail and a skull flag, rocking on foamy waves with soap bubbles rising. Dishes, sponge, pirates, chores turned into play.',
    params: { joy: false, size: 1 },
    fill(o, n, { lt, A, r, p }) {
      let parts;
      if (!p.joy) {
        const a = lt * 1.1;
        parts = [
          { k: 'arc', x: 0, y: -0.2, rx: 0.8, ry: 0.42, a0: PI, a1: TAU, w: 0.03, c: 0.22, b: 0.6 },
          { k: 'line', x1: -1, y1: -0.2, x2: 1, y2: -0.2, w: 0.04, c: 0.28, b: 0.6 },
          { k: 'line', x1: 0.62, y1: -0.2, x2: 0.62, y2: 0.42, w: 0.05, c: 0.28, b: 0.6 },
          { k: 'arc', x: 0.47, y: 0.42, rx: 0.15, ry: 0.12, a0: 0, a1: PI, w: 0.05, c: 0.28, b: 0.6 },
          { k: 'circ', x: 0.32, y: 0.33 - fract(lt * 0.5) * 0.55, rx: 0.018, ry: 0.028, c: 0.4, b: 0.7, fill: 0.8, wt: 0.05 },
          { k: 'circ', x: -0.15, y: 0.08, rx: 0.34, c: 0.33, b: 0.6, fill: 0.25 },
          { k: 'circ', x: -0.15, y: 0.08, rx: 0.21, c: 0.28, b: 0.45, fill: 0.05 },
          { k: 'rect', x: -0.15 + 0.13 * cos(a), y: 0.08 + 0.13 * sin(a), w: 0.22, h: 0.13, c: 0.45, b: 0.55, fill: 0.75, rot: 0.15 * sin(a) },
          { k: 'circ', x: -0.6, y: 0.05, rx: 0.07, ry: 0.11, c: 0.4, b: 0.5, fill: 0.5 },
          { k: 'line', x1: -0.6, y1: -0.06, x2: -0.75, y2: -0.45, w: 0.08, c: 0.25, b: 0.45 },
        ];
      } else {
        const rock = 0.14 * sin(lt * 1.3);
        const ship = place([
          { k: 'rect', x: 0, y: 0, w: 0.72, h: 0.2, c: 0.83, b: 1, fill: 0.75 },
          { k: 'rect', x: 0, y: -0.1, w: 0.72, h: 0.05, c: 0.33, b: 0.9, fill: 0.6 },
          { k: 'circ', x: -0.2, y: 0.03, rx: 0.025, c: 0.67, b: 0.8, fill: 0.9, wt: 0.05 },
          { k: 'circ', x: 0.05, y: -0.02, rx: 0.02, c: 0.67, b: 0.8, fill: 0.9, wt: 0.04 },
          { k: 'circ', x: 0.22, y: 0.04, rx: 0.028, c: 0.67, b: 0.8, fill: 0.9, wt: 0.05 },
          { k: 'line', x1: 0, y1: 0.1, x2: 0, y2: 0.82, w: 0.025, c: 0.6, b: 0.9 },
          { k: 'tri', x1: 0.03, y1: 0.72, x2: 0.03, y2: 0.18, x3: 0.36, y3: 0.2, c: 1, b: 0.95, fill: 0.6 },
          { k: 'tri', x1: -0.03, y1: 0.66, x2: -0.03, y2: 0.2, x3: -0.3, y3: 0.22, c: 0.95, b: 0.85, fill: 0.6 },
          { k: 'tri', x1: 0, y1: 0.82, x2: 0, y2: 0.7, x3: -0.2 - 0.03 * sin(lt * 5), y3: 0.76 + 0.02 * sin(lt * 4), c: 0.12, b: 1.1, fill: 0.85 },
          { k: 'circ', x: -0.07, y: 0.765, rx: 0.022, c: 1, b: 1.2, fill: 0.9, wt: 0.04 },
        ], { x: 0.12 * sin(lt * 0.45), y: -0.12 + 0.04 * sin(lt * 1.3 + 0.8), rot: rock, s: 0.95 });
        parts = [
          ...ship,
          ...waveLine(-A * 1.05, A * 1.05, -0.32, 0.05, 4, lt * 1.6, 0.05, 0.33, 0.9, 24),
          ...waveLine(-A * 1.05, A * 1.05, -0.5, 0.04, 3.2, -lt * 1.2, 0.05, 0.4, 0.7, 24),
          ...waveLine(-A * 1.05, A * 1.05, -0.7, 0.035, 2.5, lt, 0.05, 0.3, 0.5, 20),
          ...bubbleParts(14, -A * 0.9, A * 0.9, -0.4, 0.95, lt, 0.12, 1, 3),
          ...sparkle(-0.7, 0.6, 0.06, lt, 1, 1), ...sparkle(0.75, 0.45, 0.05, lt, 0.83, 2),
        ];
      }
      drawParts(o, n, r, place(parts, { s: p.size }));
    },
  },

  walk: {
    describe: 'A person walking a dog on a lead. joy:false: head down, slow steps on grey pavement slabs sliding past. joy:true: marching with high knees like an explorer, in a pith helmet with a flag held high, the dog marching too, mountains and a big sun on the horizon. Walking the dog, expeditions, adventures, marching.',
    params: { joy: false, size: 1 },
    fill(o, n, { lt, A, r, p }) {
      const J = p.joy, G = -0.55, S = 0.95 * p.size;
      const ph = lt * (J ? 4 : 2.6), b = J ? 1 : 0.6;
      const wave = sin(lt * 3);
      const fig = figParts({ ph, stride: J ? 0.7 : 0.45, knee: J ? 0.55 : 0, tilt: J ? -0.2 : 0.65, lean: J ? -0.04 : 0.12,
        c: J ? 0.5 : 0.26, b, smile: J, armF: [J ? 1.0 : 0.55, 0.25], armB: J ? [PI * 0.92, 0.05] : [0.35 * sin(ph), 0.2] });
      let parts = place(fig.parts, { x: -0.45, y: G, s: S });
      const [hx, hy] = [-0.45 + fig.hand[0][0] * S, G + fig.hand[0][1] * S];
      const dog = place(dogParts(ph * 1.1, J, J ? 0.62 : 0.3, b), { x: 0.42, y: G + 0.38 * 0.7 + (J ? 0.015 * abs(sin(ph)) : 0), s: 0.7 * p.size });
      parts = parts.concat(dog);
      parts.push({ k: 'arc', x: (hx + 0.47) / 2, y: (hy + G + 0.42) / 2 + 0.02, rx: (0.47 - hx) / 2, ry: 0.08, a0: PI, a1: TAU, w: 0.012, c: J ? 0.83 : 0.4, b, wt: 0.2 });
      if (J) {
        const [fx, fy] = [-0.45 + fig.hand[1][0] * S, G + fig.hand[1][1] * S];
        const [kx, ky] = [-0.45 + fig.head[0] * S, G + fig.head[1] * S];
        parts.push(
          { k: 'line', x1: fx, y1: fy - 0.05, x2: fx, y2: fy + 0.42, w: 0.018, c: 0.8, b: 0.9 },
          { k: 'tri', x1: fx, y1: fy + 0.42, x2: fx, y2: fy + 0.24, x3: fx - 0.26 + 0.03 * wave, y3: fy + 0.31 + 0.03 * wave, c: 0.5, b: 1.1, fill: 0.8 },
          { k: 'circ', x: kx, y: ky + 0.04, rx: 0.1, ry: 0.07, half: true, c: 0.83, b: 1, fill: 0.7 },
          { k: 'line', x1: kx - 0.14, y1: ky + 0.035, x2: kx + 0.14, y2: ky + 0.035, w: 0.02, c: 0.83, b: 1, wt: 0.06 },
          { k: 'tri', x1: -A, y1: G, x2: -A + 0.7, y2: G + 0.5, x3: -A + 1.3, y3: G, c: 0.2, b: 0.45, fill: 0.5 },
          { k: 'tri', x1: -0.1, y1: G, x2: 0.5, y2: G + 0.65, x3: 1.1, y3: G, c: 0.25, b: 0.5, fill: 0.5 },
          { k: 'tri', x1: 0.8, y1: G, x2: A - 0.1, y2: G + 0.42, x3: A + 0.3, y3: G, c: 0.2, b: 0.45, fill: 0.5 },
          { k: 'tri', x1: 0.39, y1: G + 0.55, x2: 0.5, y2: G + 0.65, x3: 0.61, y3: G + 0.55, c: 1, b: 0.9, fill: 0.7, wt: 0.1 },
          { k: 'circ', x: 0.85, y: 0.62, rx: 0.17, c: 0.83, b: 0.9, fill: 0.7 },
          { k: 'line', x1: -A * 1.05, y1: G, x2: A * 1.05, y2: G, w: 0.015, c: 0.67, b: 0.7, wt: 0.5 },
          ...sparkle(-0.85, 0.55, 0.05, lt, 1, 1), ...sparkle(0.2, 0.75, 0.045, lt, 1, 2),
        );
      } else {
        parts.push({ k: 'line', x1: -A * 1.05, y1: G, x2: A * 1.05, y2: G, w: 0.015, c: 0.3, b: 0.55, wt: 0.5 });
        for (let k = 0; k < 10; k++) {
          const x = (fract(k / 10 - lt * 0.05) * 2 - 1) * A * 1.05;
          parts.push({ k: 'line', x1: x, y1: G, x2: x - 0.12, y2: G - 0.3, w: 0.008, c: 0.25, b: 0.45, wt: 0.05 });
        }
        parts.push({ k: 'line', x1: -A * 1.05, y1: G - 0.3, x2: A * 1.05, y2: G - 0.3, w: 0.01, c: 0.25, b: 0.45, wt: 0.4 });
      }
      drawParts(o, n, r, parts);
    },
  },

  laundry: {
    describe: 'Folding laundry. joy:false: a tired person folding a shirt at a table, a pile of folded shirts and a slow wall clock ticking (clocking in, chores). joy:true: the same person in a hero pose with a flapping cape, holding a folded shirt high, the pile glowing with sparkles. Laundry, shirts, chores, heroes.',
    params: { joy: false, size: 1 },
    fill(o, n, { lt, A, r, p }) {
      const J = p.joy, G = -0.6, S = 1.05 * p.size;
      const b = J ? 1 : 0.6;
      let parts;
      const shirt = (x, y, s, c, bb) => [
        { k: 'rect', x, y, w: 0.28 * s, h: 0.07 * s, c, b: bb, fill: 0.7 },
        { k: 'line', x1: x - 0.1 * s, y1: y + 0.035 * s, x2: x + 0.1 * s, y2: y + 0.035 * s, w: 0.01 * s, c: c + 0.1, b: bb, wt: 0.03 },
      ];
      if (!J) {
        const fold = 0.5 + 0.5 * sin(lt * 1.3);
        const fig = figParts({ c: 0.26, b, tilt: 0.7, lean: 0.25, armF: [1.25 + 0.2 * fold, 0.3], armB: [1.1 + 0.2 * fold, 0.35] });
        parts = place(fig.parts, { x: -0.45, y: G, s: S });
        parts.push(
          { k: 'rect', x: 0.2, y: G + 0.42, w: 0.95, h: 0.04, c: 0.3, b, fill: 0.6 },
          { k: 'line', x1: -0.2, y1: G + 0.4, x2: -0.2, y2: G, w: 0.03, c: 0.25, b },
          { k: 'line', x1: 0.6, y1: G + 0.4, x2: 0.6, y2: G, w: 0.03, c: 0.25, b },
          { k: 'rect', x: 0.0 + 0.02 * fold, y: G + 0.47, w: 0.3 - 0.12 * fold, h: 0.05, c: 0.4, b, fill: 0.7 },
          { k: 'circ', x: 0.55, y: 0.55, rx: 0.17, c: 0.3, b: 0.7, fill: 0.1 },
          { k: 'line', x1: 0.55, y1: 0.55, x2: 0.55 + 0.12 * sin(lt * 0.5), y2: 0.55 + 0.12 * cos(lt * 0.5), w: 0.02, c: 0.4, b: 0.8, wt: 0.06 },
          { k: 'line', x1: 0.55, y1: 0.55, x2: 0.55, y2: 0.64, w: 0.025, c: 0.4, b: 0.8, wt: 0.05 },
          { k: 'line', x1: -A * 1.05, y1: G, x2: A * 1.05, y2: G, w: 0.012, c: 0.25, b: 0.5, wt: 0.4 },
        );
        for (let k = 0; k < 5; k++) parts.push(...shirt(0.42, G + 0.48 + k * 0.075, 1, 0.28 + 0.03 * (k % 2), b));
      } else {
        const flap = sin(lt * 3);
        const fig = figParts({ c: 0.5, b, tilt: -0.15, lean: -0.05, smile: true, armF: [0.5, -1.9], armB: [PI * 0.95, 0.05], legs: [[0.25, -0.05], [-0.2, 0.05]] });
        const neck = fig.neck;
        const cape = [
          { k: 'tri', x1: neck[0] - 0.02, y1: neck[1], x2: neck[0] - 0.08, y2: neck[1] - 0.05, x3: -0.55 + 0.04 * flap, y3: 0.25 + 0.06 * sin(lt * 3 + 1), c: 0.5, b: 0.9, fill: 0.7 },
          { k: 'tri', x1: neck[0] - 0.08, y1: neck[1] - 0.05, x2: -0.55 + 0.04 * flap, y2: 0.25 + 0.06 * sin(lt * 3 + 1), x3: -0.35 + 0.03 * flap, y3: 0.05, c: 0.45, b: 0.8, fill: 0.7 },
        ];
        parts = place([...cape, ...fig.parts], { x: -0.25, y: G, s: S });
        const [hx, hy] = [-0.25 + fig.hand[1][0] * S, G + fig.hand[1][1] * S];
        parts.push(...shirt(hx, hy + 0.06, 1.2, 0.83, 1.1), ...sparkle(hx - 0.2, hy + 0.15, 0.05, lt, 1, 1), ...sparkle(hx + 0.22, hy + 0.05, 0.04, lt, 1, 2));
        for (let k = 0; k < 6; k++) parts.push(...shirt(0.6, G + 0.04 + k * 0.08, 1.1, k % 2 ? 0.67 : 0.83, 0.95));
        parts.push(...sparkle(0.6, G + 0.65, 0.06, lt, 1, 3), ...sparkle(0.95, 0.2, 0.05, lt, 0.83, 4), ...sparkle(-0.9, 0.5, 0.05, lt, 1, 5),
          { k: 'line', x1: -A * 1.05, y1: G, x2: A * 1.05, y2: G, w: 0.012, c: 0.67, b: 0.7, wt: 0.4 });
      }
      drawParts(o, n, r, parts);
    },
  },

  pancakes: {
    describe: 'Making pancakes. joy:false: a pancake jiggling in a pan like a sleepy machine, a flat stack on a plate and little Zzz floating up. joy:true: a pancake flipped sky high and spinning back into the pan, under a string of carnival bunting, with a tall stack dripping syrup. Pancakes, breakfast, flipping, carnival.',
    params: { joy: false, size: 1, every: 2.6 },
    fill(o, n, { lt, A, r, p }) {
      const J = p.joy, b = J ? 1 : 0.6;
      const parts = [];
      const plate = (x, y, N, c) => {
        parts.push({ k: 'circ', x, y, rx: 0.32, ry: 0.05, c: J ? 1 : 0.35, b, fill: 0.3 });
        for (let k = 0; k < N; k++) parts.push({ k: 'circ', x: x + 0.01 * sin(k * 2.3), y: y + 0.05 + k * 0.055, rx: 0.24, ry: 0.035, c, b, fill: 0.7 });
        return y + 0.05 + N * 0.055;
      };
      if (!J) {
        const jig = 0.03 * sin(lt * 1.6);
        parts.push(
          { k: 'circ', x: -0.35, y: -0.3, rx: 0.36, ry: 0.08, c: 0.22, b, fill: 0.6 },
          { k: 'line', x1: -0.7, y1: -0.3, x2: -1.1, y2: -0.25, w: 0.05, c: 0.22, b },
          { k: 'circ', x: -0.35 + jig, y: -0.25, rx: 0.24, ry: 0.04, c: 0.45, b, fill: 0.8 },
          { k: 'line', x1: -0.8, y1: -0.42, x2: 0.15, y2: -0.42, w: 0.04, c: 0.22, b: 0.5 },
        );
        plate(0.55, -0.4, 3, 0.45);
        for (let k = 0; k < 3; k++) {
          const f = fract(lt * 0.18 + k / 3), x = -0.2 + 0.25 * f + 0.05 * sin(lt + k), y = -0.05 + f * 0.9, s = 0.05 + 0.03 * k, zb = 0.7 * sin(PI * f);
          parts.push(
            { k: 'line', x1: x - s, y1: y + s, x2: x + s, y2: y + s, w: 0.012, c: 0.4, b: zb, wt: 0.04 },
            { k: 'line', x1: x + s, y1: y + s, x2: x - s, y2: y - s, w: 0.012, c: 0.4, b: zb, wt: 0.05 },
            { k: 'line', x1: x - s, y1: y - s, x2: x + s, y2: y - s, w: 0.012, c: 0.4, b: zb, wt: 0.04 },
          );
        }
      } else {
        const u = fract(lt / p.every), fly = 4 * u * (1 - u);
        const tip = 0.25 * pow(max(0, sin(u * TAU * 1 - 0.3)), 3);
        parts.push(...place([
          { k: 'circ', x: 0, y: 0, rx: 0.34, ry: 0.08, c: 0.25, b, fill: 0.6 },
          { k: 'line', x1: -0.34, y1: 0, x2: -0.75, y2: -0.1, w: 0.05, c: 0.25, b },
        ], { x: -0.3, y: -0.55, rot: -tip }));
        parts.push({ k: 'circ', x: -0.3 + 0.12 * sin(PI * u), y: -0.5 + 1.0 * fly, rx: 0.22, ry: 0.05, c: 0.75, b: 1.05, fill: 0.85, rot: u * TAU * 2 });
        const top = plate(0.62, -0.6, 7, 0.72);
        parts.push(
          { k: 'rect', x: 0.62, y: top + 0.03, w: 0.1, h: 0.05, c: 0.95, b: 1.1, fill: 0.8 },
          { k: 'line', x1: 0.42, y1: top - 0.01, x2: 0.42, y2: top - 0.12 - 0.04 * sin(lt), w: 0.025, c: 0.5, b, wt: 0.05 },
          { k: 'line', x1: 0.8, y1: top - 0.02, x2: 0.8, y2: top - 0.18 - 0.04 * sin(lt + 1), w: 0.025, c: 0.5, b, wt: 0.05 },
        );
        const N = 9;
        for (let k = 0; k <= N; k++) {
          const x = -A + (2 * A) * k / N, sag = 0.12 * sin(PI * k / N), y = 0.92 - sag + 0.015 * sin(lt * 1.2 + k);
          if (k < N) {
            const x2 = -A + (2 * A) * (k + 1) / N, y2 = 0.92 - 0.12 * sin(PI * (k + 1) / N) + 0.015 * sin(lt * 1.2 + k + 1);
            parts.push({ k: 'line', x1: x, y1: y, x2, y2, w: 0.008, c: 1, b: 0.7, wt: 0.06 });
            const mx = (x + x2) / 2, my = (y + y2) / 2, sw = 0.03 * sin(lt * 1.5 + k);
            parts.push({ k: 'tri', x1: mx - 0.08, y1: my, x2: mx + 0.08, y2: my, x3: mx + sw, y3: my - 0.16, c: [0.5, 0.83, 0.33, 0.67][k % 4], b: 1, fill: 0.7 });
          }
        }
        parts.push(...sparkle(-0.85, 0.3, 0.05, lt, 1, 1), ...sparkle(0.1, 0.55, 0.05, lt, 0.83, 2), ...sparkle(0.95, 0.45, 0.04, lt, 1, 3));
      }
      drawParts(o, n, r, place(parts, { s: p.size }));
    },
  },

  lawn: {
    describe: 'Mowing the lawn. joy:false: a person trudging behind a mower in a dark rut on a dull flat lawn. joy:true: bright racing stripes in the grass, the mower zooming, the person cheering with a checkered flag waving. Lawn, mowing, garden, racing, "first one cut".',
    params: { joy: false, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const J = p.joy, H = 0.05, nG = floor(n * 0.55);
      for (let i = 0; i < nG; i++) {
        const z = 1 + pow(r2[i], 1.6) * 12;
        const gx = (r1[i] * 2 - 1) * A * z * 1.1;
        const x = gx / z, y = H - 1.5 / z + 0.004 * sin(gx * 30 + r3[i] * 20);
        let c, b;
        if (J) {
          const stripe = fract(gx * 0.9 + 100) < 0.5;
          c = stripe ? 0.42 : 0.3; b = pow(1 / z, 0.25) * (stripe ? 1.1 : 0.3) * (0.75 + 0.25 * r4[i]);
        } else {
          const rut = abs(gx - 0.05) < 0.25;
          c = 0.2 + 0.1 * r3[i]; b = pow(1 / z, 0.35) * (rut ? 0.12 : 0.35) * (0.7 + 0.3 * r4[i]);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = 0.6 + 0.6 * r0[i];
      }
      const G = -0.62, S = 0.9 * p.size, b = J ? 1 : 0.6;
      const ph = lt * (J ? 5 : 2.4);
      const fig = figParts({ ph, stride: J ? 0.7 : 0.4, c: J ? 0.5 : 0.26, b, tilt: J ? -0.1 : 0.6, lean: J ? 0.15 : 0.18, smile: J,
        armF: [1.25, 0.15], armB: J ? [PI * 0.9, 0.1] : [1.2, 0.2] });
      const fx = J ? -0.55 + 0.04 * sin(lt) : -0.5;
      let parts = place(fig.parts, { x: fx, y: G + (J ? 0.02 * abs(sin(ph)) : 0), s: S });
      const [hx, hy] = [fx + fig.hand[0][0] * S, G + fig.hand[0][1] * S];
      const mx = fx + 0.5;
      parts.push(
        { k: 'line', x1: hx, y1: hy, x2: mx - 0.08, y2: G + 0.16, w: 0.025, c: J ? 0.8 : 0.35, b },
        { k: 'rect', x: mx + 0.1, y: G + 0.12, w: 0.38, h: 0.13, c: J ? 0.5 : 0.3, b, fill: 0.7 },
        { k: 'circ', x: mx + 0.1, y: G + 0.21, rx: 0.12, ry: 0.06, half: true, c: J ? 0.67 : 0.3, b, fill: 0.6 },
        { k: 'circ', x: mx - 0.04, y: G + 0.05, rx: 0.05, c: 0.12, b, fill: 0.6 },
        { k: 'circ', x: mx + 0.24, y: G + 0.05, rx: 0.05, c: 0.12, b, fill: 0.6 },
      );
      if (J) {
        const [kx, ky] = [fx + fig.hand[1][0] * S, G + fig.hand[1][1] * S];
        parts.push({ k: 'line', x1: kx, y1: ky - 0.05, x2: kx, y2: ky + 0.4, w: 0.015, c: 0.9, b: 0.9 });
        for (let a = 0; a < 4; a++) for (let d = 0; d < 3; d++) {
          const wv = 0.03 * sin(lt * 4 - a * 0.9);
          parts.push({ k: 'rect', x: kx - 0.04 - a * 0.065, y: ky + 0.36 - d * 0.06 + wv, w: 0.065, h: 0.06, c: (a + d) % 2 ? 1 : 0.05, b: (a + d) % 2 ? 1 : 0.5, fill: 0.9 });
        }
        for (let k = 0; k < 4; k++) {
          const y = G + 0.06 + k * 0.05, f = fract(lt * 0.8 + k * 0.27);
          parts.push({ k: 'line', x1: mx - 0.15 - f * 0.4, y1: y, x2: mx - 0.35 - f * 0.4, y2: y, w: 0.01, c: 1, b: 0.8 * sin(PI * f), wt: 0.04 });
        }
        parts.push(...sparkle(0.8, 0.5, 0.06, lt, 1, 1), ...sparkle(0.3, 0.75, 0.05, lt, 0.83, 2));
      }
      drawParts(o, n - nG, r, parts, nG);
    },
  },

  raincoat: {
    describe: 'A person in a raincoat and hood out in the rain. joy:false: hunched under a grey cloud, head down, splashing through a puddle (a gloomy day). joy:true: drumming on their raincoat chest, raindrops bouncing off in little splashes, a big smile and sparkles. Rain, rainy days, raincoats, drums, drum solos.',
    params: { joy: false, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const J = p.joy, G = -0.6, S = 1.05 * p.size, b = J ? 1 : 0.6;
      const nP = floor(n * 0.72);
      const drum = sin(lt * 5);
      const fig = figParts({ c: J ? 0.83 : 0.3, b, tilt: J ? -0.1 : 0.6, lean: J ? 0 : 0.15, smile: J,
        armF: J ? [1.9 + 0.35 * drum, 1.6] : [0.5, 1.2], armB: J ? [1.9 - 0.35 * drum, 1.6] : [0.4, 1.3], legs: [[0.08, -0.04], [-0.08, 0.02]] });
      const nk = fig.neck, hd = fig.head;
      const coat = [
        { k: 'tri', x1: nk[0], y1: nk[1] + 0.02, x2: nk[0] - 0.19, y2: 0.22, x3: nk[0] + 0.19, y3: 0.22, c: J ? 0.83 : 0.3, b, fill: 0.75 },
        { k: 'arc', x: hd[0], y: hd[1], rx: 0.11, ry: 0.115, a0: -0.3, a1: PI + 0.5, w: 0.035, c: J ? 0.83 : 0.3, b },
      ];
      let parts = place([...fig.parts, ...coat], { x: -0.1, y: G, s: S });
      parts.push({ k: 'circ', x: -0.05, y: G - 0.02, rx: 0.5, ry: 0.06, c: J ? 0.33 : 0.22, b: b * 0.7, fill: 0.5 });
      if (J) {
        for (let k = 0; k < 6; k++) {
          const a = 0.5 + k * 0.42, f = fract(lt * 0.9 + k * 0.37), R = 0.25 + 0.25 * f;
          const cx = -0.1 + 0.02, cy = G + 0.72;
          parts.push({ k: 'arc', x: cx + cos(a) * R, y: cy + sin(a) * R * 0.8, rx: 0.05, ry: 0.03, a0: 0, a1: PI, w: 0.012, c: 1, b: 1 - f, rot: a - PI / 2, wt: 0.05 });
        }
        parts.push(...sparkle(-0.7, 0.3, 0.06, lt, 1, 1), ...sparkle(0.55, 0.15, 0.05, lt, 0.83, 2), ...sparkle(0.6, 0.6, 0.04, lt, 1, 3),
          ...noteParts(0.4 + 0.03 * sin(lt), 0.35 + 0.04 * sin(lt * 1.3), 1, 0.67, 1), ...noteParts(-0.6, 0.6 + 0.04 * sin(lt * 1.1), 0.8, 0.83, 0.9));
      } else {
        for (let k = 0; k < 5; k++) parts.push({ k: 'circ', x: -0.35 + k * 0.17, y: 0.72 + 0.05 * sin(k * 2.1), rx: 0.16, ry: 0.11, c: 0.2, b: 0.4, fill: 0.5 });
      }
      drawParts(o, nP, r, parts);
      skyFill(o, nP, n, r, { t, lt, A, kind: 'rain', floor: G });
      for (let i = nP; i < n; i++) o.b[i] *= J ? 2.2 : 1.8; // rain you can see
    },
  },

  grocery: {
    describe: 'A grocery queue. joy:false: four tired shoppers with carts standing still in a line at the checkout under a slow clock. joy:true: the queue on a stage between red curtains under a spotlight, bouncing and laughing, with a front row of audience heads bobbing with laughter. Shopping, waiting in line, comedy shows, audiences.',
    params: { joy: false, size: 1 },
    fill(o, n, { lt, A, r, p }) {
      const J = p.joy, G = -0.35, S = 0.62 * p.size, b = J ? 1 : 0.6;
      let parts = [];
      for (let k = 0; k < 4; k++) {
        const x = -0.95 + k * 0.48, ph = lt * 2.2 + k * 1.7;
        const fig = figParts({ c: J ? [0.5, 0.33, 0.67, 0.45][k] : 0.26 + 0.02 * k, b, tilt: J ? -0.25 : 0.5, lean: J ? -0.1 + 0.08 * sin(ph) : 0.1, smile: J,
          armF: J ? [1.5 + 0.5 * sin(ph), 0.6] : [1.1, 0.4], armB: J ? [PI * 0.85 + 0.15 * sin(ph + 1), 0.2] : [1.0, 0.45], y: J ? 0.04 * abs(sin(ph)) : 0 });
        parts = parts.concat(place(fig.parts, { x, y: G, s: S }));
        const cx = x + 0.24;
        parts.push(
          { k: 'rect', x: cx, y: G + 0.2, w: 0.2, h: 0.13, c: J ? 0.95 : 0.3, b: b * 0.8, fill: 0.2 },
          { k: 'circ', x: cx - 0.07, y: G + 0.03, rx: 0.025, c: 0.2, b, fill: 0.6, wt: 0.04 },
          { k: 'circ', x: cx + 0.07, y: G + 0.03, rx: 0.025, c: 0.2, b, fill: 0.6, wt: 0.04 },
          { k: 'line', x1: cx - 0.09, y1: G + 0.13, x2: cx + 0.08, y2: G + 0.05, w: 0.01, c: 0.3, b: b * 0.7, wt: 0.03 },
          { k: 'circ', x: cx - 0.04, y: G + 0.3, rx: 0.04, c: J ? 0.5 : 0.3, b, fill: 0.7, wt: 0.05 },
          { k: 'rect', x: cx + 0.05, y: G + 0.31, w: 0.05, h: 0.09, c: J ? 0.83 : 0.3, b, fill: 0.7, wt: 0.05 },
        );
      }
      parts.push({ k: 'line', x1: -A * 1.05, y1: G, x2: A * 1.05, y2: G, w: 0.015, c: J ? 0.67 : 0.25, b: b * 0.8, wt: 0.5 });
      if (!J) {
        parts.push(
          { k: 'rect', x: 1.05, y: G + 0.2, w: 0.35, h: 0.4, c: 0.25, b, fill: 0.4 },
          { k: 'rect', x: 1.05, y: G + 0.48, w: 0.2, h: 0.14, c: 0.3, b, fill: 0.3 },
          { k: 'circ', x: 0, y: 0.62, rx: 0.15, c: 0.3, b: 0.7, fill: 0.1 },
          { k: 'line', x1: 0, y1: 0.62, x2: 0.1 * sin(lt * 0.4), y2: 0.62 + 0.1 * cos(lt * 0.4), w: 0.018, c: 0.4, b: 0.8, wt: 0.05 },
        );
      } else {
        for (const sd of [-1, 1]) {
          const x0 = sd * (A - 0.12);
          parts.push({ k: 'rect', x: x0, y: 0.25, w: 0.3, h: 1.6, c: 0.5, b: 1, fill: 0.75 });
          for (let f = 0; f < 3; f++) parts.push({ k: 'line', x1: x0 - 0.1 + f * 0.1, y1: 1, x2: x0 - 0.1 + f * 0.1 + 0.02 * sin(lt + f), y2: -0.55, w: 0.01, c: 0.33, b: 0.7, wt: 0.1 });
        }
        parts.push({ k: 'rect', x: 0, y: 0.97, w: 2 * A, h: 0.12, c: 0.5, b: 0.85, fill: 0.6 });
        parts.push({ k: 'tri', x1: 0, y1: 0.9, x2: -0.75, y2: G, x3: 0.75, y3: G, c: 1, b: 0.3, fill: 0.95 });
        for (let k = 0; k < 9; k++) {
          const x = -A + 0.15 + k * (2 * A - 0.3) / 8, y = -0.92 + 0.025 * abs(sin(lt * 4 + k * 1.3));
          parts.push({ k: 'circ', x, y, rx: 0.12, ry: 0.13, half: true, c: 0.12, b: 0.55, fill: 0.6 });
          parts.push({ k: 'circ', x, y: y + 0.17, rx: 0.07, c: 0.17, b: 0.6, fill: 0.6 });
        }
        parts.push(...sparkle(-0.3, 0.55, 0.05, lt, 1, 1), ...sparkle(0.35, 0.7, 0.05, lt, 0.83, 2));
      }
      drawParts(o, n, r, parts);
    },
  },

  astronaut: {
    describe: 'A smiling astronaut floating gently over a little planet, planting a flag, with a ringed planet and twinkling stars behind. Space, exploring, discovering, dreams, adventure.',
    params: { size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const nS = floor(n * 0.3);
      skyFill(o, 0, nS, r, { t, lt, A, kind: 'stars', floor: -1 });
      const fl = 0.05 * sin(lt * 0.8);
      const fig = figParts({ c: 0.95, b: 1, tilt: -0.2, lean: -0.1, smile: true, armF: [1.6 + 0.15 * sin(lt), 0.4], armB: [2.3, 0.3], legs: [[0.35, -0.3], [-0.15, -0.25]], skin: 0.66 });
      const hd = fig.head;
      const suit = [
        { k: 'circ', x: hd[0], y: hd[1], rx: 0.13, c: 1, b: 0.9, fill: 0.15 },
        { k: 'circ', x: hd[0] + 0.03, y: hd[1] + 0.03, rx: 0.03, ry: 0.02, c: 1, b: 1.2, fill: 0.9, wt: 0.03 },
        { k: 'rect', x: fig.hip[0] - 0.08, y: fig.hip[1] + 0.17, w: 0.1, h: 0.22, c: 0.6, b: 0.8, fill: 0.6, rot: 0.1 },
      ];
      const parts = place([...suit, ...fig.parts], { x: -0.2, y: -0.42 + fl, s: 0.9 * p.size, rot: 0.08 * sin(lt * 0.6) });
      const wv = 0.03 * sin(lt * 2.5);
      parts.push(
        { k: 'circ', x: 0, y: -1.55, rx: 1.4, ry: 0.95, c: 0.4, b: 0.6, fill: 0.5 },
        { k: 'circ', x: -0.6, y: -0.7, rx: 0.08, ry: 0.03, c: 0.25, b: 0.6, fill: 0.6 },
        { k: 'circ', x: 0.45, y: -0.68, rx: 0.06, ry: 0.025, c: 0.25, b: 0.6, fill: 0.6 },
        { k: 'line', x1: 0.55, y1: -0.6, x2: 0.55, y2: 0.05, w: 0.018, c: 0.9, b: 0.9 },
        { k: 'tri', x1: 0.55, y1: 0.05, x2: 0.55, y2: -0.17, x3: 0.88, y3: -0.06 + wv, c: 0.5, b: 1.1, fill: 0.75 },
        { k: 'circ', x: -0.8, y: 0.55, rx: 0.17, c: 0.67, b: 0.85, fill: 0.6 },
        { k: 'arc', x: -0.8, y: 0.55, rx: 0.32, ry: 0.07, a0: 0, a1: TAU, w: 0.025, c: 0.83, b: 0.9, rot: -0.25 },
        ...sparkle(0.6, 0.65, 0.06, lt, 1, 1), ...sparkle(0.15, 0.85, 0.04, lt, 1, 2),
      );
      drawParts(o, n - nS, r, parts, nS);
    },
  },

  chef: {
    describe: 'A cheerful chef in a tall puffy hat tossing food high out of a flaming pan with a flourish, sparkles flying. Chefs, cooking with flair, kitchens, secret sauce.',
    params: { size: 1, every: 2.2 },
    fill(o, n, { lt, A, r, p }) {
      const G = -0.65, S = 1.05 * p.size;
      const u = fract(lt / p.every), toss = 0.12 * pow(max(0, sin(u * TAU)), 2);
      const fig = figParts({ c: 0.95, b: 0.8, tilt: -0.15, smile: true, armF: [1.45 + toss, 0.25], armB: [2.4 + 0.25 * sin(lt * 1.2), 0.5] });
      const hd = fig.head;
      const hat = [
        { k: 'rect', x: hd[0], y: hd[1] + 0.12, w: 0.15, h: 0.1, c: 1, b: 0.75, fill: 0.3 },
        { k: 'circ', x: hd[0] - 0.06, y: hd[1] + 0.22, rx: 0.075, c: 1, b: 0.75, fill: 0.2 },
        { k: 'circ', x: hd[0] + 0.06, y: hd[1] + 0.22, rx: 0.075, c: 1, b: 0.75, fill: 0.2 },
        { k: 'circ', x: hd[0], y: hd[1] + 0.27, rx: 0.08, c: 1, b: 0.75, fill: 0.2 },
        { k: 'line', x1: hd[0] + 0.02, y1: hd[1] - 0.045, x2: hd[0] + 0.1, y2: hd[1] - 0.02, w: 0.015, c: 0.12, b: 1, wt: 0.03 },
      ];
      let parts = place([...fig.parts, ...hat], { x: -0.55, y: G, s: S });
      const [hx, hy] = [-0.55 + fig.hand[0][0] * S, G + fig.hand[0][1] * S];
      const px = hx + 0.38, py = hy + 0.02;
      parts.push(
        { k: 'line', x1: hx, y1: hy, x2: px - 0.2, y2: py, w: 0.03, c: 0.25, b: 1 },
        { k: 'circ', x: px, y: py, rx: 0.22, ry: 0.06, c: 0.2, b: 1, fill: 0.6, rot: -toss },
      );
      for (let k = 0; k < 5; k++) {
        const f = 0.5 + 0.5 * sin(lt * 3 + k * 1.9);
        parts.push({ k: 'tri', x1: px - 0.18 + k * 0.09, y1: py - 0.06, x2: px - 0.14 + k * 0.09, y2: py - 0.06, x3: px - 0.16 + k * 0.09 + 0.02 * sin(lt * 4 + k), y3: py - 0.2, c: 0.55 + 0.25 * f, b: 0.6 + 0.5 * f, fill: 0.8, wt: 0.05 });
      }
      for (let k = 0; k < 4; k++) {
        const v = fract(lt / p.every + k * 0.12), h = 4 * v * (1 - v);
        parts.push({ k: 'circ', x: px - 0.08 + k * 0.06 + 0.1 * sin(PI * v) * (k % 2 ? 1 : -1), y: py + 0.05 + 0.85 * h, rx: 0.04, c: [0.5, 0.33, 0.83, 0.67][k], b: 1.05, fill: 0.8 });
      }
      parts.push(
        { k: 'rect', x: 0.75, y: G + 0.2, w: 0.9, h: 0.4, c: 0.3, b: 0.7, fill: 0.35 },
        { k: 'line', x1: -A * 1.05, y1: G, x2: A * 1.05, y2: G, w: 0.012, c: 0.5, b: 0.6, wt: 0.4 },
        ...sparkle(px + 0.35, py + 0.55, 0.06, lt, 1, 1), ...sparkle(px - 0.3, py + 0.75, 0.05, lt, 0.83, 2), ...sparkle(0.85, 0.65, 0.05, lt, 1, 3),
      );
      drawParts(o, n, r, parts);
    },
  },

  teacher: {
    describe: 'A teacher pointing at a chalkboard whose drawings come alive: a rocket lifting off the board, a star, a heart and 1+1=2, with sparkles floating out into the room. Teachers, school, lessons, learning, bringing ideas to life.',
    params: { size: 1 },
    fill(o, n, { lt, A, r, p }) {
      const G = -0.7, S = 1.0 * p.size;
      const fig = figParts({ c: 0.5, b: 1, tilt: -0.25, smile: true, armF: [2.0 + 0.12 * sin(lt * 1.5), 0.1], armB: [0.3, 0.6] });
      let parts = place(fig.parts, { x: -0.85, y: G, s: S });
      const [hx, hy] = [-0.85 + fig.hand[0][0] * S, G + fig.hand[0][1] * S];
      const a = 0.35 + 0.08 * sin(lt * 1.5);
      parts.push({ k: 'line', x1: hx, y1: hy, x2: hx + 0.4 * cos(a), y2: hy + 0.4 * sin(a), w: 0.015, c: 0.8, b: 1 });
      const bx = 0.3, by = 0.15, bw = 1.25, bh = 0.85;
      parts.push(
        { k: 'rect', x: bx, y: by, w: bw, h: bh, c: 0.33, b: 0.45, fill: 0.85 },
        { k: 'rect', x: bx, y: by, w: bw + 0.06, h: bh + 0.06, c: 0.67, b: 0.8, fill: 0 },
        { k: 'rect', x: bx, y: by - bh / 2 - 0.06, w: bw, h: 0.03, c: 0.67, b: 0.7, fill: 0.6 },
      );
      const lift = smooth(1, 6, lt) * 0.35;
      const rk = place([
        { k: 'rect', x: 0, y: 0, w: 0.08, h: 0.22, c: 1, b: 1.1, fill: 0.3 },
        { k: 'tri', x1: -0.04, y1: 0.11, x2: 0.04, y2: 0.11, x3: 0, y3: 0.2, c: 0.5, b: 1.1, fill: 0.6 },
        { k: 'tri', x1: -0.04, y1: -0.11, x2: -0.1, y2: -0.15, x3: -0.04, y3: -0.03, c: 1, b: 1, fill: 0.5 },
        { k: 'tri', x1: 0.04, y1: -0.11, x2: 0.1, y2: -0.15, x3: 0.04, y3: -0.03, c: 1, b: 1, fill: 0.5 },
        { k: 'tri', x1: -0.03, y1: -0.12, x2: 0.03, y2: -0.12, x3: 0, y3: -0.2 - 0.03 * sin(lt * 6), c: 0.75, b: 1.1, fill: 0.8 },
      ], { x: bx - 0.35 + 0.03 * sin(lt * 1.3), y: by - 0.1 + lift, rot: 0.15 * sin(lt * 0.9), s: 1.2 });
      parts.push(...rk);
      const st = [];
      for (let k = 0; k < 5; k++) {
        const a1 = PI / 2 + k * TAU / 5, a2 = PI / 2 + (k + 2) * TAU / 5;
        st.push({ k: 'line', x1: 0.12 * cos(a1), y1: 0.12 * sin(a1), x2: 0.12 * cos(a2), y2: 0.12 * sin(a2), w: 0.014, c: 0.83, b: 1.1 });
      }
      parts.push(...place(st, { x: bx + 0.05, y: by + 0.18 + 0.03 * sin(lt * 1.1), rot: lt * 0.4 }));
      parts.push(...place([
        { k: 'circ', x: -0.05, y: 0.03, rx: 0.06, c: 0.5, b: 1, fill: 0.2 }, { k: 'circ', x: 0.05, y: 0.03, rx: 0.06, c: 0.5, b: 1, fill: 0.2 },
        { k: 'tri', x1: -0.105, y1: 0.01, x2: 0.105, y2: 0.01, x3: 0, y3: -0.12, c: 0.5, b: 1, fill: 0.2 },
      ], { x: bx + 0.42, y: by + 0.18 + 0.03 * sin(lt * 1.4 + 1), s: 1 + 0 * lt }));
      const eq = [[0, 0, 0, 0.1], [0.06, 0.05, 0.14, 0.05], [0.1, 0.01, 0.1, 0.09], [0.2, 0, 0.2, 0.1], [0.26, 0.03, 0.34, 0.03], [0.26, 0.07, 0.34, 0.07]];
      for (const [x1, y1, x2, y2] of eq) parts.push({ k: 'line', x1: bx + 0.12 + x1, y1: by - 0.25 + y1, x2: bx + 0.12 + x2, y2: by - 0.25 + y2, w: 0.012, c: 1, b: 1, wt: 0.04 });
      parts.push(...place([
        { k: 'arc', x: 0, y: 0.06, rx: 0.06, ry: 0.04, a0: 0, a1: PI, w: 0.012, c: 1, b: 1 },
        { k: 'line', x1: 0.06, y1: 0.06, x2: -0.06, y2: -0.05, w: 0.012, c: 1, b: 1 },
        { k: 'line', x1: -0.06, y1: -0.05, x2: 0.07, y2: -0.05, w: 0.012, c: 1, b: 1 },
      ], { x: bx + 0.12 + 0.46, y: by - 0.2 }));
      for (let k = 0; k < 6; k++) {
        const f = fract(lt * 0.15 + k / 6);
        parts.push(...sparkle(bx - 0.5 + k * 0.2 + 0.1 * sin(lt + k), by + 0.3 + f * 0.6, 0.035, lt, k % 2 ? 1 : 0.83, k));
      }
      parts.push({ k: 'line', x1: -A * 1.05, y1: G, x2: A * 1.05, y2: G, w: 0.012, c: 0.5, b: 0.6, wt: 0.4 });
      drawParts(o, n, r, parts);
    },
  },

  bedtime: {
    describe: 'Bedtime as a quest: a child tucked into bed waving a toy sword, a parent beside them reading from a storybook with the other hand raised like a knight, the shadow of a castle with flags on the wall and a moon in the window. Bedtime, parents, stories, quests, adventures at night.',
    params: { size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const G = -0.65, S = p.size;
      const parts = [];
      parts.push(
        { k: 'rect', x: -0.75, y: 0.5, w: 0.5, h: 0.5, c: 0.17, b: 0.6, fill: 0.5 },
        { k: 'rect', x: -0.75, y: 0.5, w: 0.54, h: 0.54, c: 0.45, b: 0.7, fill: 0 },
        { k: 'line', x1: -0.75, y1: 0.25, x2: -0.75, y2: 0.75, w: 0.015, c: 0.45, b: 0.6, wt: 0.06 },
        { k: 'circ', x: -0.65, y: 0.6, rx: 0.08, c: 1, b: 1, fill: 0.8 },
        { k: 'circ', x: -0.62, y: 0.62, rx: 0.07, c: 0.17, b: 0.6, fill: 0.9, wt: 0.05 },
      );
      const cx = 0.45, cy = 0.05;
      parts.push(
        { k: 'rect', x: cx, y: cy, w: 0.6, h: 0.3, c: 0.25, b: 0.45, fill: 0.8 },
        { k: 'rect', x: cx - 0.3, y: cy + 0.15, w: 0.14, h: 0.55, c: 0.25, b: 0.45, fill: 0.8 },
        { k: 'rect', x: cx + 0.3, y: cy + 0.15, w: 0.14, h: 0.55, c: 0.25, b: 0.45, fill: 0.8 },
        { k: 'tri', x1: cx - 0.39, y1: cy + 0.42, x2: cx - 0.21, y2: cy + 0.42, x3: cx - 0.3, y3: cy + 0.6, c: 0.25, b: 0.45, fill: 0.8 },
        { k: 'tri', x1: cx + 0.21, y1: cy + 0.42, x2: cx + 0.39, y2: cy + 0.42, x3: cx + 0.3, y3: cy + 0.6, c: 0.25, b: 0.45, fill: 0.8 },
        { k: 'tri', x1: cx - 0.3, y1: cy + 0.68, x2: cx - 0.3, y2: cy + 0.6, x3: cx - 0.17 + 0.02 * sin(lt * 2), y3: cy + 0.64, c: 0.5, b: 0.8, fill: 0.8 },
        { k: 'tri', x1: cx + 0.3, y1: cy + 0.68, x2: cx + 0.3, y2: cy + 0.6, x3: cx + 0.43 + 0.02 * sin(lt * 2 + 1), y3: cy + 0.64, c: 0.5, b: 0.8, fill: 0.8 },
        { k: 'rect', x: cx, y: cy + 0.03, w: 0.12, h: 0.2, c: 0.17, b: 0.4, fill: 0.9 },
      );
      for (let k = 0; k < 3; k++) parts.push({ k: 'rect', x: cx - 0.2 + k * 0.2, y: cy + 0.18, w: 0.08, h: 0.06, c: 0.25, b: 0.45, fill: 0.8 });
      const bx = 0.25;
      parts.push(
        { k: 'rect', x: bx, y: G + 0.18, w: 1.0, h: 0.12, c: 0.33, b: 0.8, fill: 0.5 },
        { k: 'rect', x: bx + 0.55, y: G + 0.28, w: 0.08, h: 0.55, c: 0.45, b: 0.8, fill: 0.4 },
        { k: 'line', x1: bx - 0.45, y1: G + 0.12, x2: bx - 0.45, y2: G, w: 0.04, c: 0.45, b: 0.8 },
        { k: 'line', x1: bx + 0.52, y1: G + 0.12, x2: bx + 0.52, y2: G, w: 0.04, c: 0.45, b: 0.8 },
        { k: 'circ', x: bx + 0.38, y: G + 0.3, rx: 0.12, ry: 0.06, c: 1, b: 0.85, fill: 0.6 },
        { k: 'circ', x: bx + 0.33, y: G + 0.38, rx: 0.08, c: 0.66, b: 1, fill: 0.55 },
        { k: 'circ', x: bx - 0.05, y: G + 0.28, rx: 0.4, ry: 0.11, half: true, c: 0.5, b: 0.85, fill: 0.6 },
      );
      const sw = 0.3 * sin(lt * 1.4);
      parts.push(...place([
        { k: 'line', x1: 0, y1: 0, x2: 0, y2: 0.3, w: 0.025, c: 1, b: 1.1 },
        { k: 'line', x1: -0.06, y1: 0.04, x2: 0.06, y2: 0.04, w: 0.025, c: 0.83, b: 1 },
      ], { x: bx + 0.2, y: G + 0.36, rot: sw }));
      const fig = figParts({ c: 0.67, b: 1, tilt: 0.1, smile: true, armF: [1.4, 0.3], armB: [2.6 + 0.15 * sin(lt * 1.2), 0.2] });
      parts.push(...place(fig.parts, { x: -0.55, y: G, s: 1.05 }));
      const [hx, hy] = [-0.55 + fig.hand[0][0] * 1.05, G + fig.hand[0][1] * 1.05];
      parts.push(
        { k: 'tri', x1: hx, y1: hy, x2: hx + 0.16, y2: hy + 0.1, x3: hx + 0.16, y3: hy - 0.04, c: 1, b: 1, fill: 0.7 },
        { k: 'tri', x1: hx, y1: hy, x2: hx - 0.04, y2: hy + 0.14, x3: hx - 0.04, y3: hy - 0.01, c: 0.95, b: 0.9, fill: 0.7 },
        ...sparkle(hx + 0.1, hy + 0.3, 0.04, lt, 1, 1), ...sparkle(hx + 0.3, hy + 0.45, 0.035, lt, 0.83, 2), ...sparkle(0.95, 0.75, 0.04, lt, 1, 3),
        { k: 'line', x1: -A * 1.05, y1: G, x2: A * 1.05, y2: G, w: 0.012, c: 0.33, b: 0.5, wt: 0.4 },
      );
      drawParts(o, n, r, place(parts, { s: S }));
    },
  },

  moonwalk: {
    describe: 'A person in a hat moonwalking smoothly backwards across the stage, holding a bulging trash bag, sliding away from a trash can, with a big full moon and stars behind. Taking out the trash, moonwalking, dancing, a big finish.',
    params: { size: 1, slide: 12 },
    fill(o, n, { t, lt, A, r, p }) {
      const nS = floor(n * 0.15);
      skyFill(o, 0, nS, r, { t, lt, A, kind: 'stars', floor: -0.45 });
      const G = -0.6, S = 1.05 * p.size;
      const go = smooth(0, p.slide, lt);
      const x = 0.35 - 0.9 * go;
      const s = 0.5 + 0.5 * sin(lt * 3.2), q = 1 - s;
      const fig = figParts({ c: 0.6, b: 1, tilt: -0.05, lean: 0.12, smile: true, armF: [0.35, 0.6], armB: [0.6 + 0.2 * sin(lt * 1.6), 0.15],
        legs: [[0.05 + 0.3 * s, -0.75 * s], [0.05 + 0.3 * q, -0.75 * q]] });
      const hd = fig.head;
      const hat = [
        { k: 'rect', x: hd[0], y: hd[1] + 0.1, w: 0.14, h: 0.08, c: 0.33, b: 1, fill: 0.8 },
        { k: 'line', x1: hd[0] - 0.12, y1: hd[1] + 0.06, x2: hd[0] + 0.13, y2: hd[1] + 0.06, w: 0.02, c: 0.33, b: 1, wt: 0.05 },
        { k: 'line', x1: hd[0] - 0.07, y1: hd[1] + 0.085, x2: hd[0] + 0.07, y2: hd[1] + 0.085, w: 0.012, c: 0.95, b: 1, wt: 0.03 },
      ];
      const parts = place([...fig.parts, ...hat], { x, y: G + 0.03 * q, s: S });
      const [hx, hy] = [x + fig.hand[1][0] * S, G + fig.hand[1][1] * S];
      parts.push(
        { k: 'circ', x: hx + 0.05, y: hy - 0.13, rx: 0.13, ry: 0.15, c: 0.2, b: 0.9, fill: 0.5 },
        { k: 'tri', x1: hx, y1: hy, x2: hx - 0.06, y2: hy + 0.06, x3: hx + 0.07, y3: hy + 0.05, c: 0.2, b: 0.9, fill: 0.7, wt: 0.05 },
        { k: 'circ', x: -0.6, y: 0.5, rx: 0.36, c: 1, b: 0.5, fill: 0.6 },
        { k: 'circ', x: -0.7, y: 0.58, rx: 0.07, c: 0.83, b: 0.3, fill: 0.7 },
        { k: 'circ', x: -0.5, y: 0.4, rx: 0.05, c: 0.83, b: 0.3, fill: 0.7 },
        { k: 'rect', x: 0.95, y: G + 0.2, w: 0.26, h: 0.4, c: 0.33, b: 0.8, fill: 0.4 },
        { k: 'rect', x: 0.95, y: G + 0.43, w: 0.32, h: 0.05, c: 0.33, b: 0.9, fill: 0.5 },
        { k: 'line', x1: -A * 1.05, y1: G, x2: A * 1.05, y2: G, w: 0.015, c: 0.67, b: 0.6, wt: 0.5 },
        ...sparkle(x + 0.25, G + 0.05, 0.04, lt, 1, 1), ...sparkle(-0.85, 0.7, 0.05, lt, 1, 2),
      );
      drawParts(o, n - nS, r, parts, nS);
    },
  },

  notes: {
    describe: 'Little music notes drifting and swaying across the screen like whistled tunes, around a whistling cartoon face (face:false for notes only). Whistling, humming, snaps, intros and outros, a happy tune.',
    params: { face: true, count: 14, size: 1 },
    fill(o, n, { lt, A, r, p }) {
      let parts = [];
      if (p.face) parts = parts.concat(place(faceParts({ eyes: 'closed', mouth: 'whistle' }, lt), { y: 0.02 * sin(lt * 1.2), s: 0.85 * p.size, rot: 0.06 * sin(lt * 0.7) }));
      for (let k = 0; k < p.count; k++) {
        const h = hash(k + 1), f = fract(h + lt * (0.05 + 0.03 * hash(k * 2.3 + 2)));
        const x = -A + f * 2 * A, y = (hash(k * 5.1 + 3) * 1.6 - 0.8) + 0.12 * sin(lt * 1.1 + k * 1.7);
        parts.push(...noteParts(x, y, 0.9 + 0.6 * hash(k * 1.9), [0.5, 0.67, 0.83, 1][k % 4], 1.05 * pow(sin(PI * f), 0.5)));
      }
      drawParts(o, n, r, parts);
    },
  },

  glow: {
    describe: 'A soft glowing light in the middle of a restless field of dim drifting static, which slowly clears away around it. A quiet voice cutting through the noise, intuition, a small hope, "when the world gets loud". warm (0..1) turns the light from pale blue to gold; clear (0..1) is how far the noise opens up around it.',
    params: { size: 1, warm: 0.3, clear: 1 },
    fill(o, n, { t, lt, A, r, p, audio }) {
      const [r0, r1, r2, r3, r4] = r;
      const nG = floor(n * 0.3), R = 0.11 * p.size * (1 + 0.04 * sin(lt * 0.7));
      softGlow(o, 0, nG, r, { lt, x: 0, y: 0.02 * sin(lt * 0.5), R, c: warmC(0.55, 0.85, p.warm), halo: 3.2 });
      const hole = (0.1 + 0.32 * smooth(0.3, 6, lt)) * p.clear * p.size;
      const e = audio ? audio.energy : 0.5;
      for (let i = nG; i < n; i++) {
        let x = (r1[i] * 2 - 1) * A * 1.05 + 0.05 * sin(t * (1.1 + r2[i] * 1.7) + r0[i] * 60);
        let y = (r3[i] * 2 - 1) * 1.05 + 0.05 * cos(t * (0.9 + r4[i] * 1.5) + r0[i] * 90);
        const d = Math.hypot(x, y);
        if (d < hole) { const f = (hole + (hole - d) * 0.5) / max(d, 1e-3); x *= f; y *= f; }
        const tw = 0.5 + 0.5 * sin(t * (1.5 + r2[i] * 2.5) + r1[i] * 70);
        o.x[i] = x; o.y[i] = y; o.c[i] = 0.2 + 0.32 * r4[i];
        o.b[i] = (0.12 + 0.55 * tw * tw) * (0.7 + 0.5 * e) * smooth(hole * 0.9, hole * 1.6, d); o.s[i] = 0.7 + 0.9 * r4[i];
      }
    },
  },

  crossroads: {
    describe: 'A lone figure standing where a road splits in two under a night sky, a signpost pointing both ways beside them, looking left and right. turn:true makes them turn around turnAt seconds in, and a small light starts glowing in their chest. Choices, doubt, "it turns me around", walking the line.',
    params: { turn: false, turnAt: 1.5, warm: 0.2, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const w = p.warm, cR = warmC(0.36, 0.67, w), H = 0.03;
      const k = p.turn ? smooth(p.turnAt, p.turnAt + 1.8, lt) : 0;
      const roads = [
        Ln(-0.62, -1.06, -0.12, -0.3, 0.012, cR, { b: 0.7, wt: 0.5 }), Ln(0.62, -1.06, 0.12, -0.3, 0.012, cR, { b: 0.7, wt: 0.5 }),
        Ln(-0.12, -0.3, -A * 0.98, -0.02, 0.01, cR, { b: 0.6, wt: 0.5 }), Ln(0, -0.2, -A * 0.85, 0.01, 0.008, cR, { b: 0.5, wt: 0.4 }),
        Ln(0.12, -0.3, A * 0.98, -0.02, 0.01, cR, { b: 0.6, wt: 0.5 }), Ln(0, -0.2, A * 0.85, 0.01, 0.008, cR, { b: 0.5, wt: 0.4 }),
        Ln(-A * 1.05, H, A * 1.05, H, 0.006, cR, { b: 0.35, wt: 0.3 }),
      ];
      for (let j = 0; j < 4; j++) { const y1 = -1 + j * 0.17, L = 0.07 - j * 0.012; roads.push(Ln(0, y1, 0, y1 + L, 0.012, cR, { b: 0.5, wt: 0.04 })); }
      const cS = warmC(0.4, 0.62, w), px = 0.5;
      const sign = [Ln(px, -0.46, px, 0.0, 0.025, cS, { wt: 0.25 }),
        Ln(px + 0.02, -0.06, px - 0.2, -0.02, 0.05, cS, { b: 0.8, wt: 0.2 }), Tr(px - 0.2, 0.01, px - 0.2, -0.05, px - 0.26, -0.015, cS, { wt: 0.05 }),
        Ln(px - 0.02, -0.15, px + 0.2, -0.18, 0.05, cS, { b: 0.8, wt: 0.2 }), Tr(px + 0.2, -0.15, px + 0.2, -0.21, px + 0.26, -0.185, cS, { wt: 0.05 })];
      const look = p.turn ? 1.6 * sin(lt * 0.8) * (1 - k) : 1.6 * sin(lt * 0.8);
      const fig = personParts({ lean: 0.03 * sin(lt * 0.6), look, armL: -0.12, armR: 0.2, elR: 0.15, glow: k, glowC: warmC(0.75, 0.95, w) }, warmC(0.5, 0.78, w), 0.6);
      const nP = floor(n * 0.72);
      drawParts(o, nP, r, [...roads, ...sign, ...place(fig, { x: -0.02, y: -0.44, s: 0.52 * p.size, fx: k > 0 ? cos(PI * k) : 1 })]);
      soften(o, 0, nP, 1 - 0.35 * w);
      nightStars(o, nP, n - nP, r, { t, A, floor: H + 0.05 });
    },
  },

  chest: {
    describe: 'A person seen from the chest up in soft outline, with a warm light glowing in their chest that swells slowly like a calm heartbeat, and faint ribs curving around it (ribs:false hides them). Feeling it in your bones and your chest, gut feeling, instinct, the heart. period is the seconds between heartbeats: slow and smooth, never a flash.',
    params: { size: 1, warm: 0.5, period: 1.8, ribs: true },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const w = p.warm, S = p.size, cB = warmC(0.42, 0.62, w);
      const parts = [Ci(0, 0.5, 0.16, 0.2, cB, { b: 0.8, fill: 0.15, wt: 1.0 })];
      for (const sd of [-1, 1]) {
        parts.push(Ln(sd * 0.065, 0.31, sd * 0.08, 0.17, 0.012, cB, { b: 0.75, wt: 0.12 }),
          Ln(sd * 0.08, 0.17, sd * 0.4, 0.1, 0.014, cB, { b: 0.8, wt: 0.35 }),
          Ac(sd * 0.4, -0.02, 0.12, 0.12, sd > 0 ? 0 : PI / 2, sd > 0 ? PI / 2 : PI, 0.014, cB, { b: 0.8, wt: 0.18 }),
          Ln(sd * 0.52, -0.02, sd * 0.57, -1.06, 0.014, cB, { b: 0.7, wt: 0.8 }));
        if (p.ribs) for (let k = 0; k < 4; k++) {
          const y = -0.05 - k * 0.12, rx = 0.3 - 0.015 * k;
          parts.push(Ac(0, y, rx, 0.1, sd > 0 ? 0.12 : PI / 2 + 0.28, sd > 0 ? PI / 2 - 0.28 : PI - 0.12, 0.01, cB, { b: 0.35, wt: 0.12 }));
        }
      }
      if (p.ribs) parts.push(Ln(0, 0.02, 0, -0.5, 0.012, cB, { b: 0.3, wt: 0.12 }));
      const nP = floor(n * 0.4), nH = floor(n * 0.35);
      drawParts(o, nP, r, place(parts, { s: S, y: -0.05 })); soften(o, 0, nP, 1 - 0.35 * w);
      const beat = 0.5 - 0.5 * cos(TAU * lt / p.period), sw = 1 + 0.07 * beat * beat;
      const hx0 = 0, hy0 = -0.3 * S, sc = 0.0105 * S * sw, cH = warmC(0.62, 0.83, w);
      for (let i = nP; i < nP + nH; i++) {
        const th = r1[i] * TAU, s3 = sin(th), out = r0[i] < 0.4, f = out ? 1 : sqrt(r2[i]);
        o.x[i] = hx0 + 16 * s3 * s3 * s3 * f * sc; o.y[i] = hy0 + (13 * cos(th) - 5 * cos(2 * th) - 2 * cos(3 * th) - cos(4 * th) + 2.5) * f * sc;
        o.c[i] = min(1, cH + 0.17 * (1 - f)); o.b[i] = (out ? 0.95 : 0.35 + 0.6 * (1 - f)) * (0.85 + 0.2 * beat); o.s[i] = 0.6 + 0.8 * r4[i];
      }
      softGlow(o, nP + nH, n - nP - nH, r, { lt, x: hx0, y: hy0 + 0.01, R: 0.11 * S * sw, c: cH, b: 0.55 + 0.25 * beat, halo: 3.5 });
    },
  },

  compass: {
    describe: 'A round compass seen from above: an outer ring with tick marks, a four-pointed star and a glowing needle that swings, slows and settles pointing at point degrees (0 = up, 90 = right). Direction, guidance, "no map, no sign", "a compass buried deep in me", "pointing where I\'m meant to be".',
    params: { point: 25, swing: 70, settle: 2.5, size: 1, warm: 0.5 },
    fill(o, n, { t, lt, A, r, p }) {
      const w = p.warm, cR = warmC(0.42, 0.66, w), cN = warmC(0.72, 0.9, w);
      const ang = (p.point + p.swing * Math.exp(-lt / p.settle) * cos(lt * 1.7)) * PI / 180;
      const parts = [Ac(0, 0, 1, 1, 0, TAU, 0.035, cR, { b: 0.95, wt: 2.6 }), Ac(0, 0, 0.88, 0.88, 0, TAU, 0.012, cR, { b: 0.5, wt: 1.2 })];
      for (let k = 0; k < 32; k++) {
        const a = k * TAU / 32, L = k % 8 === 0 ? 0.14 : k % 4 === 0 ? 0.09 : 0.05;
        parts.push(Ln(0.88 * sin(a), 0.88 * cos(a), (0.88 - L) * sin(a), (0.88 - L) * cos(a), 0.014, cR, { b: 0.7, wt: 0.03 + L * 0.4 }));
      }
      for (let k = 0; k < 4; k++) {
        const big = k % 2 === 0 ? 0.62 : 0.5;
        parts.push(...place([Tr(0, big, -0.09, 0.09, 0.09, 0.09, cR, { b: 0.55, fill: 0.4 })], { rot: k * PI / 2 }));
        parts.push(...place([Tr(0, 0.3, -0.05, 0.05, 0.05, 0.05, cR, { b: 0.4, fill: 0.4 })], { rot: k * PI / 2 + PI / 4 }));
      }
      parts.push(...place([Tr(0, 0.74, -0.075, 0, 0.075, 0, cN, { b: 1.3, fill: 0.55, wt: 0.9 }), Tr(0, -0.6, -0.075, 0, 0.075, 0, cR, { b: 0.55, fill: 0.5, wt: 0.6 }),
        Ci(0, 0, 0.05, 0.05, cN, { b: 1.2, fill: 0.7, wt: 0.15 })], { rot: -ang }));
      const S = 0.66 * p.size, nP = floor(n * 0.78), nG = floor(n * 0.08);
      drawParts(o, nP, r, place(parts, { s: S })); soften(o, 0, nP, 1 - 0.35 * w);
      softGlow(o, nP, nG, r, { lt, x: 0.7 * S * sin(ang), y: 0.7 * S * cos(ang), R: 0.03, c: cN, b: 0.8, halo: 3 });
      nightStars(o, nP + nG, n - nP - nG, r, { t, A, floor: -1.05, c: warmC(0.6, 0.9, w) });
      for (let i = nP + nG; i < n; i++) if (Math.hypot(o.x[i], o.y[i]) < 0.75) o.b[i] *= 0.15;
    },
  },

  leap: {
    describe: 'A figure runs to the edge of a cliff and leaps across a dark gap to the other side, landing with arms raised, under a night sky with a warm glow on the far side. leapAt is when the jump starts (seconds into the scene). Leaping, taking a chance, "the moment just before I leap", courage, trust.',
    params: { leapAt: 1.4, warm: 0.4, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const w = p.warm, cG = warmC(0.36, 0.6, w), L0 = -0.42, R0 = -0.36, eL = -0.38, eR = 0.38;
      const ground = [Ln(-A * 1.05, L0, eL, L0, 0.014, cG, { b: 0.8, wt: 0.7 }), Ln(eL, L0, eL - 0.06, -1.06, 0.014, cG, { b: 0.6, wt: 0.4 }), Rb((-A * 1.05 + eL) / 2, -1.06, A * 1.05 + eL, 1.06 + L0, cG, { b: 0.35, fill: 0.9, wt: 0.6 }),
        Ln(eR, R0, A * 1.05, R0, 0.014, cG, { b: 0.8, wt: 0.7 }), Ln(eR, R0, eR + 0.06, -1.06, 0.014, cG, { b: 0.6, wt: 0.4 }), Rb((eR + A * 1.05) / 2, -1.06, A * 1.05 - eR, 1.06 + R0, cG, { b: 0.35, fill: 0.9, wt: 0.6 })];
      const la = p.leapAt, u = clamp01((lt - la) / 1.5), land = smooth(la + 1.5, la + 2.3, lt), air = smooth(la - 0.15, la + 0.25, lt) * (1 - smooth(la + 1.3, la + 1.6, lt));
      let x, y;
      if (lt < la) { x = -1.2 + 0.75 * clamp01(lt / la); y = L0; }
      else { const uu = u * u * (3 - 2 * u) * 0.3 + u * 0.7; x = -0.45 + 0.95 * uu; y = L0 + (R0 - L0) * uu + 0.42 * sin(PI * uu); }
      if (lt > la + 1.5) x = 0.5 + 0.05 * smooth(la + 1.5, la + 2.3, lt);
      const run = walkPose(lt * 8, 0.55 * (1 - smooth(la - 0.1, la + 0.1, lt))), jump = { legL: -0.9, knL: 0.9, legR: 0.75, knR: 0.2, armL: 2.3, armR: 2.6, elL: 0.2, elR: 0.1 };
      const up = { legL: -0.12, legR: 0.12, armL: -2.55, armR: 2.55, elL: -0.15, elR: 0.15 };
      const pose = {};
      for (const key of ['legL', 'legR', 'knL', 'knR', 'armL', 'armR', 'elL', 'elR']) {
        const a = run[key] || 0, b = jump[key] || 0, c = up[key] || 0;
        pose[key] = (a * (1 - air) + b * air) * (1 - land) + c * land;
      }
      pose.lean = 0.25 * (1 - land) * (lt < la + 1.5 ? 1 : 0.4);
      pose.glow = 0.3 + 0.7 * land; pose.glowC = warmC(0.75, 0.95, w);
      const nP = floor(n * 0.62), nGl = floor(n * 0.13);
      drawParts(o, nP, r, [...ground, ...place(personParts(pose, warmC(0.5, 0.8, w), 0.7), { x, y, s: 0.42 * p.size })]);
      soften(o, 0, nP, 1 - 0.35 * w);
      softGlow(o, nP, nGl, r, { lt, x: 1.05, y: 0.3, R: 0.07, c: warmC(0.6, 0.85, w), b: 0.55 + 0.35 * land, halo: 5 });
      nightStars(o, nP + nGl, n - nP - nGl, r, { t, A, floor: -0.25 });
    },
  },

  people: {
    describe: 'A person standing in the middle with a soft light in their chest, and other people around them. mode:"close" has the others walk in from the sides and gather close in a warm glow; mode:"away" starts them close and lets them drift apart and fade into the dark. time is how long the walk takes. Friends, "the people that I let come close", "the ones I should have let go", belonging, letting go.',
    params: { mode: 'close', count: 4, time: 4, warm: 0.4, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const w = p.warm, G = -0.62, N = max(2, min(6, floor(p.count))), close = p.mode !== 'away';
      const u = smooth(0, p.time, lt), parts = [];
      parts.push(...place(personParts({ armL: -0.15, armR: 0.15, glow: close ? 0.5 + 0.5 * u : 0.9 - 0.3 * u, glowC: warmC(0.75, 0.95, w) }, warmC(0.55, 0.82, w), 0.7), { x: 0, y: G, s: 0.62 * p.size }));
      for (let k = 0; k < N; k++) {
        const sd = k % 2 ? 1 : -1, row = floor(k / 2);
        const near = sd * (0.36 + 0.27 * row), far = sd * (1.3 + 0.25 * row);
        const x = close ? far + (near - far) * u : near + (far * 1.15 - near) * u;
        const mv = sin(PI * u) * (lt < p.time ? 1 : 0), pose = walkPose(lt * 5 + k, 0.35 * mv);
        const reach = close ? 0.7 * smooth(0.75, 1, u) : 0.7 * (1 - smooth(0, 0.25, u));
        if (sd < 0) { pose.armR += reach; } else { pose.armL -= reach; }
        const fade = close ? 1 : 1 - 0.85 * u;
        const c = close ? warmC(0.4, 0.75, w * (0.4 + 0.6 * u)) : warmC(0.45, 0.7, w * (1 - u));
        parts.push(...place(personParts(pose, c, 0.55 * fade), { x: x * p.size, y: G + 0.03 * row, s: (0.56 - 0.05 * row) * p.size }));
      }
      parts.push(Ln(-A * 1.05, G - 0.005, A * 1.05, G - 0.005, 0.01, warmC(0.36, 0.6, w), { b: 0.5, wt: 0.6 }));
      const nP = floor(n * 0.62), nGl = floor(n * 0.12);
      drawParts(o, nP, r, parts); soften(o, 0, nP, 1 - 0.35 * w);
      softGlow(o, nP, nGl, r, { lt, x: 0, y: G + 0.35, R: 0.2, c: warmC(0.6, 0.85, w), b: close ? 0.15 + 0.35 * u : 0.4 - 0.3 * u, halo: 2.5 });
      nightStars(o, nP + nGl, n - nP - nGl, r, { t, A, floor: G });
    },
  },

  pathhome: {
    describe: 'A winding path leading through dark fields up to a little house on the horizon with a warm light in its window, and a small figure walking up the path towards it (walk:false leaves the path empty). Coming back home, finding the way back, "every time I come back home", "it was there all along".',
    params: { warm: 0.6, walk: true, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const w = p.warm, H = 0.08;
      const py = (d) => H - 0.02 - (H + 1.1) * pow(1 - d, 1.8);
      const pxc = (d) => 0.5 * sin(d * 5 + 0.6) * pow(1 - d, 1.2);
      const hw = (d) => 0.75 * pow(1 - d, 1.6) + 0.012;
      const nHo = floor(n * 0.07), nF = floor(n * 0.07), nWin = floor(n * 0.08), nE = floor(n * 0.3), nI = floor(n * 0.1), nFi = floor(n * 0.14);
      const cH = warmC(0.4, 0.62, w), cL = warmC(0.75, 0.95, w), hx = pxc(1), hy = H - 0.005;
      drawParts(o, nHo, r, place([Rb(0, 0, 0.16, 0.1, cH, { b: 0.8 }), Tr(-0.1, 0.1, 0.1, 0.1, 0, 0.18, cH, { b: 0.8 }), Rb(0.035, 0.03, 0.04, 0.04, cL, { b: 1.6, fill: 0.8 })], { x: hx, y: hy, s: 0.9 * p.size }));
      let i0 = nHo;
      if (p.walk) {
        const d = 0.08 + 0.3 * smooth(0, 14, lt), s = 0.34 * pow(1 - d, 1.3);
        drawParts(o, nF, r, place(personParts(walkPose(lt * 4, 0.3), warmC(0.5, 0.78, w), 0.7), { x: pxc(d), y: py(d), s }), i0);
      } else for (let i = i0; i < i0 + nF; i++) { o.x[i] = hx; o.y[i] = hy + 0.05; o.c[i] = cL; o.b[i] = 0.2; o.s[i] = 0.6; }
      i0 += nF;
      softGlow(o, i0, nWin, r, { lt, x: hx + 0.03 * p.size, y: hy + 0.05 * p.size, R: 0.02, c: cL, b: 0.9, halo: 6 }); i0 += nWin;
      for (let i = i0; i < i0 + nE + nI; i++) {
        const edge = i < i0 + nE, d = pow(r1[i], 0.7), sd = r2[i] < 0.5 ? -1 : 1;
        const off = edge ? sd * hw(d) : (r2[i] * 2 - 1) * hw(d) * 0.9;
        o.x[i] = pxc(d) + off + (r3[i] - 0.5) * 0.01; o.y[i] = py(d) + (edge ? 0 : (r3[i] - 0.5) * 0.02 * (1 - d));
        const glowPath = 0.5 + 0.5 * smooth(0.6, 1, d);
        o.c[i] = edge ? warmC(0.42, 0.7, w * glowPath) : warmC(0.36, 0.6, w); o.b[i] = edge ? 0.25 + 0.4 * (1 - d) : 0.08 + 0.12 * r4[i]; o.s[i] = 0.5 + 0.7 * r4[i] * (1 - 0.5 * d);
      }
      i0 += nE + nI;
      for (let i = i0; i < i0 + nFi; i++) {
        const d = pow(r1[i], 0.6), x = (r2[i] * 2 - 1) * A * 1.05;
        o.x[i] = x + 0.01 * sin(t * 0.8 + r0[i] * 30); o.y[i] = py(d) + (r3[i] - 0.5) * 0.04;
        if (abs(x - pxc(d)) < hw(d) * 1.1) o.x[i] += (x > pxc(d) ? 1 : -1) * hw(d) * 1.2;
        o.c[i] = 0.2 + 0.2 * r4[i]; o.b[i] = 0.1 + 0.22 * (1 - d); o.s[i] = 0.5 + 0.5 * r4[i];
      }
      i0 += nFi;
      nightStars(o, i0, n - i0, r, { t, A, floor: H + 0.04 });
    },
  },

  lantern: {
    describe: 'An old lantern standing on the ground in the dark, its flame burning calm and steady, a warm glow around it and on the ground, with a few slow sparks drifting up. A steady light, hope, "a truth in me that don\'t fade away", "it\'s always there", quiet endings.',
    params: { size: 1, warm: 0.8 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const w = p.warm, S = p.size, cF = warmC(0.42, 0.62, w), cL = warmC(0.78, 0.95, w), G = -0.62;
      const frame = [Rb(0, 0, 0.42, 0.05, cF, { b: 0.8 }), Rb(0, 0.05, 0.36, 0.03, cF, { b: 0.7 }),
        Ln(-0.16, 0.08, -0.16, 0.58, 0.02, cF), Ln(0.16, 0.08, 0.16, 0.58, 0.02, cF), Ln(-0.055, 0.08, -0.055, 0.58, 0.01, cF, { b: 0.5 }), Ln(0.055, 0.08, 0.055, 0.58, 0.01, cF, { b: 0.5 }),
        Rb(0, 0.58, 0.38, 0.035, cF, { b: 0.8 }), Tr(-0.2, 0.615, 0.2, 0.615, 0, 0.75, cF, { b: 0.75 }), Rb(0, 0.75, 0.06, 0.03, cF),
        Ac(0, 0.8, 0.09, 0.09, 0, PI, 0.016, cF, { b: 0.8 })];
      const nP = floor(n * 0.28), nFl = floor(n * 0.17), nHa = floor(n * 0.24), nGr = floor(n * 0.13);
      drawParts(o, nP, r, place(frame, { y: G, s: S })); soften(o, 0, nP, 1 - 0.35 * w);
      const fy = G + 0.2 * S, fh = 0.22 * S;
      for (let i = nP; i < nP + nFl; i++) {
        const v = r1[i], wd = 0.055 * S * pow(sin(PI * min(1, v * 1.15)), 0.8) * (1 - 0.45 * v), core = r0[i] < 0.45;
        const sway = 0.01 * S * sin(lt * 1.3 + v * 2.5) * v;
        o.x[i] = (r2[i] * 2 - 1) * wd * (core ? 0.45 : 1) + sway; o.y[i] = fy + v * fh;
        o.c[i] = core ? 1 : cL; o.b[i] = core ? 0.8 : 0.55 + 0.3 * (1 - v); o.s[i] = 0.6 + 0.7 * r4[i];
      }
      softGlow(o, nP + nFl, nHa, r, { lt, x: 0, y: fy + fh * 0.4, R: 0.09 * S, c: cL, b: 0.7, halo: 5.5 });
      let i0 = nP + nFl + nHa;
      for (let i = i0; i < i0 + nGr; i++) {
        const th = r1[i] * TAU, rho = pow(r2[i], 0.6);
        o.x[i] = 0.85 * S * rho * cos(th); o.y[i] = G - 0.015 + 0.08 * S * rho * sin(th);
        o.c[i] = warmC(0.5, 0.8, w); o.b[i] = 0.08 + 0.3 * (1 - rho); o.s[i] = 0.5 + 0.6 * r4[i];
      }
      i0 += nGr;
      for (let i = i0; i < n; i++) {
        if (r0[i] < 0.1) {
          const f = fract(lt * (0.05 + 0.04 * r2[i]) + r3[i]);
          o.x[i] = (r1[i] - 0.5) * 0.5 * S + 0.1 * sin(lt * 0.7 + r3[i] * 20) * f; o.y[i] = G + 0.8 * S + f * 1.1;
          o.c[i] = cL; o.b[i] = 0.7 * sin(PI * f) * (0.4 + 0.6 * r4[i]); o.s[i] = 0.5 + 0.5 * r4[i];
        } else {
          const tw = 0.5 + 0.5 * sin(t * (0.4 + r2[i]) + r0[i] * 40);
          o.x[i] = (r1[i] * 2 - 1) * A * 1.05; o.y[i] = G + r3[i] * (1.05 - G); o.c[i] = 0.3 + 0.2 * r4[i]; o.b[i] = 0.03 + 0.15 * tw * tw; o.s[i] = 0.5 + 0.5 * r4[i];
        }
      }
    },
  },

  // ---------- resilience scenes (Adapt and Move On) ----------

  puzzle: {
    describe: 'A jigsaw puzzle made of glowing pieces. mode "build" (default) flies scattered pieces into place one by one; "spill" breaks a finished puzzle apart into drifting pieces; "both" spills it, then rebuilds it rebuildAt seconds in. Puzzles, pieces, a mess, plans, fixing things, "reset", rebuilding.',
    params: { mode: 'build', build: 3, rebuildAt: 3, cols: 4, rows: 3, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const nb = floor(n * 0.1);
      sparkles(o, 0, nb, r, { t, A });
      soften(o, 0, nb, 0.5);
      const C = max(2, floor(p.cols)), R = max(2, floor(p.rows)), S = p.size;
      const W = 1.5 * S, H = 1.05 * S, pw = W / C, ph = H / R, kr = min(pw, ph) * 0.15;
      const parts = [];
      for (let k = 0; k < C * R; k++) {
        const cx = (k % C), cy = floor(k / C);
        const hx = -W / 2 + (cx + 0.5) * pw, hy = -H / 2 + (cy + 0.5) * ph;
        const st = hash(k * 7 + 1) * 0.9;
        let e;
        if (p.mode === 'spill') e = 1 - smooth(0.2, 1.6, lt - st * 0.4);
        else if (p.mode === 'both') e = lt < p.rebuildAt ? 1 - smooth(0.2, 1.6, lt - st * 0.4) : smooth(0, p.build, lt - p.rebuildAt - st);
        else e = smooth(0, p.build, lt - st);
        const sx = (hash(k * 3 + 1) * 2 - 1) * min(A, 1.6) * 0.8 + 0.05 * sin(lt * 0.6 + k);
        const sy = (hash(k * 3 + 2) * 2 - 1) * 0.7 + 0.05 * cos(lt * 0.5 + k * 1.3);
        const sr = (hash(k * 3 + 3) - 0.5) * 3 + 0.2 * sin(lt * 0.4 + k);
        const x = sx + (hx - sx) * e, y = sy + (hy - sy) * e, rot = sr * (1 - e);
        const c = 0.5 + 0.35 * hash(k * 5 + 4), b = 0.75 + 0.35 * e;
        const piece = [{ k: 'rect', x: 0, y: 0, w: pw * 0.94, h: ph * 0.94, c, b, fill: 0.55, wt: 1 }];
        if (cx < C - 1) piece.push({ k: 'circ', x: pw * 0.47 + kr * 0.7, y: 0, rx: kr, c, b, fill: 0.5, wt: 0.18 });
        if (cy < R - 1) piece.push({ k: 'circ', x: 0, y: ph * 0.47 + kr * 0.7, rx: kr, c, b, fill: 0.5, wt: 0.18 });
        parts.push(...place(piece, { x, y, rot }));
      }
      drawParts(o, n - nb, r, parts, nb);
    },
  },

  map: {
    describe: 'A folded paper map seen from above, with roads, a lake and a gold X. A dotted trail walks across it in walk seconds, takes a wrong turn at a crossroads and wanders right off the edge of the map (wrong:false heads to the X instead). Maps, wrong turns, detours, journeys, "off the map", "different road".',
    params: { walk: 4.5, wrong: true, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, rot = -0.06 + 0.02 * sin(lt * 0.3);
      const g = { x: -0.1 * S, y: 0.02, s: S, rot };
      const parts = [
        { k: 'rect', x: 0, y: 0, w: 1.5, h: 1.0, c: 0.2, b: 0.55, fill: 0.55, wt: 4 },
      ];
      for (const fx of [-0.375, 0, 0.375]) parts.push({ k: 'line', x1: fx, y1: -0.5, x2: fx, y2: 0.5, w: 0.006, c: 0.3, b: 0.4, wt: 0.25 });
      parts.push({ k: 'line', x1: -0.75, y1: 0, x2: 0.75, y2: 0, w: 0.006, c: 0.3, b: 0.4, wt: 0.3 });
      const road = [[-0.75, -0.3], [-0.4, -0.22], [-0.1, -0.3], [0.15, -0.08], [0.3, 0.2], [0.75, 0.3]];
      for (let j = 0; j < road.length - 1; j++) parts.push({ k: 'line', x1: road[j][0], y1: road[j][1], x2: road[j + 1][0], y2: road[j + 1][1], w: 0.03, c: 0.33, b: 0.6, wt: 0.35 });
      parts.push({ k: 'line', x1: 0.15, y1: -0.08, x2: 0.75, y2: -0.38, w: 0.03, c: 0.33, b: 0.6, wt: 0.4 });
      parts.push({ k: 'circ', x: -0.45, y: 0.22, rx: 0.17, ry: 0.1, c: 0.5, b: 0.6, fill: 0.7, wt: 0.6 });
      for (let j = 0; j < 5; j++) { const tx = -0.05 + j * 0.08, ty = 0.28 + 0.05 * (j % 2); parts.push({ k: 'tri', x1: tx - 0.035, y1: ty - 0.04, x2: tx + 0.035, y2: ty - 0.04, x3: tx, y3: ty + 0.05, c: 0.5, b: 0.7, wt: 0.08 }); }
      parts.push({ k: 'line', x1: 0.42, y1: 0.24, x2: 0.54, y2: 0.36, w: 0.025, c: 0.83, b: 1.1, wt: 0.2 });
      parts.push({ k: 'line', x1: 0.42, y1: 0.36, x2: 0.54, y2: 0.24, w: 0.025, c: 0.83, b: 1.1, wt: 0.2 });
      const nMap = floor(n * 0.6);
      drawParts(o, nMap, r, place(parts, g));
      // the trail: dashes appear one after another along a path, then a glowing walker at its head
      const path = p.wrong
        ? [[-0.62, -0.36], [-0.4, -0.18], [-0.12, -0.24], [0.15, -0.06], [0.42, -0.16], [0.7, -0.36], [1.0, -0.5], [1.5, -0.62]]
        : [[-0.62, -0.36], [-0.4, -0.18], [-0.12, -0.24], [0.15, -0.06], [0.3, 0.12], [0.48, 0.3]];
      const L = [0];
      for (let j = 1; j < path.length; j++) L.push(L[j - 1] + Math.hypot(path[j][0] - path[j - 1][0], path[j][1] - path[j - 1][1]));
      const tot = L[L.length - 1];
      const at = (d) => {
        let j = 1; while (j < path.length - 1 && L[j] < d) j++;
        const u = clamp01((d - L[j - 1]) / (L[j] - L[j - 1] || 1));
        return [path[j - 1][0] + (path[j][0] - path[j - 1][0]) * u, path[j - 1][1] + (path[j][1] - path[j - 1][1]) * u];
      };
      const prog = smooth(0, p.walk, lt) * tot;
      const cr = cos(rot), sr = sin(rot);
      const tw = (x, y) => [g.x + (x * cr - y * sr) * S, g.y + (x * sr + y * cr) * S];
      const head = at(prog);
      const ND = 34;
      for (let i = nMap; i < n; i++) {
        let x, y, c, b, s = 0.6 + 0.7 * r4[i];
        if (r0[i] < 0.8) {
          const j = floor(r1[i] * ND), d = (j + r2[i] * 0.5) / ND * tot;
          [x, y] = at(min(d, prog));
          x += (r3[i] - 0.5) * 0.018; y += (r4[i] - 0.5) * 0.018;
          c = 0.67 + 0.15 * (d / tot); b = d <= prog ? 1.0 : 0;
        } else {
          const th = r1[i] * TAU, rho = sqrt(r2[i]) * 0.045 * (1 + 0.15 * sin(t * 2));
          x = head[0] + rho * cos(th); y = head[1] + rho * sin(th); c = 0.83; b = 0.6 + 0.6 * (1 - rho / 0.05);
        }
        [x, y] = tw(x, y);
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  door: {
    describe: 'A plain door in a grey wall slams shut slamAt seconds in (with a little shudder), then window:true builds a bright window beside it from buildAt seconds, its frame drawing itself in and warm light pouring through onto the floor. "A door slammed in my face", closed doors, new openings, "built a window".',
    params: { slamAt: 0.6, window: true, buildAt: 2.2, build: 2, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, G = -0.55;
      const close = smooth(p.slamAt - 0.45, p.slamAt, lt);
      const after = lt - p.slamAt;
      const shud = after > 0 ? 0.012 * sin(after * 28) * Math.exp(-after * 5) : 0;
      const ang = (1 - close) * 1.25;
      const dx = -0.42, DW = 0.4, DH = 0.92;
      const vis = max(0.06, cos(ang));
      const parts = [
        { k: 'line', x1: -A * 1.1, y1: G, x2: A * 1.1, y2: G, w: 0.012, c: 0.33, b: 0.6, wt: 0.6 },
        { k: 'rect', x: dx, y: G + DH / 2 + 0.03, w: DW + 0.08, h: DH + 0.06, c: 0.2, b: 0.5, fill: 0.1, wt: 0.7 }, // frame
        { k: 'rect', x: dx - DW / 2 + (DW * vis) / 2 + shud, y: G + DH / 2 + sin(ang) * 0.03, w: DW * vis, h: DH + sin(ang) * 0.06, c: 0.27, b: 0.85, fill: 0.5, wt: 1.6 }, // door panel
        { k: 'circ', x: dx - DW / 2 + DW * vis * 0.86 + shud, y: G + DH * 0.48, rx: 0.022, c: 0.83, b: 1.1, fill: 0.5, wt: 0.06 },
        { k: 'rect', x: dx - DW / 2 + DW * vis * 0.5 + shud, y: G + DH * 0.72, w: DW * vis * 0.6, h: DH * 0.25, c: 0.2, b: 0.5, fill: 0, wt: 0.25 },
        { k: 'rect', x: dx - DW / 2 + DW * vis * 0.5 + shud, y: G + DH * 0.28, w: DW * vis * 0.6, h: DH * 0.3, c: 0.2, b: 0.5, fill: 0, wt: 0.25 },
      ];
      const slamFade = after > 0 ? Math.exp(-after * 1.5) * smooth(0, 0.1, after) : 0;
      for (let j = 0; j < 3; j++) { // slam lines
        const R0 = 0.1 + j * 0.06 + after * 0.15;
        parts.push({ k: 'arc', x: dx + DW / 2 + 0.02, y: G + DH * 0.55, rx: R0, ry: R0 * 1.6, a0: -0.7, a1: 0.7, w: 0.01, c: 0.5, b: 1.2 * slamFade, wt: 0.12 });
      }
      if (p.window) {
        const wx = 0.38, wy = 0.02, WW = 0.56, WH = 0.5;
        const pr = (k) => smooth(p.buildAt + k * p.build * 0.15, p.buildAt + k * p.build * 0.15 + p.build * 0.4, lt);
        const glow = smooth(p.buildAt + p.build * 0.6, p.buildAt + p.build * 1.2, lt);
        const ln = (k, x1, y1, x2, y2, w, wt) => { const e = pr(k); parts.push({ k: 'line', x1, y1, x2: x1 + (x2 - x1) * e, y2: y1 + (y2 - y1) * e, w, c: 0.83, b: e > 0.01 ? 1.1 : 0, wt }); };
        const L = wx - WW / 2, R = wx + WW / 2, B = wy - WH / 2, T = wy + WH / 2;
        ln(0, L, B, R, B, 0.035, 0.5); ln(1, R, B, R, T, 0.035, 0.45); ln(2, R, T, L, T, 0.035, 0.5); ln(3, L, T, L, B, 0.035, 0.45);
        ln(4, wx, B, wx, T, 0.022, 0.3); ln(5, L, wy, R, wy, 0.022, 0.3);
        ln(4, L - 0.05, B - 0.03, R + 0.05, B - 0.03, 0.03, 0.4); // sill
        parts.push({ k: 'rect', x: wx, y: wy, w: WW * 0.92, h: WH * 0.9, c: 0.5, b: 0.5 * glow, fill: 1, wt: 1.2 }); // sky through the glass
        parts.push({ k: 'circ', x: wx + 0.13, y: wy + 0.1, rx: 0.07, c: 0.85, b: 1.1 * glow, fill: 0.7, wt: 0.3 }); // sun
        parts.push({ k: 'tri', x1: L, y1: B, x2: R, y2: B, x3: R + 0.35, y3: G - 0.02, c: 0.8, b: 0.35 * glow, fill: 1, wt: 0.6 }); // light on the floor
        parts.push({ k: 'tri', x1: L, y1: B, x2: R + 0.35, y2: G - 0.02, x3: L + 0.1, y3: G - 0.02, c: 0.8, b: 0.35 * glow, fill: 1, wt: 0.6 });
      }
      drawParts(o, n, r, place(parts, { s: S, y: (1 - S) * G }));
    },
  },

  blueprint: {
    describe: 'A blueprint: a faint grid on which crisp white lines draw themselves one stroke at a time (every seconds per stroke) into the plan of a house with windows, a door, measurements and a compass, a glowing pen tip leading the way. Plans, design, redesign, "a new blueprint line", building something new.',
    params: { every: 0.18, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, segs = [];
      let k = 0;
      const add = (x1, y1, x2, y2) => segs.push([x1, y1, x2, y2, k++]);
      const box = (x, y, w, h) => { add(x, y, x + w, y); add(x + w, y, x + w, y + h); add(x + w, y + h, x, y + h); add(x, y + h, x, y); };
      add(-0.75, -0.5, 0.75, -0.5); // ground
      add(-0.5, -0.5, -0.5, 0.1); add(0.5, -0.5, 0.5, 0.1); // walls
      add(-0.6, 0.1, 0, 0.55); add(0, 0.55, 0.6, 0.1); add(-0.6, 0.1, 0.6, 0.1); // roof
      box(-0.1, -0.5, 0.2, 0.36); // door
      box(-0.4, -0.25, 0.2, 0.2); add(-0.3, -0.25, -0.3, -0.05); // window 1
      box(0.2, -0.25, 0.2, 0.2); add(0.3, -0.25, 0.3, -0.05); // window 2
      add(0.25, 0.3, 0.25, 0.48); add(0.25, 0.48, 0.35, 0.48); add(0.35, 0.48, 0.35, 0.2); // chimney
      add(-0.5, -0.62, 0.5, -0.62); add(-0.5, -0.66, -0.5, -0.58); add(0.5, -0.66, 0.5, -0.58); // measurement
      add(0.68, -0.5, 0.68, 0.55); add(0.64, -0.5, 0.72, -0.5); add(0.64, 0.55, 0.72, 0.55);
      const cmp = k; // compass circle, drawn as one stroke of 16 pieces
      for (let j = 0; j < 16; j++) { const a0 = j * TAU / 16, a1 = (j + 1) * TAU / 16; segs.push([-0.72 + 0.1 * cos(a0), 0.5 + 0.1 * sin(a0), -0.72 + 0.1 * cos(a1), 0.5 + 0.1 * sin(a1), cmp + j / 16]); }
      k = cmp + 1;
      add(-0.72, 0.38, -0.72, 0.66); add(-0.72, 0.66, -0.75, 0.6);
      const NS = segs.length, dur = p.every * 1.6;
      const pr = (s) => clamp01((lt - s[4] * p.every) / dur);
      let pen = segs[0], pk = -1;
      for (const s of segs) if (lt >= s[4] * p.every && s[4] > pk) { pen = s; pk = s[4]; }
      const pe = pr(pen), penX = pen[0] + (pen[2] - pen[0]) * pe, penY = pen[1] + (pen[3] - pen[1]) * pe;
      const done = lt > (k + 1) * p.every + dur;
      const ng = floor(n * 0.3), np = floor(n * 0.05);
      for (let i = 0; i < n; i++) {
        let x, y, c, b, s = 0.55 + 0.6 * r4[i];
        if (i < ng) { // grid
          const G = 0.125, horiz = r0[i] < 0.5;
          const line = floor(r1[i] * 24) - 12, u = (r2[i] * 2 - 1) * 1.8;
          x = horiz ? u : line * G; y = horiz ? line * G * 0.999 : u * 0.6;
          c = 0.33; b = 0.12 + 0.08 * (line % 4 === 0 ? 1 : 0); s *= 0.8;
          x /= S; y /= S;
        } else if (i < ng + np) { // pen tip
          const th = r1[i] * TAU, rho = sqrt(r2[i]) * 0.03;
          x = penX + rho * cos(th); y = penY + rho * sin(th); c = 0.83; b = done ? 0 : 1.2 - rho * 20;
        } else {
          const sg = segs[floor(r1[i] * NS)], e = pr(sg), u = r2[i] * e;
          const dx = sg[2] - sg[0], dy = sg[3] - sg[1], Ls = Math.hypot(dx, dy) || 1, w = (r3[i] - 0.5) * 0.012;
          x = sg[0] + dx * u - dy / Ls * w; y = sg[1] + dy * u + dx / Ls * w;
          c = 1; b = e > 0 ? 0.85 + 0.25 * r0[i] : 0;
        }
        o.x[i] = x * S; o.y[i] = y * S; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  storm: {
    describe: 'A storm: dark rolling clouds, slanting rain and rippling puddles, and in the middle a glowing figure dancing happily in the rain. sun (0..1) lets golden light break through the clouds over the first few seconds. Storms, rain, "dancing in the rain", chaos, keeping your light.',
    params: { sun: 0, rain: 1, speed: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const G = -0.58;
      const ph = lt * 3 * p.speed;
      const fig = riserParts({
        arms: [[2.3 + 0.45 * sin(ph), 0.5 * sin(ph + 1)], [2.3 + 0.45 * sin(ph + PI), 0.5 * sin(ph + 2)]],
        legs: [[0.15 + 0.35 * max(0, sin(ph)), 0.5 * max(0, sin(ph))], [0.15 + 0.35 * max(0, -sin(ph)), 0.5 * max(0, -sin(ph))]],
        lean: 0.12 * sin(ph * 0.5), c: 0.74, b: 0.8,
      });
      const nf = floor(n * 0.24);
      drawParts(o, nf, r, place(fig, { x: 0.25 * sin(lt * 0.35), y: G + 0.03 * abs(sin(ph)), s: 0.85 }));
      const sunE = p.sun * smooth(0, 3, lt);
      for (let i = nf; i < n; i++) {
        let x, y, c, b, s = 0.55 + 0.6 * r4[i];
        const v = r0[i];
        if (v < 0.42) { // clouds
          const k = floor(r1[i] * 9), cx = ((hash(k) * 2 - 1) * 1.1 + lt * 0.03 * (0.5 + hash(k + 1))) , wrap = cx - 2.4 * floor((cx + 1.2) / 2.4);
          const th = r2[i] * TAU, rho = sqrt(r3[i]);
          x = wrap * A + 0.42 * rho * cos(th) * (0.8 + 0.4 * hash(k + 2)); y = 0.7 + 0.1 * hash(k + 3) + 0.17 * rho * sin(th) + 0.015 * sin(t * 0.5 + k); s *= 1.5;
          c = 0.22 + 0.15 * (1 - rho) + 0.45 * sunE * smooth(0.3, 1, sin(th)); b = 0.3 + 0.45 * (1 - rho) * r4[i] + (rho > 0.92 ? 0.25 : 0) + 0.4 * sunE * (sin(th) > 0.5 ? 1 : 0);
        } else if (v < 0.42 + 0.32 * p.rain) { // rain
          const f = fract(r3[i] + lt * (0.9 + 0.4 * r2[i]) * p.speed);
          y = 0.75 - f * 1.4; x = (r1[i] * 2 - 1) * A * 1.1 + (1 - f) * 0.18 + r4[i] * 0.012;
          c = 0.45 + 0.2 * r2[i]; b = 0.5 + 0.5 * r2[i] * intensity; s *= 1.1; x += r3[i] * 0.03; y += r4[i] * 0.06;
          if (y < G) { b = 0; }
        } else if (v < 0.86) { // ground and puddle ripples
          if (r1[i] < 0.5) { x = (r2[i] * 2 - 1) * A * 1.1; y = G - pow(r3[i], 2) * 0.35; c = 0.2; b = 0.12 + 0.25 * (1 - r3[i]) * (r3[i] < 0.03 ? 3 : 1); }
          else { const k = floor(r2[i] * 12), f = fract(lt * 0.7 + hash(k + 20)), px = (hash(k + 30) * 2 - 1) * A * 0.9, th = r3[i] * TAU, R = 0.02 + 0.13 * f;
            x = px + R * cos(th); y = G - 0.06 - 0.1 * hash(k + 40) + R * 0.25 * sin(th); c = 0.5; b = 0.5 * (1 - f); }
        } else { // sun breaking through, upper right
          const k = floor(r1[i] * 10), a = -PI / 2 - 0.9 + k * 0.18 + 0.03 * sin(lt * 0.4 + k), u = r2[i];
          const sx = 0.55 * min(A, 1.6), sy = 0.9;
          x = sx + cos(a) * u * 1.6 + (r3[i] - 0.5) * 0.02 * u; y = sy + sin(a) * u * 1.6;
          c = 0.83; b = sunE * 0.8 * (1 - u) * (k % 2 ? 0.6 : 1);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  surf: {
    describe: 'A big curling wave rolling in, its lip spilling foam and spray, with a surfer riding along its face on a board, arms out for balance. Waves, surfing, "learn how to ride", riding the tide, going with the flow.',
    params: { speed: 1, size: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const X0 = 0.5, base = -0.62, top = 0.3, left = -A * 1.1;
      const surf = (x) => x <= X0 ? base + (top - base) * pow(clamp01((x - left) / (X0 - left)), 2.2) : max(base, top - (x - X0) * (x - X0) * 3);
      const sx = -0.15 + 0.17 * sin(lt * 0.45 * p.speed), sy = surf(sx);
      const slope = (surf(sx + 0.02) - surf(sx - 0.02)) / 0.04;
      const ph = lt * 1.6;
      const fig = riserParts({ arms: [[1.5 + 0.25 * sin(ph), 0.2], [1.6 + 0.25 * sin(ph + 1), -0.2]], legs: [[0.4, 0.6], [0.4, 0.6]], lean: -0.15 + 0.05 * sin(ph), c: 0.74, b: 0.8 });
      fig.push({ k: 'circ', x: 0, y: -0.02, rx: 0.32, ry: 0.035, c: 0.67, b: 1, fill: 0.6, wt: 0.5 }); // board
      const nf = floor(n * 0.16);
      drawParts(o, nf, r, place(fig, { x: sx, y: sy + 0.01, s: 0.5 * p.size, rot: Math.atan(slope) * 0.7 }));
      const cx = X0 - 0.26, cy = top - 0.03;
      for (let i = nf; i < n; i++) {
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        const v = r0[i];
        if (v < 0.5) { // the water body, brightest near the surface
          x = left + r1[i] * (A * 1.1 - left);
          const d = pow(r2[i], 1.6), sy0 = surf(x);
          y = sy0 - d * (sy0 + 1.05);
          const streak = 0.5 + 0.5 * sin(x * 8 - t * 1.4 * p.speed + d * 25 + 3 * sin(d * 6 + x));
          c = 0.42 + 0.12 * (1 - d) + 0.1 * streak; b = (0.14 + 0.45 * pow(1 - d, 4) + 0.18 * streak * (1 - d)) * (0.85 + 0.15 * intensity);
        } else if (v < 0.62) { // foam line along the face
          x = left + r1[i] * (X0 + 0.12 - left); y = surf(x) + (r2[i] - 0.5) * 0.02 + 0.006 * sin(x * 30 - t * 3);
          c = 0.95; b = 0.45 + 0.4 * r3[i];
        } else if (v < 0.8) { // the curling lip
          const u = r1[i], a = 0.1 + u * 3.8, R = 0.28 * (1 - u * 0.55), th = (r2[i] - 0.5) * 0.07 * (1 - u * 0.5);
          x = cx + (R + th) * cos(a) * 1.1; y = cy + (R + th) * sin(a);
          c = 0.5 + 0.45 * (1 - u); b = 0.4 + 0.6 * (1 - u) + (r3[i] > 0.85 ? 0.3 : 0);
        } else if (v < 0.88) { // spray off the lip
          const f = fract(r1[i] + lt * 0.6 * p.speed), a = 0.5 + 1.8 * r2[i];
          x = X0 + cos(a) * f * 0.45 - f * 0.15; y = top + 0.12 + sin(a) * f * 0.4 - f * f * 0.45;
          c = 0.95; b = 0.75 * (1 - f); s *= 0.8;
        } else { // sky sparkle
          x = (r1[i] * 2 - 1) * A * 1.05; y = 0.45 + r2[i] * 0.6;
          c = r3[i] < 0.5 ? 0.83 : 1; b = 0.05 + 0.3 * pow(0.5 + 0.5 * sin(t * (0.6 + r3[i]) + r4[i] * 50), 3);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  bounce: {
    describe: 'A figure tumbles down from the top, lands on a springy line, bounces back up in big slow arcs, then stands tall with arms raised while gold sparks rise. speed scales how fast it all happens (the whole fall-and-bounce takes about 3.5 s at speed 1). Falling, "bounce back", getting up again, resilience.',
    params: { speed: 1, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const L = lt * p.speed, G = -0.45, FALL = 0.7;
      const hs = [0.75, 0.32, 0.1];
      let y, rot = 0, up = 0, contact = -1, cT = FALL;
      if (L < FALL) { const u = L / FALL; y = 1.15 - u * u * (1.15 - G); rot = 2.4 * (1 - u); }
      else {
        y = G; let t0 = FALL, done = true;
        for (const h of hs) {
          const d = 1.5 * sqrt(h);
          if (L < t0 + d) { const u = (L - t0) / d; y = G + h * 4 * u * (1 - u); up = 1 - u; contact = t0; done = false; break; }
          t0 += d;
        }
        cT = done ? t0 : contact;
        if (done) up = 0;
      }
      const sinceHit = L - (contact > 0 ? contact : cT);
      const dip = 0.09 * Math.exp(-pow(max(0, sinceHit) * 7, 2)) * (L >= FALL ? 1 : 0);
      const standing = L > FALL + hs.reduce((a, h) => a + 1.5 * sqrt(h), 0);
      const ph = lt * 1.4;
      const raise = L < FALL ? 2.6 + 0.4 * sin(L * 14) : standing ? 2.5 + 0.12 * sin(ph) : 2.2 + 0.5 * up;
      const fig = riserParts({ arms: [[raise, 0.2], [raise + (L < FALL ? 0.6 * sin(L * 11) : 0), -0.2]], legs: [[0.25, 0.1 + 0.6 * dip / 0.09], [0.25, 0.1 + 0.6 * dip / 0.09]], c: 0.74, b: 0.8 });
      const nf = floor(n * 0.3);
      drawParts(o, nf, r, place(fig, { x: 0, y: y - dip, s: 0.6 * p.size, rot }));
      const parts = [
        { k: 'line', x1: -A * 1.1, y1: G, x2: -0.18, y2: G, w: 0.02, c: 0.5, b: 0.9, wt: 1 },
        { k: 'line', x1: -0.18, y1: G, x2: 0, y2: G - dip, w: 0.02, c: 0.6, b: 1, wt: 0.3 },
        { k: 'line', x1: 0, y1: G - dip, x2: 0.18, y2: G, w: 0.02, c: 0.6, b: 1, wt: 0.3 },
        { k: 'line', x1: 0.18, y1: G, x2: A * 1.1, y2: G, w: 0.02, c: 0.5, b: 0.9, wt: 1 },
      ];
      for (let j = 0; j < 3; j++) { // speed lines while falling
        const fb = L < FALL ? 0.8 : 0;
        parts.push({ k: 'line', x1: -0.12 + j * 0.12, y1: y + 0.65, x2: -0.12 + j * 0.12, y2: y + 0.95, w: 0.008, c: 0.5, b: fb, wt: 0.15 });
      }
      const ring = clamp01(sinceHit / 0.8);
      parts.push({ k: 'arc', x: 0, y: G, rx: 0.1 + 0.5 * ring, ry: 0.03 + 0.1 * ring, a0: 0, a1: TAU, w: 0.012, c: 0.83, b: L >= FALL ? 0.9 * (1 - ring) : 0, wt: 0.6 });
      const ng = floor(n * 0.14);
      drawParts(o, ng, r, parts, nf);
      const [r0, r1, r2, r3, r4] = r;
      const glow = standing ? 1 : 0.35;
      for (let i = nf + ng; i < n; i++) { // gold sparks rising
        const f = fract(r1[i] + lt * (0.08 + 0.08 * r2[i]));
        o.x[i] = (r3[i] * 2 - 1) * A * 1.05 + 0.04 * sin(lt + r0[i] * 30); o.y[i] = G - 0.4 + f * 1.9;
        o.c[i] = 0.67 + 0.33 * r2[i]; o.b[i] = (0.05 + 0.3 * pow(0.5 + 0.5 * sin(t * (0.7 + r4[i]) + r0[i] * 40), 2)) * sin(PI * f) * glow; o.s[i] = 0.5 + 0.6 * r4[i];
      }
    },
  },

  stairs: {
    describe: 'An endless glowing staircase climbing up to the right, steps turning from teal to gold as they rise, with a figure steadily climbing one step every `every` seconds toward a warm sun. Climbing, "aim higher", "climb higher", progress, every step, levelling up.',
    params: { every: 0.6, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, sw = 0.24 * S, sh = 0.15 * S;
      const s = lt / p.every, f = fract(s);
      const X0 = -0.15, Y0 = -0.25;
      const parts = [];
      for (let j = -9; j <= 9; j++) {
        const x = X0 + (j - f) * sw - sw * 0.5, y = Y0 + (j - f) * sh;
        const edge = clamp01(1.3 - abs(x) / A);
        const c = 0.45 + 0.4 * clamp01((j + 9) / 18);
        parts.push({ k: 'line', x1: x, y1: y, x2: x + sw, y2: y, w: 0.02, c, b: 1.05 * edge, wt: 0.5 }); // tread
        parts.push({ k: 'line', x1: x + sw, y1: y, x2: x + sw, y2: y + sh, w: 0.018, c, b: 0.8 * edge, wt: 0.3 }); // riser
        parts.push({ k: 'rect', x: x + sw / 2, y: y - 0.12, w: sw, h: 0.24, c: c - 0.25, b: 0.25 * edge, fill: 1, wt: 0.25 }); // body under the step
      }
      const nst = floor(n * 0.55);
      drawParts(o, nst, r, parts);
      const hop = 0.06 * sin(PI * f), ph = s * PI;
      const fig = riserParts({
        arms: [[0.5 + 0.4 * sin(ph), 0.4], [0.5 - 0.4 * sin(ph), 0.4]],
        legs: [[0.15 + 0.5 * max(0, sin(ph)), 0.7 * max(0, sin(ph))], [0.15 + 0.5 * max(0, -sin(ph)), 0.7 * max(0, -sin(ph))]],
        lean: 0.12, c: 0.74, b: 0.8,
      });
      const nf = floor(n * 0.25);
      drawParts(o, nf, r, place(fig, { x: X0, y: Y0 + hop + 0.01, s: 0.55 * S }), nst);
      sunrise(o, nst + nf, n - nst - nf, r, { lt: lt, A, x: 0.7 * min(A, 1.6), rise: 1.25 });
    },
  },

  empire: {
    describe: 'An empire rising: a city of towers grows up out of the ground one building after another over rise seconds, windows lighting up gold as they climb, the tallest one in the middle topped with a spire and a crown, with warm rays fanning out behind. "Build an empire", building something big, success, victory, finales.',
    params: { rise: 5, size: 1, crown: true },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, G = -0.62;
      const NB = 11, Bs = [];
      let tw = 0;
      for (let k = 0; k < NB; k++) {
        const u = (k + 0.5) / NB - 0.5, mid = 1 - abs(u) * 1.7;
        const w = (0.13 + 0.06 * hash(k + 7)) * S, h = (0.3 + 0.6 * mid * mid + 0.12 * hash(k + 3)) * S * (k === 5 ? 1.12 : 1);
        const order = abs(k - 5) / 5, st = p.rise * 0.55 * (1 - order * 0.15) * hash(k + 13) * 0.6 + p.rise * 0.35 * order;
        const g = smooth(st, st + p.rise * 0.45, lt);
        Bs.push({ x: u * min(A * 1.9, 2.6) * S, w, h, g, wt: w + h * 0.4 });
        tw += w + h * 0.4;
      }
      const cum = []; let acc = 0; for (const B of Bs) { acc += B.wt / tw; cum.push(acc); }
      const top = Bs[5], crownE = p.crown ? smooth(0.85, 1, top.g) : 0;
      const nRays = floor(n * 0.16), nCrown = p.crown ? floor(n * 0.06) : 0, nB = n - nRays - nCrown;
      for (let i = 0; i < nB; i++) {
        let k = 0; while (k < NB - 1 && cum[k] < r0[i]) k++;
        const B = Bs[k], H = B.h * B.g;
        let x, y, c, b, s = 0.55 + 0.6 * r4[i];
        const part = r1[i];
        if (part < 0.42) { // outline
          const per = 2 * H + B.w, d = r2[i] * per;
          if (d < H) { x = B.x - B.w / 2; y = G + d; } else if (d < H + B.w) { x = B.x - B.w / 2 + (d - H); y = G + H; } else { x = B.x + B.w / 2; y = G + (d - H - B.w); }
          x += (r3[i] - 0.5) * 0.008; c = 0.4 + 0.2 * (k % 3) / 2; b = B.g > 0.01 ? 0.9 : 0;
        } else if (part < 0.75) { // windows
          const cols = 3, rows = max(2, floor(B.h / 0.07));
          const ci = floor(r2[i] * cols), ri = floor(r3[i] * rows);
          const wy = (ri + 0.5) / rows;
          x = B.x - B.w / 2 + (ci + 0.5) / cols * B.w + (r4[i] - 0.5) * 0.02; y = G + wy * H;
          const lit = hash(k * 31 + ri * 7 + ci) < 0.75 ? smooth(wy, wy + 0.25, B.g) : 0.1;
          c = 0.83; b = 0.2 + 0.9 * lit;
        } else { // body
          x = B.x + (r2[i] - 0.5) * B.w; y = G + r3[i] * H; c = 0.2 + 0.1 * (k % 2); b = 0.2;
        }
        if (k === 5 && part > 0.94) { x = B.x + (r3[i] - 0.5) * 0.012; y = G + H + r2[i] * 0.14 * S * B.g; c = 0.9; b = B.g > 0.5 ? 1 : 0; } // spire
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
      // crown on the top tower
      const cY = G + top.h + 0.16 * S, crown = [
        { k: 'line', x1: -0.12, y1: 0, x2: 0.12, y2: 0, w: 0.03, c: 0.83 },
        { k: 'line', x1: -0.12, y1: 0, x2: -0.14, y2: 0.13, w: 0.02, c: 0.83 }, { k: 'line', x1: -0.14, y1: 0.13, x2: -0.06, y2: 0.05, w: 0.02, c: 0.83 },
        { k: 'line', x1: -0.06, y1: 0.05, x2: 0, y2: 0.16, w: 0.02, c: 0.83 }, { k: 'line', x1: 0, y1: 0.16, x2: 0.06, y2: 0.05, w: 0.02, c: 0.83 },
        { k: 'line', x1: 0.06, y1: 0.05, x2: 0.14, y2: 0.13, w: 0.02, c: 0.83 }, { k: 'line', x1: 0.14, y1: 0.13, x2: 0.12, y2: 0, w: 0.02, c: 0.83 },
        { k: 'circ', x: 0, y: 0.18, rx: 0.02, c: 1, fill: 0.6, wt: 0.05 }, { k: 'circ', x: -0.14, y: 0.15, rx: 0.015, c: 1, fill: 0.6, wt: 0.04 }, { k: 'circ', x: 0.14, y: 0.15, rx: 0.015, c: 1, fill: 0.6, wt: 0.04 },
      ];
      if (nCrown) {
        drawParts(o, nCrown, r, place(crown, { x: top.x, y: cY + 0.02 * sin(lt * 1.2), s: S * (0.4 + 0.6 * crownE) }), nB);
        for (let i = nB; i < nB + nCrown; i++) o.b[i] *= crownE * 1.15;
      }
      for (let i = nB + nCrown; i < n; i++) { // warm rays fanning out behind
        const k = floor(r1[i] * 16), a = PI * (k + 0.5) / 16 + 0.04 * sin(lt * 0.3 + k), u = r2[i];
        const R = (0.2 + 1.6 * u) * (0.6 + 0.4 * smooth(0, p.rise, lt));
        o.x[i] = top.x + cos(a) * R * 1.2 + (r3[i] - 0.5) * 0.03; o.y[i] = G + sin(a) * R;
        o.c[i] = 0.67 + 0.2 * (1 - u); o.b[i] = (0.08 + 0.18 * (1 - u)) * (0.85 + 0.15 * intensity) * (k % 2 ? 0.6 : 1); o.s[i] = 0.6 + 0.6 * r4[i];
      }
    },
  },
  // ---------- stage show scenes (first used by "Fake It Till You Make It") ----------
  // A cartoon showman in a sharp suit, a stage with curtains and a spotlight, an office
  // clipboard, a speech bubble, a rebooting brain, a crowd, steps, jazz hands and a trophy.
  // Shared drawings (performerParts, performerPose, stageFill, textFill...) are at the end of this file.
  // Colour spots for a 7-colour palette ordered: near black, navy, blue, hot pink, light pink, gold, cream.

  strut: {
    describe: 'A cartoon showman in a sharp suit and shades on a stage under a spotlight. move: "strut" (a swaggering walk), "nod" (stands and nods slowly, like he understands), "pose" (disco pose, one finger up), "spin" (a confident spin moveAt seconds in, ending in the pose) or "trip" (stumbles moveAt seconds in and turns it into the pose). prop: "clipboard" or "mic" in his hand. Confidence, strutting, walking in, the man, nodding, spinning, tripping, choreography.',
    params: { move: 'strut', moveAt: 1.5, speed: 1, prop: 'none', size: 1, x: 0 },
    fill(o, n, { t, lt, A, r, p }) {
      const q = performerPose(p.move, lt, p);
      const fx = p.x + q.x;
      const nF = floor(n * 0.58);
      drawParts(o, nF, r, place(performerParts(q, lt, p.prop), { x: fx, y: -0.58, s: 1.15 * p.size, rot: q.rot }));
      stageFill(o, nF, n - nF, r, { t, lt, A, floor: -0.58, beam: fx });
    },
  },

  clipboard: {
    describe: 'A big office clipboard with a page headed "PLAN:" that is completely blank, a pencil tapping on it and a small question mark floating up beside it. title sets the heading. A blank plan, paperwork, meetings, "I have no idea".',
    params: { title: 'PLAN:', size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, sway = 0.035 * sin(lt * 0.9);
      const tap = 0.03 * max(0, sin(lt * 4.2));
      const parts = [
        Rb(0, -0.55, 0.82, 1.08, K2, { fill: 0.55, b: 0.9 }),
        Rb(0, -0.48, 0.68, 0.9, K6, { fill: 0.25, b: 0.55 }),
        Rb(0, 0.46, 0.3, 0.1, K5, { fill: 0.6, b: 1.1 }),
        Ac(0, 0.53, 0.07, 0.05, 0, PI, 0.025, K5, { b: 1.1 }),
      ];
      for (let k = 0; k < 6; k++) parts.push(Ln(-0.27, 0.1 - k * 0.11, 0.27, 0.1 - k * 0.11, 0.006, K2, { b: 0.35, wt: 0.12 }));
      // pencil leaning on the page, tapping
      const px = 0.46, py = -0.25 + tap;
      parts.push(Ln(px, py, px + 0.26, py + 0.42, 0.06, K5, { b: 1 }), Tr(px - 0.026, py + 0.016, px + 0.026, py - 0.016, px - 0.02, py - 0.07, K6, { b: 0.9 }),
        Ln(px + 0.26, py + 0.42, px + 0.3, py + 0.48, 0.06, K3, { b: 1.2, wt: 0.06 }));
      const nP = floor(n * 0.6), nT = floor(n * 0.1), nQ = floor(n * 0.06);
      drawParts(o, nP, r, place(parts, { y: 0.02, s: 1.05 * S, rot: sway }));
      const c = cos(sway), s = sin(sway);
      textFill(o, nP, nT, r, p.title, { x: -0.03 * S - 0.38 * s * S, y: 0.38 * S * c - 0.02, size: 0.3 * S, maxW: 0.5 * S, c: K3 });
      const f = fract(lt * 0.28);
      textFill(o, nP + nT, nQ, r, '?', { x: 0.72 * S + 0.04 * sin(lt * 1.3), y: 0.15 + f * 0.5, size: 0.3 * S, maxW: 0.3, c: K5, b: sin(PI * f) });
      sparkles(o, nP + nT + nQ, n - nP - nT - nQ, r, { t, A });
      soften(o, nP + nT + nQ, n - nP - nT - nQ, 0.6);
    },
  },

  bubble: {
    describe: 'A big comic speech bubble with words in it (text, default "GREAT QUESTION!"; keep it under about 16 letters) coming from the grinning showman in shades, who nods along. thumb:true adds a thumbs up. Talking, answering, bluffing, "Great question!", "Sounds good", jargon.',
    params: { text: 'GREAT QUESTION!', thumb: false, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, W = min(0.98, A * 0.72) * S;
      const bx = 0.18 * S, by = 0.3 + 0.015 * sin(lt * 1.1);
      const hx = -0.62 * min(A, 1.6) * 0.85, hy = -0.42;
      const bub = [
        Ci(bx, by, W, 0.36 * S, K6, { fill: 0.15, b: 0.9 }),
        Tr(bx - W * 0.55, by - 0.22 * S, bx - W * 0.25, by - 0.3 * S, hx + 0.28, hy + 0.22, K6, { fill: 0.15, b: 0.9 }),
      ];
      const nod = 0.5 + 0.5 * sin(lt * 2.2);
      const head = place(performerHead({ nod, mouth: 'grin', shades: true }, lt), { x: hx, y: hy, s: 2.3 * S, rot: 0.08 * sin(lt * 1.1) });
      if (p.thumb) head.push(...place(thumbParts(), { x: hx + 0.48, y: hy - 0.1 + 0.02 * sin(lt * 2), s: 0.9 * S, rot: -0.1 }));
      const nB = floor(n * 0.2), nH = floor(n * 0.27), nT = floor(n * 0.33);
      drawParts(o, nB, r, bub);
      drawParts(o, nH, r, head, nB);
      textFill(o, nB + nH, nT, r, p.text, { x: bx, y: by, size: 0.4 * S, maxW: W * 1.6, c: K3 });
      stageFill(o, nB + nH + nT, n - nB - nH - nT, r, { t, lt, A, floor: -0.85, beam: hx, spot: 0.7 });
    },
  },

  brain: {
    describe: 'A cartoon brain wobbling and blinking with a spinner turning above it and a loading bar under it that fills over boot seconds, with the word "REBOOTING..." (text) below. Thinking, confusion, "my brain went beep... reboot", loading, figuring it out.',
    params: { text: 'REBOOTING...', boot: 6, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, wob = 0.04 * sin(lt * 1.6);
      const parts = [Ci(-0.2, 0, 0.24, 0.22, K4, { fill: 1, b: 0.5, wt: 0.25 }), Ci(0.2, 0, 0.24, 0.22, K4, { fill: 1, b: 0.5, wt: 0.25 }), Ln(0, 0.21, 0, -0.17, 0.014, K3, { b: 1 }),
        Ln(0.02, -0.2, 0.06, -0.34, 0.07, K4, { b: 0.8 })];
      for (const sd of [-1, 1]) for (let k = 0; k < 9; k++) { // bumpy outline: little bulges all round each half
        const a = -0.55 * PI + k * (1.1 * PI) / 8, cx = sd * (0.2 + 0.22 * cos(a)), cy = 0.2 * sin(a);
        parts.push(Ac(cx, cy, 0.075, 0.07, (sd > 0 ? a : PI - a) - 1.5, (sd > 0 ? a : PI - a) + 1.5, 0.018, K4, { b: 1.1, wt: 0.14 }));
      }
      const folds = [[-0.3, 0.1, 0.4], [-0.16, -0.08, 2.1], [-0.28, -0.12, 1.2], [-0.12, 0.13, 3.3], [0.3, 0.1, 2.6], [0.16, -0.08, 0.9], [0.28, -0.12, 4.1], [0.12, 0.13, 5.0]];
      for (const [x, y, a] of folds) parts.push(Ac(x, y, 0.07, 0.045, a, a + PI * 1.2, 0.014, K3, { b: 0.95, wt: 0.12 }));
      // two dizzy little eyes that blink slowly
      const bl = 0.25 + 0.75 * smooth(0.0, 0.25, abs(sin(lt * 0.9)));
      parts.push(Ci(-0.09, -0.04, 0.03, 0.035 * bl, K6, { fill: 0.15, b: 1.8, wt: 0.06 }), Ci(0.09, -0.04, 0.03, 0.035 * bl, K6, { fill: 0.15, b: 1.8, wt: 0.06 }));
      parts.push(Ac(0, -0.12, 0.05, 0.02, PI * 1.1, PI * 1.9, 0.012, K6, { b: 1.2, wt: 0.04 }));
      const nP = floor(n * 0.42), nS = floor(n * 0.1), nBar = floor(n * 0.16), nT = floor(n * 0.12);
      drawParts(o, nP, r, place(parts, { x: 0, y: 0.12, s: 1.35 * S, rot: wob }));
      // spinner above
      for (let i = nP; i < nP + nS; i++) {
        const k = floor(r1[i] * 10), a = PI / 2 - k * TAU / 10 - lt * 3.2, R = 0.03 * S;
        const fade = fract(-k / 10 + 1), th = r2[i] * TAU, rho = sqrt(r3[i]);
        o.x[i] = 0.14 * S * cos(a) + R * rho * cos(th); o.y[i] = 0.72 * S + 0.07 * S * sin(a) + R * rho * sin(th);
        o.c[i] = K5; o.b[i] = 0.2 + 0.9 * (1 - fade); o.s[i] = 0.6 + 0.6 * r4[i];
      }
      // loading bar: outline, then the fill growing from the left
      const prog = 0.04 + 0.96 * smooth(0, p.boot, lt), BW = 1.0 * S, BH = 0.08 * S, by = -0.47;
      for (let i = nP + nS; i < nP + nS + nBar; i++) {
        let x, y, b;
        if (r0[i] < 0.35) {
          const d = r1[i] * 2 * (BW + BH);
          if (d < BW) { x = -BW / 2 + d; y = by + BH / 2; } else if (d < BW + BH) { x = BW / 2; y = by + BH / 2 - (d - BW); }
          else if (d < 2 * BW + BH) { x = BW / 2 - (d - BW - BH); y = by - BH / 2; } else { x = -BW / 2; y = by - BH / 2 + (d - 2 * BW - BH); }
          b = 0.8; o.c[i] = K6;
        } else { x = -BW / 2 + 0.02 + r1[i] * (BW - 0.04) * prog; y = by + (r3[i] - 0.5) * (BH - 0.03); b = 0.55; o.c[i] = K3 + (K5 - K3) * (x + BW / 2) / BW; }
        o.x[i] = x; o.y[i] = y; o.b[i] = b; o.s[i] = 0.6 + 0.6 * r4[i];
      }
      textFill(o, nP + nS + nBar, nT, r, p.text, { x: 0, y: -0.68, size: 0.2 * S, maxW: 1.2 * S, c: K6, b: 0.6 + 0.3 * sin(lt * 1.5) });
      const i0 = nP + nS + nBar + nT;
      sparkles(o, i0, n - i0, r, { t, A }); soften(o, i0, n - i0, 0.6);
    },
  },

  suit: {
    describe: 'A sharp tailored suit jacket on a gold hanger, gently swinging, with a hot pink tie, gold buttons and pocket square, and sparkles twinkling round it. text puts a little label above it (like "I GOT THIS"). Suits, dressing up, looking the part, confidence, business.',
    params: { text: '', size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size;
      const parts = [
        Ac(0, 0.62, 0.05, 0.06, -0.3, PI, 0.02, K5, { b: 1.1, wt: 0.1 }), Ln(0, 0.56, -0.38, 0.4, 0.02, K5, { b: 1 }), Ln(0, 0.56, 0.38, 0.4, 0.02, K5, { b: 1 }),
        // body panels: shoulders down to the hem
        Tr(-0.36, 0.42, -0.02, 0.42, -0.02, -0.5, K2, { fill: 0.6 }), Tr(-0.36, 0.42, -0.02, -0.5, -0.32, -0.46, K2, { fill: 0.6 }),
        Tr(0.36, 0.42, 0.02, 0.42, 0.02, -0.5, K2, { fill: 0.6 }), Tr(0.36, 0.42, 0.02, -0.5, 0.32, -0.46, K2, { fill: 0.6 }),
        // sleeves
        Tr(-0.36, 0.42, -0.46, -0.4, -0.34, -0.4, K2, { fill: 0.5, b: 0.85 }), Tr(0.36, 0.42, 0.46, -0.4, 0.34, -0.4, K2, { fill: 0.5, b: 0.85 }),
        Ln(-0.46, -0.38, -0.34, -0.38, 0.02, K5, { b: 0.8, wt: 0.05 }), Ln(0.46, -0.38, 0.34, -0.38, 0.02, K5, { b: 0.8, wt: 0.05 }),
        // shirt, lapels, tie
        Tr(-0.12, 0.42, 0.12, 0.42, 0, 0.0, K6, { fill: 0.7, b: 0.7 }),
        Tr(-0.12, 0.42, -0.02, -0.02, -0.18, 0.18, K3, { fill: 0.4, b: 0.8 }), Tr(0.12, 0.42, 0.02, -0.02, 0.18, 0.18, K3, { fill: 0.4, b: 0.8 }),
        Tr(-0.035, 0.4, 0.035, 0.4, 0, 0.35, K3, { fill: 0.8, b: 1.3 }), Tr(-0.03, 0.35, 0.03, 0.35, 0, 0.02, K3, { fill: 0.7, b: 1.3 }),
        Ci(0, -0.1, 0.022, 0.022, K5, { fill: 0.8, b: 1.4, wt: 0.05 }), Ci(0, -0.24, 0.022, 0.022, K5, { fill: 0.8, b: 1.4, wt: 0.05 }),
        Tr(-0.3, 0.2, -0.2, 0.2, -0.25, 0.27, K5, { fill: 0.7, b: 1.2 }), Ln(-0.31, 0.2, -0.19, 0.2, 0.012, K5, { b: 0.9, wt: 0.04 }),
      ];
      const nP = floor(n * (p.text ? 0.6 : 0.68)), nT = p.text ? floor(n * 0.1) : 0, nS = floor(n * 0.08);
      drawParts(o, nP, r, place(parts, { x: 0, y: -0.06, s: 1.2 * S, rot: 0.05 * sin(lt * 0.8) }));
      if (nT) textFill(o, nP, nT, r, p.text, { x: 0, y: 0.86, size: 0.17 * S, maxW: 1.2, c: K5 });
      starBursts(o, nP + nT, nS, r, { lt, A, count: 7, c: K5 });
      const i0 = nP + nT + nS;
      stageFill(o, i0, n - i0, r, { t, lt, A, floor: -0.85, beam: 0, spot: 0.8 });
    },
  },

  stage: {
    describe: 'An empty stage under a big spotlight: red-pink curtains at the sides, a shining floor with a gold star on it, a microphone on a stand in the middle and two coloured beams sweeping slowly across. mic:false hides the microphone. Owning the stage, the show, performing, improv, intros, endings.',
    params: { mic: true, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const F = -0.58;
      const parts = [];
      if (p.mic) parts.push(Ln(0, F, 0, F + 0.72, 0.022, K6, { b: 0.7 }), Ci(0, F + 0.01, 0.16, 0.03, K6, { fill: 0.5, b: 0.6 }),
        Ln(0, F + 0.72, 0.05, F + 0.82, 0.04, K6, { b: 0.7 }), Ci(0.06, F + 0.86, 0.05, 0.06, K5, { fill: 0.6, b: 1.3, rot: -0.4 }));
      const pts = [];
      for (let k = 0; k < 5; k++) { const a = PI / 2 + k * TAU / 5; pts.push([0.28 * cos(a), F - 0.17 + 0.07 * sin(a)]); }
      [0, 2, 4, 1, 3].forEach((k, j, arr) => { const a = pts[k], b = pts[arr[(j + 1) % 5]]; parts.push(Ln(a[0], a[1], b[0], b[1], 0.012, K5, { b: 0.9, wt: 0.12 })); });
      const nP = p.mic ? floor(n * 0.14) : floor(n * 0.06), nB = floor(n * 0.2);
      drawParts(o, nP, r, place(parts, { s: p.size }));
      for (let i = nP; i < nP + nB; i++) { // two beams sweeping from the top corners
        const sd = r0[i] < 0.5 ? -1 : 1, a = -PI / 2 + sd * (0.45 + 0.3 * sin(lt * 0.35 + (sd > 0 ? 1.5 : 0)));
        const ox = sd * A * 0.95, oy = 1.05, u = r3[i], L = 2.4 * u, wdt = 0.03 + 0.22 * u;
        const ca = cos(a), sa = sin(a);
        o.x[i] = ox + ca * L - sa * (r1[i] - 0.5) * wdt; o.y[i] = oy + sa * L + ca * (r1[i] - 0.5) * wdt;
        o.c[i] = sd < 0 ? K3 : K5; o.b[i] = 0.12 * (1 - u * 0.6) * (o.y[i] > F ? 1 : 0.2); o.s[i] = 0.6 + 0.6 * r4[i];
      }
      stageFill(o, nP + nB, n - nP - nB, r, { t, lt, A, floor: F, beam: 0, spot: 1.2 });
    },
  },

  crowd: {
    describe: 'A cheering crowd seen from the stage: rows of heads and raised fists pumping slowly in the stage lights, with a shouted word above them (text, default "WE ARE!"; keep it short). Crowd, audience, call and response, "We are!", everybody together.',
    params: { text: 'WE ARE!', size: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const parts = [];
      const rows = [[13, -0.38, 0.55, K2, 0.6], [10, -0.6, 0.75, K2, 0.8], [7, -0.88, 1, K4, 0.75]];
      rows.forEach(([cnt, y, s, c, b], ri) => {
        for (let k = 0; k < cnt; k++) {
          const x = ((k + 0.5) / cnt - 0.5) * 2 * A * 1.0 + (ri % 2) * 0.05;
          const sway = 0.02 * sin(lt * 1.3 + k * 1.7 + ri);
          const hx = x + sway, hy = y + 0.12 * s;
          parts.push(Ci(hx, hy, 0.065 * s, 0.075 * s, c, { fill: 0.4, b }), Ac(x, y - 0.03 * s, 0.13 * s, 0.09 * s, 0.1, PI - 0.1, 0.03 * s, c, { b }));
          if ((k + ri) % 2 === 0 || ri === 2) { // a raised fist, pumping gently
            const sd = (k % 3 === 0) ? -1 : 1, pump = 0.5 + 0.5 * sin(lt * 2.4 * (0.9 + 0.1 * intensity) + k * 0.9 + ri * 2);
            const sx = x + sd * 0.09 * s, sy = y + 0.02 * s, ex = sx + sd * 0.04 * s, ey = sy + (0.15 + 0.06 * pump) * s, fx = ex - sd * 0.01 * s, fy = ey + (0.1 + 0.06 * pump) * s;
            parts.push(Ln(sx, sy, ex, ey, 0.035 * s, K4, { b: 0.9 * b }), Ln(ex, ey, fx, fy, 0.03 * s, K4, { b: 0.9 * b }), Ci(fx, fy + 0.02 * s, 0.035 * s, 0.035 * s, K4, { fill: 0.6, b: b * 1.1 }));
          }
        }
      });
      const nC = floor(n * 0.46), nT = floor(n * 0.3);
      drawParts(o, nC, r, parts);
      textFill(o, nC, nT, r, p.text, { x: 0, y: 0.48 + 0.02 * sin(lt * 1.2), size: 0.62 * p.size, maxW: A * 1.6, c: K5 });
      for (let i = nC + nT; i < n; i++) { // stage lights fanning over the crowd
        const k = floor(r0[i] * 5), a = -PI / 2 + (k - 2) * 0.32 + 0.18 * sin(lt * 0.5 + k * 1.3);
        const u = r3[i], L = 2.2 * u, wdt = 0.02 + 0.16 * u;
        o.x[i] = (k - 2) * 0.3 + cos(a) * L - sin(a) * (r1[i] - 0.5) * wdt; o.y[i] = 1.08 + sin(a) * L + cos(a) * (r1[i] - 0.5) * wdt;
        o.c[i] = k % 2 ? K3 : K5; o.b[i] = 0.1 * (1 - 0.7 * u); o.s[i] = 0.6 + 0.6 * r4[i];
      }
    },
  },

  steps: {
    describe: 'Three glowing stage steps numbered 1, 2 and 3, and the showman hopping up one step every `every` seconds, the first hop start seconds in (each step lights up as he lands). Step one, two, three, a plan, climbing, levelling up.',
    params: { every: 2.5, start: 0.4, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const F = -0.72, SW = 0.46, SH = 0.2, xs = [-0.46, 0, 0.46];
      const land = (k) => p.start + k * p.every + 0.55;
      const lit = (k) => smooth(land(k) - 0.15, land(k) + 0.3, lt);
      const parts = [];
      xs.forEach((x, k) => {
        const top = F + SH * (k + 1), h = top - F;
        parts.push(Rb(x, F, SW, h, K2, { fill: 0.35, b: 0.55 + 0.6 * lit(k) }), Ln(x - SW / 2, top, x + SW / 2, top, 0.015, K5, { b: 0.4 + 0.9 * lit(k), wt: 0.25 }));
      });
      // where the showman stands: floor at the left, then each step in turn, with a little hop between
      let fx = -0.86, fy = F, air = 0;
      for (let k = 0; k < 3; k++) {
        const t0 = p.start + k * p.every, e = smooth(t0, t0 + 0.55, lt);
        if (lt > t0) {
          const px = k === 0 ? -0.86 : xs[k - 1], py = k === 0 ? F : F + SH * k;
          fx = px + (xs[k] - px) * e; fy = py + (F + SH * (k + 1) - py) * e + 0.18 * sin(PI * e); air = sin(PI * e);
        }
      }
      const q = lerpPose(performerPose('pose', lt, {}), { ...POSE_STAND, arms: [[PI / 2 + 0.6, PI / 2 + 0.3], [PI / 2 - 0.6, PI / 2 - 0.3]], legs: [[-PI / 2 - 0.5, -PI / 2 + 0.3], [-PI / 2 + 0.5, -PI / 2 - 0.3]] }, air);
      const nS = floor(n * 0.2), nF = floor(n * 0.36), nN = floor(n * 0.06);
      drawParts(o, nS, r, parts);
      drawParts(o, nF, r, place(performerParts(q, lt, 'none'), { x: fx, y: fy, s: 0.6 * p.size }), nS);
      let i0 = nS + nF;
      xs.forEach((x, k) => { textFill(o, i0, nN, r, String(k + 1), { x, y: F + SH * (k + 1) / 2, size: 0.15, maxW: 0.3, c: lit(k) > 0.5 ? K5 : K6, b: 0.45 + 0.7 * lit(k) }); i0 += nN; });
      stageFill(o, i0, n - i0, r, { t, lt, A, floor: F, beam: fx, spot: 0.8 });
    },
  },

  jazzhands: {
    describe: 'Jazz hands! The grinning showman in shades with two big open hands spread wide beside his face, fingers shimmering, and sparkles bursting out around them. Jazz hands, showbiz, ta-da, "if all else fails".',
    params: { size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size;
      let parts = place(performerHead({ nod: 0.2 * sin(lt * 1.4), mouth: 'grin', shades: true }, lt), { x: 0, y: 0.05, s: 3.2 * S, rot: 0.06 * sin(lt * 1.2) });
      for (const sd of [-1, 1]) {
        const shim = 0.06 * sin(lt * 5 + (sd > 0 ? 1 : 0));
        parts = parts.concat(place(jazzHandParts(lt), { x: sd * 0.8 * S, y: 0.02 + 0.03 * sin(lt * 1.5), s: 1.35 * S, fx: sd, rot: -sd * 0.25 + shim }));
      }
      const nP = floor(n * 0.62), nS = floor(n * 0.14);
      drawParts(o, nP, r, parts);
      starBursts(o, nP, nS, r, { lt, A, count: 10, c: K5 });
      stageFill(o, nP + nS, n - nP - nS, r, { t, lt, A, floor: -0.85, beam: 0, spot: 0.9 });
    },
  },

  trophy: {
    describe: 'A shining gold trophy cup with a star on it rising up into a spotlight, a glint sweeping across it and pink and gold confetti falling all around. text puts a word on its base (like "WINNER"). Winning, success, champions, "actually winning", "how the greats were made".',
    params: { text: '', rise: 1.6, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, up = smooth(0, p.rise, lt);
      const cup = [
        Ac(0, 0.25, 0.3, 0.42, PI, TAU, 0.03, K5, { b: 1.2 }), Ci(0, 0.25, 0.3, 0.05, K5, { fill: 0.3, b: 1.1 }),
        Ci(0, 0.05, 0.27, 0.2, K5, { fill: 1, b: 0.45, wt: 0.4 }),
        Ac(-0.3, 0.12, 0.13, 0.1, PI * 0.5, PI * 1.5, 0.03, K5, { b: 1.1 }), Ac(0.3, 0.12, 0.13, 0.1, -PI * 0.5, PI * 0.5, 0.03, K5, { b: 1.1 }),
        Ln(0, -0.17, 0, -0.33, 0.06, K5, { b: 1 }), Rb(0, -0.42, 0.34, 0.09, K5, { b: 0.9 }), Rb(0, -0.6, 0.6, 0.2, K2, { b: 0.9 }),
      ];
      const pts = [];
      for (let k = 0; k < 5; k++) { const a = PI / 2 + k * TAU / 5; pts.push([0.09 * cos(a), 0.06 + 0.09 * sin(a)]); }
      [0, 2, 4, 1, 3].forEach((k, j, arr) => { const a = pts[k], b = pts[arr[(j + 1) % 5]]; cup.push(Ln(a[0], a[1], b[0], b[1], 0.018, K6, { b: 1.3, wt: 0.07 })); });
      const g = fract(lt * 0.3) * 1.4 - 0.7; // glint
      cup.push(Ln(g - 0.05, -0.1, g + 0.07, 0.22, 0.025, K6, { b: 1.5 * smooth(-0.7, -0.3, g) * (1 - smooth(0.3, 0.7, g)), wt: 0.06 }));
      const nP = floor(n * 0.46), nT = p.text ? floor(n * 0.07) : 0, nC = floor(n * 0.2);
      const cy = -0.25 + 0.3 * up;
      drawParts(o, nP, r, place(cup, { y: cy, s: 1.15 * S, rot: 0.03 * sin(lt * 0.8) }));
      if (nT) textFill(o, nP, nT, r, p.text, { x: 0, y: cy - 0.6 * 1.15 * S, size: 0.13 * S, maxW: 0.6 * S, c: K6 });
      for (let i = nP + nT; i < nP + nT + nC; i++) { // confetti
        const f = fract(r3[i] + lt * (0.1 + 0.08 * r2[i]));
        const k = floor(r0[i] * 120), cx = (hash(k + 1) * 2 - 1) * A * 1.05 + 0.06 * sin(lt * (1 + hash(k)) + k);
        const spin = lt * (2 + 3 * hash(k + 7)) + k, L = 0.02 * cos(spin);
        o.x[i] = cx + (r1[i] - 0.5) * 2 * L; o.y[i] = 1.1 - f * 2.25 + (r1[i] - 0.5) * 0.012;
        o.c[i] = [K3, K5, K6, K4][k % 4]; o.b[i] = 0.75 * smooth(0, 0.3, up) * (0.5 + 0.5 * abs(cos(spin))); o.s[i] = 0.7 + 0.5 * r4[i];
      }
      const i0 = nP + nT + nC;
      stageFill(o, i0, n - i0, r, { t, lt, A, floor: -0.85, beam: 0, spot: 1.1 });
    },
  },
  // ---------- party scenes (first used by "Being Bonus Is Freaking Awesome") ----------
  // Shared helpers: confetti, twinkles, starParts and wordsFill live after SCENES.

  fireworks: {
    describe: 'Fireworks over a night sky: rockets streak up from the bottom and burst into big round showers of sparks that drift down and fade, several at once in turn, with a faint crowd glow along the bottom. bursts sets how many are in the air, period the seconds each one takes. Fireworks, celebration, "the crowd\'s gone wild", big moments.',
    params: { bursts: 5, period: 3.4, size: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const nB = floor(n * 0.9), N = max(1, floor(p.bursts));
      const cols = [K2, K3, K4, K5];
      for (let i = 0; i < nB; i++) {
        const k = floor(r0[i] * N);
        const cyc = lt / p.period + k / N + 0.35;
        const m = floor(cyc), f = cyc - m;
        const h1 = hash(k * 17.3 + m * 3.7), h2 = hash(k * 5.1 + m * 11.9), h3 = hash(k * 2.3 + m * 7.7);
        const bx = (((k + 0.5) / N) * 2 - 1) * min(A, 1.4) * 0.8 + (h1 - 0.5) * 0.35, by = 0.1 + 0.5 * h2;
        const col = cols[floor(h3 * 4)];
        const R = (0.42 + 0.2 * h2) * p.size;
        let x, y, b, c = col, s = 0.6 + 0.7 * r4[i];
        if (f < 0.2) { // the rocket climbing, with a short fading trail
          const u = smooth(0, 0.2, f), tail = r1[i] * 0.22;
          x = bx + 0.02 * sin(f * 40 + k); y = -1.05 + (by + 1.05) * u - tail;
          b = (1 - r1[i]) * 0.9 * (r2[i] < 0.5 ? 1 : 0.4); c = K5;
        } else { // the burst: sparks flying out, slowing, falling and fading
          const u = (f - 0.2) / 0.8;
          const th = floor(r1[i] * 48) / 48 * TAU + (r1[i] * 48 % 1) * 0.02, tl = r2[i] < 0.75 ? r3[i] : 0, sp = r2[i] < 0.75 ? 1 - 0.35 * tl * (1 - 0.6 * u) : sqrt(r3[i]) * 0.7;
          const d = R * sp * (1 - Math.exp(-5 * u));
          x = bx + d * cos(th); y = by + d * sin(th) * 0.95 - 0.22 * u * u;
          b = (1 - 0.7 * tl) * (0.2 + 1.1 * pow(1 - u, 1.6)) * (0.6 + 0.4 * sin(lt * 9 * (0.5 + r4[i]) + r3[i] * 30) * u) * smooth(1, 0.82, u);
          c = r2[i] < 0.12 ? K6 : col + 0.08 * (r4[i] - 0.5);
          if (u < 0.08) b *= 1.3;
        }
        o.x[i] = x; o.y[i] = y; o.b[i] = b * (0.85 + 0.15 * intensity); o.c[i] = c; o.s[i] = s;
      }
      for (let i = nB; i < n; i++) { // crowd glow along the bottom
        o.x[i] = (r1[i] * 2 - 1) * A * 1.05; o.y[i] = -1 + pow(r2[i], 2) * 0.22 + 0.015 * sin(t * 2 + r1[i] * 40);
        o.c[i] = r3[i] < 0.5 ? K1 : K3; o.b[i] = 0.12 + 0.25 * (1 - r2[i]); o.s[i] = 0.6 + 0.6 * r4[i];
      }
    },
  },

  cherry: {
    describe: 'An ice cream sundae in a tall glass: three scoops, a swirl of whipped cream, sprinkles, and a shiny cherry that drops onto the very top dropAt seconds in and settles with a little bounce, with twinkles around. "The cherry on top", treats, extra sweetness.',
    params: { size: 1, dropAt: 0.9 },
    fill(o, n, { lt, A, r, p }) {
      const land = 0.56, e = smooth(p.dropAt, p.dropAt + 0.75, lt);
      const bounce = 0.05 * sin(PI * smooth(p.dropAt + 0.75, p.dropAt + 1.25, lt));
      const cy = land + 0.85 * (1 - e * e) + bounce;
      const parts = [
        Tr(-0.44, -0.04, 0.44, -0.04, 0, -0.44, K2, { b: 0.6, fill: 0.35 }), // glass bowl
        Ln(0, -0.44, 0, -0.68, 0.04, K2, { b: 0.7 }), Ci(0, -0.7, 0.2, 0.04, K2, { b: 0.8, fill: 0.2 }),
        Ln(-0.3, -0.12, -0.18, -0.3, 0.02, K6, { b: 0.7, wt: 0.12 }), // glint on the glass
        Ci(-0.2, 0.06, 0.18, 0.16, K3, { fill: 0.6 }), Ci(0.2, 0.06, 0.18, 0.16, K2 + 0.05, { fill: 0.6, b: 1.2 }),
        Ci(0, 0.22, 0.19, 0.17, K5, { fill: 0.6, b: 0.8 }),
        Ci(0, 0.38, 0.15, 0.07, K6, { b: 0.8 }), Ci(0, 0.45, 0.1, 0.055, K6, { b: 0.8 }), Ci(0, 0.5, 0.05, 0.04, K6, { b: 0.8 }),
      ];
      for (let k = 0; k < 9; k++) { // sprinkles
        const sx = (hash(k * 3.3) - 0.5) * 0.6, sy = 0.03 + hash(k * 7.1) * 0.3, a = hash(k * 1.9) * PI;
        parts.push(Ln(sx, sy, sx + 0.04 * cos(a), sy + 0.04 * sin(a), 0.018, k % 2 ? K4 : K6, { b: 1.2, wt: 0.05 }));
      }
      parts.push(Ci(0, cy, 0.075, 0.07, K3, { fill: 0.7, b: 1.5, wt: 0.5 }), Ci(-0.025, cy + 0.025, 0.018, 0.015, K6, { fill: 0.9, b: 1.4, wt: 0.05 }));
      parts.push(Ac(0.09, cy + 0.06, 0.09, 0.12, PI * 0.55, PI * 1.0, 0.016, K2 + 0.1, { b: 1, wt: 0.12 }));
      const nS = floor(n * 0.84);
      drawParts(o, nS, r, place(parts, { y: 0.02, s: 1.15 * p.size, rot: 0.02 * sin(lt * 1.2) }));
      twinkles(o, nS, n - nS, r, { lt, A, count: 14, avoid: 0.6, c: K5 });
    },
  },

  cake: {
    describe: 'A two-tier party cake on a plate with candles flickering on top, and white icing pouring over the edges in slow drips that grow longer over drip seconds. Cake, icing, "here\'s the icing", birthdays, treats.',
    params: { size: 1, drip: 3.5, candles: 3 },
    fill(o, n, { lt, A, r, p }) {
      const g = smooth(0, p.drip, lt);
      const parts = [
        Ci(0, -0.6, 0.72, 0.07, K2, { b: 0.8, fill: 0.15 }), // plate
        Rb(0, -0.58, 1.0, 0.36, K3, { b: 0.7 }), Rb(0, -0.22, 0.66, 0.3, K2, { b: 0.85 }),
        Ln(-0.5, -0.4, 0.5, -0.4, 0.03, K4, { b: 0.9, wt: 0.25 }), // a gold ribbon
        Ln(-0.51, -0.22, 0.51, -0.22, 0.05, K6, { b: 0.8, wt: 0.3 }), Ln(-0.34, 0.08, 0.34, 0.08, 0.05, K6, { b: 0.8, wt: 0.25 }),
      ];
      const drips = (y, w, cnt, seed) => {
        for (let k = 0; k < cnt; k++) {
          const x = -w / 2 + (k + 0.5) * (w / cnt) + (hash(seed + k) - 0.5) * 0.04;
          const L = (0.05 + 0.14 * hash(seed + k * 3.1)) * (0.15 + 0.85 * smooth(hash(seed + k) * 0.4, 1, g));
          parts.push(Ln(x, y, x, y - L, 0.035, K6, { b: 0.85, wt: 0.06 }), Ci(x, y - L, 0.024, 0.024, K6, { b: 0.9, fill: 0.6, wt: 0.04 }));
        }
      };
      drips(-0.22, 0.96, 9, 3); drips(0.08, 0.62, 6, 41);
      const C = max(1, min(5, floor(p.candles)));
      for (let k = 0; k < C; k++) {
        const x = C === 1 ? 0 : (k / (C - 1) - 0.5) * 0.4;
        const fl = 1 + 0.12 * sin(lt * 7 + k * 2) + 0.06 * sin(lt * 11.3 + k);
        parts.push(Rb(x, 0.1, 0.035, 0.16, k % 2 ? K4 : K6, { b: 0.8, wt: 0.12 }));
        parts.push(Ci(x + 0.008 * sin(lt * 5 + k), 0.31, 0.024, 0.045 * fl, K5, { b: 1.5, fill: 0.7, wt: 0.1 }));
      }
      const nC = floor(n * 0.82);
      drawParts(o, nC, r, place(parts, { y: 0.12, s: 1.15 * p.size }));
      confetti(o, nC, n - nC, r, { lt, A, speed: 0.8, bright: 0.8 });
    },
  },

  crown: {
    describe: 'A royal gold crown with five points, a pearl on each tip and coloured jewels along its band, surrounded by twinkling four-pointed sparkles. lift:true raises it up slowly from low on the screen starting liftAt seconds in. Crown, king, queen, royalty, sparkle, "own that crown".',
    params: { size: 1, lift: false, liftAt: 0.4 },
    fill(o, n, { lt, A, r, p }) {
      const up = p.lift ? smooth(p.liftAt, p.liftAt + 2.5, lt) : 1;
      const parts = [Rb(0, -0.3, 0.92, 0.2, K4, { b: 0.85 }), Ln(-0.46, -0.1, 0.46, -0.1, 0.03, K5, { wt: 0.2 })];
      for (let k = 0; k < 5; k++) {
        const x = -0.46 + k * 0.23, h = k === 2 ? 0.48 : k % 2 ? 0.3 : 0.38;
        const xl = max(-0.46, x - 0.12), xr = min(0.46, x + 0.12);
        parts.push(Tr(xl, -0.1, xr, -0.1, x, -0.1 + h, K4, { b: 0.9 }));
        parts.push(Ci(x, -0.1 + h + 0.04, 0.045, 0.045, K6, { b: 1.2, fill: 0.6, wt: 0.12 }));
      }
      for (let k = 0; k < 5; k++) {
        const x = -0.36 + k * 0.18;
        parts.push(Ci(x, -0.2, k % 2 ? 0.035 : 0.045, 0.05, k % 2 ? K2 : K3, { b: 1.5, fill: 0.7, wt: 0.12 }));
      }
      const nC = floor(n * 0.68);
      drawParts(o, nC, r, place(parts, { y: -0.4 + 0.45 * up + 0.02 * sin(lt * 1.3), s: 1.25 * p.size, rot: 0.04 * sin(lt * 0.8) * (0.4 + 0.6 * up) }));
      twinkles(o, nC, n - nC, r, { lt, A, count: 18, avoid: 0.62 });
    },
  },

  bonusround: {
    describe: 'A video-game "BONUS ROUND" screen: the words in big pixels inside a frame of chasing marquee lights, with a row of gold coins spinning and bobbing underneath and stars twinkling. text changes the words. Bonus round, games, levelling up, extra lives.',
    params: { size: 1, text: 'BONUS ROUND', coins: 5 },
    fill(o, n, { lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const W = min(1.5, A * 0.92) * p.size, H = 0.62 * p.size;
      const nT = floor(n * 0.38), nM = floor(n * 0.22), nC = floor(n * 0.28);
      wordsFill(o, 0, nT, r, { lt, A: W * 0.9, list: [p.text], every: 1, size: 0.8 * p.size, cy: 0.12 });
      const bulbs = 34, per = 2 * (2 * W + 2 * H);
      for (let i = nT; i < nT + nM; i++) { // marquee lights chasing around the frame
        const k = floor(r1[i] * bulbs);
        let d = (k + 0.5) / bulbs * per, x, y;
        if (d < 2 * W) { x = -W + d; y = H; } else if ((d -= 2 * W) < 2 * H) { x = W; y = H - d; }
        else if ((d -= 2 * H) < 2 * W) { x = W - d; y = -H; } else { d -= 2 * W; x = -W; y = -H + d; }
        const th = r2[i] * TAU, rho = sqrt(r3[i]) * 0.028;
        const on = pow(0.5 + 0.5 * sin(k * 0.9 - lt * 3.2), 3);
        o.x[i] = x + rho * cos(th); o.y[i] = 0.1 + y * 0.72 + rho * sin(th);
        o.c[i] = k % 2 ? K3 : K2 + 0.1; o.b[i] = 0.3 + 1.0 * on; o.s[i] = 0.7 + 0.6 * r4[i];
      }
      const N = max(1, floor(p.coins)), parts = [];
      for (let k = 0; k < N; k++) {
        const x = N === 1 ? 0 : (k / (N - 1) - 0.5) * min(1.2, W * 1.4), y = -0.52 + 0.04 * sin(lt * 2 + k * 0.9);
        const sq = 0.15 + 0.85 * abs(cos(lt * 1.6 + k * 0.7));
        parts.push(Ci(x, y, 0.075 * sq, 0.075, K4, { fill: 0.5, b: 1.1, wt: 0.4 }), Ci(x, y, 0.045 * sq, 0.045, K5, { fill: 0.1, b: 0.9, wt: 0.15 }));
      }
      drawParts(o, nC, r, parts, nT + nM);
      twinkles(o, nT + nM + nC, n - nT - nM - nC, r, { lt, A, count: 12, avoid: 0.9 });
    },
  },

  replay: {
    describe: 'A big glowing replay loop: a circular arrow going round and round (blue to magenta to gold) with a white play button in the middle and soft echo rings spreading out. Replay, "play again", encore, repeat, coming back around.',
    params: { size: 1, spin: 0.7 },
    fill(o, n, { lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const R = 0.48, a0 = 0.35, rot = lt * p.spin;
      const parts = [
        Ac(0, 0, R, R, a0, a0 + 1.8, 0.09, K2 + 0.05, { wt: 1 }), Ac(0, 0, R, R, a0 + 1.8, a0 + 3.8, 0.09, K3, { wt: 1 }),
        Ac(0, 0, R, R, a0 + 3.8, TAU - 0.15, 0.09, K4, { wt: 1 }),
        Tr(R * cos(TAU - 0.15) - 0.15, R * sin(TAU - 0.15), R * cos(TAU - 0.15) + 0.15, R * sin(TAU - 0.15), R + 0.0, 0.16, K5, { b: 1.4, fill: 0.6, wt: 0.5 }),
      ];
      const nA = floor(n * 0.55), nP = floor(n * 0.17);
      drawParts(o, nA, r, place(parts, { s: p.size, rot }));
      drawParts(o, nP, r, place([Tr(-0.09, 0.14, -0.09, -0.14, 0.16, 0, K6, { b: 1.1, fill: 0.55 })], { s: p.size * (1 + 0.04 * sin(lt * 1.4)) }), nA);
      for (let i = nA + nP; i < n; i++) { // echo rings
        const j = floor(r1[i] * 3), f = fract(lt * 0.28 + j / 3), d = (R + 0.1 + f * 0.9) * p.size, th = r2[i] * TAU;
        o.x[i] = d * cos(th); o.y[i] = d * sin(th); o.c[i] = [K2, K3, K4][j]; o.b[i] = 0.55 * (1 - f) * smooth(0, 0.1, f); o.s[i] = 0.6 + 0.6 * r4[i];
      }
    },
  },

  victorylap: {
    describe: 'A victory lap: a little runner with both arms up jogging round an oval running track seen from above at an angle, leaving a glowing trail, with a waving checkered flag at the finish line and confetti falling. Victory lap, winning, running, "climb again".',
    params: { size: 1, speed: 0.55 },
    fill(o, n, { lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, cy = -0.3, RX = 0.95 * min(1, A / 1.1) * S, RY = 0.34 * S;
      const nTr = floor(n * 0.3), nTl = floor(n * 0.1), nR = floor(n * 0.3), nF = floor(n * 0.12);
      for (let i = 0; i < nTr; i++) { // the track: three lane rings
        const j = floor(r1[i] * 3), k = 0.78 + j * 0.11, th = r2[i] * TAU;
        o.x[i] = RX * k * cos(th) + (r3[i] - 0.5) * 0.01; o.y[i] = cy + RY * k * sin(th);
        o.c[i] = j === 1 ? K2 : K1 + 0.12; o.b[i] = j === 1 ? 0.35 : 0.6; o.s[i] = 0.6 + 0.6 * r4[i];
      }
      const a = -PI / 2 + lt * p.speed;
      for (let i = nTr; i < nTr + nTl; i++) { // glowing trail behind the runner
        const u = r1[i], th = a - u * 1.6;
        o.x[i] = RX * 0.89 * cos(th) + (r3[i] - 0.5) * 0.02; o.y[i] = cy + RY * 0.89 * sin(th) + 0.02 + (r2[i] - 0.5) * 0.02;
        o.c[i] = K3 + 0.3 * (1 - u); o.b[i] = 1.1 * pow(1 - u, 1.5); o.s[i] = 0.7 + 0.8 * r4[i];
      }
      const px = RX * 0.89 * cos(a), py = cy + RY * 0.89 * sin(a), ds = (1.05 - 0.3 * sin(a)) * S;
      const sw = sin(lt * 8);
      const runner = [
        Ci(0, 0.36, 0.06, 0.06, K5, { fill: 0.5 }), Ln(0, 0.3, 0, 0.12, 0.05, K4),
        Ln(0, 0.27, -0.13, 0.42 + 0.02 * sw, 0.035, K4), Ln(0, 0.27, 0.13, 0.42 - 0.02 * sw, 0.035, K4),
        Ln(0, 0.12, -0.06 * sw, 0.0, 0.04, K3), Ln(0, 0.12, 0.06 * sw, 0.0, 0.04, K3),
      ];
      drawParts(o, nR, r, place(runner, { x: px, y: py + 0.02 * abs(sw), s: 1.5 * ds }), nTr + nTl);
      const flag = [Ln(0, 0, 0, 0.62, 0.02, K6, { b: 0.8, wt: 0.2 })];
      for (let k = 0; k < 4; k++) for (let m = 0; m < 3; m++) {
        const x = 0.02 + k * 0.07, y = 0.6 - m * 0.07, wv = 0.02 * sin(lt * 3 - k * 0.9);
        if ((k + m) % 2 === 0) flag.push({ k: 'rect', x: x + 0.035, y: y - 0.035 + wv, w: 0.07, h: 0.07, c: K6, fill: 0.7, b: 1, wt: 0.1 });
        else flag.push({ k: 'rect', x: x + 0.035, y: y - 0.035 + wv, w: 0.07, h: 0.07, c: K3, fill: 0.7, b: 0.5, wt: 0.06 });
      }
      drawParts(o, nF, r, place(flag, { x: 0.04 * S, y: cy - RY * 0.89 - 0.02, s: 1.1 * S }), nTr + nTl + nR);
      confetti(o, nTr + nTl + nR + nF, n - nTr - nTl - nR - nF, r, { lt, A });
    },
  },

  burst: {
    describe: 'A huge shouted phrase in big pixels at the centre of an explosion: spinning rays and streams of sparks flying out in all directions behind the words. text:"YES!" or words:["YOU\'RE","THE","BONUS!"] with every to step through them. For the biggest shouted moment of a song, like a drop.',
    params: { text: '', words: null, every: 0.8, size: 1.5, speed: 1 },
    fill(o, n, { lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const list = p.words && p.words.length ? p.words : [p.text || ' '];
      const nT = floor(n * 0.5);
      wordsFill(o, 0, nT, r, { lt, A, list, every: p.every, size: p.size, pop: 1 });
      const sp = p.speed * (0.75 + 0.25 * intensity);
      for (let i = nT; i < n; i++) {
        let x, y, c, b, s = 0.6 + 0.8 * r4[i];
        if (r0[i] < 0.45) { // rays
          const k = floor(r1[i] * 16), dir = k % 2 ? 1 : -0.6, q = r2[i];
          const ang = (k / 16) * TAU + lt * 0.4 * sp * dir + (r3[i] - 0.5) * 0.1 * (1 - 0.6 * q), d = 0.25 + q * 1.6;
          x = d * cos(ang); y = d * sin(ang); c = k % 2 ? K3 : K2 + 0.05; b = 0.15 + 0.45 * (1 - q);
        } else { // sparks flying out in spirals
          const f = fract(r1[i] + lt * 0.3 * sp), d = 0.15 + pow(f, 1.3) * 2.0, ang = r2[i] * TAU + d * 0.8;
          x = d * cos(ang); y = d * sin(ang); c = r3[i] < 0.5 ? K4 : K3; b = 1.0 * sin(PI * f); s *= 0.7 + 0.8 * f;
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  // ---------- storybook theatre scenes (first used by "Change Is Constant") ----------
  // They share a candlelit stage frame (theatreFill) and the drawings below SCENES
  // (tavernParts, figureParts, pigeonParts, armchairParts). Best with a warm palette ordered:
  // near black, deep velvet, curtain red, warm red, amber, gold, candle cream.

  theatre: {
    describe: 'A storybook theatre stage in candlelight: red velvet curtains at the sides, a gold-fringed valance, candle footlights and a cosy tavern set behind (beams, a bar with barrels and bottles, two hanging lanterns swinging gently, warm dust in the air). curtain: "open" (default), "reveal" (starts closed and opens over time seconds: "gather round", beginnings) or "close" (closes over time seconds: "the curtain falls", endings). tavern:false leaves an empty stage.',
    params: { curtain: 'open', time: 4, tavern: true },
    fill(o, n, { t, lt, A, r, p }) {
      const k = smooth(0, p.time, lt);
      const shut = p.curtain === 'reveal' ? 1 - k : p.curtain === 'close' ? k : 0;
      const nS = floor(n * (p.tavern ? 0.5 : 0.75));
      theatreFill(o, 0, nS, r, { t, A, shut, glow: 1.15 });
      const nT = p.tavern ? floor(n * 0.4) : 0;
      if (nT) { drawParts(o, nT, r, tavernParts(lt), nS); soften(o, nS, nT, 0.75 * (1 - 0.85 * shut)); }
      motes(o, nS + nT, n - nS - nT, r, { t, A, dim: 1 - 0.7 * shut });
    },
  },

  checklist: {
    describe: 'A clipboard with a neat to-do list on a candlelit stage: ticks appear in the boxes one by one (every seconds), beside a gold pocket watch whose hands turn from the time from to the time to (in hours: 9.25 is 9:15) over turn seconds, starting turnAt seconds in. "I had a list", plans, schedules, "at 9:15", deadlines, being organised.',
    params: { every: 1.1, from: 9.25, to: 10, turn: 6, turnAt: 0, items: 5, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, N = max(1, min(7, floor(p.items)));
      const parts = [
        Rb(0, -0.62, 0.62, 1.2, 0.45, { fill: 0.35, b: 0.7 }), // board
        Rb(0, -0.56, 0.54, 1.06, 1, { fill: 0.55, b: 0.45 }), // paper
        Rb(0, 0.52, 0.22, 0.09, 0.83, { fill: 0.6 }), Ac(0, 0.61, 0.06, 0.05, 0, PI, 0.02, 0.83), // clip
      ];
      for (let j = 0; j < N; j++) {
        const y = 0.3 - j * (0.88 / N);
        parts.push(Rb(-0.19, y - 0.04, 0.08, 0.08, 0.5, { fill: 0.2, wt: 0.08 }));
        parts.push(Ln(-0.11, y, 0.08 + 0.1 * hash(j + 2), y, 0.016, 0.5, { b: 0.7, wt: 0.1 }));
        const a = smooth(j * p.every + 0.3, j * p.every + 0.55, lt), b2 = smooth(j * p.every + 0.5, j * p.every + 0.85, lt);
        const ax = -0.215, ay = y + 0.005, mx = -0.19, my = y - 0.03, ex = -0.13, ey = y + 0.07;
        parts.push(Ln(ax, ay, ax + (mx - ax) * a, ay + (my - ay) * a, 0.022, 0.66, { b: 1.4 * a, wt: 0.06 }));
        parts.push(Ln(mx, my, mx + (ex - mx) * b2, my + (ey - my) * b2, 0.022, 0.66, { b: 1.4 * b2, wt: 0.08 }));
      }
      const h = p.from + (p.to - p.from) * smooth(p.turnAt, p.turnAt + p.turn, lt);
      const am = PI / 2 - fract(h) * TAU, ah = PI / 2 - ((h % 12) / 12) * TAU;
      const clock = [
        Ci(0, 0, 0.36, 0.36, 0.83, { fill: 0.12, b: 1.1 }), Ci(0, 0, 0.32, 0.32, 1, { fill: 0.5, b: 0.25 }),
        Ci(0, 0.42, 0.05, 0.05, 0.83, { fill: 0.1, wt: 0.15 }), Rb(0, 0.355, 0.06, 0.04, 0.83, { wt: 0.08 }),
        Ln(0, 0, 0.17 * cos(ah), 0.17 * sin(ah), 0.04, 1, { b: 1.2, fill: 1, wt: 0.2 }),
        Ln(0, 0, 0.27 * cos(am), 0.27 * sin(am), 0.025, 1, { b: 1.2, wt: 0.2 }),
        Ci(0, 0, 0.025, 0.025, 0.83, { fill: 0.8, wt: 0.03 }),
      ];
      for (let k = 0; k < 12; k++) { const a = k * TAU / 12, L = k % 3 ? 0.03 : 0.055; clock.push(Ln(0.29 * cos(a), 0.29 * sin(a), (0.29 - L) * cos(a), (0.29 - L) * sin(a), 0.015, 0.5, { b: 1.2, wt: 0.03 })); }
      const nS = floor(n * 0.3), nL = floor(n * 0.42);
      theatreFill(o, 0, nS, r, { t, A });
      drawParts(o, nL, r, place(parts, { x: -0.42 * S, y: 0.1, s: S, rot: 0.04 + 0.015 * sin(lt * 0.8) }), nS);
      drawParts(o, n - nS - nL, r, place(clock, { x: 0.45 * S, y: 0.08 + 0.02 * sin(lt * 1.1), s: S * 1.05, rot: 0.05 * sin(lt * 0.9) }), nS + nL);
    },
  },

  pigeon: {
    describe: 'A plump cartoon pigeon struts onto the candlelit stage, pecks at a piece of bread, then snatches it grabAt seconds in and flaps away with it up into the air. "A pigeon stole my bread", birds, mischief, plans going wrong.',
    params: { grabAt: 2.6, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, F = -0.86, g = lt - p.grabAt;
      let px, py, flap = 0, peck = 0, rot = 0, sc = 0.95 * S;
      if (g < 0) {
        const w = smooth(0, 1.3, lt);
        px = 0.95 - 0.7 * w; py = F + 0.25 * sc + 0.025 * abs(sin(lt * 7)) * (1 - smooth(1.1, 1.4, lt));
        peck = lt > 1.3 ? pow(max(0, sin((lt - 1.3) * 5.5)), 2) : 0;
      } else {
        const f = smooth(0, 3.2, g);
        px = 0.25 - 0.95 * f + 0.05 * sin(g * 1.3); py = F + 0.25 * sc + 1.15 * smooth(0.1, 3.6, g) + 0.03 * sin(g * 2.2);
        flap = sin(g * 9) * (1 - 0.4 * smooth(2.5, 5, g)); rot = -0.25 * smooth(0, 0.6, g) * (1 - 0.6 * smooth(2.4, 4, g)); sc *= 1 - 0.2 * f;
      }
      const bird = place(pigeonParts({ flap, peck, bread: g >= 0 }, lt), { x: px, y: py, s: sc, fx: -1, rot });
      const parts = bird.concat(g < 0 ? place(breadParts(), { x: -0.1, y: F + 0.05, s: S }) : []);
      const nS = floor(n * 0.35);
      theatreFill(o, 0, nS, r, { t, A });
      drawParts(o, floor(n * 0.5), r, parts, nS);
      crumbs(o, nS + floor(n * 0.5), n - nS - floor(n * 0.5), r, { lt, g, x: -0.1, y: F + 0.05 });
    },
  },

  flip: {
    describe: 'A tidy little room in a picture-box frame (a table with a vase, a framed picture, a lamp and a neat stack of pages) that tips over and turns upside down flipAt seconds in, over flipTime seconds, while loose pages flutter out. turns: 0.5 ends upside down, 1 spins all the way round. "My world went upside down", "flip the script", chaos.',
    params: { flipAt: 1, flipTime: 2.5, turns: 0.5, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, k = smooth(p.flipAt, p.flipAt + p.flipTime, lt);
      const pre = smooth(p.flipAt - 0.6, p.flipAt, lt) * (1 - k);
      const ang = p.turns * TAU * k + 0.08 * pre * sin(lt * 9);
      const room = [
        Rb(0, -0.5, 1.3, 1.0, 0.33, { fill: 0.06, b: 1.1, wt: 0.8 }), // frame
        Ln(-0.65, -0.32, 0.65, -0.32, 0.015, 0.5, { b: 0.7 }), // floor line
        Rb(0, -0.32, 0.5, 0.03, 0.66, { fill: 0.4 }), Rb(0, -0.12, 0.6, 0.04, 0.66, { fill: 0.5 }), // table
        Ln(-0.24, -0.32, -0.24, -0.12, 0.025, 0.6), Ln(0.24, -0.32, 0.24, -0.12, 0.025, 0.6),
        Ci(-0.1, -0.02, 0.06, 0.08, 0.5, { fill: 0.5 }), Ln(-0.1, 0.06, -0.1, 0.16, 0.01, 0.6), Ci(-0.1, 0.19, 0.035, 0.035, 0.83, { fill: 0.6 }), Ci(-0.13, 0.15, 0.03, 0.03, 1, { fill: 0.6, b: 0.8 }), // vase and flowers
        Rb(0.15, -0.08, 0.18, 0.02, 1, { fill: 0.7, b: 0.6 }), Rb(0.15, -0.06, 0.18, 0.02, 1, { fill: 0.7, b: 0.6 }), Rb(0.15, -0.04, 0.18, 0.02, 1, { fill: 0.7, b: 0.6 }), // stack of pages
        Rb(0, 0.12, 0.34, 0.24, 0.83, { fill: 0.1 }), Ci(-0.04, 0.22, 0.04, 0.04, 0.83, { b: 0.8 }), Tr(-0.15, 0.14, -0.04, 0.28, 0.06, 0.14, 0.66, { b: 0.7 }), Tr(0.0, 0.14, 0.08, 0.22, 0.15, 0.14, 0.5, { b: 0.7 }), // framed picture
        Ln(0.48, -0.32, 0.48, 0.05, 0.015, 0.6), Tr(0.4, 0.05, 0.48, 0.17, 0.56, 0.05, 0.83, { b: 0.9 }), Ci(0.48, 0.03, 0.05, 0.05, 1, { fill: 0.5, b: 0.5 }), // lamp
        Ln(-0.5, -0.32, -0.5, 0.0, 0.02, 0.45), Rb(-0.5, 0.0, 0.14, 0.06, 0.45), Ln(-0.56, -0.32, -0.56, -0.15, 0.02, 0.45), Rb(-0.53, -0.17, 0.1, 0.03, 0.45), // chair
      ];
      const parts = place(room, { x: 0, y: 0.08, s: 1.15 * S, rot: ang });
      const fly = smooth(p.flipAt + 0.3, p.flipAt + 1.5, lt);
      for (let j = 0; j < 7; j++) { // loose pages fluttering out
        const a = j * 0.9 + 0.3 + 0.2 * lt, d = 0.9 * fly * (0.6 + 0.4 * hash(j + 1));
        const x = 0.15 * S + d * 1.3 * cos(a + 0.4 * sin(lt * 0.7 + j)), y = 0.0 + d * 0.65 * sin(a) + 0.05 * sin(lt * 1.6 + j);
        parts.push(Rb(x, y - 0.035, 0.07, 0.09, 1, { fill: 0.6, b: 0.75 * fly + 0.01, rot: lt * (0.8 + 0.3 * j) + j, wt: 0.05 }));
      }
      const nS = floor(n * 0.32);
      theatreFill(o, 0, nS, r, { t, A });
      drawParts(o, n - nS, r, parts, nS);
    },
  },

  boats: {
    describe: 'Folded paper boats bobbing along between rows of painted theatre waves that roll from side to side, drifting slowly away to the right, under a paper moon hung on a string. "Plans are paper boats", floating, drifting away, going with the flow.',
    params: { count: 3, drift: 1, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, NR = 5, NB = max(1, min(4, floor(p.count)));
      const rowY = (j) => -0.78 + j * 0.15, wave = (j, x) => 0.035 * sin(x * (5 - 0.4 * j) + (j % 2 ? 1 : -1) * lt * (1.1 - 0.1 * j) + j * 1.7);
      const nW = floor(n * 0.42);
      for (let i = 0; i < nW; i++) { // painted wave rows, front row brightest
        const j = floor(r1[i] * NR), x = (r2[i] * 2 - 1) * A * 1.05, crest = r3[i] < 0.45;
        const y0 = rowY(j) + wave(j, x);
        o.x[i] = x; o.y[i] = crest ? y0 + (r4[i] - 0.5) * 0.012 : y0 - r3[i] * 0.11;
        o.c[i] = crest ? 0.66 + 0.15 * (1 - j / NR) : 0.33 + 0.12 * r4[i];
        o.b[i] = (crest ? 0.7 : 0.18) * (1 - 0.12 * j); o.s[i] = 0.55 + 0.6 * r0[i];
      }
      const parts = [];
      for (let k = 0; k < NB; k++) {
        const j = NB === 1 ? 1 : k % 3, x = (-0.8 + 1.6 * (NB === 1 ? 0.5 : k / (NB - 1))) * min(A, 1.4) + 0.06 * lt * p.drift * (1 + 0.3 * k);
        const xx = ((x + 1.6) % 3.2 + 3.2) % 3.2 - 1.6, y = rowY(j) + wave(j, xx) + 0.035;
        const slope = (wave(j, xx + 0.01) - wave(j, xx - 0.01)) / 0.02, s = 0.55 * S * (1 - 0.08 * j);
        parts.push(...place([
          Tr(-0.3, 0.1, 0.3, 0.1, 0.18, -0.05, 1, { fill: 0.7, b: 0.75 }), Tr(-0.3, 0.1, 0.18, -0.05, -0.18, -0.05, 1, { fill: 0.7, b: 0.75 }),
          Tr(-0.16, 0.1, 0, 0.36, 0.16, 0.1, 0.95, { fill: 0.6, b: 0.85 }), Ln(0, 0.1, 0, 0.36, 0.008, 0.66, { b: 0.7, wt: 0.03 }),
        ], { x: xx, y, s, rot: Math.atan(slope) * 0.8 }));
      }
      const mx = 0.62 * min(A, 1.5), my = 0.58 + 0.02 * sin(lt * 0.7);
      parts.push(Ln(mx + 0.02, 1.1, mx + 0.02, my + 0.16, 0.006, 0.83, { b: 0.5, wt: 0.06 }));
      parts.push(Ac(mx, my, 0.16, 0.16, PI * 0.35, PI * 1.65, 0.05, 1, { b: 1, fill: 1 }), Ac(mx + 0.07, my, 0.12, 0.13, PI * 0.45, PI * 1.55, 0.012, 0.83, { b: 0.7 }));
      const nB = floor(n * 0.3);
      drawParts(o, nB, r, parts, nW);
      theatreFill(o, nW + nB, n - nW - nB, r, { t, A, noFloor: true });
    },
  },

  fly: {
    describe: 'A little figure with feathered wings for arms learning to fly: a wobbly hop off a ledge, a flutter, then rising higher in a gentle swoop past paper clouds hung on strings, on the candlelit stage. rise is the seconds the climb takes. "Learn to fly", "what if I fall", courage, rising, freedom.',
    params: { rise: 6, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, e = smooth(0.6, p.rise, lt);
      const x = -0.75 + 1.25 * smooth(0.3, p.rise + 1, lt) + 0.04 * sin(lt * 0.9), y = -0.32 - 0.16 * sin(PI * smooth(0.3, 1.6, lt)) + 0.75 * e + 0.04 * sin(lt * 1.4);
      const flap = sin(lt * (4.2 - 1.5 * e)) * (0.6 - 0.25 * e);
      const parts = place(flyerParts(flap, lt), { x, y, s: 0.7 * S, rot: -0.12 + 0.18 * e + 0.05 * sin(lt * 1.1) });
      parts.push(Rb(-1.15, -0.86, 0.55, 0.42, 0.45, { fill: 0.4, b: 0.6 }), Ln(-1.42, -0.44, -0.88, -0.44, 0.02, 0.66, { b: 0.8 }));
      for (let k = 0; k < 3; k++) { // paper clouds on strings
        const cx = ((0.7 - k * 0.7 - 0.05 * lt + 3) % 2.4) - 1.2, cy = 0.45 + 0.12 * (k % 2) + 0.015 * sin(lt * 0.8 + k);
        parts.push(Ln(cx, 1.1, cx, cy + 0.08, 0.005, 0.83, { b: 0.4, wt: 0.05 }));
        for (const [dx, dy, rr] of [[-0.1, 0, 0.08], [0, 0.04, 0.1], [0.1, 0, 0.075]]) parts.push(Ci(cx + dx, cy + dy, rr, rr * 0.85, 1, { fill: 0.5, b: 0.55, wt: 0.12 }));
      }
      const nS = floor(n * 0.3);
      theatreFill(o, 0, nS, r, { t, A });
      drawParts(o, n - nS, r, parts, nS);
    },
  },

  teacup: {
    describe: 'A china teacup on its saucer with a spoon and a gold rim, steam curling slowly up out of it in smooth S-shapes, on the candlelit stage. Tea, "same old", comfort, routine, predictability.',
    params: { size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size * 1.15, Y = -0.25;
      const cup = [
        Ci(0, -0.34, 0.55, 0.09, 1, { fill: 0.5, b: 0.6 }), Ac(0, -0.34, 0.55, 0.09, PI, TAU, 0.02, 0.83),
        Ci(0, 0.02, 0.36, 0.36, 1, { half: true, rot: PI, fill: 0.45, b: 0.7 }), Ci(0, 0.02, 0.36, 0.07, 0.83, { fill: 0.02, b: 1.1 }),
        Ci(0, 0.02, 0.32, 0.05, 0.45, { fill: 0.9, b: 0.75 }), Ac(0, -0.12, 0.33, 0.1, PI * 1.08, PI * 1.92, 0.02, 0.5, { b: 0.9 }),
        Ac(0.38, -0.12, 0.11, 0.1, -PI / 2, PI / 2, 0.035, 1, { b: 0.85 }), Rb(0, -0.32, 0.22, 0.04, 1, { fill: 0.5, b: 0.6 }),
        Ln(-0.12, 0.0, -0.36, 0.26, 0.025, 0.83, { b: 0.9 }), Ci(-0.38, 0.28, 0.035, 0.05, 0.83, { fill: 0.5, rot: -0.7 }),
      ];
      const nS = floor(n * 0.28), nC = floor(n * 0.5);
      theatreFill(o, 0, nS, r, { t, A });
      drawParts(o, nC, r, place(cup, { x: 0, y: Y, s: S, rot: 0.02 * sin(lt * 0.7) }), nS);
      for (let i = nS + nC; i < n; i++) { // three curls of steam
        const k = floor(r1[i] * 3), f = fract(r2[i] + lt * 0.12 + k * 0.33), yy = Y + 0.06 * S + f * 0.95;
        o.x[i] = (k - 1) * 0.12 * S + 0.07 * sin(f * 9 - lt * 0.9 + k * 2) * (0.4 + f) + (r3[i] - 0.5) * 0.02;
        o.y[i] = yy; o.c[i] = 1; o.b[i] = 0.35 * sin(PI * f) * (0.6 + 0.4 * r4[i]); o.s[i] = 0.6 + 0.8 * r0[i];
      }
    },
  },

  armchair: {
    describe: 'A big cosy wingback armchair in red velvet with gold studs, on a round rug on the candlelit stage. wobble (0..1) makes it wobble ominously on a loose leg ("your chair might break one day"); cushion:true drops a plump tasselled cushion onto the seat dropAt seconds in; slide (-1..1) slides it across the stage to a new spot ("rearrange"); text shows a short shout above it, like "MY CHAIR?!". Chairs, comfort, home, "same old chair".',
    params: { size: 1, wobble: 0, cushion: false, dropAt: 0.8, slide: 0, text: '' },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const hasText = !!p.text, S = p.size * (hasText ? 0.8 : 1);
      const k = smooth(0, 3, lt), sx = 0.55 * p.slide * k;
      const tilt = p.wobble * (0.05 * sin(lt * 3.1) + 0.02 * sin(lt * 7.3)) + 0.06 * p.slide * sin(PI * k);
      const cy = hasText ? -0.36 : -0.12;
      let parts = place(armchairParts(), { x: sx, y: cy, s: S, rot: tilt });
      if (p.cushion) {
        const d = smooth(p.dropAt, p.dropAt + 0.8, lt), bounce = 0.04 * sin(PI * smooth(p.dropAt + 0.8, p.dropAt + 1.4, lt));
        const cyy = -0.06 + (1 - d) * 1.6 + bounce;
        parts = parts.concat(place([
          Ci(0, cyy, 0.24, 0.1, 0.83, { fill: 0.6, b: 0.85 }), Ac(0, cyy, 0.18, 0.06, PI * 1.1, PI * 1.9, 0.012, 1, { b: 0.8 }),
          Ln(-0.24, cyy, -0.29, cyy - 0.05, 0.015, 1, { wt: 0.03 }), Ln(0.24, cyy, 0.29, cyy - 0.05, 0.015, 1, { wt: 0.03 }),
        ], { x: sx, y: cy, s: S, rot: tilt * 0.5 + 0.2 * (1 - d) }));
      }
      parts.push(Ci(sx * 0.6, -0.84, 0.75 * min(A, 1.3), 0.07, 0.66, { fill: 0.75, b: 0.4 }));
      const nS = floor(n * 0.26), nT = hasText ? floor(n * 0.24) : 0;
      theatreFill(o, 0, nS, r, { t, A });
      drawParts(o, n - nS - nT, r, parts, nS);
      if (nT) {
        const T = sampleText(p.text), fit = min(0.5, (min(A, 1.5) * 0.9) / max(0.01, T.half)) * (0.85 + 0.15 * smooth(0, 0.5, lt));
        for (let i = n - nT; i < n; i++) {
          const j = floor(r1[i] * T.count);
          o.x[i] = T.pts[j * 2] * fit + 0.01 * sin(lt * 5 + j); o.y[i] = 0.58 + T.pts[j * 2 + 1] * fit;
          o.c[i] = 0.9 + 0.1 * r4[i]; o.b[i] = 1.05; o.s[i] = 0.55 + 0.7 * r3[i];
        }
      }
    },
  },

  seasons: {
    describe: 'A tree on a little hill on the candlelit stage turning through the seasons, one every period seconds: pale spring blossom, a full golden summer crown, red autumn leaves drifting down, then bare branches in falling snow, and round again. start (0..3) picks the first season (0 spring). "Seasons turn", time passing, change, growing.',
    params: { period: 3, start: 0, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, u = (p.start + lt / p.period) % 4, G = -0.62;
      const tree = [Ci(0, G - 0.25, 0.9 * min(A, 1.4), 0.3, 0.5, { half: true, fill: 0.5, b: 0.45 }), Ln(0, G, 0, G + 0.62, 0.09, 0.4)];
      for (const [a, L, y0] of [[0.6, 0.38, 0.4], [-0.7, 0.36, 0.45], [0.2, 0.3, 0.6], [-0.25, 0.28, 0.58], [1.1, 0.22, 0.3], [-1.2, 0.22, 0.32]]) {
        const bx = 0, by = G + y0;
        tree.push(Ln(bx, by, bx + L * sin(a), by + L * cos(a), 0.035, 0.4));
      }
      const nS = floor(n * 0.22), nT = floor(n * 0.2);
      theatreFill(o, 0, nS, r, { t, A });
      drawParts(o, nT, r, place(tree, { s: S }), nS);
      const leaf = u < 1 ? smooth(0, 0.6, u) : u < 2 ? 1 : u < 3 ? 1 : 0; // leaves on the tree (before falling)
      const fallP = u >= 2 && u < 3 ? smooth(0, 1, u - 2) : u >= 3 ? 1 : 0;
      const winter = u >= 3 ? sin(PI * (u - 3)) : 0;
      const cr = u < 1 ? 1 - 0.08 * u : u < 2 ? 0.92 - 0.22 * smooth(1, 1.4, u) : u < 3 ? 0.7 - 0.28 * smooth(2, 2.3, u) : 0.42;
      for (let i = nS + nT; i < n; i++) {
        const cl = floor(r1[i] * 7), ca = cl * 0.9 + 0.3, cd = cl === 0 ? 0 : 0.3;
        const a = fract(r1[i] * 7) * TAU, d = sqrt(r2[i]) * (0.2 + 0.04 * (cl % 3));
        const hx = (cd * 1.2 * cos(ca) + d * cos(a)) * S, hy = G + (0.98 + cd * 0.75 * sin(ca) + d * 0.9 * sin(a)) * S;
        if (r0[i] < 0.8) { // leaves / blossom
          const fp = clamp01((fallP - r3[i] * 0.6) / 0.4), ff = fp * fp;
          const gx = hx + 0.25 * sin(fp * 7 + r4[i] * 9) * fp, gy = hy + (G - 0.02 - hy) * ff;
          o.x[i] = gx; o.y[i] = gy; o.c[i] = cr + 0.08 * (r4[i] - 0.5);
          o.b[i] = (u < 1 ? leaf : u < 3 ? 0.75 : 0.75 * (1 - smooth(3, 3.7, u))) * (0.55 + 0.4 * r4[i]) * (fp > 0.98 ? 0.6 : 1);
        } else { // snow in winter
          const f = fract(r3[i] + lt * 0.12);
          o.x[i] = (r2[i] * 2 - 1) * A * 0.85 + 0.03 * sin(lt + r4[i] * 20); o.y[i] = 1 - f * 1.75;
          o.c[i] = 1; o.b[i] = 0.55 * winter;
        }
        o.s[i] = 0.6 + 0.7 * r4[i];
      }
    },
  },

  oldmap: {
    describe: 'An old treasure map on parchment with an island coastline, a compass rose and a dotted route that draws itself across to a red X; every period seconds the route fades and a quill draws a new one a different way. "Redraw the map", plans, "every twist is a clue", new directions.',
    params: { period: 4, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const S = p.size, cyc = floor(lt / p.period), ph = fract(lt / p.period);
      const parts = [
        Rb(0, -0.62, 1.7, 1.24, 0.83, { fill: 0.55, b: 0.35 }),
        Ac(-0.85, -0.62, 0.05, 0.05, -PI / 2, PI / 2, 0.03, 0.66, { b: 0.7, rot: PI }), Ac(0.85, 0.62, 0.05, 0.05, -PI / 2, PI / 2, 0.03, 0.66, { b: 0.7 }),
        Ci(-0.35, -0.05, 0.32, 0.22, 0.5, { fill: 0.08, b: 0.9, rot: 0.3 }), Ci(-0.12, 0.12, 0.2, 0.14, 0.5, { fill: 0.08, b: 0.9 }),
        Ci(0.45, 0.25, 0.18, 0.12, 0.5, { fill: 0.08, b: 0.9, rot: -0.4 }), Ci(0.3, -0.35, 0.12, 0.09, 0.5, { fill: 0.08, b: 0.9 }),
        Ln(-0.6, 0.28, -0.55, 0.36, 0.015, 0.45), Ln(-0.55, 0.36, -0.5, 0.28, 0.015, 0.45), Ln(-0.48, 0.3, -0.43, 0.38, 0.015, 0.45), Ln(-0.43, 0.38, -0.38, 0.3, 0.015, 0.45), // mountains
        Ci(0.65, -0.38, 0.13, 0.13, 0.66, { fill: 0.05 }), Ln(0.65, -0.56, 0.65, -0.2, 0.012, 0.66), Ln(0.47, -0.38, 0.83, -0.38, 0.012, 0.66), Tr(0.62, -0.38, 0.65, -0.18, 0.68, -0.38, 0.83, { b: 1.1 }), // compass
      ];
      const sx = -0.65, sy = -0.4, ex = 0.42, ey = 0.32;
      const bx = (hash(cyc + 1) - 0.5) * 1.4, by = (hash(cyc + 7) - 0.5) * 1.1;
      const draw = smooth(0.05, 0.62, ph), fade = 1 - smooth(0.82, 0.98, ph), N = 26;
      const pt = (u) => [(1 - u) * (1 - u) * sx + 2 * u * (1 - u) * bx + u * u * ex, (1 - u) * (1 - u) * sy + 2 * u * (1 - u) * by + u * u * ey];
      for (let j = 0; j < N; j++) {
        const u0 = j / N, u1 = u0 + 0.55 / N, [x1, y1] = pt(u0), [x2, y2] = pt(u1);
        parts.push(Ln(x1, y1, x2, y2, 0.022, 0.45, { b: 1.3 * fade * smooth(u0, u0 + 0.04, draw), wt: 0.03 }));
      }
      parts.push(Ln(ex - 0.06, ey - 0.06, ex + 0.06, ey + 0.06, 0.03, 0.4, { b: 1.4 * fade * smooth(0.95, 1, draw), wt: 0.05 }), Ln(ex - 0.06, ey + 0.06, ex + 0.06, ey - 0.06, 0.03, 0.4, { b: 1.4 * fade * smooth(0.95, 1, draw), wt: 0.05 }));
      const [qx, qy] = pt(min(draw, 1));
      parts.push(...place([Ln(0, 0, 0.3, 0.42, 0.012, 1, { b: 0.9 }), Ci(0.2, 0.3, 0.06, 0.16, 1, { fill: 0.5, b: 0.6, rot: -0.62 })], { x: qx, y: qy + 0.01, s: 0.9, rot: 0.1 * sin(lt * 6) }));
      const nS = floor(n * 0.24);
      theatreFill(o, 0, nS, r, { t, A });
      drawParts(o, n - nS, r, place(parts, { y: 0.02, s: 1.05 * S, rot: -0.03 }), nS);
    },
  },

  crashdoor: {
    describe: 'A heavy arched wooden door in a stone frame that bursts open crashAt seconds in, swinging wide on its hinges, with warm golden light pouring out across the floor and dust and splinters flying. "Crash the door", new beginnings, bursting in, big entrances.',
    params: { crashAt: 0.8, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, g = lt - p.crashAt, op = smooth(0, 0.5, g);
      const ang = 1.3 * op + 0.12 * sin(max(0, g) * 6) * Math.exp(-max(0, g) * 2.5) * (g > 0.5 ? 1 : 0);
      const rattle = g < 0 ? 0.008 * smooth(-0.7, 0, g) * sin(lt * 14) : 0;
      const W = 0.62, H = 1.1, Fl = -0.75, hx = -W / 2;
      const frame = [Ln(-W / 2 - 0.06, Fl, -W / 2 - 0.06, Fl + H, 0.08, 0.5, { b: 0.8 }), Ln(W / 2 + 0.06, Fl, W / 2 + 0.06, Fl + H, 0.08, 0.5, { b: 0.8 }), Ac(0, Fl + H, W / 2 + 0.06, 0.3, 0, PI, 0.08, 0.5, { b: 0.8 })];
      const panel = [];
      for (let k = 0; k < 5; k++) { const x = -W / 2 + (k + 0.5) * W / 5, top = Fl + H + 0.24 * sqrt(max(0, 1 - pow(x / (W / 2), 2))); panel.push(Ln(x, Fl, x, top, W / 5 * 0.85, 0.42, { b: 0.55, wt: 0.25 })); }
      panel.push(Ln(-W / 2, Fl + 0.25, W / 2, Fl + 0.25, 0.04, 0.17, { b: 1.4 }), Ln(-W / 2, Fl + 0.85, W / 2, Fl + 0.85, 0.04, 0.17, { b: 1.4 }), Ci(W / 2 - 0.1, Fl + 0.55, 0.045, 0.045, 0.83, { fill: 0.05, b: 1.2, wt: 0.05 }));
      const cs = cos(ang), sk = sin(ang);
      const swing = (x, y) => [hx + (x - hx) * cs + rattle, y + (y - (Fl + H / 2)) * 0.18 * sk * (x - hx) / W];
      const pan = panel.map((q) => {
        const c = { ...q };
        if (q.k === 'line') { [c.x1, c.y1] = swing(q.x1, q.y1); [c.x2, c.y2] = swing(q.x2, q.y2); c.w = q.w * (0.3 + 0.7 * abs(cs)); }
        else { [c.x, c.y] = swing(q.x, q.y); c.rx = q.rx * (0.3 + 0.7 * abs(cs)); }
        return c;
      });
      const nS = floor(n * 0.24), nD = floor(n * 0.4), nL = floor(n * 0.28);
      theatreFill(o, 0, nS, r, { t, A });
      drawParts(o, nD, r, place(frame.concat(pan), { s: S }), nS);
      for (let i = nS + nD; i < nS + nD + nL; i++) { // light in the doorway and spilling across the floor
        let x, y, b;
        if (r0[i] < 0.45) { x = (r1[i] - 0.5) * W; y = Fl + r2[i] * (H + 0.2 * sqrt(max(0, 1 - pow(x / (W / 2), 2)))); b = 0.5 * op * (0.6 + 0.4 * r3[i]); }
        else if (r0[i] < 0.75) { const u = r2[i]; x = (r1[i] - 0.5) * (W + u * 1.6); y = Fl - u * 0.3; b = 0.4 * op * (1 - u); }
        else { const a = r1[i] * TAU, d = 1 + 0.5 * pow(r2[i], 1.5); x = d * (W / 2 + 0.1) * cos(a); y = Fl + H * 0.55 + d * (H * 0.62) * sin(a); if (y < Fl) y = Fl + (Fl - y) * 0.1; b = 0.18 * op * (1.5 - d) * (0.8 + 0.2 * sin(t * 1.3 + r1[i] * 20)); }
        o.x[i] = x * S; o.y[i] = y * S; o.c[i] = 0.85 + 0.15 * r4[i]; o.b[i] = b; o.s[i] = 0.6 + 0.8 * r3[i];
      }
      for (let i = nS + nD + nL; i < n; i++) { // dust and splinters
        const a = r1[i] * TAU, sp = 0.2 + 1.1 * pow(r2[i], 2), gg = max(0, g);
        const d = sp * (1 - Math.exp(-gg * 2));
        o.x[i] = (W * 0.3 + cos(a) * d * 1.2) * S; o.y[i] = (Fl + H * (0.2 + 0.6 * r3[i]) + sin(a) * d * 0.5 - 0.15 * gg * gg) * S;
        o.c[i] = r3[i] < 0.5 ? 0.66 : 0.9; o.b[i] = g > 0 ? 0.7 * Math.exp(-gg * 1.4) * (0.4 + 0.6 * r4[i]) : 0; o.s[i] = 0.6 + 0.8 * r4[i];
      }
    },
  },

  cheers: {
    describe: 'Raised tankards and glasses (count 2 to 5) swing up from below, meet in the middle and clink, with foam sloshing and a little burst of gold sparkles at each clink (every period seconds, smoothly), in front of warm tavern candle lights. "Raise a glass", toasts, cheers, ensemble choruses, celebrations.',
    params: { count: 3, period: 3.2, size: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, N = max(2, min(5, floor(p.count)));
      const cl = pow(0.5 - 0.5 * cos(TAU * lt / p.period), 1.5), CX = 0, CY = 0.3;
      const parts = [];
      for (let k = 0; k < N; k++) {
        const u = N === 1 ? 0 : k / (N - 1) - 0.5, bx = u * 2.2 * min(A, 1.4), by = -1.15;
        const tx = CX + u * (0.95 - 0.62 * cl) * min(A, 1.3), ty = CY - 0.25 * abs(u) * (1 - cl) + 0.06 * cl;
        const ang = Math.atan2(tx - bx, ty - by);
        parts.push(Ln(bx, by, tx - 0.1 * sin(ang), ty - 0.25, 0.13, 0.33 + 0.1 * (k % 2), { b: 0.5 }));
        const glass = k % 2 === 0
          ? [Rb(0, -0.2, 0.24, 0.32, 0.75, { fill: 0.55, b: 0.6 }), Ac(0.15, -0.04, 0.08, 0.09, -PI / 2, PI / 2, 0.03, 0.66, { b: 0.8 }), Ci(0, 0.13, 0.14, 0.05, 1, { fill: 0.7, b: 0.9 }), Ci(-0.08, 0.15, 0.05, 0.04, 1, { fill: 0.7, b: 0.8 }), Ci(0.07, 0.16 + 0.03 * cl, 0.045, 0.035, 1, { fill: 0.7, b: 0.8 }), Ln(-0.12, -0.12, 0.12, -0.12, 0.012, 0.83, { b: 0.8 })]
          : [Ac(0, 0.08, 0.13, 0.2, PI, TAU, 0.02, 1, { b: 0.9 }), Ci(0, 0.02, 0.11, 0.1, 0.5, { half: true, rot: PI, fill: 0.8, b: 0.6 }), Ln(-0.13, 0.08, 0.13, 0.08, 0.012, 1, { b: 0.9 }), Ln(0, -0.12, 0, -0.3, 0.015, 1, { b: 0.85 }), Ci(0, -0.31, 0.08, 0.02, 1, { fill: 0.5, b: 0.8 })];
        parts.push(...place(glass, { x: tx, y: ty, s: 0.85 * S, rot: -0.25 * u * (1 - cl) - u * 0.3 * cl }));
      }
      const nB = floor(n * 0.3), nG = floor(n * 0.52);
      for (let i = 0; i < nB; i++) { // warm candle lights glowing out of focus behind
        const k = floor(r1[i] * 14), lx = (hash(k + 1) * 2 - 1) * A * 0.95, ly = -0.2 + hash(k + 5) * 1.1, R = 0.05 + 0.09 * hash(k + 9);
        const a = r2[i] * TAU, d = sqrt(r3[i]) * R;
        o.x[i] = lx + d * cos(a) + 0.02 * sin(t * 0.2 + k); o.y[i] = ly + d * sin(a);
        o.c[i] = 0.66 + 0.3 * hash(k + 3); o.b[i] = (0.08 + 0.1 * (d / R)) * (0.8 + 0.2 * sin(t * 0.9 + k * 2)); o.s[i] = 0.7 + 0.8 * r4[i];
      }
      drawParts(o, nG, r, parts, nB);
      for (let i = nB + nG; i < n; i++) { // sparkle burst as the glasses meet
        const a = r1[i] * TAU, d = (0.05 + 0.5 * r2[i]) * (0.4 + 0.6 * cl) * (0.9 + 0.2 * intensity);
        o.x[i] = CX + d * cos(a) * 1.3; o.y[i] = CY + 0.18 + d * sin(a);
        o.c[i] = 0.83 + 0.17 * r3[i]; o.b[i] = pow(cl, 6) * (0.4 + 0.9 * (1 - r2[i])) * (0.6 + 0.4 * sin(t * 3 + r4[i] * 30)); o.s[i] = 0.6 + 0.7 * r4[i];
      }
    },
  },

  trio: {
    describe: 'The three storybook characters on the candlelit stage: the Planner (top hat, clipboard), the Free Spirit (flower crown, flowing scarf, arms up) and the Skeptic (bowler hat, teacup). focus: "all" (default), "planner", "spirit" or "skeptic" puts a spotlight on one and dims the others; dance:true makes them sway and step together (choruses); bow:true makes them all take a bow bowAt seconds in (curtain calls, endings).',
    params: { focus: 'all', dance: false, bow: false, bowAt: 1, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, kinds = ['planner', 'spirit', 'skeptic'], F = -0.8;
      const bow = p.bow ? smooth(p.bowAt, p.bowAt + 1, lt) * (1 - 0.7 * smooth(p.bowAt + 2.2, p.bowAt + 3.2, lt)) : 0;
      let parts = [];
      kinds.forEach((kind, k) => {
        const on = p.focus === 'all' || p.focus === kind, x = (k - 1) * 0.62 * min(A, 1.3) + (p.dance ? 0.05 * sin(lt * 2.4 + k * 2) : 0);
        const fp = figureParts(kind, { lt: lt + k * 0.7, dance: p.dance, bow });
        parts = parts.concat(place(fp, { x, y: F, s: 0.95 * S * (on ? 1 : 0.92) }).map((q) => ({ ...q, b: (q.b ?? 1) * (on ? 1 : 0.35) })));
      });
      const nS = floor(n * 0.26), nL = p.focus === 'all' ? 0 : floor(n * 0.1);
      theatreFill(o, 0, nS, r, { t, A });
      drawParts(o, n - nS - nL, r, parts, nS);
      if (nL) { // spotlight cone on the chosen one
        const fx = (kinds.indexOf(p.focus) - 1) * 0.62 * min(A, 1.3);
        for (let i = n - nL; i < n; i++) {
          const u = sqrt(r1[i]), w = (r2[i] - 0.5) * (0.06 + 0.42 * u);
          o.x[i] = fx * u + w + (1 - u) * fx * 0.3; o.y[i] = 1.05 - u * (1.05 - F);
          o.c[i] = 1; o.b[i] = 0.1 * (0.5 + 0.5 * u); o.s[i] = 0.7 + 0.8 * r4[i];
        }
      }
    },
  },

  boots: {
    describe: 'A pair of sturdy laced boots marching on the spot on a cobbled street, one lifting while the other stamps down softly, under a little morning sun. Boots, "boots on tight", marching, stepping out, getting ready.',
    params: { size: 1, speed: 1 },
    fill(o, n, { lt, A, r, p }) {
      const G = -0.45, S = 1.25 * p.size, ph = lt * 3.2 * p.speed;
      const boot = (c) => [
        { k: 'rect', x: -0.06, y: 0.27, w: 0.2, h: 0.34, c, b: 1, fill: 0.45 },
        { k: 'rect', x: 0.06, y: 0.07, w: 0.42, h: 0.13, c, b: 1, fill: 0.45 },
        { k: 'circ', x: 0.25, y: 0.08, rx: 0.06, ry: 0.065, c, b: 1, fill: 0.5, wt: 0.12 },
        { k: 'line', x1: -0.17, y1: 0, x2: 0.3, y2: 0, w: 0.035, c: 0.17, b: 1.7 },
        { k: 'rect', x: -0.06, y: 0.45, w: 0.25, h: 0.05, c: 0.83, b: 1, fill: 0.6 },
        ...[0, 1, 2].flatMap((k) => [
          { k: 'line', x1: -0.02, y1: 0.16 + k * 0.08, x2: 0.04, y2: 0.21 + k * 0.08, w: 0.012, c: 1, b: 1.1, wt: 0.04 },
          { k: 'line', x1: 0.04, y1: 0.16 + k * 0.08, x2: -0.02, y2: 0.21 + k * 0.08, w: 0.012, c: 1, b: 1.1, wt: 0.04 },
        ]),
      ];
      let parts = [];
      [[-0.32, 0], [0.18, PI]].forEach(([bx, q]) => {
        const up = max(0, sin(ph + q)), lift = 0.13 * up * up;
        parts = parts.concat(place(boot(0.5), { x: bx, y: G + lift, s: S, rot: 0.18 * up * up }));
      });
      parts = parts.concat(cobbleParts(G, A));
      const sx = 0.85 * min(A, 1.3), sy = 0.62;
      parts.push({ k: 'circ', x: sx, y: sy, rx: 0.13, c: 0.83, b: 1, fill: 0.7 });
      for (let k = 0; k < 10; k++) {
        const a = k * TAU / 10 + lt * 0.15;
        parts.push({ k: 'line', x1: sx + 0.18 * cos(a), y1: sy + 0.18 * sin(a), x2: sx + 0.27 * cos(a), y2: sy + 0.27 * sin(a), w: 0.015, c: 0.83, b: 0.8, wt: 0.05 });
      }
      parts.push(...sparkle(-0.85, 0.55, 0.05, lt, 1, 1), ...sparkle(0.05, 0.75, 0.04, lt, 1, 3));
      drawParts(o, n, r, parts);
    },
  },

  sprout: {
    describe: 'A seed in a little mound of garden soil cracks open and a shoot grows up, unfolds two leaves and opens a small golden flower, with a little picket fence and the sun behind. Seeds, dreams, hope, "a seed in a hopeful plot", growing, new beginnings. grow is the seconds it takes.',
    params: { size: 1, grow: 5 },
    fill(o, n, { lt, A, r, p }) {
      const G = -0.5, S = p.size, g = smooth(0.2, p.grow, lt);
      const stem = smooth(0, 0.6, g), leaf = smooth(0.35, 0.8, g), bloom = smooth(0.75, 1, g);
      const h = 0.62 * stem * S, sw = 0.03 * sin(lt * 1.1) * stem;
      const parts = [
        { k: 'circ', x: 0, y: G, rx: 0.55 * S, ry: 0.14 * S, half: true, c: 0.17, b: 1.1, fill: 0.5, wt: 0.9 },
        { k: 'circ', x: -0.02, y: G + 0.05, rx: 0.05 * S, ry: 0.035 * S, c: 0.67, b: 1, fill: 0.6, rot: 0.4, wt: 0.06 },
        { k: 'line', x1: 0, y1: G + 0.05, x2: sw, y2: G + 0.05 + h, w: 0.03 * S, c: 0.33, b: 0.3 + 0.8 * stem, wt: 0.35 },
      ];
      for (const sd of [-1, 1]) {
        const ly = G + 0.05 + h * 0.55, L = 0.16 * S * (0.2 + 0.8 * leaf);
        parts.push({ k: 'circ', x: sd * L * 0.9 + sw * 0.5, y: ly + L * 0.3, rx: L, ry: L * 0.4, rot: sd * 0.45 + 0.05 * sin(lt * 1.3 + sd), c: 0.33, b: 0.2 + 0.9 * leaf, fill: 0.5, wt: 0.2 });
      }
      const fx = sw, fy = G + 0.05 + h + 0.04;
      for (let k = 0; k < 7; k++) {
        const a = k * TAU / 7 + lt * 0.1, R = 0.03 + 0.08 * bloom;
        parts.push({ k: 'circ', x: fx + R * cos(a) * S, y: fy + R * sin(a) * S, rx: 0.06 * S, ry: 0.035 * S, rot: a, c: 0.83, b: 0.2 + 0.9 * bloom, fill: 0.5, wt: 0.06 });
      }
      parts.push({ k: 'circ', x: fx, y: fy, rx: 0.045 * S, c: 0.5, b: 0.3 + 0.9 * bloom, fill: 0.7, wt: 0.06 });
      for (let k = 0; k < 9; k++) {
        const x = -A * 1.05 + k * 0.16, x2 = A * 1.05 - k * 0.16;
        for (const xx of [x, x2]) parts.push({ k: 'line', x1: xx, y1: G - 0.02, x2: xx, y2: G + 0.2, w: 0.04, c: 1, b: 0.55, wt: 0.06 });
      }
      for (const sd of [-1, 1]) parts.push({ k: 'line', x1: sd * A * 1.05, y1: G + 0.12, x2: sd * (A * 1.05 - 1.4), y2: G + 0.12, w: 0.02, c: 1, b: 0.5, wt: 0.3 });
      parts.push({ k: 'line', x1: -A * 1.05, y1: G - 0.02, x2: A * 1.05, y2: G - 0.02, w: 0.015, c: 0.17, b: 1, wt: 0.5 });
      parts.push({ k: 'circ', x: -0.75, y: 0.55, rx: 0.15, c: 0.83, b: 0.8, fill: 0.7 });
      parts.push(...sparkle(0.6, 0.55, 0.05, lt, 1, 1), ...sparkle(fx + 0.2, fy + 0.15, 0.04 * (0.3 + bloom), lt, 1, 2));
      drawParts(o, n, r, parts);
    },
  },

  parade: {
    describe: 'A grand parade marching on the spot under flags: a drum major with a tall hat twirling a baton, then a tuba, a drum and a trumpet player in red and blue uniforms, high-stepping over the cobbles. Parades, marching bands, "life\'s a grand parade", oompah, celebrating together.',
    params: { size: 1, speed: 1 },
    fill(o, n, { lt, A, r, p }) {
      const G = -0.62, S = 0.72 * p.size, ph = lt * 3.4 * p.speed;
      let parts = buntingParts(0.95, lt, A);
      const band = [
        { x: 0.82, c: 0.5, kind: 'major' }, { x: 0.27, c: 0.33, kind: 'tuba' },
        { x: -0.27, c: 0.5, kind: 'drum' }, { x: -0.82, c: 0.33, kind: 'trumpet' },
      ];
      band.forEach((m, j) => {
        const q = ph + j * 0.0;
        let armF = [0.45 * sin(q + PI), 0.3], armB = [0.45 * sin(q), 0.3];
        if (m.kind === 'major') armF = [PI * 0.82 + 0.15 * sin(lt * 2.2), 0.1];
        if (m.kind === 'tuba') { armF = [1.2, 0.9]; armB = [1.0, 1.1]; }
        if (m.kind === 'drum') { armF = [0.9 + 0.35 * sin(lt * 5), 0.9]; armB = [0.9 + 0.35 * sin(lt * 5 + PI), 0.9]; }
        if (m.kind === 'trumpet') { armF = [1.45, 0.1]; armB = [1.3, 0.3]; }
        const fig = figParts({ ph: q, stride: 0.5, knee: 0.55, c: m.c, b: 1, smile: true, armF, armB });
        const hd = fig.head, extra = [];
        if (m.kind === 'major') {
          extra.push({ k: 'rect', x: hd[0], y: hd[1] + 0.16, w: 0.13, h: 0.2, c: 0.83, b: 1, fill: 0.6 });
          extra.push({ k: 'circ', x: hd[0], y: hd[1] + 0.3, rx: 0.04, ry: 0.06, c: 1, b: 1, fill: 0.7, wt: 0.06 });
          const [hx, hy] = fig.hand[0], a = lt * 2.6;
          extra.push({ k: 'line', x1: hx - 0.14 * cos(a), y1: hy - 0.14 * sin(a), x2: hx + 0.14 * cos(a), y2: hy + 0.14 * sin(a), w: 0.018, c: 1, b: 1.1, wt: 0.1 });
          extra.push({ k: 'circ', x: hx + 0.15 * cos(a), y: hy + 0.15 * sin(a), rx: 0.025, c: 0.83, b: 1.2, fill: 0.8, wt: 0.03 });
        } else {
          extra.push({ k: 'rect', x: hd[0], y: hd[1] + 0.1, w: 0.17, h: 0.07, c: 0.83, b: 1, fill: 0.6 });
          extra.push({ k: 'line', x1: hd[0] - 0.02, y1: hd[1] + 0.065, x2: hd[0] + 0.14, y2: hd[1] + 0.065, w: 0.02, c: 0.17, b: 1.5, wt: 0.03 });
        }
        if (m.kind === 'tuba') extra.push(...tubaParts(0.7));
        if (m.kind === 'drum') {
          extra.push({ k: 'rect', x: 0.14, y: 0.45, w: 0.2, h: 0.17, c: 1, b: 0.9, fill: 0.3 });
          extra.push({ k: 'line', x1: 0.04, y1: 0.54, x2: 0.24, y2: 0.54, w: 0.02, c: 0.67, b: 1, wt: 0.05 });
          extra.push({ k: 'line', x1: 0.04, y1: 0.36, x2: 0.24, y2: 0.36, w: 0.02, c: 0.67, b: 1, wt: 0.05 });
          for (const h of fig.hand) extra.push({ k: 'line', x1: h[0], y1: h[1], x2: h[0] + 0.1, y2: h[1] - 0.06, w: 0.012, c: 1, b: 1, wt: 0.03 });
        }
        if (m.kind === 'trumpet') {
          extra.push({ k: 'line', x1: hd[0] + 0.07, y1: hd[1] - 0.04, x2: hd[0] + 0.34, y2: hd[1] - 0.04, w: 0.025, c: 0.75, b: 1 });
          extra.push({ k: 'tri', x1: hd[0] + 0.3, y1: hd[1] - 0.04, x2: hd[0] + 0.42, y2: hd[1] + 0.04, x3: hd[0] + 0.42, y3: hd[1] - 0.12, c: 0.8, b: 1, fill: 0.5, wt: 0.06 });
        }
        parts = parts.concat(place([...fig.parts, ...extra], { x: m.x, y: G, s: S }));
      });
      parts = parts.concat(cobbleParts(G, A, lt, 0.03));
      drawParts(o, n, r, parts);
    },
  },

  climb: {
    describe: 'A little figure walking bravely up a steep hill towards a red flag on the top, leaning into the climb, with the sun behind the peak. Steep roads, climbing, "climb that hill", courage, getting there. climb is the seconds it takes to reach the top.',
    params: { size: 1, climb: 10 },
    fill(o, n, { t, lt, A, r, p }) {
      const nS = floor(n * 0.12);
      skyFill(o, 0, nS, r, { t, lt, A, kind: 'stars', floor: -0.2 });
      const P0 = [-0.95, -0.72], P1 = [0.55, 0.32];
      const u = 0.06 + 0.9 * smooth(0, p.climb, lt) * 0.92;
      const x = P0[0] + (P1[0] - P0[0]) * u, y = P0[1] + (P1[1] - P0[1]) * u;
      const ph = lt * 3;
      const fig = figParts({ ph, stride: 0.6, knee: 0.35, lean: 0.35, tilt: -0.3, c: 0.5, b: 1, smile: true, armF: [0.6 + 0.5 * sin(ph + PI), 0.4], armB: [0.6 + 0.5 * sin(ph), 0.4] });
      let parts = place(fig.parts, { x, y, s: 0.42 * p.size });
      parts.push(
        { k: 'tri', x1: -A * 1.05, y1: -1.05, x2: P1[0], y2: P1[1], x3: A * 1.05, y3: -1.05, c: 0.17, b: 0.9, fill: 0.35, wt: 1.6 },
        { k: 'line', x1: P0[0] - 0.4, y1: P0[1] - 0.28, x2: P1[0], y2: P1[1], w: 0.02, c: 0.33, b: 1, wt: 0.6 },
        { k: 'line', x1: P1[0], y1: P1[1], x2: P1[0], y2: P1[1] + 0.32, w: 0.015, c: 1, b: 1, wt: 0.1 },
        { k: 'tri', x1: P1[0], y1: P1[1] + 0.32, x2: P1[0], y2: P1[1] + 0.2, x3: P1[0] + 0.2 + 0.02 * sin(lt * 3), y3: P1[1] + 0.26 + 0.02 * sin(lt * 3), c: 0.5, b: 1.1, fill: 0.7, wt: 0.12 },
        { k: 'circ', x: P1[0] + 0.45, y: P1[1] + 0.35, rx: 0.2, c: 0.83, b: 0.75, fill: 0.7 },
        ...sparkle(P1[0] + 0.1, P1[1] + 0.48, 0.05, lt, 1, 1), ...sparkle(-0.5, 0.6, 0.045, lt, 1, 2),
      );
      for (let k = 0; k < 8; k++) {
        const a = k * TAU / 8 + lt * 0.12, cx = P1[0] + 0.45, cy = P1[1] + 0.35;
        parts.push({ k: 'line', x1: cx + 0.26 * cos(a), y1: cy + 0.26 * sin(a), x2: cx + 0.36 * cos(a), y2: cy + 0.36 * sin(a), w: 0.015, c: 0.83, b: 0.6, wt: 0.05 });
      }
      drawParts(o, n - nS, r, parts, nS);
    },
  },

  tiphat: {
    describe: 'A smiling cartoon face in a top hat who lifts the hat off and tips it with a laugh, every few seconds, while a small grey rain cloud drifts away and fades. Tipping your hat, politeness, "tip your hat to trouble", laughing it away, a cheerful hello. every is the seconds between tips.',
    params: { size: 1, every: 3.2, laugh: true, cloud: true },
    fill(o, n, { lt, A, r, p }) {
      const f = fract(lt / p.every), tip = pow(sin(PI * smooth(0.1, 0.9, f)), 2);
      let parts = faceParts({ eyes: p.laugh && tip > 0.4 ? 'closed' : 'normal', mouth: p.laugh ? 'laugh' : 'smile' }, lt);
      const hat = topHatParts(0, 0, 2.2, 0.17, 0.5).map((q) => ({ ...q }));
      parts = parts.concat(place(hat, { x: 0.12 * tip, y: 0.42 + 0.2 * tip, rot: -0.45 * tip }));
      const hand = place(handParts(lt), { x: 0.35 + 0.05 * tip, y: 0.55 + 0.2 * tip, s: 0.7, rot: -0.4 });
      parts = place(parts, { y: -0.08, s: 1.05 * p.size, rot: 0.05 * sin(lt * 1.2) });
      parts = parts.concat(place(hand, { y: -0.08, s: 1.05 * p.size }).map((q) => ({ ...q, b: (q.b ?? 1) * (0.2 + 0.8 * tip) })));
      if (p.cloud) {
        const go = smooth(0, 7, lt), cx = -0.85 - 0.8 * go, cb = 0.9 * (1 - 0.7 * go);
        for (let k = 0; k < 4; k++) parts.push({ k: 'circ', x: cx + (k - 1.5) * 0.12, y: 0.6 + (k % 2) * 0.06, rx: 0.12, ry: 0.09, c: 0.17, b: cb * 1.4, fill: 0.4, wt: 0.25 });
        for (let k = 0; k < 4; k++) { const d = fract(lt * 0.8 + k * 0.25); parts.push({ k: 'line', x1: cx - 0.15 + k * 0.1, y1: 0.48 - d * 0.35, x2: cx - 0.16 + k * 0.1, y2: 0.44 - d * 0.35, w: 0.012, c: 0.33, b: cb * sin(PI * d), wt: 0.03 }); }
      }
      parts.push(...sparkle(0.85, 0.5, 0.05, lt, 1, 1), ...sparkle(0.7, -0.55, 0.04, lt, 1, 2), ...sparkle(-0.75, -0.4, 0.045, lt, 1, 3));
      drawParts(o, n, r, parts);
    },
  },

  handshake: {
    describe: 'Two cheerful people meeting in the street and shaking hands, their clasped hands bobbing up and down, one tipping a top hat, with flags overhead and little hearts floating up. Meeting new friends, "shake a stranger\'s hand", hello, welcome, teamwork.',
    params: { size: 1, hearts: 4 },
    fill(o, n, { lt, A, r, p }) {
      const G = -0.6, S = 0.95 * p.size, shake = 0.12 * sin(lt * 4.5);
      const arm = [1.35 + shake, 0.2];
      let parts = buntingParts(0.95, lt, A);
      const figA = figParts({ c: 0.5, b: 1, smile: true, lean: 0.04, armF: arm, armB: [0.15, 0.3], y: 0.01 * sin(lt * 2) });
      const figB = figParts({ c: 0.33, b: 1, smile: true, lean: 0.04, armF: arm, armB: [0.15 + 0.05 * sin(lt), 0.3] });
      const dx = figA.hand[0][0] * S;
      parts = parts.concat(place([...figA.parts, ...topHatParts(figA.head[0], figA.head[1] + 0.07, 0.9, 0.83, 0.5)], { x: -dx, y: G, s: S }));
      parts = parts.concat(place([...figB.parts, { k: 'rect', x: figB.head[0], y: figB.head[1] + 0.1, w: 0.17, h: 0.07, c: 0.83, b: 1, fill: 0.6 }], { x: dx, y: G, s: S, fx: -1 }));
      const hy = G + figA.hand[0][1] * S;
      parts.push({ k: 'circ', x: 0, y: hy, rx: 0.06, ry: 0.045, c: 0.66, b: 1.1, fill: 0.6, wt: 0.1 });
      parts.push({ k: 'line', x1: -A * 1.05, y1: G, x2: A * 1.05, y2: G, w: 0.015, c: 0.67, b: 0.7, wt: 0.5 });
      for (let k = 0; k < p.hearts; k++) {
        const f = fract(lt * 0.18 + k / max(1, p.hearts)), hx = (k % 2 ? 1 : -1) * (0.15 + 0.12 * k);
        parts.push(...heartParts(hx + 0.04 * sin(lt + k), hy + 0.15 + f * 0.8, 0.055, 0.5, 1.1 * sin(PI * f)));
      }
      parts.push(...sparkle(0, hy + 0.12, 0.05, lt, 1, 1));
      drawParts(o, n, r, parts);
    },
  },

  opendoor: {
    describe: 'A red front door in its frame swings wide open (the welcome door; for a slammed door see door), and bright light pours out from a little sunny world on the other side (a sun, rolling hills and a rainbow), with sparkles drifting through. Doors, hello, welcome, new chances, "a door swung wide", a world of wonders. open is the seconds the door takes to open.',
    params: { size: 1, open: 2.5 },
    fill(o, n, { lt, A, r, p }) {
      const S = p.size, G = -0.6, W = 0.5 * S, H = 1.0 * S, L = -W / 2;
      const op = smooth(0.3, 0.3 + p.open, lt), a = op * PI * 0.47;
      const xe = L + W * cos(a), sk = 0.08 * sin(a) * S;
      const glow = 0.25 + 0.85 * op;
      const parts = [
        { k: 'rect', x: 0, y: G + H / 2, w: W, h: H, c: 1, b: 0.55 * glow, fill: 0.85, wt: 1.2 },
        { k: 'circ', x: 0.02, y: G + H * 0.66, rx: 0.07 * S, c: 0.83, b: glow, fill: 0.7, wt: 0.12 },
        { k: 'circ', x: 0, y: G, rx: W * 0.5, ry: 0.15 * S, half: true, c: 0.33, b: glow, fill: 0.5, wt: 0.25 },
        { k: 'arc', x: 0, y: G + H * 0.3, rx: 0.17 * S, ry: 0.17 * S, a0: 0, a1: PI, w: 0.02, c: 0.5, b: glow, wt: 0.1 },
        { k: 'arc', x: 0, y: G + H * 0.3, rx: 0.14 * S, ry: 0.14 * S, a0: 0, a1: PI, w: 0.02, c: 0.83, b: glow, wt: 0.1 },
        { k: 'arc', x: 0, y: G + H * 0.3, rx: 0.11 * S, ry: 0.11 * S, a0: 0, a1: PI, w: 0.02, c: 0.33, b: glow, wt: 0.1 },
        { k: 'rect', x: 0, y: G + H / 2, w: W + 0.08, h: H + 0.04, c: 0.67, b: 1, fill: 0 },
        { k: 'tri', x1: L, y1: G, x2: L, y2: G + H, x3: xe, y3: G + H + sk, c: 0.5, b: 1, fill: 0.55, wt: 0.5 },
        { k: 'tri', x1: L, y1: G, x2: xe, y2: G + H + sk, x3: xe, y3: G - sk, c: 0.5, b: 1, fill: 0.55, wt: 0.5 },
        { k: 'circ', x: L + (xe - L) * 0.85, y: G + H * 0.48, rx: 0.025 * S, c: 0.83, b: 1.3, fill: 0.8, wt: 0.04 },
        { k: 'tri', x1: -W / 2, y1: G, x2: W / 2, y2: G, x3: 0.9 * W * 1.6, y3: G - 0.4, c: 0.83, b: 0.35 * op, fill: 0.9, wt: 0.25 },
        { k: 'tri', x1: -W / 2, y1: G, x2: 0.9 * W * 1.6, y2: G - 0.4, x3: -W * 1.2, y3: G - 0.4, c: 0.83, b: 0.35 * op, fill: 0.9, wt: 0.25 },
        { k: 'line', x1: -A * 1.05, y1: G, x2: A * 1.05, y2: G, w: 0.015, c: 0.17, b: 1.2, wt: 0.4 },
      ];
      for (let k = 0; k < 10; k++) {
        const f = fract(lt * 0.15 + hash(k + 2)), sx = (hash(k * 3.1) - 0.5) * W * 0.8;
        parts.push(...sparkle(sx + f * (hash(k + 7) - 0.5) * 2.2, G + H * 0.3 + f * 0.9, 0.035 * op, lt, [1, 0.83, 0.5][k % 3], k));
      }
      drawParts(o, n, r, parts);
    },
  },

  paintclouds: {
    describe: 'Grey clouds hang in a dark sky until a big paintbrush sweeps across and paints them in bright stripes of colour as it passes, leaving sparkles behind. Clouds, gloom turning cheerful, "paint them bright with a different hue", rainbows, colouring the world. start is the seconds before the brush sets off; paint is the seconds it takes to cross.',
    params: { size: 1, start: 0.2, paint: 5 },
    fill(o, n, { lt, A, r, p }) {
      const S = p.size, cl = [];
      const clouds = [[-0.95, 0.35, 1], [0.0, 0.15, 1.2], [0.95, 0.4, 0.95], [-0.45, -0.35, 0.8], [0.55, -0.3, 0.85]];
      clouds.forEach(([cx, cy, s], j) => {
        const x = cx + 0.04 * sin(lt * 0.4 + j), y = cy + 0.02 * sin(lt * 0.7 + j * 2);
        for (const [ox, oy, rr] of [[-0.18, 0, 0.13], [0, 0.07, 0.17], [0.18, 0.01, 0.13], [0.05, -0.04, 0.14]]) cl.push({ k: 'circ', x: x + ox * s * S, y: y + oy * s * S, rx: rr * s * S, ry: rr * 0.85 * s * S, c: 0.17, b: 1, fill: 0.55 });
      });
      const nC = floor(n * 0.82);
      drawParts(o, nC, r, cl);
      const go = smooth(p.start, p.start + p.paint, lt), bx = -A * 1.15 + go * A * 2.3, by = 0.05 + 0.35 * sin(go * PI * 3);
      const hues = [0.5, 0.67, 0.83, 0.33, 1];
      for (let i = 0; i < nC; i++) {
        const k = smooth(-0.05, 0.15, bx - o.x[i]);
        const band = hues[floor((o.y[i] + 1) * 9) % 5];
        o.c[i] = 0.17 + (band - 0.17) * k; o.b[i] *= 0.6 + 0.6 * k;
      }
      const br = [
        { k: 'line', x1: bx + 0.05, y1: by + 0.08, x2: bx + 0.42, y2: by + 0.5, w: 0.04, c: 0.5, b: 1 },
        { k: 'rect', x: bx + 0.02, y: by + 0.04, w: 0.1, h: 0.08, c: 1, b: 1, fill: 0.6, rot: -0.85 },
        { k: 'tri', x1: bx - 0.04, y1: by + 0.09, x2: bx + 0.07, y2: by - 0.02, x3: bx - 0.1, y3: by - 0.12, c: hues[floor(lt * 0.7) % 5], b: 1.2, fill: 0.7 },
      ];
      for (let k = 0; k < 6; k++) br.push(...sparkle(bx - 0.25 - k * 0.3, by + 0.2 * sin(k * 1.7 + lt), 0.035 * go * (go < 1 ? 1 : 0.6), lt, hues[k % 5], k));
      drawParts(o, n - nC, r, br, nC);
    },
  },

  toast: {
    describe: 'Two hands raise frothy golden mugs from the bottom of the screen and clink them together over and over, foam splashing and sparkles bursting at every clink, under strings of flags. A toast, cheers, celebrating, "raise a toast", good fortune, friendship. every is the seconds between clinks.',
    params: { size: 1, every: 2.6 },
    fill(o, n, { lt, A, r, p }) {
      const S = p.size, f = fract(lt / p.every);
      const meet = pow(0.5 + 0.5 * cos(TAU * f), 3);
      const mug = [
        { k: 'rect', x: 0, y: 0, w: 0.26, h: 0.36, c: 0.83, b: 0.9, fill: 0.55 },
        { k: 'arc', x: -0.16, y: 0, rx: 0.08, ry: 0.1, a0: PI / 2, a1: PI * 1.5, w: 0.035, c: 1, b: 0.9, wt: 0.15 },
        { k: 'circ', x: -0.07, y: 0.2, rx: 0.08, ry: 0.06, c: 1, b: 1, fill: 0.6, wt: 0.1 },
        { k: 'circ', x: 0.04, y: 0.22, rx: 0.09, ry: 0.07, c: 1, b: 1, fill: 0.6, wt: 0.1 },
        { k: 'circ', x: 0.12, y: 0.2, rx: 0.06, ry: 0.05, c: 1, b: 1, fill: 0.6, wt: 0.08 },
        { k: 'line', x1: -0.06, y1: -0.12, x2: -0.06, y2: 0.1, w: 0.015, c: 1, b: 0.6, wt: 0.05 },
        { k: 'line', x1: 0.04, y1: -0.12, x2: 0.04, y2: 0.1, w: 0.015, c: 1, b: 0.6, wt: 0.05 },
      ];
      let parts = buntingParts(0.97, lt, A, 0.06);
      for (const sd of [-1, 1]) {
        const x = sd * (0.2 + 0.25 * (1 - meet)), y = 0.12 + 0.06 * meet, rot = -sd * 0.25 * meet;
        parts = parts.concat(place(mug, { x, y, s: S, fx: -sd, rot }));
        const hx = x + sd * 0.17 * S, hy = y - 0.02;
        parts.push({ k: 'line', x1: hx, y1: hy, x2: hx + sd * 0.35, y2: -1.05, w: 0.09 * S, c: sd < 0 ? 0.5 : 0.33, b: 0.9 });
        parts.push({ k: 'circ', x: hx, y: hy, rx: 0.065 * S, c: 0.66, b: 1, fill: 0.55, wt: 0.1 });
      }
      for (let k = 0; k < 8; k++) {
        const a = PI / 2 + (k - 3.5) * 0.35, d = 0.15 + 0.35 * (1 - meet);
        parts.push({ k: 'circ', x: d * cos(a) * 0.9, y: 0.35 + d * sin(a), rx: 0.025, c: k % 2 ? 1 : 0.83, b: 1.2 * meet * (1 - 0.6 * (1 - meet)), fill: 0.7, wt: 0.03 });
      }
      parts.push(...sparkle(0, 0.38, 0.09 * S, lt, 1, 0).map((q) => ({ ...q, b: 1.3 * meet })), ...sparkle(-0.8, 0.5, 0.05, lt, 0.83, 2), ...sparkle(0.8, 0.45, 0.05, lt, 0.83, 3));
      drawParts(o, n, r, parts);
    },
  },

  dawn: {
    describe: 'A sun sinking into the sea at sunset while stars come out, then rising again at dawn on cue, the sky glowing red and gold at the horizon and a shimmering path on the water. Sunsets, dawns, "every sunset means dawn\'s on cue", new days, hope. period is the seconds for one full set and rise.',
    params: { size: 1, period: 8 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const H = -0.25, ph = TAU * lt / p.period;
      const sy = H + 0.48 * cos(ph) - 0.06, sx = 0.0, day = smooth(-0.15, 0.25, sy - H);
      const R = 0.2 * p.size;
      for (let i = 0; i < n; i++) {
        let x, y, c, b, s = 0.6 + 0.7 * r4[i];
        const v = r0[i];
        if (v < 0.3) {
          const th = r1[i] * TAU, rho = sqrt(r2[i]);
          x = sx + R * rho * cos(th); y = sy + R * rho * sin(th);
          c = 0.67 + 0.2 * (1 - rho) * day; b = (0.35 + 0.5 * (1 - rho) + (rho > 0.93 ? 0.45 : 0)) * (y > H ? 1 : 0);
          if (y <= H) y = H;
        } else if (v < 0.4) {
          const k = floor(r1[i] * 14), a = k * TAU / 14 + lt * 0.12, u = R * 1.3 + r2[i] * 0.15;
          x = sx + u * cos(a); y = sy + u * sin(a); c = 0.83; b = 0.5 * (1 - r2[i]) * (y > H ? 1 : 0) * (0.3 + 0.7 * day);
        } else if (v < 0.47) {
          const th = r1[i] * TAU, rho = sqrt(r2[i]), mx = -0.7 * min(A, 1.4), my = 0.55;
          x = mx + 0.09 * rho * cos(th); y = my + 0.09 * rho * sin(th);
          c = 1; b = (0.35 + 0.4 * (1 - rho) + (rho > 0.93 ? 0.4 : 0)) * (1 - day);
        } else if (v < 0.62) {
          const tw = 0.5 + 0.5 * sin(t * (0.6 + r2[i] * 1.4) + r1[i] * 50);
          x = (r1[i] * 2 - 1) * A * 1.05; y = H + 0.1 + r3[i] * (1.1 - H); c = r4[i] < 0.7 ? 1 : 0.83; b = (0.1 + 0.7 * tw * tw) * (1 - 0.85 * day) * smooth(H, H + 0.4, y);
        } else if (v < 0.76) {
          x = (r1[i] * 2 - 1) * A * 1.05; const d = pow(r3[i], 2); y = H + d * 0.55;
          c = 0.5 + 0.33 * (1 - d) * day; b = (0.05 + 0.25 * (1 - d)) * (0.4 + 0.6 * smooth(-0.6, 0.1, sy - H + 0.1));
        } else if (v < 0.9) {
          const d = pow(r3[i], 1.3), w = (0.15 + 0.6 * d) * (r1[i] * 2 - 1);
          x = sx + w + 0.03 * sin(t * 2 + r2[i] * 30); y = H - 0.02 - d * (1.05 + H);
          const sh = 0.5 + 0.5 * sin(t * 3 + r2[i] * 40 + y * 30);
          c = 0.83; b = (0.1 + 0.6 * sh * (1 - abs(w))) * (0.15 + 0.85 * day);
        } else {
          x = (r1[i] * 2 - 1) * A * 1.05; const d = pow(r3[i], 1.4); y = H - 0.02 - d * (1.05 + H) + 0.008 * sin(t + x * 6);
          c = 0.33; b = 0.12 + 0.2 * (1 - d) + (r2[i] < 0.15 ? 0.2 : 0);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  bandstand: {
    describe: 'A two-piece brass band on a little bandstand stage under flags: a tuba player and a clarinet player facing each other, swaying and bouncing to the tune, notes pouring out of their instruments. Instrumental breaks, brass and clarinet solos, oompah dance breaks, live music.',
    params: { size: 1, notes: 5 },
    fill(o, n, { lt, A, r, p }) {
      const G = -0.55, S = 0.95 * p.size, sway = sin(lt * 2.0), bob = 0.025 * abs(sin(lt * 2.0));
      let parts = buntingParts(0.97, lt, A);
      const tuba = figParts({ c: 0.5, b: 1, smile: true, lean: 0.06 * sway, y: bob, armF: [1.2, 0.9], armB: [1.0, 1.1],
        legs: [[0.15 + 0.1 * sway, -0.1 - 0.15 * max(0, sway)], [-0.12, 0.05]] });
      parts = parts.concat(place([...tuba.parts, ...tubaParts(0.7), { k: 'rect', x: tuba.head[0], y: tuba.head[1] + 0.1, w: 0.17, h: 0.07, c: 0.83, b: 1, fill: 0.6 }], { x: -0.55, y: G, s: S }));
      const cl = figParts({ c: 0.33, b: 1, lean: 0.12 - 0.06 * sway, tilt: 0.2, y: 0.025 * abs(sin(lt * 2.0 + 1)), armF: [0.75, 0.75], armB: [0.45, 1.1],
        legs: [[0.12 - 0.1 * sway, -0.1 - 0.15 * max(0, -sway)], [-0.12, 0.05]] });
      parts = parts.concat(place([...cl.parts, ...clarinetParts(), ...topHatParts(cl.head[0], cl.head[1] + 0.07, 0.85, 0.83, 0.5)], { x: 0.55, y: G, s: S, fx: -1 }));
      parts.push(...risingNotes(p.notes, -0.55 + 0.22 * S, G + 1.1 * S, lt, 1, 0.28));
      parts.push(...risingNotes(p.notes, 0.55 - 0.33 * S, G + 0.42 * S, lt + 1.3, -1, 0.3));
      parts.push(
        { k: 'rect', x: 0, y: G - 0.07, w: 2.2, h: 0.14, c: 0.5, b: 0.8, fill: 0.3 },
        { k: 'line', x1: -1.1, y1: G - 0.07, x2: 1.1, y2: G - 0.07, w: 0.012, c: 1, b: 0.6, wt: 0.2 },
        { k: 'line', x1: -1.05, y1: G - 0.14, x2: -1.05, y2: 0.82, w: 0.025, c: 1, b: 0.6 },
        { k: 'line', x1: 1.05, y1: G - 0.14, x2: 1.05, y2: 0.82, w: 0.025, c: 1, b: 0.6 },
      );
      drawParts(o, n, r, parts);
    },
  },

  hopskip: {
    describe: 'Three happy dancers hop-skipping on the spot in a row, knees high and arms waving in the air, each in a different colour, with flags overhead and sparkles. Dancing, "a hop and a skip", joy, having fun, "dance through life". speed changes how fast they skip.',
    params: { size: 1, speed: 1, count: 3 },
    fill(o, n, { lt, A, r, p }) {
      const G = -0.6, S = 0.8 * p.size, N = max(1, floor(p.count));
      let parts = buntingParts(0.97, lt, A);
      for (let k = 0; k < N; k++) {
        const ph = lt * 3.0 * p.speed + k * 1.2, s = sin(ph);
        const x = (N === 1 ? 0 : -0.75 + 1.5 * k / (N - 1)) + 0.08 * sin(lt * 0.7 + k * 2);
        const fig = figParts({ c: [0.5, 0.33, 0.83][k % 3], b: 1, smile: true, y: 0.09 * abs(s),
          legs: [[0.9 * max(0, s), -1.4 * max(0, s)], [-0.9 * max(0, -s) + 0.05, -1.4 * max(0, -s)]],
          armF: [PI * 0.8 + 0.25 * sin(ph), 0.25], armB: [PI * 0.7 + 0.25 * sin(ph + 1), 0.3] });
        parts = parts.concat(place(fig.parts, { x, y: G, s: S, fx: k % 2 ? -1 : 1 }));
      }
      parts.push({ k: 'line', x1: -A * 1.05, y1: G, x2: A * 1.05, y2: G, w: 0.015, c: 0.67, b: 0.7, wt: 0.5 });
      parts.push(...sparkle(-0.9, 0.45, 0.05, lt, 1, 1), ...sparkle(0.9, 0.5, 0.05, lt, 0.83, 2), ...sparkle(0, 0.6, 0.045, lt, 1, 3));
      drawParts(o, n, r, parts);
    },
  },
  // ---------- beer hall scenes (Risk It for the Biscuit) ----------
  // They expect a palette with blues at 0.17-0.33, wood brown at 0.5, amber at 0.67,
  // gold at 0.83 and cream white at 1, and all stand in a cosy beer hall (hallFill).

  biscuit: {
    describe: 'A giant golden biscuit with a scalloped edge and little baked dots, slowly turning and hovering in a cosy beer hall under blue and white bunting, with soft light rays turning behind it. count 2 to 7 shows that many smaller biscuits floating up into the air instead. Biscuits, cookies, the prize, "golden biscuit", "risk it for the biscuit", "rise high in the air".',
    params: { size: 1, count: 1, rays: 12 },
    fill(o, n, { t, lt, A, r, p, audio }) {
      const [r0, r1, r2, r3, r4] = r;
      const nH = floor(n * 0.22);
      hallFill(o, n - nH, nH, r, t, A);
      const N = max(1, min(7, floor(p.count)));
      if (N === 1) {
        const nR = floor(n * 0.14), nM = n - nH - nR;
        const R = 0.48 * p.size * (1 + 0.04 * (audio.energy - 0.5)), bob = 0.03 * sin(lt * 1.1);
        drawParts(o, nM, r, place(biscuitParts(R, true), { y: bob, rot: 0.1 * lt }), 0);
        const NR = max(4, floor(p.rays));
        for (let i = nM; i < nM + nR; i++) {
          const k = floor(r1[i] * NR), a = (k + 0.5) / NR * TAU - lt * 0.12 + (r3[i] - 0.5) * 0.07;
          const f = pow(r2[i], 0.8), d = R * 1.1 + f * 0.5;
          o.x[i] = d * cos(a); o.y[i] = d * sin(a) + bob;
          o.c[i] = 0.83 + 0.17 * r0[i]; o.b[i] = 0.45 * (1 - f) * (0.85 + 0.15 * sin(lt * 0.9 + k));
          o.s[i] = 0.5 + 0.6 * r4[i];
        }
      } else {
        let parts = [];
        for (let k = 0; k < N; k++) {
          const R = (0.12 + 0.05 * hash(k + 4)) * p.size;
          const x0 = ((k + 0.5) / N - 0.5) * 1.9 * min(A, 1.4) + 0.08 * (hash(k + 1) - 0.5);
          const y0 = -0.55 + 0.75 * hash(k * 3 + 2);
          const y = y0 + 0.55 * (1 - Math.exp(-lt * 0.09)) + 0.04 * sin(lt * 0.9 + k * 1.7);
          parts = parts.concat(place(biscuitParts(R, false), { x: x0 + 0.05 * sin(lt * 0.5 + k), y, rot: 0.25 * sin(lt * 0.4 + k) + k }));
        }
        drawParts(o, n - nH, r, parts, 0);
      }
    },
  },

  stein: {
    describe: 'Big glass beer mugs with white foam raised high by arms from below, swaying in and gently clinking together (a little sparkle when they meet) under blue and white bunting in a beer hall. count 2 or 3 mugs. Raise your mugs, cheers, a toast, "toasted the day", beer hall, singing along.',
    params: { size: 1, count: 2, every: 3.2 },
    fill(o, n, { t, lt, A, r, p }) {
      const nH = floor(n * 0.2);
      hallFill(o, n - nH, nH, r, t, A);
      const S = 1.05 * p.size, rise = smooth(0, 1.8, lt);
      const cl = 0.5 - 0.5 * cos(lt * TAU / max(1, p.every)); // 1 when the mugs meet
      const d = 0.2 + 0.16 * (1 - cl), y = -0.62 + 0.62 * rise + 0.02 * sin(lt * 1.3);
      let parts = [];
      if (p.count >= 3) parts = parts.concat(place(mugParts(lt + 1.3), { x: 0, y: y + 0.22, s: S * 0.8, rot: 0.06 * sin(lt * 1.1) }));
      parts = parts.concat(place(mugParts(lt), { x: -d * S, y, s: S, fx: -1, rot: -0.12 - 0.12 * cl }));
      parts = parts.concat(place(mugParts(lt + 0.7), { x: d * S, y, s: S, rot: 0.12 + 0.12 * cl }));
      const sp = smooth(0.75, 1, cl) * rise, sy = y + 0.3 * S;
      for (let k = 0; k < 4; k++) {
        const a = k * PI / 4 + 0.2;
        parts.push({ k: 'line', x1: -0.1 * cos(a), y1: sy - 0.1 * sin(a), x2: 0.1 * cos(a), y2: sy + 0.1 * sin(a), w: 0.012, c: 1, b: 1.3 * sp, wt: 0.05 });
      }
      drawParts(o, n - nH, r, parts, 0);
    },
  },

  tuba: {
    describe: 'A big golden tuba standing upright, bell to the sky, swaying slowly while music notes drift up out of the bell, in a beer hall. Tuba, oompah, "oom-pa-pa", brass band, bass, the band playing.',
    params: { size: 1, notes: 6 },
    fill(o, n, { t, lt, A, r, p, audio }) {
      const nH = floor(n * 0.22);
      hallFill(o, n - nH, nH, r, t, A);
      let parts = [
        { k: 'circ', x: 0.12, y: 0.58, rx: 0.3, ry: 0.075, c: 1, fill: 0.25, b: 0.9 },
        { k: 'tri', x1: -0.18, y1: 0.58, x2: 0.42, y2: 0.58, x3: 0.12, y3: 0.2, c: 0.78, b: 0.5, fill: 1 },
        { k: 'line', x1: -0.18, y1: 0.58, x2: -0.02, y2: 0.2, w: 0.03, c: 0.86 },
        { k: 'line', x1: 0.42, y1: 0.58, x2: 0.15, y2: 0.2, w: 0.03, c: 0.86 },
        { k: 'line', x1: 0.06, y1: 0.24, x2: 0.06, y2: 0.06, w: 0.13, c: 0.8 },
        { k: 'arc', x: 0.02, y: -0.22, rx: 0.3, ry: 0.3, a0: 0, a1: TAU, w: 0.09, c: 0.8 },
        { k: 'arc', x: 0.02, y: -0.22, rx: 0.16, ry: 0.17, a0: 0, a1: TAU, w: 0.05, c: 0.7 },
        { k: 'arc', x: 0.02, y: -0.22, rx: 0.3, ry: 0.3, a0: PI * 1.1, a1: PI * 1.4, w: 0.02, c: 1, b: 1.1, wt: 0.15 },
        { k: 'line', x1: -0.24, y1: 0.0, x2: -0.46, y2: 0.22, w: 0.03, c: 0.86 },
        { k: 'circ', x: -0.48, y: 0.24, rx: 0.035, c: 1, fill: 0.6, wt: 0.05 },
      ];
      for (let k = 0; k < 3; k++) {
        parts.push({ k: 'rect', x: 0.36 + k * 0.075, y: -0.1, w: 0.05, h: 0.2, c: 0.68, fill: 0.5 });
        parts.push({ k: 'circ', x: 0.36 + k * 0.075, y: 0.02, rx: 0.035, ry: 0.02, c: 1, fill: 0.7, wt: 0.04 });
      }
      const NN = max(0, floor(p.notes));
      for (let k = 0; k < NN; k++) {
        const f = fract(lt * 0.22 + k / NN);
        const x = 0.12 + (k % 2 ? 1 : -1) * (0.08 + f * 0.45) + 0.05 * sin(f * TAU + k), y = 0.62 + f * 0.55;
        const b = sin(PI * f) * 1.1, c = [1, 0.33, 0.83][k % 3];
        parts = parts.concat(place(hallNote(c, b), { x, y, s: 1.2, rot: 0.25 * sin(f * TAU + k) }));
      }
      drawParts(o, n - nH, r, place(parts, { x: -0.05, y: -0.12, s: 1.05 * p.size * (1 + 0.03 * (audio.energy - 0.5)), rot: 0.05 * sin(lt * 1.2) }), 0);
    },
  },

  accordion: {
    describe: 'An accordion with blue and white bellows slowly squeezing in and out between two wooden ends with gold trim, buttons and a little keyboard, music notes drifting up, in a beer hall. Accordion, squeezebox, polka, "accordion solo", folk dance.',
    params: { size: 1, notes: 5, speed: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const nH = floor(n * 0.22);
      hallFill(o, n - nH, nH, r, t, A);
      const W = 0.32 + 0.11 * sin(lt * 1.25 * p.speed), H = 0.3;
      let parts = [];
      // two wooden ends
      for (const sd of [-1, 1]) {
        const cx = sd * (W + 0.11);
        parts.push({ k: 'rect', x: cx, y: 0, w: 0.22, h: 0.66, c: 0.5, fill: 0.6, b: 1.1, wt: 0.9 });
        parts.push({ k: 'line', x1: cx - 0.11, y1: 0.33, x2: cx + 0.11, y2: 0.33, w: 0.025, c: 0.83, wt: 0.12 });
        parts.push({ k: 'line', x1: cx - 0.11, y1: -0.33, x2: cx + 0.11, y2: -0.33, w: 0.025, c: 0.83, wt: 0.12 });
      }
      for (let a = 0; a < 3; a++) for (let b = 0; b < 4; b++) parts.push({ k: 'circ', x: -(W + 0.17) + a * 0.06, y: -0.18 + b * 0.12, rx: 0.02, c: 1, fill: 0.5, b: 1.1, wt: 0.035 });
      for (let k = 0; k < 9; k++) parts.push({ k: 'rect', x: W + 0.25, y: -0.27 + k * 0.067, w: 0.07, h: 0.05, c: 1, fill: 0.6, b: 0.75, wt: 0.06 });
      // bellows: alternating blue and white folds, fixed weights so pixels stay on their fold
      const NF = 10;
      for (let j = 0; j < NF; j++) {
        const xa = -W + 2 * W * j / NF, xb = -W + 2 * W * (j + 1) / NF, ya = j % 2 ? H - 0.03 : H, yb = j % 2 ? H : H - 0.03;
        parts.push({ k: 'rect', x: (xa + xb) / 2, y: 0, w: xb - xa, h: 2 * H - 0.04, c: j % 2 ? 1 : 0.33, b: j % 2 ? 0.45 : 0.9, fill: 0.85, wt: 0.3 });
        parts.push({ k: 'line', x1: xa, y1: ya, x2: xb, y2: yb, w: 0.018, c: 0.83, wt: 0.05 });
        parts.push({ k: 'line', x1: xa, y1: -ya, x2: xb, y2: -yb, w: 0.018, c: 0.83, wt: 0.05 });
      }
      const NN = max(0, floor(p.notes));
      for (let k = 0; k < NN; k++) {
        const f = fract(lt * 0.25 + k / NN);
        const x = (k / max(1, NN - 1) - 0.5) * 1.1 + 0.06 * sin(f * TAU + k), y = 0.38 + f * 0.55;
        parts = parts.concat(place(hallNote([1, 0.83, 0.33][k % 3], sin(PI * f) * 1.1), { x, y, s: 1.2, rot: 0.25 * sin(f * TAU + k) }));
      }
      drawParts(o, n - nH, r, place(parts, { y: -0.08, s: 1.3 * p.size, rot: 0.04 * sin(lt * 1.25 * p.speed + 1) }), 0);
    },
  },

  jar: {
    describe: 'A glass biscuit jar full of golden cookies on a wooden shelf in a beer hall. twist:true spins its blue lid (starting twistAt seconds in) and open:true then lifts it off; shake 0..1 wobbles the jar; spill:3 makes that many cookies pop out of the open jar and tumble onto the shelf (starting spillAt; use it with open:true). Biscuit jar, "twist it", "the jar shook", "cookies fell free", "if the jar should fall".',
    params: { size: 1, twist: true, twistAt: 0.4, open: false, shake: 0, spill: 0, spillAt: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const nH = floor(n * 0.2);
      hallFill(o, n - nH, nH, r, t, A);
      const S = 1.1 * p.size, SH = -0.42; // shelf top
      const tw = p.twist ? smooth(p.twistAt, p.twistAt + 2.2, lt) : 0;
      const lift = p.open ? smooth(p.twistAt + 2.2, p.twistAt + 3, lt) : 0;
      const wob = p.shake * 0.07 * sin(lt * 5.5) * smooth(0, 0.6, lt);
      let parts = [
        { k: 'rect', x: 0, y: SH - 0.03, w: 1.9, h: 0.06, c: 0.5, fill: 0.6, b: 1.1 },
        { k: 'line', x1: -0.7, y1: SH - 0.06, x2: -0.6, y2: SH - 0.25, w: 0.03, c: 0.5 },
        { k: 'line', x1: 0.7, y1: SH - 0.06, x2: 0.6, y2: SH - 0.25, w: 0.03, c: 0.5 },
      ];
      const jar = jarParts(tw * 2.5, lift);
      const inside = [[-0.1, 0.09], [0.1, 0.09], [0, 0.2], [-0.11, 0.32], [0.1, 0.31], [0, 0.43]];
      const NS = min(6, max(0, floor(p.spill)));
      const J = { y: SH, s: S, rot: wob }; // the jar's own move, for the cookies still inside
      const cookies = [];
      for (let k = 0; k < 6; k++) {
        const ck = biscuitParts(0.085, false);
        const kk = 5 - k; // the top cookies leave first
        const tau = lt - p.spillAt - kk * 0.5;
        if (k < 6 - NS || tau < 0) { cookies.push(...place(place(ck, { x: inside[k][0], y: inside[k][1], rot: k * 1.3 }), J)); continue; }
        // pop up out of the mouth, then fly in an arc and land on the shelf
        const up = smooth(0, 0.4, tau), sd = kk % 2 ? 1 : -1;
        const x0 = inside[k][0] * (1 - up), y0 = inside[k][1] + (0.72 - inside[k][1]) * up;
        if (tau <= 0.4) { cookies.push(...place(place(ck, { x: x0, y: y0, rot: k * 1.3 }), J)); continue; }
        const vx = sd * (0.32 + 0.09 * kk) / S, vy = 0.8, g = 2.3, dy = 0.085 - 0.72;
        const tc = min(tau - 0.4, (vy + sqrt(vy * vy - 2 * g * dy)) / g);
        const x = x0 + vx * tc, y = y0 + vy * tc - 0.5 * g * tc * tc;
        cookies.push(...place(ck, { x: x * S, y: SH + y * S, s: S, rot: k * 1.3 + 2.5 * tc * sd }));
      }
      parts = parts.concat(place(jar, J), cookies);
      drawParts(o, n - nH, r, parts, 0);
    },
  },

  ladder: {
    describe: 'Gretel, a girl in a blue dirndl with white apron and two braids, with a spark in her eye, walks to a wooden ladder leaning on a high shelf with a biscuit jar and climbs it (starting climbAt seconds in, taking climbTime seconds). Climbing, ladder, "give it a try", courage, "started to climb", "climb the shelf".',
    params: { size: 1, climbAt: 1.5, climbTime: 6, sparkle: true },
    fill(o, n, { t, lt, A, r, p }) {
      const nH = floor(n * 0.2);
      hallFill(o, n - nH, nH, r, t, A);
      const F = -0.82, foot = [-0.22, F], top = [0.26, 0.46];
      let parts = [
        { k: 'rect', x: 0.6, y: 0.47, w: 0.75, h: 0.045, c: 0.5, fill: 0.6, b: 1.1 },
        { k: 'line', x1: 0.35, y1: 0.45, x2: 0.45, y2: 0.3, w: 0.025, c: 0.5, wt: 0.06 },
        { k: 'line', x1: 0.85, y1: 0.45, x2: 0.75, y2: 0.3, w: 0.025, c: 0.5, wt: 0.06 },
        { k: 'line', x1: -1.2, y1: F, x2: 1.2, y2: F, w: 0.012, c: 0.5, b: 0.6, wt: 0.3 },
      ];
      parts = parts.concat(place(jarParts(0, 0), { x: 0.68, y: 0.495, s: 0.42 }));
      for (const off of [-0.09, 0.09]) parts.push({ k: 'line', x1: foot[0] + off, y1: F, x2: top[0] + off, y2: top[1], w: 0.03, c: 0.55, b: 1 });
      for (let k = 1; k <= 9; k++) {
        const u = k / 10, x = foot[0] + (top[0] - foot[0]) * u, y = F + (top[1] - F) * u;
        parts.push({ k: 'line', x1: x - 0.09, y1: y, x2: x + 0.09, y2: y, w: 0.02, c: 0.6, wt: 0.06 });
      }
      // Gretel: stands, walks to the ladder, climbs
      const walk = smooth(p.climbAt, p.climbAt + 1, lt), climb = smooth(p.climbAt + 1, p.climbAt + 1 + max(1, p.climbTime), lt);
      const moving = (lt > p.climbAt && lt < p.climbAt + 1 + p.climbTime) ? 1 : 0;
      const u = climb * 0.62;
      const gx = -0.75 + (foot[0] + 0.75) * walk + (top[0] - foot[0]) * u, gy = F + (top[1] - F) * u;
      const ph = lt * 3.2;
      parts = parts.concat(place(gretelParts(moving * (walk < 1 ? 0.5 : 1), ph, smooth(p.climbAt + 1, p.climbAt + 1.5, lt), p.sparkle ? 1.4 * (0.6 + 0.4 * sin(lt * 2.2)) : 0), { x: gx + 0.06 * climb, y: gy, s: 1.4 }));
      drawParts(o, n - nH, r, place(parts, { s: p.size }), 0);
    },
  },

  fellow: {
    describe: 'A cartoon fellow with a moustache, a little feathered hat and lederhosen, sitting in a blue armchair in a beer hall, gazing up at golden biscuits floating in the air. mouth "flat", "o" or "smile"; leap:true makes him jump up out of the chair with his arms up (leapAt seconds in). Sitting in a chair, watching, wishing, "leap from your seat", the man who never tries.',
    params: { size: 1, mouth: 'flat', leap: false, leapAt: 1, biscuits: 4 },
    fill(o, n, { t, lt, A, r, p }) {
      const nH = floor(n * 0.2);
      hallFill(o, n - nH, nH, r, t, A);
      const L = p.leap ? smooth(p.leapAt, p.leapAt + 0.9, lt) : 0;
      let parts = place([
        { k: 'rect', x: -0.24, y: 0.12, w: 0.1, h: 0.44, c: 0.33, fill: 0.5, b: 1 },
        { k: 'rect', x: 0.03, y: -0.08, w: 0.46, h: 0.09, c: 0.33, fill: 0.5, b: 1 },
        { k: 'rect', x: 0.05, y: 0.07, w: 0.38, h: 0.05, c: 0.5, fill: 0.5 },
        { k: 'line', x1: -0.17, y1: -0.13, x2: -0.18, y2: -0.38, w: 0.035, c: 0.5 },
        { k: 'line', x1: 0.23, y1: -0.13, x2: 0.24, y2: -0.38, w: 0.035, c: 0.5 },
      ], { x: -0.6, y: -0.42, s: 1.45 });
      const hop = 0.42 * L - 0.12 * L * (1 - L) * 4 + 0.03 * L * sin(lt * 2.5);
      parts = parts.concat(place(manParts(L, p.mouth, lt), { x: -0.6 + 0.4 * L, y: -0.42 + hop * 1.2, s: 1.45 }));
      const NB = max(0, min(6, floor(p.biscuits)));
      for (let k = 0; k < NB; k++) {
        const x = 0.15 + 1.05 * ((k + 0.5) / NB) * min(A, 1.6) / 1.6, y = -0.05 + 0.55 * fract(k * 0.618 + 0.3) + 0.1 * (1 - Math.exp(-lt * 0.15)) + 0.04 * sin(lt * 0.8 + k * 2);
        parts = parts.concat(place(biscuitParts(0.09 + 0.03 * hash(k + 2), false), { x, y, rot: 0.3 * sin(lt * 0.5 + k) + k }));
      }
      drawParts(o, n - nH, r, place(parts, { s: p.size }), 0);
    },
  },

  // ---------- change scenes (first used by "The Only Constant Is Change") ----------
  // Made for a palette ordered: deep forest, dark green, green, river blue, pale water,
  // fire orange, warm cream (K0 .. K6). Every one of them takes warm (0..1): that share of
  // the pixels glows fire orange instead, for a last chorus that "warms into fire".
  road: {
    describe: 'A road seen from the driver\'s seat, winding away between dark green fields to hills on the horizon, its centre dashes sliding towards you. wind 0 is a neat straight road, 1 a wildly winding one; sun:true raises a dawn sun where the road meets the sky. Roads, plans, "how the road was gonna go", journeys, better days ahead.',
    params: { wind: 0.6, sun: false, warm: 0 },
    fill(o, n, ctx) { vista(o, n, ctx, false); warmUp(o, n, ctx.p.warm); },
  },

  river: {
    describe: 'A river seen from its bank, winding away to hills on the horizon between grassy banks, its current streaming towards you with glinting ripples. wind sets how much it bends; sun:true raises a dawn sun at the far end. Rivers, flowing, "never the same", time passing, letting things go.',
    params: { wind: 0.8, sun: false, warm: 0 },
    fill(o, n, ctx) { vista(o, n, ctx, true); warmUp(o, n, ctx.p.warm); },
  },

  leaves: {
    describe: 'Leaves carried away on the wind: dozens of leaves tumbling and fluttering from left to right along flowing streams of wind. fall:true lets them drift slowly down instead. Wind, "carried me away", moments slipping away, falling, letting go.',
    params: { count: 28, speed: 1, fall: false, warm: 0 },
    fill(o, n, { lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const N = max(1, floor(p.count)), sp = p.speed;
      for (let i = 0; i < n; i++) {
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (r0[i] < 0.28) { // streams of wind
          const k = floor(r1[i] * 9), u = r2[i];
          x = (u * 2 - 1) * A * 1.1;
          y = -0.72 + k * 0.18 + 0.05 * sin(k * 2.1) + 0.06 * sin(x * 1.8 + k + lt * 0.4 * sp) + (r3[i] - 0.5) * 0.012;
          if (p.fall) y -= 0.05 * x;
          const f = fract(u * 1.5 - lt * 0.22 * sp + k * 0.37);
          c = K4; b = (p.fall ? 0.03 : 0.05) + 0.3 * pow(sin(PI * f), 6);
        } else { // the leaves
          const k = floor(r1[i] * N), h1 = hash(k + 1), h2 = hash(k + 7.3), h3 = hash(k + 13.1), h4 = hash(k + 3.7);
          const sz = 0.05 + 0.04 * h2;
          let lx, ly, rot, fade;
          if (!p.fall) {
            const f = fract(h1 + lt * (0.05 + 0.04 * h3) * sp);
            lx = -A * 1.15 + f * A * 2.3; ly = -0.6 + 1.2 * h4 + 0.18 * sin(f * TAU * 1.2 + k) + 0.15 * f;
            rot = lt * (0.8 + 1.5 * h2) * (h3 < 0.5 ? -1 : 1) * sp + k;
            fade = smooth(0, 0.06, f) * (1 - smooth(0.94, 1, f));
          } else {
            const f = fract(h1 + lt * (0.035 + 0.03 * h3) * sp);
            ly = 1.1 - f * 2.3; lx = (h4 * 2 - 1) * A * 0.95 + 0.18 * sin(f * TAU * 1.5 + k * 1.3);
            rot = 0.8 * sin(lt * 1.3 + k) + k;
            fade = smooth(0, 0.05, f) * (1 - smooth(0.93, 1, f));
          }
          const flip = 0.3 + 0.7 * abs(cos(lt * (0.9 + h1) + k)); // tumbling
          const u = r2[i] * 2 - 1, wp = 0.42 * (1 - u * u) * (1 + 0.25 * u), q = r3[i];
          let px = u * sz, py;
          if (q < 0.55) py = (r4[i] < 0.5 ? -1 : 1) * wp * sz;
          else if (q < 0.72) py = 0; // the middle vein
          else py = (r4[i] * 2 - 1) * wp * sz * 0.9;
          py *= flip;
          x = lx + px * cos(rot) - py * sin(rot); y = ly + px * sin(rot) + py * cos(rot);
          c = h2 < 0.45 ? K2 : h2 < 0.75 ? K1 + 0.06 : h2 < 0.9 ? K3 : K4;
          b = (q < 0.55 ? 0.85 : q < 0.72 ? 0.6 : 0.35) * fade;
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
      warmUp(o, n, p.warm);
    },
  },

  grip: {
    describe: 'Two cupped hands holding a glowing orb tight. At openAt seconds the hands slowly open and part; at breakAt the orb cracks and its pieces drift up and away as glowing motes. Holding on tight, control, letting go, breaking.',
    params: { openAt: 3, breakAt: 5, size: 1, warm: 0 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, OY = 0.1;
      const op = smooth(p.openAt, p.openAt + 2.4, lt);
      const crack = smooth(p.breakAt - 1.6, p.breakAt, lt) * (lt < p.breakAt + 0.6 ? 1 : 0);
      const br = smooth(p.breakAt, p.breakAt + 5, lt);
      const squeeze = (1 - op) * smooth(0, 2.5, lt);
      const R = 0.23 - 0.02 * squeeze;
      const nOrb = floor(n * 0.4), nBg = floor(n * 0.08), nH = n - nOrb - nBg;
      const NS = 13;
      for (let i = 0; i < nOrb; i++) { // the orb, then its pieces
        const k = floor(r1[i] * NS), sec = r2[i], th = (k + sec) * TAU / NS, rho = r0[i] < 0.35 ? 1 : sqrt(r3[i]);
        let x = R * rho * cos(th), y = R * rho * sin(th);
        let b = rho >= 1 ? 0.9 : 0.25 + 0.55 * (1 - rho) * (1 + 0.6 * squeeze);
        if (sec < 0.06 || sec > 0.94) b += crack * 0.9; // glowing cracks just before it breaks
        if (br > 0) {
          const a = (k + 0.5) * TAU / NS, go = br * (0.55 + 0.6 * hash(k + 2)), spin = br * (hash(k + 5) - 0.5) * 3;
          const cx = 0.6 * R * cos(a), cy = 0.6 * R * sin(a), dx = x - cx, dy = y - cy;
          const sh = 1 - 0.5 * br;
          x = cx + (dx * cos(spin) - dy * sin(spin)) * sh + go * cos(a) * 0.9 + 0.03 * sin(lt * 0.7 + k);
          y = cy + (dx * sin(spin) + dy * cos(spin)) * sh + go * (sin(a) * 0.6 + 0.55);
          b *= 1 - 0.35 * br;
        }
        o.x[i] = x * S; o.y[i] = OY + y * S;
        o.c[i] = rho > 0.97 ? K4 : K6 - 0.04 * r4[i]; o.b[i] = b; o.s[i] = 0.6 + 0.7 * r4[i];
      }
      for (let i = nOrb; i < nOrb + nBg; i++) { // a few slow motes in the dark
        const f = fract(r2[i] + lt * 0.02);
        o.x[i] = (r1[i] * 2 - 1) * A; o.y[i] = -1.05 + f * 2.1;
        o.c[i] = K4; o.b[i] = 0.12 * sin(PI * f) * (0.5 + 0.5 * sin(t * (0.5 + r3[i]) + r0[i] * 30)); o.s[i] = 0.5 + 0.5 * r4[i];
      }
      // the left hand, drawn around its wrist at (PX, PY) and mirrored for the right hand
      const PX = -0.1, PY = -0.42, Rr = R + 0.035;
      const hand = [];
      for (let j = 0; j < 4; j++) {
        const rr = Rr + 0.032 * j;
        hand.push({ k: 'arc', x: -PX, y: OY - PY, rx: rr, ry: rr, a0: PI * 1.42, a1: PI * (0.6 + 0.07 * j), w: 0.028, c: K4, b: 0.75 });
      }
      hand.push({ k: 'circ', x: -PX - 0.12, y: OY - PY - 0.26, rx: 0.13, ry: 0.08, rot: -0.5, c: K3, fill: 0.55, b: 0.8 }); // palm
      hand.push({ k: 'line', x1: -PX - 0.17, y1: OY - PY - 0.3, x2: -0.55, y2: -0.75, w: 0.11, c: K3, b: 0.55 }); // forearm
      const half = floor(nH / 2);
      drawParts(o, half, r, place(hand, { x: (PX - 0.28 * op) * S, y: PY - 0.08 * op, s: S, rot: 0.85 * op }), nOrb + nBg);
      drawParts(o, nH - half, r, place(hand, { x: (-PX + 0.28 * op) * S, y: PY - 0.08 * op, s: S, rot: -0.85 * op, fx: -1 }), nOrb + nBg + half);
      warmUp(o, n, p.warm);
    },
  },

  path: {
    describe: 'A trail of glowing footsteps seen from above, walking through a dark forest: it sways off course and loops round (lost), then finds its way and heads straight for a bright clearing (found). walk is the seconds the whole trail takes. Lost and found, "off track, then back on ground", every step, journeys.',
    params: { walk: 8, warm: 0 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const sc = min(A, 1.6) / 1.6;
      const P = (s) => {
        let off = 0.2 * smooth(0.06, 0.2, s) * (1 - smooth(0.55, 0.68, s)) * sin(s * TAU * 3.2);
        let x = -1.2 + 2.25 * s - 0.52 * off, y = -0.78 + 1.35 * s + 0.85 * off;
        if (s > 0.3 && s < 0.5) { const th = (s - 0.3) / 0.2 * TAU; x += 0.17 * sin(th); y += 0.17 * (1 - cos(th)); }
        return [x * sc, y];
      };
      const prog = clamp01(lt / p.walk);
      const end = P(1), reach = smooth(0.85, 1, prog);
      const NS = 64;
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.42) { // forest seen from above: tree crowns and a dark floor
          if (r2[i] < 0.75) {
            const k = floor(r1[i] * 26), tx = (hash(k + 1) * 2 - 1) * A, ty = hash(k + 9) * 2 - 1, tr = 0.09 + 0.09 * hash(k + 4);
            const th = r3[i] * TAU, rho = r2[i] < 0.3 ? 1 : sqrt(r2[i] / 0.75);
            x = tx + tr * rho * cos(th) * (1 + 0.15 * sin(th * 5 + k)); y = ty + tr * rho * sin(th) * (1 + 0.15 * sin(th * 5 + k));
            x += 0.008 * sin(t * 0.5 + k);
            c = K1 + 0.1 * rho * r4[i]; b = rho >= 1 ? 0.3 : 0.08 + 0.18 * rho;
          } else { x = (r1[i] * 2 - 1) * A; y = r3[i] * 2.1 - 1.05; c = K1; b = 0.06; }
        } else if (v < 0.8) { // footprints, left and right
          const k = floor(r1[i] * NS), sk = (k + 0.5) / NS, [px, py] = P(sk), [qx, qy] = P(sk + 0.004);
          const L = Math.hypot(qx - px, qy - py) || 1, dx = (qx - px) / L, dy = (qy - py) / L, side = k % 2 ? 1 : -1;
          const th = r2[i] * TAU, rho = r3[i] < 0.5 ? 1 : sqrt(r3[i]);
          const lx = 0.012 * rho * cos(th), ly = 0.022 * rho * sin(th);
          x = px - dy * side * 0.022 + lx * -dy + ly * dx; y = py + dx * side * 0.022 + lx * dx + ly * dy;
          const shown = clamp01((prog - sk) * NS * 0.6), found = smooth(0.6, 0.7, sk);
          c = found > 0.5 ? K6 : K3 + 0.08; b = shown * (0.35 + 0.5 * found + 0.3 * (rho >= 1 ? 1 : 0));
        } else if (v < 0.86) { // a soft light where the walker is now
          const [px, py] = P(prog), th = r1[i] * TAU, rho = pow(r2[i], 0.7);
          x = px + 0.06 * rho * cos(th); y = py + 0.06 * rho * sin(th);
          c = K6; b = (1 - rho) * 0.9 * smooth(0, 0.3, lt);
        } else { // the clearing, which lights up when the trail arrives
          const th = r1[i] * TAU, ring = r2[i] < 0.5, rho = ring ? 1 + (r3[i] - 0.5) * 0.04 : pow(r3[i], 0.6) * 1.4;
          x = end[0] + 0.16 * rho * cos(th + lt * 0.05); y = end[1] + 0.16 * rho * sin(th + lt * 0.05);
          c = ring ? K4 : K6; b = (ring ? 0.25 + 0.6 * reach : (0.06 + 0.45 * reach) * (1 - rho / 1.4));
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
      warmUp(o, n, p.warm);
    },
  },

  climber: {
    describe: 'A little figure climbing a zigzag trail up a big mountain under the stars, step by step, towards a star on the summit that lights up when they arrive (and they raise their arms). climb is the seconds the climb takes. Climbing, effort, every step, reaching the top, "you\'ll be fine".',
    params: { climb: 8, warm: 0 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const TOP = [0.15, 0.55], BL = -1.35, BR = 1.5, BY = -0.9;
      const trail = [[-0.9, -0.8], [0.6, -0.55], [-0.45, -0.25], [0.42, 0.0], [-0.04, 0.26], [0.15, 0.53]];
      const segL = [], tot = [0];
      for (let j = 0; j < trail.length - 1; j++) { segL.push(Math.hypot(trail[j + 1][0] - trail[j][0], trail[j + 1][1] - trail[j][1])); tot.push(tot[j] + segL[j]); }
      const LEN = tot[tot.length - 1];
      const at = (d) => {
        d = clamp01(d) * LEN; let j = 0;
        while (j < segL.length - 1 && tot[j + 1] < d) j++;
        const f = (d - tot[j]) / segL[j];
        return [trail[j][0] + (trail[j + 1][0] - trail[j][0]) * f, trail[j][1] + (trail[j + 1][1] - trail[j][1]) * f, trail[j + 1][0] > trail[j][0] ? 1 : -1];
      };
      const prog = smooth(0, 1, clamp01(lt / p.climb)), top = smooth(p.climb - 0.4, p.climb + 1.2, lt);
      const nF = floor(n * 0.12), nM = n - nF;
      for (let i = 0; i < nM; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.14) { // stars
          x = (r1[i] * 2 - 1) * A; y = -0.2 + r2[i] * 1.25;
          c = r3[i] < 0.7 ? K6 : K4; b = 0.04 + 0.35 * pow(0.5 + 0.5 * sin(t * (0.4 + r3[i]) + r4[i] * 50), 3);
        } else if (v < 0.62) { // the big mountain: bright ridges, dim face, snow near the top
          const u = r1[i];
          if (r2[i] < 0.4) {
            const left = r3[i] < 0.5;
            x = left ? BL + (TOP[0] - BL) * u : BR + (TOP[0] - BR) * u; y = BY + (TOP[1] - BY) * u + (r4[i] - 0.5) * 0.008;
            c = u > 0.82 ? K6 : K2; b = 0.65;
          } else {
            const yy = BY + (TOP[1] - BY) * (1 - sqrt(r3[i])), w = (TOP[1] - yy) / (TOP[1] - BY);
            x = TOP[0] + (BL - TOP[0]) * w + (BR - BL) * w * u; y = yy;
            const snow = yy > TOP[1] - 0.22 + 0.04 * sin(x * 30);
            c = snow ? K6 : K1 + 0.06 * r4[i]; b = snow ? 0.35 : 0.1 + 0.1 * r4[i];
          }
        } else if (v < 0.72) { // a smaller mountain behind, on the left
          const u = r1[i], left = r3[i] < 0.5;
          x = left ? -1.9 + 0.9 * u : -0.1 - 0.9 * u; y = -0.6 + 0.62 * u;
          if (r2[i] > 0.4) y -= r2[i] * (y + 0.9);
          c = K1; b = r2[i] > 0.4 ? 0.06 : 0.3;
        } else if (v < 0.88) { // the trail: dotted, brighter where they have walked
          const d = r1[i], [px, py] = at(d);
          x = px + (r3[i] - 0.5) * 0.012; y = py + (r2[i] - 0.5) * 0.012;
          const dot = fract(d * 70) < 0.5 ? 1 : 0.25, walked = d < prog ? 1 : 0;
          c = walked ? K6 : K4; b = dot * (0.2 + 0.55 * walked);
        } else { // the star on the summit
          const th = r1[i] * TAU, k5 = floor(r2[i] * 10), ang = PI / 2 + k5 * PI / 5, ang2 = PI / 2 + (k5 + 1) * PI / 5;
          const ra = k5 % 2 ? 0.035 : 0.08, rb = k5 % 2 ? 0.08 : 0.035, f = r3[i];
          const sx = TOP[0], sy = TOP[1] + 0.13, glowR = 0.25 * pow(r4[i], 1.5);
          if (r0[i] < 0.96) { x = sx + (ra * cos(ang) * (1 - f) + rb * cos(ang2) * f); y = sy + (ra * sin(ang) * (1 - f) + rb * sin(ang2) * f); b = 0.35 + 0.8 * top; c = K6; }
          else { x = sx + glowR * cos(th); y = sy + glowR * sin(th); b = 0.5 * top * (1 - glowR / 0.25); c = K4; }
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
      // the climber
      const [fx, fy, dir] = at(prog), moving = prog < 0.999 ? 1 : 0;
      const ph = lt * 5, sw = 0.35 * sin(ph) * moving, lift = top;
      const fig = [
        { k: 'circ', x: 0.015, y: 0.115, rx: 0.022, c: K6, b: 1.2, fill: 0.3 },
        { k: 'line', x1: 0.01, y1: 0.09, x2: 0, y2: 0.04, w: 0.018, c: K6, b: 1.1 },
        { k: 'line', x1: 0, y1: 0.04, x2: 0.035 * sin(sw), y2: 0.04 - 0.04 * cos(sw), w: 0.015, c: K6, b: 1.1 },
        { k: 'line', x1: 0, y1: 0.04, x2: -0.035 * sin(sw), y2: 0.04 - 0.04 * cos(sw), w: 0.015, c: K6, b: 1.1 },
        { k: 'line', x1: 0.008, y1: 0.08, x2: 0.03 - 0.01 * lift, y2: 0.05 + 0.08 * lift + 0.01 * sin(ph), w: 0.013, c: K6, b: 1.1 },
        { k: 'line', x1: 0.008, y1: 0.08, x2: -0.02 + 0.01 * lift, y2: 0.055 + 0.075 * lift - 0.01 * sin(ph), w: 0.013, c: K6, b: 1.1 },
      ];
      drawParts(o, nF, r, place(fig, { x: fx, y: fy, s: 1.5, fx: dir }), nM);
      warmUp(o, n, p.warm);
    },
  },

  yearturn: {
    describe: 'A tree turning through the seasons again and again: spring blossom, summer green, autumn leaves turning orange and falling, bare winter branches in the snow, then blossom again, while a sun and moon circle slowly behind it. every is the seconds each season lasts. Seasons, time turning fast, "nothing feels like it will last", change.',
    params: { every: 3, start: 0.4, size: 1, warm: 0 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, G = -0.66;
      const sY = lt / p.every + p.start, s = sY - 4 * floor(sY / 4);
      const winter = smooth(2.75, 3.05, s) * (1 - smooth(3.55, 3.9, s));
      const sway = 0.03 * sin(lt * 0.9) + 0.01 * sin(lt * 2.1);
      const crown = [[0, 0.3, 0.36], [-0.3, 0.18, 0.26], [0.3, 0.2, 0.27], [-0.15, 0.48, 0.24], [0.17, 0.48, 0.24]];
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, sz = 0.55 + 0.7 * r4[i];
        if (v < 0.05) { // the ground
          x = (r1[i] * 2 - 1) * A; y = G - r2[i] * 0.35; c = winter > 0.5 && r3[i] < winter ? K6 : K1 + 0.1 * r3[i]; b = (r2[i] < 0.08 ? 0.5 : 0.12) * (c === K6 ? 0.7 : 1);
        } else if (v < 0.2) { // trunk and branches, with snow on them in winter
          const u = r1[i];
          if (r2[i] < 0.6) { const wd = 0.09 - 0.045 * u; x = (r3[i] - 0.5) * wd + sway * u * u; y = G + u * 0.85; }
          else {
            const k = floor(r3[i] * 4), ang = [2.3, 0.85, 1.9, 1.25][k], L = [0.32, 0.34, 0.24, 0.24][k], by = [-0.03, 0, 0.1, 0.12][k];
            x = cos(ang) * L * u + sway * 0.6; y = by + sin(ang) * L * u;
          }
          const snowy = winter * (r4[i] < 0.35 ? 1 : 0);
          c = snowy > 0.5 ? K6 : K1 + 0.1; b = 0.45 + 0.3 * r4[i] + 0.3 * snowy;
        } else if (v < 0.86) { // leaves: they turn, fall, lie on the ground and grow back
          const q = hash(i * 0.731 + 3), k = floor(r1[i] * crown.length), [cx, cy, cr] = crown[k];
          const rho = sqrt(r2[i]), th = r3[i] * TAU;
          const lx = cx + cr * rho * cos(th) + sway * (1.2 + cy) + 0.01 * sin(t * 2 + r4[i] * 20), ly = cy + cr * rho * sin(th) * 0.85;
          const gx = cx * 1.6 + (r3[i] - 0.5) * 1.3, gy = G - 0.02 - r2[i] * 0.08;
          const fall = smooth(2.15 + 0.6 * q, 2.6 + 0.6 * q, s), grow = smooth(3.5 + 0.2 * q, 3.75 + 0.22 * q, s), gone = fall * (1 - grow);
          const fy = gone * gone; // falls slowly at first, then drops
          x = lx + (gx - lx) * gone + 0.08 * sin(gone * PI * 3 + q * 9) * sin(gone * PI); y = ly + (gy - ly) * fy;
          const si = s + (q - 0.5) * 0.4, season = ((floor(si) % 4) + 4) % 4;
          if (season === 0) { c = r4[i] > 0.5 ? K6 : K2; b = 0.3 + 0.55 * pow(rho, 2); }
          else if (season === 1) { c = r4[i] > 0.9 ? K3 : K1 + (K2 - K1) * r4[i]; b = 0.25 + 0.6 * pow(rho, 2.2); }
          else if (season === 2) { c = r4[i] < 0.65 ? K5 : r4[i] < 0.85 ? K6 : K2; b = 0.3 + 0.55 * pow(rho, 2); }
          else { c = K6; b = 0.18; }
          if (gone > 0.98 && season === 3) { c = K6; b = 0.2; }
        } else if (v < 0.94) { // snowflakes in winter
          const f = fract(r2[i] + lt * 0.06);
          x = (r1[i] * 2 - 1) * A + 0.04 * sin(lt * 0.8 + r3[i] * 20); y = 1.1 - f * 2.2;
          c = K6; b = winter * (0.25 + 0.35 * r3[i]);
        } else { // sun and moon circling slowly behind the tree
          const a = (sY / 4) * TAU + PI / 2, moon = r1[i] < 0.4, ang = moon ? a + PI : a;
          const ox = 1.15 * min(A, 1.5) * cos(ang), oy = 0.1 + 0.75 * sin(ang), R = moon ? 0.06 : 0.09;
          const th = r2[i] * TAU, rho = r3[i] < 0.4 ? 1 : sqrt(r3[i]);
          x = ox + R * rho * cos(th); y = oy + R * rho * sin(th);
          c = moon ? K4 : K6; b = (0.25 + 0.4 * (1 - rho)) * smooth(-0.6, -0.2, oy);
        }
        o.x[i] = x * S; o.y[i] = y * S + (1 - S) * G; o.c[i] = c; o.b[i] = b; o.s[i] = sz;
      }
      warmUp(o, n, p.warm);
    },
  },

  fire: {
    describe: 'A campfire of crossed logs with tall flickering flames and sparks drifting up into the night. path:true moves the fire to the left and lets a glowing trail of embers grow out of it, winding away to the horizon over grow seconds (a new way). Fire, flames, "sparks a flame", "lighting up a brand new way", endings and beginnings.',
    params: { path: false, grow: 6, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, X = p.path ? -0.6 * min(A, 1.6) / 1.6 : 0, Y = p.path ? -0.5 : -0.42;
      const prog = p.path ? smooth(0, p.grow, lt) : 0;
      const VX = 0.55 * min(A, 1.6) / 1.6, VY = 0.02;
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.42) { // flames: hot cream at the base, orange tips
          const NT = 9, k = floor(r1[i] * NT), xk = ((k + 0.5) / NT - 0.5) * 0.42 * S;
          const edge = 1 - abs((k + 0.5) / NT - 0.5) * 1.4;
          const hk = edge * (0.6 + 0.4 * (0.5 + 0.5 * sin(lt * (1.1 + 0.4 * hash(k)) + k * 2.3)));
          const f = fract(r2[i] + lt * (0.7 + 0.35 * r3[i]));
          const wid = 0.03 * S * pow(1 - f, 0.9) * (0.5 + 0.5 * edge);
          x = X + xk * (1 - 0.6 * f) + (r4[i] - 0.5) * 2 * wid + 0.05 * f * f * sin(lt * 1.9 + k * 1.7);
          y = Y + 0.02 + f * 0.62 * S * hk;
          c = 0.98 - 0.15 * f; b = (1 - f) * (0.6 + 0.5 * r3[i]) * smooth(0, 0.05, f); s = 0.6 + 0.9 * (1 - f) * r4[i];
        } else if (v < 0.52) { // logs
          const k = r1[i] < 0.5 ? -1 : 1, u = r2[i] * 2 - 1;
          x = X + u * 0.28 * S; y = Y - 0.02 + k * u * 0.06 * S + (r3[i] - 0.5) * 0.05 * S;
          c = K5; b = 0.15 + 0.35 * pow(0.5 + 0.5 * sin(t * 0.8 + r4[i] * 30), 3);
        } else if (v < 0.6) { // warm light on the ground
          const th = r1[i] * TAU, rho = sqrt(r2[i]);
          x = X + 0.7 * S * rho * cos(th); y = Y - 0.04 + 0.12 * S * rho * sin(th);
          c = K5; b = 0.18 * (1 - rho);
        } else if (v < 0.7 || (!p.path && v < 0.88)) { // sparks
          const f = fract(r2[i] + lt * (0.12 + 0.12 * r3[i]));
          x = X + (r1[i] - 0.5) * 0.3 * S + 0.15 * f * sin(lt * 0.6 + r4[i] * 20) + (p.path ? 0.5 * f * f : 0);
          y = Y + 0.15 + f * 1.4;
          c = K5 + (K6 - K5) * r3[i]; b = (1 - f) * 0.9 * (0.5 + 0.5 * sin(t * 4 + r0[i] * 80));
        } else if (v < 0.88) { // the new path of embers, winding away to the horizon
          const u = r1[i], shown = smooth(u - 0.05, u, prog);
          const cx = X + 0.15 + (VX - X - 0.15) * u + 0.28 * (1 - u) * sin(u * TAU * 1.1), cy = Y - 0.06 + (VY - Y + 0.06) * pow(u, 0.8);
          const w = 0.14 * pow(1 - u, 1.3) + 0.008;
          const side = r2[i] < 0.7 ? (r3[i] < 0.5 ? -1 : 1) : (r3[i] * 2 - 1);
          x = cx + side * w; y = cy + (r4[i] - 0.5) * 0.01;
          const flow = pow(0.5 + 0.5 * sin(u * 60 - lt * 3), 4);
          c = K5 + (K6 - K5) * flow; b = shown * (abs(side) > 0.95 ? 0.55 + 0.6 * flow : 0.15 + 0.2 * flow) * (1 - 0.5 * u);
        } else { // night sky
          x = (r1[i] * 2 - 1) * A; y = -0.05 + r2[i] * 1.1;
          c = r3[i] < 0.8 ? K6 : K4; b = 0.03 + 0.3 * pow(0.5 + 0.5 * sin(t * (0.4 + r3[i]) + r4[i] * 50), 3);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  reshape: {
    describe: 'One glowing shape that keeps dissolving into drifting dust and re-forming as something new: shapes picks the list, from seed, circle, leaf, butterfly, heart, flame, star and spiral. every is the seconds per shape. Change, transformation, "rearranges", "changing shape", becoming someone new.',
    params: { shapes: ['seed', 'leaf', 'butterfly', 'heart', 'flame', 'star'], every: 3.5, size: 1, warm: 0 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const list = Array.isArray(p.shapes) && p.shapes.length ? p.shapes : [String(p.shapes)];
      const ph = lt / p.every, k = floor(ph), f = ph - k;
      const tr = smooth(0.6, 1, f), dis = sin(PI * tr);
      const a1 = SHAPES[list[k % list.length]] || SHAPES.circle, a2 = SHAPES[list[(k + 1) % list.length]] || SHAPES.circle;
      const S = p.size * (1 + 0.025 * sin(lt * 1.2)), rot = 0.06 * sin(lt * 0.35);
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.86) {
          const u = r1[i], out = v < 0.5, rho = out ? 1 + (r3[i] - 0.5) * 0.03 : pow(r3[i], 0.6);
          const [x1, y1] = a1.at(u, lt), [x2, y2] = a2.at(u, lt);
          x = (x1 + (x2 - x1) * tr) * rho; y = (y1 + (y2 - y1) * tr) * rho;
          // dissolve: drift out into dust and come back together
          const dx = (r2[i] - 0.5) * 0.9 + 0.25 * sin(r4[i] * 40 + lt * 0.5), dy = (r3[i] - 0.5) * 0.7 + 0.18;
          x += dis * dx; y += dis * dy;
          const xr = x * cos(rot) - y * sin(rot), yr = x * sin(rot) + y * cos(rot);
          x = xr * S; y = 0.05 + yr * S;
          c = a1.c + (a2.c - a1.c) * tr;
          b = (out ? 0.85 : 0.22 + 0.3 * rho) * (1 - 0.45 * dis);
        } else { // dust motes all around
          const ff = fract(r2[i] + lt * 0.015);
          x = (r1[i] * 2 - 1) * A + 0.05 * sin(lt * 0.3 + r3[i] * 20); y = -1.05 + ff * 2.1;
          c = K4; b = 0.1 * sin(PI * ff) * (0.5 + 0.5 * sin(t * (0.5 + r3[i]) + r4[i] * 40)) * (1 + 2 * dis);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
      warmUp(o, n, p.warm);
    },
  },

  // ---------- mellow lounge scenes (added for Coconut Lounge) ----------
  cocktail: {
    describe: 'A margarita glass with a salted rim, a lime wedge, a straw and a little paper umbrella, glowing in a soft neon haze. sun:true sets a sun slowly sinking into the glass and melting into a golden drink over sinkTime seconds. Cocktails, "melting in a glass", salt and lime, umbrella drinks, sipping slow.',
    params: { sun: false, sinkTime: 8, umbrella: true, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, RIM = 0.22;
      const melt = p.sun ? smooth(0, p.sinkTime, lt) : 1;
      const parts = [
        Ln(-0.44, RIM, 0.44, RIM, 0.018, K6), Ln(-0.44, RIM, -0.12, -0.02, 0.018, K6), Ln(0.44, RIM, 0.12, -0.02, 0.018, K6),
        Ln(-0.12, -0.02, -0.03, -0.08, 0.016, K6), Ln(0.12, -0.02, 0.03, -0.08, 0.016, K6),
        Ln(0, -0.08, 0, -0.5, 0.025, K6), Ci(0, -0.52, 0.22, 0.04, K6, { fill: 0.4 }),
        Ln(0.08, 0.02, 0.3, 0.6, 0.016, K3, { b: 0.9 }),
        Ci(0.4, RIM + 0.01, 0.11, 0.11, K2, { half: true, fill: 0.4, rot: -0.6 }),
      ];
      for (let k = 0; k < 15; k++) parts.push(Ci(-0.42 + k * 0.06, RIM + 0.012, 0.012, 0.012, K6, { fill: 0.9, b: 1.2, wt: 0.025 }));
      for (let k = 0; k < 3; k++) { const a = -0.6 + (k + 1) * PI / 4; parts.push(Ln(0.4, RIM + 0.01, 0.4 + 0.1 * cos(a), RIM + 0.01 + 0.1 * sin(a), 0.006, K2, { wt: 0.03, rot: 0 })); }
      if (p.umbrella) {
        const sw = 0.03 * sin(lt * 0.7);
        parts.push(Ln(-0.18, 0.05, -0.38 + sw, 0.55, 0.01, K6, { b: 0.8 }),
          Tr(-0.62 + sw, 0.5, -0.38 + sw, 0.64, -0.14 + sw, 0.5, K3, { fill: 0.55 }),
          Ln(-0.38 + sw, 0.64, -0.5 + sw, 0.5, 0.006, K6, { b: 0.6 }), Ln(-0.38 + sw, 0.64, -0.26 + sw, 0.5, 0.006, K6, { b: 0.6 }));
        for (let k = 0; k < 4; k++) parts.push(Ac(-0.56 + sw + k * 0.12, 0.5, 0.06, 0.025, PI, TAU, 0.008, K3, { wt: 0.05 }));
      }
      const nG = floor(n * 0.5);
      drawParts(o, nG, r, place(parts, { s: S, y: -0.05 }));
      const level = 0.25 + 0.75 * melt; // liquid fill height inside the bowl (0..1)
      for (let i = nG; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.6 + 0.7 * r4[i];
        if (v < 0.3) { // liquid in the bowl
          const hh = level * r3[i], half = 0.12 + (0.32 / 0.24) * (hh * 0.24) * 1;
          y = -0.02 + hh * 0.24 * (RIM + 0.02) / 0.24; x = (r1[i] - 0.5) * 2 * (0.12 + (y + 0.02) / (RIM + 0.02) * 0.32) * 0.95;
          c = p.sun ? K4 + (K5 - K4) * melt : K4; b = 0.25 + 0.35 * r2[i] + (abs(y - (-0.02 + level * (RIM + 0.02))) < 0.01 ? 0.5 : 0);
          void half;
        } else if (v < 0.58 && p.sun) { // the sun, sinking and melting into the glass
          const rho = sqrt(r2[i]), th = r1[i] * TAU, R = 0.24 * (1 - 0.35 * melt);
          const cy = 0.62 - 0.48 * melt;
          x = R * rho * cos(th); y = cy + R * rho * sin(th);
          c = K5 + (K6 - K5) * (1 - rho); b = 0.5 + 0.5 * (1 - rho) + (rho > 0.95 ? 0.3 : 0);
          if (y < RIM) { // melted: drips falling into the drink
            const f = fract(r3[i] + lt * 0.35);
            x *= 0.6; y = RIM - f * 0.2; b *= 0.5 * (1 - f);
          }
        } else { // neon haze
          x = (r1[i] * 2 - 1) * A * 1.05 + 0.06 * sin(lt * 0.15 + r3[i] * 20); y = (r3[i] * 2 - 1) * 1.05 + 0.05 * sin(lt * 0.12 + r1[i] * 30);
          const tw = 0.5 + 0.5 * sin(t * (0.5 + r2[i]) + r4[i] * 40);
          c = r2[i] < 0.5 ? K3 : K2; b = 0.05 + 0.16 * tw * tw; s *= 1.2;
        }
        o.x[i] = x * S; o.y[i] = y * S - 0.05; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  flipflops: {
    describe: 'A pair of flip-flops seen from above on golden sand, tapping gently one after the other to a mellow groove, with foamy waves washing in at the top. Flip-flops, sandals, sandy feet, beach, "tapping to a groove".',
    params: { speed: 1, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const parts = [];
      for (const sd of [-1, 1]) {
        const tap = max(0, sin(lt * 2.2 * p.speed + (sd > 0 ? PI : 0)));
        const sc = 1 + 0.07 * tap, x0 = sd * 0.25, y0 = -0.1 + 0.03 * tap;
        const ff = [
          Ci(0, 0.17, 0.14, 0.2, sd > 0 ? K3 : K4, { fill: 0.45 }), Ci(0, -0.2, 0.12, 0.2, sd > 0 ? K3 : K4, { fill: 0.45 }),
          Ln(0, 0.24, -0.12, 0.02, 0.03, K2), Ln(0, 0.24, 0.12, 0.02, 0.03, K2), Ci(0, 0.25, 0.022, 0.022, K6, { fill: 0.8 }),
        ];
        parts.push(...place(ff, { x: x0, y: y0, s: sc * p.size, rot: sd * 0.12, fx: sd }));
      }
      const nP = floor(n * 0.5);
      drawParts(o, nP, r, parts);
      for (let i = nP; i < n; i++) {
        let x = (r1[i] * 2 - 1) * A * 1.05, y, c, b, s = 0.5 + 0.6 * r4[i];
        const shore = 0.55 + 0.06 * sin(x * 2.5 + t * 0.4) - 0.07 * (0.5 + 0.5 * sin(lt * 0.6));
        if (r0[i] < 0.3) { // sea and foam
          y = shore + pow(r3[i], 1.5) * (1.1 - shore);
          const foam = y - shore < 0.025;
          c = foam ? K6 : K2; b = foam ? 0.7 : 0.12 + 0.18 * (0.5 + 0.5 * sin(x * 14 + y * 20 - t));
        } else { // sand
          y = -1.05 + r3[i] * (shore + 1.05);
          c = K5; b = 0.1 + 0.2 * r2[i];
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  clock: {
    describe: 'A round wall clock whose hands slow down and stop, then the whole clock dissolves into drifting glitter and fades away (from fadeAt seconds after the scene starts). "No clocks on the wall", no hurry, time stands still, letting time go.',
    params: { fadeAt: 2.5, size: 1 },
    fill(o, n, { lt, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const slow = 1 - Math.exp(-lt / 1.2); // hands spin, slow down and stop
      const am = PI / 2 - 2.2 * slow * TAU / 2, ah = PI / 2 - 0.9 - 0.4 * slow;
      const parts = [Ci(0, 0, 0.45, 0.45, K5, { fill: 0.04 }), Ci(0, 0, 0.42, 0.42, K3, { fill: 0.02, b: 0.5 }), Ci(0, 0, 0.025, 0.025, K6, { fill: 0.8 }),
        Ln(0, 0, 0.32 * cos(am), 0.32 * sin(am), 0.016, K6), Ln(0, 0, 0.21 * cos(ah), 0.21 * sin(ah), 0.024, K6)];
      for (let k = 0; k < 12; k++) { const a = k / 12 * TAU, l = k % 3 ? 0.04 : 0.07; parts.push(Ln(0.38 * cos(a), 0.38 * sin(a), (0.38 - l) * cos(a), (0.38 - l) * sin(a), k % 3 ? 0.01 : 0.018, K5, { wt: 0.05 })); }
      drawParts(o, n, r, place(parts, { s: p.size, y: 0.05 }));
      const f = smooth(p.fadeAt, p.fadeAt + 4, lt);
      if (f > 0) for (let i = 0; i < n; i++) {
        const k = f * (0.4 + 0.6 * r3[i]);
        o.x[i] += k * ((r1[i] - 0.5) * 0.9 + 0.15 * sin(lt * 0.7 + r2[i] * 20));
        o.y[i] += k * (0.25 + 0.6 * r2[i]);
        o.b[i] *= 1 - 0.85 * f;
      }
    },
  },

  clink: {
    describe: 'Two glasses with ice and a lime slice gliding together and clinking, a soft sparkle ring spreading from where they touch, then drifting apart and back again every period seconds. Clinking glasses, cheers, "raise your glass", toasts, friends.',
    params: { period: 4, size: 1 },
    fill(o, n, { lt, r, p }) {
      const ph = 0.5 - 0.5 * cos(lt * TAU / p.period), touch = pow(ph, 4);
      const parts = [];
      for (const sd of [-1, 1]) {
        const g = [
          Ln(-0.13, 0.25, -0.1, -0.25, 0.016, K6), Ln(0.13, 0.25, 0.1, -0.25, 0.016, K6), Ln(-0.1, -0.25, 0.1, -0.25, 0.02, K6),
          Ac(0, 0.25, 0.13, 0.025, 0, TAU, 0.01, K6, { b: 0.7 }),
          Rb(0, -0.25, 0.2, 0.32, sd < 0 ? K4 : K3, { fill: 0.7, b: 0.7 }), Ln(-0.115, 0.07, 0.115, 0.07, 0.012, K5, { b: 1 }),
          Rb(-0.04, -0.05, 0.07, 0.07, K6, { fill: 0.3, b: 0.6, rot: 0.3 }), Rb(0.04, -0.13, 0.07, 0.07, K6, { fill: 0.3, b: 0.6, rot: -0.2 }),
          Ci(sd * 0.1, 0.27, 0.05, 0.05, K2, { fill: 0.4 }),
        ];
        parts.push(...place(g, { x: sd * p.size * (0.42 - 0.22 * ph), y: -0.05 + 0.08 * ph, s: p.size, rot: -sd * 0.28 * ph, fx: sd }));
      }
      const R = 0.05 + 0.35 * fract(lt / p.period + 0.5) ;
      for (let k = 0; k < 10; k++) { const a = k / 10 * TAU; parts.push(Ci(R * cos(a), 0.06 + 0.24 * p.size + R * sin(a), 0.012, 0.012, K6, { fill: 0.9, b: 1.3 * touch + 0.6 * (1 - smooth(0, 0.35, R)) * 0, wt: 0.03 })); }
      parts.push(Ci(0, 0.06 + 0.24 * p.size, 0.03, 0.03, K6, { fill: 0.8, b: 1.4 * touch, wt: 0.05 }));
      drawParts(o, n, r, parts);
    },
  },

  band: {
    describe: 'A little barefoot band on the sand under a string of party lights: a guitar player, a drummer on two hand drums and a maraca player, all swaying gently. Bands, live music, "barefoot band", beach party, playing music.',
    params: { size: 1, speed: 1 },
    fill(o, n, { lt, A, r, p }) {
      const G = -0.55, sp = p.speed, parts = [];
      const person = (x, sway, hands, seated = false, c = K5) => {
        const hip = [x + sway, seated ? G + 0.24 : G + 0.36], neck = [hip[0] + sway * 0.5, hip[1] + 0.3], head = [neck[0], neck[1] + 0.1];
        const q = [Ln(hip[0], hip[1], neck[0], neck[1], 0.06, c), Ci(head[0], head[1], 0.065, 0.07, c, { fill: 0.5 })];
        const feet = seated ? [[x - 0.12, G + 0.02], [x + 0.18, G + 0.02]] : [[x - 0.09, G + 0.02], [x + 0.09, G + 0.02]];
        for (const [fx, fy] of feet) {
          const knee = seated ? [(hip[0] + fx) / 2 + 0.06, hip[1] + 0.04] : [(hip[0] + fx) / 2, (hip[1] + fy) / 2 + 0.01];
          q.push(Ln(hip[0], hip[1], knee[0], knee[1], 0.045, c), Ln(knee[0], knee[1], fx, fy, 0.04, c), Ci(fx + 0.025, fy, 0.035, 0.016, K6, { fill: 0.7, wt: 0.03 }));
        }
        for (const hd of hands) {
          const el = [(neck[0] + hd[0]) / 2, (neck[1] - 0.05 + hd[1]) / 2 - 0.05];
          q.push(Ln(neck[0], neck[1] - 0.03, el[0], el[1], 0.035, c), Ln(el[0], el[1], hd[0], hd[1], 0.032, c));
        }
        return q;
      };
      // guitar player
      const gx = -0.6 * min(1, A / 1.2), gs = 0.02 * sin(lt * 1.3 * sp), hy = G + 0.42;
      parts.push(...person(gx, gs, [[gx + 0.02 + gs + 0.02 * sin(lt * 4 * sp), hy], [gx + 0.3 + gs, hy + 0.12]]));
      parts.push(Ci(gx + 0.02 + gs, hy - 0.02, 0.11, 0.08, K4, { fill: 0.5, rot: 0.35 }), Ci(gx + 0.02 + gs, hy - 0.02, 0.025, 0.025, K1, { fill: 0.9 }), Ln(gx + 0.1 + gs, hy + 0.02, gx + 0.36 + gs, hy + 0.14, 0.022, K4));
      // drummer on a box with two hand drums
      const dx = 0, ds = 0.012 * sin(lt * 1.1 * sp + 1);
      const t1 = 0.035 * max(0, sin(lt * 3.2 * sp)), t2 = 0.035 * max(0, sin(lt * 3.2 * sp + PI));
      parts.push(Rb(dx - 0.05, G, 0.16, 0.22, K1 + 0.1, { fill: 0.5 }));
      parts.push(Rb(dx + 0.26, G, 0.09, 0.3, K3, { fill: 0.45 }), Ci(dx + 0.26, G + 0.3, 0.045, 0.014, K6, { fill: 0.4 }), Rb(dx + 0.38, G, 0.1, 0.25, K4, { fill: 0.45 }), Ci(dx + 0.38, G + 0.25, 0.05, 0.015, K6, { fill: 0.4 }));
      parts.push(...person(dx - 0.05, ds, [[dx + 0.26, G + 0.32 + t1], [dx + 0.38, G + 0.27 + t2]], true));
      // maraca player
      const mx = 0.75 * min(1, A / 1.2), ms = 0.03 * sin(lt * 1.2 * sp + 2);
      const m1 = [mx - 0.18 + ms, G + 0.82 + 0.03 * sin(lt * 5 * sp)], m2 = [mx + 0.18 + ms, G + 0.8 + 0.03 * sin(lt * 5 * sp + PI)];
      parts.push(...person(mx, ms, [m1, m2]));
      for (const [hx2, hy2] of [m1, m2]) parts.push(Ci(hx2, hy2 + 0.05, 0.035, 0.045, K3, { fill: 0.6 }), Ln(hx2, hy2, hx2, hy2 + 0.02, 0.01, K6, { wt: 0.02 }));
      // string of lights and the sand
      for (let k = 0; k <= 22; k++) { const u = k / 22, x = (u * 2 - 1) * A * 0.95, y = 0.72 - 0.14 * sin(PI * u); parts.push(Ci(x, y, 0.016, 0.016, [K3, K2, K5][k % 3], { fill: 0.9, b: 1.2, wt: 0.03 })); }
      parts.push(Ln(-A * 1.05, G - 0.005, A * 1.05, G - 0.005, 0.01, K5, { b: 0.5, wt: 0.4 }));
      const nP = floor(n * 0.85);
      drawParts(o, nP, r, place(parts, { s: p.size }));
      const [r0, r1, r2, r3, r4] = r;
      for (let i = nP; i < n; i++) { o.x[i] = (r1[i] * 2 - 1) * A * 1.05; o.y[i] = G - 0.02 - pow(r3[i], 1.3) * 0.5; o.c[i] = K5; o.b[i] = 0.08 + 0.2 * r2[i]; o.s[i] = 0.5 + 0.6 * r4[i]; }
    },
  },

  neonsign: {
    describe: 'A glowing neon sign with a little neon palm tree: the words of lines (for example ["COCONUT", "LOUNGE"]) in neon tubes inside a rounded frame, humming softly in a pink and mint haze. Signs, names of places, "welcome to ...", neon, nightlife. Keep each line under about 10 letters.',
    params: { lines: ['COCONUT', 'LOUNGE'], size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const L = (Array.isArray(p.lines) ? p.lines : [String(p.lines)]).slice(0, 3).map((s) => sampleText(String(s)));
      let W = min(A * 0.85, 1.6) * p.size;
      const lineH = 0.32 * p.size;
      const H = L.length * lineH + 0.12 * p.size, X0 = 0.12 * p.size;
      const sc = L.map((T) => min(lineH * 1.05, (W - 0.4 * p.size) / (2 * T.half + 1e-6)));
      W = max(...L.map((T, k) => 2 * T.half * sc[k])) + 0.4 * p.size; // frame hugs the words
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.6 + 0.6 * r4[i];
        if (v < 0.55) { // letters
          const li = min(L.length - 1, floor(r1[i] * L.length)), T = L[li], k = floor(r2[i] * T.count) * 2;
          x = X0 + T.pts[k] * sc[li] + (r3[i] - 0.5) * 0.006; y = H / 2 - 0.06 * p.size - (li + 0.5) * lineH + T.pts[k + 1] * sc[li];
          c = li % 2 ? K2 : K3; b = 0.95 + 0.1 * sin(t * 0.8 + li);
        } else if (v < 0.78) { // rounded frame
          const u = r1[i], hw = W / 2 + 0.06, hh = H / 2 + 0.04, R = 0.08, per = 2 * (2 * hw + 2 * hh);
          let d = u * per;
          if (d < 2 * hw) { x = -hw + d; y = hh; } else if ((d -= 2 * hw) < 2 * hh) { x = hw; y = hh - d; } else if ((d -= 2 * hh) < 2 * hw) { x = hw - d; y = -hh; } else { d -= 2 * hw; x = -hw; y = -hh + d; }
          if (abs(x) > hw - R && abs(y) > hh - R) { const cx = Math.sign(x) * (hw - R), cy = Math.sign(y) * (hh - R), a = Math.atan2(y - cy, x - cx); x = cx + R * cos(a); y = cy + R * sin(a); }
          x += (r3[i] - 0.5) * 0.006; c = K5; b = 0.75;
        } else if (v < 0.88) { // neon palm on the left
          const px = -W / 2 + 0.06 * p.size, py = -H / 2 + 0.04, sw = 0.02 * sin(lt * 0.9), th = H * 0.72;
          if (r1[i] < 0.3) { const u = r2[i]; x = px + 0.05 * u * u + sw * u; y = py + th * u; c = K4; }
          else { const k = floor(r2[i] * 7), a = PI * (0.02 + k * 0.16), u = r3[i], tx = px + 0.05 + sw, ty = py + th; x = tx + cos(a) * 0.15 * u * p.size; y = ty + sin(a) * 0.08 * u - 0.09 * u * u; c = K2; }
          b = 1;
        } else { // haze
          x = (r1[i] * 2 - 1) * A * 1.05 + 0.04 * sin(lt * 0.2 + r2[i] * 9); y = (r3[i] * 2 - 1) * 1.05;
          const near = Math.exp(-(x * x) / (W * W) - (y * y) / (H * H * 1.5));
          c = r2[i] < 0.5 ? K3 : K2; b = 0.04 + 0.2 * near;
        }
        o.x[i] = x; o.y[i] = y + 0.05; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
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

  roadmap: {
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
        shed.push(...place(tuneParts(K5 + 0.17 * (k % 2), sin(PI * f) * 1.1), { x, y, s: 1.1, rot: 0.25 * sin(f * TAU + k) }));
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
        parts.push(...place(tuneParts(K5 + 0.17 * (k % 2), sin(PI * f)), { x, y, s: 1, rot: 0.25 * sin(f * TAU + k) }));
      }
      drawParts(o, n - nb, r, place(parts, { x: 0, y: -0.05, s: 1.15 * S, rot: 0.04 * sin(lt * 1.2) }), nb);
    },
  },

  pintclink: {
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

  dustboots: {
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


  // ---------- Escape to the Coconut Lounge: hectic neon city, then the lounge at night ----------
  traffic: {
    describe: 'A neon city street at night in perspective: headlights racing towards you on the left and red tail lights streaking away on the right, leaving long light trails, dashed lane lines rushing past and tall towers full of lit windows and neon signs on the horizon. Racing, rush hour, city lights, traffic, "the fast world". speed slows it down (0.2) or speeds it up (1.5).',
    params: { speed: 1, size: 1 },
    fill(o, n, { t, lt, A, r, p, audio }) {
      const [r0, r1, r2, r3, r4] = r;
      const H = -0.02, spd = p.speed;
      const depthY = (d) => H - (H + 1.08) * d;
      const latX = (lat, d) => lat * (0.035 + 1.45 * d);
      const nRoad = floor(n * 0.14), nCar = floor(n * 0.36), nTow = floor(n * 0.36);
      // road edges, centre line and rushing lane dashes
      for (let i = 0; i < nRoad; i++) {
        const d = pow(r1[i], 0.8), k = r0[i];
        let lat, c, b;
        if (k < 0.3) { lat = r2[i] < 0.5 ? -1.05 : 1.05; c = 0.33; b = 0.35 + 0.4 * d; }
        else if (k < 0.5) { lat = (r2[i] < 0.5 ? -0.02 : 0.02); c = 0.83; b = 0.25 + 0.35 * d; }
        else {
          lat = r2[i] < 0.5 ? -0.52 : 0.52; c = 1;
          const w = 1 / (d + 0.06);
          b = fract(w * 0.45 + lt * spd * 1.6) < 0.45 ? 0.25 + 0.35 * d : 0;
        }
        o.x[i] = latX(lat + (r3[i] - 0.5) * 0.02, d); o.y[i] = depthY(d) + (r4[i] - 0.5) * 0.004;
        o.c[i] = c; o.b[i] = b; o.s[i] = 0.5 + 0.9 * d;
      }
      // cars: pairs of lights with long trails
      const K = 36;
      for (let i = nRoad; i < nRoad + nCar; i++) {
        const k = floor(r1[i] * K), hk = hash(k * 7.3 + 1.1), lane = k % 4;
        const toward = lane < 2, lat0 = [-0.78, -0.3, 0.3, 0.78][lane];
        const f = fract(lt * spd * (0.16 + 0.1 * hk) + hash(k * 3.7));
        const d0 = toward ? pow(f, 2.2) : pow(1 - f, 2.2);
        const u = r2[i] * r2[i], tl = 0.45 * min(1.4, spd);
        const d = toward ? d0 * (1 - u * tl) : min(1.1, d0 * (1 + u * tl) + u * 0.02);
        const side = r3[i] < 0.5 ? -1 : 1;
        o.x[i] = latX(lat0 + side * 0.09 + (r4[i] - 0.5) * 0.015, d); o.y[i] = depthY(d) + 0.012 * (0.2 + d) + (r0[i] - 0.5) * 0.006 * (0.3 + d);
        o.c[i] = toward ? 1 - 0.12 * u : 0.5;
        o.b[i] = (toward ? 1 : 0.9) * pow(1 - r2[i], 1.6) * smooth(0, 0.04, d0) * (0.5 + 0.7 * d0);
        o.s[i] = 0.6 + 1.6 * d * (1 - 0.5 * r2[i]);
      }
      // towers with lit windows and neon signs on the horizon
      const T = 22, e = audio ? audio.energy : 0.5;
      let i0 = nRoad + nCar;
      for (let i = i0; i < i0 + nTow; i++) {
        const j = floor(r1[i] * T), hj = hash(j * 5.1 + 2);
        const w = 2.1 * A / T, x0 = -A * 1.05 + j * w + w * 0.08, ww = w * 0.84;
        const near = abs(x0 + ww / 2) < 0.35;
        const h = (near ? 0.18 : 0.3) + 0.6 * hj * (0.6 + 0.4 * abs(x0) / A);
        let x, y, c, b;
        if (r0[i] < 0.22) { // outline
          const per = 2 * h + ww, v = r2[i] * per;
          if (v < h) { x = x0; y = H + v; } else if (v < h + ww) { x = x0 + v - h; y = H + h; } else { x = x0 + ww; y = H + h - (v - h - ww); }
          c = 0.17 + 0.16 * hj; b = 0.45;
        } else if (r0[i] < 0.82) { // windows
          const cols = 4, rows = max(3, floor(h / 0.045));
          const cx = floor(r2[i] * cols), ry = floor(r3[i] * rows);
          const lit = hash(j * 31 + cx * 7 + ry * 13);
          x = x0 + (cx + 0.5) / cols * ww + (r4[i] - 0.5) * ww / cols * 0.4; y = H + (ry + 0.5) / rows * h + (r4[i] - 0.5) * 0.008;
          c = lit > 0.8 ? 0.83 : lit > 0.4 ? 0.33 : 0.17; b = lit > 0.4 ? 0.45 + 0.4 * hash(j + cx + ry * 3.3) : 0.08;
        } else { // neon sign: a vertical glowing bar on some towers, breathing slowly
          const sx = x0 + ww * (hj > 0.5 ? 0.15 : 0.85), sy = H + h * (0.35 + 0.4 * r2[i]);
          x = sx + (r3[i] - 0.5) * 0.012; y = sy;
          c = hj > 0.5 ? 0.5 : 0.33; b = (hj > 0.25 ? 0.7 : 0) * (0.75 + 0.25 * sin(t * 0.7 + j)) * (0.8 + 0.3 * e);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = 0.55 + 0.6 * r4[i];
      }
      i0 += nTow;
      for (let i = i0; i < n; i++) { // magenta city haze and a few stars
        const sky = r0[i] < 0.5;
        const tw = 0.5 + 0.5 * sin(t * (0.5 + r2[i]) + r3[i] * 40);
        o.x[i] = (r1[i] * 2 - 1) * A * 1.05;
        o.y[i] = sky ? H + 0.6 + r3[i] * 0.45 : H + pow(r3[i], 2) * 0.55;
        o.c[i] = sky ? 0.95 : 0.5; o.b[i] = sky ? 0.05 + 0.25 * tw * tw : 0.05 + 0.1 * (1 - r3[i]); o.s[i] = sky ? 0.5 + 0.4 * r4[i] : 1 + r4[i];
      }
    },
  },

  phone: {
    describe: 'A smartphone standing up, its screen glowing, notifications sliding in one after another and stacking up, with soft buzz ripples spreading from its sides as it sways. Buzzing phone, messages, inbox, emails, busy, "can\'t switch off". quiet:true turns it face-calm: dark screen with a little crescent moon and no buzzing ("the inbox waits till another dawn").',
    params: { quiet: false, size: 1, every: 0.9 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const Q = !!p.quiet, S = p.size;
      const W = 0.5, Hh = 1.0;
      const body = [
        Rb(0, -Hh / 2, W, Hh, K2, { fill: 0.05, b: 0.9, wt: 1.2 }),
        Rb(0, -Hh / 2 + 0.06, W - 0.06, Hh - 0.14, Q ? K1 : K2, { fill: 0.92, b: Q ? 0.18 : 0.32, wt: Q ? 1.3 : 0.9 }),
        Ln(-0.06, Hh / 2 - 0.035, 0.06, Hh / 2 - 0.035, 0.012, K5, { b: 0.6, wt: 0.05 }),
      ];
      const bars = [];
      for (let k = 0; k < 5; k++) {
        const ap = Q ? 0 : smooth(k * p.every, k * p.every + 0.6, lt);
        const y = 0.33 - k * 0.15 + (1 - ap) * 0.12;
        bars.push(Rb(0, y - 0.05, 0.4, 0.1, K6, { fill: 0.25, b: 0.55 * ap, wt: 0.22 }),
          Ci(-0.15, y, 0.03, 0.03, k % 2 ? K3 : K4, { fill: 0.7, b: 1.2 * ap, wt: 0.05 }),
          Ln(-0.09, y + 0.018, 0.15, y + 0.018, 0.01, K6, { b: 0.5 * ap, wt: 0.06 }),
          Ln(-0.09, y - 0.018, 0.08, y - 0.018, 0.01, K6, { b: 0.35 * ap, wt: 0.05 }));
      }
      if (Q) bars.push(Ac(0, 0.08, 0.09, 0.09, PI * 0.35, PI * 1.65, 0.03, K5, { b: 1.1, rot: -0.4, wt: 0.25 }));
      const rot = Q ? 0 : 0.045 * sin(lt * 4.2) * (0.6 + 0.4 * sin(lt * 0.9));
      const nP = floor(n * 0.72);
      drawParts(o, nP, r, place([...body, ...bars], { s: S, rot, x: 0, y: 0.02 }));
      for (let i = nP; i < n; i++) {
        if (!Q && r0[i] < 0.55) { // buzz ripples from both sides
          const side = r1[i] < 0.5 ? -1 : 1, f = fract(lt * 0.8 + floor(r3[i] * 3) / 3);
          const R = (0.33 + 0.25 * f) * S, a = (r2[i] - 0.5) * 0.9;
          o.x[i] = side * R * cos(a); o.y[i] = 0.02 + R * sin(a) * 1.3;
          o.c[i] = 0.5 + 0.17 * r4[i]; o.b[i] = 0.7 * (1 - f) * smooth(0, 0.15, f); o.s[i] = 0.6 + 0.6 * r4[i];
        } else {
          const tw = 0.5 + 0.5 * sin(t * (0.4 + r2[i]) + r0[i] * 50);
          o.x[i] = (r1[i] * 2 - 1) * A * 1.05; o.y[i] = (r3[i] * 2 - 1) * 1.05;
          o.c[i] = Q ? 0.9 : 0.33; o.b[i] = 0.03 + 0.17 * tw * tw; o.s[i] = 0.5 + 0.5 * r4[i];
        }
      }
    },
  },

  alarmclock: {
    describe: 'An alarm clock. fast:true gives it bells, and its hands race round while pages of a calendar fly past (deadlines, rushing, no time). melt (0..1) makes it melt slowly over the edge of a table like a dream, its hands stopping, with slow drips ("no clocks ticking", time stands still, timeless).',
    params: { fast: false, melt: 0, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, m = p.melt * smooth(0.2, 2.6, lt), fast = !!p.fast;
      const Y0 = -0.3, ex = 0.2, R = 0.34;
      const cx = m > 0 || p.melt > 0 ? 0.05 : 0, cy = p.melt > 0 ? Y0 + R + 0.03 : -0.02;
      const parts = [Ci(cx, cy, R, R, K5, { fill: 0.12, b: 1, wt: 1.6 }), Ci(cx, cy, R * 0.9, R * 0.9, K1, { fill: 0.9, b: 0.25, wt: 0.6 })];
      for (let k = 0; k < 12; k++) {
        const a = k / 12 * TAU, L = k % 3 ? 0.03 : 0.06;
        parts.push(Ln(cx + (R * 0.86) * sin(a), cy + (R * 0.86) * cos(a), cx + (R * 0.86 - L) * sin(a), cy + (R * 0.86 - L) * cos(a), 0.016, K6, { b: 0.9, wt: 0.03 }));
      }
      const stop = p.melt > 0 ? 1 : 0;
      const am = fast ? lt * 2.4 : stop ? 1.1 + 0.03 * lt : lt * TAU / 60 * 4 + 1.1;
      const ah = fast ? lt * 0.4 : stop ? 5.2 + 0.005 * lt : am / 12 + 5.2;
      parts.push(Ln(cx, cy, cx + 0.27 * sin(am), cy + 0.27 * cos(am), 0.02, K4, { b: 1.1, wt: 0.12 }),
        Ln(cx, cy, cx + 0.17 * sin(ah), cy + 0.17 * cos(ah), 0.03, K4, { b: 1.1, wt: 0.1 }),
        Ci(cx, cy, 0.025, 0.025, K6, { fill: 0.8, wt: 0.03 }));
      if (fast) {
        for (const s of [-1, 1]) parts.push(Ci(cx + s * 0.22, cy + 0.36, 0.1, 0.08, K4, { half: true, fill: 0.5, b: 0.9, wt: 0.2, rot: s * -0.5 }),
          Ln(cx + s * 0.2, cy - R + 0.02, cx + s * 0.27, cy - R - 0.08, 0.025, K5, { wt: 0.05 }));
        parts.push(Ln(cx, cy + R, cx, cy + R + 0.08, 0.02, K5, { wt: 0.03 }));
      }
      const nC = floor(n * 0.6);
      drawParts(o, nC, r, place(parts, { s: S }));
      if (m > 0) { // melt: flatten onto the table and droop over its edge
        for (let i = 0; i < nC; i++) {
          let x = o.x[i], y = o.y[i];
          y = Y0 + (y - Y0) * (1 - 0.5 * m) + 0.01;
          if (x > ex) { const dx = x - ex; y -= m * (2.2 * dx * dx + 1.1 * dx); x = ex + dx * (1 - 0.55 * m) + 0.04 * m * sin(dx * 9); }
          o.x[i] = x; o.y[i] = y;
        }
      }
      let i0 = nC;
      if (p.melt > 0) { // the table and slow drips
        const nT = floor(n * 0.16);
        for (let i = i0; i < i0 + nT; i++) {
          if (r0[i] < 0.75) { o.x[i] = -A * 1.05 + r1[i] * (ex + A * 1.05); o.y[i] = Y0 - (r0[i] < 0.35 ? 0 : r2[i] * 0.06); o.c[i] = 0.67; o.b[i] = r0[i] < 0.35 ? 0.55 : 0.15; }
          else { const k = floor(r1[i] * 4), f = fract(lt * 0.18 + k * 0.27); o.x[i] = ex + 0.04 + k * 0.035 * m; o.y[i] = Y0 - 0.25 * m - 0.05 * k * m - f * 0.6 + r2[i] * 0.03; o.c[i] = 0.83; o.b[i] = 0.6 * m * sin(PI * f); }
          o.s[i] = 0.6 + 0.6 * r4[i];
        }
        i0 += nT;
      } else if (fast) { // calendar pages flying past
        const nT = floor(n * 0.16);
        for (let i = i0; i < i0 + nT; i++) {
          const k = floor(r1[i] * 7), f = fract(lt * (0.12 + 0.05 * hash(k)) + hash(k * 9.1));
          const px = A * 1.2 - f * A * 2.4, py = -0.75 + 1.5 * hash(k * 4.3) + 0.15 * sin(f * 6 + k), rot = f * 3 + k;
          const u = (r2[i] - 0.5) * 0.16, v = (r3[i] - 0.5) * 0.2, edge = r0[i] < 0.6;
          const uu = edge ? (r2[i] < 0.5 ? (r3[i] < 0.5 ? -0.08 : 0.08) : u) : u, vv = edge ? (r2[i] < 0.5 ? v : (r3[i] < 0.5 ? -0.1 : 0.1)) : v;
          o.x[i] = px + uu * cos(rot) - vv * sin(rot); o.y[i] = py + uu * sin(rot) + vv * cos(rot);
          o.c[i] = edge ? 0.9 : (vv > 0.06 ? 0.5 : 0.95); o.b[i] = edge ? 0.45 : 0.15; o.s[i] = 0.6 + 0.4 * r4[i];
        }
        i0 += nT;
      }
      for (let i = i0; i < n; i++) {
        const tw = 0.5 + 0.5 * sin(t * (0.4 + r2[i]) + r0[i] * 50);
        o.x[i] = (r1[i] * 2 - 1) * A * 1.05 + 0.03 * sin(t * 0.2 + r3[i] * 9); o.y[i] = (r3[i] * 2 - 1) * 1.05;
        o.c[i] = 0.2 + 0.7 * r4[i]; o.b[i] = 0.03 + 0.15 * tw * tw; o.s[i] = 0.5 + 0.5 * r4[i];
      }
    },
  },

  bamboo: {
    describe: 'Inside the lounge at night: bamboo poles for walls on both sides, a bamboo beam with paper lanterns hanging from it and swaying gently, each glowing warm, and through the open front a moonlit sea under the stars with a bamboo railing. Bamboo walls, lantern light, a tiki bar, a beach hut, "back inside the lounge".',
    params: { lanterns: 3, moon: true, size: 1 },
    fill(o, n, { t, lt, A, r, p, audio }) {
      const [r0, r1, r2, r3, r4] = r;
      const H = -0.12, S = p.size, wx = min(A * 0.78, 1.25);
      const parts = [];
      for (const s of [-1, 1]) for (let k = 0; k < 3; k++) {
        const x = s * (wx + k * 0.17);
        parts.push(Ln(x, -1.05, x, 1.05, 0.06, K4, { b: 0.55 - 0.1 * k, fill: 0.3, wt: 0.5 }));
        for (let q = 0; q < 6; q++) { const y = -0.95 + q * 0.38 + 0.11 * k; parts.push(Ln(x - 0.045, y, x + 0.045, y, 0.018, K5, { b: 0.7, wt: 0.04 })); }
      }
      parts.push(Ln(-wx - 0.05, 0.78, wx + 0.05, 0.78, 0.055, K4, { b: 0.7, fill: 0.3, wt: 0.9 }));
      for (let q = 0; q < 7; q++) { const x = -wx + (q + 0.5) * 2 * wx / 7; parts.push(Ln(x, 0.75, x, 0.81, 0.015, K5, { b: 0.7, wt: 0.03 })); }
      const RY = -0.5; // railing
      parts.push(Ln(-wx, RY, wx, RY, 0.035, K4, { b: 0.6, wt: 0.7 }), Ln(-wx, RY - 0.18, wx, RY - 0.18, 0.025, K4, { b: 0.45, wt: 0.5 }));
      for (let q = 0; q <= 8; q++) { const x = -wx + q * 2 * wx / 8; parts.push(Ln(x, RY + 0.03, x, -1.05, 0.03, K4, { b: 0.5, wt: 0.12 })); }
      const L = max(1, min(5, floor(p.lanterns))), lan = [];
      for (let k = 0; k < L; k++) {
        const ax = L === 1 ? 0 : -wx * 0.62 + k * (wx * 1.24) / (L - 1), len = 0.22 + 0.12 * ((k * 0.618) % 1);
        const a = 0.06 * sin(lt * 0.7 + k * 1.9), lx = ax + len * sin(a), ly = 0.78 - len * cos(a) - 0.11;
        lan.push([lx, ly]);
        parts.push(Ln(ax, 0.76, lx, ly + 0.11, 0.006, K5, { b: 0.5, wt: 0.05 }),
          Ci(lx, ly, 0.085, 0.11, k % 2 ? K3 : K4, { fill: 0.3, b: 1.2, wt: 0.6, rot: a }),
          Ln(lx - 0.04, ly + 0.11, lx + 0.04, ly + 0.11, 0.02, K5, { wt: 0.04 }), Ln(lx - 0.04, ly - 0.11, lx + 0.04, ly - 0.11, 0.02, K5, { wt: 0.04 }));
      }
      const nP = floor(n * 0.42);
      drawParts(o, nP, r, place(parts, { s: S }));
      let i0 = nP;
      const nG = floor(n * 0.2), e = audio ? audio.energy : 0.5;
      for (let k = 0; k < L; k++) {
        const c0 = i0 + floor(k * nG / L), c1 = i0 + floor((k + 1) * nG / L);
        softGlow(o, c0, c1 - c0, r, { lt, x: lan[k][0] * S, y: lan[k][1] * S, R: 0.05 * S, c: 0.85, b: 0.65 + 0.15 * e, halo: 2.6 });
      }
      i0 += nG;
      const mx = 0.45, my = 0.12, mR = 0.07;
      for (let i = i0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.5 + 0.6 * r4[i];
        if (v < 0.12 && p.moon) { const rho = sqrt(r2[i]), th = r1[i] * TAU; x = mx + mR * rho * cos(th); y = my + mR * rho * sin(th); c = 1; b = 0.5 + 0.4 * (1 - rho); }
        else if (v < 0.62) { // sea, with a silver moon path
          const d = pow(r3[i], 1.4), path = r2[i] < 0.4 && p.moon, row = floor(d * 26);
          y = H - 0.005 - d * 0.42; x = path ? mx + (r1[i] - 0.5) * (0.1 + d * 0.5) * (0.6 + 0.4 * sin(row * 2.1 + t * 0.8)) : (r1[i] * 2 - 1) * wx;
          const sh = 0.5 + 0.5 * sin(x * 20 - t * 1.1 + row * 1.7);
          c = path ? 0.95 : 0.33; b = path ? 0.2 + 0.6 * sh * sh : 0.1 + 0.3 * sh * sh + (d < 0.03 ? 0.25 : 0);
        } else { // stars
          const tw = 0.5 + 0.5 * sin(t * (0.4 + r2[i]) + r1[i] * 50);
          x = (r1[i] * 2 - 1) * wx; y = H + 0.02 + r3[i] * 0.72; c = 0.95; b = 0.05 + 0.35 * tw * tw; s *= 0.8;
        }
        o.x[i] = x * S; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  velvet: {
    describe: 'A deep velvet night sky full of soft stars that slowly drift closer and grow, a few big ones with gentle four-point sparkles, framed by heavy velvet curtains on both sides. "Stars lean close in the velvet night", a starry night, romance, a dreamy lounge.',
    params: { speed: 1, curtains: true },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const nCur = p.curtains ? floor(n * 0.3) : 0, nSp = floor(n * 0.12);
      for (let i = 0; i < nCur; i++) { // curtains with soft folds
        const s = r0[i] < 0.5 ? -1 : 1, top = 1.05, fy = r3[i];
        const y = top - fy * 2.1, wd = 0.28 + 0.22 * fy;
        const u = r1[i], x = s * (A * 1.05 - u * wd) + 0.015 * sin(lt * 0.5 + y * 2 + s);
        const fold = 0.5 + 0.5 * sin(u * 30 + y * 1.5 + s);
        o.x[i] = x; o.y[i] = y; o.c[i] = 0.5 - 0.15 * r4[i]; o.b[i] = (0.12 + 0.4 * fold * fold) * (r2[i] < 0.15 ? 1.6 : 1); o.s[i] = 0.8 + 0.8 * r4[i];
      }
      for (let i = nCur; i < nCur + nSp; i++) { // big sparkling stars
        const k = floor(r1[i] * 7), sx = (hash(k * 3.1) * 2 - 1) * A * 0.55, sy = 0.95 * (hash(k * 7.7) * 2 - 1) * 0.8;
        const lean = 1 + 0.35 * smooth(0, 12, lt), tw = 0.6 + 0.4 * sin(t * 0.5 + k * 2);
        const arm = r2[i] < 0.25 ? 0 : 1 + min(3, floor((r2[i] - 0.25) / 0.75 * 4)), L = 0.12 * lean * tw * (0.5 + 0.5 * hash(k));
        let x = sx * lean, y = sy * lean, b;
        if (arm === 0) { const rho = sqrt(r3[i]) * 0.02 * lean, th = r4[i] * TAU; x += rho * cos(th); y += rho * sin(th); b = 1; }
        else { const u = r3[i], dir = (arm - 1) * PI / 2; x += cos(dir) * u * L; y += sin(dir) * u * L; b = 0.8 * (1 - u) * (1 - u); }
        o.x[i] = x; o.y[i] = y; o.c[i] = 0.95; o.b[i] = b * (0.6 + 0.4 * tw); o.s[i] = 0.7 + 0.8 * r4[i];
      }
      for (let i = nCur + nSp; i < n; i++) { // the starfield, leaning closer
        const z = 1 - fract(r1[i] + lt * 0.018 * p.speed);
        const k = 0.5 / (0.25 + z);
        const x = (r2[i] * 2 - 1) * A * k, y = (r3[i] * 2 - 1) * k;
        const tw = 0.5 + 0.5 * sin(t * (0.3 + r4[i]) + r0[i] * 60);
        o.x[i] = x; o.y[i] = y; o.c[i] = r0[i] < 0.12 ? 0.83 : 0.95 - 0.2 * r4[i];
        o.b[i] = (0.06 + 0.4 * tw * tw) * smooth(1, 0.9, z) * smooth(0, 0.1, z) * (0.5 + 0.7 * (1 - z)); o.s[i] = 0.5 + 1.1 * (1 - z) * (0.5 + r4[i]);
      }
    },
  },

  tide: {
    describe: 'A moonlit sea at night seen from the shore: a silver moon path, rows of gentle waves slowly pulling out towards the horizon, and a little glowing swim ring drifting out along the moonlight towards a small palm island with a warm light on the far side. "Feel the tide, let it pull you to the other side", drifting away, letting go, the far shore.',
    params: { drift: 1, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const H = 0.02, mx = 0.15, my = 0.5;
      const sea = (d) => H - (H + 1.05) * pow(d, 1.3);
      // the island with palms and a warm light, far away on the horizon
      const ix = -0.55;
      const isl = [Ci(ix, H, 0.32, 0.05, K2, { half: true, fill: 0.7, b: 0.6, wt: 0.25 }),
        Ln(ix - 0.08, H + 0.03, ix - 0.11, H + 0.24, 0.012, K4, { b: 0.7, wt: 0.06 }), Ln(ix + 0.07, H + 0.03, ix + 0.1, H + 0.2, 0.012, K4, { b: 0.7, wt: 0.06 })];
      for (const [px, py] of [[ix - 0.11, H + 0.24], [ix + 0.1, H + 0.2]]) for (let f = 0; f < 6; f++) {
        const a = PI * (-0.1 + f * 0.24) + 0.05 * sin(lt * 1.1 + f);
        isl.push(Ln(px, py, px + 0.09 * cos(a), py + 0.04 * sin(a) - 0.01, 0.01, K2, { b: 0.8, wt: 0.025 }));
      }
      const nI = floor(n * 0.1);
      drawParts(o, nI, r, isl);
      let i0 = nI;
      const nL = floor(n * 0.04);
      softGlow(o, i0, nL, r, { lt, x: ix + 0.01, y: H + 0.04, R: 0.012, c: 0.8, b: 1, halo: 5 }); i0 += nL;
      // the swim ring drifting out along the moon path
      const f = smooth(0, 18 / max(0.2, p.drift), lt), d = 0.75 - 0.68 * f;
      const rx = mx + (ix + 0.2 - mx) * f * f * 0.9 + 0.01 * sin(lt * 0.9), ry = sea(d) + 0.01 * sin(lt * 1.3), rs = (0.06 + 0.25 * pow(d, 1.3)) * p.size;
      const nR = floor(n * 0.08);
      for (let i = i0; i < i0 + nR; i++) {
        const th = r1[i] * TAU, w = 0.75 + 0.25 * r2[i];
        o.x[i] = rx + rs * w * cos(th); o.y[i] = ry + rs * 0.32 * w * sin(th) + (sin(th) > 0 ? 0.25 : 0) * rs * 0.15 * (r3[i] - 0.5);
        o.c[i] = fract(th / TAU * 8) < 0.5 ? 0.5 : 1; o.b[i] = 0.6 + 0.3 * r4[i]; o.s[i] = 0.6 + 0.6 * r4[i];
      }
      i0 += nR;
      const nM = floor(n * 0.08);
      softGlow(o, i0, nM, r, { lt, x: mx, y: my, R: 0.1, c: 0.95, b: 0.9, halo: 2.2 }); i0 += nM;
      const nS = floor(n * 0.12);
      nightStars(o, i0, nS, r, { t, A, floor: H + 0.08 }); i0 += nS;
      for (let i = i0; i < n; i++) { // waves pulling out towards the horizon
        const rows = 30, row = floor(r3[i] * rows);
        const d = fract((row + 0.5) / rows + lt * 0.012 * p.drift);
        const dd = pow(d, 1.1), y = sea(dd);
        const path = r0[i] < 0.42;
        const x = path ? mx + (r1[i] - 0.5) * (0.06 + 0.9 * dd) * (0.7 + 0.3 * sin(row * 2.3 + t * 0.7)) : (r1[i] * 2 - 1) * A * 1.05;
        const crest = 0.5 + 0.5 * sin(x * (3 + 10 * (1 - dd)) + row * 1.9 - t * 0.6);
        o.x[i] = x; o.y[i] = y + 0.006 * sin(x * 14 + t); o.c[i] = path ? 0.95 : 0.33;
        o.b[i] = (path ? 0.12 + 0.6 * crest * crest : 0.05 + 0.2 * crest * crest) * smooth(0, 0.05, d) * smooth(1, 0.9, d);
        o.s[i] = 0.5 + 1.1 * dd * (0.5 + r4[i]);
      }
    },
  },
  // ---------- Irish pub scenes (To Be Sure To Be Sure) ----------
  // Colour spots for the pub palette: K1 wood brown, K2 emerald, K3 shamrock green,
  // K4 amber, K5 gold, K6 cream. Helpers (ladParts, pintParts, ...) are at the end of the file.

  pub: {
    describe: 'An Irish pub front at night: a wooden facade, a green sign with the pub name (sign), two warm glowing windows, lanterns, a barrel and a painted green door. open:true swings the door open openAt seconds after the scene starts and warm light spills out onto the street. Pubs, "gather round", "pull up a chair", "kick open every new door", knocking on doors, welcomes, endings.',
    params: { sign: 'THE SHAMROCK', open: false, openAt: 1, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const nSky = floor(n * 0.18), nTxt = floor(n * 0.13), nP = n - nSky - nTxt;
      const op = p.open ? smooth(p.openAt, p.openAt + 0.7, lt) : 0;
      const G = -0.62, flick = 0.9 + 0.1 * sin(t * 2.3) * sin(t * 1.7);
      const parts = [
        Rb(0, G, 1.5, 0.98, K1, { fill: 0.35, b: 1.1 }),
        Rb(0, G + 0.98, 1.62, 0.05, K1, { b: 1.3 }),
        Rb(0, 0.14, 1.22, 0.2, K2, { fill: 0.5, b: 0.6 }),
        Ln(-A * 1.05, G, A * 1.05, G, 0.012, K4, { b: 0.7, wt: 0.3 }),
      ];
      for (const sx of [-1, 1]) { // windows, window boxes, lanterns
        const wx = sx * 0.46;
        parts.push(Rb(wx, -0.42, 0.32, 0.36, K5, { fill: 0.8, b: 0.5 * flick, wt: 0.5 }));
        parts.push(Rb(wx, -0.42, 0.32, 0.36, K4, { fill: 0, b: 1.1, wt: 0.25 }));
        parts.push(Ln(wx, -0.42, wx, -0.06, 0.012, K1, { b: 1.2, wt: 0.06 }), Ln(wx - 0.16, -0.24, wx + 0.16, -0.24, 0.012, K1, { b: 1.2, wt: 0.06 }));
        parts.push(Rb(wx, -0.48, 0.36, 0.06, K1, { b: 1.2, wt: 0.08 }));
        for (let k = 0; k < 4; k++) parts.push(Ci(wx - 0.13 + k * 0.087, -0.4 + 0.01 * sin(lt * 1.3 + k), 0.03, 0.025, K3, { fill: 0.7, b: 1.2, wt: 0.03 }));
        const lx = sx * 0.83, sw = 0.08 * sin(lt * 1.1 + sx);
        parts.push(Ln(sx * 0.75, 0.02, lx, 0.02, 0.012, K1, { b: 1.2, wt: 0.04 }));
        parts.push(Ci(lx + sw * 0.1, -0.06, 0.045, 0.06, K5, { fill: 0.75, b: 1.2 * flick, wt: 0.1 }));
      }
      // barrel by the door
      parts.push(Rb(0.68 * min(1, A / 0.9), G, 0.16, 0.2, K4, { fill: 0.4, b: 0.9, wt: 0.1 }));
      // the doorway, its light, the door itself and the light on the street
      const dw = 0.28, dh = 0.58;
      parts.push(Rb(0, G, dw, dh, K5, { fill: 1, b: 0.15 + 2.6 * op, wt: 0.35 }));
      parts.push(Ac(0, G + dh, dw / 2, 0.08, 0, PI, 0.02, K5, { b: 1, wt: 0.06 }));
      const pw = dw * max(0.12, cos(op * 1.35));
      parts.push(Rb(-dw / 2 + pw / 2, G, pw, dh, K2, { fill: 0.55, b: 1.1, wt: 0.4 }));
      parts.push(Ci(-dw / 2 + pw * 0.78, G + dh * 0.5, 0.018, 0.018, K5, { fill: 0.3, b: 1.4, wt: 0.02 }));
      parts.push(Tr(-dw / 2, G, dw / 2, G, 0.55, -1.05, K5, { fill: 1, b: 1.5 * op, wt: 0.3 }));
      parts.push(Tr(-dw / 2, G, 0.55, -1.05, -0.55, -1.05, K5, { fill: 1, b: 1.5 * op, wt: 0.3 }));
      for (let k = 0; k < 9; k++) parts.push(Ac(-1.2 + k * 0.3, G - 0.12 - 0.12 * (k % 2), 0.11, 0.035, PI, TAU, 0.01, K1, { b: 0.9, wt: 0.03 }));
      const S = 1.15 * p.size * min(1, A / 0.95);
      drawParts(o, nP, r, place(parts, { s: S, y: 0.02 }));
      const T = sampleText(p.sign || ' ');
      textAt(o, nP, nTxt, r, T, 0, (0.24) * S + 0.02, min(0.55 / max(0.01, T.half), 0.16 / 0.69) * S, K5, 1);
      skyFill(o, nP + nTxt, n, r, { t, lt, A, kind: 'stars', floor: 0.42 * S + 0.04 });
    },
  },

  pint: {
    describe: 'Pints of stout with creamy heads and a little shamrock in the foam, bubbles rising, in a warm pub glow. raise:true lifts the glasses up from below so they clink together raiseAt seconds after the scene starts, with gold sparkles; count 1 shows one big pint. "Raise a pint", "raise your glass", cheers, toasts, mates, "here\'s to".',
    params: { count: 3, raise: true, raiseAt: 1.2, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const N = max(1, min(4, floor(p.count)));
      const nBg = floor(n * 0.12), nP = n - nBg;
      const S = (N === 1 ? 1.25 : 0.78) * p.size * min(1, A / 0.9);
      const rise = p.raise && N > 1 ? smooth(0, max(0.3, p.raiseAt), lt) : 1;
      const parts = [];
      for (let k = 0; k < N; k++) {
        const c = k - (N - 1) / 2;
        const x = c * (0.62 + (0.33 - 0.62) * rise) * S / 0.78;
        const y = N === 1 ? -0.42 : -1.0 + 0.72 * rise + 0.02 * sin(lt * 1.3 + k);
        const rot = N > 1 ? c * 0.3 * rise + 0.03 * sin(lt * 1.2 + k) : 0.03 * sin(lt * 1.1);
        if (N > 1) {
          parts.push(Ln(x * 1.6 + c * 0.1, y - 0.75, x, y + 0.2 * S, 0.12 * S, K2, { b: 0.8, wt: 0.2 }));
          parts.push(Ci(x, y + 0.2 * S, 0.07 * S, 0.06 * S, K4, { fill: 0.5, b: 1, wt: 0.06 }));
        }
        parts.push(...place(stoutParts(lt, k), { x, y, s: S, rot }));
      }
      if (N > 1 && p.raise) { // the clink
        const f = lt - p.raiseAt, B = f > 0 ? max(0, 1 - f / 1.8) : 0;
        const cy = -1.0 + 0.72 + 0.62 * S;
        for (let k = 0; k < 10; k++) {
          const a = PI * (0.1 + 0.8 * k / 9), d0 = 0.08 + 0.3 * smooth(0, 1.4, f), d1 = d0 + 0.08;
          parts.push(Ln(cos(a) * d0, cy + sin(a) * d0, cos(a) * d1, cy + sin(a) * d1, 0.014, K5, { b: 1.3 * B, wt: 0.03 }));
        }
      }
      drawParts(o, nP, r, parts);
      irishGlow(o, nP, nBg, r, { t, A });
    },
  },

  jig: {
    describe: 'A cheerful fellow in a flat cap and green waistcoat dancing an Irish jig on a wooden pub floor, arms straight down, kicking his feet. count 1 to 3 dancers; pint:true has him hold a pint up high; stool:true puts a stool in front of him and trip (seconds from the scene start) makes him trip over it, the pint flies and spills stout, then he gets up laughing and dances on. rain:true makes it rain and gives them umbrellas. Dancing, jigs, "danced till dawn", "tripped on a stool", "join in the dance", "dance through the rain".',
    params: { count: 1, speed: 1, pint: false, stool: false, trip: -1, rain: false, mouth: 'smile', size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const N = max(1, min(3, floor(p.count)));
      const nBg = floor(n * (p.rain ? 0.22 : 0.1)), nP = n - nBg;
      const G = -0.58, Z = min(1, A / 0.9);
      const S = (N > 1 ? 0.6 : 0.86) * p.size * Z;
      const parts = floorParts(A, G);
      const stoolX = 0.42 * Z;
      const doTrip = p.stool && p.trip >= 0;
      const dancer = (k, time) => {
        const u = doTrip && k === 0 ? time - p.trip : -99;
        const fall = smooth(0, 0.6, u) * (1 - smooth(2.8, 3.6, u));
        const amp = 1 - smooth(-0.15, 0.1, u) * (1 - smooth(3.2, 3.8, u));
        const ph = time * TAU * 0.75 * p.speed + k * 1.3;
        const s = sin(ph), f = max(0, s) * amp, bk = max(0, -s) * amp;
        const hold = p.pint && k === 0 ? 1 - smooth(0, 0.3, u) : 0;
        const mix = (a, b, w) => [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
        let armR = mix([-0.06, 0], [2.3, 0.5], hold), armL = [0.06, 0];
        if (p.rain) armR = [2.6, 0.35];
        armR = mix(armR, [1.7, 0], fall); armL = mix(armL, [1.4, 0.2], fall);
        const mouth = u > 0.9 ? 'laugh' : p.mouth;
        const lad = ladParts({ legR: [0.05 + 1.0 * f, 0.4 * f], legL: [-0.05 - 0.35 * bk, 1.5 * bk], armL, armR, mouth });
        const fx = N > 1 && k === 2 ? -1 : 1;
        const x = N > 1 ? (k - (N - 1) / 2) * 0.62 * Z : (p.stool ? -0.22 * Z : 0);
        const g = { x, y: G + 0.05 * abs(s) * amp * S, s: S, fx, rot: (-1.25 * fall + 0.04 * sin(ph) * amp) * fx };
        const hr = place([Ci(lad.hr[0], lad.hr[1], 0.01, 0.01, 0)], g)[0];
        return { parts: place(lad.parts, g), hand: [hr.x, hr.y], u, g };
      };
      for (let k = 0; k < N; k++) {
        const d = dancer(k, lt);
        parts.push(...d.parts);
        if (p.rain) {
          const hx = d.hand[0], hy = d.hand[1], U = 0.32 * S;
          parts.push(Ln(hx, hy - 0.04 * S, hx, hy + U, 0.012, K6, { b: 0.8, wt: 0.04 }));
          parts.push(Ci(hx, hy + U, 0.34 * S, 0.17 * S, K3, { half: true, fill: 0.3, b: 1.1, wt: 0.5 * S }));
          parts.push(Ac(hx, hy + U, 0.34 * S, 0.05 * S, PI, TAU, 0.012, K3, { b: 1, wt: 0.08 }));
        }
        if (p.pint && k === 0) {
          let P = d.hand, rot = 0.05 * sin(lt * 1.5), b = 1;
          if (doTrip && d.u > 0.25) {
            const P0 = dancer(0, p.trip + 0.25).hand, P1 = [stoolX + 0.5 * Z, G + 0.06];
            const v = clamp01((d.u - 0.25) / 0.7);
            P = [P0[0] + (P1[0] - P0[0]) * v, P0[1] + (P1[1] - P0[1]) * v + 0.35 * sin(PI * v)];
            rot = -1.9 * smooth(0, 1, v);
            for (let j = 0; j < 8; j++) { // spilled stout flying out
              const dv = clamp01((d.u - 0.4 - j * 0.06) / 0.7);
              const x = P0[0] + (P1[0] - P0[0]) * 0.6 + 0.35 * dv * (0.5 + hash(j));
              const y = max(G + 0.01, P0[1] + 0.1 + 0.25 * dv - 1.3 * dv * dv);
              parts.push(Ci(x, y, 0.02, 0.02, j % 3 ? K1 : K6, { fill: 0.8, b: dv > 0 && dv < 1 ? 1.4 : 0, wt: 0.02 }));
            }
            parts.push(Ci(P1[0] + 0.05, G - 0.01, 0.26 * Z, 0.04, K1, { fill: 0.7, b: 1.2 * smooth(0.7, 1.6, d.u), wt: 0.12 }));
          }
          parts.push(...place(stoutParts(lt, 1), { x: P[0], y: P[1] - 0.02, s: 0.26 * S / 0.86, rot }).map((q) => ({ ...q, b: (q.b ?? 1) * b })));
        }
      }
      if (p.stool) {
        const tip = doTrip ? smooth(0.1, 0.6, lt - p.trip) : 0;
        parts.push(...place(stoolParts(), { x: stoolX + 0.12 * S, y: G, s: S, rot: -1.45 * tip }));
      }
      drawParts(o, nP, r, parts);
      if (p.rain) { skyFill(o, nP, n, r, { t, lt, A, kind: 'rain', floor: -1 }); for (let i = nP; i < n; i++) o.b[i] *= 2.6; }
      else irishGlow(o, nP, nBg, r, { t, A });
    },
  },

  bakery: {
    describe: 'A Galway bakery. mode "baker": a baker in a white hat and apron holding a big golden steaming pie up high; "pies": golden pies rolling like wheels over green hills; "queue": a little pie shop with a striped awning and a sign (sign), and a queue of people down the street shuffling towards it. Bakers, pies, food, "spread through the land", queues, crowds, "line the street".',
    params: { mode: 'baker', sign: 'PIES', size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const Z = min(1, A / 0.9) * p.size, parts = [];
      let nBg = floor(n * 0.12), nTxt = 0;
      if (p.mode === 'pies') {
        const hill = (x, k) => -0.38 - k * 0.22 + 0.09 * sin(x * 2.1 + k * 1.7) + 0.05 * sin(x * 4.3 + k);
        for (let k = 0; k < 3; k++) for (let j = 0; j < 24; j++) {
          const x1 = -A * 1.05 + (j / 24) * A * 2.1, x2 = -A * 1.05 + ((j + 1) / 24) * A * 2.1;
          parts.push(Ln(x1, hill(x1, k), x2, hill(x2, k), 0.02, k === 0 ? K3 : K2, { b: 1.1 - k * 0.2, wt: 0.05 }));
        }
        const NP = 6, span = 2 * A + 0.5;
        for (let k = 0; k < NP; k++) {
          const x = fract(lt * 0.07 + k / NP) * span - A - 0.25, R = 0.11 * Z;
          const y = hill(x, k % 2) + R, edge = smooth(-A - 0.25, -A + 0.05, x) * (1 - smooth(A - 0.05, A + 0.25, x));
          parts.push(...place(pieFront(), { x, y, s: R, rot: -x / R * 0.5 }).map((q) => ({ ...q, b: (q.b ?? 1) * edge })));
        }
        drawParts(o, n - nBg, r, parts);
        skyFill(o, n - nBg, n, r, { t, lt, A, kind: 'sun', floor: -0.2 });
        return;
      }
      if (p.mode === 'queue') {
        nTxt = floor(n * 0.08);
        const G = -0.55, sx = 0.5 * Z;
        parts.push(Ln(-A * 1.05, G, A * 1.05, G, 0.012, K4, { b: 0.7, wt: 0.3 }));
        parts.push(Rb(sx, G, 0.62 * Z, 0.78 * Z, K1, { fill: 0.35, b: 1.1 }));
        for (let k = 0; k < 6; k++) { // striped awning
          const x0 = sx - 0.36 * Z + k * 0.12 * Z;
          parts.push(Tr(x0, G + 0.6 * Z, x0 + 0.12 * Z, G + 0.6 * Z, x0 + 0.06 * Z, G + 0.48 * Z, k % 2 ? K6 : K2, { fill: 0.8, b: 0.9, wt: 0.06 }));
        }
        parts.push(Rb(sx + 0.12 * Z, G, 0.16 * Z, 0.36 * Z, K2, { fill: 0.5, b: 1 }));
        parts.push(Rb(sx - 0.14 * Z, G + 0.16 * Z, 0.22 * Z, 0.22 * Z, K5, { fill: 0.8, b: 0.5, wt: 0.2 }));
        for (let k = 0; k < 2; k++) parts.push(...place(pieSide(), { x: sx - 0.19 * Z + k * 0.1 * Z, y: G + 0.19 * Z, s: 0.17 * Z }));
        const NQ = 8, gap = 0.2 * Z, door = sx + 0.12 * Z;
        for (let k = 0; k < NQ; k++) {
          const v = k + 1 - fract(lt * 0.18), x = door - 0.1 * Z - v * gap, id = k + floor(lt * 0.18);
          const h = (0.34 + 0.08 * hash(id * 3 + 1)) * Z;
          const fade = smooth(0, 0.6, v) * (1 - smooth(NQ - 0.6, NQ, v));
          const bob = 0.008 * sin(lt * 2 + id * 1.9);
          parts.push(...place(queuePerson([K2, K3, K4, K6, K5][((id % 5) + 5) % 5]), { x, y: G + bob, s: h, rot: 0.04 * sin(lt * 1.3 + k) }).map((q) => ({ ...q, b: (q.b ?? 1) * fade })));
        }
        drawParts(o, n - nBg - nTxt, r, parts);
        const T = sampleText(p.sign || ' ');
        textAt(o, n - nBg - nTxt, nTxt, r, T, sx, G + 0.7 * Z, min(0.26 * Z / max(0.01, T.half), 0.13 / 0.69 * Z), K5, 1.1);
        skyFill(o, n - nBg, n, r, { t, lt, A, kind: 'sun', floor: G + 0.05 });
        return;
      }
      // baker holding up a pie
      const S = 0.82 * Z, G = -0.72;
      const lad = ladParts({ armL: [2.85, 0.15], armR: [2.9, 0.1], legL: [-0.06, 0], legR: [0.06, 0], hat: 'chef', apron: true, body: K2, mouth: 'laugh' });
      const g = { x: 0, y: G + 0.01 * sin(lt * 1.6), s: S, rot: 0.03 * sin(lt * 1.1) };
      parts.push(...place(lad.parts, g));
      const top = place([Ci(lad.hr[0], lad.hr[1], 0.01, 0.01, 0)], g)[0];
      parts.push(...place(pieSide(), { x: top.x, y: top.y + 0.1 * Z, s: 0.3 * Z, rot: 0.03 * sin(lt * 1.1) }));
      for (let k = 0; k < 3; k++) { // steam
        const f = fract(lt * 0.35 + k / 3), x = top.x - 0.1 + k * 0.1 + 0.03 * sin(f * 7 + k);
        parts.push(Ac(x, top.y + 0.3 + f * 0.35, 0.03, 0.06, -PI / 2, PI / 2, 0.012, K6, { b: 0.8 * sin(PI * f), rot: 0.6 * sin(f * 6 + k), wt: 0.05 }));
      }
      parts.push(...floorParts(A, G).map((q) => ({ ...q, b: (q.b ?? 1) * 0.7 })));
      drawParts(o, n - nBg, r, parts);
      irishGlow(o, n - nBg, nBg, r, { t, A });
    },
  },

  fiddler: {
    describe: 'A fiddler in a flat cap playing on a rock by the sea, bow gliding, music notes drifting off, with fish leaping out of the waves (fish), gulls singing overhead (gulls) and a crab on the sand waving its claws in rhythm (crab). fishAt, gullsAt and crabAt (seconds from the scene start) bring each one in later. Fiddles, folk music, the sea, fish, gulls, crabs, "played tunes wild and free".',
    params: { fish: 4, gulls: 3, crab: true, fishAt: 0, gullsAt: 0, crabAt: 0, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const nSky = floor(n * 0.12), nP = n - nSky;
      const Z = min(1, A / 0.95) * p.size, W = -0.5, parts = [];
      for (let k = 0; k < 4; k++) for (let j = 0; j < 22; j++) { // waves
        const y0 = W - k * 0.13, x1 = -A * 1.05 + (j / 22) * A * 2.1, x2 = -A * 1.05 + ((j + 1) / 22) * A * 2.1;
        const wv = (x) => y0 + 0.025 * sin(x * 5 - lt * (1.1 + 0.2 * k) + k * 1.3);
        parts.push(Ln(x1, wv(x1), x2, wv(x2), 0.016, k % 2 ? K2 : K3, { b: 1.1 - k * 0.15, wt: 0.04 }));
      }
      // rock and fiddler
      const RX = -0.58 * Z;
      parts.push(Ci(RX, W - 0.05, 0.36 * Z, 0.2 * Z, K1, { half: true, fill: 0.4, b: 1.1 }));
      const bow = sin(lt * 2.4);
      const S = 0.6 * Z, foot = max(0, sin(lt * 4.8));
      const lad = ladParts({ armL: [2.0, -0.35], armR: [1.15 + 0.35 * bow, 1.0 - 0.35 * bow], legR: [0.05 + 0.25 * foot, 0.3 * foot], legL: [-0.05, 0], mouth: 'smile' });
      const g = { x: RX, y: W + 0.13 * Z, s: S, rot: 0.04 * sin(lt * 1.2) };
      parts.push(...place(lad.parts, g));
      const fid = [
        Ci(0.12, 0.8, 0.13, 0.065, K4, { fill: 0.6, b: 1.6, rot: 0.25 }),
        Ln(0.22, 0.84, 0.5, 0.95, 0.025, K5, { b: 1.4 }),
        Ln(lad.hr[0] - 0.2, lad.hr[1] + 0.1, lad.hr[0] + 0.24, lad.hr[1] - 0.08, 0.01, K6, { b: 1, wt: 0.05 }),
      ];
      parts.push(...place(fid, g));
      for (let k = 0; k < 4; k++) { // notes from the fiddle
        const f = fract(lt * 0.28 + k / 4), x = RX + 0.25 * Z + f * 0.55, y = W + 0.62 * Z + f * 0.35 + 0.04 * sin(f * 9 + k);
        parts.push(...place(pubNote(K5, sin(PI * f) * 1.1), { x, y, s: 1.1 * Z, rot: 0.25 * sin(f * TAU + k) }));
      }
      // fish leaping
      const NF = max(0, floor(p.fish)), fishIn = smooth(p.fishAt - 0.4, p.fishAt + 0.4, lt);
      for (let k = 0; k < NF; k++) {
        const f = fract(lt / 2.2 + k * 0.37) * 1.35, x0 = -0.05 * Z + k * 0.2 * Z;
        const up = f < 1 ? 1 : 0, ff = min(f, 1);
        const x = x0 + 0.28 * ff, y = W - 0.12 + (0.5 * sin(PI * ff)) * up * fishIn;
        const rot = Math.atan2(0.5 * PI * cos(PI * ff), 0.28);
        parts.push(...place([Ci(0, 0, 0.055, 0.026, K5, { fill: 0.6, b: 1.2, wt: 0.05 }), Tr(-0.05, 0, -0.1, 0.03, -0.1, -0.03, K5, { fill: 0.5, b: 1.1, wt: 0.03 })], { x, y, s: Z, rot }).map((q) => ({ ...q, b: q.b * (up ? 0.25 + 0.75 * fishIn : 0.2) })));
      }
      // gulls singing
      const NG = max(0, floor(p.gulls)), gIn = 1 - smooth(p.gullsAt - 0.2, p.gullsAt + 1.4, lt);
      for (let k = 0; k < NG; k++) {
        const x = 0.15 * Z + 0.42 * Z * sin(lt * 0.35 + k * 2.1) + gIn * (A + 0.6), y = 0.52 + 0.1 * sin(lt * 0.6 + k * 1.4) + 0.12 * k + gIn * 0.4;
        const fl = 0.05 * sin(lt * 4 + k * 2);
        parts.push(Ac(x - 0.06, y - fl, 0.06, 0.04 + fl, PI * 0.1, PI * 0.9, 0.016, K6, { b: 1.1, wt: 0.05 }));
        parts.push(Ac(x + 0.06, y - fl, 0.06, 0.04 + fl, PI * 0.1, PI * 0.9, 0.016, K6, { b: 1.1, wt: 0.05 }));
        const f = fract(lt * 0.5 + k * 0.33);
        parts.push(...place(pubNote(k % 2 ? K5 : K3, sin(PI * f)), { x: x + 0.1 + f * 0.12, y: y + 0.05 + f * 0.15, s: 0.8 }));
      }
      // crab on the sand
      if (p.crab) {
        const cIn = 1 - smooth(p.crabAt - 0.2, p.crabAt + 1.2, lt);
        const cx = 0.62 * Z + cIn * (A + 0.5) + 0.03 * sin(lt * 1.6), cy = W - 0.08;
        parts.push(Ci(0.62 * Z, W - 0.19, 0.3 * Z, 0.1, K4, { half: true, fill: 0.5, b: 0.55, wt: 0.25 }));
        const crab = [Ci(0, 0.07, 0.12, 0.07, K4, { fill: 0.5, b: 1.3 })];
        for (const sx of [-1, 1]) {
          for (let j = 0; j < 3; j++) crab.push(Ln(sx * (0.06 + j * 0.025), 0.04, sx * (0.13 + j * 0.03), -0.03, 0.012, K4, { b: 1.1, wt: 0.03 }));
          crab.push(Ln(sx * 0.03, 0.12, sx * 0.04, 0.19, 0.01, K4, { wt: 0.02 }), Ci(sx * 0.04, 0.2, 0.014, 0.014, K6, { fill: 0.2, b: 1.6, wt: 0.02 }));
          const wave = 0.35 * sin(lt * 3.1 + (sx > 0 ? 0 : PI));
          crab.push(...place([Ln(0, 0, 0.06, 0.1, 0.018, K4), Ci(0.08, 0.14, 0.045, 0.035, K4, { fill: 0.5, b: 1.3, wt: 0.04 })], { x: sx * 0.1, y: 0.08, fx: sx, rot: sx * wave }));
        }
        parts.push(...place(crab, { x: cx, y: cy, s: 1.1 * Z, rot: 0.08 * sin(lt * 3.1) }));
      }
      drawParts(o, nP, r, parts);
      skyFill(o, nP, n, r, { t, lt, A, kind: 'sun', floor: W });
    },
  },

  boomtuba: {
    describe: 'A big brass tuba with its bell pointing up, rocking gently, soft gold rings rolling out of the bell and a word floating above it (text, default "BOOM!"). Every = seconds between rings (smooth, not on the beat). Tubas, oompah, "the tuba goes boom", brass bands, big low notes.',
    params: { text: 'BOOM!', every: 2.4, size: 1 },
    fill(o, n, { t, lt, A, r, p, audio }) {
      const nBg = floor(n * 0.1), nTxt = p.text ? floor(n * 0.18) : 0, nP = n - nBg - nTxt;
      const Z = min(1, A / 0.85) * p.size;
      const parts = [
        Ac(0.28, 0.62, 0.26, 0.07, 0, TAU, 0.03, K6, { b: 1 }),
        Ci(0.28, 0.62, 0.24, 0.055, K5, { fill: 0.85, b: 0.6, wt: 0.25 }),
        Tr(0.03, 0.62, 0.53, 0.62, 0.28, 0.02, K5, { fill: 0.85, b: 0.55 }),
        Ln(0.03, 0.62, 0.2, 0.06, 0.03, K5), Ln(0.53, 0.62, 0.34, 0.06, 0.03, K5),
        Ac(-0.02, -0.12, 0.32, 0.34, 0, TAU, 0.09, K4, { b: 1.1 }),
        Ac(-0.02, -0.12, 0.17, 0.19, PI * 0.2, PI * 1.6, 0.05, K5, { b: 0.85 }),
        Ln(-0.3, 0.05, -0.52, 0.24, 0.025, K5), Ci(-0.54, 0.26, 0.035, 0.035, K6, { fill: 0.5, wt: 0.05 }),
      ];
      for (let k = 0; k < 3; k++) {
        parts.push(Rb(-0.2 + k * 0.08, 0.04, 0.05, 0.17, K6, { fill: 0.5, b: 0.8 }));
        parts.push(Ci(-0.2 + k * 0.08, 0.24, 0.03, 0.018, K6, { fill: 0.7, b: 1.1, wt: 0.03 }));
      }
      for (let j = 0; j < 3; j++) {
        const f = fract(lt / p.every + j / 3);
        parts.push(Ac(0.28, 0.66 + f * 0.35, 0.26 + 0.45 * f, 0.07 + 0.12 * f, 0, TAU, 0.015, K5, { b: 0.9 * (1 - f) * smooth(0, 0.1, f), wt: 0.15 }));
      }
      const sc = 1.0 * Z * (1 + 0.03 * (audio.energy - 0.5));
      drawParts(o, nP, r, place(parts, { x: -0.12 * Z, y: -0.3 + 0.02 * sin(lt * 1.5), s: sc, rot: 0.06 * sin(lt * 1.5) }));
      if (nTxt) {
        const T = sampleText(p.text);
        textAt(o, nP, nTxt, r, T, 0.12 * Z, 0.66 + 0.03 * sin(lt * 1.1), min(0.5 * Z / max(0.01, T.half), 0.3), K5, 1);
      }
      irishGlow(o, n - nBg, nBg, r, { t, A });
    },
  },

  shamrock: {
    describe: 'A big green three-leaf shamrock gently rocking, with little shamrocks (count) floating up around it and gold sparkles. text:"TO BE SURE!" writes a short phrase in gold under it. Luck, Ireland, "to be sure", charms, happy endings, hooks.',
    params: { text: '', count: 8, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const nTxt = p.text ? floor(n * 0.3) : 0, nBg = floor(n * 0.1), nP = n - nTxt - nBg;
      const Z = min(1, A / 0.85) * p.size;
      const parts = place(shamrockParts(), { x: 0, y: (p.text ? 0.2 : -0.02) + 0.02 * sin(lt * 1.1), s: (p.text ? 0.95 : 1.25) * Z * (1 + 0.02 * sin(lt * 0.8)), rot: 0.08 * sin(lt * 0.9) });
      const NC = max(0, floor(p.count));
      for (let k = 0; k < NC; k++) {
        const x = ((hash(k + 1) * 2 - 1) * 0.92) * A, f = fract(lt * 0.06 + hash(k + 7));
        const y = -1.15 + f * 2.3, ss = (0.13 + 0.07 * hash(k + 3)) * Z, B = smooth(0, 0.1, f) * (1 - smooth(0.9, 1, f));
        parts.push(...place(shamrockParts(k % 3 === 2 ? K5 : K3), { x: x + 0.05 * sin(lt * 0.7 + k), y, s: ss, rot: lt * 0.4 * (k % 2 ? 1 : -1) + k }).map((q) => ({ ...q, b: (q.b ?? 1) * B * 0.8 })));
      }
      drawParts(o, nP, r, parts);
      if (nTxt) {
        const T = sampleText(p.text);
        textAt(o, nP, nTxt, r, T, 0, -0.6 + 0.015 * sin(lt * 1.3), min((min(A, 1.6) * 0.85) / max(0.01, T.half), 0.36), K5, 1);
      }
      irishGlow(o, n - nBg, nBg, r, { t, A });
    },
  },

  cliffleap: {
    describe: 'A lad in a flat cap on a cliff edge with a river far below. jumpAt (seconds from the scene start) makes him run, leap across the gap and land cheering with his arms up and gold sparkles; jumpAt -1 keeps him at the edge, nervously leaning to peek over and stepping back. Trying, courage, "take the leap", "tried anyway", fear, "feared he\'d not get it right", adventure.',
    params: { jumpAt: 1.5, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const nSky = floor(n * 0.15), nP = n - nSky;
      const Z = min(1, A / 0.9) * p.size, GL = -0.42, gap = 0.24 * Z, parts = [];
      for (const sx of [-1, 1]) {
        const w = A * 1.05 - gap;
        parts.push(Rb(sx * (gap + w / 2), -1.05, w, 1.05 + GL, K1, { fill: 0.35, b: 1.1 }));
        parts.push(Ln(sx * gap, GL, sx * A * 1.05, GL, 0.03, K3, { b: 1.2 }));
        for (let k = 0; k < 5; k++) parts.push(Ln(sx * (gap + 0.06 + k * 0.28), GL, sx * (gap + 0.03 + k * 0.28), GL + 0.06, 0.012, K3, { b: 1.1, wt: 0.03 }));
      }
      for (let k = 0; k < 3; k++) for (let j = 0; j < 6; j++) {
        const x1 = -gap + (j / 6) * 2 * gap, x2 = -gap + ((j + 1) / 6) * 2 * gap, y0 = -0.9 - k * 0.06;
        parts.push(Ln(x1, y0 + 0.015 * sin(x1 * 30 + lt * 2 + k), x2, y0 + 0.015 * sin(x2 * 30 + lt * 2 + k), 0.012, k % 2 ? K2 : K3, { b: 1, wt: 0.03 }));
      }
      const S = 0.66 * Z, edge = -gap - 0.09 * Z;
      let x, y = GL, rot = 0, cfg;
      const J = p.jumpAt;
      if (J < 0) { // hesitating at the edge
        const lean = 0.5 + 0.5 * sin(lt * 1.4);
        x = edge - 0.06 * Z * (1 - lean); rot = -0.28 * lean;
        cfg = { armL: [1.3, 0.3], armR: [-0.9 + 0.3 * sin(lt * 2.2), 0.4], legR: [0.15 * lean, 0.1], legL: [-0.1, 0.1 * (1 - lean)], mouth: 'o' };
      } else {
        const run0 = J - 1.1, k = clamp01((lt - run0) / 1.1), u = clamp01((lt - J) / 0.7), after = lt > J + 0.7;
        if (lt < J) {
          const q = lt * 11, run = lt > run0 ? 1 : 0;
          x = -0.95 * Z + (edge + 0.95 * Z) * k; rot = -0.15 * run;
          cfg = run
            ? { legR: [0.75 * sin(q), 0.2 + 1.0 * max(0, -sin(q))], legL: [-0.75 * sin(q), 0.2 + 1.0 * max(0, sin(q))], armR: [-0.8 * sin(q), 1.3], armL: [0.8 * sin(q), 1.3], mouth: 'smile' }
            : { legR: [0.1, 0.2], legL: [-0.1, 0.2], armR: [0.3, 0.6], armL: [-0.2, 0.6], mouth: 'smile' };
        } else if (!after) {
          x = edge + (gap * 2 + 0.18 * Z) * u; y = GL + 0.42 * Z * 4 * u * (1 - u); rot = -0.2 + 0.2 * u;
          cfg = { legR: [1.2, 1.4], legL: [-0.5, 1.2], armR: [2.6, 0.3], armL: [2.4, 0.3], mouth: 'laugh' };
        } else {
          x = gap + 0.09 * Z; y = GL + 0.05 * Z * abs(sin((lt - J) * 4)) * smooth(0.7, 1.2, lt - J);
          cfg = { legR: [0.1, 0.1], legL: [-0.1, 0.1], armR: [2.75 + 0.2 * sin(lt * 3), 0.4], armL: [2.85, 0.15], mouth: 'laugh' };
        }
        const f = lt - J - 0.7, B = f > 0 ? max(0, 1 - f / 1.6) : 0;
        for (let k2 = 0; k2 < 10; k2++) {
          const a = PI * (0.05 + 0.9 * k2 / 9), d0 = 0.1 + 0.35 * smooth(0, 1.4, f), cx = gap + 0.09 * Z, cy = GL + 0.3 * Z;
          parts.push(Ln(cx + cos(a) * d0, cy + sin(a) * d0, cx + cos(a) * (d0 + 0.07), cy + sin(a) * (d0 + 0.07), 0.014, K5, { b: 1.3 * B, wt: 0.03 }));
        }
      }
      parts.push(...place(ladParts(cfg).parts, { x, y, s: S, rot }));
      drawParts(o, nP, r, parts);
      skyFill(o, nP, n, r, { t, lt, A, kind: 'stars', floor: GL });
    },
  },
  // ---------- beach rave scenes (added for Still in the Coconut Lounge) ----------
  // Colour spots assume a 7-colour palette: night, indigo, electric blue, cyan, magenta, gold, cream.

  goldstreet: {
    describe: 'A sunny street seen down its length, glowing gold in the late sun, with palm trees along both sides and their long shadows swaying across the road, and a low sun and a far-off town at the end. Palm shadows, a golden street, a hot afternoon in town, "city noise".',
    params: { wind: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const YH = 0.08, CAM = 1.05, W = p.wind;
      const PALMS = [[-1.75, 1.7], [-1.75, 2.8], [-1.75, 4.4], [-1.75, 7], [-1.75, 11.5], [1.75, 2.2], [1.75, 3.5], [1.75, 5.6], [1.75, 9]];
      const sway = PALMS.map((q, k) => 0.06 * W * sin(lt * 1.1 + k * 2.1) + 0.03 * W * sin(lt * 2.3 + k));
      // palm trees, drawn with the shared palmParts at their depth
      let parts = [];
      PALMS.forEach(([X, z], k) => {
        parts = parts.concat(place(palmParts(0, 1, lt * W, 0.62, 0.36, k * 1.7), { x: X / z, y: YH - CAM / z, s: 2.3 / z, fx: X < 0 ? 1 : -1 }));
      });
      const nP = floor(n * 0.17);
      drawParts(o, nP, r, parts);
      const sunX = -0.72 * min(A, 1.3), sunY = 0.42;
      for (let i = nP; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.7) { // the ground: road, kerbs, pavements, with palm shadows
          y = -1.05 + r3[i] * (YH - 0.012 + 1.05);
          const z = CAM / (YH - y);
          x = r2[i] < 0.7 ? (r1[i] * 2 - 1) * 1.3 / z : (r1[i] * 2 - 1) * A * 1.05;
          const X = x * z;
          const ax = abs(X);
          let shade = 0;
          for (let k = 0; k < PALMS.length; k++) {
            const [px, pz] = PALMS[k];
            const L = 3.0, dx = X - px, zc = pz - 0.18 * dx;
            if (dx > 0 && dx < L && abs(z - zc) < 0.05 + 0.015 * dx) shade = 1;
            const cxs = px + L + 0.5 * sway[k] * 6, czs = pz - 0.18 * (L + 0.5);
            const ex = (X - cxs) / 0.55, ez = (z - czs) / 0.32;
            if (ex * ex + ez * ez < 1 + 0.25 * sin(Math.atan2(ez, ex) * 7 + k)) shade = 1;
          }
          if (ax < 1.25) { // road
            c = 0.83 + 0.05 * r4[i]; b = 0.5 + 0.3 * r4[i];
            if (ax < 0.05 && fract(z * 0.45) < 0.5) { c = 1; b = 0.75; }
            if (ax > 1.2) { c = 1; b = 0.6; }
          } else if (ax < 2.6) { c = 0.67; b = 0.25 + 0.15 * r4[i]; }
          else { c = 0.33; b = 0.08 + 0.08 * r4[i]; }
          if (shade) { c = 0.17; b *= 0.12; }
          b *= 0.45 + 0.55 * smooth(YH - 0.01, YH - 0.25, y); // haze towards the far end
          s *= 0.7 + 0.5 * smooth(YH, -1, y);
        } else if (v < 0.8) { // low gold sun with a glow
          const rho = sqrt(r2[i]), th = r1[i] * TAU, R = 0.13;
          if (r3[i] < 0.6) { x = sunX + R * rho * cos(th); y = sunY + R * rho * sin(th); c = 0.83 + 0.15 * (1 - rho); b = 0.6 + 0.5 * (1 - rho); }
          else { const d = R * (1.1 + 2.2 * pow(r2[i], 1.4)); x = sunX + d * cos(th); y = sunY + d * sin(th); c = 0.78; b = 0.25 * (1 - r2[i]); }
        } else if (v < 0.87) { // a far town at the end of the street
          const k = floor(r1[i] * 13), bx = (k - 6) * 0.055, h = 0.04 + 0.11 * hash(k + 7);
          x = bx + (r2[i] - 0.5) * 0.05; y = YH + r3[i] * h;
          c = 0.33 + 0.17 * hash(k + 2); b = (r2[i] < 0.08 || r2[i] > 0.92 || r3[i] > 0.94 ? 0.45 : 0.12) + (hash(k * 3 + floor(r3[i] * 6)) > 0.75 && r2[i] > 0.3 && r2[i] < 0.6 ? 0.4 : 0);
        } else { // warm haze in the sky, magenta near the horizon, blue above
          x = (r1[i] * 2 - 1) * A * 1.05; y = YH + pow(r3[i], 0.9) * (1.05 - YH);
          const tw = 0.5 + 0.5 * sin(t * (0.4 + r2[i]) + r4[i] * 30);
          c = y < 0.4 ? 0.67 : 0.4; b = (y < 0.4 ? 0.1 : 0.05) + 0.12 * tw * tw;
          x += 0.05 * sin(lt * 0.15 + r0[i] * 30);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b * (0.9 + 0.1 * intensity); o.s[i] = s;
      }
    },
  },

  silentphone: {
    describe: 'A smartphone buzzing with notification bubbles, with rings of noise spreading around it. At muteAt seconds it goes silent: the bubbles float up and fade, a crossed-out bell appears, the screen dims and the noise settles into calm drifting dots. "Phone on silent", "world on mute", switching off, no more noise.',
    params: { muteAt: 1.5, size: 1 },
    fill(o, n, { t, lt, A, r, p }) {
      const [r0, r1, r2, r3, r4] = r;
      const m = smooth(p.muteAt, p.muteAt + 1.8, lt); // 0 buzzing .. 1 silent
      const parts = [
        { k: 'rect', x: 0, y: 0, w: 0.56, h: 1.04, c: 0.5, fill: 0.06, b: 0.95 },
        { k: 'rect', x: 0, y: 0, w: 0.48, h: 0.9, c: 0.33, fill: 0.85, b: 0.2 - 0.12 * m, wt: 0.5 },
        { k: 'line', x1: -0.06, y1: 0.48, x2: 0.06, y2: 0.48, w: 0.015, c: 0.5, b: 0.8, wt: 0.03 },
        { k: 'line', x1: -0.1, y1: -0.475, x2: 0.1, y2: -0.475, w: 0.012, c: 0.5, b: 0.7, wt: 0.04 },
      ];
      const NC = [0.67, 0.83, 0.5, 0.67];
      for (let k = 0; k < 4; k++) { // notification bubbles drift up and away when muted
        const f = clamp01(m * 1.4 - k * 0.12);
        const y = 0.3 - k * 0.15 + f * (0.9 + 0.2 * k), x = 0.25 * f * (k % 2 ? 1 : -1);
        const b = 0.95 * (1 - f);
        parts.push({ k: 'rect', x, y, w: 0.38, h: 0.11, c: NC[k], fill: 0.3, b, wt: 0.25 },
          { k: 'circ', x: x - 0.14, y, rx: 0.03, c: 1, fill: 0.7, b, wt: 0.05 },
          { k: 'line', x1: x - 0.08, y1: y + 0.015, x2: x + 0.14, y2: y + 0.015, w: 0.012, c: 1, b: b * 0.7, wt: 0.05 },
          { k: 'line', x1: x - 0.08, y1: y - 0.02, x2: x + 0.06, y2: y - 0.02, w: 0.012, c: 1, b: b * 0.5, wt: 0.04 });
      }
      const bb = m * 1.15; // the bell with a slash
      parts.push({ k: 'circ', x: 0, y: -0.1, rx: 0.1, ry: 0.13, c: 0.83, half: true, fill: 0.35, b: bb, wt: 0.35 },
        { k: 'line', x1: -0.14, y1: -0.1, x2: 0.14, y2: -0.1, w: 0.025, c: 0.83, b: bb, wt: 0.12 },
        { k: 'circ', x: 0, y: -0.14, rx: 0.025, c: 0.83, fill: 0.8, b: bb, wt: 0.05 },
        { k: 'circ', x: 0, y: 0.045, rx: 0.015, c: 0.83, fill: 0.8, b: bb, wt: 0.03 },
        { k: 'line', x1: -0.15, y1: -0.24, x2: 0.15, y2: 0.1, w: 0.025, c: 0.67, b: bb * 1.05, wt: 0.15 });
      const nP = floor(n * 0.55), S = 1.05 * p.size;
      const jig = (1 - m) * 0.006 * sin(lt * 5);
      drawParts(o, nP, r, place(parts, { x: jig, y: 0.02, s: S, rot: (1 - m) * 0.02 * sin(lt * 4) }));
      for (let i = nP; i < n; i++) { // noise rings around the phone that settle into calm dots
        const k = floor(r1[i] * 5), f = fract(lt * 0.3 + k / 5), th = r2[i] * TAU;
        const R = 0.62 * S + f * 1.1, wob = 0.03 * sin(th * 9 + lt * 2 + k);
        const rx = (R + wob) * cos(th) * 0.9, ry = (R + wob) * sin(th);
        const sx = (r3[i] * 2 - 1) * A * 1.05 + 0.03 * sin(t * 0.12 + r4[i] * 9), sy = (r4[i] * 2 - 1) * 1.05 + 0.03 * cos(t * 0.1 + r3[i] * 9);
        const tw = 0.5 + 0.5 * sin(t * (0.4 + r0[i]) + r3[i] * 40);
        o.x[i] = rx + (sx - rx) * m; o.y[i] = ry + (sy - ry) * m;
        o.c[i] = m < 0.5 ? (k % 2 ? 0.67 : 0.5) : 0.4 + 0.5 * r4[i];
        o.b[i] = (1 - m) * 0.55 * (1 - f) * smooth(0, 0.08, f) + m * (0.04 + 0.22 * tw * tw);
        o.s[i] = 0.55 + 0.6 * r4[i];
      }
    },
  },

  neonsunset: {
    describe: 'A neon sunset: a huge striped sun half sunk at the horizon, shading from magenta to gold, over a glowing grid of electric blue lines gliding slowly towards you, with palm silhouettes on both sides and stars above. Neon sunset, "sky so loud", a beach rave, synth and dance songs. speed sets how fast the grid glides.',
    params: { size: 1, speed: 1, palms: true },
    fill(o, n, { t, lt, A, r, p, intensity, audio }) {
      const [r0, r1, r2, r3, r4] = r;
      const YH = -0.1, sp = p.speed * (0.8 + 0.2 * intensity);
      const R = 0.52 * p.size * (1 + 0.05 * (audio.energy - 0.5));
      let i0 = 0;
      if (p.palms) {
        const px = min(A * 0.8, 1.3);
        const parts = place(palmParts(0, 1, lt, 0.2, 0.22, 0), { x: -px, y: -1.02, s: 1.55 })
          .concat(place(palmParts(0, 1, lt, 0.2, 0.22, 2.2), { x: px, y: -1.02, s: 1.35, fx: -1 }));
        i0 = floor(n * 0.15);
        drawParts(o, i0, r, parts.map((q) => ({ ...q, b: (q.b ?? 1) * 0.75 })));
      }
      for (let i = i0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.36) { // the striped sun
          const rho = sqrt(r2[i]), th = r1[i] * PI;
          x = R * rho * cos(th); y = YH + R * rho * sin(th);
          const h = (y - YH) / R;
          c = 0.67 + 0.26 * clamp01(h * 1.1); b = 0.55 + 0.35 * (1 - rho) + (rho > 0.96 ? 0.35 : 0);
          if (h < 0.6) { // slow drifting stripes cut into the lower half
            const band = fract(h / 0.1 + lt * 0.12 * sp), gap = 0.55 * (1 - h / 0.6);
            if (band < gap) b *= 0.06;
          }
        } else if (v < 0.44) { // glow around the sun
          const th = r1[i] * PI, u = pow(r2[i], 1.5), d = R * (1.04 + 0.7 * u);
          x = d * cos(th); y = YH + d * sin(th); c = 0.72; b = 0.28 * (1 - u);
        } else if (v < 0.82) { // the grid
          const G = 1.08 + YH;
          if (r1[i] < 0.42) { // horizontal lines gliding towards you
            const k = floor(r2[i] * 12), f = fract(k / 12 + lt * 0.07 * sp);
            y = YH - 0.015 - G * pow(f, 2.4); x = (r3[i] * 2 - 1) * A * 1.05;
            c = 0.33 + 0.2 * f; b = 0.18 + 0.75 * f; s *= 0.7 + 0.6 * f;
          } else if (r1[i] < 0.92) { // lines running to the horizon
            const k = floor(r2[i] * 23) - 11, q = r3[i];
            y = YH - 0.015 - G * q; x = k * 0.32 * q * 1.6;
            c = 0.33 + 0.15 * q; b = 0.12 + 0.6 * q; s *= 0.7 + 0.6 * q;
          } else { // the bright horizon line
            x = (r3[i] * 2 - 1) * A * 1.05; y = YH - 0.01 + (r2[i] - 0.5) * 0.008; c = 0.67; b = 0.6 + 0.3 * smooth(0.9, 0, abs(x));
          }
          // the sun's reflection glow on the grid
          if (abs(x) < R && y > YH - 0.35) { c = c + (0.67 - c) * 0.6; b *= 1.3; }
        } else { // stars
          const tw = 0.5 + 0.5 * sin(t * (0.5 + r2[i] * 1.3) + r3[i] * 40);
          x = (r1[i] * 2 - 1) * A * 1.05; y = YH + 0.05 + pow(r3[i], 0.7) * (1.1 - YH);
          c = r4[i] < 0.6 ? 1 : 0.5; b = 0.05 + 0.4 * tw * tw * smooth(0.1, 0.5, y);
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  glowsticks: {
    describe: 'A beach at night: dark waves glittering, foam rolling in and out over the sand, and glow sticks in electric colours swinging slow arcs through the air, each leaving a soft trail of light. Glow sticks, a beach party, "by the shore", a night rave on the sand.',
    params: { count: 7, speed: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const N = max(1, min(12, floor(p.count))), YH = 0.12, sp = p.speed * (0.85 + 0.15 * intensity);
      const SC = [0.33, 0.67, 0.83, 0.5, 0.67, 0.33, 0.83];
      const stick = (k, tt) => { // pivot (the hand) and direction of glow stick k at time tt
        const px = ((k + 0.5) / N * 2 - 1) * min(A, 1.6) * 0.85 + 0.08 * (hash(k) - 0.5), py = -0.3 + 0.32 * hash(k + 3);
        const w = (0.8 + 0.5 * hash(k + 5)) * sp, a = (hash(k + 9) - 0.5) * 0.6 + 1.0 * sin(tt * w + k * 1.9);
        return [px, py, sin(a), cos(a)];
      };
      for (let i = 0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.38) { // glow sticks and their trails
          const k = floor(r1[i] * N);
          c = SC[k % SC.length];
          const fl = 0.88 + 0.12 * sin(lt * 1.7 + k * 2.3);
          if (r2[i] < 0.45) { const [px, py, dx, dy] = stick(k, lt), u = 0.05 + r3[i] * 0.2, wd = (r4[i] - 0.5) * 0.022;
            x = px + dx * u - dy * wd; y = py + dy * u + dx * wd; b = 1.15 * fl; s *= 1.25; }
          else { const lag = pow(r3[i], 1.3) * 0.7, [px, py, dx, dy] = stick(k, lt - lag), u = 0.12 + r4[i] * 0.13;
            x = px + dx * u; y = py + dy * u; b = 0.7 * fl * pow(1 - lag / 0.7, 2); }
        } else if (v < 0.68) { // the sea
          const d = pow(r3[i], 1.4), shore = -0.42;
          y = YH - 0.01 - d * (YH - shore); x = (r1[i] * 2 - 1) * A * 1.05;
          const sh = 0.5 + 0.5 * sin(x * (14 - 8 * d) + t * 1.1 + d * 30);
          c = 0.33 + 0.2 * r2[i]; b = 0.1 + 0.4 * sh * sh * (0.4 + 0.6 * d);
        } else if (v < 0.78) { // foam rolling in and out
          x = (r1[i] * 2 - 1) * A * 1.05;
          y = -0.43 - 0.06 * sin(lt * 0.45) + 0.025 * sin(x * 3 + lt * 0.7) - r3[i] * r3[i] * 0.04;
          c = 1; b = 0.25 + 0.35 * (1 - r3[i]);
        } else if (v < 0.94) { // sand
          x = (r1[i] * 2 - 1) * A * 1.05; const top = -0.47 - 0.06 * sin(lt * 0.45) + 0.025 * sin(x * 3 + lt * 0.7);
          y = top - pow(r3[i], 1.2) * (1.05 + top);
          c = 0.83; b = 0.05 + 0.08 * r2[i] + (y > top - 0.05 ? 0.12 : 0);
        } else { // stars
          const tw = 0.5 + 0.5 * sin(t * (0.5 + r2[i]) + r3[i] * 40);
          x = (r1[i] * 2 - 1) * A * 1.05; y = YH + 0.03 + r3[i] * (1.05 - YH); c = 1; b = 0.05 + 0.3 * tw * tw;
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },

  moondance: {
    describe: 'A big moon over the night sea with a silver path of moonlight on the water, where glints of light twirl and dance, and two figures dancing slowly on the beach in its glow. Moonlight, "moonlight dancing over you", midnight, a night by the sea.',
    params: { size: 1, dancers: 2 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const YH = -0.08, SH = -0.6, mx = 0, my = 0.5, R = 0.2 * p.size;
      const N = max(0, min(2, floor(p.dancers)));
      let i0 = 0;
      if (N) {
        let parts = [];
        for (let k = 0; k < N; k++) {
          const ph = lt * 1.6 + k * 1.3, sd = N === 1 ? 0 : (k ? 1 : -1);
          const fig = riserParts({
            arms: [[1.5 + 0.7 * sin(ph), 0.5 + 0.3 * sin(ph + 1)], [2.3 + 0.4 * sin(ph + 2), 0.3 * sin(ph)]],
            legs: [[0.12 + 0.12 * max(0, sin(ph)), 0.25 * max(0, sin(ph))], [0.12 + 0.12 * max(0, -sin(ph)), 0.25 * max(0, -sin(ph))]],
            lean: 0.1 * sin(ph * 0.5) - sd * 0.06, c: 0.5, b: 0.95,
          });
          parts = parts.concat(place(fig, { x: sd * 0.2 + 0.04 * sin(lt * 0.4 + k), y: SH - 0.3, s: 0.55, fx: sd > 0 ? -1 : 1 }));
        }
        i0 = floor(n * 0.16);
        drawParts(o, i0, r, parts);
      }
      for (let i = i0; i < n; i++) {
        const v = r0[i];
        let x, y, c, b, s = 0.55 + 0.7 * r4[i];
        if (v < 0.2) { // the moon
          const rho = sqrt(r2[i]), th = r1[i] * TAU;
          x = mx + R * rho * cos(th); y = my + R * rho * sin(th);
          const crater = hash(floor(x * 40) * 7 + floor(y * 40) * 13) > 0.8 ? 0.6 : 1;
          c = 1; b = (0.55 + 0.35 * (1 - rho)) * crater + (rho > 0.96 ? 0.4 : 0);
        } else if (v < 0.27) { // halo
          const th = r1[i] * TAU, u = pow(r2[i], 1.5), d = R * (1.05 + 1.6 * u);
          x = mx + d * cos(th); y = my + d * sin(th); c = 0.6; b = 0.22 * (1 - u);
        } else if (v < 0.7) { // sea with a path of dancing glints
          const d = r2[i] < 0.5 ? r3[i] : pow(r3[i], 1.3), row = floor(d * 40);
          y = YH - 0.01 - d * (YH - SH);
          const pw = 0.08 + 0.55 * d;
          if (r2[i] < 0.5) { // path
            const ph = lt * (1.2 + r4[i]) + r1[i] * TAU;
            x = mx + (r1[i] * 2 - 1) * pw * (0.7 + 0.3 * sin(row * 2.1 + t * 0.8)) + 0.02 * cos(ph); y += 0.008 * sin(ph);
            const sh = 0.5 + 0.5 * sin(row * 3.3 + x * 12 - t * 1.5);
            c = 0.92 + 0.08 * r3[i]; b = (0.2 + 0.8 * sh * sh) * (0.5 + 0.5 * d);
          } else {
            x = (r1[i] * 2 - 1) * A * 1.05;
            const sh = 0.5 + 0.5 * sin(x * 16 - t * 1.2 + d * 25);
            c = 0.4; b = 0.08 + 0.3 * sh * sh * (0.4 + 0.6 * d);
          }
        } else if (v < 0.84) { // sand
          x = (r1[i] * 2 - 1) * A * 1.05; const top = SH + 0.015 * sin(x * 3 + lt * 0.5);
          y = top - pow(r3[i], 1.3) * (1.05 + top); c = 0.17 + 0.2 * r2[i]; b = 0.06 + 0.1 * r2[i] + (y > top - 0.02 ? 0.3 : 0);
        } else { // stars
          const tw = 0.5 + 0.5 * sin(t * (0.5 + r2[i]) + r3[i] * 40);
          x = (r1[i] * 2 - 1) * A * 1.05; y = YH + 0.04 + r3[i] * (1.05 - YH); c = 0.9 + 0.1 * r4[i]; b = 0.04 + 0.3 * tw * tw;
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b * (0.92 + 0.08 * intensity); o.s[i] = s;
      }
    },
  },

  rave: {
    describe: 'The Coconut Lounge as a beach rave: a big neon sign reading COCONUT LOUNGE over the stage, laser fans sweeping smoothly across the night sky in electric colours, palm silhouettes at the sides and a crowd with hands up in front. For the drop and the biggest choruses of a dance song. text sets the sign ("|" starts a second line); lasers is how many beams.',
    params: { text: 'COCONUT|LOUNGE', lasers: 10, speed: 1 },
    fill(o, n, { t, lt, A, r, p, intensity, audio }) {
      const [r0, r1, r2, r3, r4] = r;
      const sp = p.speed * (0.8 + 0.2 * intensity), glow = 0.9 + 0.2 * audio.energy;
      // the neon sign
      const lines = String(p.text).split('|').slice(0, 2);
      const nText = floor(n * 0.3), per = floor(nText / lines.length);
      lines.forEach((str, j) => {
        const T = sampleText(str), sc = min(0.42, (min(A, 1.7) * 0.82) / max(0.01, T.half));
        const cy = lines.length === 1 ? 0.5 : 0.62 - j * 0.3;
        const c = j ? 0.83 : 0.67, i0 = j * per, cnt = j === lines.length - 1 ? nText - i0 : per;
        textAt(o, i0, cnt, r, T, 0, cy + 0.008 * sin(lt * 0.9 + j), sc, c, 1.1 * glow);
        for (let i = i0; i < i0 + cnt; i++) if (r0[i] > 0.82) { // neon halo around the letters
          o.x[i] += (r3[i] - 0.5) * 0.06; o.y[i] += (r2[i] - 0.5) * 0.06; o.b[i] = 0.22 * glow; o.s[i] *= 1.3;
        }
      });
      // palms at the sides and the crowd in front
      const px = min(A * 0.85, 1.4);
      let parts = place(palmParts(0, 1, lt, 0.17, 0.2, 0), { x: -px, y: -1.02, s: 1.3 })
        .concat(place(palmParts(0, 1, lt, 0.17, 0.2, 1.7), { x: px, y: -1.02, s: 1.15, fx: -1 }));
      const M = 14;
      for (let j = 0; j < M; j++) {
        const hx = ((j + 0.5) / M * 2 - 1) * A * 0.98 + 0.03 * (hash(j) - 0.5), hy = -0.86 + 0.06 * hash(j + 4) + 0.015 * sin(lt * 1.3 + j * 1.1);
        parts.push(Ci(hx, hy, 0.05, 0.058, 0.5, { b: 0.9, fill: 0.5, wt: 0.06 }), Ln(hx, hy - 0.05, hx, -1.08, 0.09, 0.4, { b: 0.5, wt: 0.06 }));
        if (j % 2 === 0 || hash(j + 8) > 0.5) for (const sd of [-1, 1]) {
          const a = PI / 2 + sd * (0.35 + 0.15 * sin(lt * 1.4 + j + sd)), L = 0.24;
          const ex = hx + sd * 0.035 + L * cos(a), ey = hy - 0.04 + L * sin(a);
          parts.push(Ln(hx + sd * 0.035, hy - 0.04, ex, ey, 0.025, 0.5, { b: 0.9, wt: 0.05 }), Ci(ex, ey + 0.015, 0.018, 0.022, 0.83, { b: 1, fill: 0.6, wt: 0.02 }));
        }
      }
      const nParts = floor(n * 0.26);
      drawParts(o, nParts, r, parts, nText);
      // laser fans from the stage and slow glitter
      const L = max(2, floor(p.lasers)), LC = [0.33, 0.5, 0.67, 0.83, 0.33];
      for (let i = nText + nParts; i < n; i++) {
        let x, y, c, b, s = 0.5 + 0.6 * r4[i];
        if (r0[i] < 0.75) {
          const k = floor(r1[i] * L), side = k % 2 ? 1 : -1, ox = side * 0.3, oy = -0.62;
          const a = PI / 2 + side * (0.25 + 0.55 * (0.5 + 0.5 * sin(lt * 0.55 * sp + k * 0.8))) * (k % 4 < 2 ? 1 : 0.55) - side * 0.12;
          const d = 0.05 + pow(r2[i], 0.85) * 2.3;
          x = ox + d * cos(a) + (r3[i] - 0.5) * 0.004 * d; y = oy + d * sin(a);
          c = LC[k % LC.length]; b = (0.75 - 0.25 * r2[i]) * (0.75 + 0.25 * intensity) * glow; s *= 0.8;
        } else {
          const f = fract(r3[i] - lt * 0.05 * (0.6 + r2[i]));
          x = (r1[i] * 2 - 1) * A * 1.05 + 0.04 * sin(lt * 0.7 + r2[i] * 20); y = -0.7 + f * 1.8;
          c = [0.5, 0.67, 0.83][floor(r2[i] * 3)]; b = 0.5 * sin(PI * f) * (0.5 + 0.5 * sin(t * 1.3 + r4[i] * 30));
        }
        o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
      }
    },
  },
};

// ---------- helpers for the resilience scenes ----------

// A simple glowing stick figure standing with its feet at 0,0, about 1 unit tall.
// arms/legs: [[upper, lower], [upper, lower]] for the left and right side. Upper angle 0 hangs
// straight down, PI/2 points out to the side, about 2.5 is raised in a V. Lower bends the elbow/knee.
// lean tilts the body (positive = to the right).
function riserParts({ arms, legs, lean = 0, c = 0.83, b = 1 }) {
  const hip = [0, 0.42];
  const neck = [hip[0] + 0.33 * sin(lean), hip[1] + 0.33 * cos(lean)];
  const head = [neck[0] + 0.1 * sin(lean), neck[1] + 0.1 * cos(lean)];
  const parts = [{ k: 'line', x1: hip[0], y1: hip[1], x2: neck[0], y2: neck[1], w: 0.07, c, b }];
  [-1, 1].forEach((sd, j) => {
    const sh = [neck[0] + sd * 0.04, neck[1] - 0.03];
    const a1 = -PI / 2 + sd * arms[j][0] - lean, el = [sh[0] + 0.17 * cos(a1), sh[1] + 0.17 * sin(a1)];
    const a2 = a1 + sd * arms[j][1], hd = [el[0] + 0.16 * cos(a2), el[1] + 0.16 * sin(a2)];
    parts.push({ k: 'line', x1: sh[0], y1: sh[1], x2: el[0], y2: el[1], w: 0.045, c, b }, { k: 'line', x1: el[0], y1: el[1], x2: hd[0], y2: hd[1], w: 0.04, c, b });
    const hs = [hip[0] + sd * 0.03, hip[1]];
    const l1 = -PI / 2 + sd * legs[j][0], kn = [hs[0] + 0.21 * cos(l1), hs[1] + 0.21 * sin(l1)];
    const l2 = l1 - sd * legs[j][1], ft = [kn[0] + 0.21 * cos(l2), kn[1] + 0.21 * sin(l2)];
    parts.push({ k: 'line', x1: hs[0], y1: hs[1], x2: kn[0], y2: kn[1], w: 0.055, c, b }, { k: 'line', x1: kn[0], y1: kn[1], x2: ft[0], y2: ft[1], w: 0.05, c, b });
  });
  parts.push({ k: 'circ', x: head[0], y: head[1], rx: 0.075, c, b: b * 1.05, fill: 0.6 });
  return parts;
}

// ---------- helpers for the stage show scenes ----------

// Words drawn with pixels i0 .. i0+cnt-1, centred on x,y. size is about the letter height;
// the words shrink to fit maxW wide. b scales the brightness (0 hides them).
function textFill(o, i0, cnt, r, str, { x = 0, y = 0, size = 0.5, maxW = 1.6, c = K5, b = 1 }) {
  const [r0, r1, r2, r3, r4] = r;
  const T = sampleText(str || ' ');
  const f = min(size / 0.7, (maxW / 2) / max(0.01, T.half));
  for (let i = i0; i < i0 + cnt; i++) {
    const j = floor(r1[i] * T.count);
    o.x[i] = x + T.pts[j * 2] * f + (r2[i] - 0.5) * 0.004;
    o.y[i] = y + T.pts[j * 2 + 1] * f + (r3[i] - 0.5) * 0.004;
    o.c[i] = c; o.b[i] = (r0[i] < 0.85 ? 0.9 : 0.3) * b; o.s[i] = 0.55 + 0.6 * r4[i];
  }
}

// The stage behind a scene: curtains at both sides with a scalloped top, a floor with boards
// below y = floor, a soft spotlight cone falling on x = beam (spot scales it, 0 = off) and
// dust glittering in the light. Fills pixels i0 .. i0+cnt-1.
function stageFill(o, i0, cnt, r, { t, lt, A, floor: F = -0.58, beam = 0, spot = 1 }) {
  const [r0, r1, r2, r3, r4] = r;
  const W = A * 1.05;
  for (let i = i0; i < i0 + cnt; i++) {
    let x, y, c, b, s = 0.5 + 0.6 * r4[i];
    const v = r0[i];
    if (v < 0.3) { // curtains, gathered towards the top corners
      const sd = r1[i] < 0.5 ? -1 : 1, u = (r1[i] < 0.5 ? r1[i] : r1[i] - 0.5) * 2;
      y = r3[i] * 2.1 - 1.05;
      const wdt = 0.2 + 0.2 * (1 - (y + 1.05) / 2.1) + 0.01 * sin(lt * 0.6);
      x = sd * (W - u * wdt);
      const fold = 0.5 + 0.5 * cos(u * TAU * 2.5 + 0.4 * sin(lt * 0.5 + y * 2));
      c = K3; b = 0.2 + 0.6 * fold * fold; s *= 1.3;
    } else if (v < 0.36) { // scalloped valance along the top
      x = (r1[i] * 2 - 1) * W; const sc = abs(sin(x * 5));
      y = 1.05 - r3[i] * (0.06 + 0.06 * sc);
      c = K3; b = r3[i] > 0.85 ? 0.7 : 0.25;
    } else if (v < 0.58) { // floor boards
      const d = pow(r3[i], 1.2) * (F + 1.06);
      x = (r1[i] * 2 - 1) * W; y = F - d;
      const line = fract(d * 9) < 0.12;
      c = K2; b = d < 0.012 ? 0.7 : line ? 0.28 : 0.08;
      if (d < 0.012) c = K5;
    } else if (v < 0.86) { // spotlight cone and its pool on the floor
      if (r2[i] < 0.3) {
        const th = r1[i] * TAU, rho = sqrt(r3[i]);
        x = beam + 0.5 * rho * cos(th); y = F - 0.02 + 0.07 * rho * sin(th);
        c = K6; b = (0.1 + 0.2 * (1 - rho)) * spot;
      } else {
        const u = r3[i], topx = beam * 0.3;
        const half = 0.06 + 0.42 * u;
        x = topx + (beam - topx) * u + (r1[i] * 2 - 1) * half; y = 1.05 + (F - 1.05) * u;
        c = K5 + 0.17 * r4[i]; b = (0.05 + 0.07 * u) * spot;
      }
    } else { // dust and glitter twinkling in the air
      const tw = 0.5 + 0.5 * sin(t * (0.6 + r2[i] * 1.6) + r1[i] * 50);
      x = (r1[i] * 2 - 1) * W * 0.9 + 0.03 * sin(t * 0.2 + r3[i] * 20); y = F + r3[i] * (1 - F) + 0.04 * sin(t * 0.15 + r1[i] * 30);
      c = r4[i] < 0.6 ? K6 : K5; b = 0.04 + 0.35 * tw * tw; s *= 0.8;
    }
    o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
  }
}

// Four-pointed sparkles popping out and fading around the middle of the screen (count of them).
function starBursts(o, i0, cnt, r, { lt, A, count, c = K5 }) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + cnt; i++) {
    const k = floor(r0[i] * count), f = fract(lt * 0.4 + hash(k + 2));
    const cx = (hash(k + 5) * 2 - 1) * min(A, 1.6) * 0.85, cy = (hash(k + 9) * 2 - 1) * 0.8;
    const R = (0.03 + 0.05 * hash(k + 4)) * sin(PI * f), arm = floor(r1[i] * 4), u = r2[i] * R;
    const a = arm * PI / 2 + 0.3 * lt;
    o.x[i] = cx + cos(a) * u; o.y[i] = cy + sin(a) * u;
    o.c[i] = r4[i] < 0.3 ? K6 : c; o.b[i] = (1 - r2[i] * 0.7) * sin(PI * f) * 0.9; o.s[i] = 0.6 + 0.6 * r4[i];
  }
}

// Narrows parts sideways around x = cx (k = 1 normal, 0 edge-on, -1 mirrored): a figure spinning.
// Each part keeps its pixel share, so pixels do not jump between parts while it turns.
function squashX(parts, k, cx = 0) {
  const X = (x) => cx + (x - cx) * k, ak = max(0.06, abs(k));
  return parts.map((q) => {
    const p = { ...q, wt: partWeight(q) };
    if (q.k === 'line') { p.x1 = X(q.x1); p.x2 = X(q.x2); }
    else if (q.k === 'tri') { p.x1 = X(q.x1); p.x2 = X(q.x2); p.x3 = X(q.x3); }
    else { p.x = X(q.x); if (q.rx !== undefined) p.rx = q.rx * ak; if (q.k === 'rect') p.w = q.w * ak; }
    return p;
  });
}

// The showman's head, centred on 0,0, about 0.13 across: quiff of gold hair, shades or eyes,
// a grin or a surprised "o". nod 0..1 tips the face down.
function performerHead({ nod = 0, mouth = 'grin', shades = true }, lt) {
  const fy = -0.025 * nod;
  const parts = [
    Ci(0, 0, 0.12, 0.13, K4, { fill: 0.3 }),
    Ac(0, 0.015, 0.125, 0.125, 0.08 * PI, 0.92 * PI, 0.045, K5, { b: 1.05 }),
    Ci(-0.035, 0.125, 0.075, 0.035, K5, { fill: 0.7, rot: 0.35, b: 1.1 }),
  ];
  if (shades) {
    parts.push(Ci(-0.052, 0.02 + fy, 0.045, 0.03, K2, { fill: 0.85, b: 1.7 }), Ci(0.052, 0.02 + fy, 0.045, 0.03, K2, { fill: 0.85, b: 1.7 }),
      Ln(-0.01, 0.028 + fy, 0.01, 0.028 + fy, 0.01, K2, { b: 1.5, wt: 0.01 }),
      Ln(-0.07, 0.03 + fy, -0.045, 0.04 + fy, 0.008, K6, { b: 1.4, wt: 0.015 }), Ln(0.035, 0.03 + fy, 0.06, 0.04 + fy, 0.008, K6, { b: 1.4, wt: 0.015 }));
  } else {
    parts.push(Ci(-0.045, 0.02 + fy, 0.016, 0.022, K6, { fill: 0.15, b: 1.8, wt: 0.04 }), Ci(0.045, 0.02 + fy, 0.016, 0.022, K6, { fill: 0.15, b: 1.8, wt: 0.04 }));
  }
  if (mouth === 'o') parts.push(Ci(0, -0.06 + fy, 0.022, 0.028, K3, { fill: 0.3, b: 1.3, wt: 0.04 }));
  else parts.push(Ac(0, -0.03 + fy, 0.065, 0.045, PI * 1.12, PI * 1.88, 0.016, K3, { b: 1.4, wt: 0.06 }), Ln(-0.05, -0.058 + fy, 0.05, -0.058 + fy, 0.008, K6, { b: 0.9, wt: 0.02 }));
  return parts;
}

// Standing pose of the showman. Angles in radians: -PI/2 hangs straight down, 0 points right.
// arms/legs: [[upper, lower] of his left (our left, -x), [upper, lower] of the other].
const POSE_STAND = {
  x: 0, rot: 0, hip: [0, 0], lean: 0, nod: 0, sq: 1, mouth: 'grin',
  arms: [[-PI / 2 - 0.18, -PI / 2 - 0.05], [-PI / 2 + 0.18, -PI / 2 + 0.05]],
  legs: [[-PI / 2 - 0.1, -PI / 2 - 0.04], [-PI / 2 + 0.1, -PI / 2 + 0.04]],
};
// The disco pose: one hand on the hip, the other pointing up to the sky.
const POSE_DISCO = {
  ...POSE_STAND, hip: [0.03, 0], lean: -0.08,
  arms: [[-PI + 0.55, -0.35], [PI / 2 - 0.6, PI / 2 - 0.35]],
  legs: [[-PI / 2 - 0.28, -PI / 2 - 0.1], [-PI / 2 + 0.06, -PI / 2 + 0.02]],
};

function lerpPose(a, b, e) {
  const L = (u, v) => u + (v - u) * e;
  return {
    x: L(a.x, b.x), rot: L(a.rot, b.rot), lean: L(a.lean, b.lean), nod: L(a.nod, b.nod), sq: L(a.sq, b.sq),
    hip: [L(a.hip[0], b.hip[0]), L(a.hip[1], b.hip[1])], mouth: e < 0.5 ? a.mouth : b.mouth,
    arms: a.arms.map((ar, k) => [L(ar[0], b.arms[k][0]), L(ar[1], b.arms[k][1])]),
    legs: a.legs.map((lg, k) => [L(lg[0], b.legs[k][0]), L(lg[1], b.legs[k][1])]),
  };
}

// The pose at lt seconds for a move ("strut", "nod", "pose", "spin", "trip"); p: moveAt, speed.
function performerPose(move, lt, p) {
  const at = p.moveAt ?? 1.5, sp = p.speed ?? 1;
  const strut = (u) => {
    const ph = u * TAU * 0.77 * sp, sw = sin(ph), lL = max(0, sw), lR = max(0, -sw);
    return {
      ...POSE_STAND, x: 0.12 * sin(u * 0.3), rot: 0.03 * sin(ph), hip: [0.025 * sw, -0.025 * (lL + lR)], lean: -0.07, nod: 0.5 + 0.5 * sin(ph * 2),
      arms: [[-PI / 2 - 0.3 - 0.3 * sw, -PI / 2 + 0.25 - 0.3 * sw], [-PI / 2 + 0.3 - 0.3 * sw, -PI / 2 - 0.25 - 0.3 * sw]],
      legs: [[-PI / 2 - 0.1 - 0.75 * lL, -PI / 2 - 0.04 + 0.3 * lL], [-PI / 2 + 0.1 + 0.75 * lR, -PI / 2 + 0.04 - 0.3 * lR]],
    };
  };
  const sway = (u) => ({ ...POSE_DISCO, hip: [0.03 + 0.025 * sin(u * 1.6), 0], rot: 0.02 * sin(u * 1.6), arms: [POSE_DISCO.arms[0], [PI / 2 - 0.6 + 0.08 * sin(u * 1.6), PI / 2 - 0.35 + 0.1 * sin(u * 1.6)]] });
  if (move === 'pose') return sway(lt);
  if (move === 'nod') {
    return { ...POSE_STAND, hip: [0.02 * sin(lt * 0.8), 0], rot: 0.015 * sin(lt * 0.8), nod: 0.5 + 0.5 * sin(lt * 1.8),
      arms: [[-PI / 2 - 0.18, -PI / 2 - 0.05], [-PI / 2 + 0.35, PI / 2 + 0.3]] };
  }
  if (move === 'spin') {
    const out = { ...POSE_STAND, arms: [[PI - 0.15, PI - 0.05], [0.15, 0.05]], legs: [[-PI / 2 - 0.05, -PI / 2], [-PI / 2 + 0.05, -PI / 2]] };
    const e1 = smooth(at - 0.5, at, lt), e2 = smooth(at + 1.3, at + 1.9, lt);
    const q = lerpPose(lerpPose(sway(lt), out, e1), sway(lt), e2);
    q.sq = cos(TAU * smooth(at, at + 1.4, lt));
    return q;
  }
  if (move === 'trip') {
    if (lt < at) return strut(lt);
    const w = sin(lt * 6);
    const fall = { ...POSE_STAND, x: strut(at).x + 0.08, rot: -0.45, lean: 0.1, mouth: 'o', nod: 0,
      arms: [[PI / 2 + 0.55 + 0.3 * w, PI / 2 + 0.9 + 0.3 * w], [PI / 2 - 0.55 - 0.3 * w, PI / 2 - 0.9 - 0.3 * w]],
      legs: [[-PI / 2 - 0.05, -PI / 2], [-PI / 2 + 0.75, -PI / 2 + 0.2]] };
    const e1 = smooth(at, at + 0.45, lt), e2 = smooth(at + 0.9, at + 1.8, lt);
    const d = sway(lt); d.x = fall.x;
    return lerpPose(lerpPose(strut(at), fall, e1), d, e2);
  }
  return strut(lt);
}

// The showman in a sharp suit standing on y = 0, about 1.05 tall (pose from performerPose).
// prop: "clipboard" or "mic" held in his right hand (our right, +x).
function performerParts(q, lt, prop = 'none') {
  const lean = q.lean, hx = q.hip[0], hy = 0.47 + q.hip[1];
  const tx = sin(lean), ty = cos(lean), nx = cos(lean), ny = -sin(lean);
  const neck = [hx + 0.33 * tx, hy + 0.33 * ty];
  const sh = (s) => [neck[0] + s * 0.12 * nx - 0.03 * tx, neck[1] + s * 0.12 * ny - 0.03 * ty];
  const hp = (s) => [hx + s * 0.09 * nx, hy + s * 0.09 * ny];
  const along = (d) => [neck[0] - d * tx, neck[1] - d * ty];
  const parts = [];
  [-1, 1].forEach((s, k) => {
    const [a1, a2] = q.legs[k];
    const h = hp(s * 0.55), kn = [h[0] + 0.23 * cos(a1), h[1] + 0.23 * sin(a1)], ft = [kn[0] + 0.23 * cos(a2), kn[1] + 0.23 * sin(a2)];
    parts.push(Ln(h[0], h[1], kn[0], kn[1], 0.075, K2), Ln(kn[0], kn[1], ft[0], ft[1], 0.07, K2),
      Ci(ft[0] + s * 0.035, ft[1] - 0.005, 0.065, 0.03, K3, { fill: 0.6, b: 1.1 }));
  });
  const [sl, sr, hl, hr] = [sh(-1), sh(1), hp(-1.15), hp(1.15)];
  parts.push(Tr(sl[0], sl[1], sr[0], sr[1], hr[0], hr[1], K2, { fill: 0.6 }), Tr(sl[0], sl[1], hr[0], hr[1], hl[0], hl[1], K2, { fill: 0.6 }));
  const vb = along(0.17), ne = (s, d = 0) => [neck[0] + s * 0.055 * nx - d * tx, neck[1] + s * 0.055 * ny - d * ty];
  parts.push(Tr(...ne(-1), ...ne(1), ...vb, K6, { fill: 0.7, b: 0.65 }));
  parts.push(Ln(...along(0.01), ...along(0.21), 0.035, K3, { b: 1.4 }));
  parts.push(Ln(...ne(-1.2), ...along(0.2), 0.014, K5, { b: 1.1 }), Ln(...ne(1.2), ...along(0.2), 0.014, K5, { b: 1.1 }));
  const bt = along(0.26);
  parts.push(Ci(bt[0], bt[1], 0.016, 0.016, K5, { fill: 0.8, b: 1.4, wt: 0.03 }));
  const pq = [neck[0] - 0.08 * nx - 0.1 * tx, neck[1] - 0.08 * ny - 0.1 * ty];
  parts.push(Tr(pq[0] - 0.03, pq[1], pq[0] + 0.03, pq[1], pq[0], pq[1] + 0.035, K3, { fill: 0.8, b: 1.3, wt: 0.03 }));
  let hand = [0, 0];
  [-1, 1].forEach((s, k) => {
    const [a1, a2] = q.arms[k];
    const S2 = sh(s), el = [S2[0] + 0.2 * cos(a1), S2[1] + 0.2 * sin(a1)], hd = [el[0] + 0.19 * cos(a2), el[1] + 0.19 * sin(a2)];
    parts.push(Ln(S2[0], S2[1], el[0], el[1], 0.065, K2), Ln(el[0], el[1], hd[0], hd[1], 0.06, K2), Ci(hd[0], hd[1], 0.042, 0.042, K4, { fill: 0.6 }));
    if (s > 0) hand = hd;
  });
  if (prop === 'clipboard') {
    parts.push(Rb(hand[0] + 0.03, hand[1] - 0.06, 0.16, 0.21, K6, { b: 0.7, fill: 0.3 }), Rb(hand[0] + 0.03, hand[1] + 0.15, 0.06, 0.025, K5, { b: 1.2, wt: 0.04 }));
  } else if (prop === 'mic') {
    parts.push(Ln(hand[0], hand[1] - 0.03, hand[0], hand[1] + 0.09, 0.025, K6, { b: 0.8 }), Ci(hand[0], hand[1] + 0.12, 0.035, 0.04, K5, { fill: 0.6, b: 1.3 }));
  }
  const hc = [neck[0] + 0.14 * tx, neck[1] + 0.14 * ty];
  parts.push(...place(performerHead({ nod: q.nod, mouth: q.mouth, shades: true }, lt), { x: hc[0], y: hc[1], rot: -lean * 0.6 }));
  return q.sq === 1 ? parts : squashX(parts, q.sq, hx);
}

// A thumbs up: a fist with the thumb pointing up, centred on 0,0.
function thumbParts() {
  return [Ci(0, 0, 0.09, 0.075, K4, { fill: 0.5 }), Ln(-0.03, 0.05, -0.03, 0.16, 0.05, K4), Ci(-0.03, 0.165, 0.025, 0.025, K4, { fill: 0.6, wt: 0.04 }),
    Ac(0.03, 0, 0.05, 0.02, -PI / 2, PI / 2, 0.01, K3, { b: 0.9, wt: 0.03 }), Ac(0.03, -0.04, 0.05, 0.02, -PI / 2, PI / 2, 0.01, K3, { b: 0.9, wt: 0.03 })];
}

// A big open jazz hand, palm facing us, fingers fanned wide, wrist at the bottom, centred on 0,0.
function jazzHandParts(lt) {
  const parts = [Ci(0, 0, 0.12, 0.11, K4, { fill: 0.35 }), Ln(0, -0.1, 0, -0.32, 0.08, K2, { b: 0.9 }), Ln(-0.05, -0.27, 0.05, -0.27, 0.02, K6, { b: 0.9, wt: 0.05 })];
  for (let k = 0; k < 4; k++) {
    const a = PI / 2 - (k - 1.5) * 0.48 + 0.04 * sin(lt * 5 + k * 1.3);
    const bx = (k - 1.5) * 0.06, by = 0.08;
    const L = k === 3 ? 0.17 : 0.22;
    parts.push(Ln(bx, by, bx + cos(a) * L, by + sin(a) * L, 0.038, K4, { b: 1.1 }), Ci(bx + cos(a) * L, by + sin(a) * L, 0.02, 0.02, K4, { fill: 0.5, b: 1.2, wt: 0.03 }));
  }
  parts.push(Ln(-0.1, -0.02, -0.26, 0.06 + 0.02 * sin(lt * 5 + 5), 0.042, K4, { b: 1.1 }));
  return parts;
}

// ---------- party kit (first used by "Being Bonus Is Freaking Awesome") ----------

// Confetti drifting down over the whole screen, pixels i0 .. i0+cnt-1. Loops smoothly.
function confetti(o, i0, cnt, r, { lt, A, speed = 1, bright = 1 }) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + cnt; i++) {
    const f = fract(r2[i] + lt * (0.05 + 0.06 * r3[i]) * speed);
    o.x[i] = (r1[i] * 2 - 1) * A * 1.05 + 0.06 * sin(lt * (0.8 + r4[i]) + r0[i] * 30);
    o.y[i] = 1.08 - f * 2.16;
    const k = floor(r0[i] * 3);
    o.c[i] = k === 0 ? K2 : k === 1 ? K3 : K4 + 0.1 * r4[i];
    o.b[i] = bright * (0.25 + 0.45 * (0.5 + 0.5 * sin(lt * (2 + 2 * r3[i]) + r0[i] * 50))) * smooth(0, 0.08, f) * smooth(1, 0.9, f);
    o.s[i] = 0.8 + 0.8 * r4[i];
  }
}

// Four-pointed twinkle stars at fixed spots (count of them) around a shape, pixels i0 .. i0+cnt-1.
function twinkles(o, i0, cnt, r, { lt, A, count = 14, avoid = 0.55, c = K6 }) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + cnt; i++) {
    const k = floor(r0[i] * count);
    let sx = (hash(k * 7.3 + 1) * 2 - 1) * A * 0.92, sy = (hash(k * 3.1 + 5) * 2 - 1) * 0.9;
    if (abs(sx) < avoid && abs(sy) < avoid) sx = sx < 0 ? sx - avoid : sx + avoid;
    const tw = 0.5 + 0.5 * sin(lt * (1.1 + hash(k + 9) * 1.2) + k * 2.1);
    const L = (0.035 + 0.05 * tw) * (0.7 + 0.6 * hash(k * 1.7));
    const arm = r1[i] < 0.5, u = (r2[i] * 2 - 1);
    const d = u * L * (1 - 0.0 * abs(u));
    o.x[i] = sx + (arm ? d : (r3[i] - 0.5) * 0.006);
    o.y[i] = sy + (arm ? (r3[i] - 0.5) * 0.006 : d);
    o.c[i] = c; o.b[i] = (0.25 + 0.9 * tw) * (1 - 0.8 * abs(u)); o.s[i] = 0.6 + 0.6 * r4[i];
  }
}

// Pixels i0 .. i0+cnt-1 spell list[idx] (stepping through words every `every` seconds), centred on cy.
function wordsFill(o, i0, cnt, r, { lt, A, list, every, size, cy = 0, pop = 0 }) {
  const [r0, r1, r2, r3, r4] = r;
  const idx = Math.max(0, Math.min(list.length - 1, floor(lt / every)));
  const e = idx > 0 ? smooth(0, Math.min(0.45, every * 0.6), lt - idx * every) : 1;
  const T1 = sampleText(list[idx]), T0 = idx > 0 ? sampleText(list[idx - 1]) : T1;
  const fit = (T) => Math.min(0.8 * size, (A * 0.85) / Math.max(0.01, T.half));
  const g = 1 + pop * (1 - smooth(0, 0.6, lt - idx * every)) * -0.12;
  const fa = fit(T1) * g, fb = fit(T0) * g;
  for (let i = i0; i < i0 + cnt; i++) {
    const ja = floor(r1[i] * T1.count), jb = floor(r1[i] * T0.count);
    const ax = T1.pts[ja * 2] * fa, ay = T1.pts[ja * 2 + 1] * fa;
    const bx = T0.pts[jb * 2] * fb, by = T0.pts[jb * 2 + 1] * fb;
    o.x[i] = bx + (ax - bx) * e + (r2[i] - 0.5) * 0.006;
    o.y[i] = cy + by + (ay - by) * e + (r3[i] - 0.5) * 0.006;
    o.b[i] = r0[i] < 0.85 ? 0.95 : 0.35; o.c[i] = 0.72 + 0.28 * r4[i]; o.s[i] = 0.6 + 0.7 * r4[i];
  }
}

// ---------- helpers for the storybook theatre scenes ----------

// The theatre frame: velvet curtains at the sides (shut 0..1 draws them closed), a scalloped
// valance with a gold fringe across the top, the stage floor edge and a row of candle footlights.
// Fills pixels i0 .. i0+cnt-1. noFloor:true leaves out the floor (for scenes with their own).
function theatreFill(o, i0, cnt, r, { t, A, shut = 0, glow = 1, noFloor = false }) {
  const [r0, r1, r2, r3, r4] = r;
  const W = A * 1.05 * (0.2 + 0.82 * shut), NF = 11;
  for (let i = i0; i < i0 + cnt; i++) {
    let v = r0[i], x, y, c, b, s = 0.55 + 0.6 * r4[i];
    if (noFloor && v >= 0.72 && v < 0.84) v = 0.3 + (v - 0.72) * 3;
    if (v < 0.56) { // side curtains, gathered narrower near the bottom when open
      const sd = r1[i] < 0.5 ? -1 : 1, NK = 4 + floor(5 * shut), crest = r3[i] < 0.55;
      y = -0.95 + fract(r3[i] * 7.31) * 1.95;
      const w = W * (1 - 0.35 * (1 - shut) * (1 - (y + 0.95) / 1.95));
      const u = crest ? (floor(r2[i] * NK) + 0.5) / NK + (r4[i] - 0.5) * 0.025 : r2[i];
      const fold = crest ? 1 : 0.5 + 0.5 * cos(u * NK * TAU);
      x = sd * (A * 1.05 - u * w) + sd * 0.01 * sin(t * 0.5 + y * 3 + u * 4);
      c = crest ? 0.4 + 0.1 * r4[i] : 0.27 + 0.1 * fold; b = (crest ? 0.55 : 0.08 + 0.12 * fold) * glow;
    } else if (v < 0.72) { // valance swags with a gold fringe
      x = (r1[i] * 2 - 1) * A * 1.05;
      const ph = fract(((x / (A * 1.05)) + 1) * 2.5), bot = 0.86 - 0.07 * sin(ph * PI);
      if (r2[i] < 0.68) { y = bot + r3[i] * (1.06 - bot); c = 0.3 + 0.12 * sin(ph * PI); b = (0.18 + 0.4 * sin(ph * PI)) * glow; }
      else { y = bot - r3[i] * 0.03; c = 0.83; b = (0.35 + 0.3 * r4[i]) * glow; }
    } else if (v < 0.84) { // stage floor with a gold edge
      x = (r1[i] * 2 - 1) * A * 1.05;
      if (r2[i] < 0.4) { y = -0.86 + (r3[i] - 0.5) * 0.008; c = 0.8; b = 0.45 * glow; }
      else { y = -0.87 - r3[i] * 0.2; c = 0.45 + 0.08 * r4[i]; b = (0.05 + 0.06 * (0.5 + 0.5 * cos(x * 40))) * glow; }
    } else { // candle footlights
      const k = floor(r1[i] * NF), fx = ((k + 0.5) / NF * 2 - 1) * A * 0.92, fl = 1 + 0.12 * sin(t * 2.7 + k * 2.1) + 0.06 * sin(t * 4.1 + k);
      if (r2[i] < 0.45) { const h = r3[i]; x = fx + (r4[i] - 0.5) * 0.022 * (1 - h); y = -0.91 + h * 0.055 * fl; c = 1 - 0.3 * h; b = 0.95 * glow; }
      else { const a = r3[i] * TAU, d = pow(r4[i], 0.6) * 0.13; x = fx + d * cos(a) * 1.3; y = -0.89 + d * sin(a) * 0.8; c = 0.83; b = 0.13 * (1 - d / 0.13) * fl * glow; }
    }
    o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
  }
}

// Warm dust floating up slowly in the candlelight (pixels i0 .. i0+cnt-1).
function motes(o, i0, cnt, r, { t, A, dim = 1 }) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + cnt; i++) {
    const f = fract(r3[i] + t * (0.015 + 0.02 * r2[i]));
    o.x[i] = (r1[i] * 2 - 1) * A * 0.8 + 0.05 * sin(t * 0.3 + r0[i] * 20); o.y[i] = -0.85 + f * 1.7;
    o.c[i] = 0.83 + 0.17 * r4[i]; o.b[i] = dim * 0.3 * sin(PI * f) * pow(0.5 + 0.5 * sin(t * (0.6 + r2[i]) + r0[i] * 30), 2); o.s[i] = 0.5 + 0.6 * r4[i];
  }
}

// Breadcrumbs: a few hop out when the pigeon pecks, then they rest on the floor at x, y.
function crumbs(o, i0, cnt, r, { lt, g, x: X, y: Y }) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + cnt; i++) {
    const k = r1[i], f = fract(lt * 0.9 + r2[i]), hop = lt > 1.3 && g < 0 ? sin(PI * f) : 0;
    o.x[i] = X + (k - 0.5) * 0.4 + (r3[i] - 0.5) * 0.02; o.y[i] = Y - 0.04 + 0.12 * hop * r4[i] + (r0[i] - 0.5) * 0.01;
    o.c[i] = 0.75; o.b[i] = 0.35 * (0.5 + 0.5 * r4[i]); o.s[i] = 0.5 + 0.5 * r3[i];
  }
}

// A cosy tavern set behind the stage: timber beams, a round window, a bar with bottles,
// barrels and two lanterns swinging gently on chains.
function tavernParts(lt) {
  const parts = [
    Ln(-1.3, 0.62, 1.3, 0.62, 0.05, 0.4), Ln(-0.98, -0.86, -0.98, 0.62, 0.05, 0.4), Ln(0.98, -0.86, 0.98, 0.62, 0.05, 0.4),
    Ln(-0.98, 0.3, -0.7, 0.62, 0.03, 0.4, { b: 0.7 }), Ln(0.98, 0.3, 0.7, 0.62, 0.03, 0.4, { b: 0.7 }),
    Ci(0, 0.32, 0.17, 0.17, 0.66, { fill: 0.15 }), Ln(-0.17, 0.32, 0.17, 0.32, 0.012, 0.66), Ln(0, 0.15, 0, 0.49, 0.012, 0.66),
    Rb(-0.42, -0.86, 0.78, 0.34, 0.45, { fill: 0.35 }), Rb(-0.42, -0.53, 0.86, 0.04, 0.66, { fill: 0.5 }),
    Ln(-0.82, -0.08, -0.06, -0.08, 0.025, 0.45),
  ];
  for (let k = 0; k < 6; k++) { const x = -0.75 + k * 0.12, h = 0.12 + 0.05 * hash(k + 1); parts.push(Rb(x, -0.07, 0.045, h, k % 2 ? 0.83 : 0.5, { fill: 0.4, b: 0.8, wt: 0.06 }), Ln(x, -0.07 + h, x, -0.04 + h, 0.015, 0.66, { wt: 0.02 })); }
  for (const [x, y, R] of [[0.42, -0.68, 0.17], [0.72, -0.7, 0.15], [0.57, -0.42, 0.13]]) {
    parts.push(Ci(x, y, R * 0.85, R, 0.5, { fill: 0.25, b: 0.8 }), Ac(x, y, R * 0.85, R * 0.5, PI * 0.1, PI * 0.9, 0.012, 0.83, { b: 0.7 }), Ac(x, y, R * 0.85, R * 0.5, PI * 1.1, PI * 1.9, 0.012, 0.83, { b: 0.7 }));
  }
  for (const [x0, ph] of [[-0.55, 0], [0.55, 1.7]]) {
    const a = 0.07 * sin(lt * 1.1 + ph), L = 0.3, lx = x0 + L * sin(a), ly = 0.62 - L * cos(a);
    parts.push(Ln(x0, 0.62, lx, ly, 0.008, 0.66, { b: 0.7 }), Rb(lx, ly - 0.16, 0.11, 0.16, 0.66, { fill: 0.1, rot: a }), Tr(lx - 0.07, ly, lx, ly + 0.05, lx + 0.07, ly, 0.66));
    parts.push(Ci(lx, ly - 0.08, 0.035, 0.05, 1, { fill: 0.8, b: 1.4 }), Ci(lx, ly - 0.08, 0.13, 0.13, 0.83, { fill: 1, b: 0.25, wt: 0.12 }));
  }
  return parts;
}

// A plump pigeon facing right, about 0.6 wide, feet at y = -0.25. flap -1..1 lifts the wing,
// peck 0..1 dips the head, bread:true holds a crust in its beak.
function pigeonParts({ flap = 0, peck = 0, bread = false }, lt) {
  const hx = 0.2 + 0.05 * peck, hy = 0.12 - 0.15 * peck;
  const parts = [
    Ci(0, 0, 0.24, 0.15, 0.45, { fill: 0.4, rot: -0.1 }), Tr(-0.2, 0.02, -0.4, 0.08, -0.38, -0.04, 0.4), // body and tail
    Ln(0.12, 0.06, hx, hy, 0.12, 0.45), Ci(hx, hy, 0.085, 0.08, 0.5, { fill: 0.45 }), Ac(0.14, 0.06, 0.08, 0.06, -0.3, 1.6, 0.02, 0.83, { b: 0.9 }), // neck and head with a shiny collar
    Ci(hx + 0.03, hy + 0.025, 0.018, 0.018, 1, { fill: 0.15, b: 1.8, wt: 0.05 }), Tr(hx + 0.07, hy + 0.01, hx + 0.15, hy - 0.015, hx + 0.07, hy - 0.03, 0.83, { b: 1.1 }), // eye, beak
    Ln(0.02, -0.13, 0.0, -0.25, 0.015, 0.66), Ln(0.08, -0.13, 0.1, -0.25, 0.015, 0.66), Ln(-0.04, -0.25, 0.04, -0.25, 0.012, 0.66), Ln(0.06, -0.25, 0.14, -0.25, 0.012, 0.66),
  ];
  const wa = 0.15 + 1.1 * flap; // the wing turns around the shoulder
  parts.push(Ci(-0.02 + 0.12 * cos(wa), 0.04 + 0.12 * sin(wa), 0.17, 0.07, 0.33, { fill: 0.4, b: 1, rot: wa }));
  for (let k = 0; k < 3; k++) parts.push(Ln(-0.02 + 0.2 * cos(wa), 0.04 + 0.2 * sin(wa), -0.02 + (0.28 + 0.03 * k) * cos(wa - 0.15 + 0.1 * k), 0.04 + (0.28 + 0.03 * k) * sin(wa - 0.15 + 0.1 * k), 0.012, 0.66, { b: 0.8, wt: 0.03 }));
  if (bread) parts.push(...place(breadParts(), { x: hx + 0.17, y: hy - 0.05, s: 0.55, rot: -0.3 }));
  return parts;
}

// A slice of bread standing on y = 0, about 0.25 wide.
function breadParts() {
  return [Ci(-0.06, 0.15, 0.07, 0.065, 0.75, { fill: 0.3 }), Ci(0.06, 0.15, 0.07, 0.065, 0.75, { fill: 0.3 }), Rb(0, 0, 0.22, 0.15, 0.75, { fill: 0.3 }), Rb(0, 0.02, 0.17, 0.12, 1, { fill: 0.9, b: 0.6 })];
}

// A little figure seen from the front with feathered wing-arms; flap -1..1 raises and lowers them.
function flyerParts(flap, lt) {
  const parts = [
    Ci(0, 0.42, 0.09, 0.1, 1, { fill: 0.5, b: 0.75 }), Ac(0, 0.4, 0.04, 0.025, PI * 1.15, PI * 1.85, 0.012, 0.4, { b: 1.6, wt: 0.02 }),
    Ci(-0.03, 0.45, 0.012, 0.012, 0.17, { fill: 0.2, b: 2, wt: 0.02 }), Ci(0.03, 0.45, 0.012, 0.012, 0.17, { fill: 0.2, b: 2, wt: 0.02 }),
    Tr(-0.1, 0.3, 0.1, 0.3, 0, 0.0, 0.66, { fill: 0.5 }), Ln(-0.04, 0.02, -0.08 - 0.03 * sin(lt * 3), -0.24, 0.035, 0.6), Ln(0.04, 0.02, 0.08 + 0.03 * sin(lt * 3 + 1), -0.24, 0.035, 0.6),
    Ln(-0.07, 0.38, 0.07, 0.38, 0.03, 0.83, { b: 0.8 }), // scarf
    Ln(0.06, 0.37, 0.25, 0.33 + 0.04 * sin(lt * 5), 0.03, 0.83, { b: 0.8 }),
  ];
  for (const sd of [-1, 1]) {
    const a = 0.35 + 0.65 * flap, ex = sd * 0.42 * cos(a), ey = 0.28 + 0.42 * sin(a);
    parts.push(Ln(sd * 0.08, 0.28, ex, ey, 0.03, 0.75));
    for (let k = 0; k < 5; k++) { const u = 0.3 + k * 0.17, fx = sd * 0.08 + (ex - sd * 0.08) * u, fy = 0.28 + (ey - 0.28) * u; parts.push(Ln(fx, fy, fx + sd * 0.03, fy - 0.12 - 0.03 * k, 0.025, 1, { b: 0.75, wt: 0.05 })); }
  }
  return parts;
}

// A wingback armchair standing on y = -0.6, about 0.9 wide.
function armchairParts() {
  const parts = [
    Rb(0, -0.12, 0.62, 0.66, 0.33, { fill: 0.45 }), Ac(0, 0.54, 0.31, 0.14, 0, PI, 0.05, 0.33), Ci(0, 0.54, 0.29, 0.12, 0.33, { half: true, fill: 0.7, b: 0.6 }), // back
    Ac(-0.31, 0.3, 0.1, 0.2, PI * 0.5, PI * 1.3, 0.05, 0.4), Ac(0.31, 0.3, 0.1, 0.2, -PI * 0.3, PI * 0.5, 0.05, 0.4), // wings
    Rb(0, -0.3, 0.7, 0.16, 0.4, { fill: 0.5 }), Rb(0, -0.46, 0.78, 0.18, 0.33, { fill: 0.45 }), // seat cushion and base
    Rb(-0.41, -0.46, 0.14, 0.42, 0.4, { fill: 0.5 }), Rb(0.41, -0.46, 0.14, 0.42, 0.4, { fill: 0.5 }), Ci(-0.41, -0.03, 0.1, 0.06, 0.45, { fill: 0.6 }), Ci(0.41, -0.03, 0.1, 0.06, 0.45, { fill: 0.6 }), // arms
    Ln(-0.36, -0.46, -0.38, -0.6, 0.04, 0.66), Ln(0.36, -0.46, 0.38, -0.6, 0.04, 0.66), Ln(-0.2, -0.46, -0.21, -0.57, 0.03, 0.6, { b: 0.7 }), Ln(0.2, -0.46, 0.21, -0.57, 0.03, 0.6, { b: 0.7 }), // legs
  ];
  for (let k = 0; k < 9; k++) { const x = -0.36 + k * 0.09; parts.push(Ci(x, -0.38, 0.012, 0.012, 0.83, { fill: 0.3, b: 1.4, wt: 0.02 })); }
  for (let k = 0; k < 4; k++) parts.push(Ci((k - 1.5) * 0.14, 0.2, 0.014, 0.014, 0.83, { fill: 0.3, b: 1.3, wt: 0.02 }), Ci((k - 1.5) * 0.14 + 0.07, 0.0, 0.014, 0.014, 0.83, { fill: 0.3, b: 1.3, wt: 0.02 }));
  return parts;
}

// One of the three storybook characters, feet on y = 0, about 1 tall. kind: "planner", "spirit"
// or "skeptic". dance:true sways and steps; bow 0..1 bends the top half forward and down.
function figureParts(kind, { lt, dance = false, bow = 0 }) {
  const col = kind === 'planner' ? 0.5 : kind === 'spirit' ? 0.83 : 0.66;
  const st = dance ? sin(lt * 2.4) : 0;
  const legs = [Ln(-0.05, 0.42, -0.08 - 0.04 * st, 0, 0.04, 0.4), Ln(0.05, 0.42, 0.08 + 0.04 * max(0, -st) + 0.05 * max(0, st), 0.04 * max(0, st), 0.04, 0.4),
    Ln(-0.12 - 0.04 * st, 0, -0.04 - 0.04 * st, 0, 0.03, 0.33), Ln(0.04, 0.04 * max(0, st), 0.12, 0.04 * max(0, st), 0.03, 0.33)];
  const top = [Tr(-0.11, 0.74, 0.11, 0.74, 0.16, 0.36, col, { fill: 0.55 }), Tr(-0.11, 0.74, 0.16, 0.36, -0.16, 0.36, col, { fill: 0.55 }),
    Ci(0, 0.86, 0.085, 0.1, 1, { fill: 0.5, b: 0.7 }), Ci(-0.03, 0.88, 0.012, 0.014, 0.17, { fill: 0.2, b: 2, wt: 0.02 }), Ci(0.03, 0.88, 0.012, 0.014, 0.17, { fill: 0.2, b: 2, wt: 0.02 }),
    Ac(0, 0.84, 0.035, 0.022, PI * 1.15, PI * 1.85, 0.01, 0.4, { b: 1.6, wt: 0.02 })];
  const sw = dance ? 0.3 * sin(lt * 2.4 + 1) : 0;
  if (kind === 'planner') {
    top.push(Rb(0, 0.95, 0.13, 0.15, 0.17, { fill: 0.6, b: 1.6 }), Ln(-0.12, 0.95, 0.12, 0.95, 0.02, 0.17, { b: 1.8 }), Ln(-0.07, 1.0, 0.07, 1.0, 0.015, 0.83, { b: 1 }));
    top.push(Ln(-0.1, 0.7, -0.18, 0.46, 0.035, col), Ln(-0.18, 0.46, -0.04, 0.5, 0.03, col), Ln(0.1, 0.7, 0.14 + 0.05 * sw, 0.48, 0.035, col));
    top.push(Rb(-0.02, 0.42, 0.14, 0.18, 0.45, { fill: 0.3, rot: 0.15 }), Rb(-0.02, 0.44, 0.11, 0.14, 1, { fill: 0.6, b: 0.6, rot: 0.15 }));
  } else if (kind === 'spirit') {
    for (let k = 0; k < 5; k++) { const a = PI * (0.15 + 0.175 * k); top.push(Ci(0.1 * cos(a), 0.86 + 0.11 * sin(a), 0.022, 0.022, k % 2 ? 1 : 0.5, { fill: 0.6, b: 1.2, wt: 0.04 })); }
    const wv = sin(lt * 1.8);
    top.push(Ln(-0.1, 0.7, -0.24 - 0.04 * wv, 0.95 + 0.04 * wv, 0.035, col), Ln(0.1, 0.7, 0.24 + 0.04 * wv, 0.95 - 0.04 * wv, 0.035, col));
    top.push(Ac(0.12, 0.72, 0.16, 0.1, PI * 1.0, PI * 1.9 + 0.2 * sin(lt * 2), 0.03, 0.33, { b: 1 }), Ln(0.27, 0.69, 0.34, 0.55 + 0.05 * sin(lt * 2.5), 0.03, 0.33));
  } else {
    top.push(Ci(0, 0.93, 0.09, 0.07, 0.4, { half: true, fill: 0.6 }), Ln(-0.13, 0.93, 0.13, 0.93, 0.02, 0.4));
    top.push(Ln(-0.1, 0.7, -0.08, 0.5, 0.035, col), Ln(-0.08, 0.5, 0.1, 0.55, 0.03, col), Ln(0.1, 0.7, 0.18 + 0.03 * sw, 0.52, 0.035, col));
    top.push(Ci(0.2, 0.58, 0.05, 0.04, 1, { half: true, rot: PI, fill: 0.5 }), Ac(0.26, 0.565, 0.02, 0.025, -PI / 2, PI / 2, 0.01, 1), Ci(0.2, 0.52, 0.08, 0.015, 1, { fill: 0.5, b: 0.7 }));
    for (let k = 0; k < 2; k++) top.push(Ln(0.18 + k * 0.04, 0.6, 0.19 + k * 0.04 + 0.015 * sin(lt * 2 + k), 0.72, 0.008, 1, { b: 0.4, wt: 0.02 }));
  }
  const hipY = 0.4, k = 1 - 0.4 * bow; // the bow squashes the top half down towards the hips
  const sq = (y) => hipY + (y - hipY) * k;
  const bent = top.map((q) => {
    const c = { ...q };
    if (q.k === 'line' || q.k === 'tri') { c.y1 = sq(q.y1); c.y2 = sq(q.y2); if (q.k === 'tri') c.y3 = sq(q.y3); }
    else { c.y = sq(q.y); if (q.ry !== undefined) c.ry = q.ry * (1 - 0.15 * bow); if (q.h !== undefined) c.h = q.h * k; }
    return c;
  });
  const dy = dance ? 0.02 * abs(sin(lt * 2.4)) : 0;
  return place(legs.concat(bent), { y: dy });
}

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

// ---------- helpers for the beer hall scenes ----------

// A cosy beer hall behind a scene: blue and white pennant bunting across the top,
// warm lamp glows at the sides, wooden floor planks and warm dust drifting up.
// Fills pixels i0 .. i0+n-1.
function hallFill(o, i0, n, r, t, A, glow = 1) {
  const [r0, r1, r2, r3, r4] = r;
  const W = min(A, 1.9) * 1.02, nb = floor(n * 0.42);
  const parts = [], N = 14, sag = (x) => 0.92 - 0.1 * (1 - (x / W) * (x / W));
  for (let k = 0; k < N; k++) {
    const xa = -W + 2 * W * k / N, xb = xa + 2 * W / N, ya = sag(xa), yb = sag(xb);
    const sw = 0.012 * sin(t * 0.9 + k * 0.7);
    parts.push({ k: 'tri', x1: xa + 0.01, y1: ya, x2: xb - 0.01, y2: yb, x3: (xa + xb) / 2 + sw, y3: (ya + yb) / 2 - 0.11, c: k % 2 ? 1 : 0.33, b: (k % 2 ? 0.55 : 1.15) * glow, fill: 0.7 });
    parts.push({ k: 'line', x1: xa, y1: ya, x2: xb, y2: yb, w: 0.006, c: 0.83, b: 0.3 * glow, wt: 0.03 });
  }
  drawParts(o, nb, r, parts, i0);
  for (let i = i0 + nb; i < i0 + n; i++) {
    const v = r0[i];
    let x, y, c, b;
    if (v < 0.35) { // warm lamp glows at the two sides
      const L = r1[i] < 0.5 ? -1 : 1, a = r2[i] * TAU, f = pow(r3[i], 1.6), d = f * 0.32;
      x = L * W * 0.8 + d * cos(a); y = 0.45 + d * sin(a) * 0.9;
      c = 0.75 + 0.2 * (1 - f); b = (0.06 + 0.32 * (1 - f) * (1 - f)) * glow * (0.9 + 0.1 * sin(t * 0.8 + L));
    } else if (v < 0.7) { // wooden floor planks
      const row = floor(r1[i] * 4);
      x = (r2[i] * 2 - 1) * W; y = -0.8 - row * 0.055 + (r3[i] - 0.5) * 0.008;
      c = 0.5 + 0.08 * r3[i]; b = 0.12 * glow * (1 - row * 0.15);
    } else { // warm dust drifting up through the lamplight
      const f = fract(r1[i] + t * (0.015 + 0.02 * r3[i]));
      x = (r2[i] * 2 - 1) * W + 0.04 * sin(t * 0.3 + r3[i] * 20); y = -0.75 + f * 1.55;
      c = 0.83 + 0.17 * r3[i]; b = (0.05 + 0.18 * pow(0.5 + 0.5 * sin(t * (0.6 + r3[i]) + r4[i] * 30), 3)) * sin(PI * f) * glow;
    }
    o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = 0.5 + 0.6 * r4[i];
  }
}

// A round golden biscuit of radius R centred on 0,0. detail adds the scalloped rim,
// a stamped ring and a shine (for big biscuits); small ones are a disc with a few dots.
function biscuitParts(R, detail = true) {
  const parts = [{ k: 'circ', x: 0, y: 0, rx: R, c: 0.7, b: 0.75, fill: 0.8 }];
  if (detail) {
    const NS = 16;
    for (let k = 0; k < NS; k++) { const a = (k + 0.5) / NS * TAU; parts.push({ k: 'arc', x: R * cos(a), y: R * sin(a), rx: R * 0.13, a0: a - PI * 0.55, a1: a + PI * 0.55, w: R * 0.05, c: 0.76, b: 1 }); }
    parts.push({ k: 'circ', x: 0, y: 0, rx: R * 0.78, c: 0.83, b: 0.5, fill: 0, wt: R * 2 });
    parts.push({ k: 'arc', x: 0, y: 0, rx: R * 0.88, a0: PI * 0.58, a1: PI * 0.9, w: R * 0.05, c: 1, b: 0.9 });
  }
  const holes = detail ? [[0, 0], [0.42, 0], [-0.42, 0], [0, 0.42], [0, -0.42], [0.3, 0.3], [-0.3, 0.3], [0.3, -0.3], [-0.3, -0.3]] : [[0, 0], [0.45, 0.15], [-0.4, 0.2], [0.05, -0.45]];
  for (const [hx, hy] of holes) parts.push({ k: 'circ', x: hx * R, y: hy * R, rx: R * 0.075, c: 0.5, b: 1.5, fill: 0.7, wt: R * 0.45 });
  return parts;
}

// A glass beer mug (Mass) with foam, dimples, rising bubbles and the arm holding it.
// Handle on the right; mirror it with fx: -1.
function mugParts(lt) {
  const parts = [
    { k: 'rect', x: 0, y: 0, w: 0.3, h: 0.44, c: 0.72, b: 0.6, fill: 0.92 },
    { k: 'line', x1: -0.165, y1: 0.25, x2: -0.165, y2: -0.23, w: 0.02, c: 0.95, b: 0.8 },
    { k: 'line', x1: 0.165, y1: 0.25, x2: 0.165, y2: -0.23, w: 0.02, c: 0.95, b: 0.8 },
    { k: 'line', x1: -0.165, y1: -0.24, x2: 0.165, y2: -0.24, w: 0.04, c: 0.95, b: 0.8 },
    { k: 'arc', x: 0.17, y: 0, rx: 0.11, ry: 0.13, a0: -PI / 2, a1: PI / 2, w: 0.045, c: 0.95, b: 0.8 },
    { k: 'line', x1: 0.28, y1: -0.04, x2: 0.55, y2: -1.05, w: 0.08, c: 0.83, b: 0.45 },
    { k: 'circ', x: 0.28, y: 0, rx: 0.06, ry: 0.07, c: 0.83, fill: 0.5, b: 0.8 },
  ];
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) parts.push({ k: 'circ', x: -0.08 + 0.08 * a, y: -0.14 + 0.12 * b, rx: 0.028, c: 1, b: 0.35, fill: 0, wt: 0.03 });
  for (let k = 0; k < 5; k++) parts.push({ k: 'circ', x: -0.13 + 0.065 * k, y: 0.245 + 0.02 * (k % 2), rx: 0.065, ry: 0.05, c: 1, b: 0.75, fill: 0.75 });
  parts.push({ k: 'circ', x: 0.12, y: 0.17, rx: 0.02, ry: 0.04, c: 1, b: 0.8, fill: 0.6, wt: 0.03 });
  for (let k = 0; k < 5; k++) {
    const f = fract(lt * 0.35 + k / 5);
    parts.push({ k: 'circ', x: -0.1 + 0.05 * k, y: -0.2 + f * 0.4, rx: 0.012, c: 1, b: 0.8 * sin(PI * f), fill: 0.3, wt: 0.02 });
  }
  return parts;
}

// One music note (a quaver) at 0,0, for the beer hall scenes, in colour c and brightness b.
function hallNote(c, b) {
  return [
    { k: 'circ', x: 0, y: 0, rx: 0.035, ry: 0.026, c, b, fill: 0.85, rot: 0.4, wt: 0.05 },
    { k: 'line', x1: 0.03, y1: 0.005, x2: 0.03, y2: 0.13, w: 0.012, c, b, wt: 0.04 },
    { k: 'line', x1: 0.03, y1: 0.13, x2: 0.08, y2: 0.09, w: 0.012, c, b, wt: 0.025 },
  ];
}

// A glass biscuit jar standing on 0,0 (0.44 wide, 0.68 tall) with a blue lid.
// tw turns the lid's stripes (a twist), lift 0..1 lifts the lid off and tips it.
function jarParts(tw, lift) {
  const parts = [
    { k: 'rect', x: 0, y: 0.3, w: 0.44, h: 0.6, c: 0.95, b: 0.55, fill: 0.06 },
    { k: 'rect', x: 0, y: 0.64, w: 0.32, h: 0.08, c: 0.95, b: 0.55, fill: 0.1 },
    { k: 'line', x1: -0.16, y1: 0.08, x2: -0.16, y2: 0.5, w: 0.015, c: 1, b: 0.7, wt: 0.08 },
  ];
  const lid = [
    { k: 'rect', x: 0, y: 0, w: 0.38, h: 0.08, c: 0.33, fill: 0.8, b: 1.2 },
    { k: 'circ', x: 0, y: 0.07, rx: 0.045, ry: 0.03, c: 0.83, fill: 0.6, wt: 0.05 },
  ];
  for (let k = 0; k < 5; k++) {
    const f = fract(tw + k / 5);
    lid.push({ k: 'line', x1: -0.17 + 0.34 * f, y1: -0.035, x2: -0.17 + 0.34 * f, y2: 0.035, w: 0.012, c: 1, b: 0.9 * sin(PI * f), wt: 0.03 });
  }
  return parts.concat(place(lid, { x: 0.14 * lift, y: 0.72 + 0.2 * lift, rot: -0.4 * lift }));
}

// Gretel standing on 0,0: blue dirndl, white apron, braids with blue bows.
// m 0..1 how much her arms and legs move (walking or climbing), ph the step phase,
// up 0..1 blends her arms from hanging down to reaching up a ladder, spark the
// brightness of the spark in her eye (0 for none).
function gretelParts(m, ph, up, spark) {
  const s1 = sin(ph) * m, s2 = sin(ph + PI) * m;
  const parts = [
    { k: 'line', x1: -0.035, y1: 0.2, x2: -0.05 + 0.04 * s1, y2: 0.02 + 0.05 * max(0, s1) * up, w: 0.03, c: 1, b: 0.7 },
    { k: 'line', x1: 0.035, y1: 0.2, x2: 0.05 + 0.04 * s2, y2: 0.02 + 0.05 * max(0, s2) * up, w: 0.03, c: 1, b: 0.7 },
    { k: 'circ', x: -0.05 + 0.04 * s1, y: 0.015 + 0.05 * max(0, s1) * up, rx: 0.035, ry: 0.02, c: 0.17, b: 1.8, fill: 0.6, wt: 0.03 },
    { k: 'circ', x: 0.05 + 0.04 * s2, y: 0.015 + 0.05 * max(0, s2) * up, rx: 0.035, ry: 0.02, c: 0.17, b: 1.8, fill: 0.6, wt: 0.03 },
    { k: 'tri', x1: -0.14, y1: 0.12, x2: 0.14, y2: 0.12, x3: 0, y3: 0.36, c: 0.33, b: 1, fill: 0.85 },
    { k: 'line', x1: -0.14, y1: 0.12, x2: 0.14, y2: 0.12, w: 0.015, c: 1, b: 0.8, wt: 0.05 },
    { k: 'rect', x: 0, y: 0.21, w: 0.09, h: 0.15, c: 1, b: 0.5, fill: 0.7 },
    { k: 'rect', x: 0, y: 0.35, w: 0.11, h: 0.1, c: 0.17, b: 1.8, fill: 0.6 },
    { k: 'circ', x: 0, y: 0.47, rx: 0.065, ry: 0.07, c: 1, b: 0.7, fill: 0.35 },
    { k: 'arc', x: 0, y: 0.48, rx: 0.075, ry: 0.07, a0: 0.1, a1: PI - 0.1, w: 0.03, c: 0.72, b: 1.1 },
    { k: 'line', x1: -0.065, y1: 0.47, x2: -0.1, y2: 0.33, w: 0.025, c: 0.72, b: 1.1 },
    { k: 'line', x1: 0.065, y1: 0.47, x2: 0.1, y2: 0.33, w: 0.025, c: 0.72, b: 1.1 },
    { k: 'circ', x: -0.1, y: 0.33, rx: 0.028, ry: 0.018, c: 0.33, b: 1.5, fill: 0.6, wt: 0.03 },
    { k: 'circ', x: 0.1, y: 0.33, rx: 0.028, ry: 0.018, c: 0.33, b: 1.5, fill: 0.6, wt: 0.03 },
    { k: 'circ', x: -0.025, y: 0.48, rx: 0.011, c: 0.17, b: 2.2, fill: 0.15, wt: 0.02 },
    { k: 'circ', x: 0.025, y: 0.48, rx: 0.011, c: 0.17, b: 2.2, fill: 0.15, wt: 0.02 },
    { k: 'arc', x: 0, y: 0.455, rx: 0.025, ry: 0.015, a0: PI * 1.15, a1: PI * 1.85, w: 0.008, c: 0.5, b: 1.6, wt: 0.015 },
  ];
  const hands = [[-0.11 + 0.04 * up, 0.24 + 0.03 * s1 + (0.36 + 0.05 * s1) * up], [0.11 - 0.03 * up, 0.24 + 0.03 * s2 + (0.36 + 0.05 * s2) * up]];
  for (const [j, sd] of [[0, -1], [1, 1]]) parts.push({ k: 'line', x1: sd * 0.06, y1: 0.38, x2: hands[j][0], y2: hands[j][1], w: 0.025, c: 1, b: 0.7, wt: 0.06 });
  for (let k = 0; k < 4; k++) {
    const a = k * PI / 4;
    parts.push({ k: 'line', x1: 0.09 - 0.045 * cos(a), y1: 0.53 - 0.045 * sin(a), x2: 0.09 + 0.045 * cos(a), y2: 0.53 + 0.045 * sin(a), w: 0.01, c: 1, b: spark * (k % 2 ? 0.6 : 1), wt: 0.03 });
  }
  return parts;
}

// A fellow with a moustache, a feathered hat and lederhosen. L 0..1 blends him from
// sitting (hips at 0,0, facing right) to standing with his arms up. mouth "flat", "o" or "smile".
function manParts(L, mouth, lt) {
  const lp = (a, b) => a + (b - a) * L, x = lp(-0.04, 0), hy = 0.42 + 0.01 * sin(lt * 1.2);
  const parts = [
    { k: 'rect', x, y: 0.16, w: 0.2, h: 0.28, c: 1, b: 0.6, fill: 0.5, wt: 0.35 },
    { k: 'line', x1: x - 0.05, y1: 0.29, x2: x - 0.05, y2: 0.03, w: 0.022, c: 0.5, b: 1.2, wt: 0.06 },
    { k: 'line', x1: x + 0.05, y1: 0.29, x2: x + 0.05, y2: 0.03, w: 0.022, c: 0.5, b: 1.2, wt: 0.06 },
    { k: 'rect', x: lp(0.08, 0), y: lp(-0.01, -0.06), w: lp(0.26, 0.2), h: lp(0.09, 0.12), c: 0.5, b: 1.1, fill: 0.6, wt: 0.25 },
  ];
  for (const sd of [-1, 1]) {
    const kx = lp(0.2 + 0.03 * sd, 0.05 * sd), ky = lp(-0.03, -0.12), ax = lp(0.21 + 0.03 * sd, 0.06 * sd), ay = lp(-0.3, -0.42);
    parts.push({ k: 'line', x1: kx, y1: ky, x2: ax, y2: ay, w: 0.045, c: 1, b: 0.6, wt: 0.1 });
    parts.push({ k: 'circ', x: ax + 0.03, y: ay - 0.02, rx: 0.055, ry: 0.03, c: 0.5, b: 1.2, fill: 0.6, wt: 0.05 });
    const hx = lp(sd < 0 ? x - 0.12 : x + 0.16, x + 0.2 * sd), hyy = lp(sd < 0 ? 0.08 : 0.1, 0.62 + 0.03 * sin(lt * 3 + sd));
    parts.push({ k: 'line', x1: x + 0.1 * sd, y1: 0.27, x2: hx, y2: hyy, w: 0.045, c: 1, b: 0.5, wt: 0.1 });
    parts.push({ k: 'circ', x: hx, y: hyy, rx: 0.03, c: 0.83, b: 0.9, fill: 0.5, wt: 0.03 });
  }
  parts.push(
    { k: 'circ', x, y: hy, rx: 0.1, c: 0.83, b: 0.7, fill: 0.4 },
    { k: 'tri', x1: x - 0.12, y1: hy + 0.08, x2: x + 0.12, y2: hy + 0.08, x3: x, y3: hy + 0.21, c: 0.17, b: 1.7, fill: 0.7 },
    { k: 'line', x1: x - 0.16, y1: hy + 0.08, x2: x + 0.16, y2: hy + 0.08, w: 0.02, c: 0.17, b: 1.7, wt: 0.05 },
    { k: 'line', x1: x + 0.05, y1: hy + 0.14, x2: x + 0.15, y2: hy + 0.28, w: 0.012, c: 1, b: 0.9, wt: 0.04 },
    { k: 'line', x1: x, y1: hy - 0.03, x2: x - 0.075, y2: hy - 0.055, w: 0.022, c: 0.5, b: 1.7, wt: 0.04 },
    { k: 'line', x1: x, y1: hy - 0.03, x2: x + 0.075, y2: hy - 0.055, w: 0.022, c: 0.5, b: 1.7, wt: 0.04 },
    { k: 'circ', x: x - 0.025, y: hy + 0.035, rx: 0.012, c: 0.17, b: 2.2, fill: 0.15, wt: 0.02 },
    { k: 'circ', x: x + 0.045, y: hy + 0.035, rx: 0.012, c: 0.17, b: 2.2, fill: 0.15, wt: 0.02 },
  );
  if (mouth === 'o') parts.push({ k: 'circ', x, y: hy - 0.075, rx: 0.02, ry: 0.025, c: 0.5, b: 1.7, fill: 0.2, wt: 0.025 });
  else if (mouth === 'smile') parts.push({ k: 'arc', x, y: hy - 0.06, rx: 0.04, ry: 0.025, a0: PI * 1.15, a1: PI * 1.85, w: 0.01, c: 0.5, b: 1.7, wt: 0.025 });
  else parts.push({ k: 'line', x1: x - 0.03, y1: hy - 0.075, x2: x + 0.03, y2: hy - 0.075, w: 0.01, c: 0.5, b: 1.7, wt: 0.025 });
  return parts;
}

// ---------- helpers for the change scenes (road, river, leaves, grip, path, climber, yearturn, reshape) ----------
// warm (0..1): that share of the pixels turns fire orange to warm cream (the same pixels every frame).
function warmUp(o, n, w) {
  if (!w) return;
  for (let i = 0; i < n; i++) if (hash(i * 1.37 + 5) < w) { o.c[i] = K5 + 0.04 * fract(o.c[i] * 7.3); o.b[i] *= 0.8; }
}

// A road or a river winding away to hills on the horizon, seen in perspective.
function vista(o, n, { t, lt, A, r, p }, river) {
  const [r0, r1, r2, r3, r4] = r;
  const H = 0.08, ph = 0.7 + 0.2 * sin(lt * 0.07), wind = p.wind;
  const cx = (z) => wind * 1.5 * (sin(0.3 * z + ph) - sin(0.3 + ph));
  const W = river ? 0.75 : 0.55;
  const vx = cx(45) / 45, rise = p.sun ? smooth(0, 10, lt) : 0;
  for (let i = 0; i < n; i++) {
    const v = r0[i];
    let x, y, c, b, s = 0.55 + 0.7 * r4[i];
    if (v < 0.5) { // the land, and the road surface or the water
      y = H - 0.005 - r1[i] * (1.05 + H);
      const z = min(60, 1.15 / (H - y)), fog = pow(min(1, 3 / z), 0.5);
      x = (r2[i] * 2 - 1) * A * 1.05;
      const wx = x * z, d = (wx - cx(z)) / W;
      if (abs(d) < 1) {
        if (river) {
          const flow = fract(z * 0.35 + d * 0.5 - lt * 0.55 + r3[i] * 0.12), streak = pow(sin(PI * flow), 8);
          const glint = pow(0.5 + 0.5 * sin(wx * 4 + z * 1.3 - t * 1.4 + r3[i] * 3), 10);
          c = K3 + (K4 - K3) * streak * 0.7; b = fog * (0.16 + 0.45 * streak + 0.45 * glint);
        } else { c = K1; b = fog * 0.1; }
      } else {
        const stripe = 0.5 + 0.5 * sin(wx * 1.6 + z * 0.2), bank = river && abs(d) < 1.25;
        c = bank ? K2 : K1 + (K2 - K1) * stripe * r3[i]; b = fog * (bank ? 0.45 : 0.1 + 0.3 * stripe * r3[i]);
      }
    } else if (v < 0.72) { // road edges and sliding centre dashes, or extra ripples on the river
      y = H - 0.003 - pow(r1[i], 1.4) * (1.05 + H);
      const z = min(60, 1.15 / (H - y)), fog = pow(min(1, 3 / z), 0.4);
      if (river && r2[i] < 0.4) { // grassy bank edges
        const side = r3[i] < 0.5 ? -1 : 1;
        x = (cx(z) + side * W * (1.02 + 0.06 * r4[i])) / z; c = K2; b = fog * 0.6;
      } else if (river) {
        const d = (r3[i] * 2 - 1) * 0.95, wx = cx(z) + d * W;
        x = wx / z;
        const glint = pow(0.5 + 0.5 * sin(wx * 5 + z * 1.7 - t * 1.6 + r4[i] * 4), 6);
        c = K3 + (K4 - K3) * glint; b = fog * (0.08 + 0.7 * glint);
      } else if (r2[i] < 0.7) {
        const side = r3[i] < 0.5 ? -1 : 1;
        x = (cx(z) + side * W + (r4[i] - 0.5) * 0.06) / z; c = K4; b = fog * 0.75;
      } else {
        x = (cx(z) + (r3[i] - 0.5) * 0.05) / z; c = K6;
        b = fract(z * 0.45 + lt * 0.7) < 0.45 ? fog * 0.9 : 0;
      }
    } else if (v < 0.84) { // hills on the horizon
      x = (r1[i] * 2 - 1) * A * 1.05;
      const top = H + 0.05 + 0.06 * (0.5 + 0.5 * sin(x * 1.7 + 0.5)) + 0.035 * sin(x * 4.3 + 1.2) + 0.015 * sin(x * 9.1);
      if (r2[i] < 0.45) { y = top + (r3[i] - 0.5) * 0.006; b = 0.4; } else { y = H + (top - H) * r3[i]; b = 0.08; }
      c = K1 + 0.08 * r4[i];
    } else { // the sky: stars, or a dawn sun rising where the road or river meets it
      if (p.sun && r1[i] < 0.5) {
        const th = r2[i] * TAU, ray = r3[i] > 0.7, R = 0.12;
        const rho = ray ? 1.25 + (r3[i] - 0.7) * 2.2 : sqrt(r3[i] / 0.7);
        const a = ray ? floor(r2[i] * 14) * TAU / 14 + lt * 0.05 : th;
        x = vx + R * rho * cos(a); y = H + 0.01 + 0.25 * rise + R * rho * sin(a);
        if (y < H + 0.005) y = H + 0.005;
        c = ray ? K5 : K6 - 0.1 * rho; b = (ray ? 0.4 * (1 - (rho - 1.25) / 0.66) : 0.5 + 0.5 * (1 - rho)) * (0.3 + 0.7 * rise);
      } else {
        x = (r1[i] * 2 - 1) * A * 1.05; y = H + pow(r2[i], 1.3) * (1.05 - H);
        const tw = 0.5 + 0.5 * sin(t * (0.5 + r3[i] * 1.2) + r4[i] * 50);
        c = r3[i] < 0.75 ? K6 : K4; b = 0.04 + 0.3 * tw * tw * smooth(H, H + 0.3, y) * (p.sun ? 0.6 : 1);
        if (p.sun && y < H + 0.25) { c = K5; b = 0.05 + 0.15 * (1 - (y - H) / 0.25) * rise; }
      }
    }
    o.x[i] = x; o.y[i] = y; o.c[i] = c; o.b[i] = b; o.s[i] = s;
  }
}

// Shapes for reshape. at(u) gives the outline point for u in 0..1, starting at the top and
// going round the same way for every shape, so pixels glide from one shape to the next.
const SHAPES = {
  seed: { c: K2, at: (u) => { const a = u * TAU; return [0.13 * sin(a), 0.19 * cos(a) - 0.05 * cos(a) * cos(a)]; } },
  circle: { c: K3, at: (u) => { const a = u * TAU; return [0.42 * sin(a), 0.42 * cos(a)]; } },
  leaf: { c: K2, at: (u) => {
    const a = u * TAU, x = 0.27 * sin(a) * pow(abs(sin(a)), 0.3), y = 0.55 * cos(a);
    return [x * cos(0.45) + y * sin(0.45), -x * sin(0.45) + y * cos(0.45)];
  } },
  butterfly: { c: K4, at: (u, lt) => {
    const a = u * TAU, R = Math.exp(cos(a)) - 2 * cos(4 * a), fl = 0.75 + 0.25 * cos(lt * 2.2);
    return [0.12 * sin(a) * R * fl, 0.12 * cos(a) * R - 0.06];
  } },
  heart: { c: K5, at: (u) => {
    const a = u * TAU, s3 = sin(a);
    return [0.028 * 16 * s3 * s3 * s3, 0.028 * (13 * cos(a) - 5 * cos(2 * a) - 2 * cos(3 * a) - cos(4 * a)) + 0.03];
  } },
  flame: { c: K5, at: (u, lt) => {
    const a = u * TAU, x = 0.36 * sin(a) * pow(sin(a / 2), 1.5), y = 0.5 * cos(a) - 0.05;
    return [x + 0.03 * sin(y * 9 + lt * 2.5) * (1 - cos(a)) * 0.5, y];
  } },
  star: { c: K6, at: (u) => {
    const e = u * 10, k = floor(e) % 10, f = e - floor(e);
    const p = (j) => { const R = j % 2 ? 0.2 : 0.5, a = PI / 2 - j * PI / 5; return [R * cos(a), R * sin(a)]; };
    const [x1, y1] = p(k), [x2, y2] = p(k + 1);
    return [x1 + (x2 - x1) * f, y1 + (y2 - y1) * f];
  } },
  spiral: { c: K4, at: (u) => { const a = u * TAU * 3, R = 0.05 + 0.42 * u; return [R * sin(a), R * cos(a)]; } },
};

// ---------- Coconut Lounge night out (added for Meet Me at the Coconut Lounge) ----------
// office: the morning rush. bamboobar: the lounge bar under lanterns. mangotree: moon and mango
// tree. troubles: a storm cloud of worry shrinking down small. Kept in their own block at the
// end of the file so songs added at the same time do not clash.
Object.assign(SCENES, {
  office: {
    describe: 'A busy morning office: a worker at a desk with a pile of paper and a telephone, the sun coming up in the window behind. pile (0..1) is how high the paper stack is and grow makes it climb (pile per second); boss:true puts a boss in a tie on the right pointing at the worker with "RUN!" in a speech bubble; ring:true makes the phone rattle with sound rings and music notes floating out (like a steel pan); ask:true puts a big "?" over the worker, who leans back. Work, bosses, deadlines, paperwork, "the phone keeps ringing", the daily rush.',
    params: { pile: 0.5, grow: 0, boss: false, ring: false, ask: false, size: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const G = -0.6, S = p.size;
      const parts = [];
      // window with the sun rising inside it
      const wx = -0.55, wy = 0.42, ww = 0.5, wh = 0.42;
      const rise = smooth(0, 5, lt);
      parts.push(Rb(wx, wy - wh / 2, ww, wh, 0.33, { b: 0.7, fill: 0.15, wt: 0.9 }),
        Ln(wx, wy - wh / 2, wx, wy + wh / 2, 0.012, 0.33, { b: 0.6, wt: 0.12 }), Ln(wx - ww / 2, wy, wx + ww / 2, wy, 0.012, 0.33, { b: 0.6, wt: 0.12 }),
        Ci(wx + 0.1, wy - 0.12 + 0.1 * rise, 0.07, 0.07, 0.83, { b: 1.1, fill: 0.7, wt: 0.3 }));
      for (let k = 0; k < 6; k++) { const a = k / 6 * PI + 0.15 * sin(lt * 0.3); const cx = wx + 0.1, cy = wy - 0.12 + 0.1 * rise; parts.push(Ln(cx + cos(a) * 0.09, cy + sin(a) * 0.09, cx + cos(a) * 0.13, cy + sin(a) * 0.13, 0.01, 0.8, { b: 0.8, wt: 0.03 })); }
      // floor, desk, chair
      parts.push(Ln(-A * 1.05, G, A * 1.05, G, 0.012, 0.33, { b: 0.5, wt: 0.4 }),
        Rb(0.18, G + 0.4, 0.86, 0.04, 0.5, { b: 0.9, fill: 0.6 }),
        Ln(-0.2, G + 0.4, -0.2, G, 0.025, 0.45, { b: 0.8 }), Ln(0.56, G + 0.4, 0.56, G, 0.025, 0.45, { b: 0.8 }),
        Ln(-0.58, G + 0.24, -0.36, G + 0.24, 0.025, 0.45, { b: 0.7, wt: 0.12 }), Ln(-0.47, G + 0.24, -0.47, G, 0.02, 0.45, { b: 0.7, wt: 0.1 }),
        Ln(-0.58, G + 0.24, -0.6, G + 0.55, 0.02, 0.45, { b: 0.7, wt: 0.12 }));
      // the worker sitting at the desk (facing right)
      const ask = p.ask ? smooth(0.2, 1.2, lt) : 0, ring = p.ring ? 1 : 0;
      const type = sin(lt * 4) * (1 - ask) * 0.08;
      const fig = figParts({ c: 0.5, y: -0.2, lean: 0.12 - 0.35 * ask, tilt: ring ? -0.15 : 0.1 - 0.2 * ask,
        legs: [[1.5, -1.5], [1.45, -1.45]], smile: p.ask,
        armF: ask > 0.5 ? [2.6, 2.4] : [1.3 + type, -0.2], armB: [1.15 - type, -0.1] });
      parts.push(...place(fig.parts, { x: -0.45, y: G, s: S * 0.95 }));
      // the paper pile: always 18 sheets, closer together when the pile is low
      const h = clamp01((p.pile + p.grow * lt) / 1.2) * 1.2, top0 = G + 0.43;
      for (let k = 0; k < 18; k++) {
        const u = k / 17, sw = 0.035 * h * u * u * sin(lt * 1.1);
        parts.push(Rb(0.32 + sw + 0.012 * sin(k * 2.7), top0 + k * 0.042 * h, 0.26, 0.022, k % 3 ? 0.95 : 0.83, { b: 0.85, fill: 0.3, wt: 0.06 }));
      }
      // the phone
      const wob = ring ? 0.12 * sin(lt * 7) : 0, lift = ring ? 0.02 * (0.5 + 0.5 * sin(lt * 7 + 1)) : 0;
      const ph = [Rb(0, 0, 0.16, 0.07, 0.75, { fill: 0.5 }), Ln(-0.07, 0.1, 0.07, 0.1, 0.035, 0.75), Ln(-0.07, 0.1, -0.06, 0.06, 0.03, 0.75, { wt: 0.04 }), Ln(0.07, 0.1, 0.06, 0.06, 0.03, 0.75, { wt: 0.04 })];
      parts.push(...place(ph, { x: 0.02, y: G + 0.42 + lift, rot: wob }));
      if (ring) for (let k = 0; k < 3; k++) {
        const f = fract(lt * 0.6 + k / 3), R = 0.1 + 0.3 * f;
        for (const sd of [-1, 1]) parts.push(Ac(0.02, G + 0.48, R, R * 0.9, sd > 0 ? -0.6 : PI - 0.6, sd > 0 ? 0.6 : PI + 0.6, 0.012, 0.83, { b: 1.1 * sin(PI * f), wt: 0.08 }));
        const nx = 0.02 + (k - 1) * 0.18 + 0.05 * sin(lt * 1.3 + k), f2 = fract(lt * 0.35 + k / 3);
        parts.push(...place(noteParts(0, 0, 1, 0.9, 1.1 * sin(PI * f2)), { x: nx, y: G + 0.6 + 0.6 * f2 }));
      }
      // the boss, pointing at the worker
      if (p.boss) {
        const jab = 0.08 * sin(lt * 2.4);
        const bf = figParts({ c: 0.67, tilt: -0.05, lean: -0.08, armF: [PI / 2 + 0.05 + jab, 0], armB: [0.3, 0.6] });
        bf.parts.push(Tr(0, 0.75, 0.035, 0.6, -0.035, 0.6, 0.6, { b: 1.1, fill: 0.8, wt: 0.06 }));
        parts.push(...place(bf.parts, { x: 0.86, y: G, s: S * 1.1, fx: -1 }));
        for (let k = 0; k < 3; k++) parts.push(Ln(0.42, 0.1 + (k - 1) * 0.05, 0.36, 0.1 + (k - 1) * 0.07, 0.008, 0.83, { b: 0.7 + 0.3 * sin(lt * 3 + k), wt: 0.03 }));
        parts.push(Ci(0.62, 0.66, 0.3, 0.16, 0.95, { b: 0.6, fill: 0.04, wt: 0.5 }), Tr(0.7, 0.52, 0.78, 0.53, 0.8, 0.44, 0.95, { b: 0.6, fill: 0.2, wt: 0.06 }));
      }
      const nT = p.boss || p.ask ? floor(n * 0.08) : 0, nP = floor(n * 0.8) - nT;
      drawParts(o, nP, r, parts);
      if (p.boss) textAt(o, nP, nT, r, sampleText('RUN!'), 0.62, 0.66, 0.2, 1, 1.15);
      else if (p.ask) textAt(o, nP, nT, r, sampleText('?'), -0.12, 0.42, 0.55 * (0.4 + 0.6 * ask), 1, 1.1);
      // warm morning light slanting in from the window
      for (let i = nP + nT; i < n; i++) {
        const u = r1[i], v = r2[i];
        const x = wx - 0.2 + u * 0.5 + v * 0.9, y = wy + 0.1 - v * 1.1;
        const tw = 0.5 + 0.5 * sin(t * (0.3 + r3[i]) + r0[i] * 30);
        o.x[i] = x + 0.02 * sin(t * 0.4 + r3[i] * 9); o.y[i] = max(G + 0.01, y);
        o.c[i] = 0.75 + 0.15 * r4[i]; o.b[i] = (0.05 + 0.12 * tw) * (1 - 0.6 * v) * rise * (0.9 + 0.1 * intensity); o.s[i] = 0.5 + 0.6 * r4[i];
      }
    },
  },

  bamboobar: {
    describe: 'A little bamboo beach bar at night: a counter made of bamboo poles under a thatched roof, a string of glowing lanterns swaying gently along the front, two coconut cups on the counter and a person standing at the bar under the stars. laugh:true makes them throw their head back laughing with "HA HA" floating up. Lanterns, bars, the lounge at night, "lantern glow", "somebody laughing".',
    params: { laugh: false, lanterns: 6, size: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const G = -0.62, S = p.size, parts = [];
      const L = max(2, min(9, floor(p.lanterns)));
      parts.push(Ln(-A * 1.05, G, A * 1.05, G, 0.012, 0.83, { b: 0.45, wt: 0.4 }));
      // posts and thatched roof
      for (const sd of [-1, 1]) parts.push(Ln(sd * 0.62, G, sd * 0.6, 0.3, 0.04, 0.72, { b: 0.85 }));
      parts.push(Tr(-0.82, 0.3, 0.82, 0.3, 0, 0.62, 0.62, { b: 0.65, fill: 0.55, wt: 1.3 }));
      for (let k = 0; k < 16; k++) { const x = -0.8 + k * 0.107, sw = 0.012 * sin(lt * 1.3 + k * 0.8); parts.push(Ln(x, 0.3, x + sw, 0.22 + 0.02 * (k % 2), 0.02, 0.67, { b: 0.7, wt: 0.04 })); }
      // bamboo counter
      for (let k = 0; k < 9; k++) {
        const x = -0.44 + k * 0.11;
        parts.push(Ln(x, G, x, G + 0.4, 0.05, 0.75, { b: 0.8, fill: 0.3, wt: 0.2 }));
        for (const yy of [0.13, 0.28]) parts.push(Ln(x - 0.03, G + yy + 0.01 * (k % 2), x + 0.03, G + yy + 0.01 * (k % 2), 0.012, 0.9, { b: 0.7, wt: 0.02 }));
      }
      parts.push(Ln(-0.52, G + 0.43, 0.52, G + 0.43, 0.04, 0.83, { b: 0.95 }));
      // coconut cups with straws
      for (const [x, k] of [[-0.25, 0], [0.12, 1]]) parts.push(Ci(x, G + 0.5, 0.05, 0.045, 0.62, { fill: 0.6, wt: 0.12 }), Ln(x + 0.01, G + 0.53, x + 0.05, G + 0.62 + 0.01 * k, 0.008, 1, { wt: 0.03 }));
      // string of lanterns along the front of the roof
      const lan = [];
      for (let k = 0; k < L; k++) {
        const u = (k + 0.5) / L, x = -0.6 + 1.2 * u, ys = 0.24 - 0.09 * sin(PI * u);
        const sw = 0.12 * sin(lt * 1.1 + k * 1.3);
        const lx = x + 0.08 * sin(sw), ly = ys - 0.08 * cos(sw);
        lan.push([lx, ly]);
        parts.push(Ln(x, ys, lx, ly + 0.02, 0.006, 0.83, { b: 0.6, wt: 0.02 }), Ci(lx, ly - 0.02, 0.035, 0.045, k % 2 ? 0.75 : 0.65, { b: 1.2, fill: 0.7, wt: 0.12 }));
      }
      for (let k = 0; k <= 16; k++) { const u1 = k / 16, u2 = (k + 1) / 16; if (k < 16) parts.push(Ln(-0.6 + 1.2 * u1, 0.24 - 0.09 * sin(PI * u1), -0.6 + 1.2 * u2, 0.24 - 0.09 * sin(PI * u2), 0.006, 0.83, { b: 0.55, wt: 0.03 })); }
      // the person at the bar (right side, facing the bar)
      const la = p.laugh ? smooth(0.1, 0.9, lt) : 0;
      const shake = la * 0.04 * sin(lt * 4.5);
      const fig = figParts({ c: 0.45, lean: -0.1 - 0.12 * la + shake, tilt: -0.5 * la, smile: true,
        armF: la > 0.5 ? [0.6, 1.4] : [1.1, 0.5], armB: [0.4 + 0.5 * la, 0.9 * la] });
      parts.push(...place(fig.parts, { x: 0.92, y: G, s: S * 0.95, fx: -1 }));
      const nT = p.laugh ? floor(n * 0.05) : 0, nG = floor(n * 0.12), nS = floor(n * 0.1);
      const nP = n - nT - nG - nS;
      drawParts(o, nP, r, place(parts, { s: S }));
      if (nT) { const f = fract(lt * 0.35); textAt(o, nP, nT, r, sampleText('HA HA'), 0.72 + 0.05 * sin(lt), 0.15 + 0.45 * f, 0.2, 1, 1.1 * sin(PI * f) * la); }
      for (let i = nP + nT; i < nP + nT + nG; i++) { // warm glow around each lantern
        const [lx, ly] = lan[floor(r1[i] * L)];
        const u = pow(r2[i], 1.5), th = r3[i] * TAU, R = 0.05 + 0.22 * u;
        o.x[i] = lx * S + cos(th) * R; o.y[i] = (ly - 0.02) * S + sin(th) * R * 0.9;
        o.c[i] = 0.72; o.b[i] = (0.35 * (1 - u) + 0.05) * (0.9 + 0.1 * intensity); o.s[i] = 0.6 + 0.8 * r4[i];
      }
      nightStars(o, nP + nT + nG, nS, r, { t, A, floor: 0.35 });
    },
  },

  mangotree: {
    describe: 'A big round mango tree on a little hill under a full moon, ripe mangoes swaying on their stems, fireflies drifting and two people sitting together under the branches looking up at the moon (two:false leaves the hill empty). Moonlight, "under moon and mango tree", "time slows down for you and me", warm island nights.',
    params: { two: true, size: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const S = p.size, parts = [];
      parts.push(Ci(-0.1, -0.98, 1.4, 0.36, 0.33, { half: true, b: 0.55, fill: 0.35, wt: 2.2 }));
      // trunk and branches
      const tx = -0.2, sway = 0.015 * sin(lt * 0.7);
      parts.push(Ln(tx, -0.64, tx + 0.03, -0.12, 0.08, 0.55, { b: 0.7 }),
        Ln(tx + 0.03, -0.2, tx - 0.25, 0.08, 0.04, 0.55, { b: 0.65 }), Ln(tx + 0.03, -0.2, tx + 0.3, 0.06, 0.04, 0.55, { b: 0.65 }));
      // leafy crown: overlapping rounds
      const crown = [[-0.2, 0.18, 0.34], [-0.5, 0.06, 0.22], [0.1, 0.06, 0.24], [-0.38, 0.3, 0.2], [0.0, 0.32, 0.2], [-0.2, 0.42, 0.17]];
      crown.forEach(([x, y, R], k) => parts.push(Ci(x + sway * (1 + y), y, R, R * 0.85, 0.3 + 0.04 * (k % 3), { b: 0.75, fill: 0.55, wt: R * 3 })));
      // mangoes hanging on stems
      for (let k = 0; k < 9; k++) {
        const x = -0.6 + 0.09 * k + 0.05 * hash(k), y = -0.08 - 0.06 * hash(k + 3) + 0.05 * (k % 2);
        const a = 0.18 * sin(lt * 0.9 + k * 1.7), mx = x + 0.06 * sin(a), my = y - 0.06 * cos(a);
        parts.push(Ln(x, y, mx, my, 0.006, 0.4, { wt: 0.015 }), Ci(mx, my - 0.04, 0.04, 0.055, 0.68 + 0.06 * (k % 3), { b: 1.2, fill: 0.7, wt: 0.12, rot: a }));
      }
      // two people sitting together under the tree, facing the moon
      if (p.two) {
        for (const [x, c, lean] of [[0.2, 0.5, -0.12], [0.36, 0.62, -0.05]]) {
          const f = figParts({ c, y: -0.43, lean, tilt: -0.35 + 0.05 * sin(lt * 0.5 + x * 9), legs: [[1.45, 0.25], [1.35, 0.35]], armF: [0.9, 0.5], armB: [0.3, 0.3] });
          parts.push(...place(f.parts, { x, y: -0.6, s: 0.8 * S }));
        }
      }
      // the moon
      parts.push(Ci(0.66, 0.6, 0.13, 0.13, 1, { b: 1.1, fill: 0.7, wt: 0.6 }));
      const nP = floor(n * 0.66), nG = floor(n * 0.12), nF = floor(n * 0.04);
      drawParts(o, nP, r, place(parts, { s: S }));
      softGlow(o, nP, nG, r, { lt, x: 0.66 * S, y: 0.6 * S, R: 0.14 * S, c: 0.95, b: 0.6, halo: 2.2 });
      for (let i = nP + nG; i < nP + nG + nF; i++) { // fireflies drifting slowly
        const ph = r3[i] * TAU, sp = 0.15 + 0.15 * r4[i];
        o.x[i] = (-0.9 + 1.4 * r1[i]) * S + 0.12 * sin(t * sp + ph); o.y[i] = (-0.55 + 0.9 * r2[i]) * S + 0.08 * sin(t * sp * 1.3 + ph * 2);
        const tw = 0.5 + 0.5 * sin(t * (0.8 + r0[i]) + ph * 5);
        o.c[i] = 0.85; o.b[i] = (0.15 + 0.9 * tw * tw) * (0.9 + 0.1 * intensity); o.s[i] = 0.8 + 0.8 * r4[i];
      }
      nightStars(o, nP + nG + nF, n - nP - nG - nF, r, { t, A, floor: -0.1 });
    },
  },

  troubles: {
    describe: 'A worried person under a dark little storm cloud (rain and a zigzag of lightning). About a second in, the cloud shrinks down small, small size over shrink seconds until it sits in the palm of their hand, then it pops into sparkles and they stand tall, smiling and swaying with both arms up in a warm glow. Give it about shrink + 3 seconds. Trouble shrinking, worries fading, "shake it off", feeling well again.',
    params: { shrink: 3.5, size: 1 },
    fill(o, n, { t, lt, A, r, p, intensity }) {
      const [r0, r1, r2, r3, r4] = r;
      const G = -0.6, S = p.size, k = smooth(0.9, 0.9 + p.shrink, lt), pop = smooth(p.shrink + 1.1, p.shrink + 2, lt), dance = pop * sin(lt * 2.2);
      const fig = figParts({ c: 0.5, lean: 0.22 * (1 - k) + 0.08 * dance, tilt: 0.45 * (1 - k) - 0.1 * k - 0.1 * dance, smile: k > 0.6,
        armF: [0.15 + 1.35 * k + 0.9 * pop, 0.1 + 0.4 * k - 0.3 * pop + 0.2 * dance], armB: [0.15 + 2.2 * pop - 0.2 * dance, 0.1] });
      const parts = place(fig.parts, { x: -0.1, y: G, s: 1.05 * S });
      // the cloud: from above the head to the palm of the front hand, shrinking on the way
      const hx = -0.1 + fig.hand[0][0] * 1.05 * S, hy = G + fig.hand[0][1] * 1.05 * S;
      const cx = (-0.05) * (1 - k) + hx * k, cy = 0.55 * (1 - k) + (hy + 0.07) * k + 0.02 * sin(lt * 1.3);
      const cs = (1 - 0.85 * k) * S, cb = 1 - pop;
      const cloud = [[-0.16, 0, 0.13], [0.0, 0.06, 0.16], [0.17, 0, 0.12], [0.02, -0.06, 0.15]].map(([x, y, R]) => Ci(cx + x * cs, cy + y * cs, R * cs, R * cs * 0.8, 0.2, { b: 0.95 * cb, fill: 0.55, wt: 0.25 }));
      for (let j = 0; j < 5; j++) { const f = fract(lt * 1.1 + j * 0.37), x = cx + (j - 2) * 0.07 * cs; cloud.push(Ln(x, cy - (0.12 + 0.25 * f) * cs, x - 0.02 * cs, cy - (0.18 + 0.25 * f) * cs, 0.01 * cs, 0.45, { b: 0.8 * cb * sin(PI * f), wt: 0.03 })); }
      cloud.push(Ln(cx + 0.05 * cs, cy - 0.1 * cs, cx - 0.02 * cs, cy - 0.22 * cs, 0.02 * cs, 0.83, { b: 1.1 * cb, wt: 0.04 }), Ln(cx - 0.02 * cs, cy - 0.22 * cs, cx + 0.04 * cs, cy - 0.24 * cs, 0.02 * cs, 0.83, { b: 1.1 * cb, wt: 0.02 }), Ln(cx + 0.04 * cs, cy - 0.24 * cs, cx - 0.03 * cs, cy - 0.38 * cs, 0.02 * cs, 0.83, { b: 1.1 * cb, wt: 0.04 }));
      parts.push(...cloud);
      // sparkles where the cloud popped, and around the person
      for (let j = 0; j < 7; j++) {
        const a = j / 7 * TAU + 0.3, R = 0.08 + 0.35 * pop;
        const sp = sparkle(hx + cos(a) * R, hy + 0.07 + sin(a) * R * 0.8 + 0.1 * pop, 0.035, lt, j % 2 ? 1 : 0.83, j);
        sp.forEach((q) => { q.b *= pop; });
        parts.push(...sp);
      }
      parts.push(Ln(-A * 1.05, G, A * 1.05, G, 0.012, 0.4, { b: 0.45, wt: 0.4 }));
      const nP = floor(n * 0.78);
      drawParts(o, nP, r, parts);
      for (let i = nP; i < n; i++) { // a warm glow that opens up behind them as the worry shrinks
        const th = r1[i] * TAU, u = pow(r2[i], 0.9), R = (0.25 + 0.8 * u) * (0.4 + 0.6 * k);
        const tw = 0.5 + 0.5 * sin(t * (0.5 + r3[i]) + r0[i] * 20);
        o.x[i] = -0.1 + cos(th) * R * 1.3; o.y[i] = max(G + 0.01, -0.05 + sin(th) * R);
        o.c[i] = 0.72 + 0.2 * (1 - u); o.b[i] = (0.03 + 0.2 * (1 - u) * tw) * (0.25 + 0.75 * k) * (0.9 + 0.1 * intensity); o.s[i] = 0.5 + 0.7 * r4[i];
      }
    },
  },
});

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
function tuneParts(c, b) {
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

// ---------- helpers for the Irish pub scenes (pub, pint, jig, bakery, fiddler, boomtuba, shamrock, cliffleap) ----------

// A cartoon lad standing with his feet on y = 0, about 1.1 tall with his cap, facing right.
// Angles are radians from straight down, positive = forwards: arms [shoulder, elbow bend],
// legs [hip, knee bend]. hat: 'cap', 'chef' or 'none'; mouth: 'smile', 'laugh' or 'o'.
// Returns { parts, hl, hr } where hl/hr are the hand positions (left = back arm).
function ladParts({ armL = [0.08, 0], armR = [-0.08, 0], legL = [-0.05, 0], legR = [0.05, 0], hat = 'cap', mouth = 'smile', body = K2, apron = false } = {}) {
  const parts = [];
  const limb = (o, a, bend, L1, L2, w, c, b) => {
    const m = [o[0] + L1 * sin(a), o[1] - L1 * cos(a)];
    const e = [m[0] + L2 * sin(a + bend), m[1] - L2 * cos(a + bend)];
    parts.push(Ln(o[0], o[1], m[0], m[1], w, c, { b }), Ln(m[0], m[1], e[0], e[1], w, c, { b }));
    return e;
  };
  const shoe = (e, b) => parts.push(Ci(e[0] + 0.035, e[1] + 0.015, 0.06, 0.028, K4, { fill: 0.5, b, wt: 0.05 }));
  shoe(limb([-0.03, 0.47], legL[0], -legL[1], 0.24, 0.24, 0.075, K1, 1.0), 0.8);
  const hl = limb([0, 0.78], armL[0], armL[1], 0.17, 0.16, 0.05, K6, 0.55);
  parts.push(Ci(hl[0], hl[1], 0.035, 0.035, K4, { fill: 0.6, b: 0.8, wt: 0.03 }));
  parts.push({ k: 'rect', x: 0, y: 0.635, w: 0.22, h: 0.34, c: body, fill: 0.5, b: 1.1 });
  parts.push(Tr(-0.04, 0.8, 0.04, 0.8, 0, 0.72, K6, { fill: 0.6, b: 0.9, wt: 0.04 }));
  if (apron) parts.push({ k: 'rect', x: 0.01, y: 0.55, w: 0.2, h: 0.3, c: K6, fill: 0.5, b: 0.75 });
  shoe(limb([0.03, 0.47], legR[0], -legR[1], 0.24, 0.24, 0.075, K1, 1.35), 1.1);
  const hr = limb([0, 0.78], armR[0], armR[1], 0.17, 0.16, 0.05, K6, 0.85);
  parts.push(Ci(hr[0], hr[1], 0.035, 0.035, K4, { fill: 0.6, b: 1.1, wt: 0.03 }));
  parts.push(Ci(0.01, 0.93, 0.1, 0.11, K4, { fill: 0.35, b: 1.1 }));
  parts.push(Ci(0.05, 0.955, 0.016, 0.016, K6, { fill: 0.15, b: 1.8, wt: 0.05 }));
  parts.push(Ci(0.105, 0.92, 0.022, 0.02, K4, { fill: 0.5, b: 1.2, wt: 0.03 }));
  if (mouth === 'laugh') {
    parts.push(Ac(0.05, 0.885, 0.045, 0.04, PI, TAU, 0.012, K6, { b: 1.4, wt: 0.05 }), Ln(0.005, 0.885, 0.095, 0.885, 0.01, K6, { b: 1.4, wt: 0.03 }));
  } else if (mouth === 'o') parts.push(Ci(0.06, 0.87, 0.018, 0.022, K6, { fill: 0.2, b: 1.4, wt: 0.03 }));
  else parts.push(Ac(0.05, 0.9, 0.04, 0.025, PI * 1.1, PI * 1.9, 0.012, K6, { b: 1.4, wt: 0.04 }));
  if (hat === 'cap') {
    parts.push(Ci(-0.005, 0.99, 0.11, 0.065, K3, { half: true, fill: 0.5, b: 1.1 }));
    parts.push(Ln(0.05, 0.995, 0.17, 0.98, 0.025, K3, { b: 1.2, wt: 0.05 }));
  } else if (hat === 'chef') {
    parts.push({ k: 'rect', x: 0, y: 1.06, w: 0.15, h: 0.1, c: K6, fill: 0.5, b: 0.9 });
    for (let k = 0; k < 3; k++) parts.push(Ci(-0.06 + k * 0.06, 1.14 + 0.02 * (k % 2), 0.055, 0.05, K6, { fill: 0.5, b: 0.9, wt: 0.06 }));
  }
  return { parts, hl, hr };
}

// A pint of stout standing on y = 0, about 0.4 wide and 0.65 tall, with a creamy head,
// a little shamrock drawn in the foam and bubbles rising.
function stoutParts(lt, ph = 0) {
  const parts = [
    Tr(-0.16, 0, 0.16, 0, 0.19, 0.48, K1, { fill: 1, b: 3, wt: 0.45 }),
    Tr(-0.16, 0, 0.19, 0.48, -0.19, 0.48, K1, { fill: 1, b: 3, wt: 0.45 }),
    { k: 'rect', x: 0, y: 0.555, w: 0.39, h: 0.13, c: K6, fill: 0.8, b: 0.85, rot: 0.02 * sin(lt * 1.7 + ph), wt: 0.35 },
    Ln(-0.16, 0, -0.2, 0.64, 0.014, K6, { b: 0.55 }), Ln(0.16, 0, 0.2, 0.64, 0.014, K6, { b: 0.55 }),
    Ln(-0.16, 0, 0.16, 0, 0.018, K6, { b: 0.6 }),
    Ac(0, 0.64, 0.2, 0.03, 0, TAU, 0.01, K6, { b: 0.6, wt: 0.1 }),
    Ci(-0.025, 0.565, 0.02, 0.02, K3, { fill: 0.8, b: 1.4, wt: 0.025 }), Ci(0.025, 0.565, 0.02, 0.02, K3, { fill: 0.8, b: 1.4, wt: 0.025 }),
    Ci(0, 0.595, 0.02, 0.02, K3, { fill: 0.8, b: 1.4, wt: 0.025 }), Ln(0, 0.55, 0.01, 0.52, 0.008, K3, { b: 1.2, wt: 0.01 }),
  ];
  for (let j = 0; j < 5; j++) {
    const f = fract(lt * 0.35 + j * 0.2 + ph * 0.13);
    parts.push(Ci((hash(j + ph * 5) - 0.5) * 0.22, 0.04 + f * 0.42, 0.012, 0.012, K4, { fill: 0.8, b: 0.9 * sin(PI * f), wt: 0.012 }));
  }
  return parts;
}

// A wooden pub floor seen in perspective below y = G, with a rail along the back wall.
function floorParts(A, G) {
  const parts = [Ln(-A * 1.05, G, A * 1.05, G, 0.012, K4, { b: 0.7, wt: 0.3 })];
  for (let k = -7; k <= 7; k++) { const xb = k * 0.32; parts.push(Ln(xb * 0.45, G, xb * 1.3, -1.05, 0.008, K1, { b: 1.4, wt: 0.1 })); }
  for (let k = 1; k <= 3; k++) { const y = G - (1.05 + G) * pow(k / 3.4, 1.5); parts.push(Ln(-A * 1.05, y, A * 1.05, y, 0.006, K1, { b: 0.9, wt: 0.12 })); }
  parts.push(Ln(-A * 1.05, G + 0.4, A * 1.05, G + 0.4, 0.012, K1, { b: 1.1, wt: 0.25 }));
  return parts;
}

// A wooden bar stool whose right foot stands on 0,0 (so it can tip over to the right).
function stoolParts() {
  return [
    Rb(-0.12, 0.36, 0.3, 0.05, K4, { fill: 0.5, b: 1.1 }),
    Ln(-0.24, 0.36, -0.25, 0, 0.025, K4, { b: 1 }), Ln(0, 0.36, 0, 0, 0.025, K4, { b: 1 }),
    Ln(-0.245, 0.15, 0, 0.15, 0.015, K1, { b: 1.2 }),
  ];
}

// A golden pie seen from the front (round, with a lattice), radius 1 around 0,0.
function pieFront() {
  const parts = [Ci(0, 0, 1, 1, K5, { fill: 0.45, b: 1 }), Ac(0, 0, 0.92, 0.92, 0, TAU, 0.1, K4, { b: 1 })];
  for (let k = -1; k <= 1; k++) {
    const d = k * 0.4, h = sqrt(1 - d * d) * 0.85;
    parts.push(Ln(d, -h, d, h, 0.08, K4, { b: 1.1 }), Ln(-h, d, h, d, 0.08, K4, { b: 1.1 }));
  }
  return parts;
}

// A golden pie seen from the side, sitting on 0,0, about 2 wide and 0.55 tall, with a lattice top.
function pieSide() {
  const parts = [
    Tr(-0.9, 0, 0.9, 0, 1.0, 0.25, K4, { fill: 0.7, b: 0.9 }), Tr(-0.9, 0, 1.0, 0.25, -1.0, 0.25, K4, { fill: 0.7, b: 0.9 }),
    Ci(0, 0.25, 1.0, 0.42, K5, { half: true, fill: 0.55, b: 1.2 }),
    Ln(-1.02, 0.25, 1.02, 0.25, 0.07, K4, { b: 1.2 }),
  ];
  for (let k = -2; k <= 2; k++) { const x = k * 0.32, h = 0.42 * sqrt(max(0, 1 - x * x)); parts.push(Ln(x - 0.1, 0.27, x + 0.1, 0.25 + h * 0.95, 0.05, K4, { b: 1.2 })); }
  return parts;
}

// A simple person in a queue standing on 0,0, 1 tall: round body in colour c, head, legs.
function queuePerson(c) {
  return [
    Ln(-0.06, 0.2, -0.07, 0, 0.06, K1, { b: 1.2 }), Ln(0.06, 0.2, 0.07, 0, 0.06, K1, { b: 1.2 }),
    Ci(0, 0.45, 0.2, 0.3, c, { fill: 0.5, b: 1 }),
    Ci(0, 0.87, 0.13, 0.13, K4, { fill: 0.4, b: 1.1 }),
  ];
}

// A music note at 0,0 in colour c with brightness b.
function pubNote(c, b) {
  return [
    Ci(0, 0, 0.035, 0.026, c, { b, fill: 0.85, rot: 0.4, wt: 0.05 }),
    Ln(0.03, 0.005, 0.03, 0.13, 0.012, c, { b, wt: 0.04 }),
    Ln(0.03, 0.13, 0.08, 0.09, 0.012, c, { b, wt: 0.025 }),
  ];
}

// A three-leaf shamrock centred on 0,0, about 0.75 wide, with a curved stem.
function shamrockParts(c = K3) {
  const hs = 0.2, parts = [];
  for (const a of [0, 2.05, -2.05]) {
    parts.push(...place([...heartParts(0, 1.05 * hs, hs, c, 1.1), Ln(0, 0.03, 0, 0.3, 0.012, K2, { b: 1.2, wt: 0.03 })], { rot: a }));
  }
  parts.push(Ln(0, -0.05, 0.05, -0.3, 0.035, c, { b: 1.1 }), Ln(0.05, -0.3, 0.13, -0.5, 0.035, c, { b: 1.1 }));
  return parts;
}

// Soft warm pub lights out of focus over the whole screen (pixels i0 .. i0+cnt-1).
function irishGlow(o, i0, cnt, r, { t, A }) {
  const [r0, r1, r2, r3, r4] = r;
  for (let i = i0; i < i0 + cnt; i++) {
    const tw = 0.5 + 0.5 * sin(t * (0.3 + 0.6 * r2[i]) + r0[i] * 50);
    o.x[i] = (r1[i] * 2 - 1) * A * 1.05 + 0.04 * sin(t * 0.07 + r4[i] * 20);
    o.y[i] = (r3[i] * 2 - 1) * 1.05 + 0.03 * sin(t * 0.05 + r0[i] * 30);
    o.c[i] = r2[i] < 0.55 ? K5 : r2[i] < 0.8 ? K4 : K3; o.b[i] = 0.04 + 0.16 * tw; o.s[i] = 0.8 + 1.4 * r4[i];
  }
}
