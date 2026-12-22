# 01: Upgrade worldgen Asset Gallery to outdoor Sky IBL, tracking shadows, WorldTerrain, dielectric water & focus camera

**What to build:** Replace indoor `RoomEnvironment` IBL, solid `#9cc4e4` background, static `[-3000, 2000]` shadow frustum, coarse clay `worldGround`, `metalness: 0.1` water, and clipped random road slabs in `example/worldgen/vanilla/gallery.ts` with `threejs-sky`, `WorldTerrain`, `threejs-water`, camera-tracking shadows, and an eye-level asset focus preset.

**Priority:** P1
**Photorealism Audit:** `threejs-worldgen` (`gallery.ts`: 4.5/10 — up from 3.0/10 after sun-target shadow fix)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** resolved

- [x] `example/worldgen/vanilla/gallery.ts` replaces indoor `RoomEnvironment` and `#9cc4e4` void with `threejs-sky` (`Sky` + outdoor PMREM IBL + aerial haze) so vehicles/glass reflect sky and horizon
- [x] `sun.target` / `sun.position` track `controls.target` (texel-snapped) with tuned `bias`, `normalBias`, and `radius` so shadows remain crisp anywhere the user orbits
- [x] Coarse clay ground (`worldGround`) and `metalness: 0.1` water plane are replaced by `WorldTerrain` (or PBR textured terrain) and dielectric `threejs-water` (or ripple/Fresnel water), and random `spawn()` omits floating isolated road slabs
- [x] Selecting or spawning an asset offers an unobstructed eye-level "Focus asset" camera frame (and initial overview doesn't clip the rocket top)

## Owned Files (Disjoint Scope)
*Do not edit `example/world.html`, `example/worldgen/vanilla/world.ts`, or `example/demos.html` (parallel `worldgen #02` and Wave 2 `common #29` handle those).*
- `example/worldgen/vanilla/gallery.ts`

## Visual Defects / Root Cause
- Even after fixing the initial shadow target (`sun.position` / `sun.target` at `[-3000, 2000]`), `example/worldgen/vanilla/gallery.ts` still uses indoor `RoomEnvironment` (`:45`), solid `#9cc4e4` background (`:41-43`), static shadow frustum, bare 7 m clay `worldGround` (`:63-68`), unrippled `metalness: 0.1` water (`:69-78`), floating disconnected road quads, and a 135 m initial camera (`+90, +55, +90`) that clips the rocket and shrinks props/fauna.

## Implementation
- `example/worldgen/vanilla/gallery.ts`: Integrate `Sky` + outdoor PMREM IBL + haze, texel-snapped camera-tracking shadow frustum, `WorldTerrain` + `threejs-water`, filter orphaned road pieces from `spawn()`, and add an auto-frame eye-level inspect camera alongside clean default framing.

## Related
- #29, worldgen #02

## Comments

- **2026-12-08** — Reconciled against working tree: done: `RoomEnvironment` and the void are gone, replaced by DemoWorld threejs-sky + env IBL + skyFog (gallery.ts:75-117). The sun tracks `controls.target` through `env.follow` and the texel-snapped `placeSun` (example/shared/demo-world.ts:1261-1274), with zoom-banded bias/normalBias/radius (gallery.ts:212-214). Focus asset / F uses an eye-level, sightline-checked frame (gallery.ts:587), and the initial `frameOverview` fits tall-asset tops (gallery.ts:539). Still open: the WorldTerrain + Ocean/Rivers swap (gallery.ts:117, :123) and the road-slab filter in `spawn()` (gallery.ts:332-336) are in place, but the terrain criterion stays unticked because of the known WebGPU-only diagonal terrain seam (visible in /tmp/perf-qa/gallery-std capture).
- **2026-12-08** — Terrain box ticked. The "WebGPU-only diagonal seam" was not a rendering bug and reproduced on WebGL2
  too at 2d4cc43. It was a real ~0.9 m cliff in `World.height`: the ridged mountain noise was skipped at
  `rangeMask <= 0.001`, so mountains stepped from ~0.9 m to 0 along the range edge. Fixed and tested in biomes #85
  (`packages/biomes/src/world.ts`). While bisecting I also found and fixed biomes #86: `WorldTerrain` evicted split
  ancestors every `keepAlive` frames, which collapsed the gallery terrain to coarse LOD (torn hills, buried trucks)
  for 1–3 frames every few seconds. Evidence: at the old overview camera the seam is gone (before/after shots in the
  agent shot dir); the terrain chunk set is constant over ~16 s; WebGPU 57.7–59.9 fps when the GPU is not contended
  (11–37 fps while 4 other agents saturate it); WebGL2 34 fps under the same contention (60 fps before at idle).
  WorldTerrain + Ocean/Rivers (gallery.ts:86-117) and the road-slab filter in `spawn()` (gallery.ts:332-336) are
  unchanged. Log depth is still set (gallery.ts:78); it was never removed in the committed code.
