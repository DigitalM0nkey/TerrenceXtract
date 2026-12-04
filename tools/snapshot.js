// Save still pictures of a song's video at chosen moments, so you can check the
// scenes without watching (handy for checking a new scene or song.json quickly).
//
// Usage:
//   node tools/snapshot.js <slug> 12 40.5 61        (song times in seconds)
//   node tools/snapshot.js <slug> --scenes          (one picture per scene, once its swirl has settled)
//
// Writes renders/snapshots/<slug>-<time>.png (renders/ is never committed).
// Needs Playwright, like tools/render.js.
const fs = require('fs');
const path = require('path');
const { createServer } = require('./serve.js');

(async () => {
  const [slug, ...rest] = process.argv.slice(2);
  if (!slug) { console.log('Usage: node tools/snapshot.js <slug> <seconds...> | --scenes'); process.exit(1); }
  const song = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'songs', slug, 'song.json'), 'utf8'));
  let times = rest.filter((a) => !a.startsWith('--')).map(Number);
  if (rest.includes('--scenes')) times = song.scenes.map((s, i) => {
    const next = song.scenes[i + 1] ? song.scenes[i + 1].at : song.duration;
    return +(s.at + Math.min(2.5, (next - s.at) * 0.85)).toFixed(2); // after the swirl, before the next scene
  }).filter((t) => t < song.duration);
  if (!times.length) { console.log('Give some times in seconds, or --scenes'); process.exit(1); }
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { throw new Error('Playwright is not installed. Run: npm install && npx playwright install chromium'); }
  const out = path.join(__dirname, '..', 'renders', 'snapshots');
  fs.mkdirSync(out, { recursive: true });
  const server = createServer();
  await new Promise((r) => server.listen(0, r));
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.error('Page error:', e.message));
  await page.goto(`http://localhost:${server.address().port}/?render=1&song=${encodeURIComponent(slug)}`);
  const info = await page.evaluate(() => window.XT.ready);
  for (const t of times) {
    await page.evaluate((v) => window.XT.renderAt(v), t + info.preroll);
    const file = path.join(out, `${slug}-${t}.png`);
    await page.screenshot({ path: file });
    const sc = [...song.scenes].reverse().find((s) => s.at <= t);
    console.log(`${file}   ${sc ? sc.scene : ''}${sc && sc.note ? '  (' + sc.note + ')' : ''}`);
  }
  await browser.close();
  server.close();
})().catch((e) => { console.error(e.message || e); process.exit(1); });
