# 131: WebGPU createDemoWorld pages draw nothing (multisampled depth bound as a plain depth texture)

**Status:** done
**Blocked by:** None (can start immediately)

Found by the forest gate ([common 110](110-forest-perf-and-shot-gate.md)) on main `34115c1f`/`498239fc`, headless Chrome,
RTX 3070. On WebGPU every frame of `scatter/vanilla/scatter.html`, `scatter/react/scatter-r3f.html` and
`heightfield/vanilla/heightfield.html` logs:

```
THREE.WebGPURenderer: Uncaptured WebGPU GPUValidationError: Sample count (4) of [Texture (unlabeled 1280x720 px,
TextureFormat::Depth24Plus)] doesn't match expectation (multisampled: 0).
 - While validating entries[13] against { binding: 13, visibility: ShaderStage::Fragment, texture: {sampleType: TextureSampleType::Depth, ...
THREE.WebGPURenderer: Uncaptured WebGPU GPUValidationError: [Invalid BindGroup "bindGroup_object"] is invalid due to a previous error.
THREE.WebGPURenderer: Uncaptured WebGPU GPUValidationError: [Invalid CommandBuffer from CommandEncoder "renderContext_1"] is invalid due to a previous error.
```

The render command buffer is rejected, so the canvas never shows the scene: every forest gate WebGPU shot is the same
green frame (`~/.cache/threejs-worldgen-coord/shots/forest-110/baseline/scatter--*--webgpu.jpg`). `?webgl` renders
correctly. The city pages (`city.html`, `city-r3f.html`) and `sky.html` log the same error in a short burst while
loading.

**Root cause (bisected):** `f06b1284` (staged `renderer.compileAsync` in `createDemoWorld`, common 103). three r186's
`compileAsync` builds pipelines outside `render()` with no render target bound, while `render()` draws the scene into
the renderer's 4× MSAA frame-buffer target (tone mapping is on). The scene-depth copy that water and sky read
(`sceneDepthTexture` in `packages/heightfield/src/depth.ts`, a `viewportDepthTexture` keyed per target) therefore
built the shader against the canvas-keyed copy, allocated single-sample, and `render()` then bound the
frame-buffer-target copy, allocated 4×, to that single-sample layout (and, when a later stage compiled after a render,
the other way round: the 1×1 single-sample copy where a multisampled one is expected). Not `9b3cf00d`, `2bda0dcb` or
`e1a9e048`: the error is already on `298336af`, and `f06b1284^` has none. Fixed upstream in three (dev) by binding the
frame-buffer target per compiled item.

**Fix:** `270c37be`: the depth copy resolves the frame-buffer target outside `render()` (as three's
`copyFramebufferToTexture` already does with no render context) and takes its sample count from that target, so
compile and render share one copy with one sample count. Regression test: `packages/heightfield/test/depth.test.ts`.

## Acceptance

- [x] No validation errors on WebGPU on scatter, scatter-r3f and heightfield (and the other createDemoWorld pages)
- [x] The forest gate's WebGPU shots show the forest; its WebGPU baseline is re-recorded (`npm run gate:forest -- --backend webgpu --record`)

## Comments

- **2026-12-13** — Filed from common 110. Recorded in `scripts/forest-gate.baseline.json` as `knownErrors` (per page and
  backend) for scatter and scatter-r3f on WebGPU, so the gate stays usable until this is fixed; those WebGPU numbers
  measure a frame that draws nothing. Vanilla scatter shows a flat green frame; scatter-r3f keeps one stale frame (sky
  and a bare horizon) in every view.
- **2026-12-13** — Second variant, the other way round, seen once on scatter-r3f ground under heavy machine load (main
  `ec74dedb`): `Sample count (1) of [Texture (unlabeled 1x1 px, TextureFormat::Depth32Float)] doesn't match expectation
  (multisampled: 1).` A 1×1 single-sample depth texture (likely a placeholder before the real depth target exists) is
  bound where a multisampled one is expected. Not in the gate's `knownErrors`; it fails the gate if it shows up.
- **2026-12-13** — Triaged: top priority, it blocks the WebGPU half of the forest gate for every forest ticket. Claimed by
  a delegated fix agent. Folds in the city variant found by the "fix city/crowd/gd-building" session (filed there as a
  local, uncommitted ticket): `city.html` / `city-r3f.html` render, but log 14–20 of these validation errors in one
  ~42 ms burst about 4.6 s after load, then none for a minute; that session saw the water material briefly bind the
  multisampled depth buffer directly and reports the burst predates `9b3cf00d`/`2bda0dcb`. On scatter, scatter-r3f
  and heightfield the error repeats every frame and nothing draws. One fix should cover both.
- **2026-12-13** — City variant checked after `270c37be` (branch `fix/crowd-gd-building` on `7d2d26a2`, headless
  harness, RTX 3070): `city.html` and `city-r3f.html` log 0 `Sample count` errors (were 14–20 per load). With
  `depth.ts` put back to `270c37be~1` the error returns on `city-r3f`, so the fix covers the city burst too. Both city
  pages now hit a separate VRAM leak (`VK_ERROR_OUT_OF_DEVICE_MEMORY` about 60 s in), not this ticket.
