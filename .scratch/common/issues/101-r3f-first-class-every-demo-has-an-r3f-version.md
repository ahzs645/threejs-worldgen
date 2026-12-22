# 101: React Three Fiber is the primary demo variant, and every demo has one

**Status:** in-progress
**Blocked by:** none
**Found:** 2026-12-10, user request (the viewer's React Three Fiber tab was greyed out on wave-function-collapse › grammar)
**Files:** `example/viewer/source.ts`, `example/viewer/viewer.tsx`, `example/<pkg>/react/*-r3f.{html,tsx}`, `example/<pkg>/shared/*`, `example/demos.html`, `landing/`

## Rule

React Three Fiber is the primary variant of every demo, and plain three.js is the secondary one. Every demo page has a
`<pkg>/react/<name>-r3f.html` version built on the package's `/react` entry. The viewer lists R3F first and opens R3F by
default. Logic the two variants share lives in `example/<pkg>/shared/`, as the crowd, fauna and heightfield demos already do.

## Demos without an R3F version (2026-12-10)

- [x] biomes › terrain (`biomes/vanilla/terrain.ts`)
- [x] scatter › scatter (`scatter/vanilla/scatter.ts`)
- [x] sky › sky (`sky/vanilla/sky.ts`)
- [x] water › water (`water/vanilla/water.ts`)
- [x] weathering › weathering (`weathering/vanilla/weathering.ts`)
- [x] wave-function-collapse › grammar (`wave-function-collapse/vanilla/grammar.ts`)
- [x] worldgen › gallery (`worldgen/vanilla/gallery.ts`)
- [x] worldgen › world (`world.html` → `worldgen/vanilla/world.ts`)

## Acceptance

- [x] Viewer: R3F tab first, R3F opens by default, the package and demo pickers and the play button prefer R3F
- [x] Viewer: a variant a demo lacks has a tooltip saying so instead of a silent grey tab
- [ ] Each demo above has an R3F page with the same scene, controls and HUD as its three.js page
- [x] `demos.html` (R3F button first, thumbnail opens R3F in the viewer), `landing/seo.mjs` and the README cards link the new R3F pages
- [ ] Checked by hand in a real GPU browser

## Comments

- 2026-12-10: The disabled tab on grammar wasn't a viewer bug: `example/wave-function-collapse/react/` has only `wfc` and
  `volume-editor`. The user said R3F should be first class and vanilla second, so every demo gets an R3F port.
- 2026-12-10: Ported by parallel agents. Each demo's scene now lives in `example/<pkg>/shared/*-scene.ts`, and the three.js
  page imports it from there. `water.panel.ts` and `world.panel.ts` moved to `shared/`. All the pages typecheck and load
  without module errors in headless Chromium. That Chromium has no GPU: its software WebGPU loses the device for the
  three.js pages as well, so no scene has been seen rendering yet. Known gaps:
  - `mount()` in `example/shared/r3f-shared.tsx` offers only reversed or logarithmic depth. The water and weathering
    plane views want the default depth, as on their three.js pages.
  - The R3F screenshot hook doesn't get the per-demo extras (water's `setPreset`, grammar's `{ model, sky }`).
  - The leva panels are flat, one folder per class, with no share-by-URL.
  - biomes' `?embed` (the landing hero) exists only on the three.js page.
  - world-r3f draws the shared imperative scene rather than the packages' `/react` components.
  - The water help text links "coast" and "planet" to the wrong URL params on both pages.
