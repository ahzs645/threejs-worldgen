# 22: Shallow water shows dashed green outlines

**What to build:** Remove the dashed, dithered green outlines visible on the water surface where the bed or an obstacle is close to the surface. They read as an artifact rather than water.

**Context:** Seen during the remote browser pass on `alice-linux` at the demo's default water view and in a 2.6 m-altitude close-up: green bed/obstacle patches show through shallow water (correct) but are ringed by dashed pixel-level outlines. Suspects: the depth-rejection comparison flipping per pixel on a half-resolution depth source, the foam mask's derivative filter at grazing angle, or the shoreline alpha band interacting with refraction. Screenshot on the remote host: `/home/alice/shots/w_close_crop.png`.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] At the demo's default view and at 2.6 m altitude, shallow patches show no dashed or dithered outlines
- [x] The bed still shows through shallow water and foam still follows the bank
- [x] Root cause identified (depth rejection, foam filter, or alpha band) and stated in the ticket comment
- [x] No regression in the smooth shoreline or the per-channel absorption
- [x] Water tests, package build and typecheck pass

## Comments

**2026-11-07** — First fix failed the browser check: the dotted ring was still there. The clamp was not the cause. The water thickness was taken from the **refracted** sample's depth, which is a different world point, so the behind/in-front test flipped pixel by pixel along the waterline and the thickness alternated between 0 and the full water depth — a dashed dark ring round every shallow patch.

`48890aa`: thickness now always comes from the pixel's own depth (refraction still chooses the colour sample); the shoreline coverage band spans four pixels instead of two (a 2 px smoothstep still steps 0.75 of its range per pixel), and the foam ramp gets the same anti-aliasing plus a sub-pixel dimming term so the band cannot become a hard white ring at aerial range. Water 54 tests pass.

**Second browser check still FAILS.** At 3.4 m the dashed dark-green outlines still ring every pale patch. The screenshots (copied to the Mac and inspected) show the marks are **not** foam or seabed edges: they are 1 px dots spaced every few pixels along the boundary of pale blobs, and at 2.5 km the same artifact becomes a regular diagonal lattice of white dashes over open sea. A regular screen-space lattice points at a periodic shader stage (whitecap crests, reflection march, or ripple normals), not at an alpha edge. A controlled remote experiment is toggling whitecaps, foam, detail and the depth/normal prepass one at a time to name the stage before the next fix. Do not spend another patch on the mask until that result is in.

**2026-11-07, third pass — the "identical before/after" was a camera mismatch, and contact foam is ruled out.**

Two mistakes in the earlier comparisons, both now measured rather than eyeballed:

1. **The "after" shot was the wrong camera.** `example/water.ts` starts at 220 m back / +45 m, which the HUD reports as **altitude 51.9 m**. The original artifact shot (`10-page1-close-bank-dashes-baseline.png`) reports **altitude 25.5 m** — a script had moved the camera. Comparing them could never show a difference. Reproduced the artifact view at ~28 m (camera `-62.8, 27.5, -26.0`, target `55.4, 2.0, 23.0`, `rings 0.50 m`).
2. **Contact foam is not the dash source.** The foam mask is the difference between a foam-on and a `rivers.set({foam: 0})` shot at the same camera. At 28 m that mask is a single continuous ribbon in every build tried — original, the `frontAA` widening, and a weighted-mean coverage variant:

| build | foam px | components | largest component | peak column | sign changes |
|---|---|---|---|---|---|
| original | 30217 | 267 | 20550 | 3741 | 589 |
| `frontAA` widening | 29040 | 243 | 20817 | 3813 | 559 |
| weighted mean | 25698 | 260 | 18282 | 2793 | 613 |

One component holding ~20 k of ~30 k foam pixels is a ribbon, not a comb. So neither the `max()` over the eight binary taps nor the threshold width is producing the dashes: the band is already smooth in all three builds. `foam: 0` removing ~19 % of the crop's vertical-gradient energy is just the ribbon's own edge gradient, not evidence of a dash pattern.

