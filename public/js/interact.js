// Play with the pixels: lets visitors of the live site touch and restyle the video.
//
// - Mouse or finger moving across the picture makes the pixels ripple aside.
// - A tap bursts them outwards like a firework; they swirl back into place.
// - Pressing and holding pulls them towards the finger, like a magnet.
// - On phones, tilting can make them drift a little, like sand (opt in, iPhones ask first).
// - A small panel changes glow, pixel style, trails, colours and how many pixels there are,
//   and "Remix" picks a random look.
//
// None of this runs in render mode, so the YouTube videos from tools/render.js never change.
// You should NOT need to edit this file to add a song.

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};

// Extra colour sets a visitor can swap in (the song's own colours are always first).
export const PALETTES = {
  sunset: { name: 'Sunset', colors: ['#2a0a3a', '#c2255c', '#ff8f3f', '#ffe6a3'] },
  ocean: { name: 'Ocean', colors: ['#03203a', '#0d7fa6', '#4fe3d6', '#e8fbff'] },
  neon: { name: 'Neon', colors: ['#1a0033', '#ff2fd0', '#3cf2ff', '#f8ff7a'] },
  aurora: { name: 'Aurora', colors: ['#081a33', '#2be3a1', '#7a5cff', '#f0d9ff'] },
  forest: { name: 'Forest', colors: ['#0b2b1a', '#2f8f4e', '#a8e05f', '#f3f9d2'] },
  gold: { name: 'Gold', colors: ['#2a1500', '#a86b00', '#ffc24a', '#fff3cf'] },
  ember: { name: 'Ember', colors: ['#1a0402', '#8f1d0b', '#ff5a1f', '#ffd27a'] },
  ice: { name: 'Mono', colors: ['#1c2230', '#6c7a90', '#cfd8e6', '#ffffff'] },
};
const STYLES = ['Dots', 'Squares', 'Sparkles', 'Letters'];
const DEFAULTS = { play: true, glow: 1, style: 0, trails: 0, palette: 'song', density: 1 };

