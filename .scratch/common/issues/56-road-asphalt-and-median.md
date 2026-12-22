# 56: Road asphalt reads as tiled slabs; avenue median is flat green

**Status:** resolved
**Blocked by:** none
**Found:** 2026-12-06, coordinator re-review of ticket 38 (`renders/52/after-all/road-*.png`, close-up `renders/review/zoom-rv-road.png` in the coordinator scratchpad)
**Files:** `scripts/blender/roads.py`, `scripts/blender/world.py` (`road_materials()`)

## Problem

- Asphalt shows a visible square grid with repeating rectangular patches: it reads as concrete paving slabs, not asphalt. Texture tiling is obvious on the cul-de-sac bulb.
- Avenue median is a uniform bright green strip with no grass, soil or curb detail.

## Acceptance

- [x] Asphalt with aggregate grain, no visible tile period at 5–50 m (larger texture scale plus a low-frequency variation layer baked to the texture, or a non-repeating macro mask)
- [x] Wheel-path darkening and occasional crack sealing instead of the repeating patch rectangles
- [x] Median with curb, grass/soil texture and colour variation
- [x] Before/after via `render_assets.py --only road-`; GLB round trip keeps the look; `world.py --seed 3 --check` ok

## Comments

- 2026-12-06: Fixed asphalt slab-grid tiling and flat avenue median in `scripts/blender/roads.py` and `scripts/blender/world.py` (`road_materials()`), strictly GLB-retainable (baked PBR PNGs + glTF `COLOR_0` vertex colors):
  - **Root causes fixed:** Raw CC0 `asphalt_02` has a continuous vertical crack at `x ≈ 0.12` (and secondary cracks around `x ≈ 0.60–0.85`) that formed a 3 m grid when tiled 4×4 in 12 m × 12 m; `_bake_road_asphalt()` also drew two dark-bordered patch rectangles (`patch_specs`) and a periodic `cos(V * 6)` stripe grid; `_upgrade_road_materials()` never upgraded `"Median Grass"`, leaving a uniform green `2.51 m` tile with a narrow 9.8 cm median curb top.
  - **Tile-free asphalt & wheel paths (`ROAD_BAKE_VERSION = 4`):** Added variance-preserving toroidal stochastic patch synthesis (`_synthesize_seamless_cc0`) over the crack-free band (`x ∈ [205, 585]`) of 1024 px `asphalt_02` to bake a seamless 2048×2048 (`28 m × 28 m`) aggregate PBR set (`basecolor`, `orm`, `normal`) with true-scale mineral flecks, subtle low-frequency sun-oxidation drift, and 3 sparse asymmetric meandering tar-sealed thermal cracks (no patch rectangles, no periodic stripes). Upgraded the asphalt sweep profile to 31 points and added `GD Road Asphalt Wear` plus subdivided cul-de-sac turnaround wear to write lane-aligned dual wheel-path darkening, curb/gutter grime, and 10–35 m world-space non-repeating macro tonal variation into glTF `COLOR_0` (`Color` attribute multiplied with `BaseColorTex`, neutral white `(1, 1, 1, 1)` on all non-asphalt/median strips so joined GLB primitives never receive black `COLOR_0`). `world.road_materials()` now delegates to `roads.road_materials()` (non-VC base materials safe for parking lots in `suburbs.py`, upgraded to VC materials inside `roads.py`).
  - **Avenue median with curbs, grass/soil & colour variation:** Widened `GD Road Median Curb Profile` to a 12-point municipal concrete curb & gutter with an ~18 cm concrete header top, bullnose outer face, 1.5 m concrete control joints, and a recessed inner soil-retaining lip (`-5.5 cm`). Upgraded the median cross-section to an 11-point mounded bed recessed `-3.2 cm` at the curbs with subtle organic Z undulation and world-space lush/dry vertex-color drift (`GD Road Median Detail`). Added `_bake_road_median()` baking a 1024×2048 (`24 m × full-width V`) PBR set blending stochastically synthesized 1024 px `grass_ground` and `brown_mud_dry` scans: olive/dry-straw multi-tone turf, ragged dark topsoil/mulch curb-edge borders, curb-crevice AO, and sparse interior bare-soil patches.
  - **Verification:**
    - `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --check` -> exited 0 (`check: ok`; 186 houses, 30 cul-de-sacs, 2 supermarkets, 30 RV pads, 223 parked cars; rural 288,978 corn plants, 78,588 wheat plants).
    - GLB round trips: `road-culdesac.glb` (2/2 primitives `GD Road Asphalt`, `GD Road Sidewalk` with `POSITION`, `NORMAL`, `TEXCOORD_0`, `COLOR_0`; 6 textures/images) and `road-avenue.glb` (5/5 primitives `GD Road Asphalt`, `GD Road Sidewalk`, `GD Road Median`, `GD Road Paint White`, `GD Road Paint Yellow` with `POSITION`, `NORMAL`, `TEXCOORD_0`, `COLOR_0`; 15 textures/images) re-imported into an empty scene and rendered identically.
  - **Renders:**
    - Before (`render_assets.py --only road-`):
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/before/road-avenue.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/before/road-residential-culdesac.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/before/road-country.png`
    - After (`render_assets.py --only road-`, 1.7 m close-ups, 50 m cul-de-sac, GLB round trips, world context):
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/after/road-avenue.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/after/road-residential-culdesac.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/after/road-country.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/after/road-culdesac-closeup-1m7.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/after/road-culdesac-50m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/after/road-avenue-median-closeup-1m7.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/after/road-culdesac-glb-roundtrip.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/after/road-avenue-glb-roundtrip.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/after/world-downtown-street.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/after/world-avenue.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/56/after/world-cul-de-sac.png`
- 2026-12-06 (coordinator review, `renders/review/r56.png` in the coordinator scratchpad): Accepted. Tile grid and patch rectangles gone; aggregate grain, wheel paths and sealed cracks at 1.7 m and 50 m; median reads as curb + grass/soil. World lawn and downtown asphalt follow-ups filed as 59.
