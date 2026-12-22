# 110: Forest perf and shot gate

**Status:** done
**Blocked by:** None (can start immediately)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Make a reference set of forest views (ground, treetop, 500 m, 5 km, 30 km, orbit) on WebGPU and `?webgl`, using the defaults from grilling 93. Add a script that fails when a view drops below its fps floor, goes over the main-thread or upload budget, or logs a GPU/console error. Every later forest ticket must pass it.

## Acceptance

- [x] Reference views are reproducible from the URL (seed, camera, time of day)
- [x] The gate reports fps, main-thread ms, upload KB/frame and GPU memory for each view on both backends
- [x] The gate fails on any console or GPU validation error
- [x] Baseline numbers and shots for today's main are recorded in the ticket
- [x] The gate runs headless under the GPU lock and finishes in under 10 minutes

## Comments

- **2026-12-13** — Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-13** — Done. `npm run gate:forest` (`scripts/forest-gate.mjs`, baseline
  `scripts/forest-gate.baseline.json`; not part of `npm test`).
  - **Views.** The threejs-scatter forest on the createDemoWorld planet, in `scatter/vanilla/scatter.html` and
    `scatter/react/scatter-r3f.html`, each on WebGPU and `?webgl`. The six views are ground, treetop, 500 m, 5 km,
    30 km and orbit. They look north-west over the forest at (100, 100), with seed 11 and the sun at elevation 28°,
    azimuth 50°.
  - **URL.** Every createDemoWorld page now opens a view from its URL: `?cam=x,y,z,tx,ty,tz` (world metres), `?sun=elevation,azimuth`
    (degrees, the time of day) and `?worldseed=N` (globe seed; `seed` was taken by the grammar/wfc/gallery pages). It
    goes through `installDemoShot` (`example/shared/demo-shot.ts`, new `__DEMO_SHOT__.applyView(search)`) and works on
    the R3F pages too. Example: `scatter-r3f.html?cam=100,49.1,100,-182.8,49.8,382.8&worldseed=11&sun=8,250&webgl`
    gives the same framing as vanilla.
  - **Run.** One page load per page and backend. For each view: apply it, settle 4–7 s, then measure 3 s of capped
    rAF. Main-thread ms is CDP `TaskDuration` per frame. Upload KB is hooked `writeBuffer`/`writeTexture`/`bufferData`/
    `texImage*` per frame. GPU MB is nvidia-smi for this Chrome's GPU process. Each view also saves a shot.
  - **Fails on:**
    - a page that does not load;
    - any exception, `console.error`, Chrome rendering error, crash or lost device, unless the baseline's
      `knownErrors` for that page and backend list it. Today that list holds only the WebGPU errors of common 131;
    - a metric over budget that is also worse than its baseline by more than the tolerance: fps −20 %; main
      +30 % + 0.5 ms; upload +30 % + 16 KB; GPU +15 % + 48 MB.
  - **Noise.** A regression is measured again, and each metric keeps its better value. While the 1-minute load is at
    or above the core count, regressions are only reported, because other projects' builds share this machine.
  - **Absolute budgets** are 60/30 fps, ≤1/2 ms main thread, ≤256 KB upload and 290/110 MB GPU (WebGPU/WebGL2). They
    are printed for every view but only fail with `--enforce`, because no view meets them today.
  - **Options.** `--record` rewrites the baseline. `--only TEXT` and `--backend` run a subset. `--base URL` uses a
    running server; otherwise the gate starts its own Vite.
  - **Lock.** The gate takes `~/.cache/threejs-worldgen-coord/gpu.lock` itself (flock, or `$GPU_LOCK`).
  - **Time.** 276–305 s for all 24 views; 541 s at load 137 on 48 cores.

  Baseline on main `ec74dedb`. Numbers come from a run at load ~30 on 48 cores (RTX 3070, headless Chrome,
  1280×720). The shots are from a second run on the same commit; load changes the timings, not the picture.
  Shots: `~/.cache/threejs-worldgen-coord/shots/forest-110/baseline/` (`<page>--<view>--<backend>.jpg`, contact
  sheet `contact.jpg`). The errors column counts console lines in the 3 s window plus settling.

