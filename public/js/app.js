// TerrenceXtract site: song picker, title card, player, and render mode.
// You should NOT need to edit this file to add a song (see docs/ADDING-A-SONG.md).

import { Engine } from './engine.js';

const PREROLL = 5; // seconds of title card before the music starts (matches --preroll in style.css)
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const RENDER = params.has('render');

const canvas = $('gl'), glow = $('glow'), audio = $('audio');
const body = document.body;
let engine;
try {
  engine = new Engine(canvas, glow);
} catch (e) {
  document.body.insertAdjacentHTML('beforeend', '<p style="position:fixed;bottom:12px;left:0;right:0;text-align:center;z-index:30;color:#aaa">This browser cannot draw the visuals (WebGL2 is off). Try Chrome, Edge, Firefox or Safari 15+.</p>');
  throw e;
}

let mode = 'home';          // 'home' | 'player'
let current = null;         // { song, analysis, lyrics, slug }
let introTimer = 0, introStart = 0;
let songsCache = null;

// ---------- helpers ----------
const fmt = (s) => { s = Math.max(0, s || 0); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const getJSON = (url) => fetch(url).then((r) => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); });
const songBase = (slug) => `songs/${slug}/`;

function parseLRC(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/);
    if (m) out.push({ t: +m[1] * 60 + +m[2], text: m[3].trim() });
  }
  return out.sort((a, b) => a.t - b.t);
}

function sizeCanvas() {
  const dpr = RENDER ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  let w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
  const maxPx = RENDER ? Infinity : 2560 * 1440;
  if (w * h > maxPx) { const k = Math.sqrt(maxPx / (w * h)); w = Math.round(w * k); h = Math.round(h * k); }
  engine.resize(w, h);
}
addEventListener('resize', sizeCanvas);
sizeCanvas();

function particleCountFor(song) {
  const base = song.particles || 16000;
  if (RENDER) return base;
  const small = Math.min(innerWidth, innerHeight) < 600;
  return Math.round(base * (small ? 0.6 : 1));
}

// ---------- song list ----------
async function loadSongs() {
  if (songsCache) return songsCache;
  const idx = await getJSON('songs/index.json');
  songsCache = await Promise.all(idx.songs.map(async (slug) => ({ slug, ...(await getJSON(songBase(slug) + 'song.json')) })));
  return songsCache;
}

async function showHome() {
  mode = 'home';
  clearTimeout(introTimer);
  audio.pause();
  body.classList.remove('playing', 'intro', 'idle', 'show-lyrics-locked');
  $('player').hidden = true;
  $('home').hidden = false;
  document.title = 'TerrenceXtract';
  const songs = await loadSongs().catch(() => []);
  const pal = songs[0] ? songs[0].palette : undefined;
  engine.setSong({ palette: pal || ['#06223a', '#23a7b8', '#d9c7ff', '#ffc9b0'], background: '#000', particles: 9000,
    scenes: [{ at: 0, scene: 'galaxy', size: 1.35, spin: 0.05 }] }, null, Math.round(9000 * (innerWidth < 600 ? 0.6 : 1)));
  const ul = $('songs');
  ul.innerHTML = '';
  songs.forEach((s, i) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.className = 'song';
    btn.style.animationDelay = `${0.5 + i * 0.08}s`;
    const p = s.palette || [];
    btn.style.setProperty('--c1', p[1] || '#0f5f86');
    btn.style.setProperty('--c2', p[Math.floor(p.length / 2)] || '#6fe3cf');
    btn.style.setProperty('--c3', p[p.length - 1] || '#d9c7ff');
    btn.innerHTML = `<span class="num">${String(i + 1).padStart(2, '0')}</span><h3></h3>
      <p class="meta"><span class="info"></span><span class="go"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span></p>`;
    btn.querySelector('h3').textContent = s.title;
    btn.querySelector('.info').textContent = `${s.tagline ? s.tagline + ' · ' : ''}${fmt(s.duration)}`;
    btn.addEventListener('click', () => openSong(s.slug, true));
    li.appendChild(btn);
    ul.appendChild(li);
  });
  requestAnimationFrame(() => body.classList.remove('leaving'));
}

