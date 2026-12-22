# 28: Grass tile builds sample full biome noise on the main thread

**Status:** in-progress
**Blocked by:** None (can start immediately)

Parent: [common 106](../../../common/issues/106-every-demo-above-30-fps.md). On `biomes/vanilla/terrain.html` (35 fps, 29 ms JS per frame), `Grass.update → stepWarmup → TileStream.buildTile/generate` takes 4.2 s of each 6 s window. Each blade candidate calls the demo's `terrain(lx, lz)` (`terrain-scene.ts:936`), which runs `world.sampleAt` with the full noise stack (noise3/fbm/ridged/cellular), plus `slopeAt` for 4 more samples. The 4 ms per-frame budget is overrun: warm-up is still running 9 s after load.

Separately, corn and corn-r3f are GPU-bound: 15.2 M triangles per frame, GPU 16.7 ms per frame, 59 fps on a 3070. That will be well under 30 on a laptop.

## Acceptance

- [x] `heightGap` caches tile-centre ground height (was re-sampled every frame for unbuilt tiles)
- [x] Respect the per-frame build budget (measure inside generate, not per tile)
- [x] Build tiles from a cached height/slope grid per tile (one sample per grid cell, not per blade) or in a worker
- [ ] terrain.html steady JS < 10 ms/frame after 5 s (11.4 ms; grass is ~2 ms of it, the rest is the FFT ocean, water 88)
- [ ] Corn: cap triangles (fewer segments at distance / lower far density) so GPU < 8 ms at 2.2 MP on the 3070 (10.7 ms after the first cut)

## Comments

- **2026-12-11** — Implemented on branch `worktree-agent-ad44a131667f20848`.
  - `TileField` (`grass-tiles.ts`) replaces the eager 5–10 cell grid. Corners are sampled lazily the first time a
    blade lands in a grid cell, at most one per metre and about one per 3 blades. Each corner sample takes height,
    density and colour at the same point, so the demo's `sampleRaw` memo pays once. Blades interpolate height and
    slope. Before, every blade on rough ground fell back to 1 height sample plus 4 `slopeAt` samples. Only cells
    touching a terrain hole (NaN) or a density/colour edge still query exactly. Dropped: the curvature/slope/altitude
    "smooth" checks, and the neighbour check before skipping an all-empty cell (ponytail notes in code).
  - `generate()` checks the deadline every 32 candidates. An interrupted tile keeps its grid and resumes.
  - Corn: chunks use the full mesh below `lods[0]` and the mid mesh below `lods[1]` (was `lods[1]`/`lods[2]`). The
    chunk distance is to its nearest point, so the full mesh still covers plants up to a chunk diagonal past 10 m.
    Modelled corn triangles (main pass): view 20 8.7 M → 2.0 M, path 12.5 M → 2.7 M, ground view 2 15.4 M → 7.8 M.
  - Test `packages/grass/test/build-budget.test.ts`. On the old code it fails with 86 k terrain samples for 255 k
    blades, and with a 1059 ms frame on a 4 ms budget over a slow terrain.
  - Perf harness, 3070, noisy shared machine (±30 %), before → after:
    - terrain.html: 23.7 → 90.3 fps, JS 44.1 → 11.4 ms/frame, GPU 13.1 → 10.5 ms. Grass in the 6 s steady
      profile: 2353 → 1294 ms. That is warm-up still running, now held to the 4 ms budget; it is mostly corner
      sampling.
    - corn.html (1840×1195): 54.5 → 75.5 fps, GPU 16.5 → 10.7 ms/frame, 15.2 M → 5.6 M triangles.
    - Ready times were dominated by contention on the machine (terrain 57 → 113 s, corn 69 → 9 s); grass load
      warm-up is capped at 1.2 s either way.
  - Left: corn GPU is still above 8 ms. The remaining ~3.5 M triangles are mostly the meadow grass and terrain
    (needs a per-pass GPU breakdown). The terrain callback samples the world twice per corner (`sampleRaw` plus
    `floraFrame.height`; demo side). The ground-level corn view still draws 7.8 M corn triangles plus shadows. No
    visual before/after captures yet.
