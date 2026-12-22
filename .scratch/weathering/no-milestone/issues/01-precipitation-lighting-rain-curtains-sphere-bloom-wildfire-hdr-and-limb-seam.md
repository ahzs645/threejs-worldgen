# 01: Wire precipitation lighting, rain curtains/snowflake erosion, unified sphere bloom, wildfire HDR & orbital limb seam

**What to build:** Connect live scene light color/intensity and lightning flashes into `Precipitation.setLighting()` every frame, add distant scrolling rain/spindrift curtains and eroded snowflake shapes in `packages/weathering/src/precipitation.ts`, route `?surface=sphere` in `example/weathering/vanilla/weathering.ts` through the unified HDR bloom pipeline (with WebGL2 safe degradation), tune wildfire HDR flame intensity & multi-point perimeter lighting (`fire-render.ts`), and align `WeatherAtmosphere` ground/sky limb radii (`atmosphere.ts`) + check `clouds.ts` UV seam.

**Priority:** P0
**Photorealism Audit:** `threejs-weathering` (`weathering.ts`: 5.8/10 overall; ~5.0/10 ground, ~9.0/10 sphere) & `threejs-biomes` (`terrain.ts`: 9.0/10 orbit)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** done

- [x] `weathering.ts` updates `rain.setLighting(color, intensity)` every frame in both plane and sphere modes, combining sun/sky irradiance with `lightning.flash` so rain/snow dim realistically at midnight and flash brightly on lightning strikes
- [x] Both `?surface=plane` and `?surface=sphere` render through the unified bloom `RenderPipeline` when bloom is active (so plasma lightning bolts glow HDR in orbit/sphere views), and GPU-compute wildfire passes degrade cleanly under `?webgl`
- [x] Heavy precipitation spawns 2–3 layered translucent scrolling rain/spindrift curtain shells beyond 40 m, and snowflakes use subtle noise edge erosion instead of round circular discs
- [x] Wildfire flame HDR intensity (`DEFAULT_WILDFIRE_LOOK.flames.intensity`) and multi-point fire-front lights illuminate nearby trunks/smoke cleanly under AgX
- [x] `WeatherAtmosphere` (`atmosphere.ts`) aligns `R_core` and `rSolid` crossfade radii/smoothsteps so orbital `aerialVeil` and `skyDome` show a single smooth Rayleigh limb with zero inner double-rim seam (plus check `clouds.ts` for any 9 km UV hairline); `threejs-weathering` tests pass

## Owned Files (Disjoint Scope)
*Consolidated from old `weathering #01` + `weathering #03` + `packages/weathering/src/{atmosphere,clouds}.ts` orbital limb seam fixes from old `biomes #84`. Do not edit `states.ts`, `state-field.ts`, `weather.test.ts`, or `packages/weathering/src/index.ts` (parallel `weathering #02` runs concurrently).*
- `example/weathering/vanilla/weathering.ts`
- `packages/weathering/src/precipitation.ts`
- `packages/weathering/src/fire-render.ts`
- `packages/weathering/src/atmosphere.ts`
- `packages/weathering/src/clouds.ts`
- `packages/weathering/test/fire.test.ts`
- `packages/weathering/test/sphere-weather.test.ts`
- `packages/weathering/test/precipitation.test.ts` (new)

## Visual Defects / Root Cause
- **Unlit night/storm precipitation (`precipitation.ts:254`):** `setLighting(color, intensity)` exists on `Precipitation`, but `weathering.ts` never calls it, leaving rain and snow stuck at full-bright `#ffffff` at pitch-black midnight.
- **Unbloomed sphere & single local box (`weathering.ts:479-480`, `precipitation.ts:365-432`, `fire-render.ts:158,459-466`):** `planet === true` bypasses `pipeline.render()`, depriving orbital lightning bolts of HDR bloom; particles stop at 80 m with circular snowflakes; `flames.intensity` defaults to `0.45` with only a single centroid `PointLight`.
- **Orbital double-rim seam (`atmosphere.ts:352,371,489-491`):** `createAerialMaterial` masks at `rSolid = R * 0.996` while `createSkyMaterial` truncates at `R_core = R * 0.985` with `AdditiveBlending`, leaving a subtle inner edge ring along the sunlit limb.

## Implementation
- `example/weathering/vanilla/weathering.ts`: Compute active sky/sun/moon/lightning color + intensity per frame and call `rain.setLighting(...)`; extend `RenderPipeline` bloom to support both planar and spherical views cleanly; guard GPU-compute wildfire emission/render passes when `!renderer.backend.isWebGPUBackend`.
- `packages/weathering/src/precipitation.ts`: Integrate `setLighting()` into spherical radial rain/snow shaders (with unit test), add 2–3 camera-following translucent scrolling rain/fog curtain cylinders fading cleanly with rate/wind, and perturb snowflake radial SDF with low-freq noise.
- `packages/weathering/src/fire-render.ts`: Raise `DEFAULT_WILDFIRE_LOOK.flames.intensity` (`~1.35`) and add 2–3 perimeter point lights distributed along active flaming segments.
- `packages/weathering/src/atmosphere.ts` & `clouds.ts`: Align `R_core` and `rSolid` crossfade radii/smoothstep widths so `aerialVeil` and `skyDome` blend seamlessly across the horizon, and audit `clouds.ts` UV seam.

## Related
- biomes #84
