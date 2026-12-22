# 47: React Three Fiber-native volume building API

**What to build:** An R3F API that feels native: declarative `<Volume>`/`<Fill>`/`<Carve>`/`<Footprint>`, a Suspense-loaded `<ConfigSet>`, the one-line `<Building lot style floors seed>`, hooks (`useVolume`, `useWFC`, `useBuildingColliders`), instance pointer events mapped to spots and points (an editor in a few lines), worker solves with startTransition, optional collapse animation, and StrictMode-safe disposal. Read `.scratch/common/research/wfc-implementation-guide.md` first (sections 1–2 and the section for this ticket). The sources are in `.scratch/common/research/phantom-brigade-wfc/` (`gif-frames/` holds frame strips of the animated images). Guide section 5.

**Blocked by:** 46 (landed 2026-12-06)

**Status:** resolved

## Acceptance

- [x] Components and hooks as listed in guide section 5, with tests (React test renderer or the R3F test utils) and StrictMode dispose tests
- [x] Pointer events: instanceId mapped to spot and point; hover highlight via instance attribute
- [x] Demo: an R3F editor in about 30 lines of JSX; screenshots via one short-lived headless Chrome
- [x] Optional rapier colliders behind an optional peer dependency
- [ ] Package tests, typecheck and build pass (TS) or the validators pass (Blender); the coordinator's photorealism review before commit

## Comments

- 2026-12-06: Filed from the implementation guide written after reading the Phantom Brigade devlog (Parts 1–3, all images).
- 2026-12-06: Implemented the R3F-native dual-grid volume building API under `packages/wave-function-collapse/src/react/` and re-exported from `packages/wave-function-collapse/src/react.tsx` (keeping all ticket 42 `<WFCBuilding>` socket-mode and `<SynthesisView>` exports backwards-compatible):
  - `src/react/volume.ts`: declarative CSG `<Volume cell seed dims>`, `<Fill box>`, `<Carve box>`, `<Footprint polygon floors>` composing into one `VolumeGrid` (synchronously for direct/Fragment children + context registration for nested subcomponents), and `useVolume()` (`set`, `fillBox`, `carve`, `toggle`, `undo`, `redo`, `reset`, `worldToPoint`, `pointToWorld`).
  - `src/react/config-set.ts`: Suspense-loaded `<ConfigSet src>` (`GLTFLoader` + `KHR_materials_variants` discovery + Suspense cache), `useConfigSet(src?)`, `useConfigSet.preload(url)`, `useConfigSet.clear(url?)`, synthetic plain-grey architectural fallback when `src` is omitted or fails, and StrictMode-safe create-and-dispose-in-one-effect disposal.
  - `src/react/use-wfc.ts`: `useWFC(volume, configSet, options)` returning `{ placements, chunks, solution, status, progress, stats, isPending, error, solve }`, dispatching full and incremental solves through `VolumeSolverClient` (Web Worker with transferable typed arrays in browsers, deterministic sync fallback in Node/SSR), committing state via `startTransition`, and StrictMode-safe worker disposal.
  - `src/react/picking.ts` & `src/react/volume-building.ts`: `<VolumeBuilding>` (and `<WFCBuilding>` in volume mode) with native R3F `onPointerDown`/`onPointerOver`/`onPointerMove`/`onPointerOut`/`onClick` mapping `instanceId` back to dual-grid `spot` and volume `point` (`addPoint`/`removePoint`, `onPointPick={(p) => volume.toggle(p)}`), per-instance `aTint` `InstancedBufferAttribute` hover highlighting with zero material swaps, optional `animateCollapse` Townscaper-style spring scale-in in `useFrame` (off by default), `variant` prop (`KHR_materials_variants` + restrained architectural palettes), and `ref` exposing `{ solve, volume, stats, view, placements, colliders }`.
  - `src/react/building.ts`: one-line `<Building lot style floors seed />` running massing scalar field -> `VolumeGrid.fromField` -> `Volume` -> `VolumeBuilding`.
  - `src/react/colliders.ts` & `package.json`: `useBuildingColliders()` returning greedy-merged `{ center, halfExtents }` boxes and `<BuildingColliders>` supporting optional `@react-three/rapier` (`peerDependenciesMeta` `optional: true`, runtime dynamic import + explicit `collider` prop + `debug` wireframe mode).
  - Tests (`packages/wave-function-collapse/test/react-volume.test.ts`): 6 R3F headless-reconciler test suites covering declarative CSG & `useVolume` undo/redo, Suspense `<ConfigSet>` + preload + `KHR_materials_variants` + StrictMode disposal, deterministic worker + incremental `useWFC`, `instanceId` picking + zero-material-swap `aTint` hover highlight + `onPointPick`, `animateCollapse` + `ref`, and `<Building>` + optional Rapier `<BuildingColliders>`.
  - Demo (`example/wave-function-collapse/react/volume-editor-r3f.html` + `volume-editor-r3f.tsx`): ~25-line JSX R3F voxel editor alongside a one-line `<Building>` neighbor, collapsed leva controls, HUD, and `?strict` support. Updated `packages/wave-function-collapse/README.md`.
  - Verification (all TS checks pass; box 5 left unticked pending coordinator's photorealism review):
    - `node --conditions=worldgen-source --test packages/wave-function-collapse/test/*.test.ts`: 47/47 pass (0 fail, 516 ms; includes 6/6 new `react-volume.test.ts` tests).
    - `npx tsc --noEmit`: pass (0 errors).
    - `npm run build -w threejs-wave-function-collapse`: pass (`dist/core.js` 4.14 KB, `dist/index.js` 5.11 KB, `dist/react.js` 67.83 KB + `.d.ts`).
    - `npx biome check packages/wave-function-collapse example/wave-function-collapse`: pass (0 errors).
    - Headless Chrome (`volume-editor-r3f.html?strict&webgl`, React 19 StrictMode): 0 console errors, 0 page errors; HUD reported `status solved · progress 100% · solve 12.30 ms · wfc spots 344 · multi-blocks 13 · occupied 475 pts · colliders 5 boxes · draw calls 130 · instances 1284`.
  - Screenshot (visually inspected; plain-grey watertight architecture, zero sparkle/jaggies, zero toy colours): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/47/volume-editor-r3f.png`.
- 2026-12-06: Coordinator review: accepted. Re-ran 47/47 tests, `tsc` and biome (0 errors). The API covers guide
  section 5: declarative volumes, Suspense ConfigSet, the one-line Building, hooks, instanceId picking with attribute
  hover, worker plus startTransition, and optional rapier. Facade coherence in the demo is ticket 50's work. The
  agent's draw-call note (130 calls for 2 buildings, one InstancedMesh per asset × mirror × material per chunk) is
  logged on 43.
