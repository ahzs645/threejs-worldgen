# 02: Soften wet puddles, animate transient raindrop ripples, rebalance wet albedo & add wind snow drifts

**What to build:** Upgrade `applyMaterialStates` (`packages/weathering/src/states.ts`) and `StateField` (`state-field.ts`) so wet surfaces look naturally damp rather than crushed black or binary chrome decals, raindrop ripples fire transiently per drop, and snowfields show feathery edges and drifted relief.

**Priority:** P1
**Photorealism Audit:** `threejs-weathering` (`weathering.ts`: 5.8/10 overall; ~5.0/10 ground)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** resolved

- [x] Puddle masks transition with a soft capillary dark-damp rim around glossy pooled cores instead of a hard 1 px `aaStep` sticker cutout
- [x] Combined wet darkening on soil/bark preserves readable texture contrast (`>= 0.55x` albedo under overcast skies) and non-puddle wet surfaces use realistic `~0.26` roughness
- [x] Puddle raindrop ripples spawn transient staggered expanding rings per Worley cell (`fract(t * rate + cellHash)`) instead of endless stationary concentric bullseyes
- [x] `StateField` boundaries feather smoothly into terrain/shorelines and snow surfaces display wind-drift normals + directional cool-blue shadow SSS; `packages/weathering` tests pass

## Owned Files (Disjoint Scope)
*Do not edit `precipitation.ts`, `fire-render.ts`, `atmosphere.ts`, `clouds.ts`, `example/weathering/vanilla/weathering.ts`, `weather.test.ts`, or `packages/weathering/src/index.ts` (parallel `weathering #01` runs concurrently).*
- `packages/weathering/src/states.ts`
- `packages/weathering/src/state-field.ts`
- `packages/weathering/test/states.test.ts` (new)

## Visual Defects / Root Cause
- `packages/weathering/src/states.ts:430-459` uses a hard 1 px `aaStep(low, ...)` for `puddle`, multiplies `wetDarkening: 0.45` with puddle darkening (`~0.43x` total black crush), applies uniform `wetRoughness: 0.12` even on rough bark/soil, and uses stationary `sin(length(worley) * 18 - t * 10)`.
- `packages/weathering/src/state-field.ts:291-292,317` zeros snow abruptly over water cells (`8 m/texel`) and uses `step(0, uv)` boundaries.

## Implementation
- `packages/weathering/src/states.ts`: Replace single-step puddle cutoff with a 2-stage ramp (feathered damp capillary halo + smooth pool core), stagger Worley cell phases with `fract` ring expansion & exponential tail fade, rebalance `DEFAULT_STATE_LOOK` `wetDarkening`/`wetRoughness`, and upgrade snow relief from scalar `snowGrain` to dual-scale wind-drift normals + `dot(N, L)` cool-blue subsurface wrap.
- `packages/weathering/src/state-field.ts`: Feather `StateField.node()` edge masks (`smoothstep(0, 0.04, uv)`) and soften waterline snow falloff.

## Related
- weathering #01

## Comments
- **2026-12-08** — Reconciled against working tree: a 2-stage feathered capillary halo + glossy pool core replaces the hard `aaStep` (packages/weathering/src/states.ts:511-526); `DEFAULT_STATE_LOOK` has `wetDarkening: 0.28`, `wetRoughness: 0.26` (:133-135), with ≥0.55× wet albedo asserted in states.test.ts:49-74; transient per-cell `fract(t·rate + cellHash)` ripple packets (`worleyRippleLayer`, :322-350); `StateField.node()` feathers edges with `smoothstep(0, 0.04, …)` and `shoreWaterProximity` softens waterline snow (state-field.ts:286-288,314-315,376), and snow gets dual-scale wind-drift normals + cool-blue shadow SSS (states.ts:556-584). All 36 `packages/weathering` tests pass.
