# 76: Grilling: settlement network built in tiles — populations and road shape

**Map:** [Forests from ground to orbit](../map.md)

**Type:** grilling (HITL)

**Status:** resolved

**Blocked by:** None (can start immediately). (73 and 74 resolved 2026-12-08.)

## Question

Streaming ([Research: streaming and build budget](74-research-streaming-and-build-budget-for-forests-and-networks.md))
builds the settlement network tile by tile, in H3 regions with a one-ring halo. Populations and links can then no
longer come from a disc-wide rank-size rule and spanning tree. Two decisions for Alice:

1. **Populations.** Settlement size would be set by tier and market-area habitability, with no disc-wide Zipf rank.
   Must the demo hit [common 73](73-grilling-clearings-around-settlements-and-farms.md)'s defaults exactly (1 city
   of ~500k, 2 towns, 20 villages, ~150 hamlets, ~450 farmsteads in the 24 km disc), or within a tolerance? Today
   600k people give no city at all (8 towns, 76 villages, 148 hamlets).
2. **Road shape.** A relative-neighbourhood-graph plan matches 82% of today's road links, so 18% change. Is that
   acceptable? Must any demo keep today's roads?

## Acceptance

- [x] Population rule written down, with its tolerance against common 73's defaults
- [x] Road-shape decision written down: what may change and what must stay
- [x] A one-line gist added to the map's Decisions so far

## Answer

**Populations: average densities, and demos start near a city.** Common 73's counts are average densities, not
exact counts: about 1 city, 2 towns, 20 villages, 150 hamlets and 450 farmsteads per ~450 km² (one 24 km disc), each
within ±25% averaged over many discs. A settlement's class comes from the central-place hierarchy, as today. Its size
is the class's base size times the habitability of its market area, so a city is 500k × land quality, about
250k–750k. Rural people per cell follow a local density rule. No disc-wide Zipf rank and no disc-wide rounding, so
tiles agree wherever they overlap. Every shared-world demo picks its start point near a city, so each one shows a
city. (Rejected: pinning exact counts in the demo's start disc, which leaves a visible seam at its edge and roads to
stitch across it. Also rejected: tuning nothing, which today gives no city at all at 600k people.)

**Road shape: one local plan everywhere, the city demo included.** Links come from a relative-neighbourhood graph
decided by the settlements near each link. It always contains the minimum spanning tree, so every settlement stays
reachable. Gravity links are checked only against settlements in the region's halo. About 82% of today's road links
stay and 18% change, including the city demo's approach roads; the demo still finds a settlement of each class.
Tests keep three invariants: the same seed gives the same network, every settlement is reachable, and roads match
across region edges. (Rejected: the city demo keeping today's whole-disc generator, which means two generators that
disagree on the same seed. Also rejected: keeping today's shape, for which the research found no seam-free local
form.)

**Term:** market area added to the root [`CONTEXT.md`](../../../CONTEXT.md).

## Comments

- **2026-12-08** — Graduated from open questions 1–2 of the streaming research (common 74, §6 of
  `research/forest-streaming.md`).
- **2026-12-08** — Resolved with Alice: "Average + city spawn", "One local plan everywhere".
