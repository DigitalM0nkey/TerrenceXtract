# Notes for AI assistants

- To add a song, follow docs/ADDING-A-SONG.md exactly, step by step. Do not edit
  public/js/engine.js or public/js/app.js for a new song.
- Scene names and options: docs/SCENES.md (generated; run `node tools/list-scenes.js`
  after changing public/js/scenes.js).
- Always run `node tools/check-song.js` before committing.
- Rendered videos go in renders/ and must never be committed or placed in public/.
- Scenes must be deterministic: no Math.random, Date or performance.now inside scenes.