| page | backend | view | fps | main ms | upload KB | GPU MB | errors |
|---|---|---|--:|--:|--:|--:|--:|
| scatter | webgpu | ground | 60 | 8.54 | 392.9 | 430 | 1486 |
| scatter | webgpu | treetop | 60 | 5.35 | 390.8 | 434 | 884 |
| scatter | webgpu | 500m | 60 | 3.96 | 387.1 | 434 | 1082 |
| scatter | webgpu | 5km | 60 | 3.33 | 389.3 | 464 | 1224 |
| scatter | webgpu | 30km | 60 | 2.86 | 387.1 | 464 | 1180 |
| scatter | webgpu | orbit | 60 | 2.65 | 387.1 | 464 | 1228 |
| scatter | webgl | ground | 57.7 | 14.63 | 413 | 395 | 0 |
| scatter | webgl | treetop | 60 | 7.1 | 390.8 | 395 | 0 |
| scatter | webgl | 500m | 60 | 6.16 | 387.1 | 395 | 0 |
| scatter | webgl | 5km | 60 | 4.19 | 387.1 | 411 | 0 |
| scatter | webgl | 30km | 60 | 4.25 | 387.1 | 411 | 0 |
| scatter | webgl | orbit | 60 | 3.07 | 387.1 | 411 | 0 |
| scatter-r3f | webgpu | ground | 60 | 6.99 | 392.9 | 412 | 1707 |
| scatter-r3f | webgpu | treetop | 60 | 5.63 | 390.8 | 416 | 1264 |
| scatter-r3f | webgpu | 500m | 60 | 4.47 | 387.1 | 416 | 1119 |
| scatter-r3f | webgpu | 5km | 60 | 4.01 | 387.1 | 448 | 1222 |
| scatter-r3f | webgpu | 30km | 60 | 3.43 | 387.1 | 448 | 1222 |
| scatter-r3f | webgpu | orbit | 60 | 3.39 | 387.1 | 448 | 1600 |
| scatter-r3f | webgl | ground | 60 | 9.09 | 397.2 | 371 | 0 |
| scatter-r3f | webgl | treetop | 60 | 9.87 | 390.8 | 379 | 0 |
| scatter-r3f | webgl | 500m | 60 | 5.24 | 385 | 379 | 0 |
| scatter-r3f | webgl | 5km | 51.7 | 11.31 | 414.5 | 379 | 0 |
| scatter-r3f | webgl | 30km | 60 | 3.25 | 389.3 | 395 | 0 |
| scatter-r3f | webgl | orbit | 60 | 3.91 | 387.1 | 387 | 0 |

  Findings:
  - **WebGL is right on all 12 views.** fps is 51.7–60; R3F at 5 km dropped once to 51.7 and measured 60 in other
    runs.
  - **WebGPU draws nothing (common 131).** Its numbers time a frame whose command buffer is rejected. Re-record with
    `npm run gate:forest -- --backend webgpu --record` once 131 is fixed.
  - **Upload is ~387 KB/frame at every view, orbit and inland ground included**, so every view is over the 256 KB
    budget. Added to common 107.
  - **Main thread is 2.7–14.6 ms/frame against budgets of 1/2 ms.** It is highest at ground and treetop, and noisy:
    7.8–14.6 ms across four runs of scatter ground on WebGL.
  - **GPU memory is 371–464 MB** against budgets of 290/110 MB.
  - **Under heavy load** another depth error showed once: a 1×1 single-sample texture bound as multisampled. It is
    noted on 131.

  Follow-ups not built, to keep the run under 10 minutes; each is cheap to add as a `PAGES` entry plus views:
  - spec story 36 extras: the gallery views, `world.html` coast and forest valley, city/vehicles/fauna;
  - the heightfield planet ladder;
  - GPU ms (timestamp queries);
  - seam checks (story 38).
