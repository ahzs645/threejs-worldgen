# 81: Fix scatter camera crown clipping, WebGL2 impostor parity, 1024+ atlas dilation/blending & forest-floor weather wiring

**What to build:** Move the default camera in `example/scatter/vanilla/scatter.ts` out of a foreground tree crown to an unobstructed ridge overlook, wire `treeUniforms` into `createGroundMaterial(undefined, treeUniforms)` across forest and lineup views (`common #28`), set default impostor `size: 1024`, make the octahedral impostor Y-flip backend-aware for WebGPU/?webgl parity, and eliminate dark halos, linear/sRGB mismatch, and orbit snapping in `packages/scatter/src/impostor.ts`.

**Priority:** P0
**Photorealism Audit:** `threejs-scatter` (`scatter.ts`: 5.2/10; `scatter.png`: 7.0/10)
**Parallel Wave:** Wave 2 (after `common #28`)
**Blocked by:** common #28 (`createGroundMaterial(grass?, weather?)` optional weather param in `example/shared/shared.ts`).
**Status:** resolved

- [x] Opening `example/scatter/vanilla/scatter.html` starts at an elevated, clear ridge overlook (verified via `scatter.query()` or open elevation) showing foreground trees, mid-ground canopy, and upright distant impostors unobstructed, with weather-reactive forest soil/needles/moss (`createGroundMaterial(undefined, treeUniforms)`) replacing flat olive `vec3(0.05, 0.09, 0.02)`
- [x] `packages/scatter/src/impostor.ts` aligns bake projection vs shader sampling so both WebGPU and `?webgl` render all impostor instances right-side up with matching sun-angle octahedral cells and linear-vs-sRGB albedo parity
- [x] Atlas resolution defaults to `1024` (`128×128` px/cell in `scatter.ts`), enables mipmaps (`LinearMipmapLinearFilter`), dilates edge RGB into transparent `alpha === 0` texels (eliminating black `clearColor` fringes), and blends the 3 nearest octahedral grid views (`barycentric` weights) instead of hard `round()` orbit popping
- [x] `packages/scatter` unit tests pass with a regression check for octahedral bake/sample orientation parity

## Owned Files (Disjoint Scope)
*Consolidated from old `scatter #81`, scatter-package parts of old `scatter #82`, and `example/scatter/vanilla/scatter.ts` consumer wiring from old `common #28` (`packages/trees/src/{layers,materials}.ts` are handled in Wave 1 `trees #01`; `example/shared/shared.ts` is handled in Wave 1 `common #28`).*
- `packages/scatter/src/impostor.ts`
- `example/scatter/vanilla/scatter.ts`
- `packages/scatter/test/scatter.test.ts`

## Visual Defects / Root Cause
- **Canopy clip & flat olive floor (`scatter.ts:45,86-87,105`):** Camera `(0, hills(0, 30) + 6, 30)` lands inside a foreground tree crown occluding ~85% of the frame; `createGroundMaterial()` returns flat unweathered olive; demo defaults `impostor.size` to `512`.
- **WebGL2 parity & impostor bake quality (`impostor.ts:372-373`):** Unconditional `float(1).sub(rawUv.y)` assumes WebGPU RenderTarget orientation (`?webgl` flips upside-down); linear-vs-sRGB write mismatch darkens impostors relative to mesh LODs; `clearColor(0x000000, 0)` bleeds dark outlines without edge dilation + mipmaps; `round()` snaps visibly during orbit.

## Implementation
- `example/scatter/vanilla/scatter.ts`: Compute a clear elevated overlook (shifting off occupied disks from `scatter.query()`) framing valley and distant hills; raise demo default `impostor.size` to `1024`; pass `treeUniforms` into `createGroundMaterial(undefined, treeUniforms)` across forest and lineup views.
- `packages/scatter/src/impostor.ts`: Gate UV Y-flip on backend convention (or unify bake projection orientation) for WebGPU/WebGL2 parity; fix bake color-space conversion; add border RGB dilation + mipmap generation; implement 3-frame barycentric octahedral cell blending.

## Related
- #71, #75, #80, common #28, trees #01

## Comments

- **2026-12-08** — Reconciled against working tree (95f4365 plus later edits): the overlook comes from `findClearOverlook` using `scatter.query()` at +14 m (example/scatter/vanilla/scatter.ts:475-488, 647). The lineup uses `createGroundMaterial(undefined, treeUniforms)` (scatter.ts:69), and the forest view now sits on weather-driven DemoWorld terrain (`env.setWeather`, scatter.ts:689). The /tmp/perf-qa scatter capture shows a clear valley view with upright distant trees. impostor.ts has RenderTarget-aware V flip (:472-476), sRGB albedo targets (:181), mipmaps (:178), dilation passes and 3-frame barycentric blending (:498). The parity test (scatter.test.ts:363) and all 16 scatter tests pass. Still open: the package default is `size: 1024` (impostor.ts:127), but the demo now uses `frames: 4, size: 256` (scatter.ts:434), which is 64 px/cell, not the required 128.
- **2026-12-08** — Closed the last box: the demo atlas is now `frames: 4, size: 512` (example/scatter/vanilla/scatter.ts:434-435), i.e. 512 / 4 = 128 px per view. The bake still does 16 views per pass (same draw count as the 64 px setup); the package default stays `frames: 8, size: 1024` (impostor.ts:127), also 128 px/view. Mipmaps, dilation and 3-frame blending were already in place (see the comment above). Headless hardware-GPU checks at 1280×720 on a shared GPU (other agents had it at 100 %): harness before → after: WebGPU 59.7 → 59.8 fps (vsync-capped, 0 errors), WebGL2 `?webgl` 40.3 → 52.6 fps (one run read 20.9 under contention). Interleaved A/B runs with the same camera show no atlas-dependent cost: impostor-heavy telephoto WebGPU 44.1/54.3 fps (256) vs 45.8/52.5 (512); WebGL default view 12.8/53.5 (256) vs 52.0/22.9 (512); ready time ~13.5 s either way. An aerial telephoto onto the impostor band (+60 m, fov 10°, 220 m out) shows the 512 atlas visibly sharper (crown and needle structure instead of blobs), and the WebGL2 capture matches WebGPU (upright, same colour). `npm run typecheck`, `npm test`, `check:options`, `check:manifests` pass.
