# 109: Spec — forests from ground to orbit

**Map:** [Forests from ground to orbit](../map.md)

**Type:** spec (PRD)

**Status:** ready-for-agent

**Blocked by:** None for the ground-to-10 km slices. The orbital hand-off, distant-tier lighting and verification gates
follow the defaults under *Open decisions* until [91](91-grilling-altitude-handoff-on-planet.md),
[92](92-grilling-lighting-and-weather-on-distant-forest.md) and [93](93-grilling-forest-verification-shots-and-media.md)
are resolved; slices that depend on them say so.

Synthesised from the map's *Decisions so far* (common 64–70, 72–76) and the research in
`.scratch/common/research/{forest-lod,forest-streaming,creeks,forest-baseline}.md`. Terms follow root `CONTEXT.md`
(forest, woodland, stand, canopy, understory, canopy cover, cover target, cover field, clearing, edge, ecotone,
corridor, treeline, krummholz, creek, pond, marsh, wash, riparian strip, settlement, land use, farmland, wilderness,
woodlot, network).

## Problem Statement

Hills in every demo look bare. No tree draws past 190–360 m, and from 1 km up there are none at all. Beyond the last
tree tier the terrain shows a flat brown ground tint, so forested biomes read as desert from the air and from orbit.
Only 13 of 39 plant species ever spawn; biome spacing and clustering are ignored; nothing clears around roads, rail or
power lines; there are no creeks, ponds or washes; and farmland and settlements do not shape where woods grow. Placing
a 1.5 km ring of trees on the main thread today costs ~10 s plus 2–4 ms per metre of camera travel, so simply raising
distances would break the frame rate.

## Solution

A forest that reads correctly from a person standing in it up to orbit, in every demo built on the shared world path
(`createDemoWorld`, the worldgen gallery and `world.html`) and on the planet demos, at ≥ 60 fps on WebGPU and ≥ 30 fps
on the WebGL2 fallback (RTX 3070, 1280×720, pixel ratio ≤ 1.5), with one `forestDetail` option to scale it down.

- **Where trees grow** comes from one seeded, terrain-following **cover field** read by every tier: per-biome cover
  targets, moisture, shaded aspect, riparian strips, steep hangers, treeline krummholz, stand sizes, **land use**
  (farmland around settlements, wilderness beyond) and zero-cover **corridors**.
- **How trees draw** is a five-tier ladder with no pops: full mesh ≤ 40 m → ≤ 3k-triangle far mesh ≤ 120 m →
  per-tree octahedral impostors ≤ 1.5 km (≤ 1 km on WebGL2) → rank-thinned, enlarged impostors ≤ 6 km (WebGPU) →
  bumpy canopy shading in the terrain material from a camera-centred cover texture → the same cover baked into the
  planet maps for orbit.
- **What grows** is the biome species mix plus 22 new own procedural generators (38 shrubs and plants, deadfall,
  stumps, saplings), all built on demand; understory density follows canopy light.
- **Water** gets creeks from D8 flow routing in 1 km "creek tiles", with ponds, marshes and dry washes by climate,
  feeding the existing noise rivers.
- **Corridors** come from the shared settlement network (highway 40 m, road 20 m, track 6 m, rail 25 m, power line
  40 m cleared), with culverts, fords and bridges, drawn at every distance.
- **All of it streams** from one shared worker pool building a world-anchored tile pyramid; the main thread only
  writes finished tiles into persistent GPU slabs (≤ 1 ms per frame on WebGPU, ≤ 2 ms on WebGL2, ≤ 256 KB upload
  per frame).

## User Stories

### Viewer: looking at the world

1. As a viewer at ground level, I want to stand inside a forest with a canopy, understory, litter floor, deadfall and
   stumps, so that it feels like a wood rather than trees on a lawn.
2. As a viewer at ground level, I want trees 40–120 m away to stay solid with no visible swap, so that walking does not
   make the forest flicker.
3. As a viewer on a hill, I want forested ridges to stay covered out to 6 km, so that the landscape does not go bald
   past a few hundred metres.
4. As a viewer at 1–10 km altitude, I want forest, grassland and farmland to read as distinct patches with soft
   natural edges and hard human ones, so that the land looks managed and wild in the right places.
5. As a viewer at 10 km and above on the planet, I want forested regions to stay dark green into orbit, so that biomes
   read correctly from space.
6. As a viewer, I want no tier boundary to show as a ring, seam, brightness jump or popping band, so that distance
   detail is invisible.
7. As a viewer, I want distant forested ridges to fade into the same haze as the bare rock and sky around them, so that
   trees never glow or halo against the atmosphere.
