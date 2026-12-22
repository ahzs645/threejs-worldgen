# 85: Crowd landing page and demo thumbnail

**Status:** resolved

**Blocked by:** None (can start immediately).

`threejs-crowd` (common 18) has two demo pages, an entry in `example/demos.html`, `landing/seo.mjs` demo entries and
a row in the README docs map, but no landing page under `landing/packages/` and no thumbnail. This is the same gap
as `threejs-character` (common 82) and `threejs-ragdoll` (common 78). `packages/crowd/README.md` has hand-written
links.

- [x] `landing/packages/crowd.mjs` lander (pitch, demos, hero) and `crowd` in `ORDER` (landing/seo.mjs)
- [x] `landing/media/crowd/thumb.jpg` and hero, from the demo running with a ball mid-crowd; the demos card uses it
- [x] `npm run readme:cards` writes the demo-cards block into `packages/crowd/README.md`; `npm run build:site`
      passes

## Comments

- **2026-12-08** — Added `landing/packages/crowd.mjs` (live; rows: ORCA steering, capped knock-downs, LOD and instancing, seeded spawns and routes, planned GPU agents) and `crowd` in `ORDER`, with RELATED and the homepage pipeline step. Images from `crowd/vanilla/crowd.html?clean`: `landing/media/crowd/hero.jpg` (1280×549, 130 KB), `thumb.jpg` (heavy ball mid-crowd, 1280×720 q82, 95 KB), `top.jpg`, `pile.jpg`. All checked by eye. `example/demos.html` card uses the thumb; OG card generated. `npm run readme:cards` wrote the demo-cards block into `packages/crowd/README.md`. Fixed the `{@link Crowd.focus}` TypeDoc warnings in `packages/crowd/src/options.ts` (they resolved to the React `Crowd`). `npm run build:site` passes (2288 pages, 0 errors). Same gates as common 78, all green. Demo fps: 57.9 (p95 16.8 ms). R3F page bug filed as common 88.
