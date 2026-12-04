# TerrenceXtract

Living music videos made of light. Each song on the site is drawn live in the
browser by thousands of tiny glowing pixels that swirl from one picture to the
next in time with the music: an eye closing on "close your eyes", an ocean on
"flow like the waves", a heart on "little heart, big and strong".

- Pick a song, the screen fades to black, the title appears, and the music starts.
- The visuals swell smoothly with the loudness of the music and grow stronger in choruses.
- Scrub forwards and backwards: every frame is calculated from the song time.
- Press **Lyrics** (or `L`) to show the words, **F** for fullscreen, Space to pause,
  arrow keys to skip 5 seconds.

## Quick start

```bash
node tools/serve.js          # preview at http://localhost:8080
node tools/check-song.js     # check every song for mistakes
node tools/render.js <slug>  # make an MP4 for YouTube (stays on your computer)
```

## Adding songs

Follow **[docs/ADDING-A-SONG.md](docs/ADDING-A-SONG.md)**, step by step. It is
written so that anyone (or any AI model) can add a song without touching code.
Scenes are listed in [docs/SCENES.md](docs/SCENES.md); new ones are described in
[docs/NEW-SCENE.md](docs/NEW-SCENE.md).

## How it is built

| Path | What it is |
|---|---|
| `public/` | The whole website (plain HTML, CSS and JavaScript, no build step). Vercel serves this folder. |
| `public/js/engine.js` | The WebGL pixel engine: morphs, swirls, smooth loudness response, colour. |
| `public/js/scenes.js` | The shared library of pictures the pixels can form. |
| `public/js/app.js` | Song picker, title card, player controls, render mode. |
| `public/css/style.css` | Layout, title card and transitions (CSS animations). |
| `public/songs/<slug>/` | One folder per song: `song.json` (the scene timeline), `audio.mp3`, `analysis.json` (beats and loudness), `lyrics.lrc`, and optionally `lyrics.txt` (the real lyrics that `lyrics.lrc` was timed from). |
| `tools/` | Analysis, lyric timing (`align.py` for known lyrics, `transcribe.py` without), checking, still pictures (`snapshot.js`), preview server and video renderer. |
| `api/`, `middleware.js` | Vercel Functions that read Uplink (search and sharing settings, robots.txt, sitemap). See [docs/UPLINK.md](docs/UPLINK.md). |
| `renders/` | Rendered videos. Ignored by git, never published. |

The site is deployed by Vercel from the `main` branch.
