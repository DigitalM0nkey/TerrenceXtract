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
// Optional on every part: b (brightness, default 1), fill (0..1 share of its pixels spread
// inside instead of on the outline, default 0.45), rot (turn, radians), wt (how many pixels it
// gets compared with the others; default from its size).
// place(parts, {x, y, s, rot, fx}) moves/scales/turns/mirrors (fx: -1) a whole group.
// drawParts(o, n, r, parts) puts every pixel on one part. Parts should keep the same sizes over
// time (move or turn them freely) so pixels do not jump between parts.
function place(parts, g) {
  const s = g.s ?? 1, R = g.rot ?? 0, fx = g.fx ?? 1, gx = g.x ?? 0, gy = g.y ?? 0;
  const cr = cos(R), sr = sin(R);
  const pt = (x, y) => { x *= fx * s; y *= s; return [gx + x * cr - y * sr, gy + x * sr + y * cr]; };
  return parts.map((q) => {
    const p = { ...q };
    if (q.k === 'line') {
      [p.x1, p.y1] = pt(q.x1, q.y1); [p.x2, p.y2] = pt(q.x2, q.y2); p.w = q.w * s;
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
  const ry = q.ry ?? q.rx;
  return abs(q.a1 - q.a0) * (q.rx + ry) * 0.5 * (1 + q.w * 6);
}

function drawParts(o, n, r, parts) {
  const [r0, r1, r2, r3, r4] = r;
  const m = parts.length;
  const cum = new Float32Array(m);
  let tot = 0;
  for (let j = 0; j < m; j++) { tot += partWeight(parts[j]); cum[j] = tot; }
  for (let i = 0; i < n; i++) {
    const v = r0[i] * tot;
    let j = 0;
    while (j < m - 1 && cum[j] < v) j++;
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
    } else {
      if (q.k === 'circ') {
        const ry = q.ry ?? q.rx, th = r1[i] * TAU;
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
};
