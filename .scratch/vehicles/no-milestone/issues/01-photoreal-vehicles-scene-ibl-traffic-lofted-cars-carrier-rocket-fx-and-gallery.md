# 01: Fix vehicles ?scene IBL/collisions/z-fighting/rocket FX, loft legacy cars, upgrade carrier/wakes/headlights & tarmac gallery

**What to build:** Fix four P0 bugs (`skyEnvironment` + `AgXToneMapping` + fog in `liveScene()`, collision-avoiding `Traffic`, coplanar `y = 0.03` road z-fighting, rocket FX capacity overflow + raised-pad spill plume height), refactor legacy 2-box origami cars to `loftBody()` + `smoothWheel()`, upgrade `liveScene()` terrain/sea/buildings (`Sky`, `Ocean`, weathered ground, `VehicleExhaust`) with night headlight road beams, enrich `aircraftCarrier` & 4-sided launch complex + wave-tilted frothy Kelvin wakes, and upgrade `gallery()` onto a grounded real-scale tarmac stage.

**Priority:** P0
**Photorealism Audit:** `threejs-vehicles` (`vehicles.ts`: 2.9/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** closed
**Resolution:** fixed

- [x] `liveScene()` in `example/vehicles/vanilla/vehicles.ts` sets `scene.environment = skyEnvironment(...)` (modulated in `setNight()`), `AgXToneMapping`, and atmospheric `scene.fog`, uses collision-avoiding `Traffic` (zero overlapping vehicles after 30 s), and eliminates coplanar `y = 0.03` road z-fighting stripes
- [x] Unit test verifies 1-stage rocket at `t = 0.5 s` emits both pad spill plumes and the main engine plume (`fx.count >= 3`) above `y = 1.0` without capacity overflow or pad burial (`fleet.ts:239,539-556`)
- [x] Legacy `sedan`, `hatchback`, `suv`, `van`, and `bus` in `MIXED_CARS` (`models.ts:160-307`) use smooth `loftBody()` silhouettes and `smoothWheel()` arches; land vehicles project warm night headlight beam pools & taillight bounce onto roads when `uniforms.lights > 0`
- [x] `liveScene()` replaces flat solid land/sea/cubes with weathered textured ground (`snow`/`wetness` unified with vehicles), `threejs-water` `Ocean` synced with `Fleet` `waves`, `threejs-sky`, windowed buildings, and `VehicleExhaust`
- [x] `aircraftCarrier` (`models.ts:943-996`), 4-sided launch tower + flame trench + lightning masts (`L1318-1343`), frothy wave-pitched Kelvin wakes (`material.ts`, `fleet.ts`), and real-scale studio tarmac `gallery()` framing pass all `packages/vehicles` tests & `check:options`

## Owned Files (Disjoint Scope)
*Consolidated from old `vehicles #01`, `vehicles #02`, and `vehicles #03`.*
- `example/vehicles/vanilla/vehicles.ts`
- `packages/vehicles/src/fleet.ts`
- `packages/vehicles/src/models.ts`
- `packages/vehicles/src/material.ts`
- `packages/vehicles/src/traffic.ts`
- `packages/vehicles/test/vehicles.test.ts`

## Visual Defects / Root Cause
- **Missing `?scene` IBL, collisions, z-fighting & rocket FX (`vehicles.ts:47,93,343-460,628-651`, `fleet.ts:239,539-556`):** `liveScene()` omits `skyEnvironment`, uses `ACESFilmicToneMapping`, drives 170 road vehicles on raw collisionless `Fleet` instead of `Traffic`, overlays roads at identical `y = 0.03`, allocates `exhausts.length + 1` FX slots (dropping main plume behind 2 spill plumes), and spawns spill plumes inside the `y = 0..1` launchpad.
- **Origami cars, blockout world & unlit night roads (`models.ts:160-307`, `vehicles.ts:346-358,654-672`, `material.ts:89`):** Legacy cars stack tapered boxes; `liveScene()` uses unweathered flat green/tan/blue planes and blank cubes without `Ocean`, `Sky`, or `VehicleExhaust`, and night mode emits no road headlight pools.
- **Sparse carrier/pad, flat wakes & CAD grid gallery (`models.ts:943-996,1318-1343`, `material.ts:123-142`, `vehicles.ts:91-125`):** Carrier/launch tower lack deck/trench/bracing detail, wakes hover flat, and `gallery()` scales bicycles and carriers identically to `9 m` on a `GridHelper`.

## Implementation
- `example/vehicles/vanilla/vehicles.ts`: Switch to `AgXToneMapping`; wire `skyEnvironment`, `scene.fog`, `Sky`, `Ocean` (sharing `waves`), weathered ground shader, windowed buildings, `RoadSurface` / non-overlapping intersections, collision-avoiding `Traffic`, and `VehicleExhaust`; replace `GridHelper` in `gallery()` with studio tarmac apron and comparative scale zones.
- `packages/vehicles/src/fleet.ts` & `material.ts`: Allocate `+ 3` FX slots per rocket (`kind === 'rocket'`) and raise spill plumes to `a[v*4+1] + 1.08`; add instanced road-projected headlight pool geometry driven by `uniforms.lights`; align vessel wakes with wave slope and upgrade `createWakeMaterial` with multi-octave Kelvin crest froth.
- `packages/vehicles/src/models.ts`: Refactor legacy car builders (`:160-307`) to `loftBody()` + `smoothWheel()`; enrich `aircraftCarrier` (catapults, wires, markings, elevators, catwalks, radar) and 4-sided cross-braced launch tower + flame trench + masts (preserving bounding test expectations).

## Related
- common #30 (Wave 3 landing media recapture)
