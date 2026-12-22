# 27: Dev server serves the whole site, and homepage cards link each variant

**What to build:** `npm run dev` served only the demos, at the server root, so http://localhost:8460/ was a redirect to the
grass demo and the homepage and package landers could only be seen after `npm run build:site`. The dev server should use
the published site's layout: the threejs-worldgen homepage at `/`, each lander at `/<short>/`, the demos at `/demo/`, plus
`/media/`, `/docs/` and the landing assets. Each homepage card (and the foundations note) links Overview, then Demo and
Docs, each with a three.js and an R3F link. A variant that doesn't exist yet shows greyed out.

**Blocked by:** None (can start immediately).

**Status:** resolved

**Type:** enhancement

- [x] `landing/build.mjs` can be imported without writing anything; `page(path)` and `manifest()` render on request
- [x] The dev server answers `/`, `/<short>/` (`/<short>` redirects to the slash form), `/site.webmanifest`, `/site.css`
      and the icons, `/media/*` (landing/media/ first, then media/), and `/docs/*` (or a "run `npm run docs`" notice)
- [x] Demos are served at `/demo/` in dev (Vite base, serve only); the build keeps its relative base
- [x] Old dev URLs (`/demos.html`, `/grass/vanilla/index.html?x`) redirect to `/demo/...`, keeping the query
- [x] Landing edits show on reload without restarting the server
- [x] Paths that escape the served folders are not served
- [x] Homepage cards and the foundations note show Overview · Demo three.js/R3F · Docs three.js/R3F
- [x] `npm run build:site` builds with 0 errors; typecheck and `npm test` pass
- [x] The prove-it skills open demos at `/demo/<page>` and health-check `/demo/`

## Comments

- **2026-12-06** — Asked for by the user. `example/` holds the demo sources (a Vite app), `landing/` the homepage and
  lander generator; `site/` is only the build output that combines them for GitHub Pages. A serve-only `dev-site` plugin
  in `example/vite.config.ts` replaces `dev-media` (ticket 26) and renders the landing pages through `page()`, re-importing
  `landing/build.mjs` with a cache-busting query when any landing `.mjs` changes.
  Also: `landing/packages/heightfield.mjs` didn't list its R3F sandbox, so the card showed R3F greyed out; it's listed now.
  Verified: a link crawl of `/` and all 12 landers on the dev server found every internal link answering (176 URLs).
  Headless Chrome: `/`, `/city/`, `/demos.html` (redirected; 12/12 thumbnails decoded) and
  `/demo/grass/vanilla/index.html` (canvas 1280×900) all had no console errors. Card and foundations screenshots checked.
  `/demo/` still redirects to the grass demo, because published grass READMEs link there.
