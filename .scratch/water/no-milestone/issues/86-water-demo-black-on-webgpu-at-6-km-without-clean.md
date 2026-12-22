# 86: Water demo frame is black on WebGPU at 6 km unless `?clean`

**Status:** resolved

**Blocked by:** None

`water/vanilla/water.html` on WebGPU, camera at the default coast site pulled back to 7.2 km
(`__DEMO_SHOT__.controls.lookAt(controls.origin.slice(), 7200, { elevation: 1 })`, about 6.1 km up), renders an
all-black canvas (mean luminance 0.4 of 255) while the HUD keeps updating at 60 fps with no console errors. The same
view renders normally with `?webgl` (mean 138) and with `?clean` on WebGPU (mean 139); 2.4 km renders normally without
`?clean`. `?clean` only hides UI chrome with CSS (`example/shared/demo-shot.ts:50`), so the trigger is something the
visible chrome or its readbacks change.

**Root cause (not the page):** the page renders the 6 km view on WebGPU with or without `?clean`; the black frame came
from the headless capture, same cause as common 80. Headless Chrome started for WebGPU (`--disable-vulkan-surface`)
never composites a WebGPU canvas into CDP `Page.captureScreenshot`, so the CDP image is black wherever the canvas is.
The capture harness then chose between the CDP image and a `toDataURL` readback by size (readback only if its JPEG is
more than 1.35× the CDP JPEG). At 6 km the cloud-covered frame is smooth and compresses to about 21 KB, while the CDP
image with the HUD and panel text is about 38 KB, so the black CDP image won. `?clean` shrinks the CDP image to 6 KB, so
the readback won; at 2.4 km and on the ground the frame has more detail and a bigger JPEG, so the readback won there
too. Fixed once in `screenshotPage()` (`scripts/photorealism/capture.mjs`), which always layers the canvas readback
under the DOM for WebGPU.

- [x] Find what differs between the chrome-on and chrome-off WebGPU frame at 6 km and fix it at the root
- [x] `water.html` without `?clean` renders the 6 km coast view on WebGPU, checked in a headed capture

## Comments

- **2026-12-08** — Found while capturing common 05 (aerial ground detail). Black in 5 of 5 headless WebGPU loads
  this session, with and without the common 05 shader change, so it is not caused by it. An earlier capture the
  same day with the same water and terrain shader code rendered this view, so it may depend on GPU state.
- **2026-12-08** — Triaged and fixed with common 80 (same cause). Headless probe at 6 km, chrome on: canvas readback
  mean luminance 135.5, CDP screenshot 3.9 (HUD text only), JPEGs 21.3 KB vs 37.6 KB; with `?clean`: 135.6 vs 0,
  21.4 KB vs 6.2 KB. A headed WebGPU Chrome on the real display (no `--disable-vulkan-surface`) composites the 6 km
  coast view with the HUD and panel on top through plain CDP. After the fix, `captureShots()` with the HUD visible
  gives the 6 km view on WebGPU matching `?webgl` (both ~47.6 KB, same clouds and coast), and the ground, 2.4 km and
  6 km views are non-black on WebGPU and WebGL, clean and with the HUD (14 of 14 frames). No page or shader change.
  The "earlier capture rendered this view" note fits too: the pick flipped with how well that frame's clouds
  compressed. The agents' out-of-repo `demo-shot.mjs` harness still has the size-based pick; it should call the
  exported `screenshotPage` instead.
