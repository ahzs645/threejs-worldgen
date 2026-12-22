# 107: Per-frame `writeTexture` stalls inside `renderer.render`

**Status:** done
**Blocked by:** None (can start immediately)

Parent: [common 106](106-every-demo-above-30-fps.md). On heightfield (12 fps), grass `r3f` (3 fps), mpm (5 fps) and gallery (20 fps), 70–95 % of main-thread time is native `GPUQueue.writeTexture`. It's called from three's `_updateBindings → updateTexture → _copyBufferToTexture` under `demo-world.ts:render`. Gallery issues about 63 calls per frame and uploads only 15 MB/s, so each call is stalling rather than copying a lot of data.

Something in the shared demo world marks a DataTexture `needsUpdate` every frame. Suspects: `syncWaterClearMasks`, the water prepass, the ocean FFT maps (water 88), the terrain/heightfield textures and the sky. Each re-upload of a texture that's still in use can stall in Dawn.

## Acceptance

- [x] Log every texture updated per frame on heightfield.html (name, size, caller), e.g. wrap `texture.needsUpdate` setters
- [x] Only textures whose data changed are uploaded; static ones once
- [x] heightfield, gallery and grass r3f: `writeTexture` < 1 ms/frame in the CPU profile; fps re-measured

## Comments

- **2026-12-13** — The forest gate (common 110, `npm run gate:forest`) measures upload per frame. On the scatter and
  scatter-r3f pages it is ~387 KB/frame (~23 MB/s at 60 fps) on both backends at every view: inland ground, treetop,
  500 m, 5 km, 30 km and orbit. So the per-frame re-upload does not depend on what is in view (see water 88). The gate
  can show the fix: upload should drop at the views that don't need the textures, then re-record the baseline.

- **2026-12-13** — Claimed by a delegated agent from the forest coordinator (own worktree, pushes to `main`).

- **2026-12-13** — Per-frame upload log (`?texlog`, `example/shared/upload-log.ts`). It wraps the `needsUpdate` setter
  and `GPUQueue.writeTexture`, and its report lists each texture's name, size, uploads per frame, KB per frame and
  calling functions. **Before**, uncapped rAF, load 17–23 on 48 cores. On heightfield, scatter, scatter-r3f, gallery
  and grass r3f, only the nine ocean FFT maps (3 cascades × displacement/slope/moments, 64×64 RGBA32F, each with a
  7-level CPU mip chain) are re-uploaded every frame. One upload is 63 `writeTexture` calls and ~786 KB. Caller:
  `uploadFft (water/src/material.ts) < Ocean.update (water/src/ocean.ts)`. Sky, weathering, the heightfield survey
  and the grass map upload only when changed. heightfield 265 KB/frame, scatter ground 184, scatter-r3f ground 100,
  scatter orbit 78, gallery 718 (twice the others: see below), grass r3f 172.
  Root causes:
  1. `Ocean.update` re-synthesised and re-uploaded the FFT at `fftRate` (30 Hz) whenever any view ray was below the
     horizon, whatever the distance. Now `fftRateNow` (`packages/water/src/ocean.ts:477`) scales the rate by how fast
     the longest wave moves one 4K pixel at the nearest sea in view. That sea is bounded by the camera's altitude and
     by the new `WorldTerrain.distanceBelow` (`packages/biomes/src/terrain.ts:438`, the nearest drawn chunk reaching
     below sea level). The rate is 0 when no sea is in view. `stats.fftRate` reports it.
  2. The gallery called `ocean.update(dt)`/`rivers.update(dt)` itself on top of the scene hook `createDemoWorld`
     installs. That doubled the uploads and also ran the waves at 2× speed. Fixed at
     `example/worldgen/shared/gallery-scene.ts:707`; gallery-r3f shares `tick`.
  **After (1+2)**, same harness, load 17–18: orbit 78 → 5 KB/frame, gallery 718 → 362. heightfield 232 and grass
  r3f 199 are unchanged, because their cameras sit within ~600 m of the sea, where 30 Hz is what the waves need.
  CPU profile (`writeTexture` self ms/frame, fps; better of 2 runs each):
  heightfield 9.49 → 9.54 ms, 66.8 → 67.1 fps; gallery 7.93 → 4.97 ms, 42.5 → 61.7 fps;
  grass r3f 4.31 → 3.43 ms, 107 → 121 fps.
  Each upload stalls 12 ms at the median and over 100 ms at p90 on heightfield. That is a wait on Chrome's GPU process,
  not copy work, so coastal views stay above the < 1 ms target. Next: half-float maps (half the bytes); the full fix
  for coastal views is the GPU FFT in water 88.
  Forest gate **before** (vsync 60 fps, main@60e74731): 387–407 KB/frame upload at every view, inland ground to
  orbit, on both backends; 24/24 ok.