**Consequences.** The contact-foam edits are reverted; only the page-2 reflection changes (`REFLECTION_STEPS` 24 → 32 and the view-space ray projection) remain in the working tree, unverified visually. The remaining candidates for page 1 are the shore term's `foamNoise` band limit (`keep(detailScale * 0.8)`) and the page-2 reflection's dark dashes showing *through* the band as notches — the second would keep the notches visible with `foam: 0`, so a `foam: 0` crop that still shows dark notches would name it. Still missing: the script that produced shot 10's camera, so the artifact framing cannot be reproduced exactly. Shot helper: `/tmp/bank25-shot.mjs` on `alice-linux`.

**2026-11-29** — Fixed a math bug in the uncommitted SSR WIP in `packages/water/src/material.ts`: the march had switched `uv` to view-space linear interpolation (`getScreenPosition(mix(positionView, rayEnd, s), cameraProjectionMatrix)`) while keeping `rayZ` on perspective `1 / mix(1/z0, 1/z1, s)`, which only matches linear screen-space `s`. Both the march and bisection now compare `rayPos.z` directly against `prepass.viewZ(uv)` (exact and avoids per-step divisions). Visual verification at the 2.6 m altitude view is still pending before closing this ticket.

- **2026-12-08** — Reconciled against working tree: the four ticked boxes stand (thickness from the pixel's own depth at `packages/water/src/material.ts:253-259`; the SSR march and bisection compare `rayPos.z` with `prepass.viewZ(uv)` at `material.ts:1024-1058`, `REFLECTION_STEPS = 32` at `:543`). Remaining: the current water demo capture shows no close shallow patches and there is no 2.6 m capture, so the no-dashed-outlines box is still unverified.
- **2026-12-08** — Reproduced at 2.6 m on the planet coast view (`water/vanilla/water.html`, `controls.lookAt(focus, 13, {elevation: 0.2})`, HUD `altitude 2.6 m`): a 1–2 px dark dashed staircase along the whole waterline. Toggling foam, prepass, refraction, waves and ripples changed nothing; per-row debug readback (tone mapping off) named two causes in the shoreline alpha band:
  1. `band` comes from `fwidth` of the depth, which is constant per 2×2 quad. At grazing angles the bank's depth changes 0.1–0.4 m per pixel row, so a quad on a steeper bit of bank 5 px off the waterline got `band` 1.6 m while its neighbours had 0.09–0.4 m: coverage ran 1.00 → 0.62 → 0.28 → 0.99 → 0.91 … down one pixel column — translucent dashes inside opaque water. `shoreBand()` (`packages/water/src/material.ts`, mirrored in the shader) now caps the widening at `max(foamWidth / 2, footprint / 4)`; test `shoreBand: a quad straddling a steep bank cannot turn deep water translucent` replays the measured column.
  2. The reflection was scaled by `coverage × reflShore` on top of the alpha fade, so partly covered rows showed the dark scattering body instead of the sky reflection. Fresnel does not depend on depth: the reflection is now `mix(body, reflection, F)` and the shoreline fades through alpha only.
  Also in the terrain (`packages/biomes/src/terrain-material.ts`): the bed under the first ~2 m of water was ~2 % of the beach's albedo (`wetBedColor × 0.26`, `underwaterBedDark` reaching 0.28 within 35 cm). Wet sediment is now 0.62 of dry, and the near-camera darkening rides the 0 … 1.5 m `submerge` ramp, so the partly covered rows reveal wet sand rather than a black strip.
  Evidence: before/after waterline crops `shots/p8-water/zcmp4.png` (top before, bottom after); full frames `fix4/v0-default.png` (default view, 23 m) and `fix4/v1-close.png` (2.6 m) in the agent's shot dir. 60 fps WebGPU at both views. Water tests 68/68 pass.
  Separate artifact found on the flat demo (`?surface=plane`) at 2.6 m: dark rims round the pale blobs of the screen-space reflection beside the moored boat. Hiding the boat or the prepass removes them; it is the SSR hit test on the hull, not shallow water. Filed as water #84.
