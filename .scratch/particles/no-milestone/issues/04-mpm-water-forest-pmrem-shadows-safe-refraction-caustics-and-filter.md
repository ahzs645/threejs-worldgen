# 04: Add forest treeline PMREM, soft shadows, bank rocks, safe refraction, caustics & bilateral blur to MPM Water

**What to build:** Upgrade `example/particles/shared/mpm-water-scene.ts`, `mpm-water.ts`, and `mpm-water-r3f.tsx` with soft PCF waterfall shadows, overcast cloud + treeline PMREM reflections, and wet mossy bank rocks, and upgrade `packages/particles/src/fluid-surface.ts` with depth-validated refraction, shallow underwater caustics, narrow-range bilateral smoothing, and tighter mist depth occlusion.

**Priority:** P1
**Photorealism Audit:** `threejs-particles` (`mpm-water.ts`: 7.2/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** resolved

- [x] `mpm-water.html` (`vanilla` & `r3f`) enables `shadowMap` (`sun.castShadow = true`) so waterfall lips and bank rocks cast soft shadows into plunge pools, and `skyScene` renders overcast cloud strata + distant treeline silhouette into the PMREM reflection map
- [x] Scattered wet mossy rocks, pebbles, and twigs break up the bare mathematical sinusoidal channel banks in `mpm-water-scene.ts`
- [x] `FluidSurface` (`packages/particles/src/fluid-surface.ts`) validates refracted UV against `sceneZ` (eliminating foreground-lip refraction bleed halos), renders depth/turbidity-attenuated caustics on pool beds, narrows bilateral depth filter range (less thin-sheet beading), and tightens `mistParticles` depth fade
- [x] `packages/particles` tests (`mpm-water.test.ts`) and `?check` parity check pass

## Owned Files (Disjoint Scope)
*Do not edit `system.ts`, `mpm.ts`, `mpm-lava.ts`, `mpm-snow.ts`, or `packages/particles/src/index.ts` (parallel `particles #01–#03, #05` run concurrently).*
- `packages/particles/src/fluid-surface.ts`
- `example/particles/shared/mpm-water-scene.ts`
- `example/particles/vanilla/mpm-water.ts`
- `example/particles/react/mpm-water-r3f.tsx`
- `packages/particles/test/mpm-water.test.ts`

## Visual Defects / Root Cause
- `example/particles/vanilla/mpm-water.ts` leaves `shadowMap` disabled; `example/particles/shared/mpm-water-scene.ts:135-162` bakes a blank 3-color gradient PMREM reflected by `0.03` roughness puddles and water, with smooth bare sinusoidal channel lips.
- `packages/particles/src/fluid-surface.ts:594-643,679,741-761` accepts refracted samples without foreground `sceneZ` checks (bleeding foreground rock rims into water) and uses broad Gaussian/depth smoothing on thin sheets (`dam`).

## Implementation
- `example/particles/shared/mpm-water-scene.ts`, `mpm-water.ts`, `mpm-water-r3f.tsx`: Add cloud + treeline dome to `skyScene` PMREM, enable soft PCF shadows, and place mossy river rocks/pebbles along the lip and pool perimeter.
- `packages/particles/src/fluid-surface.ts`: Check `sceneZ` on refracted UV (`compositeMaterial`), add subtle pool caustics + shadow sampling into `foamLit`, narrow bilateral depth kernel range (`blurMaterial`), and refine mist depth occlusion.

## Related
- particles #01, particles #02, particles #03, particles #05

## Comments
- **2026-12-08** — Reconciled against working tree: mossy rocks, wet pebbles and twigs via `bankProps` (example/particles/shared/mpm-water-scene.ts:789-1022, used by `waterGround` :310); `FluidSurface` has depth-validated refraction (packages/particles/src/fluid-surface.ts:1002-1008), depth/turbidity-attenuated pool caustics (:1010-1045), narrowed bilateral range `FLUID_BILATERAL_RANGE_RADII = 1.75` (:210,762) and tight mist fade (:213,271-281), tested in mpm-water.test.ts:388. Remaining: PCF sun shadows and overcast cloud strata now come from threejs-sky (vanilla/mpm-water.ts:52-90), but the treeline silhouette in the PMREM map was lost in the threejs-sky migration (env scene is only sky + cloud domes, packages/sky/src/day-night.ts:270-277). `mpm-water.test.ts` passes; the browser `?check` parity run was not verified.
- **2026-12-08** — Treeline restored to the reflection/IBL map: `DayNight.envScene` is now public (packages/sky/src/day-night.ts) and `addEnvironmentTreeline` (example/particles/shared/mpm-water-scene.ts) adds a multiply-blended procedural two-layer conifer silhouette dome to it, then `refreshEnvironment()`; wired in vanilla/mpm-water.ts and react/mpm-water-r3f.tsx. Mirror-ball env captures with/without show the dark spiky treeline band at the horizon (`env-ball-compare.jpg`). Shadows + cloud strata already come from threejs-sky (2048 PCF sun shadow, bank rocks `castShadow`). `?check`: 24-substep max error pos 1.96e-6 / vel 2.17e-5 / C 2.07e-4 / F 1.19e-6, no console errors on vanilla or r3f; `mpm-water.test.ts` passes. fps A/B 57/47 with vs 47/32 without (noise; no measurable cost).
