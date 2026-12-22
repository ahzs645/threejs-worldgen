# 38: Road geometry and surfaces

**What to build:** Fix the road node group's geometry and give roads exportable surfaces: cut the cul-de-sac sidewalk ring open at the road mouth; trim lane dashes at curve ends; add curve-aligned UVs on the asphalt, sidewalk and shoulder strips; textured asphalt (aggregate, patches, cracks, worn paint), concrete sidewalk panels with joints, a feathered gravel shoulder, and curb geometry with rounded edges.

**GLB constraint:** only changes that survive a glTF/GLB export of the asset: mesh geometry, normals, UVs, vertex colours and glTF PBR materials (base colour, metallic-roughness, normal, occlusion and emissive image textures; KHR transmission, IOR, clearcoat, sheen, specular, emissive_strength). Procedural shader nodes must be baked to image textures. No render, lighting, world, layout or camera changes. The source review is ticket 28 (common).

**Files:** `scripts/blender/roads.py`

**Blocked by:** 30 (materials)

**Status:** done

## Acceptance

- [x] R62: open cul-de-sac mouth
- [x] R62: dashes trimmed at curve ends
- [x] Curve-aligned UVs on every strip (U along the road in metres)
- [x] Textured asphalt, sidewalk and shoulder materials
- [x] Rounded curb profile geometry
- [x] Re-rendered with `scripts/blender/render_assets.py --only <asset>`, and the before/after images are linked in Comments
- [x] A GLB export round trip (export, re-import into an empty scene) shows the same look

## Comments

- 2026-12-06: Split from ticket 28 (common) on request: one ticket per area, GLB-retainable changes only.
- 2026-12-06: Implemented GLB-safe road geometry and PBR surface upgrades in `scripts/blender/roads.py`:
  - **Open cul-de-sac mouth (R62):** Replaced the 360° boolean cylinder sidewalk ring with a C1-continuous open bulb curb curve (`GD Road Cul-de-Sac`: 38° Bezier curb-return fillets meeting incoming street curbs flush + 48-segment circular arc) swept with the rounded sidewalk profile, paired with a watertight `FillCurve` asphalt bulb overlapping a 20 cm mouth underlap (+1 mm) with continuous incoming-road UVs.
  - **Trimmed lane dashes (R62):** Trimmed the dash-sampling curve by `2.5 m` at curve ends (`R + 2.5 m` before bulbs) with short-curve gating, realized dash instances with metric `UVMap`, and seated lines/dashes cleanly onto the analytical road crown (`GD Road Crown Z`).
  - **Curve-aligned UVs & rounded curbs:** Added modular `GD Road Sweep` sub-group storing `UVMap` (`FLOAT2`, `CORNER` domain, U = metres along curve with cyclic seam unwrap, V = across) on every strip (crowned asphalt, rounded-curb sidewalks & gutter pans, raised medians with rounded concrete curb headers, feathered gravel shoulders, solid lines, realized dashes, and cul-de-sac bulb/ring). Split sharp edges (>48°) and smooth-shaded rounded bullnose curb faces. Populated curve `materials` slots in `make_road()` so direct glTF/GLB exports carry all PBR materials 1:1.
  - **GLB-safe baked road PBR materials:** Upgraded standard road materials inside `roads.py` (preserving custom overrides such as `Campground Gravel`) using CC0 scans (`asphalt`, `concrete`, `gravel`) cached in `scripts/blender/assets/baked/`: `GD Road Asphalt` (12 m × 12 m aggregate, subtle repair patches, tar-sealed cracks, wheel wear), `GD Road Sidewalk` (1.5 m × 1.5 m concrete panels, scored control joints, tooled borders, broom finish), `GD Road Shoulder Gravel` (RGBA pebble-guided alpha-feathered gravel verge, `alphaMode: BLEND`), and weathered `GD Road Paint White` / `GD Road Paint Yellow`.
  - **Before / after & verification renders:**
    - Avenue: before `/tmp/gdshots/assets/road-avenue.png` -> after `/tmp/gdshots/t38/road-avenue.png`
    - Residential cul-de-sac: before `/tmp/gdshots/assets/road-residential-culdesac.png` -> after `/tmp/gdshots/t38/road-residential-culdesac.png`, mouth close-up `/tmp/gdshots/t38/road-culdesac-mouth-closeup.png`, GLB round-trip `/tmp/gdshots/t38/road-culdesac-glb-roundtrip.png` (from `/tmp/gdshots/t38/road-culdesac.glb`: 2/2 primitives with `TEXCOORD_0`, both PBR materials with baseColor/ORM/occlusion/normal textures, re-imported UVs `U=[0.00, 84.97]`, `V=[-10.22, 11.77]`)
    - Country road: before `/tmp/gdshots/assets/road-country.png` -> after `/tmp/gdshots/t38/road-country.png`, close-up `/tmp/gdshots/t38/road-country-closeup.png` (GLB `/tmp/gdshots/t38/road-country.glb`: 4/4 primitives with `TEXCOORD_0`, `GD Road Shoulder Gravel` exported with `alphaMode: BLEND`)
  - **World check:** `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --no-rural --check` passed (`check: ok`, 30 cul-de-sacs, 186 houses).
- 2026-12-06 (coordinator re-review, `renders/review/r37-38-props-roads.png`, `zoom-rv-road.png`): Geometry accepted (open cul-de-sac mouth, trimmed dashes, rounded curbs). Asphalt tiling and flat median fail the bar: follow-up ticket 56.
