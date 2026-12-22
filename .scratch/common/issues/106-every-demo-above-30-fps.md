# 106: Every demo above 30 fps

**Status:** in-progress
**Blocked by:** None (umbrella; children below can start immediately)

User report (2026-12-11): ragdoll ran at 4 fps on a Mac. Goal: every demo page ≥ 30 fps, faster loads.
Baseline: `.scratch/common/research/demo-perf-baseline.md` (56 pages, MacBook-sized viewport, RTX 3070, noisy machine).

**Result:** on a 3070, 22 pages are under 30 fps. The worst are the particles/MPM pages at 1.6–6 fps, grass `r3f` and `props-r3f` at about 3 fps, heightfield and grammar at 11–12, and gallery at 15–20. The ragdoll and character pages run at about 125 fps (7.9 ms JS, 1 ms GPU), so the Mac's 4 fps on ragdoll is still unexplained. Browser, Mac model, R3F or not, and dev server or production are all unknown. No page compiles pipelines after it loads.

## Acceptance

- [x] Fix load crash: `sunFocus` / `lastEmissionSync` TDZ in `example/shared/demo-world.ts` killed every demo-world page
- [x] Fix grass `heightGap` re-sampling terrain every frame for unbuilt tiles (common 105 regression; cached per tile)
- [ ] [water 88](../../water/no-milestone/issues/88-cpu-fft-ocean-costs-every-page-every-frame.md) CPU FFT ocean
- [ ] [common 107](107-per-frame-writetexture-stalls-in-render.md) per-frame `writeTexture` stalls inside `renderer.render`
- [ ] [particles 51](../../particles/no-milestone/issues/51-mpm-and-particles-pages-under-6-fps.md) MPM/particles pages
- [ ] [grass 28](../../grass/no-milestone/issues/28-main-thread-tile-builds-sample-full-biome-noise.md) grass tile builds on main thread; corn 15 M tris
- [ ] [common 108](108-props-r3f-and-grass-r3f-under-4-fps.md) props-r3f / grass r3f
- [ ] Re-measure all pages with `--nogpu` on a quiet machine; every page ≥ 30 fps at 2.2 MP on the 3070, ≥ 60 for light pages
- [ ] Mac: get browser/model from the user; reproduce ragdoll 4 fps

## Comments

- **2026-12-11** — Harness at `~/.cache/threejs-worldgen-coord/perf/` (perf.mjs: load + steady + CPU profiles + WebGPU
  timestamp/resource counters; analyze.mjs resolves profiles through sourcemaps, `--callers <fn>`). Build with
  `vite build example --sourcemap --minify false`, serve with `vite preview`, run under the GPU flock.
  Load stalls (one main-thread task): city 20–46 s and unresponsive > 90 s after "ready", population 27 s, props 24 s,
  sky 24 s, weathering 16–25 s, gallery 21 s, particles-r3f 28 s — see common 103.
