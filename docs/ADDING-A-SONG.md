# How to add a new song

Follow these steps in order. Do not skip the checks. You do **not** need to edit
any JavaScript or CSS to add a song (the one exception: a new scene, see Step 5).
You only add files inside
`public/songs/<slug>/` and one line in `public/songs/index.json`.

The worked examples are the songs already on the site. Open their
`song.json` files and copy the style of the one closest to your song:

- `public/songs/breathe-like-the-breeze/`: calm, slow, nature pictures.
- `public/songs/work-hard-breathe-easy/`: lively island brass band song with a
  chanted hook that returns between lines (a recurring `horn` scene).
- `public/songs/sun-on-repeat/`: sunny, upbeat, beach pictures (sun, palms,
  footprints, radio, dancers), a repeated chorus and an energetic instrumental drop.
- `public/songs/i-didnt-fart/`: funny, fast, cartoon pictures (faces, a dog,
  a chair, gas clouds), lots of short scenes.
- `public/songs/back-to-the-coconut-lounge/`: warm world-travel song, one
  city landmark per line (`skyline`), two cities per line side by side, and
  every chorus ending at home in the `lounge`.
- `public/songs/coconut-lounge/`: mellow lounge song with a neon sign that
  opens every chorus, drinks (a sun melting into a cocktail, clinking glasses),
  and the `lounge` scene for "tide rolls in" and the instrumental breaks.
- `public/songs/coconova/`: bright, jingle-like song about a drink (coconut,
  glass with a sip, splash, floating ring), a shouted hook spelled out with
  `text`, and a dreamy bridge by the water.
- `public/songs/cosmic-salt-spice-it-up/`: playful jingle for a seasoning, in
  deep space (spice shaker whose grains turn into stars, fries, chili with
  flames, chef's hat, a "ZING!" burst, licking tongue, the meal launching to
  the stars), with shouted words in a `zing` burst.
- `public/songs/safe-at-home/`: gentle children's song with two named
  characters (a koala and a little princess), a bus, a cosy house and a
  "no, no, no" chorus. Soft pastel palette, slow morphs, nothing scary.
- `public/songs/its-the-journey/`: warm, heartfelt companion to Wrong Way
  Right Time (same `collection`), reusing its outback scenes with a warmer
  palette: boots in the dust (`dustboots`), a dancing gum tree, a campfire,
  a camp chair and billy, a little town sign, two friends holding hands into
  the sunrise. Its final chorus sings the first line twice (see Step 3, point 2).
- `public/songs/wrong-way-right-time/`: rowdy Aussie pub singalong about a
  road trip gone wrong, in an outback ochre/eucalyptus/amber palette (car on
  a dirt road, upside-down map, servo, pies, mates singing, clinking beers,
  a spinning GPS), with a fast call-and-response breakdown shown as `text`.

- `public/songs/being-bonus-is-freaking-awesome/`: high-energy pop-rap party
  anthem in gold, magenta and electric blue: fireworks, a cherry on top, a
  trophy, a crown, a "BONUS ROUND" game screen, a replay loop, a quiet whispered
  bridge that builds, and a huge shouted drop spelled out with `burst`.
- `public/songs/six-seven-swagger/`: fast pop-rap with a chanted number hook
  ("Six, seven! HEY!", the `chant` scene), a rating `meter` that comes back
  in every chorus, and rap verses with one picture per line (sneakers, a jump
  shot, a snack, star ratings).
- `public/songs/its-not-what-you-do-its-how-you-do-it/`: playful acoustic song
  where every line pair is "the boring way / the joyful way" to do a chore: the
  same scene twice, first `"joy": false` then `"joy": true` (dishes, walk,
  pancakes, lawn, raincoat, grocery, laundry), and a whistling `notes` intro.
- `public/songs/adapt-and-move-on/`: anthemic pop song about setbacks and
  bouncing back. A glowing stick figure in several scenes (dancing in a
  `storm`, `surf`, `bounce`, climbing `stairs`), story scenes for each verse
  line (`puzzle`, `map`, `door`, `blueprint`), a shouted hook spelled with
  `text`, and a city of towers (`empire`) for the big finish. Colours move from
  stormy grey-blue (low `c`) to teal, orange and gold.
- `public/songs/change-is-constant/`: musical-theatre comedy with three
  characters and a narrator, on a storybook stage (red velvet curtains that
  open and close, candle footlights, a tavern set), with a pigeon stealing
  bread, paper boats, a wobbly armchair with a "MY CHAIR?!" shout, a door
  crashing open, a map being redrawn and raised glasses for the chorus.
- `public/songs/risk-it-for-the-biscuit/`: Bavarian oompah beer-hall singalong
  with a story (a fellow in his chair, Gretel climbing a ladder to a biscuit
  jar), a giant golden `biscuit` that returns on every "risk it for the
  biscuit", and tuba and accordion scenes for the instrumental bridge.
- `public/songs/coconova-calypso/`: calypso version with a velvet night palette,
  steel drums, a sailboat sailing away, and night scenes for the breakdown.
- `public/songs/to-be-sure-to-be-sure/`: Irish pub oompah singalong made of
  limericks (short lines 1 to 2 seconds apart). Each limerick is one or two
  scenes that tell a little story inside the scene (Sean trips over a stool and
  spills his pint, a lad hesitates at a cliff edge and then leaps), and the
  shouted "To be sure, to be sure!" always comes back as the same `shamrock`
  scene with `text`.
- `public/songs/the-only-constant-is-change/`: reflective folk-pop song about
  change, earthy greens and river blues, lots of morphing (`reshape` turns one
  shape into the next), and a final chorus that warms into fire orange with
  `"warm"`.
- `public/songs/trust-your-gut/`: emotional, building song about an inner
  voice. Simple glowing figures (crossroads, leap, people, path home), a glowing
  chest, a compass and a lantern, with a palette that runs from deep blue to
  gold and a `warm` option that climbs from verse to final chorus.
- `public/songs/still-in-the-coconut-lounge/`: tropical EDM / dance track with a
  build and a drop. A beach rave at night in electric blue, magenta and gold:
  a golden street with palm shadows (`goldstreet`), a phone going silent
  (`silentphone`), a striped neon sun over a glowing grid for every chorus
  (`neonsunset`), glow sticks on the shore, a moonlit dance, and a big neon
  `rave` scene with the words COCONUT LOUNGE for the drop. It ends on a sunrise.
- `public/songs/fake-it-till-you-make-it/`: comedic duet, office comedy meets
  stage show (navy, hot pink and spotlight gold). A cartoon showman in a suit
  struts, spins, trips and poses on a stage (`strut`), with a blank clipboard,
  speech bubbles, a rebooting brain, a cheering crowd shouting back, steps 1-2-3,
  jazz hands and a trophy. Spoken intro and outro, crowd call-and-response.
- `public/songs/oom-pa-pa-the-bright-side-way/`: upbeat oompah brass band
  parade in gold, cherry red and sky blue: one picture per line (boots, a seed
  sprouting, a parade, a hill climb, a hat tip, a handshake, a door swinging
  open, clouds painted bright, a toast, a sunset turning to dawn), the `horn`
  on every "Oom pa pa!", and a `bandstand` tuba and clarinet for the dance break.
