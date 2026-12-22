# 103: Load every demo faster

**Status:** ready-for-agent
**Blocked by:** None (can start immediately). Item 8 overlaps common 102 (asset distribution).

Research: `.scratch/common/research/demo-load-time.md` (2026-12-10). 22 of 49 pages were measured on a production build
(`vite build` + `vite preview`, cold cache, ±30 % because the machine was busy). The other 27 were covered by code
reading only, because headless WebGPU stopped getting an adapter partway through the run.

**Finding:** the page itself loads in 0.1–0.3 s. Building the world takes 6–17 s on every `createDemoWorld` page, and
one long main-thread task (0.9–22.6 s) always ends just before the first frame. That task is most likely every shader
compiling at the first render. Slowest time to first frame: `biomes/vanilla/terrain` 66.8 s, `city/vanilla/city` 59.7 s
(about 101 MB in about 1000 requests), `mpm-snow-r3f` 32.4 s, `mpm-lava-r3f` 21.9 s, `grass/react/r3f` 20.2 s,
`heightfield-r3f` 15.6 s. R3F pages are 1.3–2.4× slower than their vanilla versions.

## Acceptance

- [ ] **Staged shader compile:** `renderer.compileAsync` after each stage of `example/shared/demo-world.ts` (sky 772 …
      grass 1155, before 1261). Today only `packages/scatter/src/impostor.ts:226` uses it.
- [ ] **Progressive first frame:** render after sky and terrain, then stream in water, trees and grass
      (`demo-world.ts:495-1261`; R3F holds frames on purpose at `demo-world-r3f.tsx:106`)
- [x] **Planet texture bake off the main thread:** 15.2 s of CPU at `example/biomes/vanilla/terrain.ts:282`, and the
      same 2048×1024 bake in `sky.ts:255` and `water.ts:585`. Bake in the terrain workers
      (`packages/biomes/src/terrain.ts:204`), low-res first, and cache it.
- [ ] **City:** stop waiting for every asset (`example/city/vanilla/city.ts:178`). Confirm and fix the duplicate
      fetches: about 970 requests for at most about 580 files (`packages/city/src/blender-assets.ts:397/415/428`).
      Compress whatever GLBs remain; see common 104, which removes most of them.
- [ ] **R3F slowdown:** profile it. Candidates are the extra post-processing pass (`r3f-shared.tsx:245`) and
      `shadows="percentage"` (`:176`). Also check for a second three.js copy (195 KB; alias in
      `example/vite.config.ts:241`).
- [x] **Cloud noise bake** (1.1 s on every page with a sky, `packages/sky/src/sky.ts:232`): move it to a worker that
      starts at load, or bake it on the GPU
- [ ] **Fixed warm-up waits** off the first-frame path: `heightfield.ts:265` (up to 3.5 s), scatter warm-up
      `demo-world.ts:1038` (900 ms)
- [x] **Bug: the production build drops the Blender assets.** `example/vite.config.ts:207` copies them into
      `example/dist`, not the build output, so `site/demo` never gets them. City also requests root-absolute
      `/assets/...` URLs that 404 under `/demo/` (`blender-assets.ts:272`), and gd-building fails outright.
- [ ] All 49 pages re-measured one at a time (harness: `~/.cache/threejs-worldgen-coord/load-time/measure.mjs` and
      `measure2.mjs`, outside the repo), before/after table added to the research doc, with `mpm-water*` run last
- [ ] No visual regressions: the photorealism captures of the affected demos match before/after

## Comments

- **2026-12-10** — Filed from the user's request to load every demo faster. `particles/react/mpm-water-r3f.html` hit the
  90 s cap, and its GPU process kept running after the browser was killed. Afterwards, headless `requestAdapter()`
  never resolved, although `nvidia-smi` and the kernel log stayed clean. Measure that page last, with a hard kill.
