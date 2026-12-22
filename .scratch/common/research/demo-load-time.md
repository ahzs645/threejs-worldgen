# Demo load time: measurements and ranked improvements

Research only; no source was changed. Date: 2026-12-10.

**Measured** means the number comes from a run described below. **Inferred** means it comes from reading code, or from a
measured number on another page, and has not been timed for this case.

## How it was measured

- **Build.** Production build of `example/` with the same command `build:site` uses, written to a scratch dir:
  `vite build example --base ./`. It built in under a second (Vite 8 / rolldown). It was served with `vite preview` under
  `/demo/`. The Blender assets were copied in by hand (see improvement 9 for why that was needed).
- **Browser.** One headless Chromium at a time (Playwright chromium-1248, WebGPU on NVIDIA through ANGLE/Vulkan, the
  same flags as `scripts/photorealism/capture.mjs`). Each page got a fresh profile (cold cache), a 1280×800 viewport and
  a 90 s cap.
- **Metrics.**
  - **DCL**: DOMContentLoaded.
  - **Requests / bytes**: transferred bytes, from CDP `Network`.
  - **First frame**: the first rAF in which the largest canvas, read back with `toDataURL` and downscaled, has any
    pixel above black.
  - **Ready**: a lit canvas, no `data-demo-loading` on `<body>`, and no HUD text ending in `…`. This is the same ready
    test `capture.mjs` uses, and it stands in for "fully generated".
  - **Long tasks**: from a `PerformanceObserver('longtask')` installed before navigation.
- **CPU costs without a GPU.** Timed in Node 24 with `--conditions=worldgen-source` (the same functions the pages call).
- **Harness.** The scripts are kept in `~/.cache/threejs-worldgen-coord/load-time/` (outside the repo). That folder
  holds `measure.mjs`, `measure2.mjs` (adds a loader-stage timeline, a CPU profile and a repeated-URL histogram),
  `static.mjs`, `chunkmods.mjs` and the raw `run1.jsonl`.
- **Caveats.**
  - The machine was loaded by other processes (load average 14–38) while this ran.
  - `heightfield.html` measured 17.1 s and then 12.0 s to first frame on two runs, so read every number as ±30 %.
  - Everything was served from localhost, so transfer time is about zero. The byte counts matter on real networks.
- **Coverage stopped at 22 of 49 pages.**
  - `particles/react/mpm-water-r3f.html` hit the 90 s cap.
  - Its GPU process kept running after the browser was SIGKILLed. Killing it by PID is what recovered the machine.
  - The desktop apps' GPU processes restarted at the same moment (`--gpu-recent-crash-count=1`), which looks like a GPU
    reset.
  - After that, headless Chrome's `navigator.gpu.requestAdapter()` never resolved, while `vulkaninfo` still listed both
    GPUs.
  - The remaining 27 pages were not measured; they are covered by static analysis only. Re-run
    `measure.mjs … $(tail -n +23 pages.txt)` after a reboot. Leave out `mpm-water*`, or run it last on its own.

## Per-demo table

Columns:

- **Static JS**: minified KB / gzip KB of the entry plus its modulepreloads, taken from the build output.
- **Req / bytes**: measured, cold cache.
- **First frame** and **Ready**: measured, seconds from navigation.
- **Long tasks**: count / total seconds / longest single task in seconds.
- **Top cost**: measured where a number is given; the cause is inferred unless the text says otherwise.

