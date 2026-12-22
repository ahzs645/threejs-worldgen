# 02: Ground bonfire demo with logs/embers, premultiplied flames, heat haze & noise-gradient smoke normals

**What to build:** Give the `threejs-particles` bonfire demo (`example/particles/vanilla/particles.ts`, `particles-r3f.tsx`) crossed charred logs, glowing blackbody embers, stone ring, scorched textured earth, dusk `threejs-sky`, `'premultiplied'` flames, rising heat shimmer (`shading: 'haze'`), shadowed noise-driven firelight, and perturbed smoke normals (`system.ts`).

**Priority:** P1
**Photorealism Audit:** `threejs-particles` (`particles.ts` bonfire: 5.5/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** resolved

- [x] `particles.html` renders crossed charred logs, blackbody-glowing ember bed, stone ring, and textured scorched ground instead of flames rising from an empty `#5d5446` plane
- [x] Scene integrates golden-hour/dusk `threejs-sky` + PMREM IBL + `shadowMap` so rocks and logs cast natural noise-driven flickering firelight shadows
- [x] `FLAMES` in `example/particles/shared/particles.panel.ts:35` uses `'premultiplied'` blending alongside a rising `shading: 'haze'` heat-shimmer `ParticleSystem`
- [x] `system.ts:buildMaterial()` (`L827-832`) perturbs smoke `Nrm` via finite-difference 3D noise density gradients for sculpted self-shadowing curls; `packages/particles` tests (`particles.test.ts`) & `check:options` pass

## Owned Files (Disjoint Scope)
*Do not edit `mpm*.ts`, `fluid-surface.ts`, or `packages/particles/src/index.ts` (parallel `particles #01` and `#03–#05` run concurrently).*
- `packages/particles/src/system.ts`
- `example/particles/shared/particles.panel.ts`
- `example/particles/vanilla/particles.ts`
- `example/particles/react/particles-r3f.tsx`
- `packages/particles/test/particles.test.ts`

## Visual Defects / Root Cause
- `example/particles/vanilla/particles.ts:31-35,107` burns invisibly out of a bare `#5d5446` plane against a flat `#8fb1d6` sky with a mechanical 2-sine light, zero shadows, washed-out additive flame `renderOrder` (`particles.panel.ts:35`), and smooth spherical billboard smoke normals (`packages/particles/src/system.ts:827-832`).

## Implementation
- `packages/particles/src/system.ts`: Perturb smoke normals with finite-difference 3D noise gradient in `buildMaterial()`.
- `example/particles/shared/particles.panel.ts`: Switch `FLAMES` blending to `'premultiplied'` and balance core HDR radiance/opacity.
- `example/particles/vanilla/particles.ts` & `react/particles-r3f.tsx`: Add charred logs, glowing ember bed, stone ring, PBR scorched earth, `threejs-sky`, `haze` heat shimmer, and shadowed noise-flickering firelight.

## Related
- particles #01, particles #03, particles #04, particles #05

## Comments
- **2026-12-08** — Reconciled against working tree: `createBonfireScene` builds scorched PBR ground, blackbody ember bed + coals, crossed charred logs and stone ring (example/particles/shared/particles.panel.ts:428-673), used by vanilla/particles.ts:74 and react/particles-r3f.tsx:133; dusk `BONFIRE_SKY`/`configureBonfireSky` threejs-sky PMREM + shadow-casting noise-flickering `createFireLight`/`updateFireLight` (particles.panel.ts:246-320) with castShadow logs/stones/coals; `FLAMES` uses `blending: 'premultiplied'` (:70) beside `HAZE` `shading: 'haze'` (:150-175); smoke `Nrm` is bent by finite-difference noise-density gradients (packages/particles/src/system.ts:821-860). `particles.test.ts` ('smoke gradient normals, premultiplied flames, heat haze…') and `check:options` both pass.
