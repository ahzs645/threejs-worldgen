# 49: City modules follow-ups from the ticket 33 review

**What to build:** Fix the realism nits the coordinator saw in the ticket 33 renders. Same GLB constraint as ticket
28's children: only changes a glTF/GLB export retains; no renderer, sky, lighting, layout or camera work.

**Files:** `scripts/blender/building_types.py` (items 1–3); `scripts/blender/toon_kit.py` `CELL_SIZES` (item 4)

**Blocked by:** None (can start immediately). Item 4 touches a shared file: run it only while no other agent edits
`toon_kit.py`.

**Status:** resolved

## Acceptance

- [x] Cinema parapet: no castle-style merlons; use an Art Deco stepped or fluted parapet with coping
- [x] Town Hall and other ground and upper windows don't read as black holes: visible glazing reflections, frames
      and interior or blind backing (ticket 31's approach)
- [x] Apartments at about 610k triangles: cut it (instanced railings and fire-escape parts, fewer segments) to a sane
      budget without visible loss (target ≤ 200k)
- [ ] `toon_kit.CELL_SIZES["Fire Station"]` matches the new 4.2 m floor height *(deferred: shared file `toon_kit.py`)*
- [x] Before/after renders via `render_assets.py --only city-`, and a GLB round trip

## Comments

- 2026-12-06: Filed from the coordinator's review of ticket 33 (sheets in `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/`). The rooftop satellite dishes on
  the Diner and Cinema come from `city_street.build_clutter()` (ticket 37's area), not from this file.
- 2026-12-06: Completed items 1–3 in `scripts/blender/building_types.py` (item 4 deferred: shared file `scripts/blender/toon_kit.py` is in use by another agent; status kept `ready-for-agent`):
  - **Item 1 (Cinema parapet):** Replaced the gapped 3-step castle-merlon cornice blocks in `cinema.cornice()` with a continuous full-bay-width (`[-0.52, 0.52]`) 1930s Art Deco fluted terracotta parapet, glazed-teal speed-line frieze, projecting bronze cornice ledge, vertical buff/bronze flutes aligned with the wall pilasters, stepped overhanging bronze coping, and roof-side flashing.
  - **Item 2 (No black-hole windows):** Added GLB-safe low-poly `window_backing()` helper using `interior_palette()` baked PBR materials (tilted cream Venetian blinds / pleated linen curtains right behind `P["glass"]` + cool shaded interior room contour backing so glazing reflections and blinds both read crisply). Switched `town_hall` `wall`, `ground`, and `colonnade` windows from near-black `bronze` frames to painted classical ivory `P["white"]` sash & `(1, 2)` muntins, added classical arched springline transom & radial fanlight muntins on `town_hall.ground` and French-door muntins on `town_hall.balconette`, and added `window_backing()` / interior glass backing upgrades on `town_hall`, `cinema` (`wall`, `blade`), `brownstone.ground`, `bakery.turret`, `library` dome drum windows, `apartments.escape`, and `school.stair_tower` (warm shaded stairwell wall, landing, and diagonal stair flight).
  - **Item 3 (Apartments triangle budget ≤ 200k):** Added per-type `bevel_segments` support in `build_modules()` (`bevel_segments=1` on `Apartments`), converted slender wrought-iron balcony/railing/fire-escape pickets and ladder rails/rungs to unbeveled square-section wrought-iron bars, trimmed redundant segments/bevels on small Apartments dentils, quoins (`column(..., bevel=False)`), stringcourses, and NYC water tower (`seg=16`/`8`), and added `_lowpoly_text(..., res=3)` for repeated `"CORNER SHOP"` / `"12"` signage. Also disabled bevel on `town_hall.cornice` cylindrical balusters.
    - **Apartments triangle count (`5×5×6`, seed 109):** `610,286` → **`169,098` tris** (`-72.3%`, 3.6× reduction, `13,798` unique module tris across `14` shared/linked meshes / `239` instances, zero visible quality loss).
    - **Town Hall:** `238,762` → `142,464` tris (`33,984` unique tris / `10` shared meshes / `94` objects).
    - **Cinema:** `146,978` → `132,954` tris (`27,712` unique tris / `12` shared meshes / `102` objects).
  - **Verification:**
    - `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --no-rural --check` → `check: ok` (all 10 city types placed deterministically).
    - Before/after renders (`20` PNGs each via `render_assets.py --only city-`):
      - Before: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/49/before/`
      - After: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/49/after/`
      - Side-by-side Before | After | GLB sheet: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/49/compare-before-after-glb.png`
      - 1:1 Close-up Before | After | GLB sheet: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/49/compare-closeups-glb.png`
    - GLB round trips (export with shared/linked mesh data per module → re-import into empty scene → render; manifest `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/49/glb/roundtrip_summary.json`):
      - Cinema: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/49/glb/city-cinema.glb` (`24.03 MB`, `132,954 -> 132,954` tris, `27,712` unique tris, `12` unique meshes / `102` objs, `35 -> 35` mats) → `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/49/glb/city-cinema-glb-roundtrip.png`
      - Town Hall: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/49/glb/city-town-hall.glb` (`14.78 MB`, `142,464 -> 142,464` tris, `33,984` unique tris, `10` unique meshes / `94` objs, `26 -> 26` mats) → `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/49/glb/city-town-hall-glb-roundtrip.png`
      - Apartments: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/49/glb/city-apartments.glb` (`24.24 MB`, `169,098 -> 169,098` tris, `13,798` unique tris, `14` unique meshes / `239` objs, `42 -> 42` mats) → `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/49/glb/city-apartments-glb-roundtrip.png`
- 2026-12-06: Coordinator review: items 1–3 accepted. The merlons are gone; Town Hall windows read as glazed sashes
  with blinds; Apartments drop from 610k to 169k triangles with no visible change; the GLB round trip is identical.
  Item 4 moved to ticket 52 (shared kit fixes), so this ticket is resolved.
- 2026-12-06: Deferred item 4 (`toon_kit.CELL_SIZES["Fire Station"] = (4.2, 4.2)`) plus the shared follow-ups (`Part.text` resolution, `_build_window_interior` arch/dark-frame fix, `Clutter AC` triangle budget) completed in ticket 52.
