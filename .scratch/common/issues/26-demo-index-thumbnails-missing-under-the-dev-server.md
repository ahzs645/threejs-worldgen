# 26: Demo index thumbnails missing under the dev server

**What to build:** `example/demos.html` shows a plain tile instead of a thumbnail on every card when served by
`npm run dev` (http://localhost:8460/demos.html). The thumbnails point at `../media/<pkg>/thumb.jpg`, which the built
site serves from `site/media/` (copied from `landing/media/` and `media/` by `landing/build.mjs`). The dev server had no
`/media/` route, so Vite answered with its HTML fallback page (200, `text/html`), the image failed to decode, and the
page's `onerror` removed it.

**Blocked by:** None (can start immediately).

**Status:** resolved

**Type:** bug

- [x] The dev server serves `/media/*` from `landing/media/` then `media/`, the same order as `landing/build.mjs`
- [x] Every card with a `thumb` shows its image at http://localhost:8460/demos.html
- [x] A path that escapes the media folders is not served
- [x] `npm run build:site` still builds with 0 errors

## Comments

- **2026-11-30** — Reported by the user. Fixed with a serve-only `dev-media` plugin in `example/vite.config.ts`.
  Verified: all 12 thumbnails return `image/jpeg` from the dev server; headless Chrome on `demos.html` reports
  12 thumbnails, 12 decoded. `..%2F` and `../` escapes fall through to Vite's fallback. The two remaining plain tiles
  are the worldgen and gallery cards, which have `thumb: null` (no thumbnail exists for them yet).
