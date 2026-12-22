# 125: Floor and understory flora

**Status:** resolved
**Blocked by:** [112 — Cover field v1](112-cover-field-v1.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Add forest-floor and understory generators from the spec. Understory is dense where the canopy lets light through and sparse under closed canopy. Add the litter, duff and moss floor material, plus deadfall, stumps and saplings.

## Acceptance

- [x] Each new generator has a gallery entry and a test for its triangle budget
- [x] Understory density follows canopy light (rule and biome tables here; placement [138](138-place-understory-by-canopy-light.md))
- [x] The forest floor uses the litter/duff/moss material inside stands
- [x] Gate 110 passes

## Comments

- **2026-12-13** — Unblocked by 112 (done on main, `e1342b64`). Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-13** — Generators: deadfall, stump, fungi and forestHerb (forest floor; new `TreeKind`s `log`, `stump`,
  `fungi`, `herb` in `packages/trees/src/floor.ts`) and hazel, rhododendron, bilberry, treeFern, tropicalHerb and
  understoryPalm (understory presets); saplings are `TreeParams.age` < 1 on colonization species (`youngTree`), decay
  is `age` on deadfall and stumps. Each has a worldgen gallery entry (`floraAssets()` from threejs-trees,
  `gallery.html?focus=trees/<id>`, plus `trees/sapling`) and a triangle-budget test (`packages/trees/test/floor.test.ts`:
  full mesh, e.g. deadfall 260, fungi 480, rhododendron ~10k triangles; far mesh ≤ 3000; plus decay, sapling and
  determinism checks). Gallery shots for all 11 at 58–60 fps on WebGPU (fungi, understoryPalm and sapling first read
  28/20/13 fps at load average 177; re-measured 59.8/59.8/60).
- **2026-12-13** — Floor: chunks up to 160 m carry a `forestFloor` attribute (the biome's new `floor` tone, turning to
  moss on wet ground, and the canopy cover from `coverAt` on the 16 m lattice); the terrain material blends that
  litter/duff/moss over the soil inside stands and fades it out by 240 m. Chunk tests: cover equals `coverAt` at lattice
  vertices, within 0.03 on a planet, 0 on far chunks, skirts copy it. Near chunks build 2–3.5 ms slower (on workers).
  Ground shots at the gate views now show dark leaf litter and duff with mossy patches under the stands (was green
  grass). The attribute is not named `floor`: a vertex input with that name shadows WGSL's `floor()` and the terrain
  shader fails to compile.
- **2026-12-13** — Understory light: `canopyLight(cover)` and `understoryDensity(cover, niche)` (threejs-biomes
  `cover.ts`, tested) and `BiomeDef.understory` (species with a `shade`, `shrub` or `edge` niche) for the deciduous,
  temperate rainforest, taiga, jungle and dry forest biomes. Not placed on the pages yet: the scatter pages' cover and
  density code belongs to 133 until it lands, so placement moved to [138](138-place-understory-by-canopy-light.md).
  Near floor pieces (branches, cones, leaf clumps) are [139](139-near-forest-floor-pieces.md); vigour, wind and season
  on the new generators are trees no-milestone 06.
- **2026-12-13** — Gate 110 (`--base` on the branch's dev server): WebGPU 12/12 views at 60 fps (scatter ground main
  thread 7.53 ms against the 8.54 ms baseline), WebGL 12/12 at 60 fps, no regressions flagged. A first full run at load
  average 50–66 flagged dips on three scatter WebGPU views that the re-run did not reproduce. `npm test` 961/961.
- **2026-12-13** — Understory placed by canopy light on the scatter pages ([138](138-place-understory-by-canopy-light.md),
  resolved): under closed canopy within 45 m forestHerb 419, fungi 12, deadfall 6, stumps 2, hazel 9, saplings 3; at a
  clearing edge hazel 5 and a sapling; none on open grassland. Tests `example/cover-density.test.ts:92`,
  `example/scatter-rules.test.ts:91`. Gate 110 24/24 at 58.7–60 fps. Last open box, so resolved.
