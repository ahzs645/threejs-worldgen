# 112: Cover field v1

**Status:** done
**Blocked by:** [111 — Shared world worker pool](111-shared-world-worker-pool.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Add `coverAt(x, z)`, a pure world query returning cover target, moisture, aspect, stand id and treeline factor. Bake it into 16 m and 32 m lattices in the pool. Demo tree scatter follows the cover, so hills read forested and grassland stays bare, with no hand-placed masks.

## Acceptance

- [x] `coverAt` is deterministic for a seed and matches the baked lattice within tolerance (node test)
- [x] Cover responds to biome, slope, aspect, moisture and altitude as the spec describes
- [x] Demo tree density follows cover; open grassland has no trees
- [x] Lattice builds run in the pool, not on the main thread
- [x] Gate 110 passes

## Comments

- **2026-12-13** — Unblocked by 111 (done on main, `05c79aae`). Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-13** — Cover field, lattice and scatter demo on `main`: `c39fb010` (coverAt, cover lattice jobs, tests),
  `9f4acc24` (scatter pages follow cover), `edf712b5` (README), `7f0858e2` (`CoverLattice.sample`), `3db5d95e` (demo
  reads through it).
  - **API.** `world.coverAt(x, z)` returns `{ cover, target, moisture, aspect, slope, stand, treeline }`. It is pure
    and seeded. `cover` is the biome-weighted target (new `BiomeDef.cover`), shifted by wetter-than-climate moisture,
    pole-facing aspect and steep "hangers" in open biomes, then thresholded against a uniform-ranked fBm stand field
    with soft edges, so every biome still averages its target. It is then cut by the krummholz/treeline factor (on high
    ground only), by cliffs (slope 0.8 to 1) and by water. `stand` is a warped cellular id. Options are `cover` in the
    world options (`DEFAULT_COVER`).
  - **Lattice.** `CoverLattice({ world, pool, level })` holds 65×65 float32 tiles: 1 km at 16 m (L0) or 2 km at 32 m
    (L1). They are anchored to world grid points and built by the `biomes.cover` job (`COVER_JOB`, served by `biomesJobs`
    and so by the city worker too). `request(x, z, r)` builds tiles nearest first, `at` reads bilinearly (NaN before a
    tile arrives) and `sample` gives the same value before arrival. On a planet the lattice is anchored to the local
    frame, not to cube faces; the planet bake is 128's.
  - **Tests** (`packages/biomes/test/cover.test.ts`, 10/10 pass):
    - "coverAt is a pure function of the seed: the same on every world, every call"
    - "cover lattice tiles hold coverAt at their points and share edge points with their neighbours" (L0 and L1, exact)
    - "CoverLattice builds its tiles on the worker pool and reads back coverAt between lattice points": 4 jobs on the
      pool and none on the calling thread; mean bilinear error < 0.03, p95 < 0.2, exact at lattice points; `sample`
      before arrival equals `at` after.
    - "every biome averages its cover target over a large sample of dry land": |cover − target| < 0.06 per biome.
    - "cover follows the biome targets: no trees where no biome grows them, none with amount 0"
    - "wetter ground than the biome climate gets more cover, drier less"
    - "shaded pole-facing slopes get more cover, sun-facing slopes less"
    - "steep hillsides in open biomes stay wooded (hangers); cliffs stay bare"
    - "cover fades through a krummholz band below the treeline and stops above it"
    - "stands are 0.5 to 200 hectares"
  - **Per-biome cover vs target** (dry land, slope ≤ 0.8, 120 km grid at 400 m; flat world seed 1):

    | Biome | Cover | Target |
    |---|---|---|
    | deciduous forest | 0.810 | 0.827 |
    | temperate rainforest | 0.894 | 0.890 |
    | jungle | 0.933 | 0.932 |
    | mangrove | 0.790 | 0.817 |
    | taiga | 0.705 | 0.721 |
    | dry forest | 0.599 | 0.600 |
    | wetland | 0.434 | 0.396 |
    | mediterranean | 0.271 | 0.266 |
    | grassland | 0.232 | 0.186 |
    | savanna | 0.224 | 0.174 |
    | coast | 0.137 | 0.127 |
    | badlands | 0.120 | 0.121 |
    | steppe | 0.062 | 0.059 |
    | mountain peaks | 0.044 | 0.023 |
    | desert | 0.022 | 0.019 |
    | alpine meadow | 0.007 | 0.074 (above the treeline, so excluded) |

    On the demo planet (seed 11): deciduous 0.834/0.827, grassland 0.216/0.188, dry forest 0.598/0.607, rainforest
    0.905/0.897, savanna 0.211/0.183. Open biomes run about +0.03 to +0.05 over target from the moisture skew plus
    hangers; that is the forested hills in grassland.
  - **Demo.** The scatter pages (vanilla and R3F) set tall-tree density from `CoverLattice.sample` on `worldWorkers()`.
    Each biome's scatter-table mix sets the species shares, with stand-ins for species the page lacks until 126.
    Shrubs, understory and rocks keep their biome rules. The canopy species' `cluster` masks are gone: with them, a
    cover-1 forest kept only about 70% of its trees, in holes the cover field did not know about. `?treeline=°C` sets
    the world's treeline, because the demo planet has no treeline within 30 km at the default 2 °C. Shots (`?webgl`, 131
    was not fixed on main when they were taken) are in `~/.cache/threejs-worldgen-coord/shots/forest-112/v2/`:
    - `vanilla-webgl/` and `r3f-webgl/`: `forest.png` (forested hills), `grassland.png` (bare; 1899 instances, nearly
      all shrubs and rocks) and `edge.png`.
    - `*-treeline/` (`&treeline=11`): forest thinning to lone trees on a bare crest.

    After the fix below, `v3/` shows the vanilla and R3F pages placing exactly the same instances (forest view 3519,
    edge view 2245). Trees only stream within 300 m of the camera and draw nothing from altitude, so no aerial shot
    shows the whole pattern.
  - **Found and fixed.** Scatter tiles built before their cover tile arrived used exact `coverAt` (3409 vs 3519 trees in
    the same view on two loads). `CoverLattice.sample` now gives the lattice's values either way.
  - **Gate 110** (`npm run gate:forest -- --base …:5312/demo/`, at `3db5d95e`): 24/24 views pass on WebGPU and WebGL,
    both pages, with 0 errors. WebGPU draws (shots in `shots/forest-112/gate/`), so 131 no longer blocks these pages.
    The baseline was not re-recorded.
    - Main thread is within noise of the baseline (for example vanilla treetop WebGPU 5.35 → 6.22 ms, WebGL ground
      14.63 → 8.40 ms, R3F 5 km WebGL 11.31 → 4.06 ms).
    - WebGL fps at 500 m, 5 km and 30 km is 54–57 (60 in the baseline), inside the gate's tolerance. A run on a quiet
      machine would tell whether that is load from parallel captures or more trees.
    - WebGPU GPU memory is up 11–31 MB with the denser forest (vanilla orbit 464 → 477 MB, R3F 448 → 479 MB).
  - **Open, out of scope.** Ridge and exposed-crest thinning is not in the field yet; it is not one of this ticket's
    acceptance terms, and the README marks it planned. The README "Forest cover" section keeps its "(planned)" label:
    riparian strips (120/126), corridors and land use (123), ridges and graded edges are not shipped. The demo world's
    own background trees (world.html and most pages) are not cover-driven yet: filed as
    [133](133-demo-world-trees-follow-cover.md). Species clumping within stands (for example a dominant species per
    `stand` id) is left to 126.
