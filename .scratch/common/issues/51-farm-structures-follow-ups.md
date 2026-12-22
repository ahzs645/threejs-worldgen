# 51: Farm structures follow-ups from the ticket 35 review

**What to build:** Fix the realism nits the coordinator saw in the ticket 35 renders, plus two shared-file items the
agent reported. Same GLB constraint as ticket 28's children: only changes a glTF/GLB export retains; no renderer, sky,
lighting, layout or camera work.

**Files:** `scripts/blender/rural.py` (`silo`, `hay_bale` and their helpers only); `scripts/blender/toon_kit.py`
(items 3–4)

**Blocked by:** 36 (edits `rural.py`; land it first). Items 3–4 touch `toon_kit.py`: run them only while no other
agent edits or imports it mid-run (ticket 45).

**Status:** done (rural.py items done here; toon_kit.py items 3–4 done in ticket 52)

## Acceptance

- [x] Concrete stave silo: hoops at real spacing (sparser near the top), and staves read as weathered grey concrete
      with stave joints, staining and rust drips; no white "wire cage" look from a distance
- [x] Round bale end: the windrow spiral is irregular (varying width, breaks, loose straw), not even concentric rings
- [ ] `toon_kit.CELL_SIZES["Chicken Coop"]` matches the coop's new (2.0, 2.15) cell *(moved to 52)*
- [ ] `toon_kit.window()` frame depth is parameterised, so the Machine Shed's 5 m cell doesn't get a 17.5 cm-deep
      surround *(moved to 52)*
- [x] `Farmer.field` / `crop_group()` plant-count reporting: pass real spacing (corn 0.76×0.27, wheat 0.34×0.34) and
      drop the internal density multiplier so `world.py --check` prints true counts with unchanged planted density
- [x] Before/after renders via `render_assets.py --only farm-`, and a GLB round trip

## Comments

- 2026-12-06: Filed from the coordinator's review of ticket 35 (sheets in `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/sheets/`).
- 2026-12-06: Added from ticket 36: `Farmer.field` still reports corn and wheat plant counts from the old spacing
  (0.76×0.60 and 0.50×0.50), while `crop_group()` now plants at 0.27 m and 0.34 m (about 2.2× denser). Pass the
  real spacing and drop the multiplier inside `crop_group()`, so `world.py --check` counts are true.
