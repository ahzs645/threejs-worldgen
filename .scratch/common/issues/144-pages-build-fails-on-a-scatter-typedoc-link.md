# 144: Pages build fails on a scatter doc link to an unexported function

**Status:** resolved
**Blocked by:** None (can start immediately)

Every Pages run on main since `53e729ba` (last green, 2026-12-13 18:14 UTC) fails in `npm run build:site`: typedoc
treats warnings as errors and exits 4 on

```
The comment for threejs-scatter.placeTile.heights links to "buildTileHeights" which was resolved but is not
included in the documentation.
```

`placeTile` is public and its `heights` parameter takes a lattice from `buildTileHeights`
(`packages/scatter/src/placement.ts`), but the package index didn't export that function, so callers couldn't build
the lattice either. The live site stayed on the last green deploy.

## Acceptance

- [x] `buildTileHeights` exported from `threejs-scatter`; `npx typedoc` finishes with no warnings
- [x] Pages run on the fix is green

## Comments

- **2026-12-13** — Found while checking Pages for common 134. Fixed by re-exporting `buildTileHeights` from
  `packages/scatter/src/index.ts`; typedoc locally: 0 warnings; scatter tests 27/27, typecheck, check:options,
  check:manifests pass.
- **2026-12-13** — Pages green again on `64f47913` (first run after the fix); live `assets/glb/` serves real glTF.
- **2026-12-13** — Happened again on `7b816de4`: the new `SurfaceControls.lookFrom` doc (common 142) wrote
  `{@link focus}`, which inside `lookFrom` resolves to its `focus` parameter, not the class property; typedoc warned
  and `build:site` exited 5. Fixed as `{@link SurfaceControls.focus}`. Before pushing doc comments, run `npx typedoc`
  (or `npm run build:site`): `npm test` and `biome ci` don't catch these.
