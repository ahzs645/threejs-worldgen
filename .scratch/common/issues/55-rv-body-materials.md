# 55: RV and caravan body materials read as tiled grime

**Status:** resolved
**Blocked by:** none
**Found:** 2026-12-06, coordinator re-review of ticket 37 (`renders/52/after-all/rv-*.png`, close-up `renders/review/zoom-rv-road.png` in the coordinator scratchpad)
**Files:** `scripts/blender/suburbs.py` (RV builders)

## Problem

- Class A motorhome and travel trailer: the white gelcoat body carries a repeating square blotch pattern (looks like a stone/plaster texture tiled on the panels). Real RV gelcoat is smooth, glossy, with soft streaks under the roof edge and around windows.
- Windows on all RVs are flat black with no reflection, tint or frame rubber.
- Aluminium caravan: blotchy dented-patch texture instead of polished/brushed aluminium panels with visible rivet lines and panel seams; the front window band is a dark slab.

## Acceptance

- [x] Smooth glossy gelcoat with subtle streak weathering, no tiled pattern visible at 3 m
- [x] Tinted, reflective window glass (transmission or dark glass with clearcoat) with rubber surrounds
- [x] Aluminium caravan: brushed/polished panels, rivet rows and seams, wraparound front windows reading as glass
- [x] Before/after renders via `render_assets.py --only rv-`; GLB round trip keeps the look

## Comments

- 2026-12-06: Rebuilt all RV materials and window/caravan surface builders in `scripts/blender/suburbs.py` (`rv_models` and local GLB-safe baked PBR helpers; `toon_kit.py` untouched) using deterministic cached PNG texture sets (`scripts/blender/assets/baked/rv_*`) wired 1:1 to glTF 2.0 PBR (`Principled BSDF` + `glTF Material Output` Occlusion + `KHR_materials_clearcoat` / `KHR_materials_ior` / `KHR_texture_transform`):
  - **Root cause fixed:** RV bodies, trim, AC shrouds, and Airstream aluminium had used `archetype="metal"`, inheriting CC0 `metal_plate_02` (mottled 2 m industrial steel plate), while `RV Tinted Glass` inherited `toon_kit`'s `eff_alpha=0.40` + `BLENDED` over a flat black backing (`Part.box` Case C also intercepted `-Y` side windows).
  - **Smooth glossy gelcoat (Motorhome Sand, Motorhome White, Travel Trailer):** Replaced tiled `metal_plate_02` with a non-tiling `1024×1024` 2-side gelcoat atlas (`rough ~0.165`, `coat=0.90`, `coat_rough=0.035`, `metal=0.0`) mapped 1:1 to each RV's side walls (`_apply_gelcoat_uvs`), with soft vertical rain-wash streaks originating under the roof drip rail and window bottom corners plus subtle lower-skirt road film. Upgraded stripes, AC shrouds, roof vents, propane tanks, and stamped diamond-plate nose guards to blotch-free baked PBR maps and smoothed the Travel Trailer's curved nose loft.
  - **Tinted reflective window glass & rubber surrounds (all 4 RVs):** Replaced flat black glass with zero-stipple glossy solar-tinted automotive glass (`RV Tinted Glass` / `RV Windshield Glass`: deep cool blue-slate tint, `rough=0.020–0.024`, `metal=0.38–0.42`, `coat=1.0`, `coat_rough=0.010–0.012`, `alpha=0.76–0.84` `BLEND`) on gently crowned/curved glass surfaces (bypassing `Part.box` interception) over recessed cabin interiors with pleated RV day/night shades and readable cab dashboard/seats/steering wheel. Added crisp beveled black EPDM rubber weatherstrip surrounds (`RV EPDM Rubber`), anodized sash frames, sliding mullions, and top drip-rail lips.
  - **Aluminium caravan (Airstream):** Upgraded the bullet hull to a smoother 32-segment arch and 10-station cosine-spaced bullet nose/tail, wrapped in cylindrical `(panel_u, arch_v)` UVs (`_apply_airstream_uvs`) with a `1024×1024` brushed/polished Alclad sheet map (`Airstream Riveted Alclad`: per-panel tone/roughness sheen, fine directional brushed grain, circumferential & longitudinal lap-seam steps/creases, and staggered double rows of bucked dome-head rivets) paired with crisp 3D circumferential lap-seam ribs and physical dome rivets. Rebuilt the 3-panel wraparound front/rear panoramic windows using exact bullet-surface evaluation (`_bullet_surface_pt` / `_bullet_surface_normal`) and Z-subdivided frames/mullions so the rubber gasket, silver bezel, two mullions, and curved tinted reflective glass hug the bullet nose flush, and conformed the side awning windows and stamped diamond-plate lower nose rock guards to the exact curved skin.
  - **Verification:**
    - `blender -b --factory-startup --python scripts/blender/render_assets.py -- --out /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/before --only rv-` (exit 0, 6 images)
    - `blender -b --factory-startup --python scripts/blender/render_assets.py -- --out /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/after --only rv-` (exit 0, 6 images)
    - GLB export + empty-scene re-import round trip for all 4 RVs (exit 0; visual parity confirmed pixel-for-pixel):
      - `rv-motorhome-sand.glb`: 2139 KB, 20/20 full PBR+ORM+Norm+AO mats, 60 images, 11,944 polys
      - `rv-motorhome-white.glb`: 2136 KB, 20/20 full PBR+ORM+Norm+AO mats, 60 images, 11,944 polys
      - `rv-travel-trailer.glb`: 3084 KB, 21/21 full PBR+ORM+Norm+AO mats, 63 images, 8,780 polys
      - `rv-aluminium-caravan.glb`: 2746 KB, 18/18 full PBR+ORM+Norm+AO mats, 54 images, 22,794 polys
    - `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --check` -> exit 0 (`check: ok`; `suburbs: {'houses': 186, 'cul-de-sacs': 30, 'supermarkets': 2, 'rv pads': 30, 'parked cars': 223}`).
  - **Renders:**
    - Before:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/before/rv-motorhome-sand.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/before/rv-motorhome-white.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/before/rv-travel-trailer.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/before/rv-aluminium-caravan.png`
    - After:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/after/rv-motorhome-sand.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/after/rv-motorhome-white.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/after/rv-travel-trailer.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/after/rv-aluminium-caravan.png`
    - GLB round trips:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/glb/rv-motorhome-sand-glb-roundtrip.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/glb/rv-motorhome-white-glb-roundtrip.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/glb/rv-travel-trailer-glb-roundtrip.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/55/glb/rv-aluminium-caravan-glb-roundtrip.png`
- 2026-12-06 (coordinator review, `renders/review/r55.png` in the coordinator scratchpad): Accepted. Gelcoat blotches gone, tinted reflective glass with rubber surrounds, caravan panels/rivets/wraparound glass, GLB matches. Nit: trailer front skirt road film slightly heavy. Kit follow-ups filed as 57.
