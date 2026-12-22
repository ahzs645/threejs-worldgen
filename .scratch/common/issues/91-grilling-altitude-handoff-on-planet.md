# 91: Grilling: altitude hand-off on the planet (10 km to orbit, cube-face edges, radial up)

**Map:** [Forests from ground to orbit](../map.md)

**Type:** grilling (HITL)

**Status:** ready-for-human

**Blocked by:** None (can start immediately). (66, 69 and 74 resolved.)

## Question

With the far-field forest representation locked ([Prototype: far-field forest look](66-prototype-far-field-forest-look.md): T2 `≤1.5 km` → rank-thinned T3 `≤6 km` → bumpy Bruneton canopy T4 from a camera-centred cover texture), how do forests, riparian strips and scatter tiles behave from `~10 km` altitude up to orbit on the planet demos? Four decisions for Alice:

1. **T4-to-planet-map hand-off (`~10 km` → orbit) & orbital look:** What should "trees read correctly from orbit" look like visually — distinct dark-green forest canopy vs. grassland/farmland patches driven by the cover field baked into the planet map's free albedo-alpha channel (from biomes 79), or a subtler biome tint? At what altitude band should live T4 canopy shading finish blending into the baked planet map?
2. **Cube-face edges for scatter tiles, height lattices and creek tiles:** Should scatter tiles, height lattices and creek tiles (from [common 69](69-research-creek-networks-in-infinite-worlds.md) and [common 74](74-research-streaming-and-build-budget-for-forests-and-networks.md)) stitch seamlessly across the planet's 6 cube-face seams, or is hiding seams with a narrow transition / fade acceptable on v1?
3. **64 m third creek-routing level (`1.5–10 km` altitude):** Common 69's 16 m + 32 m routing levels carry riparian strips out to `~8 km`. Do we need a third, 64 m routing level so riparian strips remain crisp at `1.5–10 km` altitude, or does baking riparian cover into the planet map / 32 m cover texture suffice?
4. **Curvature orientation on scatter tiles (`2.9°` tilt at `6 km`):** Should far scatter tiles use a cheaper per-tile tangent frame (one `up` vector per 256 m / 1 km tile) or per-instance radial up so trees stay strictly perpendicular to the planet sphere at the 6 km edge?

## Acceptance

- [ ] Orbital forest look and T4 → planet-map altitude hand-off band decided (including cover in albedo alpha)
- [ ] Cube-face seam policy decided for scatter tiles, height lattices and creek tiles
- [ ] Decision recorded on whether a 64 m creek-routing level is required
- [ ] Per-tile tangent frame vs. per-instance radial up decided for planetary scatter tiles
- [ ] A one-line gist added to the map's Decisions so far

## Comments

- **2026-12-09** — Graduated from `## Not yet specified` ("Altitude hand-off on the planet") in `map.md` after resolving common 66.
