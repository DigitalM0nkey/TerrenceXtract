// TerrenceXtract site: song picker, title card, player, and render mode.
// You should NOT need to edit this file to add a song (see docs/ADDING-A-SONG.md).

import { Engine } from './engine.js';
import { setupInteraction } from './interact.js';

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
  document.getElementById('loader').hidden = true;
  document.body.insertAdjacentHTML('beforeend', '<p style="position:fixed;bottom:12px;left:0;right:0;text-align:center;z-index:30;color:#aaa">This browser cannot draw the visuals (WebGL2 is off). Try Chrome, Edge, Firefox or Safari 15+.</p>');
  throw e;
}

let mode = 'home';          // 'home' | 'player'
// Visitors can play with the pixels (touch, tap, hold, tilt) and restyle them (js/interact.js).
// Never in render mode, so the video files stay exactly as designed.
const ix = RENDER ? null : setupInteraction({
  engine, glowCanvas: glow,
  isPlayer: () => mode === 'player' && !!current,
  onDensity: () => {
    if (mode === 'player' && current) engine.setCount(particleCountFor(current.song));
    else engine.setCount(homeCount());
  },
  nudge: () => nudgeIdle(),
});
const homeCount = () => Math.round(9000 * (innerWidth < 600 ? 0.6 : 1) * (ix ? ix.density() : 1));
let current = null;         // { song, analysis, lyrics, slug }
let introTimer = 0, introStart = 0;
let songsCache = null;
let loadingSong = false;   // true while a song's files download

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
  return Math.round(base * (small ? 0.6 : 1) * (ix ? ix.density() : 1));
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
  hideLoader();
  audio.pause();
  body.classList.remove('playing', 'intro', 'idle', 'show-lyrics-locked');
  $('player').hidden = true;
  $('home').hidden = false;
  updateWake();
  document.title = 'TerrenceXtract';
  const songs = await loadSongs().catch(() => []);
  const pal = songs[0] ? songs[0].palette : undefined;
  engine.setSong({ palette: pal || ['#06223a', '#23a7b8', '#d9c7ff', '#ffc9b0'], background: '#000', particles: 9000,
    scenes: [{ at: 0, scene: 'galaxy', size: 1.35, spin: 0.05 }] }, null, homeCount());
  renderHome(songs);
  hideLoader();
  requestAnimationFrame(() => body.classList.remove('leaving'));
}


// ---------- home page: featured song, search, filters, list ----------
// Songs can say what they are like in song.json (both optional):
//   "mood": "Island"            (or a list: ["Island", "Party"])
//   "collection": "Coconut Lounge"  (songs that belong together)
// Filter chips are built from whatever moods and collections the songs use.
const moodsOf = (s) => (Array.isArray(s.mood) ? s.mood : s.mood ? [s.mood] : []);
const filter = { q: '', chip: '', sort: 'new', group: '' };
try { Object.assign(filter, JSON.parse(sessionStorage.getItem('xt-filter') || '{}')); } catch { /* ignore */ }

function songColours(el, s) {
  const p = s.palette || [];
  el.style.setProperty('--c1', p[1] || '#0f5f86');
  el.style.setProperty('--c2', p[Math.floor(p.length / 2)] || '#6fe3cf');
  el.style.setProperty('--c3', p[p.length - 1] || '#d9c7ff');
}

function chipMatches(s, chip) {
  if (!chip) return true;
  const [kind, val] = chip.split(':');
  return kind === 'c' ? s.collection === val : moodsOf(s).includes(val);
}

