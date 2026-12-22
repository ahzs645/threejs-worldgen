# 61: City demos run out of GPU memory after about a minute

**Status:** resolved
**Blocked by:** None (can start immediately).

Found while verifying [common 131](../../../common/issues/131-webgpu-demo-world-pages-draw-nothing-multisampled-depth-binding.md)
(headless WebGPU, RTX 3070 8 GB, after `270c37be`). Once the multisampled-depth errors were gone, both
`city/vanilla/city.html` and `city/react/city-r3f.html` hit `VK_ERROR_OUT_OF_DEVICE_MEMORY` about 60 s after load
with the camera standing still. Other demo-world pages (scatter, heightfield, world, water, sky) ran for 30 s+ without
it, so something city-specific allocates GPU memory every frame or keeps re-creating resources (suspects: GD module
building textures/geometry re-created on re-placement, network ribbon/pylon rebuilds from common 122, per-frame render
targets). Not yet measured on WebGL2.

## Acceptance

- [x] Both city pages run 5 minutes on WebGPU with flat GPU memory (record `renderer.info.memory` and the gate's GPU MB
      every 10 s) and no device-lost / out-of-memory errors
- [x] The leaking allocation is named (file:line) and freed or reused; a test or scripted check guards it
- [x] `?webgl` checked the same way

## Comments

- **2026-12-13** — Filed by the forest coordinator from the common 131 fix report (noted there on main; no ticket existed).
- **2026-12-13** — Likely already fixed by `d4e264d1` (common 134; the 131 note that prompted this ticket was written
  before it and didn't link it). Cause found there: serving `assets/glb/` switches the city's Blender buildings to GD
  module GLBs, which reference 552 texture files 4309 times, and GLTFLoader uploaded a texture per GLB. A/B on
  `7d2d26a2`: city-r3f without `glb/` passed (49 fps, 0 errors); with it, `VK_ERROR_OUT_OF_DEVICE_MEMORY` and ~39k
  errors about 60 s in, GPU memory of the page's process climbing ~170 MB/s to 7.3 GB. `shareModuleTextures`
  (`packages/city/src/gd-building-three.ts`) keeps one texture per file, sampler and transform; after it both city
  pages logged 0 errors over ~70 s. The 5-minute flat-memory soak this ticket asks for is queued on the GPU lock.
- **2026-12-13** — Soak attempts on `a1196ea9` never reached the memory part: both pages block their main thread for 60 s+
  on load (filed as [city 62](62-city-demos-block-the-main-thread-on-load.md)). Blocked on it.
- **2026-12-13** — Unblocked: 62 was a harness artifact (an orphaned dev server), not the pages. Soak re-queued.
- **2026-12-13** — Correction: 62 wasn't the orphan server either; my harness's 60 s evaluate timeout cut every
  measure of 60 s or more (see 62). This soak held each page open in headless Chrome directly instead.
- **2026-12-13** — WebGPU soak on `e6e4c0ed` (RTX 3070, headless Chrome, 330 s per page, the page's GPU process memory
  from `nvidia-smi` every 5 s; `renderer.info.memory` not recorded): `city-r3f.html` 109 MiB at 5 s, 2245 MiB at 55 s,
  2619 MiB at 85 s, then flat at 2619 MiB to 330 s; `city.html` 195 → 1580 → 2563 MiB at 85 s, then flat to 330 s. No
  out-of-memory, device-lost or WebGPU errors in either console. The leak was one GPU texture per GLB for texture files
  the module GLBs share; `shareModuleTextures` (`packages/city/src/gd-building-three.ts:311`, called from
  `loadGdBuildingAssets`) keeps one per file, sampler and transform. Guard: `packages/city/test/gd-module-textures.test.ts`
  (fails with the call removed). Logs: `~/.cache/threejs-worldgen-coord/city61/hold/`. `?webgl` soak queued.
- **2026-12-13** — `?webgl` soak on `3f1aac7a`, same method: `city-r3f.html` 200 MiB at 30 s, 1879 MiB at 90 s,
  then 1882 MiB to 330 s; `city.html` 682 → 1832 MiB at 60 s, then 1835 MiB to 330 s. No context loss or
  out-of-memory; the only GL messages are "GPU stall due to ReadPixels" performance notes. Logs:
  `~/.cache/threejs-worldgen-coord/city61/hold-webgl/`. All boxes pass; resolved.
