# 04: `Grass.update()` after `dispose()` throws "tiles were updated before the material was created"

**Status:** resolved
**Blocked by:** None (can start immediately).

`Grass.dispose()` (packages/grass/src/grass.ts `dispose`) clears the tile stream and nulls `this.material`, but keeps the
settings. The next `update()` streams tiles in again, and `TileGeometryStore.create` (packages/grass/src/grass-geometry.ts:74)
throws `Error: Grass: tiles were updated before the material was created.`

The scatter demo hits it on every reload. It disposes grass in `beforeunload` (example/scatter/vanilla/scatter.ts), and
its animation loop keeps calling `grass?.update()` until the navigation commits. Headless repro: load
`scatter.html?webgl`, dispatch `beforeunload`, run 10 frames. Result: 27 errors at `TileStream.createTile`
(grass-tiles.ts:360). The same thing can happen from a scene hook another object resurrects, or from R3F `useFrame`
between cleanup and re-render. Until scatter #75 was fixed, `scatter.update()` threw first in that loop and hid this error.

Same root cause as scatter #75: dispose leaves the object half-torn-down instead of inert. Scatter's fix: `dispose()`
drops the layers via `reset()`, so a late `update()` has nothing to build.

- [x] A disposed `Grass` (and `Corn`, if it shares the path) makes `update()` a no-op instead of rebuilding tiles
- [x] Regression test in `packages/grass/test`: create, update, dispose, update → no throw, no new tiles or meshes
- [x] Browser check: `scatter.html` `beforeunload` teardown followed by frames logs no grass errors

## Related

- scatter no-milestone #75 (same bug class, fixed in `Scatter.dispose`)
- common #71 (scene `onBeforeRender` hook chains resurrect disposed hooks)

## Comments

- **2026-12-08** — Found while fixing scatter #75. After the scatter fix, the repro above shows only this grass error.
- **2026-12-08** — Fixed. `Grass.dispose()` and `Corn.dispose()` now set a `disposed` flag and zero their stats. The
  single per-frame entry point returns early once the flag is set: `Grass.stepWarmup`, which `update()` and the
  warm-up both route through, and `Corn.update`. Corn had the same path: a late `update()` rebuilt chunk meshes with
  disposed materials, without throwing. Tests, written red first:
  `packages/grass/test/lifecycle.test.ts` 'update() after dispose() is a no-op…' and `packages/grass/test/corn.test.ts`
  'corn: update() after dispose() is a no-op…'. The grass package now passes 56/56. Browser check with a headless CDP
  script: load `scatter.html`, dispatch `beforeunload`, run 10 rAF frames. Without the fix, `?webgl` logs 39 errors
  `Grass: tiles were updated before the material was created`. With the fix, both `?webgl` and WebGPU log 0 errors.