const SORTS = {
  new: null,
  old: (a, b) => b.order - a.order,
  az: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', ignorePunctuation: true }),
  short: (a, b) => (a.duration || 0) - (b.duration || 0),
  long: (a, b) => (b.duration || 0) - (a.duration || 0),
};
// Songs after search, filter chip and sort, in the order they are shown.
function visibleSongs(songs) {
  const q = filter.q.trim().toLowerCase();
  const list = songs.map((s, order) => ({ ...s, order })).filter((s) => chipMatches(s, filter.chip) && (!q ||
    [s.title, s.tagline, s.collection, ...moodsOf(s)].filter(Boolean).join(' ').toLowerCase().includes(q)));
  if (SORTS[filter.sort]) list.sort(SORTS[filter.sort]);
  return list;
}
// Split the shown songs into headed groups (or one group with no heading).
function groupSongs(list) {
  if (!filter.group) return [['', list]];
  const key = (s) => (filter.group === 'mood' ? moodsOf(s)[0] : s.collection) || (filter.group === 'mood' ? 'Other' : 'Singles');
  const groups = new Map();
  for (const s of list) { const k = key(s); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); }
  const last = filter.group === 'mood' ? 'Other' : 'Singles';
  return [...groups].sort((a, b) => (a[0] === last) - (b[0] === last) || b[1].length - a[1].length || a[0].localeCompare(b[0]));
}

function renderFeatured(songs) {
  const f = $('featured');
  const s = songs[0];
  f.hidden = !s;
  if (!s) return;
  songColours(f, s);
  f.innerHTML = `<button class="feat" type="button">
      <span class="feat-orb" aria-hidden="true"></span>
      <span class="feat-text"><span class="feat-label">Newest</span><span class="feat-title"></span><span class="feat-info"></span></span>
      <span class="go big" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>
    </button>`;
  f.querySelector('.feat-title').textContent = s.title;
  f.querySelector('.feat-info').textContent = `${s.tagline ? s.tagline + ' · ' : ''}${fmt(s.duration)}`;
  f.querySelector('button').addEventListener('click', () => startQueue(songs.map((x) => x.slug), s.slug));
}

function renderChips(songs) {
  const box = $('chips');
  const count = (pred) => songs.filter(pred).length;
  const cols = [...new Set(songs.map((s) => s.collection).filter(Boolean))].filter((c) => count((s) => s.collection === c) > 1);
  const moods = [...new Set(songs.flatMap(moodsOf))].sort();
  const chips = [['', 'All', songs.length],
    ...moods.map((m) => [`m:${m}`, m, count((s) => moodsOf(s).includes(m))]),
    ...cols.map((c) => [`c:${c}`, c, count((s) => s.collection === c)])];
  if (!chips.some(([k]) => k === filter.chip)) filter.chip = '';
  box.innerHTML = '';
  box.hidden = chips.length < 3;
  for (const [key, label, n] of chips) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (key.startsWith('c:') ? ' coll' : '');
    b.setAttribute('aria-pressed', String(filter.chip === key));
    b.innerHTML = '<span></span><i></i>';
    b.firstChild.textContent = label;
    b.lastChild.textContent = n;
    b.addEventListener('click', () => { filter.chip = key; saveFilter(); renderHome(songsCache); });
    box.appendChild(b);
  }
}

function saveFilter() { try { sessionStorage.setItem('xt-filter', JSON.stringify(filter)); } catch { /* ignore */ } }

