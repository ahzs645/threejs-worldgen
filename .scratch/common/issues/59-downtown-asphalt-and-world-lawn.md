# 59: Downtown street asphalt and world lawn still tile visibly

**Status:** resolved
**Blocked by:** 54 and 57 if done through `toon_kit`/`bake.py` (same files); otherwise none
**Found:** 2026-12-06, ticket 56 agent report, confirmed in coordinator review (`renders/56/after/world-avenue.png`)
**Files:** `scripts/blender/city_street.py` (street asphalt), `scripts/blender/world.py` (ground `Lawn`), possibly `scripts/blender/bake.py`

## Problem

- `city_street.py` builds downtown asphalt with `mat("Asphalt", ...)` instead of `roads.road_materials()`. Raw CC0 `asphalt_02` has a prominent vertical crack that `bake.py` repeats every 3 m, so the downtown street shows the old tiling that ticket 56 removed from suburban roads. Other `asphalt`-archetype users (`Roof Tar`) inherit it.
- The world ground `Lawn` plane uses `mat("Lawn", ...)` at a 2.5 m tile; beside the upgraded median it reads as a flat uniform green.

## Acceptance

- [x] Downtown street uses the ticket 56 asphalt (or `bake.py` synthesizes `asphalt_02` without the repeating crack)
- [x] World lawn has a non-repeating baked grass/soil texture with macro colour variation, no visible tile period at 5–200 m
- [x] `world-downtown-street`, `world-avenue` and `world-overview` before/after renders; `world.py --seed 3 --check` ok

## Comments
- 2026-12-06: Upgraded downtown street asphalt in `scripts/blender/city_street.py` to `roads.road_materials()["asphalt"]` with 1:1 metre `UVMap` attributes (removing the 3 m vertical crack repeat) and upgraded world ground `Lawn` in `scripts/blender/world.py` (`_build_world_ground`, 28×28 m seamless grass/soil bake + domain-warped world macro `COLOR_0`). Verified `world.py --seed 3 --check` passes (`check: ok`). Follow-ups (sidewalk UVs, rooftop clutter metals, `bake.py` asphalt crack) moved to ticket 60.
- 2026-12-06 (coordinator review): accepted. Downtown asphalt shows fine aggregate grain, no 3 m crack repeat; avenue lawn close-up has no tile period, no camo. Overview dry-soil patches lean orange-brown, plausible late-summer; leave.
