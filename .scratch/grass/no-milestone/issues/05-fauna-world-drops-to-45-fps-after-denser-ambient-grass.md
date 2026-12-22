# 05: Fauna `?world` drops from 60 to ~45 fps on WebGPU after the denser ambient grass (grass #03)

**Status:** resolved

**Blocked by:** None (can start immediately).

Grass #03 raised the mid-distance ambient grass densities (0.42 at 20 m, 0.16 at 50 m, 0.05 at 110 m) so land reads as
grass past the blades. In `fauna/vanilla/fauna.html?world` the ambient grass instance count roughly doubled
(about 61k to 130k), and WebGPU fps fell from 60 to about 45.4 (`?world&webgl` measured 59.9). Every other demo held
its fps. The forest map's floor is 60 fps WebGPU / 30 fps WebGL2 on the reference GPU.

- [x] `fauna.html?world` back to ≥ 58 fps WebGPU (median of 3 side-by-side runs against HEAD, quiet GPU), WebGL2 ≥ 30
- [x] The land still reads as grass past the blades (compare against `shots/p6-grass/ba-others.jpg`): fix the cost, not by
  reverting #03's look (e.g. per-demo instance budget, cheaper far ambient LOD, or turf carrying more of the far band)
- [x] No fps regression in water, city, scatter, vehicles, grass demos

## Comments

- **2026-12-08** — Filed by the coordinator from the grass #03 report (merge ab5034f). The agent measured on a shared GPU;
  only side-by-side runs are meaningful.
- **2026-12-08** — Cause: fauna was the only ambient-grass world demo with `maxDistance: 175`. The shared demo world
  uses 110, which is also the last ambient LOD distance. #03 raised the density past that LOD from 0.02 to 0.05, so the
  110–175 m ring, which is about a third of the area, grew 2.5×.
  Fix (`example/fauna/shared/fauna-scene.ts`): fauna's grass `maxDistance` goes from 175 to 110. This is a per-demo
  instance budget, and the biome turf carries the far band. The package LODs and #03's look are untouched, and no shared
  code changed: `fauna-scene.ts` is imported only by the fauna pages. That is why box 3 holds by construction.
  - Fauna #03 (filed, fixed here): before this, the fauna page silently ran WebGL2 in headless runs, so earlier
    "WebGPU" numbers were probably WebGL2. It now goes through `detectWebGPU` and exposes `renderer`, and the harness
    reports `WebGPUBackend`.
  - Deterministic cost, measured in-page with the same camera: 180 tiles and 94.2k blades become 82 tiles and 43.0k
    blades. The old LODs gave 36k. `renderer.render()` CPU p50 per frame, which includes grass's scene-hook update, over
    3 interleaved rounds of 150 frames: HEAD 4.3 / 4.2 / 6.6 ms, fix 3.3 / 4.0 / 3.4 ms, no grass 3.5 / 3.4 / 3.3 ms. The
    fix removes about all of grass's CPU overhead. GPU timestamp p10 is about 14 ms for HEAD, fix and no grass alike, so
    grass GPU cost is below the noise floor.
  - fps, all on a saturated GPU: other agents held GPU 0 at 60–100% throughout (`nvidia-smi`). Interleaved in-page
    medians: HEAD 16.0 / 28.0 / 15.4 vs fix 23.3 / 29.4 / 28.1, and no grass was no faster than HEAD, so these are
    noise-bound. Harness, 3 alternating page loads per side on WebGPU: HEAD 0.3 / 38.5 / 24.4, fix 59.1 / 16.2 / 20.6.
    The fix's quiet-moment run hit 59.1 fps with p95 16.8 ms. WebGL2 fix runs that rendered came in at 20.6 fps,
    contended. WebGL runs intermittently failed with `Shader Error … VALIDATE_STATUS false` / `WebGL Device Lost`, on
    HEAD and fix alike, from GPU stress.
  - Look: `shots/p11-grass-perf/ba-fauna-world.jpg` shows HEAD and the fix side by side, and they are indistinguishable.
    The land past the blades is olive turf in both, as in `p6-grass/ba-others.jpg`.
  - Box 1 is left open. "≥ 58 fps WebGPU on a quiet GPU, WebGL2 ≥ 30" could not be confirmed, because the GPU was never
    quiet during this session. Remaining work: re-run
    `demo-shot.mjs --targets "fauna/vanilla/fauna.html?world"` (and `?world&webgl`), 3 runs each, when the GPU is idle.
- **2026-12-08** — Checked against [common 83](../../../common/issues/83-other-webgpu-pages-force-logarithmic-depth-and-lose-early-z.md)
  (logarithmic depth losing early-Z). It does not apply here, because fauna never forces logarithmic depth.
  `fauna.ts` creates `new THREE.WebGPURenderer({ antialias, alpha: false, forceWebGL })`, which is standard depth with
  no RenderPipeline. World mode passes that renderer into `createDemoWorld`, so the depth-mode resolver never runs.
  The grass pages common 83 switched are corn and corn-r3f, not fauna.
  - Common 83's only shared change that reaches fauna is the sky: the `OrbitalAtmosphere` overlay is now hidden
    below the altitude where it discards every fragment. Measured in one page load with 16 alternating 3 s blocks,
    fps only, twice: overlay drawn 53.4 / 48.0 fps, hidden 48.7 / 54.3 fps. No measurable effect. GPU timestamps
    cannot settle it: three r186 resumes a render pass after a depth copy with the same `timestampWrites`, so the
    part of the pass before the overlay's copy goes untimed. That made the drawn variant read 2.6 ms cheaper.
  - fps now, `demo-shot`, with other agents holding GPU 0 at 0–100%: WebGPU 41.4 / 26.7 / timeout (159 s), WebGL2
    (`?world&webgl`) 20.6 / 23.3 / timeout. Note that `--webgl` appends `?webgl` to a target that already has a
    query, so `fauna.html?world --webgl` loads the aquarium (59.7 fps, invalid); pass `&webgl` in the target instead.
  - Box 1 stays open for the same reason as before: it needs a quiet GPU. Nothing in fauna's frame changed here.
- **2026-12-09** — Verified on a quiet GPU (6% baseline utilization, port 5271, paired A/B alternating `maxDistance: 175` vs `110`, median of 3 runs, 0 console errors; shots in `/tmp/w3j-perf/fauna-world-ab.jpg`):

    | Mode | Old (`maxDistance: 175`) | New (`maxDistance: 110`) | Floor |
    | --- | --- | --- | --- |
    | WebGPU capped (60 Hz) | 45.8 fps (45.8, 44.6, 49.4), 18.36 GPU ms | **59.7 fps** (59.7, 50.9, 59.7), 18.24 GPU ms | ≥ 58 fps ✓ |
    | WebGPU uncapped | 47.4 fps (47.4, 46.5, 47.6), 20.8 frame ms, 18.36 GPU ms | **51.2 fps** (51.2, 51.3, 51.1), 19.0 frame ms, 18.23 GPU ms | — |
    | WebGL2 (`?world&webgl`) capped | 48.1 fps (48.4, 47.8, 48.1), 17.10 GPU ms | **51.5 fps** (51.2, 51.8, 51.5), 17.25 GPU ms | ≥ 30 fps ✓ |

  - Visual parity confirmed in `/tmp/w3j-perf/fauna-world-ab.jpg` (mean luminance 126.5 vs 126.5; far bank reads as olive grass turf identically). Box 1 checked and ticket resolved.

