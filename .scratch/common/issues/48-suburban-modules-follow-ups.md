# 48: Suburban modules follow-ups from the ticket 34 review

**What to build:** Fix the realism nits the coordinator saw in the ticket 34 renders, plus two bugs the agent
reported in shared files. Same GLB constraint as ticket 28's children: only changes a glTF/GLB export retains; no
renderer, sky, lighting, layout or camera work.

**Files:** `scripts/blender/suburban_types.py` (items 1–3); `scripts/blender/gd_building.py` (item 4);
`scripts/blender/toon_kit.py` (item 5).

**Blocked by:** None (can start immediately). Items 4 and 5 touch shared files: run them only while no other agent
edits `gd_building.py` or `toon_kit.py`.

**Status:** resolved

## Acceptance

- [x] Supermarket sign: individual dimensional channel letters (returns, faces, raceway) on the fascia, not a green
      panel with a cork-like frame that reads as a chalkboard
- [x] Cape Cod walls read as weathered cedar shingles (staggered courses with visible butts and shadow lines), not
      painted block
- [x] RV Park Office logs read as round logs (curved profile, checking and colour variation per log); shutters don't
      sit between log courses
- [x] `gd_building.make_building()` takes a per-type roof clutter density; Mid-Century (residential) gets about 0 so
      it loses the commercial satellite dish, vents and AC units (completed in ticket 52 / `1494414`)
- [x] `toon_kit.shape("arch")` doesn't emit a duplicate closing vertex when `h <= w/2` (it inverted bevel normals);
      remove the workaround in `suburban_types.py` once it's fixed (completed in ticket 52 / `1494414`)
- [x] Before/after renders via `render_assets.py --only suburban`, and a GLB round trip

## Comments

- 2026-12-06: Filed from the coordinator's review of ticket 34 (sheets in `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/34/`). Items 4 and 5 were reported by the
  ticket 34 agent. GLB size (18–26 MB per house) is logged on ticket 39.
- 2026-12-06: Completed items 1–3 in `scripts/blender/suburban_types.py` (items 4 and 5 deferred: shared files `gd_building.py` and `toon_kit.py`; status kept `ready-for-agent`):
  - **1. Supermarket sign (`supermarket` / `_channel_letter_row` / `_font_layer`):** Removed the cedar box frame and dark-green chalkboard backing on the entry tower; replaced with a clean light precast/stucco architectural fascia, aluminum coping/cornice belt-course, and individual dimensional channel letters (`"FRESH"` / `"MARKET"`) featuring deep metallic returns (`19–21 cm`), brushed-aluminum trim-cap rims, glossy acrylic faces, and auto-fitted horizontal anodized aluminum raceways with wall anchor brackets.
  - **2. Cape Cod weathered cedar shingles (`cape_cod` / `_add_shingle_wedge` / `_add_shingle_wedge_x`):** Replaced bright uniform `Cedar Shingle White` flat walls with 17 staggered courses of real 3D tapered weathered coastal cedar shingles (`~16.9 cm` exposure, varied `14.5–24.4 cm` split widths, `~7 mm` vertical keyways over dark shadow backing, subtle organic butt stagger and thickness variation, 4 natural driftwood/silvered cedar vertical-grain wood tones) on all walls and dormer cheek walls, paired with a matching narrow-tab weathered cedar shingle gable material (`tile=(0.76, 1.32)`).
  - **3. RV Park Office round logs & proud shutters (`rv_office` / `_round_log_span`):** Upgraded horizontal log courses (`n_logs = 9`) and interlocking saddle-notched corners from flat-shaded `seg=8` octagons to smooth curved `seg=16` world-metric circular round logs across 5 natural peeled-pine/cedar log wood materials (per-log colour variation), with true 3D recessed tapered longitudinal drying checks (`V-grooves`) along the logs and varied radial end-grain check splits at corner ends; replaced shallow shutters with proud timber window/door buck casings and exterior board-and-batten rustic lodge shutters + iron strap hinges mounted cleanly over the log bellies (`FACE - 0.042..0.065`, clear of log crests at `FACE - 0.038`).
  - **Verification:**
    - Mesh/PBR audit across all 8 suburban types: `AUDIT BAD_NORMALS: []`, `AUDIT NO_UV: []`, `AUDIT UNBAKED_PROC_MATS: []`.
    - `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --no-rural --check` → `check: ok` (`suburbs: {'houses': 186, 'cul-de-sacs': 30, 'supermarkets': 2, 'rv pads': 30, 'parked cars': 223}`).
    - GLB round trip (100% tri & material preservation, 1:1 visual match):
      - `Supermarket`: `27.92 MB`, `orig_tris=83,020` / `imp_tris=83,020`, `36/36` materials (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/glb/suburban-supermarket.glb`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/glb/suburban-supermarket-glb-roundtrip.png`).
      - `Cape Cod`: `25.74 MB`, `orig_tris=87,782` / `imp_tris=87,782`, `31/31` materials (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/glb/suburban-cape-cod.glb`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/glb/suburban-cape-cod-glb-roundtrip.png`).
      - `RV Park Office`: `25.08 MB`, `orig_tris=59,926` / `imp_tris=59,926`, `34/34` materials (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/glb/suburban-rv-park-office.glb`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/glb/suburban-rv-park-office-glb-roundtrip.png`).
  - **Renders & sheets** (base `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48`):
    - Side-by-side before/after sheet: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/compare-48-before-after.png`
    - Close-ups sheet: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/compare-48-closeups.png`
    - GLB round-trip comparison sheet: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/compare-48-glb-roundtrip.png`
    - Individual close-ups:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/closeups/closeup-supermarket-sign.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/closeups/closeup-cape-cod-shingles.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/closeups/closeup-cape-cod-macro.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/closeups/closeup-rv-office-logs.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/48/closeups/closeup-rv-office-macro.png`
    - Before / After full renders (`before/` -> `after/`):
      - `suburban-supermarket.png` (+ `-modules.png`), `suburban-cape-cod.png` (+ `-modules.png`), `suburban-rv-park-office.png` (+ `-modules.png`) under `before/` and `after/`.
- 2026-12-06: Coordinator review: items 1–3 accepted from the close-up sheet. Dimensional channel letters on a precast
  fascia, cedar shingle courses, round logs with proud shutters. Logs are still a little orange and clean (weathering
  nit). Items 4–5 moved to ticket 52, so this ticket is resolved. The GLB size growth (25–28 MB) is tracked on 39.
- 2026-12-06: Deferred items 4–5 (`gd_building.make_building()` per-type `clutter_density=0.0` on Mid-Century and `toon_kit.shape("arch")` fix + workaround removal in `suburban_types.py`) completed in ticket 52.
- 2026-12-06: Polished `rv_office` log materials in `scripts/blender/suburban_types.py` (desaturated orange cast and bumped roughness/weathering on `log_mats`, `gable_logs`, and `log_ends` to address coordinator review nit), verified items 1–3 (`576df1d`) and 4–5 (`1494414`), and checked off the remaining acceptance boxes.
