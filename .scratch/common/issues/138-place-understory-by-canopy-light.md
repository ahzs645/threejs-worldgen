# 138: Place understory and forest-floor flora on the forest pages by canopy light

**Status:** resolved
**Blocked by:** [133 — Demo world background trees follow the cover field](133-demo-world-trees-follow-cover.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Split from [125 — Floor and understory flora](125-floor-and-understory-flora.md):
125 landed the generators, the floor material and the density rule; placing the plants waits on 133, which owns the
cover-to-density code of `example/scatter/shared/scatter-scene.ts` and `example/shared/demo-world.ts` until it lands.

What exists: `canopyLight(cover)` and `understoryDensity(cover, niche)` in threejs-biomes (`cover.ts`) give how densely
`shade` plants, `shrub`s and `edge` pioneers grow under a canopy cover (full shade layer under closed canopy, shrubs
densest at medium cover, pioneers at edges and clearings, nothing on open land). Each forest biome lists its plants in
`BiomeDef.understory` (threejs-trees species with a niche; `'sapling'` means young trees of the biome's canopy
species, `youngTree` / `TreeParams.age` < 1). The scatter pages place them (see Comments); `createDemoWorld` and the
world showcase do not yet ([148](148-understory-on-demo-world-and-showcase.md)).

## Acceptance

- [x] The scatter pages (vanilla and R3F) place every `BiomeDef.understory` species with density = biome weight ×
      entry probability × `understoryDensity(cover, niche)`, reading cover through 133's shared helper (no copy)
- [x] Saplings draw young trees (`age` < 1) of the canopy species at the point
- [x] Ground shots show a shade layer (herbs, deadfall, stumps, fungi; bilberry in taiga) under closed canopy, shrubs
      and saplings crowding edges and clearings, and none of them on open grassland
- [x] Gate 110 passes
- [x] 125's "Understory density follows canopy light" box ticked with this evidence

## Comments

- **2026-12-13** — Filed from 125 (133 had not landed on `main` when 125's other parts were pushed).
- **2026-12-13** — Unblocked by 133 (resolved on main, `1f47a594`). Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-13** — Placed on both scatter pages. `createUnderstoryDensity` in `example/shared/cover-density.ts` (133's
  helper, extended, no copy) gives each `BiomeDef.understory` species biome weight × entry probability ×
  `understoryDensity(cover, niche)`; `'sapling'` splits over the biome's canopy species (`saplingOf`, through 133's
  stand-in mapping) and draws them as young trees (`age` 0.2: oak, beech, spruce, birch). The `veg` worker rule routes
  understory names through it (nothing on creek wash, less on marsh). Tests: `example/cover-density.test.ts:92`
  (closed canopy herb = entry probability, shrub and edge factors, 0 on open land and grassland, half weight → half,
  oak sapling share via its stand-in, bilberry in taiga, spacing factor), `example/scatter-rules.test.ts:91` (worker
  tiles grow herbs under the canopy). Fixed on the way: `createVegetationLayers` sized young trees (LOD distances,
  shadows) like the mature tree (328.7 m vs 86.8 m impostor end; `packages/trees/test/trees.test.ts:1066`). Ambient
  grass and the steppe fallback flora (sagebrush, rabbitbrush, bunchgrass, savannah grass, creosote, yucca) now thin by
  `canopyLight`, so the floor layer shows under closed canopy.
  Live counts within 45 m (vanilla and R3F equal, WebGPU and WebGL): deep forest `cam=0,1.2,544,-24,0.4,566` forestHerb
  419, fungi 12, deadfall 6, stump 2, hazel 9, saplings 3 (beech 2, oak 1); clearing edge `cam=-992,1.6,420,-930,2.5,446`
  hazel 5, sapling 1, herbs 21; open grassland `cam=150,1.7,-20,230,2,-60` none. Bilberry is taiga only and seed 11's
  globe has no taiga, so it is evidenced by the unit test. Shots: `~/.cache/threejs-worldgen-coord/shots/forest-138/final/`.
  fps (WebGPU, before → after): deep 59.9 → 60, edge 59.9 → 59.9, open 59.9 → 60, R3F deep 60 → 60; WebGL deep 44.9 →
  47.3, ground 57.3 → 60.
  Gate 110 (`--only scatter`, on main `7b816de4`'s re-recorded baseline): first 21/24, vanilla WebGL GPU memory over
  (505 MB vs 498, +110 MB from the 14 species' 512 px impostor bakes). The understory now bakes at half the atlas size
  (256 px, its own `createVegetationLayers` call): 24/24, 58.7–60 fps everywhere, ground main thread 4.95 ms WebGPU /
  6.62 ms WebGL (baseline 4.38 / 6.94), GPU 490 / 425 MB (baseline 441 / 391). `npm test` 1000/1000.
  `createDemoWorld` and the world showcase are left for [148](148-understory-on-demo-world-and-showcase.md).
