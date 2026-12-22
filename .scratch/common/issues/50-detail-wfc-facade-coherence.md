# 50: Detail WFC facade coherence and the Blender/TS symmetry diff

**What to build:** Ticket 46's detail layer picks subtypes per spot, but the demo facades are incoherent:
- windows aren't aligned per floor;
- window, louver, door and balcony types mix at random on one facade;
- the ground-floor storefront band breaks up.

That coherence is the reason the guide (section 2) puts WFC at the detail layer. Add constraints so each facade run
and floor reads as designed:
- a per-floor or per-facade-run style choice (shared window type and sill height along a floor);
- vertical stacking rules (balconies and fire escapes stack, doors only on the ground floor);
- a continuous storefront band on the street-facing ground floor;
- weights so plain wall and window rhythm dominate.

Once ticket 45 lands, also diff ticket 45's exported `configset.json` symmetry table against the TS `CONFIG_TABLE` in a
test, and load the real GLB configset in the volume-editor demo.

**Files:** `packages/wave-function-collapse/src/volume/**` (mostly `detail-wfc.ts`, `configset.ts`), its tests, and
`example/wave-function-collapse/vanilla/volume-editor.*`

**Blocked by:** 45 (landed 2026-12-06). Ticket 47 runs in parallel in
`src/react*/**`; don't edit those files.

**Status:** resolved

## Acceptance

- [x] Windows on one floor of one facade run share type and sill height; a floor-to-floor rhythm is visible
- [x] Doors only on the ground floor; balconies and fire escapes stack vertically; the storefront band is continuous
- [x] Still deterministic per seed; the 64×16×64 solve stays under 1 s and a one-point edit under 16 ms
- [x] A test diffs ticket 45's `configset.json` symmetry table against `CONFIG_TABLE` (rotation convention: guide
      R (x,z)→(1−z,x) maps to three.js rotation.y = −π/2; ticket 42's contract rot +1 = +π/2)
- [x] The demo loads the real configset and GLBs from 45; screenshot via one short-lived headless Chrome
- [x] Package tests, typecheck, build and biome pass; coordinator photorealism review before commit

## Comments

