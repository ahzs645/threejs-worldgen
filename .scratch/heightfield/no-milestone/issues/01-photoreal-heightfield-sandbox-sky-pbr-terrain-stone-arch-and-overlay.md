# 01: Upgrade heightfield sandbox with SkyMesh IBL, shadows, triplanar PBR terrain, stone arch & survey overlay

**What to build:** Transform `example/heightfield/` from an unlit floating `#7d8659` slab with raw box/torus primitives and 9,216 neon spheres into a sunlit highland valley with `SkyMesh`, PMREM IBL, shadows, horizon skirt, geological micro-relief, a weathered masonry arch bridge, clean contour survey overlay, and `landing/packages/heightfield.mjs` card metadata wired to heightfield shots.

**Priority:** P0
**Photorealism Audit:** `threejs-heightfield` (`heightfield.ts`: 2.0/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately; fresh JPEG recaptures run in Wave 3 `common #30`).
**Status:** resolved

- [x] Both `example/heightfield/vanilla/heightfield.ts` and `example/heightfield/react/heightfield-r3f.tsx` render with physical `SkyMesh`, PMREM IBL, directional cast/receive shadows, aerial haze, and a surrounding terrain skirt (no floating square slab in `#9cb8cc` void)
- [x] `heightfield-scene.ts` enriches `hills()` with ridged-fBm rock detail, uses TSL slope-driven triplanar PBR terrain (meadow flats, stratified cliff faces, damp hollows, micro-normals/roughness), and replaces bare `BoxGeometry`/`TorusGeometry` with a weathered stone masonry arch bridge + rock outcrop
- [x] Surface survey visualization defaults to clean terrain-projected elevation contours + translucent slope heatmap + surface-aligned ray-hit reticle (preserving the 9,216 spheres as an optional `markers` toggle so `check:options` passes 100%)
- [x] `landing/packages/heightfield.mjs` stops referencing borrowed `threejs-grass` (`terrain.jpg`) metadata/captions and points cleanly to heightfield captures (`prove-heightfield` & `check:options` pass)

## Owned Files (Disjoint Scope)
*Actual `landing/media/heightfield/*.jpg` and `landing/media/og/heightfield.jpg` binary recaptures run in Wave 3 `common #30`.*
- `example/heightfield/shared/heightfield-scene.ts`
- `example/heightfield/vanilla/heightfield.ts`
- `example/heightfield/react/heightfield-r3f.tsx`
- `landing/packages/heightfield.mjs`

## Visual Defects / Root Cause
- `example/heightfield/shared/heightfield-scene.ts:11-28` pairs smooth analytical sine hills and bare `BoxGeometry`/`TorusGeometry` with solid `#7d8659` ground, floating `+0.3 m` neon-HSL debug spheres, zero shadows, flat `#9cb8cc` background, and zero environment lighting.
- `landing/packages/heightfield.mjs:18-24` borrows `terrain.jpg` / Grass assets for heightfield cards.

## Implementation
- `example/heightfield/shared/heightfield-scene.ts`: Enrich `hills()` with multi-octave ridged fBm (preserving steep cliff crest at `x = 30`); build weathered masonry stone arch & rock outcrop geometry + triplanar PBR terrain/masonry TSL materials; add projected contour + slope heatmap overlay alongside optional point markers.
- `example/heightfield/vanilla/heightfield.ts` & `react/heightfield-r3f.tsx`: Enable shadows, adopt outdoor sky + PMREM IBL + horizon skirt.
- `landing/packages/heightfield.mjs`: Update heightfield gallery/OG card references to dedicated `heightfield/*` image paths (populated/recaptured in Wave 3 `common #30`).

## Related
- common #30 (Wave 3 landing media recapture)

## Comments

- **2026-12-08** — Reconciled against working tree: done: both sandboxes run on DemoWorld with threejs-sky, sky PMREM env, shadows, fog haze and `createHorizonSkirt` (vanilla heightfield.ts:35-55, r3f heightfield-r3f.tsx:292-310, heightfield-scene.ts:402). `hills()` uses ridged fBm (heightfield-scene.ts:130, :220) with triplanar PBR terrain (:825), a masonry arch bridge (:1115) and an outcrop (:1564). The survey defaults to contours + heatmap + reticle, with `markers: false` / `markerGrid: 96` as a toggle (heightfield.ts:94-97); `check:options` exits 0 with heightfield ✓. Remaining: landing/packages/heightfield.mjs now points only at heightfield/* (commit e017920), but the `prove-heightfield` gate is unverified and only heightfield/thumb.jpg exists on disk (the recaptures belong to Wave 3).
- **2026-12-08** — Closed the last box. The 7 images `landing/packages/heightfield.mjs` names (hero, bake, contours, function, slope, raycast, r3f) were missing from disk, so `build:site` would warn about them. They are now captured from the sandboxes at `landing/media/heightfield/` (dev server, headless Chrome on WebGPU, canvas readback). The `?clean` chrome-free mode was used for hero/bake/contours/function/slope. Panel state went through the URL hash (`sandbox/view`: `source: function`, contours or heatmap off), and framing through `__DEMO_SHOT__.setCamera`. `raycast.jpg` keeps the HUD and moves the pointer onto the bridge deck: the HUD reads `hit (-7.0, 8.32, -40.0) · slope 0.19`. `r3f.jpg` keeps the leva panel. The sizes match the other landers (hero 1280×549, features 1152×720, 140–177 KB). `landing/media/og/heightfield.jpg` was re-rendered from the new hero with `node landing/og.mjs`, and only that og file was kept. The stale "populated in Wave 3" header comment in `heightfield.mjs` is fixed. Evidence: in `prove-heightfield`, `checks.sh heightfield` gives 11/11 tests and "exports: 6, none removed". Vanilla runs at 59.9 fps and R3F at 60 fps (p95 16.7 ms), with 0 console errors on either. `check:options` exits 0 with heightfield ✓ ×6. `npm run build:site` gives `check: 2121 pages, 98290 internal links, 2116 sitemap URLs, 0 errors` with no `warning:` lines. All 8 `media/heightfield/*.jpg` files return 200 from the built site.
