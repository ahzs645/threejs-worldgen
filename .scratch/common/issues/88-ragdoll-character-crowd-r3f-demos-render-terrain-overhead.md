# 88: Ragdoll, character and crowd R3F demos draw the planet terrain overhead and black ground

**Status:** resolved

**Blocked by:** None (can start immediately).

Found while capturing landing images for common 78, 82 and 85. On WebGPU, the React Three Fiber demos
`ragdoll/react/ragdoll-r3f.html`, `character/react/character-r3f.html` and `crowd/react/crowd-r3f.html` show the
globe's terrain as a dome *above* the camera, with sky between it and the horizon. Everything below the horizon is
near-black. The figures, balls, crates and agents still render and are lit. The vanilla pages render the same scene
correctly.

All three call `createGlobeWorld({ seed: 11 })` and mount with `far: 350_000`. `fauna-r3f` and `city-r3f` use the
same far plane and the same globe helper and render correctly, so depth range is unlikely to be the cause. The
camera (or the local ground the bodies stand on) probably sits below the globe surface, or the scene's up axis is
flipped in these three pages. Seen in headless Chrome (`scripts/photorealism/capture.mjs`, `?clean`, 1280×720).
It has not yet been checked in a headed browser or on WebGL.

The landers for these packages use vanilla-page images only, so they are not affected.

- [x] Reproduce in a headed browser on WebGPU and WebGL; note which backends are affected
- [x] Find what these three pages do differently from `fauna-r3f` (camera start, ground height, globe frame)
- [x] Fix it so each R3F page matches its vanilla page from the same seed and camera; screenshot all three

## Comments

- **2026-12-08** — Filed from common 78/82/85. Contact sheet of the three R3F pages next to `fauna-r3f` was kept in
  the capture scratch directory (not committed).
- **2026-12-09** — Reproduced on both WebGPU and WebGL (both headless and headed Chrome). Root cause was two interacting
  bugs in the shared R3F/capture path:
  1. `<DemoWorld>` (`example/shared/demo-world-r3f.tsx`) allowed R3F's render loop to render the half-built scene while
     `createDemoWorld()` was still awaiting `Sky.create`, `warmTerrainAsync`, `Ocean.create` and `Rivers.create`. At that
     point `Sky.create` had added the planet dome with `EQUINOX_DATE` at the north pole (0° twilight sun → dark olive
     sky dome overhead + near-black local terrain), while `scene.fogNode` still used the initial daytime `uSunDir`
     (bright blue-white fogged mountain band between the dark ground and dark sky dome), and `setGlobeSkySun` /
     `syncGlobeTerrain` had not run yet. Vanilla pages never showed this because they `await createDemoWorld()` before
     starting `setAnimationLoop`.
  2. Unlike `fauna-r3f` (`'loading coastal flora…'`) and `city-r3f` (`'generating…'`), `ragdoll-r3f`, `character-r3f`
     and `crowd-r3f` wrote non-ellipsis `#hud` text immediately while `#demo-loader` was hidden by `?clean`. Because
     `scripts/photorealism/capture.mjs` only checked `#hud` for a trailing ellipsis, it exited its wait early and
     captured the half-built scene mid-load.
  Fixed in `example/shared/demo-world-r3f.tsx` (mount a positive-priority `<HoldRender />` while `!handle` so R3F skips
  rendering until `createDemoWorld` resolves) and `scripts/photorealism/capture.mjs` (also wait on
  `'demoLoading' in document.body.dataset`). Verified before/after screenshots for all three R3F demos against their
  vanilla counterparts on WebGPU (0 console/page errors; no half-built frames on 1s–8s timeline).
