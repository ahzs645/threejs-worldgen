# 86: WorldTerrain evicts split ancestors every keepAlive frames, collapsing LOD to coarse chunks for a few frames

**Priority:** P1
**Blocked by:** None (can start immediately).
**Status:** resolved

`WorldTerrain.update` refreshed `lastSeen` only for chunks it showed or queued. Split ancestors of drawn chunks are
neither, so they were dropped after `keepAlive` frames even though `selectChunks` still read their bounds. With their
bounds gone, `selectChunks` could no longer prove that the subtree was ready. It drew coarse parents and requested
rebuilds, so for 1–3 frames every few seconds the terrain showed coarse chunks: torn hillsides, with trucks and
props buried under the coarser surface. This happened even with a static camera. On the worldgen gallery the visible
chunk count dropped 318 → 84–112 and the triangle count fell by about 200k on those frames.

- [x] Every chunk the LOD walk consults (its `bounds`) stays cached (`packages/biomes/src/terrain.ts`, `bounds`
  closure marks `lastSeen`)
- [x] Regression test: static camera, `keepAlive: 4`; the drawn set and cache size stay identical for 16 frames
  (`packages/biomes/test/terrain.test.ts`; failed before the fix with cache churn)
- [x] Gallery: terrain children/visible/cached constant over 12 samples across ~16 s (493/339/493), with no collapse
  frames

## Comments

- **2026-12-08** — Found while debugging worldgen #01: about 1 in 5 sampled gallery frames showed a "clean" seam
  because the whole near terrain had collapsed to coarse LOD. Per-frame logging showed `cached` dropping by a few,
  then `visible` crashing and recovering 1–3 frames later, in a loop.
