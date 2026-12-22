# 05: Add alpine PBR rock/soil textures, boot/tire walker meshes, snow-cavity AO, bloom & spindrift to MPM Snow

**What to build:** Replace bare walker boxes/cylinders and flat untextured rock/grass in `example/particles/shared/mpm-snow-scene.ts` with sculpted winter boots/treaded tires and triplanar alpine rock/scree PBR materials, raise sky-blue shadow bounce (`environmentIntensity`), add curvature cavity AO (`packages/particles/src/mpm-snow.ts`), subtle ice-glint HDR bloom, and an avalanche spindrift plume.

**Priority:** P1
**Photorealism Audit:** `threejs-particles` (`mpm-snow.ts`: 7.0/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** resolved

- [x] `Walker` (`mpm-snow-scene.ts:500-518`) renders recognizable sculpted winter boots (lugged sole, cuff, snow dusting) and treaded tires with rims instead of bare brown `RoundedBox` / `Cylinder` blocks
- [x] Exposed alpine rock walls, gully scree, and grassy beds use procedural triplanar normal + roughness PBR textures (`terrain`/`bed`), with raised `scene.environmentIntensity` (`~0.38`) producing realistic cool blue shadow fill against bright sunlit snow
- [x] `snowMaterial` (`packages/particles/src/mpm-snow.ts`) evaluates snow heightfield curvature cavity AO inside compressed footprint walls and avalanche trenches alongside subtle HDR bloom for crisp ice-grain sparkle
- [x] `?scene=avalanche` spawns an airborne billowing spindrift powder plume (`ParticleSystem`, `shading: 'smoke'`) from fast-moving avalanche particles; `packages/particles` tests (`mpm-snow.test.ts`) & `?check` pass

## Owned Files (Disjoint Scope)
*Do not edit `system.ts`, `fluid-surface.ts`, `mpm.ts`, `mpm-lava.ts`, or `packages/particles/src/index.ts` (parallel `particles #01–#04` run concurrently).*
- `packages/particles/src/mpm-snow.ts`
- `example/particles/shared/mpm-snow-scene.ts`
- `example/particles/vanilla/mpm-snow.ts`
- `example/particles/react/mpm-snow-r3f.tsx`
- `packages/particles/test/mpm-snow.test.ts`

## Visual Defects / Root Cause
- `example/particles/shared/mpm-snow-scene.ts:219,236,500-518` pairs strong subsurface snow shading with flat-colored `#4f4a45`/`#6a5b41` slopes, dim `0.18` IBL fill against `sun = 7`, and floating geometric `RoundedBox`/`Cylinder` walker primitives; `mpm-snow.ts` lacks footprint cavity AO, sparkle bloom, or airborne avalanche powder.

## Implementation
- `example/particles/shared/mpm-snow-scene.ts`: Model sculpted boot & treaded tire walker meshes, upgrade alpine rock/grass/bed to triplanar PBR materials, and tune alpine `environmentIntensity`.
- `packages/particles/src/mpm-snow.ts`: Add heightfield curvature cavity AO (`m.aoNode`).
- `example/particles/vanilla/mpm-snow.ts` & `mpm-snow-r3f.tsx`: Add subtle HDR bloom pass and velocity-triggered avalanche spindrift `ParticleSystem`.

## Related
- particles #01, particles #02, particles #03, particles #04

## Comments
- **2026-12-08** — Reconciled against working tree: `Walker` uses sculpted lugged boots with fleece cuff and snow dusting plus 24-lug treaded tires with alloy rims (example/particles/shared/mpm-snow-scene.ts:1028-1474; the boot shows in the latest mpm-snow QA capture); triplanar alpine rock/scree/turf PBR (:273, 610-660) with `environmentIntensity: 0.38` (vanilla/mpm-snow.ts:73, react/mpm-snow-r3f.tsx:88); heightfield curvature cavity AO (`snowCavityGeneric`, packages/particles/src/mpm-snow.ts:371-468,786-796) plus subtle bloom (vanilla/mpm-snow.ts:136-139); avalanche `SPINDRIFT` `shading: 'smoke'` plume (mpm-snow-scene.ts:204-240, vanilla/mpm-snow.ts:95-99). Remaining: `mpm-snow.test.ts` passes but the browser `?check` parity run was not verified.
- **2026-12-08** — `?scene=avalanche` spindrift verified: after `__ADVANCE_AVALANCHE__(1.8)` the `shading: 'smoke'` powder plume billows off the fast front (capture `mpm-snow-avalanche.jpg`, 57–60 fps). `?check` on `mpm-snow.html` / `mpm-snow-r3f.html`: 24-substep max error pos 1.26e-6 / vel 5.85e-5 / F 9.87e-6 / Jp 8.05e-6, no console errors; `mpm-snow.test.ts` passes.
