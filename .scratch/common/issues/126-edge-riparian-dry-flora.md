# 126: Edge, riparian and dry flora

**Status:** resolved
**Blocked by:** [125 — Floor and understory flora](125-floor-and-understory-flora.md), [120 — Creek tiles](120-creek-tiles.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Add the edge, clearing, riparian and dry/high generators. Place the 7 species that are currently not placed anywhere.

What exists now: 12 presets on the existing generators (threejs-trees `species`, each with a gallery entry):
bramble, hawthorn, gorse (edge and hedge); bracken, fireweed (clearings); willow, alder, sedge (creek banks); maquis,
agave, cushionPlant, cottonGrass (dry and high). threejs-biomes adds the `clearing` understory niche, `BiomeDef.riparian`
(`bank` plants in a creek's riparian strip and marsh, `water` plants on shallow still water), `BiomeDef.orchard` and
`riparianStrip`. The scatter pages (vanilla and R3F) place them through `example/shared/cover-density.ts`
(`createRiparianDensity`, `createOpenDensity`, `createFloraDensity`, and `createCanopyDensity`'s orchard callback).
`createDemoWorld` and the world showcase do not place understory or flora yet ([148](148-understory-on-demo-world-and-showcase.md)).

## Acceptance

- [x] Every generator in the spec's flora list is placed somewhere
- [x] Forest edges and clearings have a distinct edge band
- [x] Riparian species line creeks; dry/high species sit near the treeline and in arid biomes
- [x] Gate 110 passes

## Comments

- **2026-12-13** — From 125: `understoryDensity(cover, 'edge')` (threejs-biomes) is densest at stand edges and in
  clearings (cover ~0.1–0.5) and near zero under closed canopy and on open land; edge flora can join a biome's
  `BiomeDef.understory` with niche `edge`. Placement on the pages is [138](138-place-understory-by-canopy-light.md).
- **2026-12-13** — Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-13** — Done. Commits on main: `f384650a` (trees presets), `cd572bdf` (biomes clearing niche and tables),
  `26e11abb` (scatter-page placement).
  - **Unplaced species → placed.** apple (deciduous/grassland/rainforest edge entry, and `orchard` parcels:
    `createCanopyDensity(…, orchard)` gives a biome's whole share of the cover to its orchard tree inside
    `farmlandAt(…).kind === 'orchard'`), berryBush (edge), flowers and tallGrassTuft (clearings, grassland open
    ground), succulent (coast, desert, badlands, mediterranean), bamboo (dry forest shrub, jungle/dry-forest banks),
    lilyPad (`water` zone: floats at `waterLevel` on still water < 2 m deep). The new 12 are in tables as above;
    `example/cover-density.test.ts` checks every one of the spec's 22 generators (+ saplings + the 7) is placed.
  - **Edge band.** `edge` niche peaks at cover ≈ 0.2 (bramble, hawthorn, berryBush, apple, saplings); the new
    `clearing` niche is `smoothstep(0.55, 0.9, light)` (bracken, fireweed, flowers, tallGrassTuft, gorse). On a
    64 m worker tile at the stand edge (1280, 128) 45 brambles vs 6 in deep forest (0, 512); every bramble has cover
    > 0.02 and every bracken < 0.5 (`example/scatter-rules.test.ts`).
  - **Riparian.** `bank` density = `max(riparianStrip(creek) · (0.35 + 0.65 · running), marsh)`; willow and alder
    join the broadleaf spacing group; sedge thins to p 0.35–0.4. Every worker-tile sedge/willow stands inside its
    creek's strip or in marsh.
  - **Live counts within 45 m** (`window.__SCATTERS__[0].query`, `worldseed=11&sun=28,50`; vanilla = R3F at every
    view, WebGL equal):

    | view (`cam=` x,z) | new species |
    |---|---|
    | stand edge 1320,192 | bramble 37, berryBush 19, hawthorn 2, apple 1, saplings 11, bracken 247, fireweed 146, flowers 228, tallGrassTuft 317, gorse 13 |
    | creek 416,272 | sedge 568, alder 14, willow 6 |
    | pond -1281,84 | lilyPad 66, sedge 282, willow 8, alder 7, cottonGrass 2 |
    | badlands 1808,1808 | succulent 58, agave 6, maquis 8 |
    | peaks -2080,32 | cushionPlant 86 |
    | orchard parcel -928,1376 | apple 8, hawthorn 15 |
    | mediterranean 1328,1280 | maquis 7, bramble 5 |
    | deep forest 0,544 | bramble 7, berryBush 6, hawthorn 1 (shade layer unchanged: forestHerb 419) |

  - **Gate 110.** Full run 36/40: every scatter, scatter-r3f and gallery view ok; gallery-r3f WebGPU failed
    (36–44 fps, 23–28 ms main, one `page crashed`) twice at load 30–77. An interleaved A/B of the gallery (WebGPU,
    HEAD vs HEAD without the 12 gallery entries, twice each, load 25–29) passed gallery-r3f 4/4 at HEAD both times
    (60 fps, 7.3–8.5 ms, 467–657 MB) and was slower without them (9.9–10.8 ms, 701–809 MB: the opening exhibits
    change with the registry). So the failures were the machine ([145](145-gallery-slower-when-nothing-uploads-per-frame.md)'s
    stall and the renderer crash another agent is filing), not 126. Baseline not re-recorded.
  - **Cost.** WebGPU ground: scatter 4.36 ms / 497 MB (baseline 4.38 / 441), scatter-r3f 4.88 / 518 (5.02 / 445);
    5 km 559–564 MB (baseline 481–485, limit 601). WebGL A/B at equal load (base `203498dd` vs HEAD): 60 fps on
    every view both ways; main ground 7.93 → 7.02 ms (R3F 5.57 → 4.82), 500 m 5.23 → 5.48, 5 km 3.68 → 3.61;
    GPU +44 MB (R3F +52). The stand-edge view is the heaviest new ground: 59.8 fps WebGPU (vanilla and R3F),
    44.7 fps WebGL (p95 33 ms; budget 30).
  - **Shots** (`~/.cache/threejs-worldgen-coord/shots/forest-126/`): `after2/` stand edge (vanilla, R3F, WebGL);
    `after/` creek, pond, badlands, peaks, orchard, mediterranean, deep forest; `gate/`, `ab-*/`, `gal-*/` gate runs.
  - **Limits.** Bracken's big fern fronds read a little like a palm fan from a distance. The badlands camera shows
    open ground only (dry flora is small); counts carry it. Pond margins show grass tufts under the water surface
    in one shot ([151](151-flora-shows-under-pond-water-at-margins.md)).
