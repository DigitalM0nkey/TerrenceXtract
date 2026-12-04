# How to add a new scene

Only do this when no scene in `docs/SCENES.md` fits a lyric. Scenes live in
`public/js/scenes.js`, inside the `SCENES` object.

1. Copy an existing scene that is close to what you want (for example `heart`
   for a single shape, `clouds` for several moving objects, `waves` for a
   landscape). Give the copy a new lowercase name, such as `sun`.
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
7. **Never** use `Math.random()`, `Date.now()` or `performance.now()`, and never
   keep variables that change between frames. The same time must always give the
   same picture.
8. Run `node tools/list-scenes.js` to update `docs/SCENES.md`, then
   `node tools/check-song.js`, then preview with `node tools/serve.js`.

Quick visual test without music: in a song.json temporarily put your scene at
`"at": 0` and open the song in the preview.