let homeRendered = false;
function renderHome(songs) {
  renderFeatured(songs);
  renderChips(songs);
  const shown = visibleSongs(songs);
  const box = $('songs');
  box.innerHTML = '';
  $('lib-count').textContent = shown.length === songs.length ? songs.length : `${shown.length} of ${songs.length}`;
  $('nomatch').hidden = shown.length > 0 || !songs.length;
  $('playall').disabled = !shown.length;
  if ($('search').value !== filter.q) $('search').value = filter.q;
  $('sort').value = filter.sort;
  $('group').value = filter.group;
  const groups = groupSongs(shown);
  const order = groups.flatMap(([, g]) => g.map((x) => x.slug)); // play order = shown order
  let i = 0;
  for (const [name, list] of groups) {
    if (name) {
      const h = document.createElement('h3');
      h.className = 'group-title';
      h.innerHTML = '<span></span><i></i>';
      h.firstChild.textContent = name;
      h.lastChild.textContent = list.length;
      box.appendChild(h);
    }
    const ol = document.createElement('ol');
    ol.className = 'songs';
    for (const s of list) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'song';
      if (!homeRendered) btn.style.animationDelay = `${0.45 + Math.min(i, 14) * 0.04}s`;
      else btn.style.animation = 'none';
      i++;
      songColours(btn, s);
      btn.innerHTML = `<span class="orb" aria-hidden="true"></span>
        <span class="txt"><span class="t"></span><span class="info"></span></span>
        <span class="tags"></span>
        <span class="dur"></span>
        <span class="go" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>`;
      btn.querySelector('.t').textContent = s.title;
      btn.querySelector('.info').textContent = s.tagline || '';
      btn.querySelector('.tags').textContent = (filter.group === 'collection' ? moodsOf(s)[0] : s.collection || moodsOf(s)[0]) || '';
      btn.querySelector('.dur').textContent = fmt(s.duration);
      btn.addEventListener('click', () => startQueue(order, s.slug));
      li.appendChild(btn);
      ol.appendChild(li);
    }
    box.appendChild(ol);
  }
  homeRendered = true;
}

$('search').addEventListener('input', (e) => { filter.q = e.target.value; saveFilter(); if (songsCache) renderHome(songsCache); });
$('clearfilter').addEventListener('click', () => { filter.q = ''; filter.chip = ''; saveFilter(); renderHome(songsCache || []); });
$('playall').addEventListener('click', () => {
  const order = groupSongs(visibleSongs(songsCache || [])).flatMap(([, g]) => g.map((x) => x.slug));
  if (order.length) startQueue(order, order[0]);
});
for (const id of ['sort', 'group']) {
  $(id).addEventListener('change', (e) => { filter[id] = e.target.value; saveFilter(); if (songsCache) renderHome(songsCache); });
}
addEventListener('keydown', (e) => {
  if (mode === 'home' && e.key === '/' && document.activeElement !== $('search')) { e.preventDefault(); $('search').focus(); }
});
try { $('how').open = localStorage.getItem('xt-how') === '1'; } catch { /* ignore */ }
$('how').addEventListener('toggle', () => { try { localStorage.setItem('xt-how', $('how').open ? '1' : '0'); } catch { /* ignore */ } });

// ---------- play queue and autoplay ----------
// The queue is the list the visitor picked from (after search and filters), in
// the order shown. When a song ends, the next one in the queue plays, through the
// usual fade to black and title card. It wraps around at the end.
let queue = [];
let autoplay = true;
try { autoplay = localStorage.getItem('xt-autoplay') !== '0'; } catch { /* ignore */ }

function setQueue(slugs) {
  queue = slugs.slice();
  try { sessionStorage.setItem('xt-queue', JSON.stringify(queue)); } catch { /* ignore */ }
}
try { queue = JSON.parse(sessionStorage.getItem('xt-queue') || '[]'); } catch { queue = []; }

function startQueue(slugs, slug) {
  setQueue(slugs);
  openSong(slug, true);
}

function nextSlug() {
  if (!current) return null;
  let q = queue.includes(current.slug) && queue.length > 1 ? queue : (songsCache || []).map((s) => s.slug);
  const i = q.indexOf(current.slug);
  if (q.length < 2) return null;
  return q[(i + 1) % q.length];
}
const titleOf = (slug) => ((songsCache || []).find((s) => s.slug === slug) || {}).title || '';

function setAutoplay(on) {
  autoplay = on;
  $('autobtn').setAttribute('aria-pressed', String(on));
  try { localStorage.setItem('xt-autoplay', on ? '1' : '0'); } catch { /* ignore */ }
  updateUpNext(true);
}
$('autobtn').addEventListener('click', () => setAutoplay(!autoplay));
$('autobtn').setAttribute('aria-pressed', String(autoplay));

