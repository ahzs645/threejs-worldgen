# Map: Forests from ground to orbit

Wayfinder map for [63: Forests — distance-LOD forest cover, creeks, corridors and flora diversity](issues/63-forests-distance-lod-forest-cover-creeks-corridors-and-flora-diversity.md).
Open tickets are not listed here; they are the open `**Map:** common/map.md` tickets in `issues/` (frontier = open,
unblocked, unclaimed, first by number wins).

## Destination

A locked **spec** for forests in threejs-worldgen — LOD tiers and distances from ground to orbit, forest cover rules,
road/power-line corridors, creeks, the new species list, the perf budget split and the verification shot list —
ready for `/to-spec` to turn into implementation tickets for the agent pool.

**Spec written (2026-12-13):** [109: Spec — forests from ground to orbit](issues/109-spec-forests-from-ground-to-orbit.md).
Grillings 91–93 are still open; the spec carries defaults for them until they close.

## Notes

- **Scope:** everywhere — every demo built on the shared world path (`createDemoWorld`, `gallery.html` moved onto it,
  `world.html`) **and the planet demos, with trees reading correctly from high altitude and orbit.**
- **Perf floor:** forests may not drop any demo below **60 fps on WebGPU** or **30 fps on the `?webgl` fallback**
  (RTX 3070, 1280×720, pixel ratio ≤ 1.5). A parametric forest-detail option scales it down.
- **Order:** forest LOD tiers + forest cover first (they fix the bare hills), then corridors, creeks, flora diversity.
- **Models:** every new tree/shrub/plant is our **own procedural, parametric, seeded** generator in `packages/trees`
  — no CC0 scans or downloads (same rule as livestock, common 36).
- **Repo rules apply:** parametric options with optional realism (common 12), no `Math.random` (common 13, enforced by
  `scripts/no-runtime-random.test.mjs`), plain three.js first + optional R3F, instancing/buffer geometry (common 14),
  no jaggies or sparkle (common 19).
- **Docs:** the forest-cover terrain rules (common 67) are published in `packages/biomes/README.md` ("Forest cover")
  and on the biomes overview page (`landing/packages/biomes.mjs`, planned row). Both are marked planned until the
  cover field ships. The spec must keep them in sync with the defaults that ship, and drop the planned label then.
- **Skills:** `/grilling` + `/domain-modeling` for HITL tickets (write settled terms — forest, stand, canopy, corridor,
  creek — to a root `CONTEXT.md` as they resolve); `/prototype` for prototype tickets; research assets go in
  `.scratch/common/research/`.
- **Facts at charting time (2026-12-08):** no tree draws past 190–360 m (`demo-world.ts:1028`, `gallery.ts:909`,
  trees `layers.ts:127` scales the last LOD by tree height); impostors are off by default; nothing stands in beyond
  the last tier (no canopy layer, terrain shows brown `groundTint`); the demo builds 13 of 39 plant species (beech,
  maple, fir, redwood, pine never spawn); biome `spacing`/`cluster` are ignored; `generateNetworks`
  (`packages/city/src/population-network.ts`) already yields world-level highway/road/track/rail/powerline polylines
  but nothing clears vegetation along them; creeks have no size class and flow hydrology does not run in
  `createDemoWorld`.

## Decisions so far