// ---------- player ----------
async function loadSong(slug) {
  const base = songBase(slug);
  const song = await getJSON(base + 'song.json');
  const [analysis, lrc] = await Promise.all([
    getJSON(base + 'analysis.json').catch(() => null),
    fetch(base + 'lyrics.lrc').then((r) => (r.ok ? r.text() : '')).catch(() => ''),
  ]);
  if (analysis && !song.duration) song.duration = analysis.duration;
  return { slug, song, analysis, lyrics: parseLRC(lrc), base };
}

async function openSong(slug, fromGesture) {
  if (fromGesture) {
    // unlock audio on this click so it can start after the title card (Safari/iOS)
    audio.src = songBase(slug) + 'audio.mp3';
    audio.play().then(() => { if (mode !== 'player' || body.classList.contains('intro')) audio.pause(); }).catch(() => {});
    audio.pause();
    body.classList.add('leaving');
    await new Promise((r) => setTimeout(r, 800));
    if (location.hash !== `#/play/${slug}`) history.pushState(null, '', `#/play/${slug}`);
  }
  mode = 'player';
  current = await loadSong(slug);
  const { song } = current;
  document.title = `${song.title} · TerrenceXtract`;
  engine.setSong(song, current.analysis, particleCountFor(song));
  $('home').hidden = true;
  $('player').hidden = false;
  $('tc-title').textContent = song.title;
  $('tc-title').style.setProperty('--tc-col', (song.palette || [])[Math.floor((song.palette || []).length * 0.6)] || '#bfefff');
  $('dur').textContent = fmt(song.duration);
  $('scrub').max = song.duration;
  if (!audio.src.endsWith(songBase(slug) + 'audio.mp3')) audio.src = songBase(slug) + 'audio.mp3';
  audio.currentTime = 0;
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: song.title, artist: song.artist || 'TerrenceXtract' });
  }
  body.classList.remove('leaving');
  if (RENDER) return;
  if (fromGesture) startIntro();
  else { body.classList.add('intro'); $('bigplay').hidden = false; }
}

function startIntro() {
  $('bigplay').hidden = true;
  body.classList.add('intro');
  const tc = $('titlecard');
  tc.classList.remove('run'); void tc.offsetWidth; tc.classList.add('run');
  introStart = performance.now();
  clearTimeout(introTimer);
  introTimer = setTimeout(() => {
    body.classList.remove('intro');
    audio.currentTime = 0;
    play();
    nudgeIdle();
  }, PREROLL * 1000 - 300);
}

function play() {
  return audio.play().then(() => { $('bigplay').hidden = true; }).catch(() => {
    $('bigplay').hidden = false; $('bigplay').querySelector('span').textContent = 'Tap to play';
  });
}

// smooth song clock (audio.currentTime updates in coarse steps in some browsers)
let anchorT = 0, anchorNow = 0;
function resync() { anchorT = audio.currentTime; anchorNow = performance.now(); }
['play', 'playing', 'seeked', 'pause', 'ratechange'].forEach((ev) => audio.addEventListener(ev, resync));
function songTime() {
  if (audio.paused || audio.seeking) return audio.currentTime;
  const est = anchorT + ((performance.now() - anchorNow) / 1000) * audio.playbackRate;
  if (Math.abs(est - audio.currentTime) > 0.15) { resync(); return audio.currentTime; }
  return est;
}

audio.addEventListener('play', () => body.classList.add('playing'));
audio.addEventListener('pause', () => body.classList.remove('playing'));
audio.addEventListener('ended', () => { body.classList.remove('playing', 'idle'); });

// ---------- controls ----------
const scrub = $('scrub');
let dragging = false;
scrub.addEventListener('pointerdown', () => { dragging = true; });
addEventListener('pointerup', () => { dragging = false; });
scrub.addEventListener('input', () => { audio.currentTime = +scrub.value; });

function togglePlay() {
  if (mode !== 'player' || body.classList.contains('intro')) return;
  if (audio.paused) { if (audio.ended) audio.currentTime = 0; play(); } else audio.pause();
}
$('playpause').addEventListener('click', togglePlay);
$('bigplay').addEventListener('click', () => {
  if (body.classList.contains('intro')) startIntro();
  else play();
});
$('back').addEventListener('click', goHome);
function goHome() {
  body.classList.add('leaving');
  audio.pause();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  setTimeout(() => { history.pushState(null, '', '#/'); showHome(); }, 700);
}

