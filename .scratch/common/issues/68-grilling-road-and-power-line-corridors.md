# 68: Grilling: road and power-line corridors through forest

**Map:** [Forests from ground to orbit](../map.md)

**Type:** grilling (HITL)

**Status:** resolved

**Blocked by:** None (67, Grilling: where forests grow and how dense, resolved 2026-12-08).

## Question

How do roads and power lines clear corridors through forest? Decide: which networks cut corridors (highway, road, track, rail, powerline, firebreaks?), whether the source is the world-level generateNetworks polylines (packages/city/src/population-network.ts) or per-demo placement, corridor widths and edge treatment (e.g. low scrub regrowth under power lines, verge grass along roads), how the 3D road and pylon/line geometry appears at world scale outside the city demo, how the corridor mask reaches every vegetation tier including the far field, and how roads cross creeks (culverts, fords or bridges; creeks from common 69).

## Acceptance

- [x] Corridor rules written down (networks, widths, edge treatment, data source)
- [x] Terms settled in `CONTEXT.md`
- [x] A one-line gist added to the map's Decisions so far

## Answer

Decided with Alice, 2026-12-08, one question at a time. Every number is a parametric default.

**Source: one shared network.** The settlement network (`generateNetworks` in
`packages/city/src/population-network.ts`: highway, road, track, rail and power-line links between settlements) is
the only source of corridors. Every demo on the shared world path runs it. On infinite worlds it streams beyond
today's 24 km population disc, and on planets the planet corridors (`planet-population.ts`) carry it into the far
field. Demos stop hand-placing lines (today's decorative 960 m pylon line in `createDemoWorld` goes).
(Rejected: shared network plus hand-placed extras; per-demo corridors only.)

**Corridor profiles** (cleared width is the canopy gap, edge to edge; edges are straight and abrupt, per common 67):

| Network | Cleared width | Floor |
|---|---|---|
| Highway | 40 m | paved lanes, gravel shoulders, ditches, mown verge 5 m each side |
| Road | 20 m | 7 m asphalt, ditch, mown verge 3–4 m each side |
| Track | 6 m | dirt or gravel ruts with a grass centre strip; in forest biomes the canopy closes overhead (ground-level gap only) |
| Rail | 25 m | ballast bed, grass verge, low scrub towards the edge |
| Power line (pylons) | 40 m | no trees: tall grass, low shrubs and young trees under 4 m, a mown track along the pylons |

Distribution poles along roads stay inside the road corridor. Firebreaks and logging cuts are out (forestry is out of
scope on the map).

**Every tier: a term in the cover field.** A corridor is zero cover inside its cleared width, in the same cover
field that drives every forest tier, so a cut looks the same at every distance and never pops. A corridor narrower
than a tier's resolution fades out of that tier (tracks first, highways last). (Rejected: near tiers only; a separate
corridor mask.)

**Geometry: the full network is visible in every demo.** Near, roads and rail are terrain-following ribbons that
level the ground (the existing `modifiers` paths); further out they are painted into the ground material. Pylons and
cables are props near; far away the cut carries the line alone. (Rejected: cuts only; surfaces without pylons.)

**Creek and river crossings, by size.** Roads, highways and rail cross creeks on culverts (a pipe under a low
embankment with small headwalls) and rivers on short bridges. Tracks ford creeks over a shallow gravel bed and bridge
rivers. Power lines span everything. Where a corridor crosses a riparian strip, the corridor wins.

**Terms:** network, highway, road, track, rail, power line, verge, culvert and ford added to the root
[`CONTEXT.md`](../../../CONTEXT.md).

## Comments

- **2026-12-08** — Charted by `/wayfinder` from Alice's forest request (common 63).
- **2026-12-08** — Creek crossings added to the question (open question 5 of the creek research, common 69).
- **2026-12-08** — Resolved in the coordinator session (source, profiles, tiers, geometry, crossings). Graduated settlement clearings into common 73.