| Demo | Static JS | Req / bytes | First frame | Ready | Long tasks | Top cost |
|---|---|---|---|---|---|---|
| biomes/vanilla/terrain | 1691 / 510 | 30 / 520 KB | **66.8** | 67.6 | 180 / 51.6 / **22.6** | Planet map bake at 2048×1024 on the main thread: 15.2 s of CPU (measured in Node), time-sliced. Then a 22.6 s first-render task (pipeline compile). |
| character/react/character-r3f | 2833 / 856 | 25 / 866 KB | 11.8 | 12.4 | 9 / 7.4 / 5.7 | First-render task 5.7 s; the vanilla twin's is 0.9 s |
| character/vanilla/character | 1899 / 586 | 26 / 597 KB | 6.3 | 7.0 | 7 / 2.4 / 0.9 | createDemoWorld chain |
| city/react/city-r3f | 3371 / 1034 | **1031 / 102 MB** | 16.9 | **56.2** | 43 / 44.9 / 20.2 | Blender catalog GLBs plus WFC tilesets (~1000 fetches); a 20 s task |
| city/react/gd-building-r3f | 2830 / 856 | 31 / 865 KB | 1.7 | timeout | — | Fails: `/assets/glb/manifest.json` 404 (asset not built here, root-absolute URL) |
| city/vanilla/city | 2436 / 764 | **1015 / 101 MB** | **59.7** | 60.4 | 30 / 49.9 / **37.2** | `await city.whenModularReady()` holds the first frame until every GLB is loaded and solved |
| city/vanilla/gd-building | 1207 / 338 | 14 / 345 KB | timeout | timeout | — | Same 404 as gd-building-r3f |
| crowd/react/crowd-r3f | 2867 / 869 | 26 / 878 KB | 14.6 | 15.3 | 15 / 9.8 / 6.4 | First-render task 6.4 s; vanilla's is 1.7 s |
| crowd/vanilla/crowd | 1933 / 599 | 26 / 609 KB | 6.6 | 7.3 | 8 / 3.8 / 1.7 | createDemoWorld chain |
| demos.html | 7 / 3 | 71 / 59 KB | n/a | n/a | 0 | Link index with no canvas; it fetches `index.html` plus every demo page to build its list |
| fauna/react/fauna-r3f | 2883 / 874 | 29 / 884 KB | 1.6 | 3.1 | 7 / 2.0 / 0.6 | No world by default, so this is the baseline: renderer plus JS is about 2 s |
| fauna/vanilla/fauna | 1951 / 605 | 28 / 617 KB | 2.0 | 2.5 | 2 / 1.5 / 1.4 | Baseline |
| grass/react/corn-r3f | 2778 / 841 | 29 / 851 KB | 10.4 | 10.8 | 9 / 8.0 / 5.9 | First-render task 5.9 s |
| grass/react/r3f | 2776 / 840 | 37 / 850 KB | 14.6 | 20.2 | 21 / 13.7 / 4.7 | World chain plus grass field; 5.6 s from first frame to ready |
| grass/vanilla/corn | 1844 / 571 | 26 / 581 KB | 6.4 | 6.9 | 11 / 4.0 / 1.8 | createDemoWorld chain |
| grass/vanilla/index (also `index.html`, a redirect) | 1799 / 552 | 25 / 561 KB | 11.2 | 11.8 | 17 / 6.9 / 2.7 | World chain plus grass |
| heightfield/react/heightfield-r3f | 2756 / 832 | 23 / 840 KB | 15.6 | 16.8 | 20 / 10.5 / 6.2 | First-render task 6.2 s |
| heightfield/vanilla/heightfield | 1822 / 562 | 27 / 572 KB | 12.0 (17.1 on run 1) | 12.6 | 21 / 5.7 / 2.0 | World chain plus a 3.5 s terrain-stream wait loop |
| particles/react/mpm-lava-r3f | 2884 / 880 | 41 / 892 KB | 3.5 | 21.9 | 23 / 17.6 / 10.4 | MPM warm-up; a 10.4 s task |
| particles/react/mpm-r3f | 2876 / 877 | 34 / 888 KB | 15.7 | 18.2 | 17 / 11.9 / 7.9 | 7.9 s task |
| particles/react/mpm-snow-r3f | 2894 / 884 | 43 / 895 KB | 10.3 | **32.4** | 30 / 28.3 / 9.8 | MPM snow warm-up; 22 s from first frame to ready |
| particles/react/mpm-water-r3f | 2893 / 883 | — | **timeout, GPU hang** | — | — | Kept the GPU busy after the browser was killed (see "How it was measured") |
| particles/react/particles-r3f | 2877 / 877 | not measured | | | | Inferred: createDemoWorld chain |
| particles/vanilla/{mpm, mpm-lava, mpm-snow, mpm-water, particles} | 1842–1906 / 569–594 | not measured | | | | Inferred: like the R3F twins, minus the R3F penalty |
| population.html, population-r3f.html | — | — | | | | Redirects to the city demos |
| props/{vanilla,react} | 1920 / 596, 2855 / 866 | not measured | | | | Inferred: createDemoWorld chain |
| ragdoll/{vanilla,react} | 1873 / 577, 2807 / 847 | not measured | | | | Inferred: createDemoWorld chain |
| scatter/vanilla/scatter | 1807 / 555 | not measured | | | | Inferred: createDemoWorld chain |
| sky/vanilla/sky | 1821 / 561 | not measured | | | | Inferred: 2048×1024 planet bake (`example/sky/vanilla/sky.ts:255`), about 15 s of CPU like terrain |
| vehicles/{vanilla,react} | 1983 / 619, 2872 / 871 | not measured | | | | Inferred: createDemoWorld chain |
| viewer.html | 888 / 283 (7.6 MB including lazy chunks) | not measured | | | | Sandpack and CodeMirror are lazy; fine |
| water/vanilla/water | 1608 / 486 | not measured | | | | Inferred: 2048×1024 planet bake (`water.ts:585`) |
| wave-function-collapse/{wfc, grammar, volume-editor} and their R3F twins | 1943–2012 / 599–619 (R3F 2983 / 902) | not measured | | | | Inferred: the vanilla `wfc.ts:109` solve runs on the main thread; R3F uses the volume worker (`use-wfc.ts:78`) |
| weathering/vanilla/weathering | 2141 / 667 | not measured | | | | Inferred: planet bake (`weathering.ts:218`) plus h3 |
| worldgen/vanilla/gallery | 1913 / 591 | not measured | | | | Inferred: createDemoWorld chain |
| world.html | 2146 / 668 | not measured | | | | Inferred: planet bake (`world.ts:1100`) |

