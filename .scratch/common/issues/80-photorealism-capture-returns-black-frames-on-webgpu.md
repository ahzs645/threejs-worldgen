# 80: `scripts/photorealism/capture.mjs` returns black frames for the vehicles scene on WebGPU

**Status:** resolved
**Blocked by:** None (can start immediately).

Found by the lander-screenshot work (scatter 28). Capturing the vehicles demo with `scripts/photorealism/capture.mjs`
in its WebGPU mode (one headless Chromium) returned all-black frames. Its WebGL mode captured the same scene correctly,
so the scatter 28 stills were taken on WebGL. The photorealism review loop then grades WebGPU pages from black images,
and the lander media can't show the WebGPU look.

**Root cause:** headless Chrome started for WebGPU (`--headless=new --disable-vulkan-surface --enable-unsafe-webgpu`,
no display) never composites a WebGPU canvas into CDP `Page.captureScreenshot`; the canvas area comes back black while
the canvas itself holds the rendered frame (`toDataURL` reads it fine). Not capture timing, not the scene: every
WebGPU page is black through CDP. `capture.mjs` used only the CDP screenshot. The same cause is behind water 86, where
harnesses that pick between the CDP image and a canvas readback by JPEG size picked the black CDP image.

**Fix:** `screenshotPage()` in `scripts/photorealism/capture.mjs` (exported). For WebGPU it reads the largest canvas back
in the page inside a `requestAnimationFrame`, captures the DOM on a transparent background with that canvas hidden,
and layers page background → canvas → DOM; WebGL keeps the plain CDP screenshot. `captureShot()` (every `--target`,
`--all` and `--thumbnails` run) and `.scratch/common/research/forest-baseline/forest-shot.mjs` both go through it.

## Acceptance

- [x] Repro: `capture.mjs` on the vehicles demo in WebGPU mode, black frame recorded with the command line used
- [x] Root cause named (capture timing before the first WebGPU present, canvas readback of a WebGPU canvas, or the
      scene itself)
- [x] WebGPU captures of the vehicles demo and one other demo are non-black and match what the live page shows
- [x] If the cause is in the capture script, every other caller of the same readback path is fixed too

## Comments

- **2026-12-08** — Coordinator: filed from the W2-B report (scatter 28 comment, line 62).
- **2026-12-08** — Repro: `node scripts/photorealism/capture.mjs --target vehicles --filter fg-gallery-overview
  --webgpu-all --concurrency 1 --base-url http://127.0.0.1:5263/demo/ --out-dir <shots>` → `[FAIL]
  vehicles/fg-gallery-overview (webgpu) 6 KB`, an all-black 1280×720 JPEG (6158 bytes), also after the built-in retry.
  A probe on the same page read the canvas back at mean luminance 112 while `Page.captureScreenshot` gave 3.9; the
  water page at 6 km gave 135.5 vs 3.9 (HUD on) and 135.6 vs 0 (`?clean`). Chrome flag variants (dropping
  `--disable-vulkan-surface`, `VulkanFromANGLE`/`DefaultANGLEVulkan`, `SkiaGraphite`) either stayed black or failed
  to start, so the fix is in the capture path, not the flags. A headed WebGPU Chrome on a real display composites the
  canvas normally. After the fix the same command gives `[OK] ... 135 KB`, and `--target water --filter
  env-coast-breeze --webgpu-all` gives `[OK] ... 222 KB`, both matching the live page. A matrix through
  `captureShots()` (water ground / 2.4 km / 6 km on WebGPU and WebGL, clean and with HUD, plus vehicles) gave 14 of 14
  non-black frames, WebGPU matching WebGL, HUD and panel overlays layered on top. `forest-shot.mjs --only gallery`
  still writes the composited frame. The agents' out-of-repo `demo-shot.mjs` harness has its own size-based pick and
  should import `screenshotPage` from `capture.mjs` too (see water 86).
- **2026-12-08** — Coordinator: the out-of-repo agent harness (`demo-shot.mjs`) had the same size-ratio choice. It now always takes the canvas readback in WebGPU mode and keeps the size test only for WebGL. Verified on `water/vanilla/water.html` (WebGPU, headless): a real frame with the HUD composited over it.
