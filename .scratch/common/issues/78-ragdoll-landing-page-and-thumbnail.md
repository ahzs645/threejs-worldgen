# 78: Ragdoll landing page and demo thumbnail

**Status:** resolved

**Blocked by:** None (can start immediately).

`threejs-ragdoll` (common 16) has two demo pages, an entry in `example/demos.html` and a row in the README docs map,
but no landing page under `landing/packages/` and no thumbnail. Its demos card shows no picture, and
`landing/readme-cards.mjs` fills a package README's demo-cards block only for packages with a landing page, so
`packages/ragdoll/README.md` has hand-written links instead (like threejs-particles).

- [x] `landing/packages/ragdoll.mjs` lander (pitch, demos, hero) and `ragdoll` in `ORDER` (landing/seo.mjs)
- [x] `landing/media/ragdoll/thumb.jpg` and hero, from the demo at rest and mid-fall; the demos card uses the thumb
- [x] `npm run readme:cards` writes the demo-cards block into `packages/ragdoll/README.md`; `npm run build:site` passes

## Comments

- **2026-12-08** — Added `landing/packages/ragdoll.mjs` (live; 6 feature rows: joint limits, motors, falls, contacts/piles, determinism, under characters and crowds) and `ragdoll` in `ORDER` after `fauna`, with RELATED and the homepage "Life and things" step in `landing/build.mjs`. Images captured from `ragdoll/vanilla/ragdoll.html?clean` with `scripts/photorealism/capture.mjs`: `landing/media/ragdoll/hero.jpg` (at rest, 1280×549, 124 KB), `thumb.jpg` (mid-fall, 1280×720 q82, 83 KB), `limits.jpg` (starfish pose at the limits, `debugLimits` red), `land.jpg`. All checked by eye. `example/demos.html` card uses the thumb; OG card `landing/media/og/ragdoll.jpg` generated. `npm run readme:cards` replaced the hand-written links in `packages/ragdoll/README.md` with the demo-cards block. `npm run build:site` passes (2288 pages, 0 errors) after fixing 20 pre-existing TypeDoc warnings in `packages/crowd/src/options.ts` and `packages/sky/src/{atmosphere,clouds}.ts`. Built lander, homepage card and demos card screenshotted in headless Chrome. Gates: `node --test landing/*.test.mjs` 13/13, typecheck, `npm test` 814/814, `check:options`, `check:manifests` all pass. Demo fps (headless WebGPU, 1280×720): 60.2 (p95 16.8 ms). The R3F page renders wrongly in headless WebGPU, so only vanilla shots are used: filed common 88.
