# 84: Fix planet 0–1.2 km aerial haze, enable WorldTerrain shadows, sky IBL, triplanar rock strata & cavity AO

**What to build:** Bridge ground fog into `WeatherAtmosphere.aerialVeil` across 0–1.5 km altitude in `example/biomes/vanilla/terrain.ts`, soften heavy low-altitude clouds on aerial views, tune coast `WaterPrepass` resolution/build budget, enable near-camera terrain shadow casting and sky PMREM IBL shared with `Ocean`, and add per-vertex heightfield cavity AO (`packages/biomes/src/chunk.ts`) plus triplanar stratified rock shading (`terrain-material.ts`).

**Priority:** P0
**Photorealism Audit:** `threejs-biomes` (`terrain.ts`: 7.5/10 overall; 9.0/10 orbit, 6.0–7.5/10 close mountain & coast views)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** done

- [x] Coastal and mountain planet views (`terrain.ts?view=coast`, `?view=aerial`) display smooth atmospheric distance haze across 0–1.5 km with zero fog dead zone and >50% clear coastline/ocean framing
- [x] `buildChunk` outputs 1-channel heightfield curvature / ridge-valley cavity AO packed into terrain vertex data without regressing chunk build speed
- [x] `createTerrainMaterial` renders triplanar sedimentary strata and fractured cliff detail on steep slopes (`slope > rockSlope`) instead of scalar-only `mx_noise_float`
- [x] `example/biomes/vanilla/terrain.ts` enables directional shadow casting near the camera, shares a live sky PMREM environment map with `scene.environment` and `Ocean`, and tunes coastal `WaterPrepass` / chunk build budget so shallow bays refine cleanly without coarse LOD blocks
- [x] `threejs-biomes` tests, options coverage, typecheck, and visual verification pass with zero console errors

## Owned Files (Disjoint Scope)
*Consolidated from old `biomes #84` + `biomes #85` + `example/biomes/vanilla/terrain.ts` coast `WaterPrepass` budget from old `water #83` (`WeatherAtmosphere` limb seam moved to `weathering #01`; sunglint hairline moved to `water #82`).*
- `example/biomes/vanilla/terrain.ts`
- `packages/biomes/src/chunk.ts`
- `packages/biomes/src/terrain-material.ts`
- `packages/biomes/test/chunk.test.ts`

## Visual Defects / Root Cause
- **0–1.2 km haze dead zone & cloud veil:** `example/biomes/vanilla/terrain.ts:484-487` sets `scene.fog.density = 0` whenever `planet && atmosphere.options.enabled`, while `WeatherAtmosphere` fades `aerialVeil` out below `H * 0.55` (`1210 m`), leaving low-altitude landscapes completely dry of aerial perspective. At 4.4 km camera altitude (`?view=aerial`), the 1800 m cloud deck can blanket ~80% of the viewport.
- **Smooth Play-Doh cliffs & unlit water reflections:** `packages/biomes/src/terrain-material.ts:186-310` relies solely on isotropic scalar `mx_noise_float` without stratified geological layers or crevice darkening, and `example/biomes/vanilla/terrain.ts:35-92, 154-165` leaves `renderer.shadowMap.enabled` off, `scene.environment` null, and `Ocean` `environment: null`.
- **Coastal streaming LOD:** Shallow coastal seabed meshes (`?view=coast`) can lag at coarse LOD (`depth 8–10`) alongside `WaterPrepass` `resolutionScale: 0.5`.

## Implementation
- `example/biomes/vanilla/terrain.ts`: Blend Rayleigh-tinted ground `scene.fog` smoothly across altitude `0 -> H * 1.1` as `aerialVeil` fades in; slightly dial `fronts.coverage` / `clouds.coverage` for clear aerial/day framing and refine `aerial` coast selection; enable `renderer.shadowMap.enabled = true`, enable shadow casting on near terrain chunks (or local focus shadow frustum), pass a lightweight generated sky PMREM texture to `scene.environment` and `Ocean`, and tune coastal `WaterPrepass` `resolutionScale` / build budget.
- `packages/biomes/src/chunk.ts`: Compute curvature/cavity AO from the existing `[-1..n]` neighbor ring (`L240-325`) and expose it to the shader (attribute or packed channel) to darken gullies and accentuate sunlit ridges.
- `packages/biomes/src/terrain-material.ts`: Add triplanar stratified rock strata and talus scree normal/albedo variation modulated by `slope` and `farDetail` bump strength.

## Related
- #79, #83, common #05, weathering #01 (double-rim limb seam), water #82 (refraction taper & sunglint hairline)
