# 139: Near forest-floor pieces: fallen branches, cones and leaf clumps

**Status:** needs-triage
**Blocked by:** [133 — Demo world background trees follow the cover field](133-demo-world-trees-follow-cover.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Split from [125 — Floor and understory flora](125-floor-and-understory-flora.md).
The grilling ([common 70](70-grilling-shrub-and-plant-diversity.md)) chose a ground material plus near pieces for the
forest floor. 125 shipped the material (the `forestFloor` chunk attribute: the biome's litter, duff or moss tone and
the canopy cover, blended by the terrain material inside stands) but not the pieces.

## Acceptance

- [ ] Generators in threejs-trees for fallen branches, cones and leaf clumps, each with a gallery entry and a
      triangle-budget test
- [ ] Within ~30 m of the camera and only under canopy (cover from the cover field), sparse instanced pieces: cones
      under conifers, leaf clumps under broadleaf, branches under both
- [ ] Main thread and GPU upload stay within the 109 budgets; gate 110 passes

## Comments

- **2026-12-13** — Filed from 125.