- **2026-12-13** — `270c37be` fails `npm test`: `packages/particles/test/particles.test.ts:299` "ParticleSystem: WebGPU
  sceneViewZ depth compatibility and flame HDR compression" asserts `flame: depth texture type mismatch for
  {"reversedDepthBuffer":true,...,"expectFloatDepth":true}` (`1014 !== 1015`, UnsignedIntType for FloatType). With
  `depth.ts` from `270c37be~1` the file passes 12/12. Pages runs `npm test`, so no deploy goes out until this is fixed.
- **2026-12-13** — Root cause and fix. Bisected on `scatter.html` WebGPU with a probe that counts uncaptured
  `GPUValidationError`s and logs the JS stack of every bind group that binds a multisampled or 1×1 depth view:
  `f06b1284^` 0 errors (the 4× copy is bound to a multisampled binding), `f06b1284` 1254 errors in 10 s; `298336af`
  (before `9b3cf00d`) already fails, so the reversed-depth commits are not the cause. The probe showed binding 13 of
  `bindGroup_object` (the water material's scene depth) built in `compileAsync` (from `compileStage`) against a 1×1
  single-sample `depth24plus` copy, then bound in `render()` to the 1280×720 4× copy. Mechanism in three r186:
  `ViewportTextureNode` keeps one copy per target; outside `render()` the target is the canvas (no render target
  bound) while `render()` binds its frame-buffer target; and a depth texture with no render target is allocated with
  `renderer.currentSamples` at that moment (0 outside `render()`, 4 inside the antialiased frame-buffer target).
  three dev fixes this in `compileAsync` itself (`_beginPreCompile` binds the target per item); r186's loop builds
  each object after a yield, so wrapping the call in our code cannot bind it. Fixed in `sceneDepthTexture`'s adapter
  (`270c37be`), which water, sky and particles all read scene depth through. Per page, WebGPU, uncaptured GPU errors
  before (main `897d3cb6`, 15 s after ready) → after (`270c37be`, 30 s after ready): scatter 872 → 0, scatter-r3f
  1840 → 0, heightfield 2013 → 0, city 16 (burst ~3.9 s) → 0, city-r3f 17 (burst ~5.5 s) → 0, sky 92 → 0, world 0 → 0,
  water 0 → 0. Every after shot shows the scene (`~/.cache/threejs-worldgen-coord/shots/fix-131/after-*.jpg`; before:
  scatter is the flat green frame). The only console lines left are Chrome's own `A valid external Instance reference
  no longer exists.` (world, water; also before the fix) and a WGSL compile warning on `fragment_Water (waves)`.
- **2026-12-13** — Forest gate. Removed the common 131 entries from `knownErrors` (`scatter|webgpu`,
  `scatter-r3f|webgpu`) and re-recorded the WebGPU half on `270c37be` (`--backend webgpu --record`, 12/12 views
  passed, 0 errors; shots `~/.cache/threejs-worldgen-coord/shots/fix-131/gate-record/` show the forest at ground and
  treetop, terrain and fog at 500 m–30 km, the planet from orbit). The numbers now measure frames that draw; mainMs,
  upload and GPU memory stay over the common 109 budgets (report-only, common 106). Load average was ~40–55 on 48
  cores during the run.

  | page / view | fps | main ms | upload KB | GPU MB | errors (old baseline) |
  |---|---:|---:|---:|---:|---:|
  | scatter / ground | 60 | 6.97 | 392.9 | 438 | 0 (1486) |
  | scatter / treetop | 60 | 5.91 | 392.9 | 454 | 0 (884) |
  | scatter / 500m | 60 | 4.3 | 387.1 | 454 | 0 (1082) |
  | scatter / 5km | 60 | 3.53 | 387.1 | 484 | 0 (1224) |
  | scatter / 30km | 60 | 2.77 | 387.1 | 484 | 0 (1180) |
  | scatter / orbit | 60 | 2.5 | 387.1 | 484 | 0 (1228) |
  | scatter-r3f / ground | 60 | 6.17 | 392.9 | 426 | 0 (1707) |
  | scatter-r3f / treetop | 60 | 5.15 | 390.8 | 450 | 0 (1264) |
  | scatter-r3f / 500m | 60 | 3.59 | 387.1 | 450 | 0 (1119) |
  | scatter-r3f / 5km | 60 | 3.14 | 389.3 | 480 | 0 (1222) |
  | scatter-r3f / 30km | 60 | 2.88 | 387.1 | 480 | 0 (1222) |
  | scatter-r3f / orbit | 60 | 2.78 | 387.1 | 480 | 0 (1600) |
- **2026-12-13** — `npm test` fixed in `e566b769`: the particles case asserted float scene depth under reversed depth
  while drawing through the default sRGB output pass, which uses the renderer's frame-buffer target (`depth24plus`);
  the copy now follows that target, so the case sets `outputColorSpace = LinearSRGBColorSpace` to draw straight to the
  canvas and keep testing float depth. Full `npm test` 949/949. Plain `npm run gate:forest` on `e566b769` (both
  backends, no `--record`): 24/24 views passed, 0 errors on WebGPU and WebGL; shots
  `~/.cache/threejs-worldgen-coord/shots/fix-131/gate-verify/` show the forest on both. Lock timeouts seen while
  waiting for the gate are filed as common 136. Done.
