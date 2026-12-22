# 02: Eliminate city road terrain poke-through, upgrade minimap, add curb fillets & crosswalks, and integrate Sky/Water/Trees in city.ts

**What to build:** Prevent coarse terrain mesh triangles from piercing asphalt roads, upgrade 2D minimap settlements (`population-map.ts`) to crisp outlined rings, replace oversized 20-gon intersection discs (`road-mesh.ts`) with curb-filleted corners, continuous sidewalks, zebra crosswalks, and stop bars, and upgrade `example/city/vanilla/city.ts` from flat `#9cc4e4` backdrop, static `[-900, 900]` shadows, flat `#3a6f8f` water, and bare terrain to `WorldTerrain` + `threejs-sky` + camera-tracking shadows + `threejs-water` + `threejs-trees` + weather-synced ground + ambient `Traffic`.

**Priority:** P0
**Photorealism Audit:** `threejs-city` (`city.ts`: 3.8/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** resolved

- [x] Street-level captures across all 6 settlement sizes in `city.html` show zero green terrain triangles poking through straight/curved carriageways or bridge approaches (`terrain.ts` / `road-mesh.ts` clearance + curb skirts)
- [x] Road intersections feature curb-filleted corners with continuous sidewalks, zebra crosswalks, and stop bars (`road-mesh.ts`, `road-material.ts`) instead of flat 20-gon discs cutting off sidewalks
- [x] Bottom-left minimap (`renderPopulationMap`) renders crisp 1–2 px outlined rings and center dots so underlying planner layers stay legible
- [x] `example/city/vanilla/city.ts` uses `threejs-sky` (`Sky` + outdoor IBL + aerial haze), `WorldTerrain` (with weather-synced grass/soil/gravel micro-texture), camera-following shadow frustum, `threejs-water`, street/park `threejs-trees`, and ambient `Traffic`; `packages/city` tests & `check:options` pass

## Owned Files (Disjoint Scope)
*Consolidated from old `city #03` and road/outdoor-scene portions of old `city #04`. Do not edit `building-mesh.ts`, `mesh-builder.ts`, `landmarks.ts`, `facade-material.ts`, `shader-utils.ts`, `lots.ts`, `population-overlay.ts`, or `packages/city/src/index.ts` (parallel `city #01` and `city #03` run concurrently).*
- `example/city/vanilla/city.ts`
- `packages/city/src/terrain.ts`
- `packages/city/src/road-mesh.ts`
- `packages/city/src/road-material.ts`
- `packages/city/src/population-map.ts`
- `packages/city/test/road-markings.test.ts`
- `packages/city/test/population-map.test.ts`

## Visual Defects / Root Cause
- **Terrain poke-through & disc junctions (`roads.jpg`, `organic.jpg`, `city-street-zoom.png`):** `example/city/vanilla/city.ts:89` samples `worldGround` at `256×256` (~6–12.5 m vertex spacing) against `DEFAULT_TERRAIN.roadOffset = 0.12` (`terrain.ts:38`), letting coarse terrain triangles spear asphalt roads; `road-mesh.ts:199-223` caps junctions with flat 20-gon discs that cut off sidewalks.
- **Minimap black holes (`population-map.ts:124-134`):** Paints solid opaque `#1a1a1a` full-radius settlement discs over central planner layers.
- **Toy city staging (`city.ts`):** Uses solid `#9cc4e4` background, static `[-900, 900]` shadows, flat `#3a6f8f` water, unweathered vertex-colored ground, zero trees, and empty streets.

## Implementation
- `packages/city/src/terrain.ts`, `road-mesh.ts`, `road-material.ts`: Raise road crown/shoulder clearance or add adaptive curb skirts so terrain triangles never pierce carriageways; replace oversized intersection discs with filleted intersection curbs/sidewalks + zebra crosswalks and stop bars.
- `packages/city/src/population-map.ts:124-134`: Stroke 1–2 px outlined settlement rings + small center marker dot instead of opaque black circles.
- `example/city/vanilla/city.ts`: Wire `WorldTerrain` (plus `applyMaterialStatesTo` synced with `city.options.weather`), `Sky` + outdoor PMREM/aerial haze, camera-tracking shadow frustum, `Ocean`/`Rivers`, street/park `threejs-trees`, and optional ambient `Traffic`.

## Related
- #37, city #01, city #03

## Comments

- **2026-12-08** — Reconciled against working tree: filleted corners, continuous sidewalks, zebra crosswalks and stop bars are in `road-mesh.ts:215,275-317,553-663` + `road-material.ts:91-117` (test `road-markings.test.ts:86`); minimap draws anti-aliased outlined rings + centre dots (`population-map.ts:124-155`, test `population-map.test.ts:27`, visible in the city fps-check capture); `city.ts` runs Sky + IBL + fog (`:100-111`), weather-synced WorldTerrain (`:87-95,373`), camera-scaled shadow frustum (`:351-357`), Ocean/Rivers, threejs-trees (`:150`) and Traffic (`:155`), with 78/78 city tests and `check:options` passing. Remaining: no street-level captures across all 6 settlement sizes confirm zero terrain poke-through (roadbed recess/skirts exist in `terrain.ts:179` and `road-mesh.ts:467-512`, but only an overview capture is available).
- **2026-12-08** — Street-level proof across all 6 sizes in `city.html`: a CDP/WebGPU probe drove sizes 1–6 and shot the same 30 views before and after (3 long edges, 1 bridge approach, the 2 steepest junctions per size, 2 farm-field views); `city-r3f.html` spot-checked at street level (town). Two root causes. (1) The junction core fan in `road-mesh.ts` was wound clockwise seen from above, so the back-face-culled road material never drew it and the ground showed through every junction (the visible "poke-through"). Corner-sidewalk quads that fold at tight fillets also lost a half (`quad()` judged one corner and flipped across the other diagonal). Fixed the fan winding; `quad()` now orients by both halves and keeps the a–c diagonal. `road-markings.test.ts` now asserts every upward-shaded road triangle is wound upward (3/6 tests fail on the old code). (2) Modifier order let building pads and neighbouring verges raise the ground above road surfaces (0.38 m) and streets bury frontage walls (3.69 m). New `cityModifiers` order: verges, then pads (highest first), then paved strips in 3 m pieces (highest first), with bridge approaches near the ground pinned. `resettleBuilding` raises floors to their street and drops walls below the lowest ground. Corner kerbs follow each arm's profile (`cornerY`). Farm fields sample the drawn ground at 2 m (`fieldStep` 6→2, 65k tris, ~0.5 s once). New `terrain-clearance.test.ts` covers roads (village, city: ground ≤ 1 mm under every surface), walls (town, city) and farm fields; it fails on the old order. Evidence: `b2-*` (before) vs `fix-*` (after) shots, with contact sheets `final-junctions-a.jpg`, `final-junctions-b.jpg`, `final-all-roads.jpg` and `final-r3f.jpg`. Every junction is now paved, and no terrain covers any road, bridge approach or field. fps at street level (per-size average, before→after): farmstead 59.7→53.2, hamlet 59.5→59.9, village 59.7→59.7, town 58.3→57.2, city 45.9→52.9, metropolis 56.9→57.8; a re-probe of hamlet/town gave 58–60. Overview harness runs under 100% shared-GPU load were contention-bound for both builds: `city.html` A/B in ABBA order gave fix 10/20/11 vs HEAD 16/14 fps (main thread 92% stalled in `writeBuffer`); `city-r3f.html` gave 11–13 vs 7–15. Height sampling costs the same 6.2–7.0 µs per sample with 6–10× more modifiers.