- **2026-12-10** — Staged compile, progressive first frame and the fixed warm-up waits are implemented on branch
  `worktree-agent-a83a6b7f2bd074114` (commit f06b128). Boxes are left unticked because nothing has been measured or
  checked in a browser yet. Headless `navigator.gpu.requestAdapter()` timed out twice (12 s and 30 s; load average
  about 90; no Chrome processes stuck in D state). A SwiftShader WebGL smoke run of heightfield showed no exceptions,
  but it stopped responding to evaluate after 7 s, so it proves nothing. No before/after numbers yet. What changed:
  `createDemoWorld` runs `renderer.compileAsync(scene, camera)` after each stage (skipped with bloom, where the pass
  target differs). It applies the real sun after terrain and then draws throttled (~15 fps) preview frames: on its own
  loop with an owned renderer, or via the new `onPreview` option, which the R3F `HoldRender` now uses. Objects from a
  stage stay hidden (`example/shared/stage-gate.ts`) until that stage is compiled. The heightfield 3.5 s stream loop
  now runs after `setAnimationLoop`. The 900 ms scatter warm-up now runs after the first frame. To do: measure
  heightfield, `grass/react/r3f` and a vanilla world page before and after once headless WebGPU works again, and
  compare captures.
- **2026-12-10** — City part (worktree branch `worktree-agent-a09c374589134962a`):
  - **No wait:** `example/city/vanilla/city.ts` no longer awaits `city.whenModularReady()`. The procedural buildings
    stand in on every lot and the WFC/Blender buildings swap in as they arrive; the HUD ends in
    `Streaming modular & Blender buildings…` until then, so `capture.mjs`/`measure.mjs` "ready" still means complete.
  - **Duplicate fetches, confirmed by reading the GLBs:** the catalog GLBs reference 2378 images (696 unique files),
    cfg 3375 (161 unique), wfc 2334 (207 unique). Shared WebP textures dedupe across GLBs only through `THREE.Cache`.
    `blender-assets.ts` and the WFC loader each saved/restored `Cache.enabled` per load, so with 6–8 concurrent loads
    one finished load switched the cache off under the others and their textures were fetched again. Fix:
    `holdThreeCache()` (refcounted) in `blender-assets.ts`, held per template load and around the whole city modular
    load in `city.ts`, so the WFC package's own save/restore now always restores `true`. Template promises are now also
    shared when a custom `loader` is passed (`:397/:428`). Test: `packages/city/test/blender-asset-loading.test.ts`.
  - **Root-absolute URLs:** `candidateBlenderAssetUrls()` tries `../../assets/` from the page first (right for every
    demo page under `/demo/` and on the built site), then `assets/`, then `/assets/` last; a new `wfc.assetBase` option
    pins the root. Used for catalog, configset and tileset. gd-building (vanilla + R3F) now uses page-relative
    `../../assets/glb/` and fails with "Building module GLBs not found … run scripts/blender/export_glb.py".
  - **Bytes (static count, not a browser measurement):** the default no longer fetches the 22 catalog building GLBs plus
    464 textures only they use: **104.7 MB** off the city load (common 104 step 0). Remaining catalog props/livestock
    use 6.2 MB GLB + ≤2.8 MB textures.
  - **Browser numbers: not measured.** One cold run of `city/vanilla/city.html` on the dev server (before state, under
    the GPU lock) never got a frame in 80 s: no `requestAnimationFrame` fired and `navigator.gpu.requestAdapter()` did not
    resolve within 8 s, while the main thread was idle (longest task 61 ms). Per the GPU rule browser work stopped there.
    Two of my earlier runs were killed by `timeout` and left their detached Chrome running (killed by hand). The
    harness copy now kills Chrome on SIGTERM. Still to do: before/after time to first frame, request count and MB with
    `measure2.mjs`, and before/after screenshots once headless WebGPU gets an adapter again.
  - Still open in the City item: compress the GLBs that remain (no gltfpack/gltf-transform installed).
