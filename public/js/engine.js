// TerrenceXtract pixel engine.
//
// Everything you see is a pure function of the song time `t` (seconds).
// No state carries over between frames, so the video can be scrubbed
// forwards and backwards and rendered frame by frame to a video file.
//
// You should NOT need to edit this file to add a song. Songs are described in
// public/songs/<slug>/song.json and use the scenes in public/js/scenes.js.

import { SCENES } from './scenes.js';

const TAU = Math.PI * 2;
const FLOATS = 7; // x, y, r, g, b, alpha, size

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, v) => {
  const x = clamp01((v - a) / (b - a));
  return x * x * (3 - 2 * x);
};
const easeInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

// Deterministic per-particle random numbers.
function mulberry(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function buildLut(palette) {
  const cols = palette.map(hexToRgb);
  const lut = new Float32Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const f = (i / 255) * (cols.length - 1);
    const a = Math.min(Math.floor(f), cols.length - 2);
    const m = f - a;
    for (let k = 0; k < 3; k++) lut[i * 3 + k] = cols[a][k] * (1 - m) + cols[a + 1][k] * m;
  }
  return lut;
}

function makeBuffers(n) {
  return {
    x: new Float32Array(n), y: new Float32Array(n),
    c: new Float32Array(n), b: new Float32Array(n), s: new Float32Array(n),
  };
}

// Sample a curve stored at `rate` samples per second, with linear interpolation.
function sampleCurve(curve, rate, t) {
  if (!curve || !curve.length) return 0;
  const f = t * rate;
  const i = Math.floor(f);
  if (i < 0) return curve[0];
  if (i >= curve.length - 1) return curve[curve.length - 1];
  const m = f - i;
  return curve[i] * (1 - m) + curve[i + 1] * m;
}

// Time since the most recent event (beat/onset) at or before t.
function sinceLast(list, t) {
  if (!list || !list.length || t < list[0]) return 1e9;
  let lo = 0, hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (list[mid] <= t) lo = mid; else hi = mid - 1;
  }
  return t - list[lo];
}

const VERT = `#version 300 es
in vec2 a_pos; in vec4 a_col; in float a_size;
uniform vec2 u_scale; uniform float u_px;
out vec4 v_col;
void main() {
  gl_Position = vec4(a_pos * u_scale, 0.0, 1.0);
  gl_PointSize = max(1.0, a_size * u_px);
  v_col = a_col;
}`;

const FRAG = `#version 300 es
precision mediump float;
in vec4 v_col; out vec4 o;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = clamp(1.0 - r * r, 0.0, 1.0);
  a = a * (0.35 + 0.65 * a);
  o = vec4(v_col.rgb * v_col.a * a, 1.0);
}`;

