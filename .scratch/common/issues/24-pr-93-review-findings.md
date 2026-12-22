# 24: PR #93 review findings (demo regroup links, MPM water demo, React hooks)

**What to build:** Fix the defects a code review found in PR #93 (`fix/webgl2-fallbacks-and-react-effects`): broken
demo links after the `example/` regroup, two regressions in the MPM water demo, and smaller issues in the city, props
and scatter changes.

**Blocked by:** None (can start immediately).

**Status:** resolved

**Type:** bug · review follow-up

## Introduced by the PR

- [x] **Landing hero embed never appears.** `landing/packages/grass.mjs:20` embeds `?embed`, which now resolves to the
      redirect stub `example/index.html`; the meta refresh drops the query string, so the demo loads without embed
      mode and never posts `threejs-grass:ready`. Point the embed at `grass/vanilla/index.html?embed`.
- [x] **HUD links between the grass twins are dead.** `example/grass/vanilla/vanilla.ts:196` links `./r3f.html`,
      `example/grass/vanilla/corn.ts:145` links `./corn-r3f.html`, `example/grass/react/r3f.tsx:152` links `./`. The
      twins now sit in sibling `vanilla/` and `react/` folders: use `../react/r3f.html`, `../react/corn-r3f.html` and
      `../vanilla/index.html`.
- [x] **READMEs still link old flat demo URLs.** `packages/grass/README.md` (lines 10, 40, 42, 55: `demo/r3f.html`),
      `packages/particles/README.md:11` (`demo/particles.html`), `packages/weathering/README.md:13`
      (`demo/weathering.html`). Update them, and decide whether the other old flat pages get redirect stubs, since
      READMEs already on npm link them.
- [x] **Puddles advance while the water demo is paused on WebGPU.** In `example/particles/shared/mpm-water-scene.ts`
      the new `else puddles.update(step, rate)` also runs when `mpm.supported && mpm.time >= pauseAt`. Make it
      `else if (!mpm.supported)`.
- [x] **Nearest-wet-cell sweep in `uploadPuddles` is not exact.** The two-pass propagation can miss a wet cell inside
      the ±4 window, pick a farther one, or break ties differently from the old 9x9 scan (measured on 400 random 48x48
      masks: 154 cells lost a source, 58 took a farther one, 10,632 ties changed). Keep the brute-force window, or fix
      the propagation and add a test against brute force.

## Smaller issues in the changed code

- [x] **`usePopulation` debounce changes its contract.** Input changes now apply 150 ms late by default, so an effect
      keyed on the same input reads the stale model and is not re-run. Default `debounce` to `0`, or document that
      consumers must use `population.onChange`, and update the README.
- [x] **`usePopulation` writes refs during render.** `latest.current` and `applied.current` are set in render, so a
      discarded render can leak into the pending reset while `applied.key` records the committed key. Update them in
      the effect and close the timer over that render's `input`.
- [x] **`scripts/options-coverage.mjs` import check is path-fragile.** `relative(dirname(page), file)` gives no `./`
      for a same-folder manifest and backslashes on Windows; the new `walk` has no skip list. Normalise to posix,
      prefix `./`, and skip `public`, `dist` and `node_modules`.
- [x] **`ensurePool` guards in `packages/scatter/src/scatter.ts` hide a broken layer.** `if (!lod) return null` runs
      after `this.retire(pool)`, leaving a retired pool in `pools[level]`, and `update()` still dereferences
      `this.pools[li][level]`. Check `lod` before retiring, clear the slot, and warn. No current caller was found that
      reaches this.

## Already present before the PR

- [x] **`<Props>` and `<RoadPath>` render nothing under React StrictMode.** The instance comes from `useMemo` but is
      disposed in an effect cleanup, so the dev double-effect pass disposes it and then reuses it; `apply()` sees an
      unchanged `layoutKey` and skips `layout()`. Create and dispose inside one effect, or have `dispose()` reset
      `layoutKey` and re-attach the object.

## Comments

- **2026-11-29** — Filed from the review of PR #93. Spot-checked in the tree at `a9dfec2`: the embed src, the three
  HUD links, the README links and the `else` branch in `waterLoop` are as described. The remaining items are as
  reported by the review and not independently reproduced.
- **2026-11-29** — Fixed on the PR branch:
  - Hero embed points at `grass/vanilla/index.html?embed`; the built lander's iframe src is
    `../demo/grass/vanilla/index.html?embed`.
  - HUD links use `../react/…` and `../vanilla/index.html`; both resolve (200) in headless Chrome.
  - README links updated. `example/vite.config.ts` now emits a redirect at each old flat URL
    (`demo/r3f.html`, `demo/particles.html`, …) so links in READMEs already on npm keep working;
    `landing/build.mjs` gives them the generic tags but no warning and no sitemap entry.
  - `waterLoop` only steps the puddles itself on the WebGL2 fallback (`else if (!mpm.supported)`).
  - `uploadPuddles` is back to the exact 9x9 scan from `main` (it was already allocation-free).
  - `usePopulation`: `debounce` now defaults to `0` (immediate, the old contract) and is opt-in; refs are only
    written in the effect, and the timer closes over the committed render's `input`. README documents the argument.
  - `options-coverage.mjs` uses `node:path/posix`, prefixes `./` for a same-folder manifest, and skips `dist`,
    `public` and `node_modules`.
  - `ensurePool`: the two guards are removed, so a broken layer throws again instead of leaving a retired pool.
  - `<Props>` and `<RoadPath>` create and dispose their instance in one effect (the `<Scatter>` pattern). The R3F
    demo mount takes `?strict` to wrap the scene in StrictMode; `props-r3f.html?strict` renders 230 props /
    2,460 instances and `city-r3f.html?strict` renders with no console errors.
  - Not driven in a browser: the paused-puddle case and the WebGL2 water path. The same `useMemo` + dispose-in-cleanup
    pattern in other packages is ticket 25.
