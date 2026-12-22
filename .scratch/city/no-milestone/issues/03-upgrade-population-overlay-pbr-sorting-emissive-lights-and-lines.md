# 03: Upgrade PopulationOverlay PBR shading, depth sorting, emissive lights & elevated corridors

**What to build:** Upgrade `packages/city/src/population-overlay.ts` from unlit double-sided translucent `MeshBasicNodeMaterial` (`depthWrite: false`) to shaded PBR `MeshStandardNodeMaterial` with clean depth sorting, warm sodium-amber HDR `emissiveNode` in `lights` mode, and non-clipping elevated network ribbons (landing `population/*.jpg` full-horizon recaptures run in Wave 3 `common #30`).

**Priority:** P1
**Photorealism Audit:** `population` (`PopulationOverlay` / `landing/media/population/*.jpg`: 2.1/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** resolved

- [x] `PopulationOverlay` computes valid face normals in `buildCells()` and uses `MeshStandardNodeMaterial` (`FrontSide`, clean depth sorting / depth prepass without double-blended seams or foreground terrain bleed)
- [x] `mode: 'lights'` drives warm sodium-amber HDR `emissiveNode` instead of flat muddy yellow/brown hexes
- [x] Network corridors (`buildLines`) ride cleanly above `max(ground, cellTop) + networkOffset` (or drape onto terrain surfaces when flat) instead of clipping through extruded 400 m prisms
- [x] `packages/city` tests (`population-overlay.test.ts`) pass with normal/depth/height clearance assertions

## Owned Files (Disjoint Scope)
*Renumbered from old `city #05` (`landing/media/population/*.jpg` full-horizon recaptures deferred to Wave 3 `common #30`). Do not edit any other `packages/city` or `example/city` files (parallel `city #01` and `city #02` run concurrently).*
- `packages/city/src/population-overlay.ts`
- `packages/city/test/population-overlay.test.ts` (new)

## Visual Defects / Root Cause
- `packages/city/src/population-overlay.ts:106,180-182,262-280` uses unlit `MeshBasicNodeMaterial({ side: DoubleSide, transparent: true })` with `depthWrite: false` whenever `opacity < 1`, causing unsorted prism overlap artifacts and terrain bleed-through.
- `population-overlay.ts:107,290-334` draws jagged 1 px `LineBasicNodeMaterial` lines at fixed `networkOffset: 3` m through `400 m` extruded hex columns.

## Implementation
- `packages/city/src/population-overlay.ts`: Emit per-face normals in `buildCells()`, switch to `MeshStandardNodeMaterial` (with opaque depth-prepass or `FrontSide` `depthWrite: true`), wire `emissiveNode` for `lights` mode, and conform `buildLines()` dynamically over prism tops / anti-aliased ribbons.

## Related
- #37, city #02, common #30 (Wave 3 landing `population/*.jpg` full-horizon recapture)

## Comments

- **2026-12-08** — Reconciled against working tree: `population-overlay.ts` emits unit face normals (`:394-496`), uses FrontSide `MeshStandardNodeMaterial` (`:148-154`) with a colorWrite-off depth prepass (`:155-160,505-511`), wires a sodium-amber HDR `createLightsEmissiveNode` in lights mode (`:254-270,692-707`), and lifts ribbons to `max(ground, cellTop) + networkOffset` (`:892`). All 4 tests in `population-overlay.test.ts` pass (normal/depth/emissive/clearance assertions; 78/78 city tests).
