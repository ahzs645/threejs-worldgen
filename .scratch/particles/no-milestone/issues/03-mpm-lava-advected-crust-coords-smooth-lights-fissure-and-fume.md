# 03: Advect 3D lava crust/rope coordinates, smooth glow lights & add rocky fissure + volcanic fume

**What to build:** Prevent Voronoi lava cracks and pāhoehoe rope folds from swimming or stretching vertically on steep toes in `packages/particles/src/mpm-lava.ts`, fix the `|N.x| -> 1` tangent singularity, add distance aerial haze + glassy basalt sheen, smooth per-frame glow `PointLight` updates, scope saturation to HDR emissives, and add a rocky vent fissure + rising fume plume.

**Priority:** P1
**Photorealism Audit:** `threejs-particles` (`mpm-lava.ts`: 7.5/10 — highest current MPM demo)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** resolved

- [x] Flowing lava crust (`packages/particles/src/mpm-lava.ts`) advects 3D material/rest coordinates (or flow-integrated UVW) so Voronoi plates and rope folds move cohesively with flow and wrap steep cliff toes cleanly without XZ stretching or `|N.x| -> 1` tangent singularities (`L1369`)
- [x] Cooling pāhoehoe crust exhibits fine vesicular/glassy basalt micro-normals and aerial haze blends cleanly over distant flows (`L1282`)
- [x] `example/particles/vanilla/mpm-lava.ts`, `mpm-lava-r3f.tsx`, & `mpm-lava-scene.ts` smoothly interpolate the 4 glow `PointLight`s every frame (eliminating 1.5 s light jumps), scope color saturation boost away from neutral sky/rock, add rocky basalt breakout geometry around `vent.at`, and emit wispy backlit volcanic fume
- [x] `packages/particles` tests (`mpm-lava.test.ts`) and `?check` parity check pass

## Owned Files (Disjoint Scope)
*Do not edit `system.ts`, `fluid-surface.ts`, `mpm.ts`, `mpm-snow.ts`, or `packages/particles/src/index.ts` (parallel `particles #01–#02, #04–#05` run concurrently).*
- `packages/particles/src/mpm-lava.ts`
- `example/particles/shared/mpm-lava-scene.ts`
- `example/particles/vanilla/mpm-lava.ts`
- `example/particles/react/mpm-lava-r3f.tsx`
- `packages/particles/test/mpm-lava.test.ts`

## Visual Defects / Root Cause
- `packages/particles/src/mpm-lava.ts:1369-1395,1282` samples crust Voronoi/ropes at static world `wp.xz` (causing surface swimming and extreme vertical streaking down steep toes), computes tangent from `tX = normalize(cross(N, vec3(1,0,0)))` (singularity at `|N.x| -> 1`), and sets `m.fog = false`.
- `example/particles/vanilla/mpm-lava.ts:55,92,127-140,191-195` jumps `glows` lights coarsely at 1.5 s intervals, applies global `saturation(1.35)` across sky and rock, and spawns lava mid-air at `vent.at` without rocky breakout geometry or volcanic smoke/fume.

## Implementation
- `packages/particles/src/mpm-lava.ts`: Advect material coordinates on lava particles/splatted G-buffer for flow-locked 3D Voronoi/pāhoehoe shading, replace `(1,0,0)` cross axis cleanly when `abs(N.x) > 0.9`, add vesicular basalt bump + bluish clearcoat, and apply aerial distance haze.
- `example/particles/vanilla/mpm-lava.ts`, `mpm-lava-r3f.tsx`, `mpm-lava-scene.ts`: Smooth light readback interpolation + subtle flicker, scope post saturation to HDR glow, sculpt rocky basalt vent fissure, and attach a `shading: 'smoke'` volcanic gas plume.

## Related
- particles #01, particles #02, particles #04, particles #05

## Comments
- **2026-12-08** — Reconciled against working tree: demo side done: glow PointLights blend toward read-back targets every frame with flicker (`updateLights`, example/particles/shared/mpm-lava-scene.ts:617-637), `lavaPost` scopes the saturation lift to HDR glow (:227-236), `createVentFissure` basalt breakout (:322) and `FUME` `shading: 'smoke'` plume (:148-173) are wired in vanilla/mpm-lava.ts:87-97 and react/mpm-lava-r3f.tsx:92,202,236. Shader mechanisms exist (advected material coords + `|N.x| > 0.9` axis switch at packages/particles/src/mpm-lava.ts:1531-1538, vesicle micro-normals :1577+, `fogAt` haze :1435), but the latest mpm-lava QA capture shows streaky moiré rope banding by the vent and faceted plates with no visible vesicular detail, so boxes 1–2 stay open. `mpm-lava.test.ts` passes; the browser `?check` parity run was not verified.
- **2026-12-08** — Vent banding root cause: rope `sin(phase)` aliased where the advected rope coordinate compresses (near the vent and on toes), and near-grazing views turned each rope crest into a sun GGX glint stripe. Fix in packages/particles/src/mpm-lava.ts: rope/wrinkle fade from the true surface gradient of the flow coordinate (solved through the screen Jacobian) plus Nyquist and flow-alignment gates, and a grazing `N·V` fade on rope tilt; pāhoehoe `ropes` 0.8→0.5. Fine crust detail: replaced the sub-visible vesicle bump with pixel-footprint-LOD micro-relief (hummocks / grain / vesicle pits, amplitudes from measured RMS gradients) that also darkens pits, and the coat is now energy-conserving with a roughness-capped Fresnel. The faceted "plates" by the vent were the fissure rocks (non-indexed icosahedron, flat normals): `mergeVertices` in `sculptBasaltRock` (example/particles/shared/mpm-lava-scene.ts). Captures at fixed `mpm.time` 5.2/6.6/8.0 s: `lava-cur-grid.jpg` (before) vs `lava-close2-grid.jpg` (after), `lava-vent-zoom.jpg`, `lava-crust-zoom.jpg`; ʻaʻā preset unchanged (`lava-aa-grid.jpg`). `?check`: 24-frame max error pos 8.56e-7 / vel 7.61e-6 / F 1.13e-6 / T 5.47e-4 K, no console errors; `mpm-lava.test.ts` passes. fps 23.7–28.9 before → 32.8–33.4 after.
