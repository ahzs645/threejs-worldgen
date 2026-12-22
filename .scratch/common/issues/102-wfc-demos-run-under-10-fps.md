# 102: Wave-function-collapse demos run under 10 fps

**Status:** in-progress (fixes in; needs a check on a real, quiet GPU)
**Blocked by:** None (can start immediately).

User report: all six WFC pages (`wave-function-collapse/vanilla/{wfc,volume-editor,grammar}.html`,
`react/{wfc,volume-editor,grammar}-r3f.html`) run under 10 fps while showing about one building. A grammar HUD read
"placements 109 · draw calls 42 · instances 1115", so the building itself is cheap. The cost is in the world around it.

- [x] Find which world layers and per-frame work cost the most on the WFC pages
- [x] Move vanilla `wfc` and `volume-editor` off logarithmic depth (missed by [common 83](83-other-webgpu-pages-force-logarithmic-depth-and-lose-early-z.md))
- [x] Drop the per-frame CPU FFT ocean on WFC pages, where the sea is only visible at the horizon
- [ ] Confirm fps on the user's machine (or a quiet RTX 3070) for all six pages
- [ ] Decide on the follow-ups below (water package, scatter culling, terrain `bounds`)

## Comments

- **2026-12-10** — Investigated and fixed.

  **What each page draws** (WebGPU, 1280×720, `renderer.info` + scene walk, vanilla `wfc.html`): 303 draw calls,
  ~1.10M triangles. WorldTerrain 344 meshes / 793k tris, Scatter 14 meshes / 155k tris (steppe shrubs, junipers and
  pinyons, no impostors, pools are never frustum-culled), WFC building 54 meshes / 136k tris (all shadow casters),
  Rivers 69 meshes / 90k, Ocean 1 mesh / 84k, props 11k, sky 7k, grass and the airplane negligible. Shadow map 2048,
  range 38–45 m. `volume-editor` is similar (214 calls, 1.12M tris), `grammar` 280 calls / 1.0M tris.
  `crowd.html` draws about the same world (204 calls, 1.63M tris with the crowd) plus the same ocean and rivers, so the
  WFC pages don't add much geometry. The package's per-frame hooks (`WFCModel.update`, `VolumeBuildingModel.update`,
  `GraphGrammarModel.update`) are no-ops; nothing re-solves or rebuilds instances per frame.

  **Root causes, ranked:**
  1. **Logarithmic depth on vanilla `wfc` and `volume-editor`.** Both passed `bloom: true`, and with water on,
     `resolveDepthBufferMode` then picks logarithmic depth on WebGPU (frag_depth on every material, no early-Z; see
     common 79/83). Common 83's list missed these two pages. `grammar.html` (bloom off) and the three R3F pages
     (`mount()` defaults to reversed depth) were already on reversed depth.
  2. **The ocean's CPU FFT runs every frame on every WFC page.** `threejs-water` `Ocean` (default
     `waveModel: 'fft'`) re-synthesises its cascades in JS and uploads them with `writeTexture` every frame, whether or
     not any sea is on screen. In CDP CPU profiles it was the top JS hot spot on every WFC page: `fft.ts update`
     17–23 % of main-thread time, plus `writeTexture` 2–27 % and `downsample` 1–3 %. `crowd.html` pays the same
     (21.6 %). The nearest sea to the WFC stage is about 1.1 km away (sampled from the seed-11 globe with each page's flat
     pad), so it only shows as a strip at the horizon.
  3. **Smaller, not changed:** Scatter pools are created with `frustumCulled = false`, so all 360° of vegetation draws
     every frame. `WorldTerrain` `bounds` (`terrain.ts:253`) became the top JS hot spot after the FFT left (~9 % on
     `wfc.html`). Neither is WFC-specific.

  **Fixes:**
  - `example/wave-function-collapse/vanilla/{wfc,volume-editor}.ts`: `bloom: false`, so `'auto'` resolves to reversed
    depth. Bloom's 3.2 HDR threshold only lit the sun disc in these views, and the R3F twins never had bloom.
  - `example/wave-function-collapse/shared/site-scenery.ts`: new `trimWfcWorld(env)` switches the ocean to
    `waveModel: 'gerstner'` (no CPU FFT, no per-frame uploads). It is called after `createDemoWorld` in the three
    vanilla pages and from `<DemoWorld onReady>` in the three R3F pages. Marked `ponytail:`: it is a page-level switch.
    The general fix is to skip the FFT update in `threejs-water` when the ocean isn't visible.
  - No `example/shared/*` or package changes.

  **Measurements.** These are approximate. The RTX 3070 was at 100 % utilisation from other sessions (load average
  60–110) the whole time, so frame times (33 ms to several seconds, with the adaptive DPR dropping to 0.7) mostly
  reflect contention and **are not usable**. GPU ms are three's render-pass timestamp queries, median of 60 frames per
  load. One load per sample, vanilla `wfc.html`:

  | variant | depth | GPU ms per load | CPU profile top |
  |---|---|---|---|
  | before (`bloom: true`) | logarithmic | 20.95, 13.36, 24.68 | `customCacheKey`/`makeRotationFromEuler` 44 % in one run, FFT 11–21 % |
  | isolate: `bloom: false` + forced logarithmic | logarithmic | 30.07 | – |
  | after depth fix | reversed | 11.28, 11.27, 9.01, 20.36 | FFT 18–23 % |
  | after depth + ocean fix | reversed | 18.62 (contended run) | FFT gone, `terrain.ts bounds` 8.6 % |

  The depth A/B is the clearest result: median GPU ms went from ~22.8 (log, 4 loads) to ~11.3 (reversed, 4 loads),
  about −50 %, the same size as the common 83 wins. Forcing logarithmic depth without bloom was the slowest variant, so
  the cost is the depth mode, not the bloom pass. The FFT saving is measured as main-thread share (it's gone from every
  page's profile after the fix). What that does to fps on the user's machine is an **estimate**: a few ms of JS per
  frame on a fast desktop, more on a laptop. The WebGPU `bloom: true` + `depthBuffer: 'reversed'` variant fails with
  `copyFramebufferToTexture: depth32float depth24plus` (common 90), so keeping bloom on these pages would need that
  fixed first.

  **Verification:** `npx biome check` (pre-existing warnings only), `npx tsc --noEmit` clean. All six pages load on
  real WebGPU with no console errors. Warnings: the existing `Vertex attribute "normal" not found` TSL warning appears
  3× instead of 2× (one more ocean material compile after the switch), and the R3F pages print the existing
  `THREE.Clock` deprecation. No visual A/B: headless screenshots came back blank on the contended GPU. Check the
  horizon sea strip by eye.

  **Still to check on a real GPU:** fps for all six pages before and after, on a quiet machine. Look at the ocean
  strip at the horizon (Gerstner vs FFT) and whether losing bloom on vanilla `wfc`/`volume-editor` shows anywhere (sun
  in view). If they are still slow, try `?nowater`, `?notrees` and `?nograss` (URL escape flags in
  `demo-world-config.ts`) to bisect.

  **Follow-ups (not WFC-scoped):** gate `Ocean`'s FFT update on visibility in `packages/water` (would help crowd and
  every water demo). Cull Scatter pools per tile or per frustum in `packages/scatter`. Profile `WorldTerrain.bounds`.

- **2026-12-11** — Measured on the production build, 2.2 MP on the RTX 3070:

  | Page | fps | JS ms/frame | GPU ms/frame |
  |---|---|---|---|
  | grammar | 11.3 | 93 | — |
  | grammar-r3f | 29.8 | 35 | — |
  | wfc / volume-editor | not measured | — | — |

  On both grammar pages, JS time sits mostly in `mapAsync` and `writeBuffer` under `submit`. Part of that is the timestamp hook itself, so it needs a re-check with `--nogpu`. Both pages also create about 4 bind groups and textures per second in steady state, which points to a per-frame resource churn. Tracked under common 106.