- 2026-12-06: Filed from the coordinator's review of ticket 46's demo screenshot.
- 2026-12-06: Implemented detail WFC facade coherence, Blender/TS symmetry table diffing, and real ticket-45 GLB loading in the volume-editor demo:
  - `packages/wave-function-collapse/src/volume/configset.ts`: added `ConfigSetSymmetryEntry`, `SymmetryTableMismatch`, `diffConfigSetSymmetryTable()`, and `normalizeConfigSetManifest()` (normalizing Blender ticket-45 `{ size, pattern: { dims, points } }` multi-blocks alongside TS `{ spotSize, pointPattern }`), wired symmetry-table validation into `validateConfigSet()`, added `storefront_s` horizontal sockets on synthetic `wall_storefront`, and rebalanced synthetic wall/roof weights so plain wall + window rhythm dominate.
  - `packages/wave-function-collapse/src/volume/detail-wfc.ts` & `multiblock.ts`: added `FacadeCoherenceOptions` (`facadeCoherence`, default `true`) directly inside `compileConfigSet` and `solveDetailRegion` reusing `WaveFunctionCollapseSolver`:
    - Per-facade-plane, per-floor deterministic window style unification (`chooseFacadeFloorWindowSubtype`, chunk-invariant & incremental-edit-invariant) with piano-nobile (`y = 1`) vs upper-shaft (`y >= 2`) elevation tiering so every window on a floor shares type and sill height and a clear floor-to-floor rhythm emerges.
    - Symmetric same-canonical vs foreign-canonical socket matching (`detailSocketsMatch`) with capped vs uncapped vertical sockets so balconies, bay windows, fire escapes, ladders, window/plain columns, and outer/inner corners (quoins/downspouts) stack vertically across upper floors and terminate cleanly at parapets/setbacks/ground floors without contradicting on ticket 45's real `vfire_escape_0`, `vladder_0`, and `storefront_s` sockets.
    - Strict level roles (`ground-only` for doors/entrances/storefronts/ground-plinths/ground-decks; `upper-only` for balconies/bays/upper-windows/roof-equipment), continuous horizontal `storefront_s` bands on ground runs (`gdoor_s` preventing adjacent doors or mixed door/storefront runs), industrial multi-block exclusion (`filterCandidate`) from street-facing storefront rules, and suppression of mixed mechanical louvers/vents on primary `+Z`/`+X` facades.
  - `packages/wave-function-collapse/src/volume/synthetic-meshes.ts` & `rendering.ts`: normalized manifests in `loadConfigSetManifest()`, added bounded-concurrency `GLTFLoader` + temporary in-flight `THREE.Cache` + shared named PBR material deduplication in `loadConfigSetAssetLibrary()` (eliminating `ERR_INSUFFICIENT_RESOURCES` and ~1,800 redundant WebP decodes across 87 GLBs), preserved `material.map` in `applyInstanceAttributesToMaterial()`, softened synthetic daytime glass emission, added `resolveDevConfigSetUrl()`, and extended `VolumeBuildingModel.createWithFallback()` to accept candidate URL lists.
  - `example/wave-function-collapse/vanilla/volume-editor.ts`: auto-loads ticket 45's real Blender `configset.json` + 87 GLBs when present (via `?configset=`, `/assets/cfg/configset.json`, or Vite dev `/@fs/` fallback) with automatic synthetic fallback (`?synthetic` forces synthetic), plus `?preset=`, `?seed=`, and a `Facade coherence` toggle in lil-gui.
  - `packages/wave-function-collapse/test/volume-coherence.test.ts`: added unit tests for `diffConfigSetSymmetryTable`, guide-vs-contract rotation convention parity (`R` = `rotation.y = -π/2` vs contract `rot +1 = +π/2`), full 256-byte diff & validation of `scripts/blender/assets/cfg/configset.json` (skips cleanly with message when absent), and facade coherence + determinism + incremental edit + 64×16×64 benchmark assertions on both synthetic and real Blender configsets.
  - `packages/wave-function-collapse/README.md`: documented facade coherence constraints, manifest normalization, symmetry diffing, and real GLB loading in the volume section.
  - **Verification (all TS checks pass; box 6 left unticked pending coordinator photorealism review):**
    - `node --conditions=worldgen-source --test packages/wave-function-collapse/test/*.test.ts`: **47/47 pass, 0 fail** (544.7 ms); real `configset.json` symmetry diff: **0 mismatches across all 256 bytes** (`canonical`, `k`, `mirror`, `symmetryMask`, `bits`, `canonicalBits`, `symmetry`).
    - Benchmarks:
      - Synthetic `64×16×64` points (59,535 spots): **107.5 ms** (< 1 s); 1-point edit: `[2.30, 1.04, 0.81, 0.53, 0.84] ms`, avg **1.11 ms**, max **2.30 ms** (< 16 ms).
      - Real Blender 83-subtype `configset.json` `64×16×64` points: **65.9 ms** (< 1 s); 1-point edit: **1.19 ms** (< 16 ms).
    - `npx tsc --noEmit`: pass (0 errors).
    - `npm run build -w threejs-wave-function-collapse`: pass (`dist/core.js`, `dist/index.js`, `dist/react.js` + `.d.ts`).
    - `npx biome check packages/wave-function-collapse example/wave-function-collapse`: pass (0 errors).
  - **Screenshots (inspected visually; 0 console/network errors; aligned per-floor windows, clear floor-to-floor rhythm, stacked balconies/fire escapes/quoins, continuous street storefront band, full PBR WebP textures):**
    - Real Blender GLBs (courtyard, seed 7): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/50/volume-editor-real-glb.png`
    - Real Blender GLBs (stepped tower, seed 11): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/50/volume-editor-real-glb-stepped.png`
    - Synthetic after (courtyard, seed 7, direct comparison to `renders/46/volume-editor.png`): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/50/volume-editor-synthetic-after.png`
- 2026-12-06 (coordinator review): Accepted. Re-ran checks: 47/47 tests pass, `tsc --noEmit` clean, biome 0 errors. Real-GLB courtyard render shows floor-aligned windows, stacked fire escapes and balconies, continuous ground-floor storefront bands with awnings and porticos, coherent rooftop kit; synthetic render shows the same floor rhythm (vs ticket 46's random facades). Remaining facade realism (two-scale masonry, flat awnings, corbel repeats) tracked on ticket 43; asset-library concurrency for the main app tracked on ticket 53.
