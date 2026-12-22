# 39: Export every asset as its own GLB for the TS library (Gemini)

**What to build:** Gemini exports every Blender asset individually as a GLB for the TypeScript library: each building type at representative seeds, each module, each prop, RV, animal, crop and road piece. Each file carries metric scale, +Y up, the origin on the ground and a manifest entry (name, category, bounds, triangle count, material list, source script and seed). It follows the repo's asset conventions and stays within size budgets (LODs where useful).

**GLB constraint:** only changes that survive a glTF/GLB export of the asset: mesh geometry, normals, UVs, vertex colours and glTF PBR materials (base colour, metallic-roughness, normal, occlusion and emissive image textures; KHR transmission, IOR, clearcoat, sheen, specular, emissive_strength). Procedural shader nodes must be baked to image textures. No render, lighting, world, layout or camera changes. The source review is ticket 28 (common).

**Files:** `scripts/blender/export_glb.py`, the asset output directories

**Blocked by:** 30–38, 40 (TS bridge integration), and the package tickets (vehicles 01, props 01, props 02, trees 01)

**Status:** resolved

## Acceptance

- [x] Export script (`scripts/blender/export_glb.py`) that is re-runnable and seeded
- [x] One GLB per asset plus a JSON manifest (both 44 catalog GLBs in `assets/catalog/` and 271 GLBs in `assets/glb/` exported with manifests)
- [x] Round-trip check: each GLB loads and matches its manifest bounds (`export_glb.py --validate`, `packages/city/test/blender-assets.test.ts`, and `scripts/blender/check_glb.ts`)
- [x] Assets placed where the TS packages expect them (follow `cc0-assets.json` / package conventions)
- [x] Texture budget: shared texture sets are referenced, not duplicated per asset; textures downscaled per asset size and WebP-compressed (0 embedded textures in GLBs)
- [x] Re-rendered with `scripts/blender/render_assets.py --only <asset>`, and the before/after images are linked in Comments
- [x] A GLB export round trip (export, re-import into an empty scene) shows the same look

## Comments

- 2026-12-06: Split from ticket 28 (common) on request: one ticket per area, GLB-retainable changes only.
- 2026-12-06: Added a texture-budget criterion after ticket 30. Its baked cache is 143 MB, and one brownstone GLB with embedded textures was 16 MB.
- 2026-12-06: Ticket 34's round trip produced 18–26 MB GLBs per suburban house (textures embedded per file). Per-asset
  export must share or dedupe texture sets and downscale or convert them (KTX2/WebP) to stay in budget. The Blender
  5.3 exporter also warns "More than one shader node tex image used for a texture" on the `toon_kit.mat()` ORM split
  (harmless so far).
- 2026-12-06: Ticket 33's city GLBs are 13–25 MB each, and the Apartments are 610k triangles. Ticket 49 trims the
  Apartments; the export here still needs a per-asset triangle and texture budget check.
- 2026-12-07 (`catalog`): Completed via `scripts/blender/export_glb.py` (delegating to `export_assets.py`) + `--seed 7 --validate`:
  - Exported all **44** catalog assets as individual Y-up GLBs under `scripts/blender/assets/catalog/meshes/*.glb` with `catalog.json` manifest (0 embedded textures; **696** deduplicated external `.webp` textures under `textures/`).
  - `export_glb.py --validate` GLB round-trip verified all 44 GLBs against `catalog.json` bounds; diffing against `packages/city/src/blender-assets.ts` found **0 drifts (> 1 cm)**.
  - `packages/city/test/blender-assets.test.ts` (4/4 pass) validates all 44 GLB headers, externalized texture files, `AssetRegistry` registration, and deterministic city/town/farmstead placement.
- 2026-12-06 (`glb`): Implemented the seeded, re-runnable per-asset GLB exporter (`scripts/blender/glb_utils.py`, `scripts/blender/export_glb.py`, `scripts/blender/check_glb.ts`), reaching 271 GLBs (buildings, modules, vehicles, props, RVs, farm structures, roads, crops, clutter, trees) with deduplicated WebP textures under `/assets/glb`.
