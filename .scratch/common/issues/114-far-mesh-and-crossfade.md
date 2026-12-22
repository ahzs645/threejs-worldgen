# 114: Far mesh and crossfade (T1)

**Status:** done
**Blocked by:** None (can start immediately)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Each tree generator emits a far mesh of at most 3k triangles that keeps the silhouette and colour of the full mesh. T0→T1 switches with a dithered crossfade, with no pop.

## Acceptance

- [x] Every tree species has a far mesh of ≤3k triangles
- [x] Silhouette and average colour match the full mesh (side-by-side shot)
- [x] T0 up to 40 m, T1 up to 120 m, with distance-only switching
- [x] No visible pop in a dolly-out recording
- [x] Gate 110 passes

## Comments

- **2026-12-13** — Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-13** — Far mesh and crossfade shipped in `9608e921` (far mesh), `1504534e` (scatter crossfade), `fc765b01`
  (vegetation layers 40 m / 120 m), `ec74dedb` (format),
  `7d2d26a2` (demo distances) and `2f395b4a` (scatter pages expose their scatter to `?forestdebug`). Shots, sweeps and
  the scripts that took them: `~/.cache/threejs-worldgen-coord/shots/forest-114/`.
  - **Far mesh.** `generateTreeLevels(params, seed, [1, { maxTriangles: 3000 }])` builds T1 from the same skeleton as
    T0. Leaves become flat cards grown by 1/√keep so the crown keeps its area. The budget is split fruit ≤ 10 %,
    leaves ≤ 70 %, trunk the rest (ring stride and twig pruning). The colour of pruned bark is folded into the
    leaves by its projected area, so the far crown keeps the average colour. Special plants keep their element counts
    with fewer segments. Vegetation layers use it as their mesh LOD 1; `simplifiedDetail` is deprecated and ignored.
  - **Triangles, T0 / T1 (seed 7).** oak 49924/2722, beech 50644/2940, maple 26864/2896, birch 34748/2824,
    spruce 34488/2680, pine 25964/2854, fir 22596/2826, redwood 32022/2962, acacia 8618/2956, baobab 5272/2102,
    palm 1024/1024, jungleEmergent 28216/2850, olive 8696/2980, cypress 24896/2408, mangrove 9058/2926,
    deadSnag 1512/618, cactus 2560/2560, shrub 4312/2486, dwarfShrub 3146/1706, thornShrub 2736/1800, fern 296/296,
    reed 930/930, apple 31776/3000, berryBush 11206/2452, flowers 508/508, tallGrassTuft 448/448,
    succulent 1080/1080, bamboo 10392/2152, lilyPad 148/148, sagebrush 4024/1706, rabbitbrush 4064/2240,
    creosote 1662/960, yucca 1456/1456, savannahGrass 528/528, bunchgrass 368/368, juniper 9346/2926,
    pinyon 13180/2528, scrubOak 10330/2494, cottonwood 27506/2814. Street trees: maple 29078/2806, oak 48206/2722,
    beech 50874/2746, birch 32148/2734, apple 51498/2678, cypress 23592/2940. Species already under 3k keep T0 as T1.
  - **Test.** `packages/trees/test/far-mesh.test.ts` builds every species and street tree at seeds 3 and 7. It checks
    the 3k budget, determinism, and outline and colour against T0 with a software rasteriser over 3 views
    (`FAR_MESH_REPORT=1` prints the table). Tolerances and worst case: block IoU ≥ 0.65 (bamboo 0.69, fir 0.75),
    area ratio within 25 % (jungleEmergent 0.77×, bamboo 0.80×, redwood 1.18×), mean colour within 20/255 per channel
    (birch 17.8, all others ≤ 13), bbox within 8 % (beech 6.8 %). A layer test checks that oak, redwood and fern draw
    T0 to 40 m with an 8 m fade and T1 to 120 m. Building T0 and T1 for all 45 species takes 943 ms.
  - **Crossfade.** A scatter LOD with `fade: F` puts instances between `D − F` and `D` into both pools. Those pools
    get a `scatterPosition` attribute and per-object fade bands, and `scatterFadeMask()` (the trees' `maskNode`)
    keeps a pixel when interleaved-gradient noise is under the fade-in and at or over the fade-out. Near and far take
    complementary pixels, so coverage stays whole. The distance is the instance's, measured in the vertex stage
    against the scatter camera, so switching is distance-only. Shadows fade the same way. The scatter test builds the
    mask for WGSL and GLSL.
  - **Distances.** `DEFAULT_LOD_DISTANCES` is now `[40, 120, 420]`. The demos use 40 m and 120 m: world `[40, 120, 560]`,
    scatter `[40, 120, 340]`, gallery `[40, 120, 240]`. `?crossfade=0` turns the fade off for comparison.
  - **Side by side.** `scatter.html?lineup` (T0) and `?lineup=far` (T1, new) put every species in 10 windows,
    framed at 45–59 m with the plants moved onto the flat pad, on WebGPU and WebGL2. Pairs (T0 left, T1 right): `lineup2-webgpu-a.jpg` / `-b.jpg` and `lineup2-webgl-a.jpg` / `-b.jpg`. Outline,
    crown fill and colour match for every species on both backends; the visible differences are a ragged spruce tip
    and a sparser jungleEmergent crown, both inside the test's tolerances.
  - **Pop check.** A dolly moves the camera, so wind, clouds and near grass change every frame and hide a pop.
    The check is a sweep instead: fixed camera at the forest gate's ground view of `scatter.html` (world seed 11), wind
    frozen, and every layer's T0 distance scaled from 1.3× to 0.7× over 120 frames, so trees switch T0→T1 by distance
    alone. Each step is diffed against the last; a pop is a blob of changed pixels that survives two 3×3 erosions
    (`~/.cache/threejs-worldgen-coord/forest-114-diff.py`). Results, worst step:
    WebGPU crossfade 8 m: blob 0.012 % (mean diff 2.73, noise median 2.10).
    WebGPU `?crossfade=0`: blob 0.105 % at step 113, mean diff 3.39, where a whole spruce swaps in one frame.
    WebGL2 crossfade 8 m: blob 0.017 % (mean diff 3.65, noise median 2.94).
    `scatter-r3f.html` WebGPU crossfade 8 m: blob 0.013 % (mean diff 2.73, noise median 2.07).
    The same spruces switch to T1 between the first and last frame in every run
    (`sweep-scatter-ground-*-first-last-diff.jpg`); step 112→113 with and without the fade is
    `sweep-scatter-ground-pop-xf0-vs-xf8.jpg`. On `world.html` (sky clock paused) the big oak and its shadow fade over
    frames 64–104 with no step above the water/grass noise (blob ≤ 0.024 %), while `?crossfade=0` pops at step 120
    (blob 0.24 %).
  - **fps, before / after.** `demo-shot.mjs`, settle 6 s, measure 4 s. Before is the same tree with the five 114
    commits reverted, served from its own worktree; before and after ran alternately under one GPU lock (two rounds,
    load 20–31). `world.html` (WebGPU): after 60 / 59.9 fps, p95 16.7 ms, worst frame 16.8 ms, 2.33 M triangles;
    before 19.7 / 55.6 fps with a 2.0 s and a 133 ms stall, 3.53 M / 5.0 M triangles (the second still loading
    tiles). `world-r3f.html`: 60 fps both, triangles 3.53 M → 2.33 M (−34 %), draw calls 2523 → 2550 (the fading
    pools). The forest gate's own before/after was measured while the 1-minute load was 100–200 on 48 cores, so it is
    not used.
  - **Gate 110.** Passes. My full run (`node scripts/forest-gate.mjs`, all 24 views, main with the 114 commits):
    exit 0, `err 0` on every view, WebGL and R3F views at 57.7–60 fps; it ran at a 1-minute load of 138–213 on 48
    cores, so vanilla WebGPU ground, treetop and 500 m dropped and were reported as load-affected, not failed (a re-run
    at load 81–108 brought treetop and 500 m back to 60 fps; ground 51 fps). The common 131 fix then re-recorded the
    WebGPU baseline on `270c37be`, which has the far mesh and crossfade: scatter ground 60 fps, main 6.97 ms. Its plain
    `npm run gate:forest` on `e566b769`, which has every 114 commit including the 40 m / 120 m demo distances, passed
    24/24 views with 0 errors on WebGPU and WebGL (see common 131).
  - **Out of scope, filed.** [trees 07](../../trees/no-milestone/issues/07-far-mesh-casts-no-shadow.md): T1 casts no
    shadow (as the old T1 did), so since the switch moved to 40 m a tree's shadow fades out over 32–40 m. The crossfade
    fades it, so it does not pop. The WebGPU scatter page drew nothing until common 131 was fixed (`270c37be`); every
    WebGPU scatter shot above was taken after that fix.
