# 03: White dithered patches on the sky demo's coastal terrain

**What to build:** Find and remove the white, stippled patches that appear on the grass in the sky demo's 1 km view.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Sky demo (`example/sky/vanilla/sky.html`), dolly out to about 1 km: no white speckled patches on the terrain, with clouds on or off
- [x] Before/after capture of the same view
- [x] From under the cloud deck, a view ray that hits the planet draws no cloud, even with the cloud dome's depth test off
- [x] With a logarithmic depth buffer, far-dome materials (clouds, stars, shooting stars, sky dome) write depth from the dome direction, not from three's clip-space rebuild; other depth modes write no fragment depth

## Notes

* Seen while capturing common #02. The view is 1 km out along the start view (camera about 200 m up), headless Chrome, WebGPU.
* The patches are white and dithered. Some are leaf-shaped, up to about a tenth of the frame. Their shape and position change between frames and loads.
* They are not cloud-driven. They show with `systemSize` 0 and 45 km in the same session, and the demo spawns nothing from cloud cover.
* Root cause (2026-12-08): the low cloud deck, in two parts.
  * From under the deck (base 1000 m, camera 200 m) a downward ray's only slab crossing is on the far side of the
    planet. The march clipped at the planet only when the planet lay past the slab start, so it marched those far-side
    clouds and relied on the depth test to hide them behind the ground.
  * The depth test leaked. The demo uses a logarithmic depth buffer, and three writes log depth from `positionView`,
    which for a `vertexNode` material it rebuilds per fragment as P⁻¹·clip. The cloud dome sits at 0.98 × far, and
    here far is 4.06e8 m over a 17.6 m near plane, so that rebuild cancels to float32 noise. The noise differs per
    dome triangle, which gives the stippled fill and the straight, leaf-like edges.
  * Not the suspects: hiding ocean, rivers, grass, scatter or terrain detail (snow off, `splat` debug view) left the
    patches in place; hiding the `Clouds` mesh removed them.

## Comments
- **2026-12-08** — Triaged, root-caused and fixed (sky).
  - **Repro:** 1 km dolly along the start view (camera −1016, 197, −806). Every frame showed one or two
    stippled pale patches on the grass plus speckle on the far shore below the horizon:
    `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3e-sky-particles/sky__vanilla__sky.html-1km-before-f0.png`.
  - **Bisect (one session, same view):** hiding ocean, rivers, grass or scatter left the patches. The terrain `splat`
    debug view and snow off left them too. Hiding the sky's `Clouds` mesh removed them. With the cloud depth test
    off, wide pale cloud blobs covered the ground: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3e-sky-particles/f-noDepthTest.png`.
  - **Fix 1:** the march now ends wherever the planet is hit ahead of the camera
    (`packages/sky/src/clouds.ts`, `end = … min(end, tPlanetNear)`). Downward rays from under the deck now march
    nothing, which also skips the march on every ground pixel. With depth test off there is no cloud on the ground:
    `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3e-sky-particles/g-after-noDepthTest.png`.
  - **Fix 2:** new `FarDomeMaterial` (`packages/sky/src/atmosphere.ts`) for every far-dome material: sky dome,
    orbital atmosphere, stars, shooting stars and both cloud materials. Under a logarithmic depth buffer it writes
    log depth from a varying with the dome direction's exact view depth. Standard and reversed depth keep the
    hardware depth, and with it early-z for the cloud march. Test `far-dome depth comes from the dome direction under
    a logarithmic depth buffer (sky #03)` (`packages/sky/test/atmosphere.test.ts`) builds the WGSL shaders for clouds
    and stars. Under log depth it requires a depth write that does not use `cameraProjectionMatrixInverse`. Without log
    depth it requires no `frag_depth`. It failed before the fix.
  - **After:** four frames 700 ms apart, then `systemSize` 0, all clean, including the horizon:
    `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3e-sky-particles/g-after-f0.png`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3e-sky-particles/g-after-sys0.png`.
  - **fps** (headless WebGPU, shared GPU, two runs each): ground 34.7 / 30.7 → 40.0 / 30.4; 1 km 49.9 / 60.1 → 60.1 / 60.1.
  - Same rebuild exists for `solar-system.ts` and `shells.ts`. Their `vertexNode` world positions sit well inside
    the far plane, so the error stays small there. Left as is.
