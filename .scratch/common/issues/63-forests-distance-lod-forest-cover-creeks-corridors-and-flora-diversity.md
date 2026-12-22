# 63: Forests — distance-LOD forest cover, creeks, road/power-line corridors and flora diversity

**What to build:** Hills across the demos are bare: in `example/worldgen/vanilla/gallery.html` (and most demos using
`createDemoWorld`) whole slopes have zero trees, with a few isolated trees near the camera. Add real forests:

- Forests with **variable level of detail by viewing distance** — full trees near, impostors mid, a cheap canopy
  representation (e.g. instanced impostor clumps or a canopy height-field/texture on the terrain) far, so whole
  hillsides can be wooded without fps loss.
- **Areas densely covered by forest** (biome- and slope/moisture-driven), not just sparse scatter.
- **Creeks** running through the forests.
- **Roads and power lines clearing corridors** through the forests (tree-free cut lines following the road/power-line
  paths).
- A **more diverse set of shrubs and plants** (understory, forest edge, riparian, clearing species).

Spans scatter, trees, biomes, worldgen, city/props (roads, pylons) and water (creeks), so it lives in `common/`.

**Blocked by:** None. To be mapped into child tickets with `/wayfinder` before implementation (Alice's choice,
2026-12-08).

**Status:** ready-for-human (mapped — work the map `.scratch/common/map.md`)

## Acceptance

- [x] `/wayfinder` map written (`.scratch/common/map.md`) with child tickets for LOD forests, forest cover rules,
      creeks, corridors and flora diversity
- [ ] Wooded hillsides visible to the horizon in the gallery/world demos (before/after screenshots), >= 30 fps
      (target 60) on WebGPU and `?webgl`
- [ ] Roads and power lines cut visible corridors through forest; creeks run through forested valleys
- [ ] At least double the current shrub/plant species count, each parametric and seeded (no `Math.random`)

## Related

- scatter #80 (photoreal vegetation look), city #52 (epic: parametric scenery assets matched to biome vegetation),
  grass #03 (ambient ground cover), trees #01 (impostors).

## Comments

- **2026-12-08** — Requested by Alice with a gallery screenshot of bare green hills: "we need a way to have forests
  with variable level of detail based on viewing distance… way too many hills with zero trees… areas densely
  covered with forests and creeks, with roads and power lines clearing a path through the forests… a more diverse
  set of shrubs and plants". Alice chose to map it with `/wayfinder` first.
- **2026-12-08** — Charted with `/wayfinder` into [the map](../map.md): destination = a locked spec; scope = everywhere incl. planet/orbit; perf floor 60 fps WebGPU / 30 fps WebGL2; order LOD+cover → corridors → creeks → diversity; own procedural models only. Child tickets 64–70; frontier: 64 (research), 65 (baseline task), 67 (cover rules grilling), 69 (creek research).

- **2026-12-13** — Spec written: [109](109-spec-forests-from-ground-to-orbit.md). It is `ready-for-agent` for the
  ground-to-10 km slices. The orbital hand-off, distant-tier lighting and verification gates use stated defaults
  until grillings 91–93 close.
