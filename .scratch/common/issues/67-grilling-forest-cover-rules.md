# 67: Grilling: where forests grow and how dense

**Map:** [Forests from ground to orbit](../map.md)

**Type:** grilling (HITL)

**Status:** resolved

**Blocked by:** None (can start immediately).

## Question

What are the forest cover rules? Decide with Alice: which inputs drive forest (biome tables — today their spacing/cluster are ignored —, slope, altitude/treeline, moisture, aspect, valley/river proximity), what 'densely covered' means quantitatively (canopy cover % per biome), stand shapes and sizes, forest edges and ecotones, clearings and meadows, and which of the 39 species build each forest type (today beech, maple, fir, redwood and pine never spawn). Settle the terms forest, stand, canopy, clearing and edge in CONTEXT.md.

## Acceptance

- [x] Cover rules per biome written down (inputs, canopy-cover targets, stand/clearing sizes, species mix)
- [x] Terms settled in a root `CONTEXT.md`
- [x] A one-line gist added to the map's Decisions so far

## Answer

Decided with Alice, 2026-12-08, one question at a time. Every number below is a parametric default, not a constant.

**Driver: biome cover target + cover field.** Each biome has a canopy-cover target. A seeded, terrain-following cover
field places that much forest per biome, so grassland hills get woodlots and creek strips while forest biomes are
near-continuous with clearings. (Rejected: forest wherever climate allows; biome-only with denser spacing.)

**Cover targets** (share of land under crowns, averaged over a few km):

| Biome | Target | Character |
|---|---|---|
| Tropical rainforest | 95% | continuous, multi-layer |
| Temperate rainforest | 90% | continuous giants, small gaps |
| Temperate deciduous forest | 85% | continuous, with clearings |
| Mangrove | 85% | dense coastal belts |
| Boreal forest (taiga) | 75% | dense conifer, bogs and burn scars |
| Tropical dry forest | 60% | patchy closed forest |
| Wetland | 35% | swamp-forest islands in marsh |
| Mediterranean shrubland | 30% | open woodland over dense shrub |
| Temperate grassland | 15% | woodlots, hedgerows, creek strips |
| Savanna | 15% | scattered trees, riparian strips |
| Rocky desert / mesa | 12% | pinyon–juniper on benches |
| Beach and coast | 10% | palms behind the dunes |
| Cold steppe | 5% | creek willows, juniper on scarps |
| Alpine meadow | 5% | krummholz near the treeline |
| Volcanic | 2% | snags |
| Tundra | 1% | dwarf only |
| Hot desert, mountain peaks, glacier, deep ocean | 0–1% | — |

A global forest-cover option scales all targets.

**Terrain rules** (the field is redistributed so each biome still averages its target):

| Input | Effect |
|---|---|
| Moisture | wetter → more forest; the strongest term in dry biomes |
| Aspect | shaded, pole-facing slopes → more forest; sun-facing → more open (stronger in dry biomes) |
| Creeks, rivers, valleys | riparian strips 20–80 m wide, even in steppe and savanna |
| Slope | fine up to ~35°; in open biomes steep hillsides and ravines are favoured (unfarmed hangers); cliffs over ~45° stay bare |
| Altitude | forest fades to krummholz over the last ~150 m below a biome-specific treeline, then stops |
| Ridges, exposed crests | thinner, wind-shaped trees |
| Patch scale | stands 0.5–200 ha with irregular, fractal edges; clearings are 5–30% of forest biomes |

**Edges:** natural edges are irregular and graded over 10–30 m (younger, shorter trees, a shrub belt, a tall-grass
fringe); edges against fields, roads, power lines and settlements are straight and abrupt; between two forest types the
species mix blends across a 50–200 m ecotone.

**Species mix:** the biome scatter tables are the mix, with their probabilities as ratios. Every species a visible
biome names is built on demand (today only 13 of 39 are built; beech, maple, fir, redwood and pine never spawn). New
species and understory come from the shrubs-and-plants grilling (common 70). (Rejected for now: re-curating the tables
here; near-pure single-species stands.)

**Terms:** forest, woodland, stand, canopy, understory, canopy cover, cover target, cover field, clearing, edge,
ecotone, corridor, treeline, krummholz, creek and riparian strip are defined in the root [`CONTEXT.md`](../../../CONTEXT.md).

## Comments

- **2026-12-08** — Charted by `/wayfinder` from Alice's forest request (common 63).
- **2026-12-08** — Resolved in the coordinator session (driver, cover table, terrain rules, species mix, edges, glossary). Unblocks 68 and 70.
- **2026-12-08** — At Alice's request, the terrain rules are now in `packages/biomes/README.md` ("Forest cover (planned)") and on the biomes overview page (`landing/packages/biomes.mjs`, planned feature row). biomes is the package the research (64, 69) gives the cover field to. Recorded on the map's Notes so the spec keeps both in sync.