- **2026-12-13** — Root cause 3, and the after numbers. Half-float maps (half the bytes) made heightfield slower
  (55 vs 65 fps uncapped), and so did staging buffers mapped at creation (the wait moved into `submit`): both
  dropped. On heightfield and grass r3f the camera is within ~22 m of terrain below sea level, but that terrain lies
  under the demo world's clearing mask (`applyWaterClearMask` discards the sea there) or behind hills. So no sea is
  drawn, yet the FFT kept updating at 26–30 Hz.
  3. The ocean mesh now runs the renderer's occlusion query. While every draw of the surface last frame passed no
     sample, `stats.occluded` is set and `fftRateNow` returns 0 (`packages/water/src/ocean.ts`, `fftRateNow`; the
     counters are in the mesh's `onBeforeRender`). three r186 leaves the query open across a framebuffer copy, which
     dropped the gallery's frames; the ocean closes its own query (`endOcclusionQuery`, filed as water 90).
  **After**, per-frame texture upload (`?texlog`, load 20–23): heightfield **0** KB/frame (was 265), scatter ground 0
  (184), scatter-r3f ground 0 (100), scatter orbit 5.4 (78: some sea in view, rate scaled by distance), gallery 0
  (718), grass r3f 0 (172). No texture is uploaded per frame on these pages. Sky, weathering, the survey and the
  grass map still upload only on change.
  CPU profile, `writeTexture` ms/frame, before → after: heightfield 9.5 → **0**, gallery 7.9 → **0**,
  grass r3f 4.3 → **0**.
  fps, better of 2 runs each. Vsync 60 (the real case; main@60e74731 on its own server vs main@0972df4a, load
  15–20): heightfield 48.6 → 60 (p95 50 → 16.8 ms), gallery 40.7 → 41.1, grass r3f 60 → 60. Uncapped rAF (load
  19–30): heightfield 66.8 → 52.7, gallery 42.5 → 83.5 (the other run 39.5), grass r3f 107 → 105.5.
  The uncapped heightfield and gallery runs that upload nothing settle at steady ~27 ms frames, with the main thread
  waiting in `submit` or `setIndexBuffer`. This also happens with the occlusion query off and the FFT stopped, so it is
  not the query. At vsync heightfield holds 60 fps. Gallery sits at 40–41 fps at vsync both before and after. The
  intermediate state (distance rate only, FFT uploading) measured 50.5 fps there, so with no per-frame upload the
  gallery loses what it gained from dropping the double update. Filed as common 145.
  Forest gate **after** (vsync, main@0972df4a, load 16–22 on 48 cores): 40/40 ok. Upload per frame is 1–17 KB at
  ground, treetop, 500 m, 30 km and orbit, 54–95 KB at 5 km (sea in view, distance-scaled rate), and 13–32 KB on the
  gallery views, against 387–843 KB in the baseline. Main-thread ms fell on 39 of 40 views (gallery WebGPU overview
  13.3 → 7.0). Baseline re-recorded in `scripts/forest-gate.baseline.json`. It was merged per metric, keeping the
  better of the old baseline and this run, so the gpuMB rise on some gallery views (from other work landed since
  04269a78, within tolerance) is not baked in.
  Screens: the same-commit A/B with the query on and off differs only in edge, foliage and HUD noise (1.4 % of pixels
  over 24/255, no regional change). Shots, logs and profiles are in the coordinator's `shots/fix-107` folder.
  Still open elsewhere: GPU FFT for coastal views (water 88), the gallery frame time with no uploads (common 145),
  and the upstream report for the three bug (water 90).
