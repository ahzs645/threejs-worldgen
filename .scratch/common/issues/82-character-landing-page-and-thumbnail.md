# 82: Character landing page and demo thumbnail

**Status:** resolved

**Blocked by:** None (can start immediately).

`threejs-character` (common 17) has two demo pages, an entry in `example/demos.html`, `landing/seo.mjs` demo
entries and a row in the README docs map, but no landing page under `landing/packages/` and no thumbnail, the same
as `threejs-ragdoll` (common 78). `packages/character/README.md` has hand-written links.

- [x] `landing/packages/character.mjs` lander (pitch, demos, hero) and `character` in `ORDER` (landing/seo.mjs)
- [x] `landing/media/character/thumb.jpg` and hero, from the demo running and mid-knockdown; the demos card uses it
- [x] `npm run readme:cards` writes the demo-cards block into `packages/character/README.md`; `npm run build:site`
      passes

## Comments

- **2026-12-08** — Added `landing/packages/character.mjs` (live; rows: state machine and blend tree, JSON triggers, knock-downs, getting up, determinism, planned skinned meshes) and `character` in `ORDER`, with RELATED and the homepage pipeline step. Images from `character/vanilla/character.html?clean`: `landing/media/character/hero.jpg` (striding, 1280×549, 142 KB), `thumb.jpg` (mid-knockdown by a heavy ball, 1280×720 q82, 93 KB), `walk.jpg`, `protect.jpg`, `getup.jpg`. All checked by eye. `example/demos.html` card uses the thumb; OG card generated. `npm run readme:cards` wrote the demo-cards block into `packages/character/README.md`. `npm run build:site` passes (2288 pages, 0 errors). Same gates as common 78, all green. Demo fps: 59.8 (p95 16.8 ms). R3F page bug filed as common 88.
