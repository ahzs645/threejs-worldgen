# 52: Shared Blender kit fixes collected from tickets 48, 49 and 51

**What to build:** Small fixes in shared Blender files that the per-area agents found but weren't allowed to touch
(other agents import these files mid-run). One agent does them all at once while no other Blender agent is running.
Same GLB constraint as ticket 28's children.

**Files:** `scripts/blender/toon_kit.py`, `scripts/blender/gd_building.py`, `scripts/blender/city_street.py`

**Blocked by:** runs only when no other Blender agent is active (36, 48, 51 and 43's Blender side must be idle).
Tickets 48 item 4–5, 49 item 4 and 51 items 3–4 are done here.

**Status:** resolved

## Acceptance

- [x] `toon_kit.shape("arch")`: no duplicate closing vertex when `h <= w/2`; remove the workaround in
      `suburban_types.py` (from 48)
- [x] `gd_building.make_building()`: per-type roof clutter density; Mid-Century gets about 0 (from 48)
- [x] `toon_kit.CELL_SIZES`: Fire Station (4.2, 4.2) and Chicken Coop (2.0, 2.15) match their types (from 49, 51)
- [x] `toon_kit.window()`: frame depth parameterised, so large cells (Machine Shed, 5 m) get slim surrounds (from 51)
- [x] `toon_kit` `Part.text()`: default `resolution_u` lowered to 3–4 (about 2.6k → under 1k triangles per sign)
      (from 49)
- [x] `toon_kit._build_window_interior()`: arched treatments aren't hidden behind `reveal_liner`; dark-framed windows
      show room or blind detail without per-module backing (from 49)
- [x] `city_street` clutter AC unit: fewer bevel segments (about 3k → about 1k triangles) (from 49)
- [x] The glTF exporter warning "More than one shader node tex image used for a texture" from the shared ORM image in
      `toon_kit.mat()` is fixed or documented as harmless (from 34, 35, 45)
- [x] `world.py --seed 3 --check` passes; before/after renders of affected assets; GLB round trip

## Comments

- 2026-12-06: Collected by the coordinator from the follow-up notes of tickets 34, 35, 45 and 49.
- 2026-12-06: Added from ticket 36: in `toon_kit.mat()`, when `sheen > 0`, export `Sheen Weight = 1.0` with
  `Sheen Tint = (s, s, s, 1)`. Today Weight = s with a white tint exports `sheenColorFactor = [1, 1, 1]` and
  re-imports as full sheen, a chalky veil on dark materials. `rural._baked_organic_mat` already does this.
- 2026-12-06: Implemented all shared Blender kit fixes across `scripts/blender/toon_kit.py`, `scripts/blender/gd_building.py`, `scripts/blender/city_street.py`, `scripts/blender/suburban_types.py`, and `scripts/blender/rural_types.py`:
  - **`toon_kit.shape("arch")` & `suburban_types.py`:** Emits `[(cx - r, z0), (cx + r, z0)] + top[1:-1]` (`n + 1` distinct CCW verts, zero duplicate closing vertex) when `h <= w/2`, and `[(cx - r, z0), (cx + r, z0)] + top` (`n + 3` verts with symmetric vertical jambs) when `h > w/2`. Removed `h > w/2` workarounds in `suburban_types.py` (`colonial.entrance()` semicircular fanlight and `cape_cod.entrance()` semicircular arched canopy hood, both with `bevel=True` and `0` zero-area faces). Added a defensive outer-arch guard in `window()` so `len(outer) == len(inner)` if a caller ever passes `kind="arch"` with `h <= w/2`.
  - **`gd_building.make_building()` & Mid-Century clutter:** Added `"Clutter Density": kind.get("clutter_density", 0.3)` (still overridable via `form`) and set `clutter_density=0.0` on `Mid-Century` in `suburban_types.TYPES` (`Mid-Century` rooftop clutter instances `-> 0`; commercial flat-roof types like `Diner` / `Cinema` / `Supermarket` unchanged at `0.3`).
  - **`toon_kit.CELL_SIZES`:** Updated `"Fire Station": (4.2, 4.2)` and `"Chicken Coop": (2.0, 2.15)` (0 mismatches across all 22 city/suburban/rural types).
  - **`toon_kit.window()` `frame_depth` & Machine Shed:** Added backward-compatible `frame_depth=0.035` parameter (scales surround `FACE - frame_depth` and sill projection/thickness proportionally while remaining bit-for-bit identical at default `0.035`). Updated `rural_types.machine_shed.wall()` to pass `frame_depth=0.015` (7.5 cm surround on the 5 m cell, sitting cleanly proud of the 5 cm corrugated ribs instead of 17.5 cm).
  - **`toon_kit.Part.text()` `resolution=3`:** Lowered default `cu.resolution_u` from Blender's 12 to `3` (all signs now under 1k tris with identical visual appearance): `PUBLIC LIBRARY` `2,668 -> 940` (-64.8%), `CART RETURN` `2,004 -> 744` (-62.9%), `NOW SHOWING` `1,880 -> 656` (-65.1%), `SCHOOL` `1,704 -> 480` (-71.8%), `PINE HOLLOW RV` `1,616 -> 644` (-60.1%), `TICKETS` `1,024 -> 376` (-63.3%), `FIRE DEPT` `980 -> 440`, `BAKERY` `964 -> 424`, `DINER` `684 -> 288`, `SKYLINE` `668 -> 308`, `CITY HALL` `588 -> 300`, `CINEMA` (6 vertical chars) `580 -> 292`.
  - **`toon_kit._build_window_interior()`, `reveal_liner()`, & `interior_palette()`:** Fixed `Part.reveal_liner()` face winding so all reveal normals point inward (`inward_ok=True`, 17/17 faces), moved `_build_window_interior()` treatment depth to `y_treat = y_glass + 0.020` for both rect and arch windows (right behind glazing and muntins, clear of the deeper `reveal_liner` tunnel and distinct from `building_types.window_backing` at `+0.015`), tightened room depth (`0.12` arch / `0.16` rect), upgraded `variant == 4` from a 22% top shade to a 38% lowered roller shade + room detail, and calibrated the darkest `interior_palette()` wall/blind/curtain albedos so arched and dark-framed windows show legible blinds/curtains/room depth without per-module backing (verified in standalone dark-frame render).
  - **`city_street.build_clutter()` `Clutter AC`:** Lowered `segments=2 -> 1`, replaced 54 individual capped 6-sided wire grille cylinders with 3 continuous 3-sided lofted wire rings (`n_g=10`) + `seg=4` spokes, trimmed shroud/motor/boot/pipe segments and louver count (`7 -> 5`), and dropped redundant inner top-deck bevels: `Clutter AC` dropped **`2,976 -> 1,100` tris** (-63.0%) with identical silhouette.
  - **`toon_kit.mat()` sheen export fix (from 36):** When `sheen > 0`, sets `Sheen Weight = 1.0` and `Sheen Tint = (s, s, s, 1.0)` (canonical `KHR_materials_sheen`). Verified GLB round trip on `Flag Navy` (`sheen=0.35`): before fix re-imported as `Weight=1.0, Tint=(1, 1, 1, 1)` (full white veil); after fix re-imports as exact `Weight=1.0, Tint=(0.35, 0.35, 0.35, 1.0)`.
  - **glTF ORM warning (from 34, 35, 45):** Investigated Blender 5.3's `io_scene_gltf2/blender/exp/material/texture.py:270-276` (`__gather_sampler`): it builds an un-deduplicated list `shader_nodes = [get_texture_node_from_socket(s, ...) for s in blender_shader_sockets]` across Occlusion/Roughness/Metallic and logs `"More than one shader node tex image used for a texture"` whenever `len(shader_nodes) > 1`. Because `toon_kit.mat()` feeds all 3 channels from a single `ORMTex` node via one `ShaderNodeSeparateColor`, every entry points to the exact same node and sampler; the exported packed ORM texture is exact and the warning is strictly harmless. Documented in a code comment right above `ORMTex` in `toon_kit.mat()`.
  - **Verification:**
    - `python3 -m py_compile scripts/blender/toon_kit.py scripts/blender/gd_building.py scripts/blender/suburban_types.py scripts/blender/rural_types.py scripts/blender/city_street.py` -> `py_compile: OK`
    - `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --check` -> `check: ok`, `real 0m37.627s` (all 10 city, 8 suburban, 4 rural types placed deterministically, zero errors)
    - GLB round trips (export -> empty scene re-import -> render, 100% tri/material/sheen parity, 1:1 visual match; manifest `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/52/glb/roundtrip_summary.json`):
      - `suburban-mid-century`: `17.95 MB`, `12,768 -> 12,768` tris, `30 -> 30` mats, `Interior Curtain Linen` sheen `{weight: 1.0, tint: [0.35, 0.35, 0.35, 1.0]}`
      - `city-fire-station`: `13.53 MB`, `121,894 -> 121,894` tris, `25 -> 25` mats, `Interior Curtain Linen/Slate` sheen `{weight: 1.0, tint: [0.35, 0.35, 0.35, 1.0]}`
      - `rural-machine-shed`: `11.66 MB`, `27,168 -> 27,168` tris, `19 -> 19` mats
      - `city-town-hall`: `14.79 MB`, `142,384 -> 142,384` tris, `26 -> 26` mats, `Flag Navy`, `Flag Crimson`, `Interior Curtain Linen` sheen `{weight: 1.0, tint: [0.35, 0.35, 0.35, 1.0]}`
    - Renders & contact sheets (base `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/52`):
      - Before/after sheets: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/52/sheets/compare-before-after-1.png`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/52/sheets/compare-before-after-2.png`
      - Direct vs GLB round-trip sheet: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/52/sheets/compare-glb-roundtrip.png`
      - Standalone dark-framed arched & rectangular window test (no `window_backing`): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/52/glb/dark-frame-window-test.png`
      - Full-catalog skim sheets (107 renders in `after-all/`, zero breakage): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/52/sheets/after-all-buildings.png`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/52/sheets/after-all-other.png`
      - Individual before/after dirs: `before/` and `after/` (12 affected assets + module sheets) and `after-all/` (full 107-image set).
- 2026-12-06 (coordinator review): Accepted. Before/after sheets show no regressions, Mid-Century roof clear, dark-framed arched/rect windows show interiors. Stone in the window test shows two-scale masonry: filed as ticket 54. Cleanup of now-redundant `building_types._lowpoly_text()` / `window_backing()` left for a later pass.
