# How to add a new scene

Only do this when no scene in `docs/SCENES.md` fits a lyric. Scenes live in
`public/js/scenes.js`, inside the `SCENES` object.

**Easiest way for a cartoon object** (a hat, a cat, a car...): copy the `chair`
scene. Cartoon scenes are just a list of simple parts (circles, boxes, thick
lines and arcs) handed to `drawParts`; the comment above `place()` in
`scenes.js` lists every part type. Sketch the object on squared paper first,
with the middle of the screen at 0,0 and the object about 1 unit wide, then
type the parts in. Add `gasPuff(x, y, size, lt)` parts for a little smelly cloud.
Check it with `node tools/snapshot.js <slug> <time>`.
Besides circles, boxes, lines and arcs there is a filled triangle
`{ k: 'tri', x1, y1, x2, y2, x3, y3, c }` for roofs, spires, sails and
mountains, and `half: true` on a circle keeps only its top half (a dome, or a
hill standing on the ground). `drawParts(o, n, r, parts, i0)` can fill just
pixels `i0` to `i0 + n - 1`, so one scene can draw some pixels as parts and the
rest its own way; `skyFill(o, i0, n, r, {t, lt, A, kind, floor})` fills the
rest with stars, a sun, rain, snow or haze above `floor`.

**Pastel colours turning white.** Pixels add up their light, so a light
colour drawn with many pixels on a line glows almost white. For pastel
drawings call `soften(o, i0, count, 0.6)` right after `drawParts` (see `koala`
and `bus`). Small dots like eyes need `fill: 0.15` (most pixels on the edge,
which are bright) and a `wt` of about 0.08 to 0.1, or they vanish. A dark
palette colour (spot 0) barely shows on the dark background, so draw eyes and
noses in a bright colour, or give them `b` 1.8 or more.
For several characters in one scene, write a function that returns their parts
(like `koalaParts` and `princessParts`) and `place()` each one where you want it.

**Adding a city to `skyline`:** add an entry to `CITIES` in `scenes.js`, next
to the others. Draw the landmark standing on y = 0, about 1 unit tall and 1.3
wide, using the short helpers there (`Rb` box from the ground up, `Ln` line,
`Tr` triangle, `Ci` circle, `Ac` arc). Give it its own palette spots (`K1` to
`K6`) so the colours change from city to city, a default `sky`, and
`water: true` if it stands on a river or the sea. Then add its name to the
`skyline` description so it shows up in `docs/SCENES.md`.

**When other songs are being added at the same time** (several people or AI
sessions working in parallel), put your new scenes in their own block at the
very end of `public/js/scenes.js` instead of inside the big `SCENES` object:

```js
// ---------- <song title> scenes ----------
Object.assign(SCENES, {
  myscene: { describe: '...', params: { size: 1 }, fill(o, n, ctx) { /* ... */ } },
});
```

They work exactly the same, and when two songs both add a block, a merge
conflict is easy to fix: keep both blocks, one after the other. See the
`office`, `bamboobar`, `mangotree` and `troubles` block for an example.

After any merge, run `grep -rn '^<<<<<<<' docs public` before you commit. A
conflict in `docs/ADDING-A-SONG.md` (two songs adding a line to the same list
or palette table) is easy to miss when you only fix `scenes.js`; keep both
lines and delete the `<<<<<<<`, `=======` and `>>>>>>>` lines.

For anything else:

1. Copy an existing scene that is close to what you want (for example `heart`
   for a single shape, `clouds` for several moving objects, `waves` for a
   landscape). Give the copy a new lowercase name, such as `sun`.
   **Check the name is free on `main` first**, because other people may have
   added scenes since you started: run `git fetch origin main` and then
   `git show origin/main:docs/SCENES.md | grep '^### '`. The same goes for any
   helper function you add outside `SCENES` (like `confetti` or `wordsFill`):
   `git show origin/main:public/js/scenes.js | grep -n 'function yourName'`.
   If a scene with your name already exists and looks right, use it instead of
   adding your own; otherwise pick a different name. Two scenes or helpers with
   the same name break the whole site.
   Check again right before you merge: while you work, another song can add
   a scene with your name (a `clock` was added twice in one evening). If that
   happens, rename yours (for example `alarmclock`) in `scenes.js` and in your
   `song.json`, and run `node tools/list-scenes.js` again.
2. Edit `describe` to one sentence saying what it looks like and which lyrics it
   suits. This text appears in `docs/SCENES.md`.
3. Edit `params` for the options a song can change, with sensible defaults.
4. Edit `fill(o, n, ctx)`. For every particle `i` from `0` to `n - 1` set:
   - `o.x[i]`, `o.y[i]`: position. `y` is -1 at the bottom and 1 at the top;
     `x` is `-ctx.A` at the left and `ctx.A` at the right. Keep important shapes
     within about -0.8..0.8 so they fit on phones too.
   - `o.c[i]`: colour from 0 (darkest palette colour) to 1 (brightest).
   - `o.b[i]`: brightness, about 0.1 to 1.2.
   - `o.s[i]`: size, about 0.5 to 2.
5. Use `ctx.r[0][i]` .. `ctx.r[4][i]` (fixed random numbers 0..1 per particle)
   to decide where each particle goes. A common trick: use `r[0][i]` to pick a
   part (`if (r[0][i] < 0.3) { ...outline... } else { ...fill... }`), and the
   others for the position within that part.
6. Use `ctx.lt` (seconds since the scene started) for growth and motion, and
   `ctx.audio.energy` / `ctx.audio.bass` (smooth loudness curves) to react to the music. Avoid `ctx.audio.beat`: it spikes on every beat and looks jittery.
7. Only `sin cos sqrt abs floor pow min max PI` (and `TAU`, `fract`, `clamp01`,
   `smooth`, `hash`) can be written without `Math.`; write `Math.exp`,
   `Math.atan2` and so on for anything else, or the scene crashes.
8. **Never** use `Math.random()`, `Date.now()` or `performance.now()`, and never
   keep variables that change between frames. The same time must always give the
   same picture.
9. Run `node tools/list-scenes.js` to update `docs/SCENES.md`, then
   `node tools/check-song.js`, then look at it with `node tools/snapshot.js <slug> <time>`
   and preview with `node tools/serve.js`.

**Fading something out.** `smooth(a, b, v)` also works with `a` larger than
`b`: `smooth(1, 0.9, d)` is 1 below 0.9 and fades to 0 at 1. Use it to fade
pixels out at the far end of a loop (stars flying past, waves reaching the
horizon) so they never pop. For a scene where something happens over time
(a clock melting, a ring drifting away), make it finish within about 2 to 3
seconds of `lt`, or give it an option for that, because lines in fast songs
change every 2 to 3 seconds.

Quick visual test without music: in a song.json temporarily put your scene at
`"at": 0` and open the song in the preview.
