# 03: Fauna demo silently runs WebGL2 when the first WebGPU adapter request returns null

**Status:** resolved

**Blocked by:** None (can start immediately).

`example/fauna/vanilla/fauna.ts` built `new THREE.WebGPURenderer({ forceWebGL: params.has('webgl') })` without first
calling `detectWebGPU`. three's `WebGPUBackend.init` makes one `navigator.gpu.requestAdapter()` call. If that returns
`null`, three warns `WebGPU is not available, running under WebGL2 backend.` and keeps running on WebGL2. On a busy GPU,
the first adapter request in a fresh headless Chrome page returns `null`, and a request ~100 ms later succeeds.

Other demos survive because they call `detectWebGPU` (`example/shared/demo-world-config.ts`), which retries a cold-start
`null` adapter and warms it up first. The fauna page was the only vanilla demo that skipped it. As a result, every
headless "WebGPU" measurement of `fauna.html` and `fauna.html?world` could actually have been WebGL2. The harness
printed backend `unknown`, because the page did not expose `renderer`.

- [x] The fauna demo picks its backend through `detectWebGPU(params)`, as biomes and city do, so a cold-start `null`
  adapter no longer drops it to WebGL2
- [x] `renderer` is exposed on `globalThis` in `?world`, so the harness and probes can read the backend

## Related

- grass no-milestone #05 (fauna `?world` fps). Found while measuring it.

## Comments

- **2026-12-08** — Found while measuring grass #05. The probe wrapped `GPU.prototype.requestAdapter` before the page
  loaded. On fauna, the only call (`{featureLevel:'compatibility'}`) returned `null` and three fell back. On scatter, the
  first call (`detectWebGPU`) returned `null`, its retry 100 ms later returned an adapter, and three then got WebGPU.
  After the fix, `fauna.html?world` reports `WebGPUBackend` and timestamp queries in the same headless setup.