function setLyrics(on) {
  body.classList.toggle('show-lyrics', on);
  $('lyricsbtn').setAttribute('aria-pressed', String(on));
  try { localStorage.setItem('xt-lyrics', on ? '1' : '0'); } catch { /* ignore */ }
}
$('lyricsbtn').addEventListener('click', () => setLyrics(!body.classList.contains('show-lyrics')));
try { if (localStorage.getItem('xt-lyrics') === '1') setLyrics(true); } catch { /* ignore */ }

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else (document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen)?.call(document.documentElement);
}
$('fsbtn').addEventListener('click', toggleFullscreen);

addEventListener('keydown', (e) => {
  if (mode !== 'player' || e.target.tagName === 'INPUT' && e.key !== ' ') return;
  if (e.key === ' ' || e.key === 'k') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'ArrowRight') { audio.currentTime = Math.min(audio.duration || 1e9, audio.currentTime + 5); }
  else if (e.key === 'ArrowLeft') { audio.currentTime = Math.max(0, audio.currentTime - 5); }
  else if (e.key === 'l' || e.key === 'L') setLyrics(!body.classList.contains('show-lyrics'));
  else if (e.key === 'f' || e.key === 'F') toggleFullscreen();
  else if (e.key === 'Escape' && !document.fullscreenElement) goHome();
  nudgeIdle();
});

let idleTimer = 0;
function nudgeIdle() {
  body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (mode === 'player' && !audio.paused && !dragging) body.classList.add('idle'); }, 2600);
}
['pointermove', 'pointerdown', 'touchstart'].forEach((ev) => addEventListener(ev, nudgeIdle, { passive: true }));

// ---------- lyrics ----------
let lastLyric = -2;
function updateLyrics(t) {
  const L = current ? current.lyrics : [];
  let k = -1;
  for (let i = 0; i < L.length; i++) if (L[i].t <= t + 0.05) k = i;
  if (k >= 0 && t - L[k].t > 7 && (!L[k + 1] || L[k + 1].t > t)) k = -1;
  if (k === lastLyric) return;
  lastLyric = k;
  const p = $('lyric-line');
  p.classList.add('swap');
  setTimeout(() => { p.textContent = k >= 0 ? L[k].text : ''; p.classList.remove('swap'); }, 180);
}

// ---------- main loop ----------
function frame() {
  if (mode === 'home') {
    engine.render(performance.now() / 1000, { ambient: true, dim: 0.55 });
  } else if (current) {
    const t = body.classList.contains('intro') ? 0 : songTime();
    engine.render(t);
    if (!dragging) scrub.value = t;
    scrub.style.setProperty('--p', `${(t / (current.song.duration || 1)) * 100}%`);
    $('cur').textContent = fmt(t);
    updateLyrics(t);
  }
  requestAnimationFrame(frame);
}

// ---------- routing ----------
function route() {
  const m = location.hash.match(/^#\/play\/([\w-]+)/);
  if (m) { if (!current || current.slug !== m[1] || mode !== 'player') openSong(m[1], false); }
  else if (mode !== 'home' || !$('songs').children.length) showHome();
}
addEventListener('popstate', route);
$('year').textContent = new Date().getFullYear();

// ---------- render mode (used by tools/render.js to make a video file) ----------
if (RENDER) {
  body.classList.add('render');
  const slug = params.get('song');
  const tc = $('titlecard');
  const animated = [tc, ...tc.querySelectorAll('*')];
  window.XT = {
    preroll: PREROLL,
    ready: (async () => {
      await openSong(slug, false);
      await document.fonts.ready;
      tc.classList.add('run');
      return { duration: current.song.duration, preroll: PREROLL, title: current.song.title };
    })(),
    // Draw the frame at video time vt (title card first, then the song).
    renderAt(vt) {
      const tcT = Math.min(vt, PREROLL - 0.001);
      for (const el of animated) el.style.animationDelay = `-${tcT}s`;
      tc.style.visibility = vt < PREROLL ? 'visible' : 'hidden';
      const t = Math.max(0, vt - PREROLL);
      const info = engine.render(t);
      if (body.classList.contains('show-lyrics')) updateLyrics(t);
      return info.scene;
    },
  };
  if (params.has('lyrics')) setLyrics(true); else setLyrics(false);
} else {
  route();
  requestAnimationFrame(frame);
}
