// Render a song's music video to an MP4 file, frame by frame, for YouTube.
// The video is written to renders/ on YOUR computer only. It is never uploaded
// to the website (renders/ is in .gitignore and is outside public/).
//
// Usage:
//   node tools/render.js <slug> [options]
//
// Options:
//   --width 1920 --height 1080   video size (use 3840 2160 for 4K, 1080 1920 for vertical Shorts)
//   --fps 30                      frames per second (60 looks smoother, takes twice as long)
//   --start 0 --end 30            only render part of the song (seconds of SONG time), for quick tests
//   --lyrics                      burn the lyrics into the video
//   --no-title                    skip the 5 second title card at the start
//   --out renders/my-file.mp4     output file name
//
// Needs: Node 18+, ffmpeg on your PATH, and Playwright (npm install && npx playwright install chromium)
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { createServer } = require('./serve.js');

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}

async function main() {
  const slug = process.argv[2];
  if (!slug || slug.startsWith('--')) {
    console.log('Usage: node tools/render.js <slug> [--width 1920 --height 1080 --fps 30 --start 0 --end 30 --lyrics --no-title]');
    process.exit(1);
  }
  const songDir = path.join(__dirname, '..', 'public', 'songs', slug);
  if (!fs.existsSync(path.join(songDir, 'song.json'))) throw new Error(`No song found at ${songDir}`);
  const W = +arg('width', 1920), H = +arg('height', 1080), FPS = +arg('fps', 30);
  const withTitle = !arg('no-title', false);
  const lyrics = !!arg('lyrics', false);
  fs.mkdirSync(path.join(__dirname, '..', 'renders'), { recursive: true });
  const part = arg('start', null) !== null || arg('end', null) !== null;
  const out = arg('out', path.join('renders', `${slug}${part ? '-part' : ''}-${W}x${H}.mp4`));

  let chromium;
  try { ({ chromium } = require('playwright')); } catch {
    throw new Error('Playwright is not installed. Run: npm install && npx playwright install chromium');
  }

  const server = createServer();
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;

  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.error('Page error:', e.message));
  await page.goto(`http://localhost:${port}/?render=1&song=${encodeURIComponent(slug)}${lyrics ? '&lyrics=1' : ''}`);
  const info = await page.evaluate(() => window.XT.ready);
  const preroll = withTitle ? info.preroll : 0;
  const songStart = +arg('start', 0);
  const songEnd = Math.min(+arg('end', info.duration), info.duration);
  const vStart = part ? songStart + info.preroll : (withTitle ? 0 : info.preroll);
  const vEnd = songEnd + info.preroll;
  const frames = Math.ceil((vEnd - vStart) * FPS);

  // audio offset: the song starts after the title card
  const audioDelay = part ? 0 : preroll;
  const ff = spawn('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'image2pipe', '-framerate', String(FPS), '-i', '-',
    ...(part ? ['-ss', String(songStart)] : []), '-i', path.join(songDir, 'audio.mp3'),
    '-filter_complex', `[1:a]adelay=${Math.round(audioDelay * 1000)}:all=1,apad[a]`,
    '-map', '0:v', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', String(arg('crf', 18)), '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '320k', '-shortest', '-movflags', '+faststart',
    out,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const ffDone = new Promise((res, rej) => ff.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg exited ${c}`)))));

  console.log(`Rendering "${info.title}" ${W}x${H} @ ${FPS}fps: ${frames} frames -> ${out}`);
  const t0 = Date.now();
  for (let f = 0; f < frames; f++) {
    const vt = vStart + f / FPS;
    await page.evaluate((v) => window.XT.renderAt(v), vt);
    const png = await page.screenshot({ type: 'png' });
    if (!ff.stdin.write(png)) await new Promise((r) => ff.stdin.once('drain', r));
    if (f % (FPS * 5) === 0 || f === frames - 1) {
      const el = (Date.now() - t0) / 1000, eta = (el / (f + 1)) * (frames - f - 1);
      console.log(`  ${((f + 1) / frames * 100).toFixed(1)}%  frame ${f + 1}/${frames}  about ${Math.round(eta / 60)} min left`);
    }
  }
  ff.stdin.end();
  await ffDone;
  await browser.close();
  server.close();
  console.log(`Done: ${out}`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
