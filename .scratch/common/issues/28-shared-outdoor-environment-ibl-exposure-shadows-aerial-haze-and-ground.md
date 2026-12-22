# 28: Rebalance shared outdoor IBL, exposure, shadow range, sun-aware aerial haze & ground in example/shared

**What to build:** Upgrade `createEnvironment()` and `createGroundMaterial()` in `example/shared/shared.ts` so `grass`, `corn`, and `scatter` share balanced sky IBL and exposure (eliminating crushed `#000` roots and flat white horizon blowouts), wider/cascaded shadows without abrupt rectangle seams, sun-aware aerial perspective, warm dry-thatch/soil ground under grass with normal-mapped dirt paths/distant hills, and a weather-reactive PBR forest floor when no grass is active.

**Priority:** P0
**Photorealism Audit:** Shared by `threejs-grass`, `threejs-grass · corn`, and `threejs-scatter + trees` (3.5–5.2/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** done

- [x] `createEnvironment()` raises `scene.environmentIntensity` (`0.22 -> ~0.55–0.7`) and tunes `toneMappingExposure` (`0.6 -> ~0.85–0.95`) + sky turbidity so foreground roots keep bounce detail while skies don't clip flat white
- [x] Directional shadow coverage extends seamlessly beyond `±40 m` (cascaded shadow maps or `±90–120 m` with `4096²` texels and soft edge falloff), eliminating sharp diagonal shadow-box cutoffs (`scatter/placement.jpg`)
- [x] Uniform `FogExp2` upgrades to sun-aware aerial perspective (warm forward Mie glow toward sun, cool Rayleigh blue away, altitude attenuation)
- [x] `createGroundMaterial(grass?, weather?)` replaces near-black `under` grass soil (`0.65 * baseColor`) with warm dry thatch/soil and micro-bumped gravel dirt paths/distant hills in grass mode, while non-grass mode accepts an optional weather uniform bundle (backward-compatible) and renders procedural PBR soil, moss, fallen pine needles/leaf litter, world-space normal bump, and live `wetness`/`snow`/`burn` response (replacing constant `vec3(0.05, 0.09, 0.02)`)

## Owned Files (Disjoint Scope)
*Consolidated from old `common #28` + `example/shared/shared.ts` fixes from old `grass #01` (`scatter.ts` consumer wiring moved to Wave 2 `scatter #81`).*
- `example/shared/shared.ts`

## Visual Defects / Root Cause
- `example/shared/shared.ts:32-105`: `createEnvironment` (`environmentIntensity: 0.22`, `toneMappingExposure: 0.6`, static `±40 m` shadow frustum, uniform `#aebfcc` fog) causes pitch-black foliage cavities, clipped white skies, and visible square shadow cutoffs.
- `example/shared/shared.ts:108-131`: `createGroundMaterial` darkens grass `under` ground to near-black `0.65 * baseColor`, renders smooth untextured dirt paths and distant sinusoidal hills, and in non-grass demos (`scatter.ts:45`) returns a flat constant olive `vec3(0.05, 0.09, 0.02)` that never reacts to snow or fire burn.

## Implementation
- `example/shared/shared.ts`: Rebalance `createEnvironment()` lighting/IBL/exposure, widen or cascade shadow maps, add directional aerial perspective, replace grass `under` with warm dry-thatch/soil + dirt path/hill normal & roughness micro-detail, and extend `createGroundMaterial(grass?, weather?)` with an optional weather-reactive multi-layer PBR soil/needle/moss forest shader while keeping 1-arg callers (`grass`, `corn`, `scatter`) compiling before Wave 2 `scatter #81` wires `treeUniforms`.

## Related
- scatter #80, scatter #81 (Wave 2 consumer), grass #01, trees #01