- `public/songs/meet-me-at-the-coconut-lounge/`: lively calypso with call and
  response, a story from a morning office rush (`office` with a boss, a paper
  pile and a ringing phone) to a moonlit night at the lounge (`bamboobar`,
  `mangotree`, `troubles`). Each chorus starts and ends at the `lounge`.
- `public/songs/escape-to-the-coconut-lounge/`: a story that changes place
  halfway: hectic neon city pictures first (`traffic`, an `alarmclock`, a
  buzzing `phone`), then the lounge at night (`bamboo` with lanterns, `velvet`
  stars, a `tide` pulling out to an island). Every chorus starts and ends at the
  `lounge` (`"sun": false` for "tonight") and melts the clock for "no clocks".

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
in a cloud session), skip `npm install` **and** `npx playwright install`.
`npm install` puts a newer Playwright in `node_modules/` that cannot find the
installed browser, and every picture or video then fails with
`Executable doesn't exist`. If that happens, run
`rm -rf node_modules package-lock.json` and try again.

The first lyrics run downloads two models (from huggingface.co and
dl.fbaipublicfiles.com). If the network blocks those sites, Step 3 fails with a
connection error: ask the person to allow them. If it fails with
`We had to rate limit your IP`, Hugging Face is busy (often because other
sessions are downloading at the same time): wait a minute or two and run the
same command again; it is safe to repeat.

If Step 3 fails with `429 Too Many Requests` from huggingface.co, the site is
limiting downloads for a moment (often because another session on the same
network is downloading too). Wait about 2 minutes and run the same command
again; do not change anything else. If it still fails after three tries,
download the model files directly (these links use a different limit) and point
`align.py` at the folder:

```bash
mkdir -p models/fw-medium
for f in config.json model.bin tokenizer.json vocabulary.txt; do
  curl -L -o models/fw-medium/$f https://huggingface.co/Systran/faster-whisper-medium/resolve/main/$f
done
python tools/align.py public/songs/<slug>/audio.mp3 public/songs/<slug>/lyrics.txt --model models/fw-medium
```

Never commit the `models/` folder (it is 1.5 GB; git ignores it).

`ffmpeg` must be installed for transcription and video rendering.

**Every new terminal:** run `. .venv/bin/activate` again before any `python`
command below, or Python will say a module (numpy, librosa, faster_whisper) is
missing.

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
but they help you later). Production notes in brackets, such as
`[Tropical House Beat]`, `[Drop]`, `[Instrumental]` or `[Fade with Ocean FX]`,
are skipped too: keep them, because they tell you where the music has no words
(you need that in Step 5).

**Section names without brackets.** People often write `Verse 1`, `Pre-Chorus`
or `Bridge (world rhythm builds, layered vocals)` on a line of their own with no
brackets. Put square brackets around every such line (`[Verse 1]`,
`[Bridge (world rhythm builds, layered vocals)]`), or `align.py` treats it as a
sung line and looks for it in the audio.

**Labels and emoji inside lines.** Speaker labels such as `Leader:` or
`Crowd:` at the start of a line are not sung: delete the label and keep the
words (`Leader: Did we get there?` becomes `Did we get there?`). Delete emoji
too (`Wrong way… right time 🍻` becomes `Wrong way… right time`).


**Notes on a line of their own.** A line that is only a note in round
brackets, such as `(quiet, close mic)` or `(quiet)`, is not sung: put square
brackets around it too (`[(quiet, close mic)]`). Delete lines that are only an
emoji or a music sign such as `🎶`.
**Musical-theatre lyrics with character names.** Lyrics for a song with
characters often look like `Planner: But what if I fall?!`, or put a name on a
line of its own (`Narrator (spoken):`, `Both:`, `Ensemble (laughing):`), and
have stage directions like `(wink)` and emoji lines like `🎶`. None of these
are sung. Put names on their own line in brackets (`[Narrator, spoken]`),
delete a name in front of a sung line (`Planner: But what if I fall?!` becomes
`But what if I fall?!`), delete `(wink)`-style directions inside a line, and
delete lines that are only emoji.

**Voice labels and stage directions in round brackets.** Duets and call-and-response
songs often look like `(Male) Who here's winging it?` / `(Crowd) WE ARE!`, with
notes like `(Spoken, playful)`, `(Whispered)` or `(Pause)` on their own line.
`align.py` only skips **square** brackets, so a round-bracket label would be
looked for in the audio as the sung word "male". Put each label or note on its
own line in square brackets (`[(Male)]`, `[(Whispered)]`) and keep the sung words
on the next line. A response the crowd sings, like `(No!)` or `(It was blank but
I nodded...)`, *is* sung: drop the round brackets and keep it as a normal line.
Also delete emoji (😏 🎉) and `---` divider lines.

**Production tags without brackets.** Some songs come with tags like
`voice:male_rap`, `voice:female_hook` or `instrumental:pop_rap_bounce` on
lines of their own. They are not sung: bracket them too (`[voice:male_rap]`).
`voice:` tags are still useful, because they tell you which parts are rap and
which are the hook, so you can give the two different kinds of scenes.

**Spoken lines.** Lines that may or may not be in the recording (a spoken
outro, a tagline) go in too, under a label like `[Spoken outro]`. If
`align.py` marks them `ok` and the heard words show them, they are in the song
and get scenes. If they are marked `~` and nothing like them was heard, delete
them from `lyrics.lrc`.

Then run:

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

**Check the printout against the heard words.** Before the `ok`/`~` list,
`align.py` prints what it heard, phrase by phrase, with times:

```
    [ 58.63] Ready you laughing with the open air
    [ 95.45] Awesome Malone
    [ 96.69] Got the sun on repeat, we play that feeling
```

Compare the two lists and fix these problems by hand in `lyrics.lrc`:

1. **A line starts late.** When the first words of a line were misheard
   ("Ready you" for "Radio"), the line gets the time of the first word that
   matched, which is too late. Use the heard time of the misheard word instead
   (here `[00:58.63]`, not `[00:59.25]`).
   Made-up chant words are misheard the most: "Oom pa pa" came out as
   "Un papa", "Ooh, Papa" and even "boom!". Check the first line of every
   chorus that starts with a chant, and use the heard time of the misheard
   chant word.
   The same happens when one word is heard as two ("Inbox" heard as "In box"):
   the line starts at the first of the two heard words.
2. **A section is sung more times than the lyrics say.** Very common for
   choruses. If the heard words show a chorus twice in a row but the lyrics
   have it once, the aligner splits the lines between the two copies. Add the
   repeat to `lyrics.txt` as its own section (for example
   `[Chorus again: sung twice in the audio]`), run `align.py` again, then check
   the times with point 1. The scene list in Step 5 must cover the repeat too.
3. **Words heard in the silence at the end** (ad-libs repeating the hook
   after the last written line, like "Wrong way, right time!" sung once more)
   can be real: if the heard words show them before the music stops, give
   them a scene. Other **words heard in the silence at the end** ("Thanks for watching!") are
   made up by the listening model. Ignore them.
   This happens even on `ok` lines, often at a soft outro: "It don't

