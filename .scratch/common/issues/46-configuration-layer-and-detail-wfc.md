# 46: Configuration layer, volume grid and detail WFC in threejs-wave-function-collapse

**What to build:** Add the dual-grid pipeline to `packages/wave-function-collapse`: `VolumeGrid`, the 256-entry `ConfigTable` (canonical, rotation, mirror, symmetry), the incremental `ConfigurationLayer`, detail WFC over subtypes that reuses the ticket 42 solver, multi-block stamping, incremental local re-solve, per-instance attributes, colliders, chunking, a worker solve and a volume-editor demo. Use a synthetic configset until 45 lands. Read `.scratch/common/research/wfc-implementation-guide.md` first (sections 1–2 and the section for this ticket). The sources are in `.scratch/common/research/phantom-brigade-wfc/` (`gif-frames/` holds frame strips of the animated images). Guide section 4.

**Blocked by:** None (can start immediately)

**Status:** resolved

## Acceptance

- [x] ConfigTable tests: 55 canonical classes, the round trip for all 256 bytes, symmetry masks
- [x] Incremental update: a 1-point edit recomputes ≤8 spots and re-solves locally in under 16 ms
- [x] Detail WFC deterministic per seed; multi-block matcher tests; colliders via greedy box merge
- [x] 64×16×64 points solve in under 1 s; worker path plus sync fallback
- [x] Volume-editor demo page; the README documents the layers
- [ ] Package tests, typecheck and build pass (TS) or the validators pass (Blender); the coordinator's photorealism review before commit

## Comments

- 2026-12-06: Filed from the implementation guide written after reading the Phantom Brigade devlog (Parts 1–3, all images).
- 2026-12-06: Implemented the full dual-grid volume pipeline under `packages/wave-function-collapse/src/volume/` and re-exported from `src/core.ts` (zero-three.js core) and `src/index.ts` (full three.js layer):
  - `config-table.ts`: precomputed 256-entry `CONFIG_TABLE` (55 canonical classes under `{ R^k, M·R^k }`, 70 under rotations only), D4 group composition/inversion, `cfg_<bits8>__<category>_<index>` parser, and three.js `Matrix4.compose` rotation/scale transform helper.
  - `volume-grid.ts`: `VolumeGrid` (`Uint8Array` occupancy, `get`/`set`/`toggle`/`fillBox`/`carve`, `fromField`, `fromFootprint`, dirty-region tracker).
  - `config-layer.ts`: `ConfigurationLayer` bit-op spot bytes (`dims - 1`) with exact incremental `<= 8`-spot updates on 1-point edits.
  - `configset.ts`: `configset.json` schema, validator, D4 socket transforms, and synthetic 55-configuration architectural configset (10 wall subtypes incl. vertical-socket fire escapes & street-facing storefronts, 6 roof subtypes, outer/inner corner & parapet subtypes, 4 multi-blocks).
  - `multiblock.ts`: multi-block volume-pattern matcher & seeded weighted stamping with `minSpacing` and spot reservation.
  - `detail-wfc.ts`: domain-builder adapter reusing `WaveFunctionCollapseSolver`, pre-collapse fast path, `16×8×16` chunking, and incremental local re-solve (`margin = 1 -> 2 -> 4 -> 8 -> full` on contradiction).
  - `colliders.ts`: 3D greedy X->Z->Y box meshing over occupied volume points (`center`, `halfExtents` ready for Rapier).
  - `worker-protocol.ts` & `volume-worker.ts`: transferable typed-array Web Worker protocol and `VolumeSolverClient` with automatic synchronous fallback in Node/tests.
  - `synthetic-meshes.ts` & `rendering.ts`: restrained plain-grey architectural procedural `AssetLibrary`, `configset.json` + GLB loader with synthetic fallback, `VolumeInstancedView` with per-instance `aTint`/`aWear`/`aEmission` `InstancedBufferAttribute`s via TSL / `onBeforeCompile` (zero material variants) and mirrored-winding-safe instancing, and `VolumeBuildingModel`.
  - Interactive volume-editor demo at `example/wave-function-collapse/vanilla/volume-editor.html` + `volume-editor.ts`, and updated `packages/wave-function-collapse/README.md`.
  - Verification (all TS checks pass; box 6 left unticked pending coordinator's photorealism review):
    - `node --conditions=worldgen-source --test packages/wave-function-collapse/test/*.test.ts`: 35/35 pass (0 fail); `64×16×64` points (59,535 spots, 8,380 WFC spots, 233 multi-blocks) solved in `133.9 ms` (< 1 s); 1-point edits on `64×16×64` updated in `[1.59, 0.47, 0.46, 0.38, 0.99] ms` (avg `0.78 ms`, max `1.59 ms` < 16 ms).
    - `npx tsc --noEmit`: pass (0 errors).
    - `npm run build -w threejs-wave-function-collapse`: pass (`dist/core.js`, `dist/index.js`, `dist/react.js` + `.d.ts`).
    - `npx biome check packages/wave-function-collapse example/wave-function-collapse`: pass (0 errors).
  - Screenshot (opened and visually inspected; plain-grey watertight architecture, zero console errors): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/46/volume-editor.png`.
- 2026-12-06: Coordinator review: accepted. Re-ran 35/35 tests, `tsc`, biome (0 errors) and the build. Massing and
  multi-blocks look right. Facade detail coherence (floor alignment, door and balcony stacking, storefront band) and
  the cross-check against ticket 45's table moved to ticket 50.
