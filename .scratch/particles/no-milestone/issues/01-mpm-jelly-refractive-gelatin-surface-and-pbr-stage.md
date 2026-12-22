# 01: Upgrade MPM Jelly to shaded refractive gelatin FluidSurface, SkyMesh IBL & PBR stage

**What to build:** Replace the unsorted unlit 2D red discs in `example/particles/vanilla/mpm.ts` & `react/mpm-r3f.tsx` with a glossy refractive translucent gelatin `FluidSurface`, add `SkyMesh` + PMREM IBL + shadows + PBR terrain (`mpm-scene.ts`), and implement a self-contained depth-writing lit sphere impostor debug mode for `MPMSolver` inside `packages/particles/src/mpm.ts` (without modifying `system.ts` or `fluid-surface.ts`).

**Priority:** P0
**Photorealism Audit:** `threejs-particles` (`mpm.ts` jelly: 2.0/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** resolved

- [x] `mpm.html` & `mpm-r3f.html` render the jelly body as a continuous, glossy, refractive translucent surface (`FluidSurface` configured for crimson Beer-Lambert absorption, `ior: 1.38`, zero foam) instead of raw flat red sprites (`showParticles` optional debug toggle)
- [x] `mpm-scene.ts` adds `SkyMesh` + PMREM IBL, `shadowMap` + soft contact/cast shadow beneath the bouncing jelly, and PBR-textured terrain replacing flat vertex colors (giving visible detail when refracted through the gel)
- [x] Raw `MPMSolver.object` debug mode (`packages/particles/src/mpm.ts:187-194`) configures a self-contained depth-writing analytical sphere impostor material on `this.particles.object` instead of unsorted unlit discs
- [x] `packages/particles` `mpm.test.ts` and `?check` GPU vs CPU parity check pass

## Owned Files (Disjoint Scope)
*Do not edit `packages/particles/src/system.ts`, `fluid-surface.ts`, `mpm-lava.ts`, `mpm-snow.ts`, or `packages/particles/src/index.ts` (parallel `particles #02–#05` run concurrently).*
- `packages/particles/src/mpm.ts`
- `example/particles/shared/mpm-scene.ts`
- `example/particles/vanilla/mpm.ts`
- `example/particles/react/mpm-r3f.tsx`
- `packages/particles/test/mpm.test.ts`

## Visual Defects / Root Cause
- `example/particles/vanilla/mpm.ts:187-194` renders raw `MPMSolver.object` with `shading: 'unlit'` and `depthWrite: false` 2D circular particles over a solid `#9db8d3` background and flat untextured vertex-colored `buildTerrain()` (`mpm-scene.ts:120-152`) with zero IBL or shadows.

## Implementation
- `example/particles/vanilla/mpm.ts` & `react/mpm-r3f.tsx`: Attach `FluidSurface` tuned for translucent crimson gelatin (preserving `?check` & physics parity), add `SkyMesh` + PMREM IBL + shadows.
- `example/particles/shared/mpm-scene.ts`: Upgrade `buildTerrain()` with micro-normal/roughness PBR detail.
- `packages/particles/src/mpm.ts`: Configure a self-contained depth-writing lit sphere impostor shader/material on `this.particles.object` using `this.particles.buffers.position` when in raw `MPMSolver` debug view (do not modify `system.ts` or `fluid-surface.ts`).

## Related
- particles #02, particles #03, particles #04, particles #05

## Comments
- **2026-12-08** — Reconciled against working tree: crimson gelatin `FluidSurface` via `JELLY_SURFACE` (Beer-Lambert absorption, `ior: 1.38`, `foam: 0`; example/particles/shared/mpm-scene.ts:68-85) drawn in vanilla/mpm.ts:100 and react/mpm-r3f.tsx:144 with a `showParticles` toggle; threejs-sky (successor to SkyMesh) PMREM IBL + 2048 PCF sun shadows (vanilla/mpm.ts:71-91, `jellyStage` mpm-scene.ts:218), `jellyShadowCaster`/`jellyContactShadow` (mpm-scene.ts:434,493) and procedural normal/roughness/AO terrain (mpm-scene.ts:298-355); depth-writing lit sphere impostor `buildSphereMaterial` (packages/particles/src/mpm.ts:222-223,528-577). Remaining: `mpm.test.ts` passes (77/77 particles tests) but the browser `?check` GPU-vs-CPU parity run was not verified.
- **2026-12-08** — `?check` verified in the browser on `mpm.html` and `mpm-r3f.html` (headless Chrome, WebGPU): GPU vs `MPMReference` max error 1 substep pos 1.18e-7 / vel 1.33e-6 / C 1.57e-5 / F 1.37e-7; 24 substeps pos 1.22e-6 / vel 7.93e-6 / C 7.42e-5 / F 2.55e-6 (float32 level, well inside `mpm.test.ts` tolerances), no console errors. Live captures written as fixtures also pass `mpm.test.ts`. 45–57 fps (shared GPU). Separate scene issue found while checking (jelly tumbles out of view on the sloped site): filed as particles #06.