let switching = false;
function playNext() {
  const slug = nextSlug();
  if (!slug || switching || RENDER) return;
  switching = true;
  clearTimeout(introTimer);
  body.classList.add('leaving');
  $('upnext').classList.remove('show');
  audio.pause();
  setTimeout(() => { switching = false; openSong(slug, true); }, 800);
}
$('nextbtn').addEventListener('click', playNext);
$('upnext-go').addEventListener('click', playNext);
$('upnext-stop').addEventListener('click', () => setAutoplay(false));

// "Up next" note that fades in during the last seconds of a song.
const UPNEXT_LEAD = 12;
let upnextFor = '';
function updateUpNext(force) {
  const box = $('upnext');
  const t = current ? audio.currentTime : 0;
  const left = current ? (current.song.duration || audio.duration || 0) - t : Infinity;
  const show = autoplay && mode === 'player' && !switching && !body.classList.contains('intro') && left < UPNEXT_LEAD && left > 0.2 && !!nextSlug();
  if (show) {
    const slug = nextSlug();
    if (upnextFor !== slug || force) { upnextFor = slug; $('upnext-title').textContent = titleOf(slug); }
    if (box.hidden) { box.hidden = false; void box.offsetWidth; }
    box.classList.add('show');
  } else if (box.classList.contains('show') || force) {
    box.classList.remove('show');
  }
}
$('upnext').addEventListener('transitionend', () => { if (!$('upnext').classList.contains('show')) $('upnext').hidden = true; });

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

// ---------- loader ----------
let loaderTimer = 0;
function showLoader(text, delay = 0) {
  clearTimeout(loaderTimer);
  loaderTimer = setTimeout(() => { $('loader-text').textContent = text; $('loader').hidden = false; }, delay);
}
function setLoaderText(text) { $('loader-text').textContent = text; }
function hideLoader() { clearTimeout(loaderTimer); $('loader').hidden = true; }

// Download the whole song first (with a progress %), so playback and scrubbing are instant.
const audioBlobs = new Map();
function fetchAudio(url, onProgress) {
  if (!audioBlobs.has(url)) {
    audioBlobs.set(url, (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      const total = +res.headers.get('content-length') || 0;
      if (!res.body || !total) return URL.createObjectURL(await res.blob());
      const reader = res.body.getReader();
      const chunks = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value); got += value.length;
        onProgress(Math.min(1, got / total));
      }
      return URL.createObjectURL(new Blob(chunks, { type: 'audio/mpeg' }));
    })().catch((e) => { audioBlobs.delete(url); throw e; }));
  }
  return audioBlobs.get(url);
}

function waitCanPlay(timeoutMs) {
  if (audio.readyState >= 3) return Promise.resolve();
  return new Promise((res) => {
    const done = () => { audio.removeEventListener('canplay', done); clearTimeout(tm); res(); };
    const tm = setTimeout(done, timeoutMs);
    audio.addEventListener('canplay', done);
  });
}

