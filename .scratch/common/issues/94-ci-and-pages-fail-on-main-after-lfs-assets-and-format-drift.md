# 94: CI and Pages workflows fail on main (format drift, Git LFS pointers, Pillow)

**Status:** resolved
**Blocked by:** None (can start immediately).

Both push workflows went red on main at 16e00ef (2026-12-10). Three independent causes:

1. **Biome format drift.** `npx biome ci .` reported 41 files whose content differs from the formatter output (all
   `format` errors, no lint errors). Nothing formats on commit, so the merged branches carried it in.
2. **Git LFS pointers read as assets.** 3455d06 moved `scripts/blender/assets/` from gitignored to Git LFS. The
   real-asset tests in `packages/city/test` and `packages/wave-function-collapse/test` guard with `existsSync`, which
   was right while the directory was gitignored. `actions/checkout` does not pull LFS, so the paths now hold pointer
   text and `JSON.parse` throws `Unexpected token 'v', "version ht"...`. 11 tests failed.
3. **Pillow missing on runners.** `scripts/photorealism.test.mjs` builds its PNG fixtures with `python3` + PIL, and
   the store it tests converts PNG to JPEG the same way. CI runners have no Pillow.

The CI workflow stopped at cause 1; the Pages workflow has no Biome step, so it reached `npm test` and hit 2 and 3.

Fix: format the 41 files; `hasRealAsset` (`packages/wave-function-collapse/test/real-asset.ts`) treats an LFS pointer
as absent, so the real-asset tests skip as they did in a fresh clone before; the Pillow test skips when
`python3 -c 'import PIL'` fails. CI does not pull LFS: the assets are 526 MB and 3455d06 notes they are stale against
the current generators.

- [x] `npx biome ci .` exits 0
- [x] `npm test` passes in a clone without LFS objects and without Pillow (0 fail, 10 skipped)
- [x] `npm run typecheck`, `npm run build`, `node scripts/check-manifests.mjs` and `npm run build:site` pass in that
  clone
- [x] CI and Pages workflows are green on main after the fix merges

## Comments

- **2026-12-09** — Filed and fixed on branch `fix/ci-main`. Verified in a `GIT_LFS_SKIP_SMUDGE=1` clone after `npm ci`,
  with a failing `python3` shim on `PATH` to stand in for a runner without Pillow. The real-asset and Pillow tests
  now run only on a machine with the LFS objects and Pillow; CI skips them.
- **2026-12-09** — Not checked: `copy-blender-assets` in `example/vite.config.ts` copies to `example/dist/assets/`
  while `build:site` writes to `site/demo/`, so the built site has no `assets/cfg`, `assets/wfc`, `assets/catalog`
  or `assets/glb`. Whether the WFC demos on Pages need them is untested.
- **2026-12-13** — Closed. CI run 49083022643 and Pages run 49083022658 both succeeded on main at `5842f7f3`. The 2026-12-09 note is fixed too: `copy-blender-assets` in `example/vite.config.ts` now copies into the resolved `outDir`.
