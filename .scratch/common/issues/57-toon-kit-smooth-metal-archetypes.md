# 57: toon_kit smooth painted/brushed metal and rubber archetypes; glass-box opt-out

**Status:** resolved
**Blocked by:** none (run together with 54, same files)
**Found:** 2026-12-06, ticket 55 agent report, confirmed in coordinator review
**Files:** `scripts/blender/toon_kit.py`, `scripts/blender/bake.py`

## Problem

- `toon_kit.mat(archetype="metal")` always uses the `metal_plate_02` texture, which shows 2 m blotches on painted or smooth metal (RV bodies before ticket 55, rooftop AC units, carts, silos). `Rubber` uses `asphalt_02`. Ticket 55 worked around this with local baked materials in `suburbs.py`.
- `Part.box()` Case C (around `toon_kit.py:850`) treats any thin glass box with `y0 < FACE + REVEAL + 0.01` as a building window. Props placed at negative Y (RV curb-side windows) hit it by accident.

## Acceptance

- [x] New archetypes `gelcoat`, `painted_metal`, `brushed_metal`, `rubber` with smooth baked textures; existing callers that are painted/smooth switched over (AC units, carts, silos, rooftop clutter)
- [x] Case C applies only to building modules (scope check or `Part` opt-out flag)
- [ ] Optional: move ticket 55's local RV materials onto the new archetypes if the look holds
- [x] Before/after renders of every affected asset; GLB round trip; `world.py --seed 3 --check` ok

## Comments
- 2026-12-06 (from 43a): add to scope: `Part.obj()` always overwrites UVs via `_project_uvs()` and forces `harden_normals = True`; add `preserve_uvs` / `harden_normals` arguments (43a worked around it with `_finalize_wfc_tile_object()` in `wfc_tiles.py`).
- 2026-12-06: Added smooth GLB-safe baked archetypes `gelcoat`, `painted_metal`, `brushed_metal`, `rubber` in `scripts/blender/bake.py` (`SMOOTH_ARCHETYPES`, `_bake_smooth_maps()`) and `scripts/blender/toon_kit.py` (`_NORMAL_STRENGTH`, `_infer_archetype`, `_tune_surface_params`, `palette()`, `interior_palette()`), switched painted/smooth callers (`rural.py`, `suburbs.py`, `building_types.py`, `suburban_types.py`, `rural_types.py`), scoped `Part.box()` Case C strictly to building modules, and added `preserve_uvs` / `harden_normals` on `Part.obj()`.
- 2026-12-06 (coordinator & ticket 60): Switched rooftop clutter in `scripts/blender/city_street.py` (`AC Grey`, `Clutter Steel Dark`, `Dish Reflector`, `Skylight Frame` -> `painted_metal`; `Clutter Copper Pipe` -> `brushed_metal`), verified with 3 m rooftop renders and `clutter-ac.glb` round trip; box 1 closed.