export function setupInteraction({ engine, glowCanvas, isPlayer, onDensity, nudge }) {
  const fx = { ...DEFAULTS, ...store.get('xt-fx', {}) };
  if (!PALETTES[fx.palette]) fx.palette = 'song';
  const touch = { pointers: [], bursts: [], tiltX: 0, tiltY: 0 };
  const body = document.body;
  const panel = $('fxpanel'), btn = $('fxbtn'), layer = $('touchlayer'), hint = $('fxhint');

  // ---------- pointers ----------
  const ptrs = new Map(); // pointerId -> state
  const toScene = (cx, cy) => {
    const A = engine.canvas.width / engine.canvas.height;
    return [(cx / innerWidth * 2 - 1) * A, 1 - cy / innerHeight * 2];
  };
  const blocked = (el) => el && el.closest && el.closest('.controls, .fxpanel, .upnext, .bigplay, button, input, select, a, summary');

  function move(e) {
    if (!fx.play) return;
    const home = !isPlayer();
    if (home && e.pointerType !== 'mouse') return; // on the home page, fingers scroll the list
    let p = ptrs.get(e.pointerId);
    if (!p) {
      if (e.pointerType !== 'mouse') return; // touch only plays after touching the picture
      p = { x: 0, y: 0, vx: 0, vy: 0, speed: 0, last: 0, down: false, mouse: true, hold: 0, sx: 0, sy: 0, downAt: 0, moved: 0 };
      ptrs.set(e.pointerId, p);
    }
    if (p.mouse && !p.down && !home && blocked(e.target)) { p.speed = 0; return; }
    const [x, y] = toScene(e.clientX, e.clientY);
    const now = e.timeStamp || performance.now();
    if (p.last) {
      const dt = Math.max(0.008, (now - p.last) / 1000);
      const k = 0.5;
      p.vx = p.vx * (1 - k) + ((x - p.x) / dt) * k;
      p.vy = p.vy * (1 - k) + ((y - p.y) / dt) * k;
      p.speed = Math.hypot(p.vx, p.vy);
      p.moved += Math.hypot(x - p.x, y - p.y);
    }
    p.x = x; p.y = y; p.last = now;
    if (p.moved > 0.06) p.holdBlocked = true;
    if (!hint.hidden) hideHint();
  }

  layer.addEventListener('pointerdown', (e) => {
    if (!fx.play || !isPlayer()) return;
    const [x, y] = toScene(e.clientX, e.clientY);
    const p = { x, y, vx: 0, vy: 0, speed: 0, last: e.timeStamp || performance.now(), down: true, mouse: e.pointerType === 'mouse', hold: 0, downAt: performance.now(), moved: 0, holdBlocked: false };
    ptrs.set(e.pointerId, p);
    try { layer.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    if (!hint.hidden) hideHint();
  });
  function up(e) {
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    if (p.down) {
      const held = (performance.now() - p.downAt) / 1000;
      // a quick tap bursts; a long hold lets go of the pulled-in pixels with a softer pop
      if (fx.play && isPlayer() && e.type === 'pointerup' && p.moved < 0.08) {
        if (held < 0.3) touch.bursts.push({ x: p.x, y: p.y, radius: 0.75, power: 3.2 });
        else if (p.hold > 0.3) touch.bursts.push({ x: p.x, y: p.y, radius: 0.85, power: 2.2 * p.hold });
      }
    }
    if (p.mouse) { p.down = false; p.hold = 0; p.holdBlocked = false; p.moved = 0; } else ptrs.delete(e.pointerId);
  }
  addEventListener('pointermove', move, { passive: true });
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
  document.addEventListener('pointerleave', () => { for (const [id, p] of ptrs) if (p.mouse && !p.down) ptrs.delete(id); });
  layer.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---------- phone tilt ----------
  let tiltOn = false, tiltRaw = [0, 0], tiltBase = null;
  const tiltSupported = typeof DeviceOrientationEvent !== 'undefined' && 'ontouchstart' in window && matchMedia('(hover: none) and (pointer: coarse)').matches;
  function onOrient(e) {
    if (e.beta == null || e.gamma == null) return;
    if (!tiltBase) tiltBase = [e.beta, e.gamma];
    let gx = Math.max(-1, Math.min(1, (e.gamma - tiltBase[1]) / 35));
    let gy = Math.max(-1, Math.min(1, -(e.beta - tiltBase[0]) / 35));
    const ang = ((screen.orientation && screen.orientation.angle) || window.orientation || 0) * Math.PI / 180;
    const c = Math.cos(ang), s = Math.sin(ang);
    tiltRaw = [gx * c + gy * s, -gx * s + gy * c];
  }
  async function setTilt(on) {
    if (on && typeof DeviceOrientationEvent.requestPermission === 'function') {
      try { if (await DeviceOrientationEvent.requestPermission() !== 'granted') on = false; } catch { on = false; }
    }
    tiltOn = on;
    tiltBase = null; tiltRaw = [0, 0];
    if (on) addEventListener('deviceorientation', onOrient); else removeEventListener('deviceorientation', onOrient);
    $('fx-tilt').setAttribute('aria-checked', String(on));
  }

  // ---------- per frame ----------
  function tick(dt) {
    if (!fx.play) { touch.pointers.length = 0; touch.bursts.length = 0; touch.tiltX = touch.tiltY = 0; engine.touch = touch; return; }
    const now = performance.now();
    touch.pointers.length = 0;
    for (const p of ptrs.values()) {
      if (now - p.last > 40) p.speed *= Math.exp(-dt * 14); // stopped moving: let the ripple fade
      if (p.down && !p.holdBlocked && now - p.downAt > 280) p.hold = Math.min(1, p.hold + dt * 2.2);
      else p.hold = Math.max(0, p.hold - dt * 4);
      p.radius = p.mouse ? 0.24 : 0.32;
      if (p.speed > 0.02 || p.hold > 0) touch.pointers.push(p);
    }
    const [tx, ty] = tiltOn ? tiltRaw : [0, 0];
    const m = Math.min(1, dt * 3);
    touch.tiltX += (tx * 0.16 - touch.tiltX) * m;
    touch.tiltY += (ty * 0.16 - touch.tiltY) * m;
    engine.touch = touch;
  }

  // ---------- settings panel ----------
  function save() { store.set('xt-fx', fx); }
  function applyGlow() {
    const g = fx.glow;
    engine.look.glow = g;
    glowCanvas.style.opacity = String(Math.min(1, g));
    glowCanvas.style.filter = g > 1 ? `blur(${14 + 6 * (g - 1)}px) brightness(${(1.9 + 1.1 * (g - 1)).toFixed(2)}) saturate(1.3)` : '';
  }
  function applyAll(fade) {
    applyGlow();
    engine.setLook({ style: fx.style, trails: fx.trails, palette: fx.palette === 'song' ? null : PALETTES[fx.palette].colors }, fade);
    syncPanel();
  }
  function set(key, val, fade = 0.8) {
    if (fx[key] === val) return;
    fx[key] = val;
    save();
    if (key === 'density') onDensity();
    if (key === 'play' && !val) { ptrs.clear(); }
    applyAll(fade);
  }

  // build the bits of the panel that come from lists
  const styleBox = $('fx-style');
  STYLES.forEach((name, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.v = i;
    b.innerHTML = `<i class="sw-${i}" aria-hidden="true"></i><span></span>`;
    b.lastChild.textContent = name;
    b.addEventListener('click', () => set('style', i));
    styleBox.appendChild(b);
  });
  const palBox = $('fx-palette');
  const swatch = (key, name, cols) => {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.v = key; b.title = name; b.setAttribute('aria-label', `${name} colours`);
    b.style.setProperty('--sw', `linear-gradient(135deg, ${cols.slice(1).join(', ')})`);
    b.addEventListener('click', () => set('palette', key));
    palBox.appendChild(b);
    return b;
  };
  const songSwatch = swatch('song', 'Song', ['#000', '#6fe3cf', '#d9c7ff', '#ffc9b0']);
  for (const [k, p] of Object.entries(PALETTES)) swatch(k, p.name, p.colors);
  for (const b of $('fx-density').children) b.addEventListener('click', () => set('density', +b.dataset.v));

  $('fx-play').addEventListener('click', () => set('play', !fx.play));
  $('fx-glow').addEventListener('input', (e) => set('glow', +e.target.value / 100));
  $('fx-trails').addEventListener('input', (e) => set('trails', +e.target.value / 100));
  if (tiltSupported) { $('fx-tilt-row').hidden = false; $('fx-tilt').addEventListener('click', () => setTilt(!tiltOn)); }
  $('fx-reset').addEventListener('click', () => {
    const before = fx.density;
    Object.assign(fx, DEFAULTS); save();
    if (before !== fx.density) onDensity();
    if (tiltOn) setTilt(false);
    applyAll(0.8);
  });
  $('fx-remix').addEventListener('click', remix);

  function syncPanel() {
    $('fx-play').setAttribute('aria-checked', String(fx.play));
    body.classList.toggle('fx-noplay', !fx.play);
    $('fx-glow').value = Math.round(fx.glow * 100);
    $('fx-glow-v').textContent = fx.glow === 0 ? 'Off' : `${Math.round(fx.glow * 100)}%`;
    $('fx-trails').value = Math.round(fx.trails * 100);
    $('fx-trails-v').textContent = fx.trails === 0 ? 'Off' : fx.trails < 0.4 ? 'Short' : fx.trails < 0.75 ? 'Medium' : 'Long';
    for (const b of styleBox.children) b.setAttribute('aria-pressed', String(+b.dataset.v === fx.style));
    for (const b of palBox.children) b.setAttribute('aria-pressed', String(b.dataset.v === fx.palette));
    for (const b of $('fx-density').children) b.setAttribute('aria-pressed', String(+b.dataset.v === fx.density));
    const changed = Object.keys(DEFAULTS).some((k) => fx[k] !== DEFAULTS[k]);
    btn.classList.toggle('fx-changed', changed);
  }

  function remix() {
    const pick = (list, not) => { const l = list.filter((v) => v !== not); return l[Math.floor(Math.random() * l.length)]; };
    const pal = pick(['song', ...Object.keys(PALETTES)], fx.palette);
    const style = pick([0, 0, 1, 2, 2, 3], fx.style);
    const trails = Math.random() < 0.4 ? 0.3 + Math.random() * 0.45 : 0;
    Object.assign(fx, { palette: pal, style, trails });
    save();
    applyAll(1.2);
    toast(`${pal === 'song' ? 'Song colours' : PALETTES[pal].name}, ${STYLES[style].toLowerCase()}${trails ? ', trails' : ''}`);
  }

  function openPanel(on) {
    panel.hidden = !on;
    body.classList.toggle('fx-open', on);
    btn.setAttribute('aria-expanded', String(on));
    if (on) { hideHint(); nudge(); }
  }
  btn.addEventListener('click', () => openPanel(panel.hidden));
  $('fx-close').addEventListener('click', () => openPanel(false));
  layer.addEventListener('pointerdown', () => { if (!panel.hidden) openPanel(false); });
  addEventListener('keydown', (e) => {
    if (!isPlayer() || e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
    if (e.key === 'Escape' && !panel.hidden) { e.stopImmediatePropagation(); openPanel(false); }
    else if (e.key === 'e' || e.key === 'E') { e.stopImmediatePropagation(); openPanel(panel.hidden); }
    else if (e.key === 'r' || e.key === 'R') { e.stopImmediatePropagation(); remix(); nudge(); }
  }, true);

  // ---------- hint ----------
  let hintTimer = 0;
  function showHint(text, ms) {
    hint.textContent = text;
    hint.hidden = false;
    void hint.offsetWidth;
    hint.classList.add('show');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(hideHint, ms);
  }
  function hideHint() {
    clearTimeout(hintTimer);
    hint.classList.remove('show');
    hintTimer = setTimeout(() => { hint.hidden = true; }, 700);
  }
  hint.hidden = true;
  const toast = (text) => showHint(`Remix: ${text}`, 2200);
  // first time a song plays in this visit: tell people they can play with it
  function songStarted() {
    let seen = false;
    try { seen = sessionStorage.getItem('xt-hint') === '1'; sessionStorage.setItem('xt-hint', '1'); } catch { /* ignore */ }
    if (seen || !fx.play) return;
    const touchy = matchMedia('(pointer: coarse)').matches;
    setTimeout(() => { if (isPlayer()) showHint(touchy ? 'Touch, tap or hold to play with the pixels' : 'Move, click or hold to play with the pixels', 5200); }, 1200);
  }

  // the song's own colours, for its swatch
  function setSongColours(palette) {
    const p = palette || [];
    songSwatch.style.setProperty('--sw', `linear-gradient(135deg, ${(p.length > 1 ? p.slice(1) : ['#6fe3cf', '#d9c7ff']).join(', ')})`);
  }

  applyAll(0);
  engine.touch = touch;
  return {
    tick, songStarted, setSongColours,
    density: () => fx.density,
    close: () => openPanel(false),
    isOpen: () => !panel.hidden,
  };
}
