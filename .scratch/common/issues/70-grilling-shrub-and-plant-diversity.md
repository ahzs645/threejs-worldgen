# 70: Grilling: which shrubs and plants to add

**Map:** [Forests from ground to orbit](../map.md)

**Type:** grilling (HITL)

**Status:** resolved

**Blocked by:** None (67, Grilling: where forests grow and how dense, resolved 2026-12-08).

## Question

Which new shrubs, plants and ground layers make forests and their edges read as real? Decide with Alice the list (understory, forest floor — moss, ferns, deadfall, stumps, leaf litter —, forest edge, riparian, clearing/meadow, under-power-line scrub) per biome, the target count (63 asks for at least double today's 18 shrubs + plants), which of the 7 existing species that appear in no biome table (apple, berryBush, flowers, tallGrassTuft, succulent, bamboo, lilyPad) get placed, and the parametric options each new generator exposes.

## Acceptance

- [x] Species list per biome and niche, with the parametric options for each new generator
- [x] A one-line gist added to the map's Decisions so far

## Answer

Decided with Alice, 2026-12-08, one question at a time. All generators are our own procedural, seeded ones in
`packages/trees` (map Notes); every number is a parametric default.

**New generators (22), by niche.** 20 are plants, giving 38 shrubs and plants against today's 18. The other two,
deadfall and stump, are forest-floor objects.

| Niche | New generators | Biomes |
|---|---|---|
| Forest floor | `deadfall` (fallen, broken, mossy trunks), `stump` (snapped or cut), `fungi` (brackets on logs, toadstool clusters), `forestHerb` (low leafy ground herbs) | every forest biome |
| Understory | `hazel`, `rhododendron` (also the alpine rose), `bilberry`, `treeFern`, `tropicalHerb` (big-leaf), `understoryPalm` | deciduous, taiga, temperate and tropical rainforest, alpine |
| Edge and hedgerow | `bramble`, `hawthorn` | deciduous, grassland, Mediterranean |
| Clearings and corridors | `bracken`, `fireweed`, `gorse` | temperate, taiga, grassland heath |
| Riparian | `willow` (shrub and tree forms), `alder`, `sedge` | every biome with creeks and rivers |
| Dry and high | `maquis`, `agave`, `cushionPlant`, `cottonGrass` | Mediterranean, desert, mesa, alpine, tundra, wetland |

Plus **saplings**: a young-tree age option on existing tree species, used for regrowth in clearings, corridors and
at edges. (Rejected: building only half now.)

**The 7 unplaced species get placed:** apple in orchards around farms (with common 73) and wild at deciduous edges;
berryBush at deciduous and taiga edges and clearings; flowers in meadows, clearings, verges and alpine meadow;
tallGrassTuft as the tall-grass fringe at forest edges and in power-line corridors; succulent in desert, mesa,
Mediterranean rock and coastal cliffs; bamboo in tropical riparian strips and dry-forest thickets; lilyPad on still
water (wetland pools, and ponds if common 72 adds them).

**Understory follows light from the canopy cover.** Closed canopy (over 80%): a sparse shade layer of ferns, herbs,
moss and deadfall, with bilberry in taiga. Medium cover: mixed shrubs. Edges, clearings and corridors: dense shrubs,
bramble, bracken and saplings. Open land: grass and meadow flora. (Rejected: a fixed density per biome; light plus a
moisture boost.)

**Forest floor: ground material plus near pieces.** Under canopy the ground material shifts with cover: leaf litter
under broadleaf, needle duff under conifers, moss on shaded wet ground and the north side of rocks and logs, sphagnum
in bogs. Within ~30 m of the camera, sparse instanced pieces (fallen branches, cones, leaf clumps) add depth.
(Rejected: material only; instanced only.)

**Options:** every new generator exposes a shared set (seed, size range, age (decay stage for deadfall), season
(leaf-out, flowering, autumn colour, bare), vigour (dry to lush), colour variation, wind response) plus at most a
handful of its own (e.g. bramble thicket size, fungi count, willow form, gorse bloom amount), all on the options panel
with realistic defaults.

**Terms:** niche, forest floor, litter, deadfall, sapling and hedgerow added to the root
[`CONTEXT.md`](../../../CONTEXT.md).

## Comments

- **2026-12-08** — Charted by `/wayfinder` from Alice's forest request (common 63).
- **2026-12-08** — Resolved in the coordinator session (list, unplaced seven, understory light rule, forest floor, options).