- 2026-12-06: Completed all `rural.py` items (items 3–4 for `toon_kit.py` moved to ticket 52, left unticked):
  - **Concrete stave silo (`_SILO_CONCRETE_HOOP_ZS`, `_silo_concrete_mat()`, `silo()`):**
    - Replaced the 16 chunky 5 cm dark iron bands with 18 slim (~20 mm round-profile) weathered galvanized/oxidized steel tension rods (`Silo Hoop Rod`) and compact turnbuckle lugs at pressure-graded spacing from `0.36 m` near the base to `1.50 m` near the top (`0.68..13.35 m`, ~4× sparser near top). Softened the ladder/cage (`Silo Band`) to weathered galvanized steel and grounded `Silo Foundation` to matching weathered concrete grey.
    - Upgraded `_silo_concrete_mat()` to a 1024×1024 full-height (`V` spanning `0.48..14.00 m`, `U` wrapping 2× cleanly around circumference) GLB-safe baked PBR texture blending scanned CC0 `brushed_concrete` grain/roughness/AO/normals with 34×18 half-staggered flat-faced precast staves (`~0.26 m × 0.75 m`), cool-neutral weathered grey Portland concrete albedo, top dome-eave rain-wash, lower-third damp/mineral staining, and organic iron-oxide rust drips aligned directly beneath every real tension-rod elevation. Verified at ~40 m and ~5 m: no white "wire cage" look.
  - **Round bale end (`_hay_bale_mats()`, `hay_bale()`):**
    - Replaced the regular 7.2-turn pastry spiral in `_hay_bale_mats()` with a 1024×1024 irregular windrow spiral using a monotone non-uniform layer-density LUT (~2.8× width variation), off-center tangled core, angular/spatial domain warping, genuine breaks (intermittency dropping to 0 across ~35% of each turn), secondary forking folds, ~1,350 layered windrow straw bundles + 220 tangled core bundles + 620 loose cross-cutting surface stems bridging crevices, and binomial-antialiased normal derivation.
    - Removed the sinusoidal concentric spiral mesh ripple in `hay_bale()`, replaced with irregular asymmetric baler-chamber lumpiness + recessed core + rotated opposite end UVs, slimmed twine wraps (`radius=0.0055`) with subtle cinch grooves, and added delicate 3D 4-sided tubular loose straw wisps along the frayed end rims and faces (all kept cleanly above `z >= 0.03 m`).
  - **Crop plant-count reporting (`crop_group()`, `Farmer.field()`):**
    - Passed real spacings `(0.76, 0.27)` for corn and `(0.34, 0.34)` for wheat in `Farmer.field()` and dropped the `0.45`/`0.68` internal multipliers in `crop_group()` (keeping `is_row_crop = Row Spacing > 0.65` and all planting/furrow geometry identical).
  - **Verification:**
    - `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --check` -> exited 0, zero warnings, `check: ok`.
    - Before vs after counts (verified both printed estimate AND actual evaluated Geometry Nodes `deps.object_instances`):
      - Before: reported `corn plants: 130338`, `wheat plants: 36663`; actual evaluated instances `288978` corn (`Farm 0/1/2 Corn: 35910`, `Farm 0/2 Far Corn: 90624`) and `78588` wheat (`Farm 0/1/2 Wheat: 26196`).
      - After: reported `corn plants: 288978`, `wheat plants: 78588`; actual evaluated instances `288978` corn and `78588` wheat (every field identical to the single stalk).
    - GLB export -> empty-scene re-import -> render round trips (all 3 visually identical to direct renders):
      - `farm-silo-concrete`: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/51/glb/farm-silo-concrete.glb` (10324.8 KB, 1 mesh, 11,756 tris, 7 materials, 21 textures, `KHR_texture_transform`) -> `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/51/glb/farm-silo-concrete-roundtrip.png`
      - `farm-silo-harvestore`: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/51/glb/farm-silo-harvestore.glb` (5385.0 KB, 1 mesh, 8,372 tris, 6 materials, 18 textures, `KHR_materials_clearcoat`, `KHR_texture_transform`) -> `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/51/glb/farm-silo-harvestore-roundtrip.png`
      - `farm-round-bale`: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/51/glb/farm-round-bale.glb` (7252.1 KB, 1 mesh, 6,986 tris, 3 materials, 9 textures, `KHR_texture_transform`) -> `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/51/glb/farm-round-bale-roundtrip.png`
    - Contact sheets:
      - Before vs after: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/51/sheets/compare-before-after.png`
      - Silo ~40 m & ~5 m + bale close-ups: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/51/sheets/silo-distance-and-closeups.png`
      - Direct vs GLB round trip: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/51/sheets/compare-glb-roundtrip.png`
    - Individual renders under `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/51/{before,after,closeups}/`:
      - `before/` & `after/`: `farm-silo-concrete.png`, `farm-silo-harvestore.png`, `farm-water-trough.png`, `farm-round-bale.png`, `world-farm-aerial.png`
      - `closeups/`: `silo-concrete-40m.png`, `silo-concrete-5m-mid.png`, `silo-concrete-5m-low.png`, `bale-end-closeup.png`, `bale-end2-closeup.png`
- 2026-12-06: Coordinator review: accepted.
  - Silo reads as weathered concrete staves with slim rods and rust drips under them; no cage look at 40 m.
  - Bale end is an irregular windrow.
  - Plant counts are now true (corn 288,978; wheat 78,588; density unchanged).
  - Nit: some straws in the bale normal map show notched, ladder-like edges (aliased bake).
  - Items 3–4 moved to 52, so this ticket is resolved.
- 2026-12-06: Deferred items 3–4 (`toon_kit.CELL_SIZES["Chicken Coop"] = (2.0, 2.15)` and `toon_kit.window()` `frame_depth` parameterisation used by Machine Shed) completed in ticket 52.
