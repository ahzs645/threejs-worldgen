# 90: Ocean occlusion query left open across a framebuffer copy drops the frame (three r186 WebGPU)

**Status:** ready-for-human
**Blocked by:** None (can start immediately)

From [common 107](../../../common/issues/107-per-frame-writetexture-stalls-in-render.md). `Ocean` sets
`object.occlusionTest` so it can pause the visual FFT while all of the sea is hidden (`stats.occluded`). three
r186's `WebGPUBackend` begins an object's occlusion query at its draw and ends it only at the next object's draw or
at `finishRender`. `copyFramebufferToTexture` (any later material that samples the viewport, e.g. river refraction)
calls `currentPass.end()` with that query still open. WebGPU rejects this, the command buffer is invalid and the frame
is lost: the gallery showed a flat green screen. The query then reads 0 samples, so the ocean also looks hidden.

Workaround in `packages/water/src/ocean.ts` (`endOcclusionQuery`): the ocean's `onAfterRender` ends its own query
right after the draw (WebGPU backend only; it touches backend data, so guarded).

## Acceptance

- [x] Gallery renders normally with the ocean's occlusion query on (WebGPU), and no WebGPU validation warning
- [ ] Report upstream to three.js (end an active occlusion query before `copyFramebufferToTexture` ends the pass)
- [ ] Remove `endOcclusionQuery` once a three release closes the query itself

## Comments

- **2026-12-13** — Workaround landed with the occlusion pause (common 107). Gallery with the query on renders the
  same frame as with it off (headless WebGPU readback, `shots/occab_worldgen_vanilla_gallery_html.jpg` in the 107 shot
  folder), and the console shows no WebGPU validation message. The queries themselves cost nothing measurable: gallery
  42.7 fps with them vs 42.6 fps with them off and the FFT stopped (uncapped, load 20–22). Left for a human: the
  upstream three.js report (outward-facing), then removing `endOcclusionQuery` once a release closes the query itself.
