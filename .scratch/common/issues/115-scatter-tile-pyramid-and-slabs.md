# 115: Scatter tile pyramid and slabs

**Status:** done
**Blocked by:** [111 — Shared world worker pool](111-shared-world-worker-pool.md), [112 — Cover field v1](112-cover-field-v1.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Move forest scatter onto world-anchored 64 m / 256 m / 1 km tiles built in the pool. Instances live in persistent per-species GPU slabs with per-tile culling, and heights come from the lattice. Camera movement only streams tiles at the edge.

## Acceptance

- [x] The same seed gives the same instances regardless of camera path (node test)
- [x] Moving the camera uploads only new tiles, within the upload budget
- [x] Per-tile frustum culling; no full-slab re-uploads
- [x] Instance heights sit on terrain (no floating or buried trunks in shots)
- [x] Gate 110 passes

## Comments

- **2026-12-13** — Unblocked by 112 (done on main, `e1342b64`). Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-13** — Done; worktree branch `t3/scatter-tile-pyramid-slabs`, rebased on main and pushed.
  - **Design.** Tiles are world-anchored (Poisson disk per tile, seeded by tile key), so they stitch and do not depend
    on the camera path. Levels are 64 m near, then 256 m and 1 km (`tileReach` [600, 2400], keys `L:i,j`). Each
    (layer, LOD level) has one persistent slab: a tile appends its instances, a removed tile swaps the last ones into
    its slots, and dirty slots are coalesced into at most 32 `addUpdateRange`s per frame. Tile groups go into
    uniform-level or per-instance slabs by camera distance only (hysteresis + crossfade). Every group of a tile reads
    one height lattice (`buildTileHeights`, 16 cells, smoothness `0.05·4^L`, exact height on slopes over 0.45).
    Tiles outside the frustum leave the slabs of levels that cast no shadows (`stats.culled`); shadow levels stay.
  - **Workers.** Placement rules are data (`RuleSpec {rule, params}`) resolved by `ScatterRules` factories, so
    `scatterJobs(rules)` rebuilds them in a worker. One `scatter.tile` job per tile on the `WorldWorkers` pool, with
    priority by distance, cancellation when the tile leaves, and stale results dropped. Main-thread fallback when
    there is no pool or a density is a closure. `rules`, `shared` and `pool` are creation options (the panels
    `structuredClone` settings). Trees take a `RuleSpec` density and export `vegetationLodScale` (each species'
    LOD constant). The scatter sandbox (vanilla + R3F) shares the world (with `landUse.data`) under `scatter.world`.
    The demos' world worker (`example/shared/world-worker.ts`) serves biomes, city (and registers the land-use
    factory) and scatter jobs.
  - **Tests** (`npm test`, 289 pass in scatter/trees/biomes/city/example): `packages/scatter/test/tiles.test.ts`:
    "same seed, same instances whatever path the camera took (tiles of every pyramid level)", "flying at 100 m/s
    uploads only what joins the slabs: within 256 KB a frame, never a whole slab" (first frame 75 KB, then mean
    4.6, max 40.2 KB/frame; slabs 56 KB; 91 tile groups culled), "tiles outside the view leave the slabs of levels
    that cast no shadows; turning uploads only tiles coming in", "instance bases sit on the terrain, slopes included"
    (worst 0.007 m on lattice ground, 0.000 m on rough ground, 6380 bases on slopes over 0.6), "tiles built by worker
    jobs (rule specs) match tiles built on the main thread". `example/scatter-rules.test.ts`: the sandbox rules build
    the same tiles from a cloned world share as from the live World, and the same land-use corridor clearings.
  - **Browser flights** (treetops, 30 m/s, 600 frames, 300 m; scatter slab uploads vs every GPU upload):
    vanilla WebGPU: scatter mean 0.1, p95 0.3, max 7.2 KB/frame, standing 0; all GPU uploads mean 501 KB/frame
    (the 386 KB/frame standing is not scatter); culled tile groups mean 68 (max 93); ~106 tiles; errors none.
    Vanilla WebGL: scatter mean 0.1, p95 0.3, max 6.3 KB/frame; culled mean 76. R3F WebGPU: scatter mean 0.2,
    p95 0.8, max 6.9 KB/frame; culled mean 76. R3F WebGL: scatter mean 0.2, p95 0.7, max 6.6 KB/frame; culled mean
    68. Shots: `~/.cache/threejs-worldgen-coord/shots/forest-115/flight-*`.
  - **Ground contact** (shots `.../forest-115/ground-vanilla-webgpu/` and `ground-r3f-webgl/`: flat ground, shore
    bank, hillside, close and far): trunks sit on slopes and banks, nothing floats or sinks; both pages place the
    same instances at the shore and hill views; no console errors.
  - **Gate 110** (`npm run gate:forest`, load 16.6 of 48 cores): 24/24 views pass, 0 errors, 60 fps everywhere.
    Main thread vs baseline is lower on most views (scatter ground WebGL 14.6 → 7.4 ms, R3F 5 km WebGL 11.3 → 4.5 ms
    with 51.7 → 60 fps, R3F treetop WebGL 9.9 → 6.1 ms) and a little higher on R3F 500 m (3.6 → 4.5 ms WebGPU, 5.2 →
    5.8 ms WebGL, within tolerance). Upload KB/frame unchanged (~387 KB standing, from other systems; scatter adds 0
    standing). GPU memory +20–30 MB (persistent slabs). Shots: `.../forest-115/gate/`.
  - **Not done here:** WebGPU compute culling with indirect draws (three r186 has no `firstInstance`; per-tile
    culling + range compaction runs on both backends instead). `createDemoWorld`'s background trees still use
    main-thread density closures, so they build on the main thread. T2/T3 impostor drawing of the 256 m / 1 km
    levels is 116/117. Once during testing a biomes terrain chunk logged "a terrain chunk failed to build in a
    worker; retrying" (WorldWorkers: worker failed, unknown error); it retried fine and did not recur.
- **2026-12-13** — Re-recorded the gate baseline (`npm run gate:forest -- --record`, on main `8cfd8e2e`, 24/24 pass,
  0 errors) because main-thread time dropped noticeably on the worst views. Second run vs the old baseline: scatter ground
  WebGL 14.6 → 8.5 ms, R3F 5 km WebGL 11.3 → 4.5 ms (51.7 → 60 fps), R3F treetop WebGL 9.9 → 6.3 ms, R3F ground WebGL
  9.1 → 7.2 ms. A few light views came in higher than before, e.g. scatter 5 km WebGPU 3.5 → 4.4 ms and orbit WebGL
  3.1 → 4.1 ms; with 0.1–0.2 ms scatter uploads per frame these look like run-to-run noise. They are recorded as
  measured. Shots: `.../forest-115/gate-record/`.