async function openSong(slug, fromGesture) {
  const url = songBase(slug) + 'audio.mp3';
  if (fromGesture) {
    // unlock audio on this click so it can start after the title card (Safari/iOS)
    audio.src = url;
    audio.play().catch(() => {});
    audio.pause();
    body.classList.add('leaving');
    if (location.hash !== `#/play/${slug}`) history.pushState(null, '', `#/play/${slug}`);
  }
  mode = 'player';
  loadingSong = true;
  if (!RENDER) showLoader('Loading', fromGesture ? 300 : 0);
  let blobUrl = null;
  const [loaded] = await Promise.all([
    loadSong(slug),
    RENDER ? null : fetchAudio(url, (f) => setLoaderText(`Loading ${Math.round(f * 100)}%`))
      .then((u) => { blobUrl = u; }).catch(() => { /* fall back to streaming */ }),
    fromGesture ? new Promise((r) => setTimeout(r, 800)) : null,
  ]);
  loadingSong = false;
  if (mode !== 'player') { hideLoader(); return; } // user left while loading
  current = loaded;
  const { song } = current;
  document.title = `${song.title} · TerrenceXtract`;
  // On the site, each play gets its own random seed, so the pixels swirl a little
  // differently every time. Videos (render mode) keep the engine's fixed seed.
  if (!RENDER) engine.seed = (Math.random() * 2147483647) | 0;
  engine.setSong(song, current.analysis, particleCountFor(song));
  if (ix) ix.setSongColours(song.palette);
  $('home').hidden = true;
  $('player').hidden = false;
  $('tc-title').textContent = song.title;
  $('tc-title').style.setProperty('--tc-col', (song.palette || [])[Math.floor((song.palette || []).length * 0.6)] || '#bfefff');
  $('dur').textContent = fmt(song.duration);
  $('scrub').max = song.duration;
  const src = blobUrl || url;
  if (audio.src !== src && !(src === url && audio.src.endsWith(url))) audio.src = src;
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: song.title, artist: song.artist || 'TerrenceXtract' });
    try { navigator.mediaSession.setActionHandler('nexttrack', playNext); } catch { /* ignore */ }
  }
  if (RENDER) { body.classList.remove('leaving'); return; }
  loadingSong = true;
  await waitCanPlay(8000);
  loadingSong = false;
  try { audio.currentTime = 0; } catch { /* ignore */ }
  hideLoader();
  body.classList.remove('leaving');
  if (fromGesture) startIntro();
  else { body.classList.add('intro'); $('bigplay').hidden = false; }
}

function startIntro() {
  $('bigplay').hidden = true;
  body.classList.add('intro');
  const tc = $('titlecard');
  tc.classList.remove('run'); void tc.offsetWidth; tc.classList.add('run');
  introStart = performance.now();
  updateWake();
  clearTimeout(introTimer);
  introTimer = setTimeout(() => {
    body.classList.remove('intro');
    audio.currentTime = 0;
    play();
    nudgeIdle();
    if (ix) ix.songStarted();
  }, PREROLL * 1000 - 300);
}

function play() {
  const askTap = () => { if (audio.paused) { hideLoader(); $('bigplay').hidden = false; $('bigplay').querySelector('span').textContent = 'Tap to play'; } };
  const guard = setTimeout(askTap, 4000);
  return audio.play().then(() => { clearTimeout(guard); $('bigplay').hidden = true; }).catch(() => { clearTimeout(guard); askTap(); });
}

// show the loader if playback stalls to buffer
audio.addEventListener('waiting', () => { if (mode === 'player' && !body.classList.contains('intro')) showLoader('Loading', 400); });
['playing', 'canplay', 'pause', 'seeked'].forEach((ev) => audio.addEventListener(ev, () => { if (mode === 'player' && !loadingSong) hideLoader(); }));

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

