# How to add a new song

Follow these steps in order. Do not skip the checks. You do **not** need to edit
any JavaScript or CSS to add a song. You only add files inside
`public/songs/<slug>/` and one line in `public/songs/index.json`.

The worked example in this guide is the first song,
`public/songs/breathe-like-the-breeze/`. Open its `song.json` and copy its style.

---

## Step 0. What you need

- The song as an MP3 file.
- The song title.
- Optional: the real lyrics (helps you choose scenes).

Tools (install once):

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r tools/requirements.txt          # beat analysis
pip install -r tools/requirements-lyrics.txt   # only if you need to make lyrics.lrc
npm install && npx playwright install chromium # only needed to render videos
```

`ffmpeg` must be installed for transcription and video rendering.

## Step 1. Choose the slug and make the folder

The slug is the title in lowercase with dashes. Only letters, numbers and dashes.

| Title | Slug |
|---|---|
| Breathe Like the Breeze | `breathe-like-the-breeze` |
| Rise & Shine! | `rise-and-shine` |

```bash
mkdir -p public/songs/<slug>
cp "/path/to/the song.mp3" public/songs/<slug>/audio.mp3
```

The audio file must be named exactly `audio.mp3`.

## Step 2. Analyse the beat and loudness

```bash
python tools/analyze.py public/songs/<slug>/audio.mp3
```

This writes `analysis.json` (do not edit it) and prints a **loudness map**.
Write down:

- The **duration** it prints (for example `199.24`).
- Where the song gets loud. Long bars that start suddenly are usually the
  chorus. Short bars are verses, intros and breaks.

## Step 3. Get the timed lyrics (`lyrics.lrc`)

If you already have a `.lrc` file with times, copy it to
`public/songs/<slug>/lyrics.lrc`. Otherwise run:

```bash
python tools/transcribe.py public/songs/<slug>/audio.mp3
```

It writes `lyrics.lrc`, one line per sung phrase, like:

```
[00:10.80]Close your eyes
[00:13.65]Feel the air
```

A few wrong words are fine. If the real lyrics are known, you may fix the words
by hand, but never change the `[mm:ss.xx]` times.

## Step 4. Write `song.json`

Create `public/songs/<slug>/song.json`. Start from this template:

```json
{
  "title": "Song Title Here",
  "artist": "TerrenceXtract",
  "slug": "song-title-here",
  "audio": "audio.mp3",
  "duration": 199.24,
  "tagline": "Three or four words",
  "palette": ["#06223a", "#0f5f86", "#23a7b8", "#6fe3cf", "#c9f7ec", "#d9c7ff", "#ffc9b0"],
  "background": "#010409",
  "particles": 18000,
  "scenes": [
    { "at": 0, "scene": "dust", "note": "intro" }
  ]
}
```

Fill it in like this:

1. `title`, `slug`, `duration`: from steps 1 and 2.
2. `tagline`: a short phrase shown on the song card, often a lyric.
3. `palette`: 5 to 7 colours as `#rrggbb`, **ordered from darkest to
   brightest**. Scenes use the dark end for backgrounds and ground, the middle for
   most shapes, and the bright end for highlights, hearts, moons and flower
   centres. Pick colours that match the mood:

   | Mood | Example palette |
   |---|---|
   | Calm, airy, ocean (Breathe Like the Breeze) | `#06223a #0f5f86 #23a7b8 #6fe3cf #c9f7ec #d9c7ff #ffc9b0` |
   | Warm, happy, sunny | `#2a0f05 #8a2d0b #e0661b #ffb347 #ffe08a #fff6d6` |
   | Romantic, love song | `#1d0418 #6b0f4a #c2266e #ff6fa3 #ffc2d6 #fff0f5` |
   | Dark, intense, electronic | `#07001a #2b0a6b #6a1bff #00d4ff #8affef #ffffff` |
   | Dreamy, night, sleepy | `#050816 #1b1f5e #4b3fa8 #8f7bea #c7bfff #fff4d6` |
   | Nature, forest, growing | `#03140a #0b4d2a #1f8f4e #7ed957 #d8f5a2 #fffbe0` |

4. `background`: nearly black. Use a very dark version of the first palette colour,
   or keep `#010409`.
5. `particles`: keep `18000`.
6. `scenes`: see Step 5.

## Step 5. Choose the scenes (the fun part)

Open `docs/SCENES.md` to see every scene, what it looks like, and its options.

Go through `lyrics.lrc` line by line and make a scene list:

1. **First scene:** always `{ "at": 0, "scene": "dust" }`. The pixels fade in
   from black during the first 3 seconds.
