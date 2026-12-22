# 123: Corridors and land use

**Status:** done
**Blocked by:** [112 — Cover field v1](112-cover-field-v1.md), [122 — Settlement network in tiles](122-settlement-network-in-tiles.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Cover clears along corridors at their stated widths. Settlements get a farming radius with a farmland mix per biome (fields, pasture, orchards).

## Acceptance

- [x] Corridors show a cleared strip of the right width in shots
- [x] Farmland surrounds settlements; the mix changes with biome
- [x] Trees and understory respect the clearings
- [x] Gate 110 passes

## Comments

- **2026-12-13** — Claimed by a delegated agent from the forest coordinator (own worktree, pushes to `main`).
- **2026-12-13** — Code on `main`: `20edd619` (biomes), `5411d98e` (city), `b8c3be2f` (demo), `ce859cab` (README),
  `d66ba53d` (farmland mesh size).
  - **How it enters the cover.** `World.landUse` (a `LandUse`: `at(x, z) → { cleared, farming }`, plain `data`,
    optional `request`) is injected; biomes does not import city. `coverAt` zeroes cover where `cleared` (open
    corridors within width/2: highway 40, road 20, rail 25, power line 40 m; tracks keep their canopy) and replaces the
    wild cover on farmed parcels (`farmlandAt`: 160 m world-anchored parcels split into strips; farmed by the
    settlement's pull × the biome's `farmland` share × slope/water; kind from the biome mix; fields 0, pasture 0.04,
    orchard 0.4 cover). Workers rebuild it from `data` via `setLandUseFactory` (threejs-city's worker registers
    `landUseFactory`); `CoverLattice` shares it with its world and awaits `landUse.request` with its tiles.
  - **City side.** `SettlementLandUse` reads 1 km areas (corridor segments + settlements with built and farming
    radii, `farmR = clamp(sqrt(2500 m² × pop / π), 350, 5000)` past the built edge) built as `city.landUse` pool jobs
    on the main thread and in place in workers, same code, same values. `clears(x, z, tall)` is the exact-edge mask
    for scattered plants. `FarmlandTiles` draws fields/pasture/orchard grass with the farm field mesh and material,
    512 m squares on a 20 m grid as `city.farmland` jobs, one mesh per frame (116–230 KB each on the demo globe).
  - **Demos.** `createDemoWorld` sets `world.landUse` (same population as its `NetworkTiles`), masks its background
    trees with `clears`, loads areas as the camera moves, draws `FarmlandTiles` (`__DEMO_FARMLAND__` for captures).
    The scatter pages' `createVegDensity` (vanilla and R3F share it) masks trees and understory with `clears`.
  - **Tests** (`packages/city/test/land-use.test.ts`): `coverAt` is 0 inside every open corridor within 30 km at 0,
    0.45 w and w/2 − ε and exactly the wild value just outside (highway, road, rail and power line all seen);
    every farmed point lies within its settlement's radius + farming radius, parcels are one kind, wild points keep
    the wild value (> 500 farmed points, fields and pasture); the mix follows biome (grassland fields > 50%, savanna
    more pasture, mediterranean and jungle more orchard); pool-built cover tiles with land use equal this thread's.
    Biomes + city + no-runtime-random: 192/192.
  - **For 133.** Its cover-driven `createDemoWorld` helper should keep the `landUse.clears(x, z, tall)` mask for
    trees *and* shrubs/understory (the 16 m lattice blurs a 20 m road), and its `CoverLattice.request` already loads
    the land-use areas, so the `follow()` request added here can go once 133's lattice follows the camera.
  - Open: shots (road, rail, power line; farmland in two biomes; vanilla and R3F) and gate 110. The GPU lock queue
    was ~14 deep; first acquisition timed out after 30 min, re-queued.
- **2026-12-13** — Shots, gate and fixes; all boxes ticked. More code on `main`: `762cb473` (city uniforms fix + test),
  `13a81448` (demo background trees on farmland at its cover). Shots (coordinator cache, `forest-123/`), `worldseed=11&sun=28,50`:
  - **Corridors** (scatter page, vanilla `vanilla/` and R3F `r3f/`): road `road-aerial`/`road-ground` (2434, −7796,
    dry forest), rail `rail-aerial`/`rail-ground` (16572, −5968, deciduous), power line `powerline-aerial`/`powerline-ground`
    (2018, −8622). Each shows a hard-edged strip at its width; trees and understory stop at the edge; grass stays under
    the power line. `createDemoWorld` pages (`demo-world/`, `demo-world-r3f/`): road-aerial, road-ground, background trees
    set back from the road.
  - **Farmland** (`vanilla-fixed/`, `r3f/`, `demo-world*/`): temperate (−2250, −3750) reads as green pasture and grain
    strips with tramlines and headland edges, trees only on pasture/orchard parcels; mediterranean (11250, 3750) as
    dry-grass fields in scrub; `farm-orchard` (−1200, −11700, 69% orchard by area) as green parcels with scattered trees.
    The Node tests carry the per-biome mix numbers (grassland fields > 50%, savanna more pasture, mediterranean and jungle
    more orchard).
  - **Gate 110:** 24/24 in 271 s, 60 fps everywhere, 0 errors (`forest-123/gate/results.json`). Against the baseline:
    main-thread time equal or lower (WebGPU ground 5.48 vs 6.97 ms, WebGL ground 7.21 vs 14.63 ms); uploads unchanged
    except 5km +20 KB (407.2 vs 387.1 KB: farmland squares stream below 8 km); GPU memory +16–42 MB (480–514 vs
    438–484 MB). Farmland meshes near the gate camera total ≤ 1.8 MB (88 squares, 44 with fields), so most of that GPU
    rise is not this ticket: common 125's floor material, understory generators and saplings landed after the baseline.
    No A/B run; baseline not re-recorded.
  - **Bug fixed on the way.** The farm fields showed black blotches: `createCityUniforms` built its weather uniforms with
    `new Vector4()`, which is (0, 0, 0, 1) — fully damaged — so `weatherSurface` drew holes and cracks until weather
    was set. They now start at (0, 0, 0, 0); test in `buildings-facades.test.ts`. Pages that set weather are unchanged.
  - **Background trees on `createDemoWorld`** don't follow the cover field yet (133), so pasture and orchard parcels grew
    full woodland. Until 133 lands, tall-tree density there is scaled by the parcel's cover (`farmShare`). **For 133:**
    drop `farmShare` once trees follow `coverAt` (it already includes farmland), keep the `clears` mask, and drop the
    `follow()` land-use request once 133's lattice requests areas itself.
  - **Limits, not bugs.** Orchards are scattered trees at 40% cover, not planted rows. Hedgerows and urban/suburban cover
    stay *planned* in the biomes README. The pale ground ~17 km from the origin seen in `rail-ground` is [common 140](140-white-ground-band-far-from-the-demo-origin.md).
  - Checks: biomes + city + no-runtime-random 195/195, `tsc --noEmit` clean, biome clean on changed files (two older warnings in `demo-world.ts`).