<!-- one line per closed ticket -->
- [Research: how to render forests from ground to orbit](issues/64-research-far-field-forest-representation.md) — mesh ≤40 m → ≤3k-tri far mesh ≤120 m → octahedral impostors ≤1.5 km → rank-thinned impostors ≤6 km → forest-cover canopy shading in the terrain material → same cover baked into planet maps; the binding risk is CPU streaming/culling, not GPU triangles
- [Research: creek networks in infinite and planet worlds](issues/69-research-creek-networks-in-infinite-worlds.md) — "creek tiles": D8 flow routing per 1 km tile on a world-anchored 16 m lattice with a 512 m halo (seams measured 100 % mask/direction, 99 % size), in workers, outlets = sea + noise rivers, size from catchment clamped at 0.25 km²; biomes owns the cache, `creekAt`, carve and riparian cover term, water draws creek ribbons, scatter clears channels; a coarser 32 m level carries riparian cover to ~8 km
- [Grilling: where forests grow and how dense](issues/67-grilling-forest-cover-rules.md) — per-biome cover targets (deciduous 85%, taiga 75%, grassland 15%, steppe 5% …) realised by a seeded terrain-following cover field (moisture, shaded aspect, 20–80 m riparian strips, steep hangers in open biomes, treeline krummholz, 0.5–200 ha stands); soft natural edges, hard human ones; biome tables are the species mix, all species built on demand; terms in root CONTEXT.md
- [Grilling: road and power-line corridors through forest](issues/68-grilling-road-and-power-line-corridors.md) — the shared settlement network is the only corridor source, in every demo and streamed to the planet; cleared widths highway 40 m, road 20 m, track 6 m (closed canopy), rail 25 m, power line 40 m of grass and low scrub; corridors are a zero-cover term in the cover field so every tier shows them; roads, rail and pylons drawn everywhere; culverts and fords on creeks, bridges on rivers
- [Grilling: which shrubs and plants to add](issues/70-grilling-shrub-and-plant-diversity.md) — 22 new own generators by niche (forest floor, understory, edge, clearing/corridor, riparian, dry/high) → 38 shrubs and plants plus deadfall, stumps and a sapling age option; the 7 unplaced species all placed; understory density follows light from canopy cover; floor = litter/duff/moss ground material plus near pieces; shared option set per generator
- [Grilling: creek character — ponds, dry washes and the river hand-off](issues/72-grilling-creek-character-ponds-washes-and-rivers.md) — deep pits become small ponds inside one tile core, else marsh; arid biomes get dry washes, semi-arid ones run only their larger creeks; noise rivers stay but their surface falls monotonically where creeks join
- [Grilling: clearings around settlements and farms](issues/73-grilling-clearings-around-settlements-and-farms.md) — farmland is the best land within each settlement's farming radius, the rest is wilderness at its biome cover target; demos default to 1 city (~500 k), 2 towns, 20 villages, ~150 hamlets, ~450 farmsteads; farmland mix per biome (hedgerowed fields, hay meadows, olive groves and vineyards, grain and rangeland, plantations, oasis strips); land use is a cover-field term read by every tier
- [Grilling: moving the worldgen gallery onto the shared world path](issues/75-grilling-gallery-migration-onto-the-shared-world.md) — the gallery drops its own flora and omits nothing: shared forests, corridors, creeks and settlements, plus an asset layer that clears around placed assets and the inspection sightline; four fixed gallery views join the reference shots
- [Research: streaming and build budget for forests and the settlement network](issues/74-research-streaming-and-build-budget-for-forests-and-networks.md) — one shared worker pool builds a world-anchored tile pyramid (16/32 m cover lattices, 64 m near, 256 m T2, 1 km T3 scatter tiles) and the settlement network as H3 region tiles with a halo and local rules; the main thread only writes tiles into persistent GPU slabs, culled by compute + indirect draws on WebGPU and per tile on WebGL2; budget ≤ 1 ms main thread (≤ 2 ms WebGL2), ≤ 256 KB upload per frame, ~0.1 worker core at 100 m/s, ≈ 290 MB GPU (≈ 110 MB WebGL2)
- [Grilling: settlement network built in tiles](issues/76-grilling-settlement-network-in-tiles.md) — counts are
  average densities (±25%) with demos starting near a city; one local road plan (proximity graph) everywhere.
- [Task: forest baseline — reference shots, fps and per-tier cost](issues/65-task-forest-baseline-shots-and-cost.md) — trees stop at 190–360 m and 0 draw from 1 km up; GPU per 10k trees (3070, WebGPU): T0 94 ms, today's T1 28 ms, T2 impostor ≈ 0 (≤ 0.7 ms at 1.5 km); un-culled T1 is today's cost, and the 1.5 km ring costs ~10 s main-thread placement + 2–4 ms refresh per metre, so spend on culling, ≤3k-tri T1 and streaming, not on fewer impostors
- [Prototype: far-field forest look (stand impostors + canopy shading)](issues/66-prototype-far-field-forest-look.md) — Variant B locked (T2 per-tree impostors ≤1.5 km [≤1 km WebGL2] → rank-thinned T3 ≤6 km [WebGPU] → bumpy Bruneton canopy T4 with stronger ~1.0–1.2× relief, darker floor contact shade under T2, and early 600–1,400 m WebGL2 T4 ramp; `forestDetail` low/medium/high/ultra); 59.8 fps WebGPU / 33.2 fps WebGL2; Q3 camera-centred cover texture beats vertex attrs (78.3 ms strip vs 678.8 ms churn), Q4 sink bases + exact height for slope >0.45, Q5 compute+indirect culled 400k → 35.6k (5.0 ms submit); throwaway archived on `prototype/forest-lod-66` (`5f1df8b`)

## Not yet specified

<!-- All previously sketched fog graduated to tickets 91–93; remaining fog surfaces as they resolve. -->

## Out of scope

- CC0 / photogrammetry vegetation (scatter #80's CC0 path) — ruled out by the own-procedural-models decision.
- Fauna in forests, forestry/logging or wildfire simulation, real-world GIS data.
- Replacing the noise rivers with routed rivers ("big creeks" from the coarse routing levels) — beyond a forest spec;
  a later, separate effort (decided in [Grilling: creek character](issues/72-grilling-creek-character-ponds-washes-and-rivers.md);
  filed as biomes 88).
