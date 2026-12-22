# 01: Photoreal tree materials, crowns and scale

**What to build:** Make the threejs-trees output read as real in a GLB: leaf cards with alpha-masked photographic leaf textures and diffuse transmission (KHR_materials_diffuse_transmission, or transmission where the exporter supports it); species bark normal and roughness textures (birch lenticels included); fuller birch and apple crowns; trunk flares; mature heights of 10–18 m.

**GLB constraint:** only changes that survive a glTF/GLB export of the asset: mesh geometry, normals, UVs, vertex colours and glTF PBR materials (base colour, metallic-roughness, normal, occlusion and emissive image textures; KHR transmission, IOR, clearcoat, sheen, specular, emissive_strength). Procedural shader nodes must be baked to image textures. No render, lighting, world, layout or camera changes. The source review is ticket 28 (common).

**Files:** `packages/trees/src/*`, `scripts/blender/export_ts_assets.ts`, `scripts/blender/ts_assets.py`

**Blocked by:** None (can start immediately)

**Status:** done

## Acceptance

- [x] R34 Leaf material (alpha mask + transmission) and species bark textures
- [x] R34 Crown density and trunk flares
- [x] R11 Mature heights 10–18 m in the street export *(Maple 14.00 m, Oak 15.50 m, Beech 17.50 m, Birch 13.50 m, Apple 10.20 m, Cypress 16.00 m; grounded at `y = 0.000 m` with smooth root flares)*
- [x] Deterministic per seed; package tests still pass
- [x] Re-rendered with `scripts/blender/render_assets.py --only <asset>`, and the before/after images are linked in Comments
- [x] A GLB export round trip (export, re-import into an empty scene) shows the same look

## Comments