### Patterns across the measured pages

- **The page is not the bottleneck; generation is.**
  - DCL is 0.1–0.3 s on every page. The pages without a world (fauna) reach first frame in 1.6–2.0 s.
  - Every page that goes through `createDemoWorld` takes 6–17 s to first frame.
  - The two outliers are 60–67 s: city and the biomes planet.
- **The first frame waits on one long task that compiles every shader.**
  - On every world demo, the longest long task ends within about 1.2 s of the first lit frame.
  - It lasts 0.9 s (character), 2.0 s (heightfield), 5.7–6.4 s (R3F twins) and 22.6 s (terrain).
  - That task is the first `render()`. Three's node-material build and WGSL generation run synchronously there, along
    with the WebGPU pipeline creation. This is measured from the timing; the cause is inferred from code
    (`createShaderWarmupDismiss`, `example/shared/loading.ts:640`, exists because of it).
- **R3F, the primary variant, is 1.3–2.4× slower than its vanilla twin.** This is measured.

  | Demo | R3F first frame | Vanilla first frame |
  |---|---|---|
  | character | 11.8 s | 6.3 s |
  | crowd | 14.6 s | 6.6 s |
  | corn | 10.4 s | 6.4 s |
  | heightfield | 15.6 s | 12.0 s |
  | grass | 14.6 s (ready 20.2 s) | 11.2 s |

  Most of the gap is the first-render task (about 6 s against 1–2 s). The cause is not profiled; see improvement 5.

## Ranked improvements

The gain and effort columns are estimates. "World demos" means the 38 pages that call `createDemoWorld`, plus
terrain, water, weathering and world, which build similar stacks by hand.

### 1. Compile pipelines before the first frame, stage by stage — high gain, effort M

- **Where:**
  - `example/shared/demo-world.ts:1261` (`worldTask?.done`)
  - `example/shared/loading.ts:640` (`createShaderWarmupDismiss`)
  - The vanilla page loops, for example `example/heightfield/vanilla/heightfield.ts:279`
  - `compileAsync` is used only in `packages/scatter/src/impostor.ts:226`.
