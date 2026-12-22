# 72: Grilling: creek character — ponds, dry washes and the river hand-off

**Map:** [Forests from ground to orbit](../map.md)

**Type:** grilling (HITL)

**Status:** resolved

**Blocked by:** None (can start immediately).

## Question

What do creeks look like across biomes, given the recommended "creek tiles" routing (common 69, `.scratch/common/research/creeks.md`)? Decide with Alice: whether creeks end in small ponds where routing hits a deep pit, whether dry biomes (desert, steppe, savanna, mesa) get dry washes instead of running creeks and how those read, and whether today's noise rivers stay as they are, get routed rivers later, or are replaced inside this map (91% of noise-river cells drain less than a creek's 0.04 km² threshold, so rivers do not sit where water collects). Add any settled terms (pond, wash) to `CONTEXT.md`.

## Acceptance

- [x] Decisions on ponds, dry washes and the noise-river hand-off written down (in scope here, or ruled out of scope)
- [x] New terms settled in `CONTEXT.md`
- [x] A one-line gist added to the map's Decisions so far

## Answer

Decided with Alice, 2026-12-08, one question at a time. Builds on the "creek tiles" recommendation of common 69
(`.scratch/common/research/creeks.md`); every threshold is a parametric default.

**Pits: small ponds.** Where a creek ends in a pit it cannot breach (deeper than `maxBreach`, 2 m), the pit fills to
its spill level as a small pond with reeds, sedge and lily pads, when the pond lies fully inside one routing tile's
core (the seam-safe case). Larger ponds, or ponds crossing a tile edge, become a marsh: wetland ground, reeds and
sedge, no open water. (Rejected: marsh only; always breaching.)

**Dry biomes: by aridity.** Arid biomes (hot desert, rocky desert and mesa) get washes: a carved sandy or gravel bed
with no water, denser shrubs on the banks, and fewer channels because a larger source area is needed to start one.
Semi-arid biomes (steppe, savanna, Mediterranean, dry forest) carry water only in the larger creeks; the small ones
are washes. Humid biomes: every creek carries water. (Rejected: water everywhere; no creeks in dry biomes.)

**Noise rivers: kept, with a surface fix.** Rivers stay today's noise rivers in this map. Their water surface is
made to fall monotonically downstream where creeks join, so no creek meets a reach that runs uphill. Replacing them
with routed rivers ("big creeks" from the coarse routing levels) is out of scope for this map, as a later, separate
effort. (Rejected: leaving them as is; replacing them inside this map.)

**Terms:** pond, marsh and wash added to the root [`CONTEXT.md`](../../../CONTEXT.md).

## Comments

- **2026-12-08** — Graduated from open questions 2–4 of the creek research (common 69).
- **2026-12-08** — Resolved in the coordinator session (ponds, washes, river hand-off). River replacement recorded under the map's Out of scope.
