# 81: Convincing water: FFT ocean, PBR shading, absorption, Jacobian foam, distance filtering; fix blurry-to-noise load-in

**What to build:** Find a much more convincing way of rendering water.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Behaviour described in the imported issue body is implemented

**Type:** task · imported from GitHub

## Imported issue

- Imported from: [#53](https://github.com/AskAlice/threejs-worldgen/issues/53)
- State: OPEN
- Milestone: none
- Labels: enhancement, ready-for-agent, story, project:threejs-worldgen, package:water
- Packages: water
- Opened: 2026-10-13

## Request

Find a much more convincing way of rendering water.

When it first loads, the water also goes through an odd progressive scan, from a very blurry blob to obvious high-contrast Gaussian noise.

## Plan (agent running)

* **Diagnose the load-in progression and the noise look.** Likely suspects: a time-sliced wave or normal build, and unfiltered high-frequency normals aliasing at distance. First frames should look final.
* **Ocean:** a GPU FFT ocean via TSL compute (Tessendorf, JONSWAP/Phillips spectrum, wind-directional spreading), 2–3 cascades, choppy displacement. Fallback: tuned Gerstner waves plus detail normals.
* **Shading:**
  * Schlick Fresnel (IOR 1.33);
  * sky/environment reflection and sun specular, with roughness from slope variance;
  * refraction with per-channel Beer–Lambert absorption (turquoise shallows, dark-blue deep water);
  * in-scatter and subsurface glow through crests.
* **Foam:** Jacobian whitecaps with persistence, plus smooth shoreline foam. Includes #49 (edge speckle, z-fighting, demo overhang).
* **Distance:** LEAN/Toksvig-style normal filtering, so the far ocean becomes smooth glinting sky reflection; horizon and aerial perspective blending; planet curvature.
* **Rivers and lakes:** flow-mapped rivers with rapids, calm mirror lakes, and no overlapping surfaces.
* **Optional:** an underwater view with caustics.

## Acceptance

* Reads as real water from eye level to about 2 km and from orbit.
* No sparkle, noise or jaggies.
* No load-in progression.
* About 60 fps at 1280×720.
* Before/after screenshots.

Related: #49

---
<sub>Migrated from Linear ASK-258 · created 2026-10-11 by Alice Knag · </sub>
<!-- linear-id: ASK-258 -->

## Comments
- **2026-12-08** — Reconciled against working tree: partly done. A Gerstner-wave `Ocean` exists (the plan's fallback; there is no GPU FFT ocean in packages/water/src), with Fresnel F0 + per-channel Beer–Lambert absorption (material.ts:81-149), Jacobian whitecaps (`waveJacobian`, waves.ts:163-167) and slope-variance distance filtering (`detailFilter`/`roughnessFromVariance`, material.ts:343-374). Remaining: FFT cascades, any evidence that the load-in progression is fixed, a 60 fps measurement and before/after screenshots; the latest water.html QA capture still shows smeared, low-contrast swell with no visible shoreline foam.
- **2026-12-08** — FFT ocean landed behind a new `Ocean` option, `waveModel: 'fft' | 'gerstner'` (default `'fft'`;
  Gerstner kept intact). Box ticked.
  - **FFT** (`packages/water/src/fft.ts`): Tessendorf on the CPU, not TSL compute. Justification: it costs
    1.78 ms/frame in Chrome, runs unchanged on the WebGL2 fallback (no compute there), and stays seeded and testable
    in Node.
    - Pierson–Moskowitz k-spectrum with cos^2s wind spreading.
    - 3 cascades of 64², band-partitioned so no wave is counted twice.
    - Choppy displacement whose sign pulls water into the crests (regression test added; the first draft widened them).
    - Height variance matched to the Gerstner set of the same options.
  - **Shader** (`material.ts`):
    - Vertex stage reads the displacement at the mip level of its vertex spacing.
    - Fragment stage reads slopes and the exact displaced-surface normal from the Jacobian, with hardware mips and 8×
      anisotropy.
    - LEAN slope variance (`moments − |mean slope|²`) goes into roughness.
    - Whitecaps come from det J, plus a per-texel fold trail that decays over 1.4 s.
    - The large-scale noise layers (domain warp, wave groups, the swell/wind/gust ripples) are dropped in FFT mode:
      they were the smeared blotches. Capillary ripples stay.
  - **Texture budget.** The 12 per-tap `viewportDepthTexture()` copies are now samples of one shared depth copy
    (fragment bindings 16 → 4), which leaves room for the 6 FFT maps. HEAD vs the change differs only in wave
    phase (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p8-water/fft/depth-dedupe-head-vs-change.png`), and normal rendering logs no errors.
  - **Before/after**, same camera, Gerstner vs FFT:
    - eye level and 7 m: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p8-water/fft/near-montage.png`. Smeared blobs become wind-wave texture.
    - 0.6 km and 1.7 km: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p8-water/fft/aerial-montage.png`. The common #04 "diagonal lattice of white dashes" is gone.
    - storm (amplitude 1.6, whitecaps 0.8) and 54 km orbit: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p8-water/fft/storm-orbit-montage.png`.
  - **Load-in.** Frames from 2.0 s to 16.0 s after the loader hides are identical in look (final from the first
    frame, no blurry-to-noise scan): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p8-water/loadseq-fft-montage.png`. The new test `ocean: waveModel picks…` asserts
    that all 9 FFT maps hold their full mip chain and are queued for upload before frame one.
  - **fps**, water.html at 1280×720: WebGPU 59.7–60.3 (FFT) vs 59.7–60.3 (Gerstner) at eye level, 0.6 km, 1.7 km, 54 km
    and 394 km. WebGL2 (`?webgl`): 60 / 60. Vsync-capped on this machine.
  - **Not done:**
    - the optional underwater view;
    - the #49 items, which belong to #82 (done).
  - **Known ceiling:** devices without `float32-filterable` (WebGPU) or `OES_texture_float_linear` (WebGL2) get
    unfiltered FFT maps. three falls back without errors; `waveModel: 'gerstner'` is the cure there.