- **What:** after each stage in `createDemoWorld` adds its objects (sky at `:772`, terrain `:891`, ocean `:919`, rivers
  `:938`, scatter `:1017`, grass `:1155`), call `await renderer.compileAsync(object, camera, scene)`. Pipeline creation
  for one stage then overlaps the CPU work of the next, and the first `render()` finds every pipeline ready.
  - `compileAsync` (three r186 `Renderer`) builds pipelines through `createRenderPipelineAsync`.
  - The node build still runs on the main thread, but in smaller pieces, and the driver compiles in parallel.
- **Gain (inferred from the measured task):** most of the 0.9–6.4 s first-render task on world demos, and up to about
  20 s of terrain's 22.6 s.
- **Also:** cut the number of distinct pipelines, for example by sharing node materials across tree species and LOD
  variants. A profile pass on one page would show the pipeline count.
- **Benefits:** all world demos.

### 2. Render progressively instead of building the whole world first — high gain, effort M

- **Where:**
  - `example/shared/demo-world.ts:495–1261`: `createDemoWorld` resolves only after sky, terrain, water, trees, scatter,
    grass, props and vehicles are all built.
  - Vanilla pages `await` it before they call `setAnimationLoop`.
  - R3F hides frames on purpose with `HoldRender` (`example/shared/demo-world-r3f.tsx:106`).
- **What:** start the loop once the sky and the first terrain tiles are ready. Add water, trees, scatter and grass as
  they finish, with a short fade-in, since a half-built world is what `HoldRender` exists to hide. The loader can shrink
  to a corner progress pill.
- **Evidence it works:** city-r3f, which does not wait on `whenModularReady`, shows its first frame at 16.9 s against
  59.7 s for vanilla city. This is measured.
- **Gain (inferred):** first frame moves several seconds earlier on every world demo. Time to "fully generated" does
  not change.
- **Benefits:** all world demos, and especially R3F.

### 3. Take the planet-map bake off the main thread, bake coarse first, cache it — about 11–14 s on terrain, effort M

- **Where:**
  - `example/biomes/vanilla/terrain.ts:282`, awaited at `:317` before the first frame
  - `packages/biomes/src/planet-maps.ts:400`
  - The same 2048×1024 bake runs in `example/sky/vanilla/sky.ts:255` and `example/water/vanilla/water.ts:585`.
  - Size not checked: `example/weathering/vanilla/weathering.ts:218` and `example/worldgen/vanilla/world.ts:1100`.
- **Measured:** 15.2 s of CPU in Node for 2048×1024. It runs on the main thread in 12 ms slices, so the setTimeout
  yields add more on top.
- **What:**
  - Split the rows across the terrain worker pool, which already exists (up to 4 workers,
    `packages/biomes/src/terrain.ts:204`).
  - Bake 512×256 first (about 1 s), show the globe, then refine.
  - Cache the bytes in IndexedDB, keyed by `(package version, seed, size)`.
- **Gain:** about 11 s from workers alone on terrain (measured CPU ÷ 4); repeat visits drop to about 0.
- **Benefits:** terrain, sky, water, weathering, world.

### 4. City: stop waiting for about 100 MB of Blender assets before the first frame — about 40 s on city, effort M/L

- **Where:**
  - `example/city/vanilla/city.ts:178` (`await city.whenModularReady()`)
  - `packages/city/src/city.ts:779–818` (the Blender catalog and WFC bundles loaded through `Promise.all`)
  - `packages/city/src/blender-assets.ts:384–431`
- **Measured:** city.html makes 1015 requests and moves 101 MB before its first frame. The largest files:
  - `city-library.glb`: 11.4 MB, 266k vertices, 75 embedded WebP images
  - `city-apartments.glb`: 9.9 MB
  - `city-brownstone.glb`: 6.2 MB
- **What:**
  - Render the procedural batches, which are already mounted right away (`city.ts:779`), and swap the Blender and WFC
    buildings in when they arrive. city-r3f already behaves this way (first frame 16.9 s).
  - Compress the GLBs: meshopt or Draco for geometry, KTX2 for textures, plus a far LOD.
  - Load only the IDs in `neededIds` (this already happens) and fetch them in priority order, nearest first.
