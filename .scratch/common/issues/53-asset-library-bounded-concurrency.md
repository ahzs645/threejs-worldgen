# 53: Bounded GLB load concurrency and material dedupe in loadAssetLibrary()

**Status:** resolved
**Blocked by:** 43 (part 43b owns `packages/wave-function-collapse/**`)
**Area:** app / three.js assets
**Found:** 2026-12-06, coordinator review of ticket 50

## Problem

Ticket 50 hit `ERR_INSUFFICIENT_RESOURCES` and ~1,800 redundant WebP decodes when loading 87 GLBs at once in the volume editor, and fixed it inside `loadConfigSetAssetLibrary()` in `packages/wave-function-collapse/src/volume/synthetic-meshes.ts` (bounded GLTFLoader concurrency, in-flight `THREE.Cache`, shared named-material dedupe). `loadAssetLibrary()` in `packages/wave-function-collapse/src/three/assets.ts` (socket-tile path, tested in `test/three-layer.test.ts`) loads every asset GLB in parallel with no such limit, so it will hit the same failure as the asset count grows (ticket 39 per-asset export).

## Acceptance

- [x] `loadAssetLibrary()` caps concurrent GLB fetch/parse (reuse the ticket 50 approach; no new dependency)
- [x] Materials with the same name and texture set are shared across loaded assets (key on texture identities too, not only `type::name::colorHex` as `getMaterialKey()` does)
- [x] No console/network errors loading the full socket-tile library (`example/wave-function-collapse/vanilla/wfc.html`) in one short-lived headless Chrome run; screenshot path in a comment

## Notes

Optional coordinator-only follow-up: a dev middleware in `example/vite.config.ts` serving `scripts/blender/assets/cfg` at `/assets/cfg` would let the volume editor drop its `/@fs/` fallback.

## Comments

- 2026-12-06: Blocked by file-ownership conflict with ticket 43b and path inaccuracies in this ticket. No source or test files were modified:
  - Repo-root `src/three/assets.ts` and `test/` do not exist (verified via glob and `git log --all --full-history -- "src/three/assets.ts"`).
  - The only `loadAssetLibrary()` in the repo is `packages/wave-function-collapse/src/three/assets.ts` (direct test: `packages/wave-function-collapse/test/three-layer.test.ts`).
  - The ticket-50 reference implementation `loadConfigSetAssetLibrary()` lives in `packages/wave-function-collapse/src/volume/synthetic-meshes.ts` (lines 666–779), not `packages/wave-function-collapse/src/volume/rendering.ts` (which only imports it).
  - Our task scope forbids editing anything under `packages/` because ticket 43b currently owns `packages/wave-function-collapse/**` in parallel in this checkout. Stopping here without touching `packages/` so the coordinator can sequence ticket 53 after 43b (or grant exclusive ownership of `packages/wave-function-collapse/src/three/assets.ts` and `packages/wave-function-collapse/test/three-layer.test.ts`).
- 2026-12-06 (coordinator): Paths corrected (my brief named a nonexistent root `src/three/assets.ts`). Blocked until 43b lands, since it owns the package.
- 2026-12-06 (coordinator): Resolved by ticket 43b: `createBoundedGltfLoader()` (default 8, tested at 3), in-flight `THREE.Cache`, texture-aware `deduplicateLibraryMaterials()` in `packages/wave-function-collapse/src/three/assets.ts`; test in `test/three-layer.test.ts`; wfc.html 0 console errors (`renders/43b/after-wfc-real.png`).
