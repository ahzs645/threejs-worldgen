# 58: Socket-tile WFC demo: facade coherence, roof moiré, merged draw calls

**Status:** resolved
**Blocked by:** none
**Found:** 2026-12-06, coordinator review of ticket 43b (`renders/43b/contact-sheet.png`, crop `renders/review/43b-socket-courtyard.png` in the coordinator scratchpad)
**Files:** `packages/wave-function-collapse/src/core/**`, `src/three/**`, `example/wave-function-collapse/{vanilla/wfc.ts,react/wfc-r3f.tsx}`; roof moiré is fixed on the tile side in 43a round 2

## Problem

The socket-tile path (ticket 41 tiles, `WaveFunctionCollapseSolver` + `InstancedSynthesisView`) has none of ticket 50's facade coherence:
- Wall material changes per tile: one facade stacks stone, brick and white clapboard bands.
- Blank windowless bands sit between windowed floors; window types and positions don't align floor to floor.
- Flat roof membrane texture shows tight concentric stripes (moiré) at demo distance.
- `InstancedSynthesisView` still makes one draw call per (tile, material): 253 calls for 64 GLBs. The volume path now merges per material (ticket 43b).

## Acceptance

- [x] One wall material per building (or per facade plane), chosen per building; floor bands only where a real string course/plinth tile is placed
- [x] Window style and column positions consistent per floor and stacked vertically (port ticket 50's approach to the socket solver)
- [x] Per-building palette: pick one `KHR_materials_variants` variant (`default`, `brownstone`, `limestone`, `industrial`) per building in both the volume and socket demos, deterministic per seed
- [x] Draw calls scale with material count (merged per material per chunk), picking still works
- [x] 10-seed contact sheet of the socket demo passes coordinator review; package tests, tsc, biome pass

## Comments

- 2026-12-06: Implemented socket-tile facade coherence, per-material chunk batching with picking in `InstancedSynthesisView`, deterministic per-building `KHR_materials_variants` palette selection across both socket and volume pipelines, and dev URL cleanup (boxes 1–4 ticked; box 5 left unticked and `Status` left `in-progress` pending coordinator review of the 10-seed contact sheets):
  - **Socket-tile facade coherence (`packages/wave-function-collapse/src/core/socket-coherence.ts`, `wfc-solver.ts`, `core/index.ts`, `volume/detail-wfc.ts`):**
    - Added `SocketFacadeCoherenceOptions` (`facadeCoherence`, default `true` on `WaveFunctionCollapseSolver`, disabled on detail-WFC's internal solver) and `verifyGridCoherence()`.
    - Locks each building's upper walls/corners/wings to one deterministic wall material family per seed (`brick`, `stone`, or `siding`, respecting narrow-wing footprint requirements and optional `wallMaterial` override), keeping brick-only setback/cornice transitions off mismatched materials.
    - Forbids blank windowless cornice bands (`trans_cornice_*`) between windowed floors and forbids horizontally adjacent blank `upper_*_plain` piers when window tiles exist in that material family.
    - Unifies upper-floor window style per `(facing, plane, floorY)` with classical piano-nobile (`y = 1`) vs upper-shaft (`y >= 2`) tiering, and enforces vertical column stacking in the effective adjacency table (`window`, `plain`, `balcony`, `bay`, `fire_escape` — exact tile match on balconies/bays/fire escapes).
    - Enforces solid footprint envelopes at `y = 0` so footprints form one watertight building instead of disconnected 1-cell slivers, keeps ground floors coherent per facade plane (continuous storefronts or unified ground windows, non-adjacent entrances), and rebalances weights so windows and clean roof membrane dominate.
  - **Per-material chunk batching & picking (`packages/wave-function-collapse/src/three/instancing.ts`, `wfc-model.ts`):**
    - Upgraded `InstancedSynthesisView` to default `batchMode: 'merged'` (indexed per-material merging per spatial chunk, default `worldChunkSize: [48, 25.6, 48]` m centered on placement bounds, plus opt-in `batchMode: 'instanced'`), preserving mirrored-winding safety, volume `aTint`/`aWear`/`aEmission` attributes when materials use them, and `O(log N)` picking via `getPlacementForFace()`, `getPlacementForInstance()`, `resolveHit()`, `getBatchMeta()`, and `getPlacementVertexRanges()`.
    - Socket demo draw calls dropped from **280 → 42–66** across 10 seeds on ticket 41's 71-tile real GLB tileset (**76%–85% / 4.2×–6.7× reduction**; SwiftShader load+render dropped **75.0 s → ~6.0 s**).
  - **Per-building `KHR_materials_variants` palette selection (`src/three/assets.ts`, `wfc-model.ts`, `volume/rendering.ts`, `react/config-set.ts`, `react/use-wfc.ts`):**
    - Added `extractGltfMeshPartsWithVariants()` (mapping by variant name to handle differing per-GLB variant index order, resolving via `gltf.parser.getDependency('material', idx)`), extended `AssetLibrary.materialVariants` and `deduplicateLibraryMaterials()` to deduplicate and wire both default and variant PBR materials, and added `DEFAULT_MATERIAL_VARIANTS`, `pickMaterialVariantForSeed()`, and `resolvePartMaterial()`.
    - Wired `materialVariant: 'auto'` into `WFCModel`, `VolumeBuildingModel`, `useWFC`, and the vanilla & R3F demos (`example/wave-function-collapse/vanilla/{wfc.ts,volume-editor.ts}`, `react/{wfc-r3f.tsx,volume-editor-r3f.tsx}`, `shared/wfc.panel.ts`), and dropped the `/@fs/` fallbacks in `resolveDevTilesetUrl()` / `resolveDevConfigSetUrl()`.
  - **Tests & Docs (`test/socket-coherence.test.ts`, `test/three-layer.test.ts`, `README.md`):**
    - Added unit tests for socket facade coherence across 10 seeds (synthetic + real `wfc/tileset.json`), multi-chunk per-material merging & `faceIndex`/`resolveHit()` picking, and `KHR_materials_variants` extraction/deduplication/per-seed selection in both `WFCModel` and `VolumeBuildingModel`.
  - **Verification:**
    - `node --conditions=worldgen-source --test packages/wave-function-collapse/test/*.test.ts`: **59/59 pass, 0 fail**
    - `npx tsc --noEmit`: **pass (0 errors)**
    - `npm run build -w threejs-wave-function-collapse`: **pass** (`dist/core.js`, `dist/index.js`, `dist/react.js` + `.d.ts`)
    - `npx biome check packages/wave-function-collapse example/wave-function-collapse`: **pass (0 errors)**
    - `npm run check:options`: **pass**
    - Headless Chrome (SwiftShader WebGL2): **0 console/page errors** across all 24 renders; socket demo draw calls **42–66** across seeds 1–10 (was **280**); volume editor draw calls **75–79** across seeds 1–10.
  - **Renders (all visually inspected):**
    - Socket 10-seed contact sheet: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/58/contact-sheet-socket-10seeds.png`
    - Volume editor 10-seed contact sheet: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/58/contact-sheet-volume-10seeds.png`
    - Before / After comparisons (seed 7): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/58/before-wfc-coherence-off.png`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/58/after-wfc.png`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/58/before-volume-editor-default.png`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/58/after-volume-editor.png`
- 2026-12-06 (coordinator review, `renders/58/contact-sheet-{socket,volume}-10seeds.png`): Accepted. Socket demo: one wall material per building, floor-aligned stacked windows, storefront ground floors, 280 → 42–66 draw calls; volume editor shows per-building palettes. 59/59 tests, tsc, biome re-run clean. Palette distinctness (default/industrial read as white or same brick) is fixed on the tile side in 43a round 2. Seed 2 volume plain-brick facade plane noted on ticket 43.
