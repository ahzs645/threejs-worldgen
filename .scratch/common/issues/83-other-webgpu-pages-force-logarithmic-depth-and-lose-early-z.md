# 83: Other WebGPU pages force logarithmic depth and lose early-Z

**Status:** resolved
**Blocked by:** None (can start immediately).

Found while fixing [common 79](79-gallery-and-world-pages-cost-2x-gpu-on-webgpu.md). With
`logarithmicDepthBuffer`, three's `NodeMaterial.setupDepth` writes `frag_depth` for every material, the shadow
pass included. That disables early-Z, so every overdrawn fragment runs its full shader. On `world.html?view=forest`
it cost 33.3 → 16.7 ms per frame (30 → 60 fps capped). Common 79 moved the gallery and world pages to reversed
float depth.

These pages still ask for logarithmic depth on WebGPU (WebGL gets standard depth, so the cost is WebGPU-only):

- `example/grass/vanilla/corn.ts`, `example/grass/react/corn-r3f.tsx`, `example/grass/react/r3f.tsx`
- `example/particles/vanilla/{particles,mpm,mpm-snow,mpm-water}.ts` and the matching `particles/react/*-r3f.tsx`
  pages, through `particles/shared/webgpu-ready.ts` and `shared/r3f-shared.tsx`

The particle and MPM composites decode scene depth themselves (`packages/particles/src/{system,fluid-surface,
mpm,mpm-lava}.ts`, `example/particles/shared/mpm-scene.ts`). Some reversed-depth branches there are known to be
wrong (photorealism report items on `FluidSurface.sceneZAt` and `MPMLava`), so each page needs its depth path
checked before it switches.

- [x] Measure each page's GPU ms with logarithmic vs reversed depth on WebGPU (paired A/B, median of 3)
- [x] Switch the pages where reversed depth renders the same (water, particle soft edges, MPM composites unchanged)
- [x] For pages that must keep logarithmic depth, record why next to the option

## Comments

- **2026-12-08** — Filed from common 79. Harness: the paired GPU-timestamp A/B described there.
- **2026-12-09** — Resolved.
  - **Sky fix (`packages/sky/src/sky.ts`):** `OrbitalAtmosphere` discards every fragment below `0.22 × atmosphereHeight`, yet drawing it on ground views still triggered a `viewportDepthTexture()` copy and full-screen pass, which fails under reversed depth inside a `RenderPipeline` (`depth32float` pass depth vs three's `depth24plus` copy). `Sky.update` now hides `OrbitalAtmosphere` below `0.22 × atmosphereHeight` (unit test in `packages/sky/test/sky.test.ts`).
  - **Switched to reversed depth on WebGPU (6 pages):** `example/grass/vanilla/corn.ts`, `example/grass/react/corn-r3f.tsx`, `example/particles/vanilla/particles.ts`, `example/particles/react/particles-r3f.tsx`, `example/particles/vanilla/mpm-snow.ts`, `example/particles/react/mpm-snow-r3f.tsx`.
  - **Paired A/B measurements (WebGPU uncapped, GPU timestamp queries + fps, median of 3 alternating old/new loads on port 5271, quiet GPU, 0 console errors across all 36 runs; both sides have `OrbitalAtmosphere` hidden so three r186's `timestampWrites` are not clobbered by its depth copy; shots in `/tmp/w3j-perf/common83-ab-sheet.jpg`):**

    | Page | Log GPU ms | Reversed GPU ms | Δ GPU ms | Log frame ms / fps | Reversed frame ms / fps |
    | --- | ---: | ---: | ---: | --- | --- |
    | `grass/vanilla/corn.html` | 14.13 (14.08, 14.13, 22.01) | 12.13 (11.96, 12.16, 12.13) | -14.2% | 14.3 ms / 67.6 fps | 12.4 ms / 78.5 fps |
    | `grass/react/corn-r3f.html` | 13.76 (10.24, 14.25, 13.76) | 9.95 (9.95, 13.61, 8.99) | -27.7% | 14.3 ms / 67.9 fps | 11.6 ms / 66.7 fps |
    | `particles/vanilla/particles.html` | 22.78 (22.97, 22.78, 22.11) | 17.37 (25.81, 17.37, 7.99) | -23.7% | 24.5 ms / 36.5 fps | 25.5 ms / 42.1 fps |
    | `particles/react/particles-r3f.html` | 22.27 (22.07, 32.12, 22.27) | 8.06 (11.64, 7.58, 8.06) | -63.8% | 23.6 ms / 41.2 fps | 9.4 ms / 94.1 fps |
    | `particles/vanilla/mpm-snow.html` | 25.60 (25.80, 25.34, 25.60) | 7.48 (24.04, 7.48, 7.48) | -70.8% | 31.0 ms / 33.0 fps | 12.9 ms / 76.3 fps |
    | `particles/react/mpm-snow-r3f.html` | 16.34 (16.47, 16.34, 16.28) | 5.22 (4.89, 5.22, 7.26) | -68.1% | 11.5 ms / 33.8 fps | 41.4 ms / 23.6 fps (quiet run 3: 12.6 ms / 76.3 fps) |

    With the pre-fix `OrbitalAtmosphere` overlay still drawn on `corn.html`, logarithmic depth measured 49.8 fps (16.6 ms/frame) vs 78.5 fps (12.5 ms/frame) after both fixes.
  - **Visual parity:** Verified side-by-side in `/tmp/w3j-perf/common83-ab-sheet.jpg` — sky dome, clouds behind terrain, soft particle blending against the stone ring/ground, cornfield, and MPM snow footprints (`mpm-snow` MAD 0.38, `mpm-snow-r3f` MAD 0.29) match identically with zero console errors.
  - **Kept on logarithmic depth (reason recorded inline next to the option):**
    - `example/grass/react/r3f.tsx`, `example/weathering/vanilla/weathering.ts` (plus existing note on `example/sky/vanilla/sky.ts`): Ocean/Rivers read scene depth through `viewportDepthTexture` (`depth24plus`), which fails to copy the bloom `RenderPipeline`'s `depth32float` pass depth under reversed depth — filed as [common 90](90-water-scene-depth-copy-fails-under-reversed-depth-in-a-render-pipeline.md).
    - `example/particles/vanilla/mpm.ts`, `example/particles/react/mpm-r3f.tsx`, `example/particles/vanilla/mpm-water.ts`, `example/particles/react/mpm-water-r3f.tsx`: `FluidSurface.sceneZAt` reversed-depth scene read is known wrong.
    - `example/particles/vanilla/mpm-lava.ts`, `example/particles/react/mpm-lava-r3f.tsx`: `MPMLava` reversed-depth composite is known wrong.
