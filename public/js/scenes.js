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
};
