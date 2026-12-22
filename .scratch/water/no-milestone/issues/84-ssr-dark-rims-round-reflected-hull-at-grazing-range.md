# 84: Screen-space reflection draws dark rims round the reflected boat hull at grazing range

**What to build:** At eye level next to the moored boat, the water's screen-space reflection must show the hull as a reflection (dark-red patches broken by the ripples), not as pale sky-coloured blobs each outlined by a 1–3 px dark rim.

**Context:** Found while closing common #22. Flat demo `water/vanilla/water.html?surface=plane`, camera moved 16 m from the orbit target and lowered to 2.6 m above the sea (HUD `altitude 2.6 m`), boat in the upper right. Experiments, all at the same frozen wave time:

- prepass off (`ocean.setPrepass(null)`): rims gone (no SSR).
- boat hidden: rims round the large blobs gone; a few dotted rims remain round small blobs on the left.
- sail hidden: rims stay, so the hull/cabin cause them.
- validating the final hit against the full-resolution depth (`sceneViewZ(hitUv)`) instead of the half-resolution prepass depth: no change.
- rim colour is a flat dark neutral (~#30302a after tone mapping), with `zDiff` ≈ 0.1 m and the hit ~7 m from the camera, i.e. accepted hits on the near hull.

So hits are accepted only in a thin band along the reflected silhouette while rays into the hull body fall back to the sky. Suspects: the `above` gate (`smoothstep(0.15, 0.55, above)`) or the thickness test rejecting the hull's interior, or the 32-step quadratic march overshooting the near hull so only grazing rays bracket it. Adding a texture read to the water material hits the 16 sampled-texture limit on WebGPU, so a fix must not add one.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] At 2.6 m beside the boat (`?surface=plane`), the hull's reflection reads as a broken dark-red reflection with no dark outlines round pale blobs
- [x] The far-bank tree reflections at the default flat view are unchanged
- [x] No new sampled texture in the water material (stays within 16 per fragment stage)
- [x] Water tests and typecheck pass

## Comments
- **2026-12-08** — Root cause: two gates, not the march. A grazing wave back-slope sends the mirrored ray level or
  downwards (high Fresnel); the sky lookup already lifts it just above the horizon (`Rsky`), but the SSR marched the
  raw `R` and weighted it by `smoothstep(-0.02, 0.04, R·U)`, and a hit that did land on the hull sat only
  `t·(R·U)` ≈ 0–0.3 m above the reflecting point, so `smoothstep(0.15, 0.55, above)` zeroed it too. Every high-Fresnel
  spot therefore fell back to pale sky and only its steeper rim traced the hull: dark outlines round pale blobs. Debug
  output (hit/valid/traced and zDiff/above per pixel) showed the blob interiors as valid hits with `above` ≈ 0; zDiff
  and bisection were fine (8 bisection steps changed nothing). Fix in `packages/water/src/material.ts`: the march uses
  the same lifted `Rsky` as the sky lookup, the R·U weight is dropped (no pop left to hide), and the height gate is
  `smoothstep(0, 0.08, above)` (sub-surface hits only; shallow shoals keep their water-depth fade). CPU mirrors
  `reflectionDirection` / `surfaceHitWeight` share the constants and are tested in `test/reflections.test.ts`. Only the
  last two changes together remove the rims (A/B: either alone still rims). Evidence (frozen wave time,
  `?surface=plane`, 2.6 m, 16 m from the hull): hull reflection is broken dark-red patches; same fix on the planet coast
  with `waveModel` `'fft'` and `'gerstner'` (Gerstner before showed exactly the rimmed pale blobs). Default flat and
  coast views: pixel diffs only on wind-animated trees/grass/clouds, none on the tree reflections. No texture read
  added (same `prepass.depth`/`viewZ`/`colour` reads). 78/78 water tests, typecheck pass. fps: GPU shared at 100 %
  by other agents; HEAD and fix both measured 6–8 fps back to back on the flat page, so no regression is attributable.
  Remaining: a thin pale strip right at the hull's contact line comes from the shallow-water depth gate seeing the
  submerged hull as a shallow bed (filed #85); tree-canopy reflections on the left keep some sky gaps where rays pass
  between leaves (thickness rejection), which is the canopy's own see-through.
