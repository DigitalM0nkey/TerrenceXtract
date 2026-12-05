// TerrenceXtract pixel engine.
//
// Everything you see is a pure function of the song time `t` (seconds).
// No state carries over between frames, so the video can be scrubbed
// forwards and backwards and rendered frame by frame to a video file.
//
// You should NOT need to edit this file to add a song. Songs are described in
// public/songs/<slug>/song.json and use the scenes in public/js/scenes.js.
//
// On the live site, visitors can also play with the pixels (see js/interact.js).
// That is a separate layer on top of the song picture: `engine.look` (pixel
// style, trails, palette) and `engine.touch` (a springy offset per pixel that
// pointers, taps and phone tilt push around, and that always settles back to
// zero). Both are off by default, so tools/render.js videos never use them.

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
out vec4 v_col; flat out int v_glyph;
void main() {
  gl_Position = vec4(a_pos * u_scale, 0.0, 1.0);
  gl_PointSize = max(1.0, a_size * u_px);
  v_col = a_col;
  v_glyph = (gl_VertexID * 7 + (gl_VertexID >> 4) * 13) & 15;
}`;

// Pixel styles: 0 soft dots (the original look), 1 squares, 2 sparkles, 3 letters.
const FRAG = `#version 300 es
precision mediump float;
in vec4 v_col; flat in int v_glyph; out vec4 o;
uniform int u_style; uniform sampler2D u_glyphs;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float a;
  if (u_style == 1) {
    vec2 q = abs(p) * 2.0;
    a = 1.0 - smoothstep(0.62, 0.9, max(q.x, q.y));
  } else if (u_style == 2) {
    vec2 q = abs(p) * 2.0;
    float ray = max(0.0, 1.0 - q.x * 7.0) * (1.0 - q.y) + max(0.0, 1.0 - q.y * 7.0) * (1.0 - q.x);
    float core = max(0.0, 1.0 - length(q) * 2.6);
    a = clamp(ray + core * core, 0.0, 1.0);
  } else if (u_style == 3) {
    vec2 cell = vec2(float(v_glyph & 3), float(v_glyph >> 2));
    a = texture(u_glyphs, (cell + gl_PointCoord) * 0.25).a;
  } else {
    float r = length(p) * 2.0;
    a = clamp(1.0 - r * r, 0.0, 1.0);
    a = a * (0.35 + 0.65 * a);
  }
  o = vec4(v_col.rgb * v_col.a * a, 1.0);
}`;

// Full-screen pass used for motion trails: fades the last frame instead of clearing it.
const QUAD_VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
const QUAD_FRAG = `#version 300 es
precision mediump float;
uniform vec4 u_col; out vec4 o;
void main() { o = u_col; }`;

// Pixel style details: how big each style draws, and how bright, so they look balanced.
const STYLE_SIZE = [1, 0.8, 1.9, 4.6];
const STYLE_GAIN = [1, 0.8, 1.15, 0.5];
const GLYPHS = ['X', 'T', '\u266A', '\u2726', 'E', 'R', '\u266B', '+', 'C', 'A', '0', '1', 'N', '\u2022', '*', 'o'];

export class Engine {
  constructor(canvas, glowCanvas) {
    this.canvas = canvas;
    this.glow = glowCanvas;
    this.glowCtx = glowCanvas ? glowCanvas.getContext('2d') : null;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true, premultipliedAlpha: false });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    const link = (vs, fs) => {
      const prog = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
        gl.attachShader(prog, sh);
      }
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      return prog;
    };
    const prog = link(VERT, FRAG);
    this.quad = link(QUAD_VERT, QUAD_FRAG);
    this.uQuadCol = gl.getUniformLocation(this.quad, 'u_col');
    this.quadVao = gl.createVertexArray();
    gl.useProgram(prog);
    this.prog = prog;
    this.uScale = gl.getUniformLocation(prog, 'u_scale');
    this.uPx = gl.getUniformLocation(prog, 'u_px');
    this.uStyle = gl.getUniformLocation(prog, 'u_style');
    this.uGlyphs = gl.getUniformLocation(prog, 'u_glyphs');
    this.glyphTex = null;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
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
    // Visitor's look settings (live site only). The defaults are the original look.
    this.look = { style: 0, trails: 0, palette: null };
    this.touch = null; // set by js/interact.js on the live site; null = no interaction
    this.seed = 1234567; // the live site picks a new one per play; videos keep this one
    this.lutTarget = null;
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
    const rnd = mulberry(this.seed);
    this.r = [0, 1, 2, 3, 4].map(() => new Float32Array(n));
    for (let i = 0; i < n; i++) for (let k = 0; k < 5; k++) this.r[k][i] = rnd();
    // springy per-pixel offsets for touch play (they start, and settle back, at zero)
    this.ph = { dx: new Float32Array(n), dy: new Float32Array(n), vx: new Float32Array(n), vy: new Float32Array(n), awake: false };
  }

  // fade: seconds to blend from the current colours (0 = at once)
  setPalette(palette, fade) {
    const lut = buildLut(palette);
    if (fade && this.lut) { this.lutTarget = lut; this.lutFade = fade; } else { this.lut = lut; this.lutTarget = null; }
  }

  // The colours a song should use: its own, or the visitor's chosen palette.
  songPalette() {
    return this.look.palette || (this.song && this.song.palette) || ['#1b2a4a', '#4f7cff', '#ffffff'];
  }

  setLook(look, fade = 0.8) {
    const before = this.look.palette;
    Object.assign(this.look, look);
    if ('palette' in look && look.palette !== before) this.setPalette(this.songPalette(), fade);
    if (this.look.style === 3 && !this.glyphTex) this.makeGlyphs();
  }

  // Texture with 16 characters (4 x 4), for the "letters" pixel style.
  makeGlyphs() {
    const gl = this.gl, S = 64;
    const c = document.createElement('canvas');
    c.width = c.height = S * 4;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    GLYPHS.forEach((ch, i) => {
      g.font = `600 ${/[\u2000-\u2fff]/.test(ch) ? 44 : 50}px "Space Grotesk", "Segoe UI Symbol", system-ui, sans-serif`;
      g.fillText(ch, (i % 4) * S + S / 2, Math.floor(i / 4) * S + S / 2 + 2);
    });
    this.glyphTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.glyphTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }

  // song: parsed song.json, analysis: parsed analysis.json (may be null)
  setSong(song, analysis, countOverride) {
    this.song = song;
    this.analysis = analysis;
    this.setPalette(this.songPalette());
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
    this.trailReset = true;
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
  // opts.dt: real seconds since the last frame (the live site passes it for touch play and trails).
  render(t, opts = {}) {
    const dtReal = Math.min(0.05, Math.max(0, opts.dt || 0));
    if (this.lutTarget) {
      const m = dtReal ? Math.min(1, dtReal / Math.max(0.05, this.lutFade) * 3) : 1;
      for (let i = 0; i < 768; i++) this.lut[i] += (this.lutTarget[i] - this.lut[i]) * m;
      if (m >= 1 || Math.abs(this.lut[400] - this.lutTarget[400]) + Math.abs(this.lut[100] - this.lutTarget[100]) < 0.002) { this.lut = this.lutTarget; this.lutTarget = null; }
    }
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

    // ----- touch play: springy offsets pushed by pointers, taps and tilt -----
    const T = this.touch, ph = this.ph;
    const P = T ? T.pointers : null;
    const bursts = T ? T.bursts : null;
    const tiltX = T ? T.tiltX : 0, tiltY = T ? T.tiltY : 0;
    const hasForce = !!T && (P.length > 0 || bursts.length > 0 || Math.abs(tiltX) + Math.abs(tiltY) > 0.002);
    const doPhys = !!T && dtReal > 0 && (hasForce || ph.awake);
    const DT = dtReal, K = 9, DAMP = 4.2;
    let energy = 0;
    const glintOn = doPhys;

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

      let glint = 0;
      if (doPhys) {
        let dx = ph.dx[i], dy = ph.dy[i], vx = ph.vx[i], vy = ph.vy[i];
        const depth = 0.35 + 0.65 * R2[i];
        let ax = -K * (dx - tiltX * depth) - DAMP * vx;
        let ay = -K * (dy - tiltY * depth) - DAMP * vy;
        const px = x + dx, py = y + dy;
        for (let j = 0; j < P.length; j++) {
          const q = P[j];
          const ex = px - q.x, ey = py - q.y, d2 = ex * ex + ey * ey;
          if (q.hold > 0) {
            // hold: pull pixels in towards the finger, with a gentle whirl
            const R = 0.8;
            if (d2 < R * R) {
              const f = 1 - Math.sqrt(d2) / R, h = q.hold * f;
              ax -= ex * 7 * h - ey * 5 * h;
              ay -= ey * 7 * h + ex * 5 * h;
            }
          }
          if (q.speed > 0.02) {
            // move: a ripple that pushes pixels aside and drags them along a little
            const R = q.radius;
            if (d2 < R * R) {
              const d = Math.sqrt(d2) + 1e-3, f = (1 - d2 / (R * R));
              const f2 = f * f, s = Math.min(q.speed, 5);
              ax += (ex / d) * f2 * s * 15 + q.vx * f2 * 3;
              ay += (ey / d) * f2 * s * 15 + q.vy * f2 * 3;
            }
          }
        }
        if (bursts.length) {
          // tap: a one-off burst outwards with a twist, like a firework
          for (let j = 0; j < bursts.length; j++) {
            const bu = bursts[j];
            const ex = px - bu.x, ey = py - bu.y, d2 = ex * ex + ey * ey, R = bu.radius;
            if (d2 < R * R) {
              const d = Math.sqrt(d2) + 1e-3, f = 1 - d / R;
              const kick = bu.power * f * (0.6 + 0.8 * R3[i]);
              vx += (ex / d) * kick - (ey / d) * kick * 0.35 * (R1[i] - 0.5);
              vy += (ey / d) * kick + (ex / d) * kick * 0.35 * (R1[i] - 0.5);
            }
          }
        }
        vx += ax * DT; vy += ay * DT;
        dx += vx * DT; dy += vy * DT;
        ph.dx[i] = dx; ph.dy[i] = dy; ph.vx[i] = vx; ph.vy[i] = vy;
        energy += dx * dx + dy * dy + vx * vx + vy * vy;
        x += dx; y += dy;
        glint = Math.min(0.7, Math.sqrt(vx * vx + vy * vy) * 0.18);
      } else if (T && ph.awake) {
        x += ph.dx[i]; y += ph.dy[i];
      }
      if (glintOn) b += glint;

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

    if (T) {
      if (doPhys) ph.awake = hasForce || energy / n > 1e-7;
      if (doPhys && !ph.awake) { ph.dx.fill(0); ph.dy.fill(0); ph.vx.fill(0); ph.vy.fill(0); }
      if (doPhys) bursts.length = 0;
    }

    const bg = this.song && this.song.background ? hexToRgb(this.song.background) : [0, 0, 0];
    const look = this.look;
    // Trails: instead of clearing, fade the last frame towards the background.
    const keep = look.trails > 0 && dtReal > 0 ? Math.pow(0.5 + 0.4 * Math.min(1, look.trails), dtReal * 60) : 0;
    if (keep > 0 && !this.trailReset) {
      gl.useProgram(this.quad);
      gl.bindVertexArray(this.quadVao);
      gl.blendColor(0, 0, 0, keep);
      gl.blendFunc(gl.ONE_MINUS_CONSTANT_ALPHA, gl.CONSTANT_ALPHA);
      gl.uniform4f(this.uQuadCol, bg[0], bg[1], bg[2], 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      // 8-bit colour can leave faint ghosts that never fade: now and then take one step off,
      // then put the background back
      gl.blendFunc(gl.ONE, gl.ONE);
      if ((this.trailFrame = (this.trailFrame || 0) + 1) % 3 === 0) {
        gl.blendEquation(gl.FUNC_REVERSE_SUBTRACT);
        gl.uniform4f(this.uQuadCol, 1 / 255, 1 / 255, 1 / 255, 1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.blendEquation(gl.MAX);
      gl.uniform4f(this.uQuadCol, bg[0], bg[1], bg[2], 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.ONE);
      // dim each frame's pixels so things that stand still keep their usual brightness
      const gain = 1 - keep;
      for (let i = 0; i < n; i++) data[i * FLOATS + 5] *= gain;
    } else {
      gl.clearColor(bg[0], bg[1], bg[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    this.trailReset = false;
    const style = look.style | 0;
    if (style !== 0) {
      const sz = STYLE_SIZE[style], gn = STYLE_GAIN[style];
      for (let i = 0; i < n; i++) { data[i * FLOATS + 6] *= sz; data[i * FLOATS + 5] *= gn; }
    }
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.uniform2f(this.uScale, 1 / A, 1);
    gl.uniform1f(this.uPx, Math.max(2.0, 3.0 * H / 1080));
    gl.uniform1i(this.uStyle, style === 3 && !this.glyphTex ? 0 : style);
    if (style === 3 && this.glyphTex) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.glyphTex);
      gl.uniform1i(this.uGlyphs, 0);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.POINTS, 0, n);

    if (this.glowCtx && this.look.glow !== 0) {
      const g = this.glowCtx;
      g.globalCompositeOperation = 'copy';
      g.drawImage(this.canvas, 0, 0, this.glow.width, this.glow.height);
    }
    return { scene: entry.scene, index: k, audio };
  }
}

export { TAU };