2. For each lyric line (or pair of lines that share one idea), pick the scene
   whose description best matches the words. Match the **picture** in the
   words: "sea" → `waves`, "sky"/"clouds" → `clouds`, "love"/"heart" → `heart`,
   "world" → `globe`, "night"/"stillness"/"moon" → `moon`, "grow"/"flower" →
   `flower`, "breathe" → `breath` or `breeze`, "eyes" → `eye`, "harmony"/"calm" →
   `mandala`, "stars"/"dream"/"universe" → `galaxy`, "ground"/"earth" → `grass`.
3. If nothing fits, use `mandala`, `breeze` or `galaxy`. Use `text` only for a
   short word or number that is hard to draw, like counting `["1","2","3"]`.
4. **Timing:** set `at` to the lyric time **minus 0.6 seconds**, so the pixels
   are already forming when the word is sung. Example: lyric at `[00:41.15]` →
   `"at": 40.5`.
5. **Change every 5 to 12 seconds.** Do not change faster than every 3 seconds.
   If two lines are about the same picture, keep one scene for both.
6. **Choruses:** the chorus repeats, so repeat the same scenes each time, with
   `"intensity": 1.4` to `1.6`. Make later choruses a little stronger than the
   first (1.4, then 1.5, then 1.6).
7. **Instrumental breaks** (no lyrics for 8+ seconds): keep the current scene or
   use `galaxy`/`mandala`/`dust` with `"morph": 3.5` for a slow, dreamy change.
8. **Ending:** around 8 to 10 seconds before the end, use `galaxy` (or `dust`)
   with `"morph": 3.5`. The engine fades everything to black over the last 5 seconds.
9. Add a `"note"` with the lyric to every scene so humans can follow along.
10. Times must always go **up**. No two scenes at the same time.

Example (from Breathe Like the Breeze):

```json
{ "at": 9.4,  "scene": "eye",    "closeAt": 1.8, "closeTime": 1.6, "note": "Close your eyes" },
{ "at": 13.1, "scene": "breeze", "note": "Feel the air / Gentle whispers everywhere" },
{ "at": 34.6, "scene": "breeze", "intensity": 1.5, "note": "CHORUS 1: Breathe like the breeze" },
{ "at": 40.5, "scene": "waves",  "intensity": 1.4, "note": "Flow like the waves upon the sea" }
```

## Step 6. Add the song to the site list

Edit `public/songs/index.json` and add the slug. The order here is the order on
the home page (newest song first is a good habit):

```json
{
  "songs": [
    "new-song-slug",
    "breathe-like-the-breeze"
  ]
}
```

## Step 7. Check for mistakes

```bash
node tools/check-song.js <slug>
```

It must end with `All good ✓`. If it prints `✗` lines, fix each one and run it
again. Lines starting with `!` are warnings and are fine if you meant them.

## Step 8. Watch it

```bash
node tools/serve.js
```

Open http://localhost:8080, click the song, and watch the whole thing with sound.
Use the progress bar to jump around. Look for:

- A scene that starts too late or too early compared with the words. Move its `at`.
- A scene that does not fit the words. Swap the scene name.
- A part that feels too calm or too busy. Change `intensity`.

Reload the page after each change to song.json.

## Step 9. Publish

Commit and push to the `main` branch on GitHub. Vercel publishes the site
automatically within a minute.

```bash
git add public/songs
git commit -m "Add song: <Title>"
git push
```

## Step 10. Make the YouTube video (private, on your computer)

```bash
node tools/render.js <slug>
```

This writes `renders/<slug>-1920x1080.mp4`: a 5 second title card, then the
whole video with the song. The file stays on your computer; the `renders/`
folder is never uploaded to GitHub or the website.

Useful options:

| Command | Result |
|---|---|
| `node tools/render.js <slug> --start 30 --end 45 --width 1280 --height 720` | Quick 15 second test clip |
| `node tools/render.js <slug> --width 3840 --height 2160` | 4K |
| `node tools/render.js <slug> --fps 60` | Smoother motion (twice as slow to render) |
| `node tools/render.js <slug> --width 1080 --height 1920` | Vertical, for Shorts/Reels |
| `node tools/render.js <slug> --lyrics` | Lyrics burned in |
| `node tools/render.js <slug> --crf 14` | Higher quality, much bigger file (default 18; lower = better) |

A full 1080p render takes roughly 30 to 60 minutes.

---

## Rules (please follow)

- Do not edit `public/js/engine.js` or `public/js/app.js` to add a song.
- Only use scene names listed in `docs/SCENES.md`.
- Never use random numbers or the clock inside a scene; scrubbing and video
  rendering depend on every frame being the same each time.
- Want a new kind of picture? See `docs/NEW-SCENE.md`.