- 2026-12-06: Split from ticket 28 (common) on request: one ticket per area, GLB-retainable changes only.
- 2026-12-06: Implemented the `packages/trees` side (pure GLB-retainable geometry, smooth normals, UVs, vertex colours, procedural PBR textures, and mature street-tree presets; backward compatible, deterministic per seed, 17/17 tests pass, 0 removed exports, ESM+DTS build & typecheck clean).
  - **Key changes in `packages/trees/src/`:**
    - `leaf-texture.ts`: upgraded `drawLeafImage(shape, size = 512)` and added `drawLeafPBRTextures(shape, size = 512)` producing halo-free edge-dilated RGBA albedo + alpha mask, tangent-space OpenGL normal map (midrib/lateral veins/blade cupping), glTF ORM map (`R = AO`, `G = waxy cuticle roughness 0.38–0.52`, `B = 0`), and translucency/transmission mask (`R = G = B = A`, opaque woody twigs vs translucent lamina). Added 6 species-distinct botanical leaf cards: `'oak'` (deeply pinnately-lobed), `'maple'` (5-lobed palmate), `'beech'` (pleated serrated herringbone), `'birch'` (deltoid doubly-serrated spray), `'apple'` (orchard spur rosettes), and `'cypress'` (feathery overlapping scale-leaf sprays).
    - `bark-texture.ts` (new): added `drawBarkPBRTextures(params, size = 512, { bakedColor })` and `resolveBarkStyle(params)` generating 100% seamlessly tileable (U & V) PBR bark albedo detail, tangent-space OpenGL normal maps, and glTF ORM maps (`roughness 0.70–0.97`) across 6 archetypes (`furrowed`, `smooth`, `birch` with crisp dark charcoal horizontal lenticels + ragged peeling papery strips, `fibrous` cypress/redwood, `plated` conifers, `ringed` palms/bamboo).
    - `glb-materials.ts` (new): added `getTreePBRMaterialData(params, opts)` (Node-safe pure data + `KHR_materials_diffuse_transmission` & `KHR_materials_transmission` payloads), `getLeafPBRTextures`, `getBarkPBRTextures`, and `createGLBTreeMaterials(params, opts)` returning standard Three.js `MeshPhysicalMaterial`s that survive glTF/GLB export directly.
    - `species.ts`, `leaves.ts`, `tree.ts`, `tube-mesh.ts`: tuned fuller birch (`attractionPoints: 1850`, `leafDensity: 3.0`, `leafDepth: 5`, `leafSize: 0.82`) and apple (`height: 6.0`, `trunkHeight: 1.85`, `crownShape: 'ellipsoid'`, `attractionPoints: 1650`, `leafDensity: 3.1`, `leafDepth: 5` — fixes underground `sphere` crown that caused sidewalk-dragging twigs); tuned cypress columnar/scale-leaf profile; added smooth multi-ring root flares + organic buttresses with true finite-difference smooth surface normals (`tube-mesh.ts`) and root-collar AO + dark basal birch collar; added `height?: number` and `scale?: number` options to `generateTree`/`generateTreeLevels` + `scaleTreeGeometry`; exported curated `streetTrees` mature 10–18 m presets (`maple` 14.0 m, `oak` 15.5 m, `beech` 17.5 m, `birch` 13.5 m, `apple` 10.2 m, `cypress` 16.0 m, all with `trunkHeight >= 2.5 m`).
  - **Before / After & GLB Round-Trip Renders** (EEVEE studio framing matching `render_assets.py`):
    - Maple (14.0 m): before `/tmp/gdshots/assets/tree-maple.png` → after `/tmp/ts-assets-trees/renders/tree-maple.png` (GLB: `/tmp/ts-assets-trees/glb/tree-maple.glb`)
    - Oak (15.5 m): before `/tmp/gdshots/assets/tree-oak.png` → after `/tmp/ts-assets-trees/renders/tree-oak.png`, GLB round-trip `/tmp/ts-assets-trees/renders/tree-oak-roundtrip.png` (GLB: `/tmp/ts-assets-trees/glb/tree-oak.glb`)
    - Beech (17.5 m): before `/tmp/gdshots/assets/tree-beech.png` → after `/tmp/ts-assets-trees/renders/tree-beech.png` (GLB: `/tmp/ts-assets-trees/glb/tree-beech.glb`)
    - Birch (13.5 m): before `/tmp/gdshots/assets/tree-birch.png` → after `/tmp/ts-assets-trees/renders/tree-birch.png`, GLB round-trip `/tmp/ts-assets-trees/renders/tree-birch-roundtrip.png` (GLB: `/tmp/ts-assets-trees/glb/tree-birch.glb`)
    - Apple (10.2 m): before `/tmp/gdshots/assets/tree-apple.png` → after `/tmp/ts-assets-trees/renders/tree-apple.png`, GLB round-trip `/tmp/ts-assets-trees/renders/tree-apple-roundtrip.png` (GLB: `/tmp/ts-assets-trees/glb/tree-apple.glb`)
    - Cypress (16.0 m): before `/tmp/gdshots/assets/tree-cypress.png` → after `/tmp/ts-assets-trees/renders/tree-cypress.png` (GLB: `/tmp/ts-assets-trees/glb/tree-cypress.glb`)
    - Verified GLB inspection report: `/tmp/ts-assets-trees/renders/report.json` (7 embedded PNGs per GLB, `alphaMode: MASK`, `doubleSided: true`, `baseColorTexture`, `normalTexture`, `metallicRoughnessTexture`, `occlusionTexture`, `KHR_materials_transmission` + `transmissionTexture`, `KHR_materials_ior`, `KHR_materials_specular`, `KHR_materials_clearcoat` on apple fruit).
  - **Integration Notes for `scripts/blender/export_ts_assets.ts` and `scripts/blender/ts_assets.py`** (not edited here per file ownership):
    1. In `scripts/blender/export_ts_assets.ts`:
       - Import `streetTrees` and `getTreePBRMaterialData` from `'threejs-trees'`.
       - Replace the `5.0–8.0 m` `TREES` heights with `streetTrees[sp]` (10.2–17.5 m) and raise export `detail` from `0.6` to `0.85`: `generateTree(streetTrees[sp], seed, { detail: 0.85, height: streetTrees[sp].height })`.
       - Export the PBR texture maps returned by `getTreePBRMaterialData(streetTrees[sp], { leafSize: 512, barkSize: 512 })`: per `leafShape` export `{ size, rgba: albedo, normal, orm, transmission, transmissionFactor, ior, specularFactor, normalScale, diffuseTransmission }`, and per species/bark style export `barks[barkKey] = { size, rgba: albedo, normal, orm, normalScale }` (storing `barkKey` on each tree record).
    2. In `scripts/blender/ts_assets.py`:
       - **Important Blender 5.3 `ShaderNodeMix` socket gotcha:** When `mul.data_type = "RGBA"`, `mul.inputs["A"]` / `inputs["B"]` / `outputs["Result"]` resolve to the disabled `VALUE` sockets (`2`, `3`, `0`) instead of the active `RGBA` sockets (`6`, `7`, `2`). Use `mul.inputs[6]`, `mul.inputs[7]`, `mul.outputs[2]` (with `mul.inputs[0].default_value = 1.0`) when multiplying vertex colour by albedo textures!
       - For `bark` materials (keyed per `barkKey`, e.g. `TS bark birch`): multiply `ShaderNodeVertexColor` (`Col`) × `BarkAlb` (`sRGB`) → `Base Color`; wire `BarkORM` (`Non-Color`) via `ShaderNodeSeparateColor` (`Green` → `Roughness`, `Red` → `glTF Material Output` `Occlusion`); wire `BarkNrm` (`Non-Color`) via `ShaderNodeNormalMap` (`Strength = normalScale`) → `Normal`.
       - For `leaf` materials: multiply `Col` × `LeafAlb` (`sRGB`) → `Base Color`; `LeafAlb.Alpha > 0.5` → `Alpha` (`surface_render_method = "DITHERED"`, `use_backface_culling = False`); wire `LeafORM` (`Green` → `Roughness`, `Red` → `Occlusion`), `LeafNrm` → `NormalMap` → `Normal`, `LeafTrans * transmissionFactor` → `Principled BSDF.Transmission Weight` (exports 1:1 as `KHR_materials_transmission` in Blender 5.3; `KHR_materials_diffuse_transmission` metadata is also provided for exporters that support it), and `IOR = 1.45`.
       - Set `img.colorspace_settings.name` (`"sRGB"` / `"Non-Color"`) before `img.pixels.foreach_set(...)`, then call `img.update()` and `img.pack()`.
       - Re-run `blender -b --factory-startup --python scripts/blender/render_assets.py -- --out /tmp/gdshots/assets --only tree` once integrated.
