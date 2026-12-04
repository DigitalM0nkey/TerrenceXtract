# How to add a new song

Follow these steps in order. Do not skip the checks. You do **not** need to edit
any JavaScript or CSS to add a song. You only add files inside
`public/songs/<slug>/` and one line in `public/songs/index.json`.

The worked examples are the two songs already on the site. Open their
`song.json` files and copy the style of the one closest to your song:

- `public/songs/breathe-like-the-breeze/`: calm, slow, nature pictures.
- `public/songs/i-didnt-fart/`: funny, fast, cartoon pictures (faces, a dog,
  a chair, gas clouds), lots of short scenes.

---

## Step 0. What you need

- The song as an MP3 file.
- The song title.
- The real lyrics, if you have them (strongly recommended: they give the
  correct words, and Step 3 uses them to get the times).

Tools (install once):

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r tools/requirements.txt          # beat analysis
pip install -r tools/requirements-lyrics.txt   # only if you need to make lyrics.lrc
npm install && npx playwright install chromium # only needed for pictures and videos
```

If Playwright and Chromium are already installed on the machine (for example
in a cloud session), skip `npx playwright install`; installing a second copy
can break it.

The first lyrics run downloads two models (from huggingface.co and
dl.fbaipublicfiles.com). If the network blocks those sites, Step 3 fails with a
connection error: ask the person to allow them.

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

Pick **one** of these three ways:

**A. You have a `.lrc` file with times.** Copy it to
`public/songs/<slug>/lyrics.lrc`. Go to Step 4.

**B. You have the real lyrics as text (best).** Save them as
`public/songs/<slug>/lyrics.txt`, exactly as the person wrote them: one sung line
per line. Keep section labels like `[Chorus]` on their own line (they are skipped,
but they help you later). Then run:

```bash
python tools/align.py public/songs/<slug>/audio.mp3 public/songs/<slug>/lyrics.txt
```

It takes about 5 minutes. It listens to the singing, finds where each of your
lines is sung, and writes `lyrics.lrc` with **your** words and the heard times.
It prints every line like this:

```
          [Chorus]
  ok [00:23.66] I didn't fart, no way, no how,
  ~  [00:26.10] Don't look at me, don't blame me now!
```

`ok` means the time was heard. `~` means few words were heard and the time is
a guess between its neighbours: check those lines when you watch in Step 8, and
fix the time in `lyrics.lrc` by hand if needed. Running it again is instant (the
heard words are saved in `.words.json`, which is not committed).

**C. You have only the song.** Run:

```bash
python tools/transcribe.py public/songs/<slug>/audio.mp3
```

It writes `lyrics.lrc`, one line per sung phrase, like:

```
[00:10.80]Close your eyes
[00:13.65]Feel the air
```

A few wrong words are fine. If the real lyrics turn up later, use way B instead.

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
   | Funny, cartoon, kids (I Didn't Fart) | `#14061f #4a1d78 #e0338f #ff8a2b #ffd93d #8cf25a #f6fff0` |

   Where a colour lands: a scene's `c` value 0..1 picks a spot along the
   palette. With 7 colours, 0 is the 1st, 0.17 the 2nd, 0.33 the 3rd, 0.5 the
   4th, 0.67 the 5th, 0.83 the 6th and 1 the 7th. The cartoon scenes use 0.33
   for outlines of furniture, 0.5 to 0.66 for skin and fur, and 0.83 for gas, so
   in a funny song put a green near the 6th spot for green gas.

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
   `mandala`, "stars"/"dream"/"universe" → `galaxy`, "ground"/"earth"/"yard" → `grass`.
   Cartoon words: "smell"/"fart"/"air goes bad"/"toot" → `gas`, "face"/"nose"/
   "look"/"laugh"/"shake my head"/"innocent" → `face` (pick its `eyes`, `mouth`,
   `shake`, `nose`, `halo`, `hands`), "point"/"blame"/"fingers" → `point`,
   "dog" → `dog`, "chair" → `chair`, "couch"/"sofa" → `couch`, "shoe"/"feet" → `shoe`,
   "wind"/"blew" → `breeze`.
3. If nothing fits, use `mandala`, `breeze` or `galaxy` for calm songs, or `face`
   or `gas` for funny ones. Use `text` for a short shouted phrase or something
   hard to draw, like counting `["1","2","3"]` or `"NOT ME!"`. Keep each word
   under about 12 letters; use `words` to show a long phrase in pieces.
4. **Timing:** set `at` to the lyric time **minus 0.6 seconds**, so the pixels
   are already forming when the word is sung. Example: lyric at `[00:41.15]` →
   `"at": 40.5`.
5. **Change every 5 to 12 seconds** in a slow song. In a fast song where
   lines come every 2 to 3 seconds, change on every line or two, but give each
   scene at least 2.5 seconds and use `"morph": 1.2` to `1.5` so the pixels
   arrive in time. If two lines are about the same picture, keep one scene for both.
6. **Choruses:** the chorus repeats, so repeat the same scenes each time, with
   `"intensity": 1.4` to `1.6`. Make later choruses a little stronger than the
   first (1.4, then 1.5, then 1.6).
7. **Instrumental breaks** (no lyrics for 8+ seconds): keep the current scene or
   use `galaxy`/`mandala`/`dust` with `"morph": 3.5` for a slow, dreamy change.
8. **Ending:** around 8 to 10 seconds before the end, use `galaxy` (or `dust`)
   with `"morph": 3.5`. The engine fades everything to black over the last 5 seconds.
9. Add a `"note"` with the lyric to every scene so humans can follow along.
10. Times must always go **up**. No two scenes at the same time.

Shouted ad-libs in brackets like `(Pfft!)` are sounds, not sung words: give them
the scene that fits (a `gas` puff) at the time `align.py` printed for them, and
check by ear in Step 8 because they are often marked `~`.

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

## Step 8. Look at it, then watch it

First take a still picture of every scene (no sound needed, takes a minute):

```bash
node tools/snapshot.js <slug> --scenes
```

It saves `renders/snapshots/<slug>-<time>.png` and prints which scene each one
is. Open the pictures and check that each one shows what the lyric is about,
that nothing is cut off at the edges, and that text is readable. You can also
give exact times: `node tools/snapshot.js <slug> 41 42.5`.

Then watch it with sound:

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

Do not commit `renders/` or `.words.json` (git already ignores them). Commit and
push to the `main` branch on GitHub. Vercel publishes the site
automatically within a minute.

```bash
git add public/songs public/songs/index.json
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