- **2026-12-10** — Planet bake and cloud-noise bake moved off the main thread (worktree branch
  `worktree-agent-a6bd55ae73e107b0e`).
  - **Planet maps:** `bakePlanetMapsAsync({ createWorker })` splits the rows into 32-row bands across up to 8 terrain
    workers (`packages/biomes/src/planet-maps.ts`; `worker.ts` handles a new `planetRows` message). If a worker fails,
    the bake runs on the main thread instead.
    - The output is byte-identical to `bakePlanetMaps`. This is tested, and was checked against the code from before
      the change.
    - `example/shared/planet-bake.ts` applies a 512×256 preview first, then swaps in the 2048×1024 maps in the
      background.
    - Both sizes are cached in IndexedDB (`example/shared/bake-cache.ts`). The key is `PLANET_BAKE_VERSION`, the size
      and a hash of the world settings. A test pins the bake output to `PLANET_BAKE_VERSION`, so a change to the bake
      fails it until the version is bumped.
    - Used by terrain, sky and water. Weathering (`weathering-scene.ts:287`) and worldgen (`world-scene.ts:1072`) still
      bake on the main thread; they can switch to `bakePlanetTextures`.
  - **Cloud noise:** `ensureCloudVolumeAsync` bakes z-slabs in up to 4 module workers
    (`packages/sky/src/cloud-noise-worker.ts`).
    - In Node, or when a worker fails, it falls back to the time-sliced bake. Calls for the same volume share one bake.
    - `Sky.create` now starts the bake before `renderer.init()`.
    - Tested byte-identical with an in-process stand-in for the worker.
  - **Bake wall time**, measured in Node with `worker_threads` on 48 cores (`earthLike` seed 7):

    | Bake | Main thread (before) | Workers (after) |
    |---|---|---|
    | Planet 2048×1024 | 15 182 ms | 2 264 ms (8 workers), now off the first-frame path |
    | Planet 512×256 preview | 1 138 ms | 368 ms (8 workers), what the first frame now waits for |
    | Cloud noise 128³ | 1 098 ms | 406 ms (4 workers), overlapping `renderer.init()` |
  - `vite build` bundles both workers.
  - **Browser numbers: not measured.** Headless `requestAdapter()` timed out (12 s) under the GPU lock before any page
    loaded, so browser work stopped there. Still to do:
    - time to first frame before and after on terrain, sky and water
    - a visual check of the preview-to-full swap
- **2026-12-10** — R3F item: blocked. Headless WebGPU `requestAdapter()` hung (the GPU had reset at about 12:30), so nothing was
  profiled. Ruled out by reading the code: `Post` (none of the 5 slow R3F pages mounts it), `shadows="percentage"` (fiber
  maps it to the same PCF type as vanilla), and StrictMode (only with `?strict`). The duplicate three.js is real (the
  WebGLRenderer layer, about 195 KB, parse cost only). A global `three` → `three/webgpu` alias breaks the build with 55
  MISSING_EXPORT errors in drei, three-stdlib and gainmap-js, so it is not the fix. Hypothesis: the measuring harness's
  `toDataURL` probe forces a synchronous readback, which exposes the driver's pipeline compile time. Re-profile with the
  pipeline-counting harness in `~/.cache/threejs-worldgen-coord/r3f103/` (outside the repo).
- **2026-12-10** — Merged the three agent branches (city b9c498e, bakes 14e8cd7, first frame f06b128) and fixed what code review
  found:
  - Pages with `<Post>` rendered twice per frame while loading. `HoldRender` now skips its preview while a `<Post>`
    pipeline is mounted (`scene.userData.postPipeline`).
  - Streamed-in buildings kept full window glow in daylight, because the emission sync only ran when the sun moved. It
    now re-syncs at least once a second.
  - Terrain and sky reported ready on the 512×256 preview maps. They now wait for the full-size maps, and a full-size
    bake failure only warns. The sky scene disposes its maps when cancelled.
  - The cloud worker wasn't in the sky package build. It is now a tsup entry and the `threejs-sky/cloud-noise-worker`
    export. Consumers of `dist` pass `createWorker` as they do for biomes; otherwise it warns and bakes on the main
    thread.
- **2026-12-10** — Still open from the review:
  - `compileStage` skips bloom pages, and `compileAsync` doesn't compile shadow pipelines.
  - The 900 ms scatter warm-up still delays vanilla's ready state.
  - The planet bake starts its own worker pools rather than reusing the terrain's workers.
  - The cloud bake starts in `Sky.create`, not at page load.
  - `THREE.Cache` can still be switched off by the WFC loader's own cache toggle
    (`packages/wave-function-collapse/src/three/assets.ts:1436`).
  - The IndexedDB key depends on `PLANET_BAKE_VERSION` being bumped whenever `sampleAt` changes.
  - Nothing has been measured in a browser yet.


- **2026-12-11** — Re-measured: see `.scratch/common/research/demo-perf-baseline.md`, from common 106. Production build on a noisy machine (load average 13–67). The longest single main-thread task during load:

  | Page | Longest task |
  |---|---|
  | city / city-r3f | 20–46 s (still unresponsive more than 90 s after "ready") |
  | population | 27 s |
  | weathering-r3f | 25 s |
  | sky | 24 s |
  | props | 24 s |
  | gallery | 21 s |
  | particles-r3f | 28 s |
  | mpm-snow-r3f | 26 s |

  Load CPU profiles are in the harness (`*.load.cpuprofile`). These are the staged-compile and city items below.
