# 128: Forests from orbit

**Status:** done
**Blocked by:** [113 — Canopy shading at distance (T4)](113-canopy-shading-at-distance.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Bake cover into the planet maps (T5). Canopy shading hands off to the planet maps between 10 and 30 km altitude, seamless across cube faces. Follows the defaults in grilling 91 until it is decided.

## Acceptance

- [x] Forests are visible from orbit and match the ground cover
- [x] No pop or colour jump during a 10→30 km climb (recording)
- [x] No seams across cube faces
- [x] The bake runs in workers

## Comments
- **2026-12-13** — Unblocked by 113 (done, `1af2856a`). Claimed by the forest coordinator; one delegated agent takes 140 first, then 128
  (both touch the terrain material).
- **2026-12-14** — Design (`packages/biomes`):
  - **Bake.** `PLANET_BAKE_VERSION` 2: the albedo alpha of the planet maps is the mean canopy cover of the texel
    (`meanCoverAt`), and the RGB stays the ground under the trees. `meanCoverAt` is `coverAt` averaged over a footprint.
    Stand-noise octaves finer than the footprint are integrated out analytically (probit of the dropped variance), so
    it equals `coverAt` at fine footprints and tracks the ground's mean cover at coarse ones.
  - **No seams.** The stand noise is now sampled on the sphere, so cover no longer depends on the local frame and is
    continuous across cube faces by construction.
  - **Hand-off.** In `terrain-material.ts`, `mapHandoff` is `smoothstep(canopyMapStart, canopyMapEnd, camAlt)`
    (`canopy.mapStart` 10 km, `canopy.mapEnd` 30 km), or 1 past the clipmap's reach at any altitude. The canopy cover
    is `mix(clipmap cover, baked alpha, mapHandoff)`. The orbital map gets the same `withCanopy` shading over its
    ground colour, and `canopy.enabled` gates both. For 129 and 117, the knobs are these two uniforms and options,
    plus the `mapHandoff` comment block.
  - **Workers.** The bake runs in the existing worker row bands; nothing new on the main thread.
- **2026-12-14** — Evidence. Shots are in `~/.cache/threejs-worldgen-coord/shots/forest-128/`:
  - **Visible from orbit and matching the ground.** `views2/orbit-200k.png` and `orbit-600k.png` show the forest
    patches. In `handoff2-15k/` and `handoff2-25k/`, the clipmap's cover and the baked cover (`live.png` against
    `map.png`) differ by a mean of 0.61 and 0.36 /255. Turning the canopy off (`off.png`) changes 6.55 and 2.99, so
    the canopy shows and both sources agree.
  - **No pop.** `climb3/` is a fixed-step climb from 8 to 32 km, one frame every 500 m (camera altitude 8.8 to
    37 km, 49 frames), with `sheet.jpg`, `climb.mp4`, `colour.csv` and `diff.csv`.
    - The centre colour step has a median of 0.35 /255 and a max of 1.0.
    - In the 10–30 km band, pop pixels have a median of 1.06% (0.83% before 128) and blob pixels a max of 0.37% (0.30%
      before, same path in `before-climb/`).
    - The worst step (11.0 → 11.5 km, `climb3/worst-step.png`) is camera parallax on patch edges, coast and limb.
      Nothing changes colour in place.
  - **No seams.** At face-edge views on WebGPU, `?webgl` and R3F (`views2*/`, `*-edges.png`), the median colour step
    across the edge equals the control within 0.33 /255 at 4, 15 and 60 km and at 200 km. At 600 km the excess is the
    limb, not the edge; the zoom shows no seam.
  - **Workers.** In `planet-maps.test.ts`, the worker and main-thread bakes are byte-identical, pinned by the hash
    `{ version: 2, hash: '14c89b1171833954' }`, with a main-thread fallback when the worker fails. `cover.test.ts`
    checks frame independence and exact cover, climate and colour across a cube-face edge.
  - **Checks.** `npm test` 1019/1019; tsc and biome clean.
- **2026-12-14** — Not done here (pointers):
  - The bake has no slope, creek (riparian) or land-use cover terms. They are sub-texel from orbit; add them if 129
    sees a mismatch at 10–30 km.
  - The sky's `groundMap` RGB (aerial-perspective ground colour) has no forest.
  - Canopy tone and lighting from orbit, and canopy drawn over snow at the horizon (`horizon-12k-zoom.png`): see
    [129](129-distant-forest-lighting.md).
- **2026-12-14** — Gate 110 on the 128 branch (`4ed694ff`, on top of 140): 27/40 views. Every scatter and scatter-r3f
  view passes except `scatter|orbit|webgl`, whose main thread was 2.29 ms against 1.37. That is load: an interleaved
  A/B measured 5.0–10.5 ms on the pre-140 base at load 59–99, and 2.07 ms on this branch at load 38. The gallery and
  gallery-r3f pages crash (`page crashed`) at hills, 1km or focus on both backends.
  - Interleaved A/B, gallery on WebGPU: the pre-140 base (`1bc1bf38`) passes 4/4 twice; this branch crashes twice.
    Load was 52–146 throughout, but the split is 2/2 against 0/2.
  - Ruled out: the city network jobs. The demo globe has creeks off, so the per-vertex `creekWater` lookup never runs,
    and in node the gallery's ring-1 jobs cost the same on both (4.0 against 5.0 s, 337 MB). Land use and the
    population overlay are unchanged.
  - Bisect: 140 alone crashes the gallery too. The cause and the fix (`f55d0a88`) are in
    [140](140-white-ground-band-far-from-the-demo-origin.md). This branch is rebased onto the fix.
- **2026-12-14** — Gate 110 on the push (fix `f55d0a88` and 128 `cdb74c15`, rebased onto `9248d036`), `gate-full4`
  at load 79: 34/40. All 16 gallery and gallery-r3f views pass on both backends; they crashed before the fix. The 6
  failures are the whole scatter-r3f page on WebGPU: `page not ready in 150 s`, with only
  `net::ERR_NETWORK_CHANGED` in the console (host network churn, filed as
  [157](157-gate-fails-a-whole-page-when-the-host-network-changes.md)). Re-run alone (`gate-full4-r3f`, load 176):
  6/6 at 60 fps. So every one of the 40 views passes on this push.
  - Before the rebase, `gate-full3` passed 37/40. Its 3 failures were scatter main-thread regressions at 60 fps
    (`500m` and `30km` on WebGPU, `orbit` on WebGL). An interleaved A/B (`gate-ab2`: pre-140 base against this push,
    scatter on both backends, twice, load 20–164) put this push at or under the base in every pair: `500m` WebGPU
    10.7 and 17.0 ms on the base against 3.9 and 6.2 ms; `30km` WebGPU 11.3 and 9.7 against 2.0 and 6.3; `orbit`
    WebGL 2.25 and 8.77 against 2.26 and 8.59. That is load, not code.
  - `npm test` on the push: 1023/1024. The one failure is a WFC timing budget
    ([156](156-timing-budget-tests-fail-npm-test-under-load.md)); that file alone passes 2/2. tsc is clean, and
    biome reports no new warnings.