8. As a viewer, I want roads, rail lines and power lines to cut visible clearings through forest at every distance, so
   that infrastructure reads from the air.
9. As a viewer, I want creeks winding down valleys with riparian strips of different trees along them, so that water
   shapes the vegetation.
10. As a viewer in an arid biome, I want dry washes instead of running creeks, so that climate is believable.
11. As a viewer, I want small ponds and marshes in hollows, so that the land has wet spots.
12. As a viewer, I want farmland, hedgerows, olive groves, vineyards, rangeland and plantations around settlements
    according to biome, so that people visibly use the land.
13. As a viewer, I want a treeline with stunted krummholz above it, so that mountains look right.
14. As a viewer, I want beech, maple, fir, redwood and pine (and the other unplaced species) to appear where their
    biomes call for them, so that forests vary across the world.
15. As a viewer, I want the forest to keep its frame rate while I fly at 100 m/s, so that exploration stays smooth.
16. As a viewer on a laptop, I want a lower `forestDetail` setting that keeps the look but trims distance and density,
    so that I can still hit 30 fps.
17. As a viewer on a browser without WebGPU, I want the WebGL2 fallback to still show forests to the horizon with an
    earlier canopy-shading ramp, so that the world is not bare there.
18. As a viewer looking at a city, vehicle or fauna demo, I want the same forests around it, so that every demo shares
    one believable world.
19. As a viewer of the worldgen gallery, I want placed assets shown in the shared forested world with the forest
    cleared around them and along the inspection sightline, so that I can see each asset clearly in context.

### Developer: using the packages

20. As a developer, I want `world.coverAt(x, z)` to return canopy cover in 0–1 with the same value on every worker and
    tier, so that placement, canopy shading and planet bakes agree.
21. As a developer, I want `world.creekAt(x, z)` to return creek presence, width, depth, flow direction and wetness, so
    that terrain carving, water ribbons, scatter clearing and riparian species read one source.
22. As a developer, I want `corridorAt(x, z)` to return the cleared width and corridor type from the settlement
    network, so that cover, scatter and drawing agree on clearings.
23. As a developer, I want biome tables to define each biome's species mix and cover target as data, so that adding a
    species does not mean writing a density closure.
24. As a developer, I want `forestDetail: 'low' | 'medium' | 'high' | 'ultra'` to scale tier distances and density by
    documented factors, so that I can trade quality for speed with one option.
25. As a developer, I want every cover, creek, corridor and land-use rule exposed as parametric options with realistic
    defaults, so that I can tune or disable each one (common 12).
26. As a developer, I want all generators seeded and free of `Math.random`, so that the same seed gives the same world
    on every machine and worker (common 13).
27. As a developer, I want a plain three.js API first and an optional R3F wrapper, so that I can use either (common 14).
28. As a developer, I want `scatter.query()` to keep working on demand, so that gameplay code can still ask what is at a
    point.
29. As a developer, I want impostor bakes cached in IndexedDB and baked lazily per species in range, so that reloads
    are fast and GPU memory stays in budget.
30. As a developer, I want terrain, lattices, creeks, scatter and city regions to share one worker pool with key-affine
    caches, so that work is not duplicated and cores are not oversubscribed.
31. As a developer, I want tiles keyed by world-anchored coordinates (and cube face on the planet), so that the same
    tile builds identically regardless of where the camera came from.
32. As a developer, I want terrain edits to invalidate only the affected tiles through `onChange(region)`, so that
    weathering and erosion keep forests consistent.
33. As a developer, I want the settlement network built per region with a halo and local rules, so that it streams to
    the planet without a disc-wide pass.
34. As a developer, I want demos to default to one city (~500k), 2 towns, 20 villages, ~150 hamlets and ~450 farmsteads
    near the start, so that every demo shows land use out of the box.
35. As a developer, I want the hydrology routing primitives in `threejs-heightfield`, re-exported from water, so that
    biomes can use them without a circular dependency.

### Maintainer: keeping it honest

36. As a maintainer, I want a fixed reference shot list (ground, 1 km, 10 km, 100 km, orbit; the four gallery views;
    `world.html` coast and forest valley; city, vehicles and fauna demos) captured on WebGPU and WebGL2, so that every
    forest PR is compared against the same views.
37. As a maintainer, I want an automated gate that fails a PR below 60 fps WebGPU / 30 fps WebGL2 or above the
    main-thread and upload budgets, so that regressions are caught before merge.
38. As a maintainer, I want seam checks at tier boundaries, tile edges and cube-face edges, so that cracks are caught.
39. As a maintainer, I want zero console and GPU validation errors on every gated page, so that broken pipelines never
    pass as "fast".
