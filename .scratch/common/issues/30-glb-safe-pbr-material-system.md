# 30: GLB-safe PBR material system (textures, UVs, albedo)

**What to build:** Rebuild `toon_kit.mat()` and `Part` so every material is a glTF-exportable PBR set: scanned CC0 image textures (albedo, normal, roughness, AO) fetched through `cc0-assets.json` / `scripts/fetch-assets.mjs`, plus procedural detail (mortar depth, lap shadow lines, seams, wear) baked into image textures. `Part` writes box-projected UVs on every primitive, so textures survive export. Albedo values are calibrated to physical ranges, and stylised colours are replaced with real ones. Assets with variants get them baked as separate material variants or vertex colours, not object-info shader randomness.

**GLB constraint:** only changes that survive a glTF/GLB export of the asset: mesh geometry, normals, UVs, vertex colours and glTF PBR materials (base colour, metallic-roughness, normal, occlusion and emissive image textures; KHR transmission, IOR, clearcoat, sheen, specular, emissive_strength). Procedural shader nodes must be baked to image textures. No render, lighting, world, layout or camera changes. The source review is ticket 28 (common).

**Files:** `scripts/blender/toon_kit.py`, `cc0-assets.json`, `scripts/fetch-assets.mjs`, a new `scripts/blender/bake.py` if baking needs one

**Blocked by:** None (can start immediately)

**Status:** done

## Acceptance

- [x] R5: `mat()` returns an image-textured Principled BSDF that the glTF exporter maps 1:1 (no unbaked procedural nodes)
- [x] R67: CC0 texture sets for brick, lap siding, board and batten, shingles, standing-seam metal, corrugated metal, concrete, asphalt, gravel, stone, wood, bark and soil, added to `cc0-assets.json` and fetched by `scripts/fetch-assets.mjs`
- [x] `Part` emits box-projected UVs in metres on every primitive (texel density consistent across modules)
- [x] R4 (albedo part): base colours inside physical ranges (no albedo above 0.9 or below 0.03 except glass and metal)
- [x] R3: no daytime emission except lamps that are switched on; signs use emissive textures at realistic strength
- [x] R64 (asset part): material variants per asset (paint colours, brick tones, siding colours) exported as glTF material variants or separate materials
- [x] Re-rendered with `scripts/blender/render_assets.py --only <asset>`, and the before/after images are linked in Comments
- [x] A GLB export round trip (export, re-import into an empty scene) shows the same look

## Comments

- 2026-12-06: Split from ticket 28 (common) on request: one ticket per area, GLB-retainable changes only.
- 2026-12-06: Implemented GLB-safe PBR material system and metric box-projected UVs in `cc0-assets.json`, `scripts/fetch-assets.mjs`, `scripts/blender/bake.py`, and `scripts/blender/toon_kit.py`:
  - Added 17 CC0-1.0 scanned PBR texture sets (Poly Haven + ambientCG: `brick`, `lap_siding`, `board_and_batten`, `shingles`, `standing_seam`, `corrugated_metal`, `concrete`, `asphalt`, `gravel`, `stone`, `ashlar`, `wood`, `bark`, `soil`, `stucco`, `grass`, `metal`) with pinned SHA-256 checksums to `cc0-assets.json`; updated `scripts/fetch-assets.mjs` (`--pbr` / `--manifest`) to fetch into gitignored `scripts/blender/assets/cc0/` (40.2 MB).
  - Created `scripts/blender/bake.py` to combine scanned CC0 maps with tileable procedural architectural relief (mortar joints, clapboard lap shadows, vertical battens, staggered roof shingles, standing-seam ribs, corrugated waves, concrete joints, subtle weathering, RNM normal blending) into cached exact-sRGB/Non-Color PNGs under gitignored `scripts/blender/assets/baked/` (`basecolor`, packed glTF `orm` [R=AO, G=Roughness, B=Metallic], OpenGL `normal`, optional `emissive`). Enforces R4 physical reflectance bounds (`[0.03, 0.90]` linear on all non-glass/non-metal pixels) and grounds stylised palette colours.
  - Rebuilt `toon_kit.mat()`, `palette()`, `rescaled()`, `material_variants()`, and `Part` (box-projected metric UVs on every primitive, `1 UV unit = 1 m` across unit-cell building modules and metre-space props/gables). Audited all 161 PBR materials across all 22 building types, RVs, props, farm structures, and roads (`NO_UV=0`, `ERRS=0`, zero unbaked procedural nodes).
  - Before / after renders:
    - Brownstone: before `/tmp/gdshots/assets/city-brownstone.png` -> after `/tmp/gdshots/t30/city-brownstone.png`, GLB round-trip `/tmp/gdshots/t30/city-brownstone-glb-roundtrip.png` (from `/tmp/gdshots/t30/city-brownstone.glb`: 13/13 materials with baseColor, metallicRoughness, occlusion, normal, `KHR_texture_transform`, `KHR_materials_variants`, `KHR_materials_transmission`, `KHR_materials_ior`, `KHR_materials_clearcoat`; 86/86 re-imported meshes textured identically).
    - Colonial: before `/tmp/gdshots/assets/suburban-colonial.png` -> after `/tmp/gdshots/t30/suburban-colonial.png` (and `/tmp/gdshots/t30/suburban-colonial-modules.png`).
    - Barn: before `/tmp/gdshots/assets/rural-barn.png` -> after `/tmp/gdshots/t30/rural-barn.png` (and `/tmp/gdshots/t30/rural-barn-modules.png`).
    - Diner (R3 signs/bulbs/windows): before `/tmp/gdshots/assets/city-diner.png` -> after `/tmp/gdshots/t30/city-diner.png`.
  - Verified `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --no-rural --check` passes (`check: ok`).
- 2026-12-07: Coordinator: every box was already ticked and the work shipped (it is used by the common 39 GLB export), so I set the status to done.