export class Engine {
  constructor(canvas, glowCanvas) {
    this.canvas = canvas;
    this.glow = glowCanvas;
    this.glowCtx = glowCanvas ? glowCanvas.getContext('2d') : null;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true, premultipliedAlpha: false });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    gl.useProgram(prog);
    this.prog = prog;
    this.uScale = gl.getUniformLocation(prog, 'u_scale');
    this.uPx = gl.getUniformLocation(prog, 'u_px');
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    const stride = FLOATS * 4;
    const attr = (name, size, off) => {
      const loc = gl.getAttribLocation(prog, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off * 4);
    };
    attr('a_pos', 2, 0); attr('a_col', 4, 2); attr('a_size', 1, 6);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    this.setPalette(['#1b2a4a', '#4f7cff', '#b48cff', '#ffffff']);
    this.setCount(12000);
    this.song = null;
    this.analysis = null;
    this.timeline = [];
  }

  setCount(n) {
    this.n = n;
    this.cur = makeBuffers(n);
    this.prev = makeBuffers(n);
    this.data = new Float32Array(n * FLOATS);
    const rnd = mulberry(1234567);
    this.r = [0, 1, 2, 3, 4].map(() => new Float32Array(n));
    for (let i = 0; i < n; i++) for (let k = 0; k < 5; k++) this.r[k][i] = rnd();
  }

  setPalette(palette) { this.lut = buildLut(palette); }

  // song: parsed song.json, analysis: parsed analysis.json (may be null)
  setSong(song, analysis, countOverride) {
    this.song = song;
    this.analysis = analysis;
    this.setPalette(song.palette || ['#1b2a4a', '#4f7cff', '#ffffff']);
    this.setCount(countOverride || song.particles || 16000);
    this.timeline = (song.scenes || []).map((s) => ({ morph: 2.4, intensity: 1, ...s }))
      .sort((a, b) => a.at - b.at);
    for (const s of this.timeline) {
      if (!SCENES[s.scene]) console.warn(`Unknown scene "${s.scene}" at ${s.at}s`);
    }
    this.duration = song.duration || (analysis && analysis.duration) || 180;
  }

  resize(w, h) {
    this.canvas.width = w; this.canvas.height = h;
    if (this.glow) { this.glow.width = Math.max(1, Math.round(w / 4)); this.glow.height = Math.max(1, Math.round(h / 4)); }
    this.gl.viewport(0, 0, w, h);
  }

  // Audio features at time t. energy/bass/treble are averaged over about 1.5 seconds
  // so the visuals swell smoothly with the music instead of flickering.
  // beat/accent are sharp spikes; the engine only uses them if song.json sets "beatPulse".
  audioAt(t) {
    const a = this.analysis;
    if (!a) return { beat: 0, accent: 0, energy: 0.5, bass: 0.5, treble: 0.5 };
    const avg = (curve) => {
      let sum = 0, wsum = 0;
      for (let k = -6; k <= 6; k++) {
        const w = 1 - Math.abs(k) / 7;
        sum += sampleCurve(curve, a.rate, Math.max(0, t + k * 0.125)) * w;
        wsum += w;
      }
      return sum / wsum;
    };
    return {
      beat: Math.exp(-sinceLast(a.beats, t) / 0.16),
      accent: Math.exp(-sinceLast(a.onsets, t) / 0.12),
      energy: avg(a.energy),
      bass: avg(a.bass),
      treble: avg(a.treble),
    };
  }

  runScene(entry, buf, t, audio) {
    const def = SCENES[entry.scene] || SCENES.dust;
    const ctx = {
      t, lt: t - entry.at, A: this.canvas.width / this.canvas.height,
      p: { ...(def.params || {}), ...entry }, r: this.r, audio,
      intensity: entry.intensity,
    };
    def.fill(buf, this.n, ctx);
  }

  // Draw the frame for song time t.
  render(t, opts = {}) {
    const { gl, n, cur, prev, data, lut } = this;
    const W = this.canvas.width, H = this.canvas.height, A = W / H;
    const tl = this.timeline.length ? this.timeline : [{ at: 0, scene: 'dust', morph: 2.4, intensity: 1 }];
    let k = 0;
    for (let i = 0; i < tl.length; i++) if (tl[i].at <= t) k = i;
    const entry = tl[k];
    const audio = this.audioAt(Math.max(0, t));
    const lt = t - entry.at;
    const morph = entry.morph;
    const morphing = k > 0 && lt < morph * 1.05;

    this.runScene(entry, cur, t, audio);
    if (morphing) this.runScene(tl[k - 1], prev, t, audio);

    const I = entry.intensity;
    const dur = this.duration;
    const fade = opts.ambient ? 1 : smooth(0, 3, t) * (1 - smooth(dur - 5, dur - 0.5, t));
    // Optional beat pulse (off by default: set "beatPulse": 0.5 in song.json to enable)
    const bp = (this.song && this.song.beatPulse) || 0;
    const pulse = 1 + bp * (0.025 * audio.beat * I + 0.015 * audio.accent);
    const bright = 1.7 * (opts.dim || 1) * fade * (0.6 + 0.55 * audio.energy) * (0.8 + 0.2 * I) * (1 + bp * 0.35 * audio.beat * I);
    const sizeMul = (0.9 + 0.25 * audio.bass) * (opts.sizeMul || 1);
    const jit = 0.0035 * (1 + audio.treble) * I;
    const dir = k % 2 ? -1 : 1;
    const [R0, R1, R2, R3, R4] = this.r;

    for (let i = 0; i < n; i++) {
      let x = cur.x[i], y = cur.y[i], c = cur.c[i], b = cur.b[i], s = cur.s[i];
      if (morphing) {
        const delay = R4[i] * 0.35 * morph;
        const e = easeInOut(clamp01((lt - delay) / (morph * 0.65)));
        const sw = Math.sin(Math.PI * e);
        x = prev.x[i] + (x - prev.x[i]) * e;
        y = prev.y[i] + (y - prev.y[i]) * e;
        c = prev.c[i] + (c - prev.c[i]) * e;
        b = prev.b[i] + (b - prev.b[i]) * e + 0.35 * sw;
        s = prev.s[i] + (s - prev.s[i]) * e;
        if (sw > 0.001) {
          // swirl: rotate around the centre, faster near the middle, and breathe outwards
          const rad = Math.sqrt(x * x + y * y);
          const ang = dir * sw * (1.2 + R3[i] * 1.6) / (0.35 + rad);
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const grow = 1 + 0.22 * sw * R2[i];
          const nx = (x * ca - y * sa) * grow, ny = (x * sa + y * ca) * grow;
          x = nx; y = ny;
        }
      }
      // living shimmer
      x += jit * Math.sin(t * 3.1 + R0[i] * 60);
      y += jit * Math.cos(t * 2.7 + R1[i] * 60);
      x *= pulse; y *= pulse;

      const ci = Math.max(0, Math.min(255, (c * 255) | 0)) * 3;
      let rr = lut[ci], gg = lut[ci + 1], bb = lut[ci + 2];
      const a = b * bright;
      if (a > 1) { const w = Math.min(0.6, (a - 1) * 0.5); rr += (1 - rr) * w; gg += (1 - gg) * w; bb += (1 - bb) * w; }
      const o = i * FLOATS;
      data[o] = x; data[o + 1] = y;
      data[o + 2] = rr; data[o + 3] = gg; data[o + 4] = bb;
      data[o + 5] = Math.min(a, 2.2);
      data[o + 6] = s * sizeMul;
    }

    const bg = this.song && this.song.background ? hexToRgb(this.song.background) : [0, 0, 0];
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);
    gl.uniform2f(this.uScale, 1 / A, 1);
    gl.uniform1f(this.uPx, Math.max(2.0, 3.0 * H / 1080));
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.POINTS, 0, n);

    if (this.glowCtx) {
      const g = this.glowCtx;
      g.globalCompositeOperation = 'copy';
      g.drawImage(this.canvas, 0, 0, this.glow.width, this.glow.height);
    }
    return { scene: entry.scene, index: k, audio };
  }
}

export { TAU };
