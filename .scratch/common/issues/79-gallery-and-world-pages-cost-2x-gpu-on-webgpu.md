# 79: Gallery and world pages cost ~2× the GPU time on WebGPU that they cost on WebGL

**Status:** resolved
**Blocked by:** None (can start immediately).

Found by the forest baseline (common 65, [`research/forest-baseline.md`](../research/forest-baseline.md) §2.2–2.3).
`worldgen/vanilla/gallery.html` and `world.html` spend about twice the GPU time per frame on WebGPU as on `?webgl`, for
the same scene. Tree instances, triangles and draws match across the backends. The createDemoWorld pages do not show
the gap.

GPU ms per frame are three's timestamp queries, summed over all render passes. The RTX 3070 was shared with other
agents, and each value is the median of 3 runs.

| view | WebGPU GPU ms | WebGL GPU ms | capped fps WebGPU / WebGL |
|---|---|---|---|
| gallery overview | 27.4 (19.4, 31.7, 27.4) | 15.1 (14.5, 15.1, 16.6) | 26 / 59.5 |
| gallery overview `?impostors` | 25.8 (37.3, 25.8, 23.0) | 12.4 (13.8, 12.4, 10.5) | 20 / 59.5 |
| world forest valley | 38.2 (37.8, 54.1, 38.2) | 15.8 (15.8, 15.3, 16.5) | 21 / 56 |
| world forest valley `?impostors` | 28.3 (28.1, 28.3, 29.1) | 15.2 (15.0, 15.2, 15.2) | 34 / 59.6 |
| control: heightfield ground `?impostors` (createDemoWorld) | 11.2 | 10.9 | 59.5 / 59.5 |
| control: planet at 1 km / 10 km (createDemoWorld) | 11.4 / 11.5 | 11.6 / 11.5 | 59.5 / 59.5 |

Trees are not the cause. The forest view with impostors draws 7.7M triangles and still pays ~13 ms more on WebGPU. The
per-tier toggle (§4 of the research doc) puts all of today's trees on those views at a few ms. The cost is in something
the gallery and world pages draw and createDemoWorld does not. Candidates to bisect: the world page's water, clouds and
atmosphere, and the gallery's post-processing or sky.

The WebGL timer runs high under load (research doc §4). The real gap is therefore at least what the table shows.

Reproduce with the baseline harness (`.scratch/common/research/forest-baseline/`):

```sh
npx vite example --port 8479 --strictPort --host 127.0.0.1
R=.scratch/common/research/forest-baseline
node $R/forest-shot.mjs --jobs $R/sheet-uncapped.json --only gallery,world-forest,heightfield-imp --runs 3 --uncapped --gputime --out /tmp/g.jsonl
node $R/forest-shot.mjs --jobs $R/sheet-uncapped.json --only gallery,world-forest,heightfield-imp --runs 3 --uncapped --gputime --webgl --out /tmp/g.jsonl
python3 $R/doc_tables.py uncapped /tmp/g.jsonl
```

- [x] Find which pass or material makes the gallery and world pages ~2× more expensive on WebGPU (per-pass GPU timestamps, or bisect by hiding scene parts)
- [x] Fix it, or record why it is inherent to the WebGPU backend
- [x] Re-measure: gallery overview and world forest valley GPU ms within ~20 % of `?webgl`, capped WebGPU at 60 fps on the 3070

## Comments

- **2026-12-08** — Filed by the forest baseline agent (common 65). The measurements ran on a loaded machine (CPU load
  average median 35–42); re-measure on a quiet one before bisecting.
- **2026-12-08** — Root cause: logarithmic depth. Both pages asked for it on WebGPU only (gallery through
  `createDemoWorld({ depthBuffer: 'logarithmic' })`, world through `logarithmicDepthBuffer: webgpu`). In three r186
  `NodeMaterial.setupDepth` then writes `frag_depth` for every material, the shadow pass included, which disables
  early-Z, so every overdrawn fragment runs its full shader. WebGL always gets standard depth and the createDemoWorld
  pages default to reversed depth, which is why neither showed the gap. Fix: the gallery drops the override (`'auto'`
  resolves to reversed depth on WebGPU, since the gallery has no bloom) and the world page uses
  `reversedDepthBuffer: webgpu`.

  Paired GPU-timestamp A/B in one session: headless Chrome at 1280×720, `?clean&forestdebug`, RTX 3070 shared with other
  agents, load average 16–28, 40-frame windows after a 5–6 s settle, median of 3 page loads (WebGL median of 4):

  | view | logarithmic depth | reversed depth (fix) | `?webgl` |
  |---|---|---|---|
  | gallery overview | 38.4 GPU ms (44.8, 34.4, 38.4), 50 ms/frame (20 fps) | 12.3 GPU ms (12.3, 12.8, 9.1), 16.7 ms/frame (60 fps) | 31.1 GPU ms (14.5, 38.6, 35.5, 26.6), 16.7–50 ms/frame |
  | world forest valley | 32.2 GPU ms (31.9, 32.2, 63.9), 33.3 ms/frame (30 fps) | 20.1 GPU ms (28.3, 19.3, 20.1), 16.7 ms/frame (60 fps) | 18.4 GPU ms (19.6, 16.7, 17.2, 20.5), 16.7 ms/frame |

  Reversed depth was capped at 60 fps in all six runs. The world forest view is within 9 % of WebGL, and the gallery
  is now cheaper than WebGL (the WebGL gallery runs were noisy). The depth A/B accounts for the whole gap, so the
  scene-part bisect stopped there. Don't use a runtime `renderer.shadowMap.enabled` toggle as a bisect variant: the
  pipeline rebuild reads as ~0 GPU ms. Harness: a CDP script that sets `backend.trackTimestamp`, sums
  `resolveTimestampsAsync('render')` per frame, and alternates the two variants in separate page loads.
  Visual check with reversed depth (demo-shot, no console errors): the gallery overview (shadows, terrain, far
  hills), world coastal (shoreline and water edge), forest and orbit (planet limb, atmosphere, clouds) all render as
  before. demo-shot fps: gallery 60, orbit 59.9.
  Other pages that still force logarithmic depth on WebGPU: [common 83](83-other-webgpu-pages-force-logarithmic-depth-and-lose-early-z.md).