- **Inferred, needs checking:** about 970 fetches against at most about 580 asset files on disk (44 catalog meshes
  plus 535 files under `wfc/` and `cfg/`) suggests duplicate fetches.
  - Suspects: passing `options.loader` skips `templateCache` (`blender-assets.ts:397`, `:428`), and `Cache.enabled` is
    toggled around each load (`:415`).
  - `measure2.mjs` records `urlRepeats` to confirm.
- **Gain:** first frame about 60 s → about 17 s (the city-r3f number). Bytes down 3–10× with compression (inferred).
- **Benefits:** city, city-r3f, population redirects.

### 5. Find and remove the R3F penalty — 3–8 s per R3F page, effort M (start with a profile)

- **Measured:** R3F twins are 3.5–8 s slower to first frame, and their first-render task is about 6 s against 1–2 s.
- **Not yet profiled. Candidates:**
  - `Post` in `example/shared/r3f-shared.tsx:245` creates a second `RenderPipeline`, so there is a second set of scene
    pipelines (MRT pass).
  - `shadows="percentage"` in R3F's `Canvas` (`r3f-shared.tsx:176`) against `PCFShadowMap` in vanilla gives different shadow pipelines.
  - Package components mount and build at the same time as `createDemoWorld` (`demo-world-r3f.tsx:236`).
- **Bundle bloat, measured from the build:**
  - R3F pages ship `three/build/three.module.js` (195 KB minified, the WebGLRenderer) inside the `r3f-shared` chunk,
    because `@react-three/fiber` imports `three`. Aliasing `three` → `three/webgpu` in `example/vite.config.ts:241` would
    drop it; whether fiber works with the alias needs checking.
  - leva (61 KB plus about 40 KB of dependencies) is a static import (`r3f-shared.tsx:10`).
- **Benefits:** the 17 R3F pages (the primary variant).

### 6. Cloud-noise volume: bake off the critical path — about 1.1 s per sky page, effort S

- **Where:** `packages/sky/src/sky.ts:232` (`ensureCloudVolumeAsync`), `packages/sky/src/cloud-noise.ts:248`.
- **Measured:** 1.12 s of CPU in Node for the 128³ RGBA volume (8 MB), on every page that loads, serially after
  `renderer.init()`.
- **What:** start the bake in a worker at module load, in parallel with `renderer.init()` and `new World()`. A TSL
  compute pass is another option and would take milliseconds on the GPU. Cache the bytes in IndexedDB by `(seed, size)`.
- **Benefits:** every page with a sky (all world demos).

### 7. Fixed warm-up budgets before the first frame — 1–4 s, effort S

- **Where:**
  - `example/heightfield/vanilla/heightfield.ts:265` waits up to 3.5 s for terrain tiles.
  - `Scatter.createAsync` gets `warmupMs: 900` (`example/shared/demo-world.ts:1038`).
  - `warmTerrainAsync`, `warmGrassAsync` and `warmRiversAsync` add more in city.ts (`:186–188`, 850 ms in total) and
    terrain.ts (`:1202–1207`).
- **What:** keep warm-ups for the tiles near the camera, and let the rest stream after the first frame. These budgets
  exist to hide pop-in, so this trade-off works together with improvement 2.
- **Benefits:** heightfield, city, terrain and every world demo (the 900 ms scatter warm-up).

### 8. MPM pages: GPU hang and long warm-up — reliability plus 10–22 s, effort M

- **Measured:**
  - mpm-water-r3f hung the GPU (timeout, then the orphaned GPU process).
  - mpm-snow-r3f takes 22 s from first frame to ready; mpm-lava-r3f takes 18 s.
- **What:**
  - Bound each compute dispatch and the steps per frame during warm-up.
  - Start the simulation after the first frame rather than warming it behind the loader, or warm it at a coarse grid.
  - Check mpm-water for an unbounded or oversized dispatch before measuring it again.
- **Benefits:** the 10 particles pages.