40. As a maintainer, I want the "Forest cover" docs in the biomes README and landing page to match the shipped defaults
    and drop the "planned" label when the cover field ships, so that docs never promise what is not there.

## Implementation Decisions

- **Order of delivery:** LOD tiers and the cover field first (they fix bare hills), then corridors, creeks, flora
  diversity, then the orbital hand-off and landing media.
- **Cover field (biomes):** one pure, seeded function `coverAt` with cached terms, combining the per-biome cover target
  (e.g. deciduous 85 %, taiga 75 %, grassland 15 %, steppe 5 %), moisture, shaded aspect, 20–80 m riparian strips,
  steep hangers in open biomes, treeline krummholz, stand size 0.5–200 ha, land use (farmland inside each
  settlement's farming radius on the best land; wilderness at the biome target elsewhere) and corridors as a
  zero-cover term. Soft noise edges for natural boundaries, hard edges for human ones. Biome tables are the species
  mix; every species is built on demand. The cover field is evaluated on 16 m (L0) and 32 m (L1) world-anchored
  lattices shared with creek tiles, written to a camera-centred cover texture for T4, and baked into the planet maps.
- **Tier ladder (trees + scatter):** T0 full mesh ≤ 40 m; T1 ≤ 3k-triangle far mesh ≤ 120 m; T2 per-tree octahedral
  impostors ≤ 1.5 km (≤ 1 km WebGL2) with darker floor contact shade; T3 rank-thinned impostors ≤ 6 km on WebGPU,
  keeping rank < (1.5 km/d)², crowns widened by the inverse square root, height ≤ ×1.5; T4 bumpy Bruneton canopy
  shading in the terrain material with ~1.0–1.2× relief, ramping in early (600–1,400 m) on WebGL2; T5 cover baked
  into the planet maps. Dithered crossfade between T0 and T1; T2/T3 share draw and material so they cannot seam.
  Bases sink and use exact height where slope > 0.45. Tier selection depends only on camera distance (common 105).
- **`forestDetail`:** scales `(t2Dist, t3Dist, density)` — low (0.55, 0, 0.55), medium (0.80, 0.65, 0.80), high
  (1, 1, 1), ultra (1.25, …) per the common 66 prototype; demos pick a default per backend.
- **Streaming (biomes, scatter, trees, city):** a shared `WorldWorkers` pool with a generic job protocol,
  dependency-ordered jobs and key-affine, size-limited caches. It builds a world-anchored tile pyramid: 16/32 m cover
  lattices, 64 m near scatter tiles, 256 m T2 tiles, 1 km T3 tiles, 1 km creek tiles (512 m halo), and settlement
  network H3 region tiles (~12 km, one-ring halo) with a ~2 km trunk level for highways, rail and power lines.
- **GPU path:** persistent per-species slabs with a tile-range allocator and per-tile update ranges (no full refresh);
  WebGPU compute culling with indirect draws; WebGL2 per-tile culling and range compaction. All groups of a tile read
  one height lattice instead of sampling terrain per group.
- **Data-only layer specs (scatter, trees):** placement rules and named density specs that a worker can rebuild;
  geometry and materials stay on the main thread. Trees expose each species' LOD constant so tiles can be assigned to
  tiers per species.
- **Creeks (heightfield, biomes, water, scatter):** routing primitives (depression fill, flow receivers, accumulation,
  outlet mask, running-minimum bed with max breach) move to heightfield and are re-exported by water. Biomes owns the
  creek tile cache, `creekAt`, band-limited carving in `sampleAt`, a wetness climate term, the riparian cover term
  and planet face lattices. Size from catchment, clamped at 0.25 km². Deep pits become ponds inside one tile core,
  else marsh; arid biomes get dry washes; semi-arid biomes run only their larger creeks; noise rivers stay, with their
  surface falling monotonically where creeks join. Water draws creek ribbons with the flow material and supports
  creeks in `waterAt`. Scatter clears channels and weights bank and riparian species.
- **Corridors and settlements (city):** the shared settlement network is the only corridor source in every demo and on
  the planet. Cleared widths: highway 40 m, road 20 m, track 6 m (closed canopy over it), rail 25 m, power line 40 m of
  grass and low scrub. Roads, rail and pylons drawn everywhere; culverts and fords on creeks, bridges on rivers.
  Population and networks become tile-able (local rules, RNG-based planning, ellipse-bounded A*, link ownership by
  region) and expose a segment hash for `corridorAt` usable inside workers. One local road plan (proximity graph)
  everywhere; counts are average densities ±25 %.
- **Flora (trees):** 22 new generators by niche (forest floor, understory, edge, clearing/corridor, riparian, dry/high),
  a shared option set per generator, deadfall, stumps and a sapling age option. The 7 unplaced species are placed.
  Understory density follows light under canopy cover. Forest floor is a litter/duff/moss ground material plus near
  pieces. Impostor bakes are lazy, per species in range, cached in IndexedDB, atlas size by tree height.
- **Gallery (worldgen):** drops its own flora and omits nothing; adds an asset layer that clears around placed assets
  and along the inspection sightline; four fixed gallery views join the reference shots.
- **Budgets:** main thread ≤ 1 ms/frame WebGPU, ≤ 2 ms WebGL2; ≤ 256 KB GPU upload per frame; ~0.1 worker core at
  100 m/s; ≈ 290 MB GPU on WebGPU, ≈ 110 MB on WebGL2.
- **Docs:** biomes README "Forest cover" and the biomes landing page stay in sync with shipped defaults; "planned"
  label dropped when the cover field ships.

### Open decisions (defaults until the grillings close)

- **Orbit hand-off (91):** default — cover baked into the planet map's free albedo alpha (biomes 79) gives distinct
  dark-green canopy vs grassland/farmland from orbit; live T4 blends into the baked cover between 10 and 30 km.
  Scatter, lattice and creek tiles stitch across cube-face seams (no fade). No 64 m creek level: riparian cover rides
  the 32 m texture and the planet bake. Far scatter tiles use one tangent frame per tile.
- **Distant lighting (92):** default — T2/T3 impostors carry baked canopy AO and wrap lighting and darken the floor
  under stands; no shadow-map casting beyond the near cascade. T2–T4 use the exact aerial-perspective curve of
  terrain and sky. Snow and wetness reach all tiers through the cover/canopy shading; wind sway stops at T1. Night:
  darkened canopy with sky/moon ambient; settlement lights visible through corridors.
- **Verification (93):** default — the shot list and gates in user stories 36–39; landing thumbnails and OG cards for
  biomes, trees, scatter, worldgen and the world demo recaptured in the final slice.

## Testing Decisions

- **Good tests check external behaviour:** what a world query returns for a seed and position, what a tile build
  produces, what a page renders and how fast — never private helpers or internal data layouts.
- **Seam 1 — world queries and tile builds (node, deterministic):** `coverAt`, `creekAt`, `corridorAt` and the tile
  builders, tested through the public world/scatter/city APIs with fixed seeds: same value across workers and repeated
  builds; identical values on both sides of tile edges and cube-face edges; cover targets met within tolerance per
  biome over a large sample; corridors return zero cover at their cleared width; creeks are monotone downstream and
  join rivers; land use respects farming radius; no `Math.random` (existing `scripts/no-runtime-random.test.mjs`).
  Prior art: the biomes, scatter and city `packages/*/test/*.test.ts` suites, and the creek seam measurements in
  `research/creeks.md`.
- **Seam 2 — demo pages in a headless browser:** the reference shot list captured on WebGPU and `?webgl`, with fps,
  main-thread ms per frame, GPU ms per frame, upload bytes per frame and console/GPU errors recorded per view. Gate
  thresholds as in user stories 37–39. Prior art: the screenshot harness and `window.__DEMO_SHOT__` hooks
  (`example/shared/demo-shot.ts`), the forest baseline (common 65) and the demo perf harness from common 106; GPU
  captures run one at a time under the shared GPU lock.
- **Modules tested:** biomes (cover field, creek tiles, worker pool), heightfield (routing primitives), scatter (tile
  pyramid, slabs, `query()`), trees (generators are seeded and within triangle budgets per tier), city (tile-able
  network, `corridorAt`), water (creek ribbons via `waterAt`), plus the page gates.

## Out of Scope

- CC0 or photogrammetry vegetation.
- Fauna in forests, forestry or logging, wildfire simulation, real-world GIS data.
- Replacing the noise rivers with routed rivers (biomes 88).
- General demo performance outside forests (common 106 and its children).

## Further Notes

- Tier costs measured on a 3070, per 10k trees: T0 94 ms GPU, today's T1 28 ms, T2 impostor ≈ 0 (≤ 0.7 ms at
  1.5 km). The binding risk is CPU streaming and culling, not GPU triangles — prioritise culling, the ≤ 3k-triangle
  T1 and streaming over cutting impostors.
- The prototype for the far-field look is archived on `prototype/forest-lod-66` (`5f1df8b`): 59.8 fps WebGPU /
  33.2 fps WebGL2; compute + indirect culling took 400k → 35.6k instances (5.0 ms submit).
- Current demo performance is already under the floor on many pages (common 106); forest work must be measured against
  each page's own baseline, not only the 60/30 fps absolute.