3. **Words heard in the silence at the end** ("Thanks for watching!") are
   made up by the listening model. Ignore them. The same happens in long
   "oh, oh" ad-lib sections: the model may print words nobody sings (even rude
   ones). Ignore those too; only the lines in `lyrics.txt` end up on screen.
   Misheard words happen even on `ok` lines, often at a soft outro: "It don't
   shout" was heard as "You don't shout" at 260.85, but the line got 261.33.
4. **A `~` line was not heard at all.** Short shouted hooks ("Coco—CO—NOVA!")
   are often missed. The line is sung in the gap between the heard words
   before and after it: use the `end` time of the last heard word before the
   gap (see the command below). Example: `know` ends at 35.41 and the next
   heard word is `Taste` at 37.71, so the shout starts at about `[00:35.41]`.
   (`align.py` turns numbers the listener writes as digits, like "6, 7" or
   "11", back into words, so a sung number in the lyrics still matches.)
5. **The same line can be sung faster in a later chorus.** Check every copy of
   a chorus line on its own; do not copy the gaps from the first chorus.
6. **Sung words that are not in the lyrics** (an intro ad-lib like "I love...
   Coconova" before the first verse) are fine to leave out of `lyrics.lrc`, but
   give them a matching scene in Step 5. This is very common at the very end too:
   a song can keep going for 10 to 15 seconds of ad-libs after the last written
   line (shouts, often heard garbled). Give that tail its own scenes up to the ending.
   The same goes for **extra lines at the end of a chorus**: a hook line
   sung two or three more times with "Oh, oh, oh" between them. Add them to
   `lyrics.txt` as a section like `[Chorus tag: sung in the audio]` so they
   get times and scenes.
7. **A whole section can go unheard.** If a run of lines is marked `~` and
   the heard words show a long gap (for example 15 seconds with nothing but
   "You"), Whisper skipped that part. Listen to just that part again: cut it
   out, separate the vocals and transcribe it with the expected words as a hint.
   The times printed are song times; copy them into `lyrics.lrc`. Only trust
   words that land in the gap in the right order; the hint can make Whisper
   "hear" words that are not there.

   ```bash
   ffmpeg -y -ss 137 -t 20 -i public/songs/<slug>/audio.mp3 /tmp/part.wav
   demucs --two-stems=vocals -n htdemucs -d cpu -o /tmp/sep /tmp/part.wav
   ffmpeg -y -i /tmp/sep/htdemucs/part/vocals.wav -ar 16000 -ac 1 /tmp/v16.wav
   python -c "
   import soundfile as sf; from faster_whisper import WhisperModel
   a, _ = sf.read('/tmp/v16.wav', dtype='float32')
   segs, _ = WhisperModel('medium', device='cpu', compute_type='int8').transcribe(
       a, language='en', word_timestamps=True, initial_prompt='PUT THE MISSING LYRIC LINES HERE')
   [print(round(w.start + 137, 2), w.word) for s in segs for w in s.words]"
   ```

   Change `137` (both places) to the start of the gap.
8. **A chant that is not in the lyrics** (a bridge of "whoa-oh" before the
   written bridge lines) needs no line in `lyrics.lrc`, but give it scenes.
   Put the written line (here `(Whoa-oh) Bend, don't break!`) at the time
   its real words are sung, not at the start of the chant.
9. **A shouted last line heard as other words.** A big ensemble shout at
   the very end ("CHANGE IS CONSTANT!") can be heard as nonsense ("Belgium's
   at your side") and get marked `~` with a guessed time. If the heard words
   at the end of the song do not match any lyric, they are the shout: use
   their time. The same goes for a first line heard wrongly ("Tad around!"
   for "Gather 'round!"): use the time of the misheard words.
   Short shouts repeated in an outro ("Risk it! / For the biscuit!" twice,
   heard as "brisket for the bisket" and "R.I.S.T.") can be pushed many
   seconds late **even when marked `ok`**: give each shout the start of the
   heard word that sounds like it.
10. **An `ok` line can still be early.** When a song's hook is also sung just
   before a section (a breakdown chanting "Coco Nova" right before the final
   chorus "Coconova, take me over"), the aligner may match the chorus line to
   the chant. Check that the first line of every section comes after the last
   heard word of the section before it, and that the gap to the next line is
   normal (2 to 5 seconds). If not, use the next heard copy of its first word.
11. **The first line can be far too early.** A stray word heard in the intro
   (a lone `you` at 1.93 s over the snaps and whistling) can be matched to the
   first lyric line even though the line itself is heard much later. If the
   heard phrases show the first line starting at, say, `[ 10.39] you can wash a
   dish...`, use that time. Check the first line of the song against the heard
   phrases every time.
12. **Spoken lines with a pause or a laugh.** A spoken outro like `(Pause)
   …ehhh, kinda` is often heard as "I... ha ha ha... yeah, kind of". The
   aligner times the line from "kind", which is after the laugh. Use the
   heard time of the first sound of the line (here the "I..." before the
   laugh) so the picture arrives with the pause, not after it.

To see the heard words with their exact times, run:

```bash
python -c "import json; [print(w['start'], w['end'], w['w']) for w in json.load(open('public/songs/<slug>/.words.json'))]"
```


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
  "mood": "Island",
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
   `mood`: one word that becomes a filter button on the home page. Use one
   of these if it fits: `Chill`, `Feel-good`, `Island`, `Party`, `Funny`,
   `Kids`, `Oompah`. Only invent a new mood if none fit (it becomes a new
   filter button). For a song that fits two, use a list:
   `"mood": ["Island", "Party"]` (the first one is used for grouping).
   `collection` (optional): if the song is a version or sequel of another
   song, give both the same collection name, for example
   `"collection": "Coconut Lounge"` or `"collection": "Coconova"`. Copy the
   name exactly from the other song's `song.json`. Leave it out otherwise.
3. `palette`: 5 to 7 colours as `#rrggbb`, **ordered from darkest to
   brightest**. Scenes use the dark end for backgrounds and ground, the middle for
   most shapes, and the bright end for highlights, hearts, moons and flower
   centres. Pick colours that match the mood:

   | Mood | Example palette |
   |---|---|
   | Calm, airy, ocean (Breathe Like the Breeze) | `#06223a #0f5f86 #23a7b8 #6fe3cf #c9f7ec #d9c7ff #ffc9b0` |
   | Warm, happy, sunny | `#2a0f05 #8a2d0b #e0661b #ffb347 #ffe08a #fff6d6` |
   | Tropical, beach, summer party (Sun on Repeat) | `#071a2b #0b5e73 #17b3b0 #ff5e8a #ff9a3c #ffd166 #fff4cf` |
   | Lively, island, brass band (Work Hard Breathe Easy) | `#0d1b2a #1b4965 #2a9d8f #e76f51 #f4a261 #e9c46a #fefae0` |
   | Romantic, love song | `#1d0418 #6b0f4a #c2266e #ff6fa3 #ffc2d6 #fff0f5` |
   | Dark, intense, electronic | `#07001a #2b0a6b #6a1bff #00d4ff #8affef #ffffff` |
   | Dreamy, night, sleepy | `#050816 #1b1f5e #4b3fa8 #8f7bea #c7bfff #fff4d6` |
   | Nature, forest, growing | `#03140a #0b4d2a #1f8f4e #7ed957 #d8f5a2 #fffbe0` |
   | Funny, cartoon, kids (I Didn't Fart) | `#14061f #4a1d78 #e0338f #ff8a2b #ffd93d #8cf25a #f6fff0` |
   | Warm travel, sunset lounge (Back to the Coconut Lounge) | `#140b22 #3a2160 #1d9a96 #e8507a #ff8f3f #ffc85c #fff3dc` |
   | Sunny, warm, whimsical (It's Not What You Do) | `#1a0d1f #3b2a6b #2a9d8f #e8603c #ff9f43 #ffd166 #fff6e0` |
   | Calypso, sunset to velvet night (Coconova Calypso) | `#0a0620 #2b1d63 #0e7c86 #e0663a #f7b733 #ffe29a #fff8ec` |
   | Mellow neon haze, cocktail lounge (Coconut Lounge) | `#0b0820 #2e1a5e #39c6a0 #ff4f9a #ff9b45 #ffd45e #fff5e3` |
   | Fresh, clean, tropical drink (Coconova) | `#03161f #0a4a5e #0f97a3 #3fd6cc #f6c445 #ffeaa6 #fffef6` |
   | Party anthem, gold, magenta and electric blue (Being Bonus) | `#0b0420 #2c0d66 #1f5bff #ff2fa8 #ffb21c #ffe27a #fff8e8` |
   | Cosmic and spicy, food in space (Cosmic Salt Spice It Up) | `#0b0420 #2b1268 #6a2fb0 #d2324f #ff7a2a #ffc23d #fff1c9` |
   | Gentle kids song, soft pastels (Safe at Home) | `#4a3a8c #8f97e0 #ff8cb8 #6fd6a0 #ffc23d #ffe2b8 #fff8ee` |
   | Outback, Aussie pub, road trip (Wrong Way Right Time) | `#120904 #5a2412 #3f7a5a #b84a22 #e08a2e #f5c04a #fff1d6` |
   | Reflective, nature, change, warming to fire (The Only Constant Is Change) | `#06120c #16452e #2f8a55 #2a8fb8 #8fd6cf #f2852e #fff1d8` |
   | Introspective, blue warming to gold (Trust Your Gut) | `#0b0e16 #141f3a #1f4a85 #5d8fcf #c98a3c #f2c46d #fff3da` |
   | Oompah beer hall, Bavarian blue and white, golden biscuits (Risk It for the Biscuit) | `#0a0f1e #143f7a #2e7cd6 #8a4a18 #d98d2b #f5c158 #fff8ea` |
   | Sunny calypso, morning to moonlight (Meet Me at the Coconut Lounge) | `#0b0a24 #22306e #0f8a8a #e2553b #ff9a3c #ffd25e #fff6e0` |
   | Swagger, pop-rap, street and arena neon (Six Seven Swagger) | `#0c0618 #2b0f57 #6a1fd6 #b14cff #ff6a1f #c6ff3d #f6ffe6` |
   | Storm to triumph, anthem (Adapt and Move On) | `#0a1220 #2b3a52 #5d7690 #17a6a0 #ff8a3d #ffc84a #fff4dc` |
   | Beach rave, neon sunset, dance (Still in the Coconut Lounge) | `#06021a #24105e #1450ff #00c8ff #ff2fa0 #ffb21e #fff3d0` |
   | Stage show, office comedy (Fake It Till You Make It) | `#050818 #0f1c4d #2c4fa3 #ff2d87 #ff8cc0 #ffc531 #fff4d8` |
   | Theatre, candlelight, velvet curtains (Change Is Constant) | `#120406 #4a0d14 #8e1b22 #c8402a #e0912f #f4c85a #fff1d0` |
   | Sunny brass parade, gold, cherry red, sky blue (Oom Pa Pa the Bright Side Way) | `#0b1026 #1d3f8a #3fa7e6 #d62839 #e8a317 #ffd34d #fff6dc` |
   | Irish pub, emerald, gold and warm wood (To Be Sure To Be Sure) | `#0b1f14 #5a3418 #0f7a45 #3fbf6a #c8862e #f2c14e #fff4dc` |
   | Neon city blues into a warm lantern-lit night (Escape to the Coconut Lounge) | `#0a0a1e #1f2266 #1f9fb8 #e04f86 #ff9a4a #ffcf6a #fff4de` |

   Where a colour lands: a scene's `c` value 0..1 picks a spot along the
   palette. With 7 colours, 0 is the 1st, 0.17 the 2nd, 0.33 the 3rd, 0.5 the
   4th, 0.67 the 5th, 0.83 the 6th and 1 the 7th. The cartoon scenes use 0.33
   for outlines of furniture, 0.5 to 0.66 for skin and fur, and 0.83 for gas, so
   in a funny song put a green near the 6th spot for green gas. The `coconut`
   shell uses about 0.62 drawn dim, so a gold in that spot reads as coconut
   brown; white at the bright end gives white coconut flesh and drinks.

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
   Summer and party words: "sun"/"gold light"/"glow"/"summer" → `sun`
   (`sea: true` puts it low over the sea), "palm trees"/"island"/"beach" →
   `palms`, "barefoot"/"footsteps"/"tide"/"walk"/"run" → `footprints`,
   "hands up"/"alive"/"celebrate" → `hands` (`count` 3 to 5), "radio"/"music"/
   "turn it up"/"vibes" → `radio`, "dance"/"shadows"/"let it go" → `dancers`,
   "plane"/"fly"/"travel"/"holiday" → `plane`, "smile"/"laugh" → `face` with
   `"mouth": "laugh"`, "joy"/"feeling" → `heart`.
   Drink words: "coconut"/"pure"/"natural" → `coconut` (`"open": false` for a
   whole coconut with a straw and umbrella), "glass"/"drink"/"chill"/"clean and
   cool" → `glass`, "sip"/"taste" → `glass` with `"sip": true` (set `sipAt` to
   the seconds from the scene start to the word "sip"), "drop"/"splash"/
   "refresh" → `splash`, "floating"/"drifting"/"relax"/"by the water" → `float`,
   "sailing away"/"boat"/"leave it behind" → `sailboat` (`"night": true` for a
   moon and stars; it sails off over about 16 seconds).
   Work and rest words: "hammer"/"hustle"/"wrench"/"work" → `hammer`,
   "build"/"steady"/"one piece at a time" → `blocks` (set `every` so the tower
   finishes before the next scene: about the scene length divided by 15),
   "tree"/"strong"/"roots" → `tree`, "rest"/"kick back"/"drift away"/"ease" →
   `hammock`, "balance"/"work and rest"/"carry your load" → `scale`, "oompah"/
   "brass"/"horns" or a chanted hook → `horn`, "steel drum"/"calypso" or a
   `[Steel Drum Break]` → `steeldrum`.
   A chanted hook that repeats between lines (like "Omm papa, omm papa") is
   best shown with one scene that comes back every time, like the chorus.
   Travel words: a city name → `skyline` with `"city"` set to it (the scene
   lists every city it can draw; each has its own landmark, colours and sky).
   Two cities in one line ("New York streets, London town") → one scene with
   `"city": ["newyork", "london"]`, side by side; three ("Cities that never
   sleep") work too. "Desert"/"dunes"/"sand"/"spice" → `dunes`, "northern
   lights"/"silver skies"/Iceland → `mountains` with `"aurora": true`,
   "mountains"/"Swiss"/"train through the hills" → `mountains` (`"train": true`,
   `"snow": true`), "passport"/"stamps"/"stamped" → `passport`, "everywhere I
   roam"/"every flight"/"this place, that place"/"maps" → `route`, "globe"/
   "the world" → `globe`, "home"/"hammock"/"chair"/"lounge"/"waiting for you" →
   `lounge`. A city the scene cannot draw: use `skyline` with `"city":
   "generic"`, or add it (see `docs/NEW-SCENE.md`).
   A song that keeps returning home (like Back to the Coconut Lounge) should
   come back to the same home scene at the end of every chorus.
   Mellow lounge words: "melting in a glass"/"salt on the rim"/"lime"/
   "cocktail" → `cocktail` (`"sun": true` sinks a sun into the glass over
   `sinkTime` seconds; `"umbrella": false` removes the paper umbrella),
   "flip-flops"/"sandals"/"tapping" → `flipflops`, "no clocks"/"no hurry"/"time
   stands still" → `clock` (set `fadeAt` to the seconds before it dissolves),
   "glass clinks"/"cheers"/"raise your glass" → `clink` (`"size": 1.5`),
   "band"/"live music"/"barefoot band" → `band`, "welcome to (a place)"/a place
   name/"neon" → `neonsign` with `"lines"` set to the words, one short line
   each (`["COCONUT", "LOUNGE"]`, or `["YOU"]` for a one-word hook).
   Food, spice and space words: "space"/"stars"/"cosmic"/"magic" → `cosmos`,
   "sprinkle"/"shake"/"dash"/"spice"/"salt"/"dust" or a shaking sound like
   `(shhh!)` → `shaker`, "fries"/"dish"/"bakin'"/"food" → `fries`
   (`"flames": true` for "hot"), "heat"/"hot"/"spicy"/"bold" → `chili`,
   "chef"/"cooking"/"game-changer" → `chefhat`, "tongue"/"taste"/"lick"/"yum"/
   "taste buds"/"crave" → `tongue` (`lick` 0 holds the tongue still), a shouted
   word like "Zing!", "Go!" or "Yum!" → `zing` with `"text"` set to it,
   "to the stars"/"higher"/"lift off" → `launch`. These scenes all have a
   starry space background, so they suit any song set in space.
   Stage show and office comedy words: "strut"/"walked in"/"stride"/"the man"/
   "boss" → `strut` (a showman in a suit and shades; `"prop": "clipboard"` for "a
   plan in my hand", `"prop": "mic"` for "own the stage"); "nodded"/"understood" →
   `strut` with `"move": "nod"`; "pivot"/"spin"/"turn" → `strut` with
   `"move": "spin"` (set `moveAt` to the seconds from the scene start to the
   word); "trip"/"stumble"/"choreography" → `strut` with `"move": "trip"` (same
   `moveAt`); "look like you do"/"look amazing"/"pose" → `strut` with
   `"move": "pose"`; "plan"/"page"/"paperwork"/"blank" → `clipboard` (`title`
   sets the heading, like `"LIFE:"`); a question or a phrase someone says ("Great
   question!", "Sounds good") → `bubble` with `"text"` (`"thumb": true` for a
   thumbs up); "brain"/"reboot"/"thinking"/"confused" → `brain` (set `boot` to
   the scene length so the bar fills in time); "suit"/"dressed"/"tailored" →
   `suit`; "stage"/"show"/"spotlight"/"improv" → `stage`; a crowd shout ("WE
   ARE!", "YES!") → `crowd` with `"text"`; "step one, two, three" → `steps` (set
   `every` to the gap between the counted words and `start` so the first hop
   lands on "one": `start` = word time − scene `at` − 0.55); "jazz hands"/"ta-da"
   → `jazzhands`; "winning"/"champion"/"greats" → `trophy` (`"text"` on its base).
   Gentle kids words: a koala or a teddy-like animal character → `koala`
   (`"wake": true` for "woke up", `"mouth": "o"` for a worried "what if"),
   "princess"/"baby"/"little girl" → `princess`, two friends together,
   "hug"/"nice and tight"/"together" → `friends` (`"hug": true`,
   `"house": true` to stand them in front of home, `"hearts": 6` for floating
   hearts), "bus"/"wheels"/"beep"/"street" → `bus` (`"beep": true`;
   `"away": true` for "driving far"), "home"/"house"/"stay in"/"safe" →
   `house` (`"sky": "moon"` for night, `"sky": "cycle"` for "day and night"),
   "toys"/"books"/"play" → `toys`, "no, no, no" → `koala` (or `face`) with `"shake": 1`.
   Outback, road-trip and pub words (these scenes share a red-dirt outback
   backdrop and are drawn for the outback palette above: dark red-brown,
   eucalyptus green, ochre, amber, gold, cream): "set off"/"the journey"/
   "driving"/"road" → `roadtrip` (`"sky": "dawn"` for "early", `"stars"` for
   night, `"goat": true` for a bumpy track, `"sign": "20 KM"` for a roadside
   sign), "map"/"upside-down"/"topsy-turvy" → `roadmap` (`"flip": true`; there is also `map` for a wrong-turn trail),
   "snacks"/"chips" → `chips`, "the view"/"scenic"/"lookout" → `lookout`,
   "fuel"/"petrol"/"servo" → `servo`, "pie"/"food"/"well fed" → `pie`
   (`count` 1 to 3), "shed"/"a bloke"/"come on in" → `shed` (`notes` for
   music coming out), "mates"/"crew"/"singing"/"crowd" → `mates` (`count`,
   `"glasses": true` for beers raised, `"wrong": 2` turns the 2nd one around),
   "raise your glass"/"cheers"/"beers" or the title hook → `pintclink` (set
   `clinkAt` so the glasses meet on the shouted word), "GPS"/"lost"/"no clue
   where we are" → `gps`, "stories"/"yarns"/"fire at night"/"a laugh" →
   `campfire`, "chairs"/"camping"/"billy" → `campchair`, "boots"/"walking"/
   "dust" → `dustboots`, "gum tree"/"the bush" → `gumtree` (`dance` 0 to 1),
   "town"/"a sign" → `town` (`text` on its cracked sign), "friends"/"hand in
   hand"/"together" → `handhold`, "nowhere"/"sunrise"/"red soil"/"gold" or an
   ending → `outback` (`sky`: `dawn`, `sun`, `noon` or `stars`).


   Change and life-journey words: "road"/"plans"/"the way ahead" → `road`
   (`wind` 0 neat and straight, 1 winding wildly; `"sun": true` for "better
   days"), "river"/"flowing"/"never the same" → `river`, "wind"/"carried away"/
   "slips away" → `leaves` (`"fall": true` for "falling"), "held on tight"/
   "let go"/"break"/"control" → `grip` (set `openAt` and `breakAt` to the
   seconds from the scene start to those words), "lost"/"found"/"off track" →
   `path` (set `walk` to the scene length), "climb"/"reach the top"/"you'll be
   fine" → `climber` (set `climb` to the scene length minus a second),
   "seasons"/"world turning"/"nothing lasts" → `yearturn` (smaller `every` is
   faster; `seasons` is a stage version), "fire"/"flame"/"spark" → `fire` (`"path": true` for "a brand new
   way"), "change"/"rearranges"/"changing shape"/"who you were" → `reshape`
   (pick `shapes`; `every` 2 for a chorus line, 3 or more for a slow part).
   These scenes all take `"warm"` (0 to 1): that share of the pixels turns the 6th
   palette colour (put an orange there), so a last chorus can warm up (0.5 to 0.8).
   Party and winning words: "fireworks"/"celebrate"/"crowd gone wild"/"grand
   finale" → `fireworks` (`bursts` 6 to 7 for the loudest parts), "cherry on
   top"/"sweet"/"treat" → `cherry` (set `dropAt` to the seconds from the scene
   start to the word "cherry"), "cake"/"icing" → `cake`, "prize"/"victory"/
   "won"/"champions" → `trophy` (`text` puts a word on its base), "crown"/"king"/"queen"/"gold" → `crown`
   (`"lift": true` for "lift it up", "walk in"), "bonus round"/"level up"/
   "game" → `bonusround` (`text` changes its words), "replay"/"play again"/
   "encore"/"repeat" → `replay`, "victory lap"/"running"/"winning" →
   `victorylap`, "climb"/"peaked"/"valley" → `mountains`, "after-party"/"lights
   go down" → `dancers`. The biggest shouted line of a song (a drop like
   "YOU'RE THE BONUS—YES!") → `burst` with `words` and a short `every` (0.5 to
   0.6), so the words land on the shout with sparks flying behind them.
   A whispered or quiet bridge that builds: `dust` with `"brightness": 0.7`
   and `"morph": 3`, then `text` with the build words, then `burst` on the drop.
   Inner voice and feelings words (simple glowing people at night):
   "quiet voice"/"noise"/"the world gets loud" → `glow` (a light in drifting
   static; `clear` 0.3 to 1.4 is how far the noise opens around it),
   "turns me around"/"choices"/"walk that line"/"every step" → `crossroads`
   (`"turn": true`, set `turnAt` to the seconds from the scene start to
   "around"), "chest"/"bones"/"veins"/"I feel it"/"heartbeat" → `chest` (a slow
   swelling heart in a person's chest; `period` is seconds per heartbeat),
   "compass"/"no map"/"pointing"/"which way" → `compass` (`point` in degrees;
   a big `swing` with a long `settle` makes it spin for "overthinking"),
   "leap"/"jump"/"no fear" → `leap` (`leapAt` = seconds to the word "leap"),
   "let come close"/"together"/"us" → `people` (`"mode": "close"`), "let go"/
   "drift apart" → `people` (`"mode": "away"`), "come back home"/"the way back"
   → `pathhome`, "steady light"/"never lied"/"always there"/"truth" → `lantern`.
   City stress and escape words: "city lights"/"racing"/"rush"/"traffic"/
   "the fast world" → `traffic` (`"speed": 0.2` for "leave the race", when
   it should slow right down), "deadlines"/"no time"/"rushing" → `alarmclock` with
   `"fast": true`, "no clocks ticking"/"timeless" → `alarmclock` with
   `"melt": 1` (or `clock`, which stops and dissolves), "buzzing phone"/"messages"/"notifications" → `phone` (`every`
   is the seconds between notifications), "inbox waits"/"switch off" → `phone`
   with `"quiet": true`, "bamboo"/"lantern light"/"tiki bar"/"beach hut" →
   `bamboo`, "velvet night"/"stars lean close"/"starry night" → `velvet`,
   "feel the tide"/"pull you to the other side"/"drift out" → `tide` (`drift`
   2 to 3 for a short scene so the ring reaches the island in time).
   A song that starts somewhere stressful and escapes somewhere calm reads best
   when the first half uses only the stressful scenes and the second half never
   goes back to them (except once, slowed down, for "leave the race").
   All of these take `warm` (0 to 1): 0 uses the blues in the middle of the
   palette, 1 its golds. To make a song warm up as it builds, use a palette
   that goes dark blue → gold and raise `warm` section by section (verse 0.1 to
   0.3, first chorus 0.5, second 0.7, final chorus 1).
   Setback and comeback words: "plot twist"/"pieces"/"puzzle"/"mess"/"reset"
   → `puzzle` (`"mode": "spill"` to break it apart, `"both"` to spill it and
   rebuild it `rebuildAt` seconds in, default `"build"`), "wrong turn"/"off the
   map"/"detour"/"different road" → `map` (`"wrong": false` for a trail that
   reaches the X), "door slammed"/"built a window"/"new opening" → `door`
   (set `slamAt` and `buildAt` to the seconds from the scene start to those
   words), "plans"/"design"/"redesign"/"blueprint" → `blueprint` (`every` is
   seconds per stroke; about 30 strokes, so `every` ≈ scene length / 30),
   "storm"/"rain"/"dancing in the rain" → `storm` (`"sun": 1` lets light break
   through), "waves"/"ride"/"tide" → `surf`, "fall down"/"bounce back"/"get up"
   → `bounce`, "bend, don't break"/"strong wind" → `tree` with `"bend": 1`,
   "climb"/"higher"/"every step" → `stairs`, "empire"/"build it big"/"level up"
   /"victory" → `empire` (`rise` is seconds to finish rising).
   Dance, EDM and beach rave words (these scenes look best with a night palette
   of electric blue, cyan, magenta and gold, like Still in the Coconut Lounge):
   "street"/"town"/"palm shadows"/"golden" → `goldstreet`, "phone"/"silent"/
   "mute"/"offline"/"switch off" → `silentphone` (set `muteAt` to the seconds from
   the scene start to the word "silent" or "mute"), "neon"/"sunset"/"sky so
   loud"/"rhythm" or any chorus of a dance song → `neonsunset`, "glow sticks"/
   "lights"/"by the shore"/"party on the beach" → `glowsticks`, "moonlight"/
   "midnight"/"dancing over you" → `moondance`, the drop of a dance song, or a
   chanted club or song name → `rave` (`text` is the sign; `|` starts a second
   line, as in `"COCONUT|LOUNGE"`), "hands up"/"crowd" → `hands` with
   `"count": 5`. In a dance song, keep the chorus on one or two scenes
   (`neonsunset`, then `rave`) and raise `intensity` and `speed` instead of
   cutting faster: the drop is where `intensity` 1.7 to 1.8 belongs.
   Theatre and storybook words (all on a candlelit stage with curtains):
   "gather round"/an opening/"once upon a time" → `theatre` with
   `"curtain": "reveal"`, "the curtain falls"/"the end" → `theatre` with
   `"curtain": "close"` (`"tavern": false` for an empty stage), the characters
   or "all"/"both"/"ensemble" → `trio` (`"focus"` puts a spotlight on one,
   `"dance": true` for choruses, `"bow": true` for a curtain call), "list"/
   "plan"/"schedule"/a clock time → `checklist` (set `from`, `to`, `turnAt` so
   the watch shows the sung time), "pigeon"/"bird stole" → `pigeon` (set
   `grabAt` to the word "stole" or "bread"), "upside down"/"flip"/"chaos" →
   `flip` (`"turns": 1` for a full spin), "paper boats"/"float"/"drift away"
   → `boats`, "fly"/"fall"/"learn to try" → `fly`, "tea"/"routine" →
   `teacup`, "chair"/"cushion"/"rearrange"/a shout about the chair →
   `armchair` (`wobble`, `cushion`, `slide`, `text`), "seasons"/"phase"/
   "time passing" → `seasons` (a small `period` like 1.3 shows all four in
   one line), "redraw the map"/"clue"/"rewrite" → `oldmap`, "crash the door"/
   "burst in" → `crashdoor` (`crashAt` on the word "door"), "raise a glass"/
   "cheers"/"toast" → `cheers`.
   In a song for small children keep everything friendly: show the worried
   lines ("lost", "scary", "what if") with a calm picture of the characters,
   never something frightening.
   Beer hall and oompah words (these scenes all stand in a beer hall with
   blue and white bunting; they want blues at palette spots 0.17 to 0.33 and a
   brown, amber, gold, cream run from 0.5 to 1, like the oompah palette above):
   "biscuit"/"cookie"/"golden"/the prize → `biscuit` (one giant one; `"count": 6`
   for several floating up, "rise high in the air"), "mugs"/"cheers"/"toast"/
   "raise your glass" → `stein` (`"count": 3`), "tuba"/"oom-pa-pa"/"the band"
   → `tuba`, "accordion"/"polka"/a solo → `accordion`, "jar"/"twist it" → `jar`
   (`"open": true` lifts the lid; `"shake"` wobbles it; `"spill": 4` with
   `"open": true` tips cookies out onto the shelf), "ladder"/"climb"/"shelf"/a
   brave girl → `ladder` (Gretel; set `climbAt` to the seconds from the scene
   start to "climb" minus 1), "sat in his chair"/"wishing"/"leap from your
   seat" → `fellow` (`"mouth": "o"` for "oh my goodness", `"leap": true` to
   jump up). A chanted "Oom-pa-pa!" reads well as `text`.
   Pop-rap and swagger words: a chanted pair of numbers or words with a
   shout ("Six, seven! HEY!") → `chant` (set `every` to the seconds between
   two chants and `start` to the seconds from the scene start to the first
   word; set them again for every chorus, because the chant is often faster
   later), "rating"/"meter"/"not a ten"/"average"/"in the middle"/"in the
   pocket" → `meter` (`value` where the needle settles, `label` a short word
   under it, `"pocket": true` for "perfectly in the pocket"), "jeans"/
   "sneakers"/"walk"/"strut"/"every step" → `sneakers`, "jump shot"/
   "basketball"/"shoot" → `hoop`, "snack"/"treat"/"donut" → `snack`, "ten
   stars"/"rating"/"superstar" → `stars` (`lit` how many are lit), "crowd
   chanting" → `hands` with `"count": 5` and `"text"` set to a short word or
   number ("11") to write above the crowd, "dance moves" → `dancers` with
   `"count": 1`. Quick changes on a chant are fine, but never flash on the beat.
   Office and night-out words: "boss"/"run"/"hurry" → `office` with
   `"boss": true` (a "RUN!" bubble), "paper pile"/"paperwork"/"heavy day" →
   `office` with `pile` 0 to 1 (`grow` makes it climb while you watch),
   "phone"/"ringing" → `office` with `"ring": true`, "why?"/"I ask" → `office`
   with `"ask": true`. Use `office` again later for "what you leaving all that
   for?" or "day so heavy": the same picture coming back tells the story.
   "somebody at the bar"/"bamboo bar" with a person in it → `bamboobar`
   (`"laugh": true` for "somebody laughing"; `bamboo` is a bar without a
   person), "moon"/"mango tree"/"you and me" →
   `mangotree`, "trouble"/"worry"/"shrink"/"feeling well" → `troubles` (give it
   about `shrink` + 3 seconds, so it can cover the next line too), "sand in my
   shoes" → `shoe` with `"gas": false, "sand": true`, "easy chair" → `chair`
   with `"gas": false`.
   Everyday chores, boring versus joyful: these scenes take `"joy": false` (a
   dim, tired version) or `"joy": true` (a bright, playful version). When a
   lyric says "you can do it the dull way / or the fun way", use the same scene
   twice in a row, `false` on the first line and `true` on the second, and the
   pixels swirl from one into the other. "dish"/"sponge"/"washing up"/"pirate"
   → `dishes`, "walk the dog"/"march"/"expedition" → `walk`, "laundry"/
   "folding shirts"/"clocking in"/"hero" → `laundry`, "pancakes"/"flip"/
   "breakfast" → `pancakes`, "mow the lawn"/"racing stripes" → `lawn`,
   "rain"/"raincoat"/"drum solo" → `raincoat`, "grocery line"/"queue"/
   "comedy show" → `grocery`. Other everyday scenes: "space"/"explorer"/
   "astronaut" → `astronaut`, "chef"/"cooking"/"secret sauce" → `chef`,
   "teacher"/"lesson"/"school" → `teacher`, "bedtime"/"parent"/"quest" →
   `bedtime`, "trash"/"moonwalk" → `moonwalk`, "whistle"/"hum"/a whistled
   intro → `notes` (`"face": false` for notes only).
   Brass parade and bright-side words: "boots"/"step right up"/"stomp your
   feet" → `boots`, "seed"/"plant"/"hope"/"new beginnings" → `sprout` (`grow`
   is how many seconds it takes to flower; make it shorter than the scene),
   "parade"/"marching"/"band" → `parade`, "climb"/"hill"/"steep road" →
   `climb` (`climb` is the seconds to reach the flag), "tip your hat"/"laugh
   it away"/"trouble" → `tiphat` (`every` seconds between tips), "shake
   hands"/"meet new friends"/"stranger" → `handshake`, "door"/"hello"/"world
   of wonders" → `opendoor` (`open` seconds), "clouds roll in"/"paint"/"colour"/
   "hue" → `paintclouds` (set `start` to the seconds from the scene start to
   the word "paint", and `paint` to how long the brush takes), "raise a
   toast"/"cheers" → `toast` (`every` seconds between clinks), "sunset"/
   "dawn"/"new day" → `dawn` (`period` seconds for the sun to set and rise
   again), "hop"/"skip"/"dance through life" → `hopskip`, and a brass or
   clarinet `[Dance Break]` → `bandstand`. `clap your hands` → `hands` with
   `"count": 5`.
   Irish pub and folk words: "pub"/"gather round"/"pull up a chair"/"kick
   open the door"/"knock" → `pub` (`"open": true`, `openAt` is the seconds
   from the scene start to the word "open" or "door"), "pint"/"raise your
   glass"/"mates"/"here's to" → `pint` (`raiseAt` is when the glasses clink),
   "jig"/"dance"/"wooden floor" → `jig` (`count` 1 to 3; `"rain": true` for
   "dance through the rain"; `"stool": true, "pint": true` and `trip` for a
   tumble that ends in laughter), "baker"/"pies"/"line the street" → `bakery`
   (`mode` "baker", "pies" or "queue"), "fiddle"/"by the sea"/"fish"/"gulls"/
   "crabs" → `fiddler` (`fishAt`, `gullsAt`, `crabAt` bring each one in on its
   word), "the tuba goes boom" → `boomtuba` (`text` is the floating word),
   "luck"/"Ireland"/"to be sure" → `shamrock` (`text` for the shouted hook),
   "try"/"take the leap"/"feared"/"wait" → `cliffleap` (`jumpAt` for the
   jump; `-1` keeps the lad hesitating at the edge).
   **Limericks and other fast short lines** (1 to 2 seconds each): give a
   whole limerick one or two scenes and let the story happen inside the scene
   with its timing options, rather than changing scene on every line.
   **Options that say "seconds from the scene start"** (`trip`, `jumpAt`,
   `openAt`, `raiseAt`, `fishAt`, `sipAt`...) are the lyric time of the word
   minus the scene's `at`. Example: the scene starts at `"at": 21.89` and
   "tripped" is sung at 22.8, so `"trip": 0.9`.
3. If nothing fits, use `mandala`, `breeze` or `galaxy` for calm songs, or `face`
   or `gas` for funny ones. Use `text` for a short shouted phrase or something
   hard to draw, like counting `["1","2","3"]` or `"NOT ME!"`. Keep each word
   under about 12 letters; use `words` to show a long phrase in pieces.
   **Call and response** (a leader sings a short question, the crowd shouts
   back, about one line a second, as in Wrong Way Right Time's breakdown):
   give every line its own `text` scene with `"morph": 0.8`, starting 0.5 s
   before the line, and shorten the question to a word or two
   (`"Did we get there?"` → `"GET THERE?"`). `check-song.js` then warns that
   these scenes are shorter than their morph; that is fine.
   For a shouted hook, spell it out in time with the shout: in Coconova,
   `"words": ["COCO", "CO", "NOVA!"]` with `"every": 0.85` and `"morph": 1`,
   starting 0.6 s before the shout (use a smaller `every` when a later chorus
   sings it faster).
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
7. **Instrumental breaks** (no lyrics for 8+ seconds): look at the loudness map
   from Step 2 and the bracket notes in the lyrics.
   - A **quiet** break: keep the current scene or use `galaxy`/`mandala`/`dust`
     (or a scene that fits the song, like `palms` for a beach song) with
     `"morph": 3` to `3.5` for a slow, dreamy change.
   - A **loud** break, such as a `[Drop]` or a solo: use `sunburst` with
     `"intensity": 1.6` to `1.7`, and change scene every 5 to 9 seconds so it
     keeps moving (for example `sunburst`, then `dancers` with `"speed": 1.4`,
     then `sunburst` again with `"rays": 16, "speed": 1.3`). Never try to flash
     things on the beat: smooth motion only.
8. **Ending:** around 8 to 10 seconds before the end, use `galaxy` (or `dust`,
   or a calm scene that matches the song's outro, like `waves` for "ocean
   sounds") with `"morph": 3.5`. The engine fades everything to black over the last 5 seconds.
9. Add a `"note"` with the lyric to every scene so humans can follow along.
10. Times must always go **up**. No two scenes at the same time.

Shouted ad-libs in brackets like `(Pfft!)` are sounds, not sung words: give them
the scene that fits (a `gas` puff) at the time `align.py` printed for them, and
check by ear in Step 8 because they are often marked `~`.

If one of the song's main pictures has no scene at all (for example palm
trees, before `palms` existed), you may add a new scene to
`public/js/scenes.js` by following `docs/NEW-SCENE.md`. That is the only
JavaScript file you may change for a song. Always run `node tools/check-song.js`
afterwards, because it checks every song, not just yours.

Example (from Breathe Like the Breeze):

```json
{ "at": 9.4,  "scene": "eye",    "closeAt": 1.8, "closeTime": 1.6, "note": "Close your eyes" },
{ "at": 13.1, "scene": "breeze", "note": "Feel the air / Gentle whispers everywhere" },
{ "at": 34.6, "scene": "breeze", "intensity": 1.5, "note": "CHORUS 1: Breathe like the breeze" },
{ "at": 40.5, "scene": "waves",  "intensity": 1.4, "note": "Flow like the waves upon the sea" }
```

**Scenes with a timed action** (a cloud that shrinks, a person who turns
around, a sip): nothing shows clearly while the pixels are still swirling in,
which takes the scene's `morph` seconds. Start the action after the morph
(for example `turnAt` 2 with `morph` 1.3), or the action happens unseen.

## Step 6. Add the song to the site list

Edit `public/songs/index.json` and add the slug **at the top** of the list.
The first song in this list is shown as the big "Newest" song on the home
page, and the order here is the default order of the song list and of
autoplay (visitors can re-sort, filter and group it themselves):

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

It also runs every scene once. `✗ [scenes.js] scene "cosmos" crashes: spaceFill
is not defined` means a helper function was lost, almost always while fixing a
merge conflict in `scenes.js`. Copy the missing function back from the last
commit that had it (`git log -S "function spaceFill" -- public/js/scenes.js`
finds it). Run this check again after every merge, not only before your first
commit.

## Step 8. Look at it, then watch it

First take a still picture of every scene (no sound needed, takes a minute):

```bash
node tools/snapshot.js <slug> --scenes
```

It saves `renders/snapshots/<slug>-<time>.png` and prints which scene each one
is. The file name drops a trailing zero: `node tools/snapshot.js <slug> 83.0`
saves `<slug>-83.png`, not `<slug>-83.0.png`. To look at many at once, put 4 of them on one picture:
`ffmpeg -i a.png -i b.png -i c.png -i d.png -filter_complex "xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0" sheet.png`. A picture taken in the middle of a swirl looks like a cloud of dots; that is
normal, take another one a second later. Open the pictures and check that each one shows what the lyric is about,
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

Do not commit `renders/` or `.words.json` (git already ignores them). Vercel
publishes whatever is on the `main` branch on GitHub, within a minute.

If you work on a branch (most AI assistants do), commit there, push the branch,
open a pull request, and merge it once the person has allowed it. The merge is
what publishes the song.

```bash
node tools/check-song.js          # must say All good ✓
git add public/songs docs public/js/scenes.js
git commit -m "Add song: <Title>"
git push -u origin <your-branch>  # or: git push   (if you are on main)
```

Then open https://terrencextract.vercel.app after a minute and check the new
song card is there.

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

A full 1080p render takes roughly 30 to 60 minutes (longer on a slow cloud
machine), so start it in the background. When it finishes, copy the MP4 to
wherever the person keeps their videos (for TerrenceXtract this is the project
folder `videos/`), named `<slug>-1080p-youtube.mp4`.

---

## Rules (please follow)

- Do not edit `public/js/engine.js` or `public/js/app.js` to add a song.
- Only use scene names listed in `docs/SCENES.md`.
- Never use random numbers or the clock inside a scene; scrubbing and video
  rendering depend on every frame being the same each time.
- Want a new kind of picture? See `docs/NEW-SCENE.md`.
- Before you name a new scene, pull the latest `main` and search for the name
  (`grep -n "^  <name>: {" public/js/scenes.js`). Other people add scenes at the
  same time, and two scenes with the same name in `SCENES` silently replace each
  other (the later one wins, so another song changes picture). When a merge
  brings in a scene with your scene's name, rename yours (for example `phone`
  became `silentphone`) and update your `song.json`.
- After merging `main` into your branch, git may also stop on
  `docs/ADDING-A-SONG.md` and `public/songs/index.json`. Keep **both** sides
  (everyone's songs and notes), then make sure no conflict lines are left:
  `grep -rn '^<<<<<<<\|^>>>>>>>' docs public` must print nothing.
