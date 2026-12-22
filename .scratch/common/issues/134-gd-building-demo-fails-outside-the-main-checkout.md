# 134: GD building demos fail on Pages and in every checkout but the main one

**Status:** resolved
**Blocked by:** [131 — WebGPU createDemoWorld pages draw nothing](131-webgpu-demo-world-pages-draw-nothing-multisampled-depth-binding.md): its `270c37be` fails `npm test`, so Pages doesn't deploy.

Both `city/vanilla/gd-building.html` and `city/react/gd-building-r3f.html` never leave the loader on the live site:
`demo/assets/glb/manifest.json` is a 404. On a dev server in any worktree they fail with
`Unexpected token '<', "<!doctype "... is not valid JSON`.

Cause: `scripts/blender/assets/glb/` (271 GLBs, 114 MB, the GD building modules among them) was never committed.
3455d06 moved `scripts/blender/assets/` to Git LFS from a machine that didn't have `glb/`, so it exists only in the
main checkout on alice-linux. Two things made the failure worse:

- the dev middleware fell through to Vite's HTML fallback for a missing asset, so the loader parsed HTML as JSON;
- CI checks out LFS pointers only, so even a committed `glb/` wouldn't reach the Pages build.

Fix (merged to main from `fix/crowd-gd-building`):

- `scripts/blender/assets/glb/` added under the existing `scripts/blender/assets/** filter=lfs` rule.
- `.github/workflows/pages.yml` pulls `glb/manifest.json`, `glb/modules/**` and `glb/textures/**` (about 45 MB) after
  `npm test`, cached by LFS object ids, so a deploy that doesn't change them spends no LFS bandwidth.
- `example/vite.config.ts`: the build copy skips LFS pointer files, and the dev middleware answers 404 for a missing
  asset or an unpulled pointer instead of falling through.
- The demos' error text says `git lfs pull -I 'scripts/blender/assets/glb/**'`.

This doesn't decide how packages ship assets on npm; that stays in common 102.

- [x] Both GD building pages load with no console errors on a dev server that has `glb/` (59.8 fps each)
- [x] `vite build` copies `assets/glb/` into the output and leaves LFS pointer files out
- [x] `glb/` committed through LFS and pushed
- [x] Pages workflow green, and both GD building pages load on the live site
- [x] With `glb/` served, the city pages don't run out of GPU memory (module textures shared)

## Comments

- **2026-12-13** — Filed from "fix the broken city demos, fix crowd and gd-building". Verified on origin/main 34115c1:
  live site and a fresh worktree both fail as above; with `glb/` copied in, both pages pass the headless WebGPU
  harness. Not committed or pushed: waiting on the maintainer.
- **2026-12-13** — Committed on the branch (rebased on `7d2d26a2`), not pushed. Serving `glb/` switches the city
  demos' Blender buildings from catalog GLBs to module-built ones (`loadGdCatalogBuildingTemplate`, `b9c498e7`), and
  that ran an 8 GB GPU out of memory about 60 s in (`VK_ERROR_OUT_OF_DEVICE_MEMORY`, ~39k errors, both city pages).
  A/B on origin `7d2d26a2`: without `glb/` city-r3f passes at 49 fps with 0 errors; with it, it fails as above. Cause:
  module GLBs hold 4309 texture references to 552 files and GLTFLoader uploads a texture per GLB. Fix:
  `shareModuleTextures` in `gd-building-three.ts` keeps one texture per file, sampler and transform in `GdAssetCache`.
  After it both city pages and both GD building pages log 0 errors, and the GD building keeps its textures. The module
  buildings still cost city fps: [city 59](../../city/no-milestone/issues/59-module-buildings-cost-city-fps.md).
- **2026-12-13** — Merged to main (maintainer's go-ahead). Left: Pages deploys once 131's particles test failure is
  fixed; then check both GD building pages and both city pages on the live site.
- **2026-12-13** — Live site checked headless (WebGPU): `city/vanilla/gd-building.html` ready at 34 s, 59.8 fps, no
  errors; `city/react/gd-building-r3f.html` ready at 20 s, 59.9 fps, the brownstone drawn from its module GLBs, with
  one console 404 for an unused root manifest fetch, filed and fixed as
  [city 66](../../city/no-milestone/issues/66-gd-building-component-fetches-an-unused-root-manifest.md). Pages has
  been green since `64f47913`. Resolved.