- 2026-12-06: Completed Blender pipeline integration, photoreal close-up polish, per-asset GLB export (`category: "tree"`, 1024 px WebP cap), GLB round-trip parity verification, and headless `check_glb.ts` validation.
  - **What changed:**
    - `packages/trees/src/leaf-texture.ts`: upgraded all 6 street-tree leaf cards (`maple`, `oak`, `beech`, `birch`, `apple`, `cypress`) from sparse giant 6–11 leaf silhouettes (~35–40 cm per leaf) into dense, realistic-scale multi-twig sprays (15–29 leaves per card, 13 feathery scale-frond pairs on cypress); raised botanical cuticle roughness (`0.54–0.64`) and moderated vein normal strength (`1.8`) to eliminate glossy plastic highlights and alpha-card sparkle.
    - `packages/trees/src/bark-texture.ts`: upgraded all bark archetypes for crisp 2 m readability at 1024 px — higher-frequency braided oak/maple/apple ridges + horizontal plate cracks + deep fissure AO, finely striated papery birch bark with ragged peeling strips and noise-broken organic lenticels, finer smooth beech cortex/lichen grain, and dense interlacing stringy cypress fibers.
    - `packages/trees/src/species.ts`, `packages/trees/src/leaves.ts`, `packages/trees/src/glb-materials.ts`: filled out birch (`attractionPoints: 2350`, `leafDensity: 5.0`, `leafDepth: 6`, `crownGaps: 0.26`) and beech (`leafDensity: 4.0`, `crownGaps: 0.32`) crowns; refined cypress silhouette/albedo/flare (`#446534`, `leafDensity: 4.0`, `rootFlare: 0.55`, `buttress: 0.32`); set apple street height to `10.2 m` (`trunkHeight: 2.75 m`); lifted deep interior canopy AO floor (`0.42 → 0.52`) and lowered leaf `specularFactor` (`0.45 → 0.28`).
    - `scripts/blender/export_ts_assets.ts`: raised tree leaf/bark PBR export to `1024 px`, exported leaf `sheen` metadata, and stripped the below-ground `-0.35 m` slope-burial trunk skirt (compacting vertex buffers so zero loose sub-zero vertices remain and the smooth flared root collar rests flush at `z = 0.000 m` in Blender and GLB).
    - `scripts/blender/ts_assets.py`: refined tree `leaf` and `bark` materials only (`extension = "EXTEND"` matching glTF `CLAMP_TO_EDGE`, calibrated subtle `KHR_materials_transmission` weight `<= 0.12` + `use_raytrace_refraction = True` eliminating frosted-glass sky ghosting, `Sheen Weight = 1.0` with `0.28×` pre-scaled `Sheen Tint` matching Blender 5.3 glTF exporter `sheenColorFactor` for 1:1 round-trip parity, and matte bark `Specular IOR Level = 0.25`).
    - `scripts/blender/export_glb.py`: removed `tree` from `SKIPPED_SUMMARY` and docstring, added `"tree": 1024` to `CATEGORY_MAX_TEX_DIM` and `_write_readme`, and added all 6 street-tree GLB export jobs (`trees/{maple,oak,beech,birch,apple,cypress}.glb`).
  - **Measured mature heights (relative to 1.8 m reference) & exported GLB budgets (all ≤ 1.12 MB, budget ≤ 4 MB / aim ≤ 2 MB):**
    - `tree-maple` (`trees/maple.glb`): **14.00 m** tall × 10.82 m wide (`minY = 0.00000`), **551.6 KB (0.54 MB)**, **12,857 tris**, 7 WebP textures (max 1024 px)
    - `tree-oak` (`trees/oak.glb`): **15.50 m** tall × 17.96 m wide (`minY = 0.00000`), **1024.6 KB (1.00 MB)**, **22,740 tris**, 7 WebP textures (max 1024 px)
    - `tree-beech` (`trees/beech.glb`): **17.50 m** tall × 12.30 m wide (`minY = 0.00000`), **962.6 KB (0.94 MB)**, **20,435 tris**, 7 WebP textures (max 1024 px)
    - `tree-birch` (`trees/birch.glb`): **13.50 m** tall × 8.52 m wide (`minY = 0.00000`), **670.0 KB (0.65 MB)**, **15,121 tris**, 7 WebP textures (max 1024 px)
    - `tree-apple` (`trees/apple.glb`): **10.20 m** tall × 13.18 m wide (`minY = 0.00000`), **1143.9 KB (1.12 MB)**, **34,217 tris**, 7 WebP textures (max 1024 px)
    - `tree-cypress` (`trees/cypress.glb`): **16.00 m** tall × 4.08 m wide (`minY = 0.00000`), **903.8 KB (0.88 MB)**, **16,907 tris**, 7 WebP textures (max 1024 px)
  - **Verification commands & results:**
    - `node --conditions=worldgen-source scripts/blender/export_ts_assets.ts scripts/blender/assets` — PASS (all 6 street trees grounded `z = 0.000`, 1024 px PBR maps)
    - `blender -b --factory-startup --python scripts/blender/render_assets.py -- --out /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after --only tree-` (plus `--closeup`) — PASS (12 renders)
    - `blender -b --factory-startup --python scripts/blender/export_glb.py -- --out scripts/blender/assets/glb --seed 7` — PASS (271 GLBs, 874 deduped WebP textures)
    - `node --conditions=worldgen-source scripts/blender/check_glb.ts scripts/blender/assets/glb/manifest.json` — PASS (`checked 271 GLBs`, `max bounds error = 4.97e-6 m`, `max ground-origin error = 1.45e-8 m`)
    - `node --conditions=worldgen-source --test packages/trees/test/*.test.ts` — PASS (19/19)
    - `node --conditions=worldgen-source --test packages/props/test/*.test.ts` — PASS (11/11)
    - `node --conditions=worldgen-source --test packages/vehicles/test/*.test.ts` — PASS (32/32)
  - **Renders (absolute paths):**
    - Before showcase:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/before/tree-maple.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/before/tree-oak.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/before/tree-beech.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/before/tree-birch.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/before/tree-apple.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/before/tree-cypress.png`
    - After showcase & close-ups:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/tree-maple.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/tree-oak.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/tree-beech.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/tree-birch.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/tree-apple.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/tree-cypress.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/closeup-birch-bark-2m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/closeup-oak-leaves.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/closeup-oak-bark-2m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/closeup-cypress-detail.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/scale-lineup-1.8m.png`
    - GLB round-trip side-by-side plates (source vs empty-scene GLB re-import):
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/roundtrip-tree-oak.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/roundtrip-tree-birch.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/roundtrip-tree-cypress.png`
  - **Follow-ups:** None for this ticket. Blender 5.3's `io_scene_gltf2` does not yet serialize `KHR_materials_diffuse_transmission`; leaf GLBs carry `KHR_materials_transmission` + `transmissionTexture` + `KHR_materials_sheen` + `KHR_materials_ior` + `KHR_materials_specular`, while `packages/trees` also emits `KHR_materials_diffuse_transmission` metadata for exporters that support it.
- 2026-12-06: Coordinator review: accepted.
  - The six species read distinctly at street scale (10.2–17.5 m) and sit flush on their flared roots.
  - The birch bark has lenticels.
  - Each tree GLB is 1.12 MB or less.
  - `check_glb.ts` passes on all 271 GLBs. Trees, props and vehicles tests pass (19, 11 and 32).
  - Follow-ups filed in trees 03: edge-on card slivers in close-up, the blobby cypress outline, and sparse clumps at the oak crown edge.