// ---------- keep the screen awake while a video plays ----------
// Phones dim and lock the screen after a short time without touches. While a
// song (or its title card, or the hop to the next song) is playing, hold a
// screen wake lock. It is released on pause and on the home page, and taken
// again when the visitor comes back to the tab (browsers drop it when hidden).
// Browsers without the Wake Lock API get a fallback: a tiny, invisible, muted
// video that plays in a loop, which also stops most phones from sleeping.
let wakeLock = null, wakeBusy = false, wakeVideo = null;
function wantAwake() {
  return !RENDER && mode === 'player' && document.visibilityState === 'visible' &&
    (!audio.paused || body.classList.contains('intro') || switching || loadingSong);
}
function wakeFallback(on) {
  if (on) {
    if (!wakeVideo) {
      const c = document.createElement('canvas');
      c.width = c.height = 2;
      if (!c.captureStream) return;
      const g = c.getContext('2d');
      wakeVideo = document.createElement('video');
      wakeVideo.muted = true; wakeVideo.loop = true;
      wakeVideo.setAttribute('playsinline', ''); wakeVideo.setAttribute('muted', ''); wakeVideo.setAttribute('aria-hidden', 'true');
      wakeVideo.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:0;top:0';
      wakeVideo.srcObject = c.captureStream(1);
      wakeVideo._tick = setInterval(() => { g.fillStyle = g.fillStyle === '#000000' ? '#010101' : '#000000'; g.fillRect(0, 0, 2, 2); }, 1000);
      document.body.appendChild(wakeVideo);
    }
    if (wakeVideo.paused) wakeVideo.play().catch(() => {});
  } else if (wakeVideo && !wakeVideo.paused) {
    wakeVideo.pause();
  }
}
async function updateWake() {
  if (wakeBusy) return;
  const want = wantAwake();
  wakeBusy = true;
  try {
    if ('wakeLock' in navigator) {
      if (want && !wakeLock) {
        try {
          wakeLock = await navigator.wakeLock.request('screen');
          wakeLock.addEventListener('release', () => { wakeLock = null; });
        } catch { wakeLock = null; wakeFallback(want); }
      } else if (!want && wakeLock) {
        const l = wakeLock; wakeLock = null;
        await l.release().catch(() => {});
      }
      if (!want) wakeFallback(false);
    } else {
      wakeFallback(want);
    }
  } finally { wakeBusy = false; }
  if (wantAwake() !== want) updateWake(); // something changed while we waited
}
['play', 'playing', 'pause', 'ended'].forEach((ev) => audio.addEventListener(ev, updateWake));
document.addEventListener('visibilitychange', updateWake);

audio.addEventListener('play', () => body.classList.add('playing'));
audio.addEventListener('pause', () => body.classList.remove('playing'));
audio.addEventListener('ended', () => {
  body.classList.remove('playing', 'idle');
  if (mode === 'player' && autoplay && !RENDER) playNext();
});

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
  if (ix) ix.close();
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
if (!document.fullscreenEnabled && !document.webkitFullscreenEnabled) $('fsbtn').hidden = true; // e.g. iPhone

addEventListener('keydown', (e) => {
  if (mode !== 'player' || e.target.tagName === 'INPUT' && e.key !== ' ') return;
  if (e.key === ' ' || e.key === 'k') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'ArrowRight') { audio.currentTime = Math.min(audio.duration || 1e9, audio.currentTime + 5); }
  else if (e.key === 'ArrowLeft') { audio.currentTime = Math.max(0, audio.currentTime - 5); }
  else if (e.key === 'l' || e.key === 'L') setLyrics(!body.classList.contains('show-lyrics'));
  else if (e.key === 'f' || e.key === 'F') toggleFullscreen();
  else if (e.key === 'n' || e.key === 'N') playNext();
  else if (e.key === 'a' || e.key === 'A') setAutoplay(!autoplay);
  else if (e.key === 'Escape' && !document.fullscreenElement) goHome();
  nudgeIdle();
});

let idleTimer = 0;
function nudgeIdle() {
  body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (mode === 'player' && !audio.paused && !dragging && !(ix && ix.isOpen())) body.classList.add('idle'); }, 2600);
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
let wakeCheck = 0, lastFrame = 0;
function frame(now) {
  const dt = lastFrame ? Math.min(0.05, (now - lastFrame) / 1000) : 0;
  lastFrame = now;
  if (ix) ix.tick(dt);
  if (mode === 'home') {
    engine.render(performance.now() / 1000, { ambient: true, dim: 0.55, dt });
  } else if (current) {
    const t = body.classList.contains('intro') ? 0 : songTime();
    engine.render(t, { dt });
    if (!dragging) scrub.value = t;
    scrub.style.setProperty('--p', `${(t / (current.song.duration || 1)) * 100}%`);
    $('cur').textContent = fmt(t);
    updateLyrics(t);
    updateUpNext(false);
  }
  if (++wakeCheck % 60 === 0 && !wakeBusy && wantAwake() !== !!(wakeLock || (wakeVideo && !wakeVideo.paused))) updateWake();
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
