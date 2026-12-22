# 29: Complete demo index with particles & MPM sandboxes, activate world.html card & lighten OG scrim

**What to build:** Add all 5 `threejs-particles` / MPM sandboxes (vanilla + R3F) to `example/demos.html`, activate the `world.html` card (created by Wave 1 `worldgen #02`), update `threejs-fauna` copy to mention birds & world mode, replace `thumb: null` blanks (`world.html`, `gallery.html`), and soften the heavy dark left-half gradient scrim in `landing/og.mjs:79`.

**Priority:** P0
**Photorealism Audit:** `demos.html` & `landing/og.mjs` (`example/demos.html` / `landing/media/og/home.jpg`: 3.5/10)
**Parallel Wave:** Wave 2 (after `worldgen #02`)
**Blocked by:** worldgen #02 (`example/world.html` and `example/worldgen/vanilla/world.ts` must exist before removing placeholder badges and checking for zero 404s).
**Status:** resolved

- [x] `example/demos.html` lists `particles`, `mpm`, `mpm-snow`, `mpm-water`, and `mpm-lava` (vanilla + R3F links) with genuine non-blank thumbnails
- [x] `threejs-worldgen` (`world.html`) card links directly to active `world.html` (no dimmed "in progress" badge or placeholder redirect), `gallery.html` uses a captured thumbnail instead of `thumb: null`, and `threejs-fauna` description covers fish schools, birds & world rivers
- [x] `landing/og.mjs:79` replaces the aggressive left-half black scrim (`rgba(8,12,10,.92)` to `.70` across 50%) with a localized soft radial backdrop behind title text so left-side mosaic tiles read clearly
- [x] `npm run check:manifests`, `node landing/check.mjs`, and demo index browser check pass with zero broken thumbnails or 404s

## Owned Files (Disjoint Scope)
*Absorbs `example/demos.html` card activation from old `worldgen #02`; final `landing/media/og/home.jpg` mosaic rebuild & verification run in Wave 3 `common #30`.*
- `example/demos.html`
- `landing/og.mjs`

## Visual Defects / Root Cause
- `example/demos.html:37-66` omits all 5 `threejs-particles`/MPM sandboxes (`mpm-lava` and `mpm-water` are among the repo's highest-scoring non-planet demos), shows `thumb: null` / placeholder status for `world.html` and `gallery.html`, and labels `threejs-fauna` as `"Procedural fish schools"` only.
- `landing/og.mjs:79` covers the left 50% of `landing/media/og/home.jpg` with an opaque black fade, pairing dark half-obscured tiles with dated toy renders.

## Implementation
- `example/demos.html`: Add `particles`, `mpm`, `mpm-snow`, `mpm-water`, `mpm-lava` cards with vanilla + R3F URLs, activate `world.html` card (created in Wave 1 `worldgen #02`), update `fauna` summary, and wire thumbnails for `particles/*`, `world.html`, and `gallery.html`.
- `landing/og.mjs`: Narrow the title scrim strictly behind typography and point mosaic tiles at highest-photorealism demo shots (regenerated in Wave 3 `common #30`).

## Related
- #30, worldgen #02

## Comments

- **2026-12-08** — Reconciled against working tree (commit ff3ef14). Done: `example/demos.html:68-77` has the 5 particles/MPM cards, and all 10 vanilla and R3F pages exist. Their `landing/media/particles/*.jpg` thumbnails were viewed and none is blank. `example/demos.html:78-81` points the worldgen card at `world.html`, which is the real showcase (`example/world.html:91` loads `worldgen/vanilla/world.ts`), and the gallery card has `worldgen/gallery-thumb.jpg`. `example/demos.html:60-61` describes fish, birds and world rivers. `landing/og.mjs:120` makes `mosaic()` use a soft radial scrim behind the title. Remaining: `npm run check:manifests`, `node landing/check.mjs` and the demo-index browser 404 check were not re-run here, so the last box stays open.
- **2026-12-08** — Ran the last box's checks; nothing needed fixing. `npm run check:manifests` exits 0 and every package is ok. `npm run build:site`, which ends with `node landing/check.mjs`, exits 0 with `check: 2121 pages, 98290 internal links, 2116 sitemap URLs, 0 errors`. For the demo-index browser check, headless Chrome loaded `demos.html`, forced every lazy thumbnail to load, fetched every same-origin card link and recorded every network response of 400 or above. On the built `site/` (served statically) it found 22 cards, 22 thumbnails, 0 broken, 36 links all 200, 0 network 4xx, 0 console errors and 0 dimmed cards, and every thumbnail was visibly non-blank in the full-page capture. On the dev server (`vite example`) the result was the same except for one `404 /favicon.ico`. That is Chrome's automatic favicon request: the source `example/demos.html` has no `<link rel="icon">`, and `build:site` injects `../favicon.svg` (`site/demo/demos.html:27`), so the deployed page does not hit it.
