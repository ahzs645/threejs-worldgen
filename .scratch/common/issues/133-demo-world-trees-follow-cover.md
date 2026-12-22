# 133: Demo world background trees follow the cover field

**Status:** resolved
**Blocked by:** None (can start immediately)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Found while doing [112 — Cover field v1](112-cover-field-v1.md).

The scatter sandboxes draw their trees from the cover field since 112: `world.coverAt` read through a `CoverLattice` on
the page's worker pool, split between species by each biome's scatter mix (`createCoverReader`, `canopyMix` and
`createVegDensity` in `example/scatter/shared/scatter-scene.ts`). The background vegetation of `createDemoWorld`
(`DEFAULT_BG_SPECIES` and its `density` in `example/shared/demo-world.ts`), which world.html and most other demo pages
show, still places tall trees by biome scatter probability. On those pages, hills are not forested and grassland is
not bare the way the scatter pages show it. (world.html and world-r3f.html build their own scatter in
`example/worldgen/shared/world-scene.ts`, with the same biome-probability density; it needs the same change.)

## Acceptance

- [x] `createDemoWorld`'s tall trees follow `coverAt` (through a cover lattice on `worldWorkers()`, no main-thread
      lattice builds); shrubs, understory and aquatic plants keep their biome rules
- [x] The scatter pages and the demo world share one cover-to-density helper instead of two copies
- [x] Shots of world.html (vanilla and R3F) show forested hills and bare grassland
- [x] Gate 110 passes

## Comments

- **2026-12-13** — Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-13** — Heads-up from [123](123-corridors-and-land-use.md) (done): `13a81448` added a stopgap in
  `example/shared/demo-world.ts` that thins the background trees on farmland to its cover (pasture 4 %, orchards
  40 %). Once these trees follow `coverAt`, drop that thinning (cover already carries land use), keep the `clears(x, z,
  tall)` corridor mask for exact edges, and drop the land-use request in `follow()` once this ticket's own lattice
  requests the areas. Details in 123's comments.
- **2026-12-13** — Done in `feat(demo): background trees follow the cover field (common 133)` on `main`.
  - **Shared helper** `example/shared/cover-density.ts`: `createCoverReader(world, pool)` (moved from scatter-scene;
    `CoverLattice` tiles on the pool passed in, `worldWorkers()` everywhere) and `createCanopyDensity(world, trees,
    cover)` → `{ trees, density(name, x, z, sample) }`: the cover split between the page's trees in each biome's
    scatter proportions, with stand-ins for biome species a page lacks (maple → beech → oak, fir/pine/redwood → spruce,
    olive → scrubOak, cypress → juniper). Callers keep their own rules for everything outside `trees` (shrubs,
    understory, rocks, aquatic plants), so understory from canopy light (138) can sit on `cover.at`. The scatter
    sandbox's worker rules (`veg-rules.ts`, 115) and main thread, `createDemoWorld` and the world showcase all use it;
    the two copies (scatter-scene, veg-rules) are gone.
  - **Showcase.** world.html and world-r3f.html build their scatter in `example/worldgen/shared/world-scene.ts`, not
    through `createDemoWorld`'s trees, so that density moved to the helper too, with a cover reader on the surface
    runtime that follows the camera. Tall species of `DEFAULT_BG_SPECIES` and `VEGETATION_SPECIES` go to `density` 1
    with no `cluster`. On WebGL the showcase keeps half the trees the cover asks for (`treeShare`): at 1 its forest
    view fell to 27.0 fps (7.36 M triangles), at 0.6 to 31.0.
  - **123's heads-up** done: the farmland stopgap (`13a81448`) is gone (cover carries land use); the `clears` corridor
    mask stays; the separate land-use requests (stage 6 and `follow()`) are gone, since `CoverLattice.request` loads
    the land-use areas over the same reach (+400 m).
  - **Test** `example/cover-density.test.ts` (3/3): densities sum to the cover where a biome grows the page's trees and
    are 0 elsewhere; per-biome split and stand-ins; the reader reads the lattice without a pool. 115's
    `example/scatter-rules.test.ts` (2/2) passes on the shared helper.
  - **Shots** (`?clean`, WebGPU, same views both sides) in `~/.cache/threejs-worldgen-coord/shots/forest-133/final2/`
    `{before,after}/{vanilla,r3f}/{edge,grassland}.png`: before, trees spread evenly over the grassland slopes; after,
    stands on the rises (forest floor under them) and bare grassland between.
  - **fps** (`demo-shot`, 8 s settle + 5 s, load ~17 of 48 cores, `8cfd8e2e` → this): world.html forest view
    WebGPU 55.2 → 47.9 (2.84 → 5.66 M triangles), world-r3f forest 59.9 → 47.2; WebGL world.html forest 32.9 → 32.9
    (3.26 → 3.37 M), world-r3f 41.0 → 41.2; world.html default 60 → 60; heightfield vanilla / R3F 59.9 → 59.9.
  - **Gate 110** on this: 24/24 (`shots/forest-133/final2/gate`). Two runs before the 115 rebase failed
    `scatter|5km|webgpu` (about 51 fps, main 9–10 ms); on 115's tiles it is 60 fps, main 3.46 ms.
  - **Checks:** biome ci, typecheck, check:manifests clean; `npm test` 972/973 (the WFC timing test "1-point edit
    under 16 ms", load-bound, failed on the base too); check:options failed on `main` since 115 → filed and fixed
    [141](141-check-options-misses-scatter-tilereach.md).
