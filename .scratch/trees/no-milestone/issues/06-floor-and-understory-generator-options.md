# 06: Vigour, wind and season on the floor and understory generators

**Status:** needs-triage
**Blocked by:** None (can start immediately). Season needs [05 — Seasonal foliage](05-seasonal-foliage.md).

Part of common 109, split from common 125. The grilling (common 70) gives every new generator a shared option set:
seed, size range, age (decay stage for deadfall), season, vigour (dry to lush), colour variation and wind response.
125 shipped seed, size and age (`TreeParams.age`: decay on deadfall and stumps, saplings on colonization species) on
deadfall, stump, fungi, forestHerb, hazel, rhododendron, bilberry, treeFern, tropicalHerb, understoryPalm and saplings,
with gallery parameters (`floraAssets()`). Vigour and wind response are missing, and season waits on 05.

## Acceptance

- [ ] `vigour` (0 dry … 1 lush) on every floor and understory generator: leaf count, size and colour, moss on deadwood
- [ ] Wind response on the leafy ones (herbs, ferns, shrubs, palms)
- [ ] Season from 05 applies to them (rhododendron flowering, hazel autumn colour, bare deciduous shrubs in winter)
- [ ] Exposed on their gallery entries with realistic defaults; tests

## Comments

- **2026-12-13** — Filed from common 125.
