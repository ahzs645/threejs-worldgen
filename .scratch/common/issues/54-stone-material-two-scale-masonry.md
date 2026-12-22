# 54: Ashlar stone material shows masonry at two scales

**Status:** resolved
**Blocked by:** none
**Found:** 2026-12-06, coordinator review of ticket 52 (`renders/52/glb/dark-frame-window-test.png` in the coordinator scratchpad)

## Problem

The pale stone wall material used around the window test (and likely the Town Hall / Fire Station stone trim) shows a small-brick texture inside large modelled or painted block joints, so masonry reads at two scales. Ticket 43 found the same fault on the corner-configuration rusticated base. Find which `toon_kit` material(s) do this and use one block scale: a dressed-stone texture at block size, or drop the large joints.

## Acceptance

- [x] Each stone material reads at a single, real-world masonry scale (blocks ~0.3–0.6 m tall for ashlar)
- [x] Before/after renders of every building type that uses it; GLB round trip keeps the look
- [x] `world.py --seed 3 --check` still ok

## Comments
- 2026-12-06 (from 43a): root cause in `scripts/blender/bake.py`: `ARCHETYPE_TO_CC0["ashlar"]` maps to `castle_brick_02_white` (small bricks) while `_procedural_overlay` draws large ashlar joints over it. Map ashlar to a dressed-stone texture (43a used `concrete_panel` locally).
- 2026-12-06: Mapped `ARCHETYPE_TO_CC0["ashlar"]` in `scripts/blender/bake.py` from `"ashlar"` (`castle_brick_02_white`) to `"concrete"` (`brushed_concrete`, fine mineral grain, zero small-brick overlay) and refined `_procedural_overlay("ashlar")` so courses read at a single real-world dressed-stone scale (~0.417 m tall × ~0.833 m wide on the 2.5 m tile). Bumped `BAKE_VERSION = 4` so all `toon_kit` ashlar/stone materials bake single-scale coursed dressed blocks without small-brick sub-textures.
- 2026-12-06 (coordinator review, `renders/review/r54-closeup.png`): Accepted. Library ashlar reads at one ~0.4 m course scale on fine concrete grain; GLB matches; building and prop sheets show no regressions.