### 9. Production build loses the Blender assets; root-absolute URLs 404 under `/demo/` — correctness plus latency, effort S

- **The build bug, measured:** `example/vite.config.ts:207` copies `scripts/blender/assets/{cfg,wfc,catalog,glb}` to
  `example/dist/assets/` rather than to the build's `outDir`. `build:site` writes to `site/demo`, so the deployed site
  never gets them. Running the build also leaves a stray 135 MB `example/dist`, which is gitignored and was deleted
  after this run.
- **The 404 probes, measured:**
  - `candidateBlenderCatalogUrls` tries `/assets/catalog/catalog.json` first (`packages/city/src/blender-assets.ts:272`).
    The WFC and configset loaders do the same.
  - That is three serial 404s on each city load before the base-relative URL is tried.
  - gd-building only knows `/assets/glb/manifest.json`, so it fails outright here.
- **What:** copy to `outDir`. Try the base-relative URL first (`import.meta.env.BASE_URL`). Show a clear "assets not
  built" state for gd-building.

### 10. JS weight: lazy-load what a page omits — 0.1–0.5 s on slow links and CPUs, effort S/M

- **Measured from the build:**
  - Static JS per page is 1.2–3.4 MB minified, which is 338–1034 KB gzipped.
  - Shared by every page: `three.tsl` at 1067 KB / 289 KB gz. That is unavoidable and caches across demos.
  - `demo-world` (262 KB / 92 KB gz) pulls the props catalog (41 KB) and the vehicles models and simulation (about
    100 KB) into all 40 pages that import it, even when they pass `omit: ['props', 'vehicles']`.
  - R3F adds `react-dom` (213 KB), fiber, leva and the duplicate three build (see improvement 5).
  - h3-js (202 KB / 61 KB gz) loads only on city, terrain and weathering. That is fine.
- **What:** `await import('threejs-vehicles')` and `await import('threejs-props')` inside `createDemoWorld`, only when
  enabled. The same for leva when `?clean`.
- **Benefits:** all pages; small.

### 11. Repeat visits redo everything: add a persistent cache — large on second visit, effort M

- **Where:** nothing in `packages/*/src` or `example/` uses IndexedDB or the Cache API. This is measured by grep.
- **Deterministic and seed-keyed, so safe to cache:**
  - Cloud volume (8 MB)
  - Planet maps (2048×1024)
  - Tree and rock geometry (0.2 s for 12 species, small)
  - City plans and WFC solves
  - Terrain tiles
- **What:** a tiny `cachedBake(key, version, fn)` helper in `example/shared/` built on IndexedDB. Fold the package
  version into the key so stale caches miss.
- **Gain (inferred):** most of improvements 3 and 6 on a second visit, plus whatever world, city and WFC steps the
  cache covers.

## Workers present but not used on the critical path

These are from reading the code; none of them was timed.

- **Terrain:** `threejs-biomes/worker` is used for tile builds. Its pool could also take the planet-map bake
  (improvement 3) and the scatter and grass density sampling.
  - Measured: `world.sample` costs about 6 µs per call in Node, and the scatter and grass density callbacks run it on
    the main thread inside their warm-ups.
- **WFC:** `volume-worker.ts` is used by the R3F WFC hooks (`packages/wave-function-collapse/src/react/use-wfc.ts:78`).
  The vanilla `wfc.ts:109` solves on the main thread (`WFCModel.createWithFallback`), and so does the city's WFC
  planning (`planCityWfcBuildingsAsync`, time-sliced).
- **Trees:** tree geometry (`packages/trees/src/layers.ts:153`) is generated on the main thread. It is cheap, 0.2 s
  measured, so it is not worth moving.

## Suggested next measurement, after a reboot

1. Run `measure.mjs` on the 27 pages that were not measured, one browser at a time, leaving `mpm-water*` until last.
2. Run `measure2.mjs` (CPU profile, stage timeline, repeated URLs) on terrain, city, heightfield vanilla and R3F, and
   mpm-snow-r3f. That would confirm the causes of improvements 1, 4 and 5 before anyone implements them.
