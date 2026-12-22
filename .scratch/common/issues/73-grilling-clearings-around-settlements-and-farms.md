# 73: Grilling: clearings around settlements and farms

**Map:** [Forests from ground to orbit](../map.md)

**Type:** grilling (HITL)

**Status:** resolved

**Blocked by:** None (can start immediately).

## Question

Now that the settlement network runs in every demo (common 68), every demo has towns, villages and farmsteads inside forest. How does forest give way around them? Decide with Alice: how large the open land around each settlement class is (built-up area, then fields and pasture, then woodlots), what fills it (fields, pasture, orchards, hedgerows; livestock and crops from common 36), how it shrinks with slope and soil (steep or wet land stays wooded), whether it is a term in the cover field like corridors, and how it reads from far away and from orbit (the patchwork of farmland around towns). Today only the city demo clears trees, through `isExcludedByCity`.

## Acceptance

- [x] Clearing rules per settlement class written down (sizes, contents, terrain limits, data source)
- [x] New terms settled in `CONTEXT.md`
- [x] A one-line gist added to the map's Decisions so far

## Answer

Decided with Alice, 2026-12-08, one question at a time. Every number is a parametric default.

**Facts measured first** (population model defaults, seeds 1 and 11, `generatePopulation` on the default `World`): a
~500 m cell becomes farmland whenever its habitability is at least 0.15, whatever the population. With 1.5 M people the
land splits about 15% urban, 27% suburban, 30% farmland and 30% wild; with 150 k people suburbs turn into farmland
(60–66%) and wild land stays near 30%.

**What gets farmed: distance plus habitability.** Farmland is the most fertile, gentlest land within a farming radius
of each settlement and farmstead (the radius grows with population). Everything else is wilderness and gets its
biome's cover target, so cover targets apply to wild land. Fewer people means more forest: open valleys around
villages, forested hills and remote land. (Rejected: today's habitability-only rule; a fixed farmland share.)

**Default population for the shared-world demos:** 1 city of about 500 k, 2 towns, 20 villages, about 150 hamlets
and about 450 farmsteads in the 24 km population disc (roughly 600 k people in total; read as the city's own size and
not corrected). The settlement hierarchy options must be able to produce these counts (today's Zipf hierarchy gives 5
towns and 54 villages at 400 k). The city demo keeps its own setting.

**Farmland mix per biome.** Fields follow roads and contours and stop where the ground gets steep or wet; field
boundaries never show the hex cells. Crops and livestock come from common 36 (own generators).

| Biomes | Farmland mix | Field size | Boundaries |
|---|---|---|---|
| Temperate grassland, deciduous, temperate rainforest margins | mixed crops and pasture, apple orchards by farmsteads, woodlots on steep or wet patches | 1–10 ha | hedgerows (hawthorn, bramble, saplings) |
| Taiga | hay meadows and pasture around farmsteads, few crops | 0.5–3 ha | wooden fences, forest edge |
| Mediterranean | olive groves, vineyard rows, wheat | 1–5 ha | dry-stone walls, cypress lines |
| Steppe, savanna | big grain fields or open grazing rangeland | 10–100 ha | none, or wire fences |
| Tropical rainforest, dry forest | plantation rows (banana-like, palms), small plots | 1–20 ha | forest edge |
| Desert, mesa | irrigated fields only along rivers and creeks (oasis strips) | 0.5–5 ha | irrigation ditches |

(Rejected: one generic crop-and-pasture patchwork everywhere.)

**Land use is a term in the cover field.** Urban land keeps 5–10% canopy (street trees, parks), suburban 20–30%
(gardens, street trees), farmland only its hedgerows, orchards and woodlots. Every tier reads it, so the field
patchwork and towns show from the air and from orbit, with seasonal crop colours in the ground material and planet
maps. Edges against settlements and fields are straight and abrupt (common 67). (Rejected: treeless built-up land;
near tiers only.)

**Terms:** settlement, farmstead, hamlet, village, town, city, land use, farmland, wilderness, woodlot and farming
radius added to the root [`CONTEXT.md`](../../../CONTEXT.md).

## Comments

- **2026-12-08** — Graduated from the map's "Settlement interplay" fog after common 68 put the settlement network in every demo.
- **2026-12-08** — Common 70 places `apple` in orchards around farms and `hawthorn`/`bramble` in hedgerows; decide here how big orchards are and where they sit.
- **2026-12-08** — Resolved in the coordinator session (farming radius, default population, farmland mix, land-use cover term).
- **2026-12-08** — The default counts are average densities per 24 km disc (±25%), with demos starting near a city: decided in [Grilling: settlement network built in tiles](76-grilling-settlement-network-in-tiles.md).
