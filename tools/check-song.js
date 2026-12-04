// Checks every song (or one song) for mistakes before you publish.
// Usage: node tools/check-song.js            (checks all songs)
//        node tools/check-song.js <slug>     (checks one song)
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const PUB = path.join(__dirname, '..', 'public');

(async () => {
  const { SCENES } = await import(pathToFileURL(path.join(PUB, 'js', 'scenes.js')).href);
  const index = JSON.parse(fs.readFileSync(path.join(PUB, 'songs', 'index.json'), 'utf8'));
  // Run every scene once: a scene that calls a helper missing from scenes.js (lost in a
  // merge) would otherwise only fail in the browser, mid-song.
  {
    const n = 500, mk = () => new Float32Array(n);
    const r = [0, 1, 2, 3, 4].map((k) => Float32Array.from({ length: n }, (_, i) => ((i * 7919 + k * 104729) % 1000) / 1000));
    for (const [name, sc] of Object.entries(SCENES)) for (const lt of [0, 1.3, 4.7]) {
      const o = { x: mk(), y: mk(), c: mk(), b: mk(), s: mk() };
      try { sc.fill(o, n, { t: 10 + lt, lt, A: 16 / 9, r, p: { ...sc.params }, audio: { energy: 0.5, bass: 0.5, treble: 0.5, beat: 0, accent: 0 }, intensity: 1 }); }
      catch (e) {
        // text needs a browser canvas; anything else missing is a real bug
        if (e instanceof ReferenceError && !/document|OffscreenCanvas/.test(e.message)) {
          console.log(`  ✗ scene "${name}" crashes: ${e.message}. A helper it uses is missing from public/js/scenes.js (often lost when merging).`);
          process.exitCode = 1; return;
        }
      }
    }
  }
  const only = process.argv[2];
  const slugs = only ? [only] : index.songs;
  let problems = 0;
  const bad = (slug, msg) => { problems++; console.log(`  ✗ [${slug}] ${msg}`); };

  for (const slug of slugs) {
    console.log(`Checking ${slug}`);
    const dir = path.join(PUB, 'songs', slug);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) bad(slug, 'slug must be lowercase words joined by dashes, e.g. "my-new-song"');
    if (!index.songs.includes(slug)) bad(slug, 'slug is missing from public/songs/index.json');
    for (const f of ['song.json', 'audio.mp3', 'analysis.json']) {
      if (!fs.existsSync(path.join(dir, f))) bad(slug, `missing file ${f}`);
    }
    if (!fs.existsSync(path.join(dir, 'lyrics.lrc'))) console.log(`  ! [${slug}] no lyrics.lrc (optional, the lyrics button will show nothing)`);
    let song;
    try { song = JSON.parse(fs.readFileSync(path.join(dir, 'song.json'), 'utf8')); }
    catch (e) { bad(slug, `song.json is not valid JSON: ${e.message}`); continue; }
    let analysis = null;
    try { analysis = JSON.parse(fs.readFileSync(path.join(dir, 'analysis.json'), 'utf8')); } catch { /* reported above */ }

    for (const k of ['title', 'slug', 'duration', 'palette', 'scenes']) if (song[k] === undefined) bad(slug, `song.json is missing "${k}"`);
    if (song.slug && song.slug !== slug) bad(slug, `song.json "slug" is "${song.slug}" but the folder is "${slug}"`);
    if (analysis && song.duration && Math.abs(analysis.duration - song.duration) > 1) bad(slug, `duration ${song.duration} does not match the audio (${analysis.duration}). Use ${analysis.duration}`);
    if (Array.isArray(song.palette)) {
      if (song.palette.length < 3) bad(slug, 'palette needs at least 3 colours');
      song.palette.forEach((c) => { if (!/^#[0-9a-fA-F]{6}$/.test(c)) bad(slug, `palette colour "${c}" must look like #12abef`); });
    }
    if (Array.isArray(song.scenes)) {
      if (!song.scenes.length || song.scenes[0].at !== 0) bad(slug, 'the first scene must have "at": 0');
      let last = -1;
      song.scenes.forEach((s, i) => {
        const where = `scene #${i + 1} (at ${s.at})`;
        if (typeof s.at !== 'number') bad(slug, `${where}: "at" must be a number of seconds`);
        if (s.at <= last) bad(slug, `${where}: times must go up. It is not after the previous scene (${last})`);
        if (song.duration && s.at >= song.duration) bad(slug, `${where}: starts after the song ends`);
        if (!SCENES[s.scene]) bad(slug, `${where}: unknown scene "${s.scene}". Choose one of: ${Object.keys(SCENES).join(', ')}`);
        const next = song.scenes[i + 1];
        const morph = s.morph ?? 2.4;
        if (next && next.at - s.at < morph) console.log(`  ! [${slug}] ${where}: only ${(next.at - s.at).toFixed(1)}s long, shorter than its ${morph}s morph. Fine if intended.`);
        if (s.intensity !== undefined && (s.intensity < 0.5 || s.intensity > 2)) bad(slug, `${where}: intensity should be between 0.5 and 2`);
        last = s.at;
      });
    }
  }
  if (problems) { console.log(`\n${problems} problem(s) found. Fix them and run this again.`); process.exit(1); }
  console.log('\nAll good ✓');
})();
