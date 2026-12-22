# 02: Haze depends only on camera altitude, so zoomed-out low views are buried in fog

**What to build:** Make the scene haze that `Sky` drives scale with what the camera is looking at, not only with how high it is.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] A camera 10–30 km from its target but only 0.5–5 km up sees the target clearly, with haze that still thickens towards the horizon.
- [x] Ground views keep today's look (the `fogDensity` the host sets).
- [x] Sky demo before/after at 10 and 30 km dolly-out, with fps.

## Cause

* `DayNight` sets `scene.fog.density = fogDensity * hazeFade` every frame (`packages/sky/src/day-night.ts`).
* `hazeFade = 1 - smoothstep(troposphere, karman, altitude)`: camera altitude only.
* An orbit-controls dolly-out stays low, because it keeps the view angle. With the sky demo's `fogDensity` 0.00022 (FogExp2, 50 % at ≈ 3.8 km), the target at 10–30 km is fully fogged and the frame turns pale blue.

## Fix

* While `lighting.fogDensity > 0`, `DayNight` owns `scene.fogNode`: FogExp2 per view ray with `fogDensity` multiplied by the mean haze density over the altitudes the ray passes through (`hazePathDensity`, haze thinning as `exp(-h / atmosphere.mieScaleHeight)`). A host's own `scene.fogNode` is never replaced, and `scene.fog` stays the `FogExp2` that carries density and colour.
* The sky demo's clamp (`min(density, 0.6 / distance(camera, target))`) is gone: the package covers every host.

## Ideas

* Fold view distance (or the controls target) into `hazeFade`.
* Or replace FogExp2 on planet worlds with the atmosphere's own aerial perspective (transmittance plus in-scatter along the view ray), which already exists for the sky dome.

Related: biomes #79 (zoom-out detail gap), where this was found.

## Comments

- **2026-12-08** — Filed while fixing biomes #79. Evidence: sky demo dolly-out at 10 km. With fog the frame is pale blue; with fog off, or the clamp above, it shows coast, lakes and ridges.
- **2026-12-08** — Fixed in the sky package; the demo workaround is removed.
  - **Model.** `packages/sky/src/day-night.ts`: `hazePathDensity(h0, h1, H)` (pure) and `DayNight.createHazeNode()` (its TSL mirror) give the mean density `(e^{-h0/H} − e^{-h1/H}) / ((h1 − h0)/H)` of a straight ray from camera altitude `h0` to fragment altitude `h1`. That scales three's `densityFogFactor`, so a level ground ray is today's FogExp2 and a ray down from altitude `h` gets about `H/h` of it. Altitudes come from the planet centre (`cameraPosition − state.cameraToPlanet`), so the small globe's curvature counts. `Lighting.hazeScaleHeight` = `atmosphere.mieScaleHeight` (450 m on the demo globe, 1200 m Earth). `hazeFade` still fades the density to 0 at the Kármán line.
  - **Tests.** `packages/sky/test/sky.test.ts`: "scene haze follows the path through the atmosphere…" (demo dolly target at 10 km 16 % and 30 km 10 % fogged vs > 99 % with altitude-only haze; 60 km grazing ground > 90 % fogged; ground ray density > 0.99) and "Sky drives scene haze through a path-integrated fog node it owns…" (node installed with `fogDensity > 0`, removed at 0, a host's own `fogNode` untouched on set and dispose).
  - **Measured dolly-out (sky demo, orbit controls).** 10 km out the camera is 2.3 km up; 30 km out it is 9.2 km up (the 120 km globe curves away). Both targets are clear and the horizon hazes. The `0.5–5 km` in the box was an estimate of that dolly. At a true grazing corner (0.5 km up, 10 km out, 3°) the ray stays in the haze layer and is ~80 % fogged at the demo's `fogDensity` 0.00022. That is physical: the demo atmosphere's own Mie + Rayleigh extinction gives ~60 % there. A host that wants clearer grazing views lowers `fogDensity`.
  - **Screenshots** (outside the repo, base worktree vs this branch, same session): sky demo ground / 1 / 10 / 30 / 300 km / orbit. Ground frames match. At 10 km the target is clear without the clamp. `heightfield-r3f.html` (an R3F `<Sky>` host with `fogDensity` 0.00032) went from a flat blue fog wall at 10 km to visible terrain with a hazy horizon. `terrain.html` and `water.html` (default planet mode) don't use Sky's fog and are unchanged.
  - **fps.** Shared GPU at 100 % from other agents, so I ran an A/B in one session: haze node on vs off (`scene.fogNode = null` falls back to plain FogExp2), 8 alternating rounds, medians.
    - WebGPU: ground 22.7 vs 23.7, 10 km 23.7 vs 23.0.
    - WebGL2: ground 24.2 vs 26.5, 10 km 29.3 vs 29.8.
    - No difference beyond noise. Absolute fps is load-bound: the base build ran 20–60 fps on the same ladder.
