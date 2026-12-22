# 32: Roof generator: clean hips and gables, eaves and ridge caps

**What to build:** Fix the GD pitched-roof generator: no sawtooth pyramid ridges or faceted fans; gables close properly (including the School T-wing void); the landmark sits on the ridge for even `ny`; gable-end walls are always present. Add real eaves and overhangs, fascia, gutters and ridge caps as generated geometry, with roof UVs aligned to the slope so shingle and seam textures run the right way.

**GLB constraint:** only changes that survive a glTF/GLB export of the asset: mesh geometry, normals, UVs, vertex colours and glTF PBR materials (base colour, metallic-roughness, normal, occlusion and emissive image textures; KHR transmission, IOR, clearcoat, sheen, specular, emissive_strength). Procedural shader nodes must be baked to image textures. No render, lighting, world, layout or camera changes. The source review is ticket 28 (common).

**Files:** `scripts/blender/gd_building.py`

**Blocked by:** None (can start immediately)

**Status:** done

## Acceptance

- [x] R8: hip and gable surfaces are planar per face, with no sawtooth or faceting
- [x] Gable-end walls are closed on every footprint (rect, L, U, T, courtyard)
- [x] Eave overhang, fascia, gutter and ridge cap geometry
- [x] Slope-aligned UVs on roof faces
- [x] Landmarks seated on the ridge for even and odd lot depths
- [x] R21 (roof part): School T-wing roof closed
- [x] Re-rendered with `scripts/blender/render_assets.py --only <asset>`, and the before/after images are linked in Comments
- [x] A GLB export round trip (export, re-import into an empty scene) shows the same look

## Comments

- 2026-12-06: Split from ticket 28 (common) on request: one ticket per area, GLB-retainable changes only.
- 2026-12-06: Replaced the per-cell 4-triangle fan and axial distance field in `scripts/blender/gd_building.py` with an exact Chebyshev ($L_\infty$) straight-skeleton distance to designated per-footprint exterior eave segments evaluated on a 5x5 diagonal-split cell mesh (aligned to any `Roof Max Rise` cap line). Added mitered eave/rake overhangs, soffits, fascia, open U-channel gutters, sloped bargeboards, convex ridge/hip caps, closed 4-direction gable-end walls, ridge-snapped landmark seating with flashing curbs, and metre-scale slope-aligned `UVMap` (`CORNER` `FLOAT2`). Verified `world.py --seed 3 --no-rural --check` (`check: ok`) and GLB export/re-import round trip (`/tmp/gdshots/t32/modern-farmhouse.glb` -> `/tmp/gdshots/t32/glb-roundtrip-modern-farmhouse.png`). Before/after renders:
  - `suburban-modern-farmhouse`: before `/tmp/gdshots/assets/suburban-modern-farmhouse.png` -> after `/tmp/gdshots/t32/suburban-modern-farmhouse.png`
  - `suburban-colonial`: before `/tmp/gdshots/assets/suburban-colonial.png` -> after `/tmp/gdshots/t32/suburban-colonial.png`
  - `suburban-ranch-house`: before `/tmp/gdshots/assets/suburban-ranch-house.png` -> after `/tmp/gdshots/t32/suburban-ranch-house.png`
  - `suburban-cape-cod`: before `/tmp/gdshots/assets/suburban-cape-cod.png` -> after `/tmp/gdshots/t32/suburban-cape-cod.png`
  - `city-school`: before `/tmp/gdshots/assets/city-school.png` -> after `/tmp/gdshots/t32/city-school.png`
  - `rural-barn`: before `/tmp/gdshots/assets/rural-barn.png` -> after `/tmp/gdshots/t32/rural-barn.png`
  - `rural-farmhouse`: before `/tmp/gdshots/assets/rural-farmhouse.png` -> after `/tmp/gdshots/t32/rural-farmhouse.png`
  - `city-town-hall`: before `/tmp/gdshots/assets/city-town-hall.png` -> after `/tmp/gdshots/t32/city-town-hall.png`
  - `city-bakery` (mansard check): before `/tmp/gdshots/assets/city-bakery.png` -> after `/tmp/gdshots/t32/city-bakery.png`
- 2026-12-06 (coordinator re-review, current code, `renders/review/r31-32-buildings.png` in the coordinator scratchpad): Accepted. Glass and interiors read correctly; roofs planar with eaves, School T-wing closed.
