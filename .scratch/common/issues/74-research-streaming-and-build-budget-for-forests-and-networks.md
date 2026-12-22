# 74: Research: streaming and build budget for forests and the settlement network

**Map:** [Forests from ground to orbit](../map.md)

**Type:** research (AFK)

**Status:** resolved

**Blocked by:** None (can start immediately).

## Question

How do the decided forest tiers (T0 mesh to T3 thinned impostors, `.scratch/common/research/forest-lod.md`), the cover field (with its creek, corridor and land-use terms: common 67, 68, 69, 72, 73) and the settlement network beyond its 24 km population disc stream on infinite worlds and planets within the perf floor (60 fps WebGPU / 30 fps WebGL2 on the reference GPU)? The forest research named CPU streaming, not GPU triangles, as the binding risk: scatter re-sorts and re-uploads every instance on each 1 m camera move, placement runs on the main thread, nothing is frustum culled. Survey and measure: worker placement, tile sizes per tier, incremental instance buffers, GPU culling with indirect draws on WebGPU versus CPU culling on WebGL2, cover-field caching, and how `generatePopulation` / `generateNetworks` can run tile-wise with deterministic seams. Recommend a budget split (ms per frame, MB) and an architecture.

## Acceptance

- [x] Summary in `.scratch/common/research/forest-streaming.md` with measurements on the current code and sources
- [x] A recommended streaming architecture and per-frame budget, and what it needs from scatter, trees, biomes and city
- [x] A one-line gist added to the map's Decisions so far

## Answer

Full asset: [`research/forest-streaming.md`](../research/forest-streaming.md) (code read with file:line, probe
measurements, 19 sources, three architectures per problem compared).

**Measured on the current code** (Node 24, medians of ≥ 3 runs on a loaded machine):

- The 1 m refresh re-sorts and refills every instance: 7.1 ms and ~4.2 MB marked for upload per move at 169k
  instances (1.5 km ring), ~42 ns per instance, so ~17 ms at the ~400k of the T2 + T3 rings.
- Placement costs 38–42 µs per tree, almost all of it five `World.sampleAt` height samples per point (6.4 µs each),
  not the density callback. Heights from a cached 16 m lattice: 1.8–4.3 µs per tree, mean error 0.04 m.
- `poissonDisk`'s 7 × spacing margin makes 64 m tiles cost 60–270 ms/km² against 14–19 ms/km² on 256 m–1 km tiles.
- `generatePopulation` + `generateNetworks`: ~100 + 35 ms for the 24 km disc, ~380 + 300 ms at 48 km. Overlapping
  discs pick the same central-place cells but not the same populations (10/57 within 10 %), and road cells overlap at
  IoU 0.93: rank-size, rural normalisation and the spanning tree are global.

**Recommended architecture.**

- **One shared worker pool** (extracted from `WorldTerrain`, key-affine caches, no `SharedArrayBuffer`) builds a
  world-anchored **tile pyramid**: L0 lattice 16 m / 1 km tiles to 2 km and L1 32 m / 2 km tiles to 8 km (shared
  with creek tiles), near scatter tiles of 64 m (exact heights), T2 tiles of 256 m (lattice heights), T3 tiles of
  1 km (kept-rank prefix, canopy species).
- **Cover is one function**, `coverAt`: pure terms from the world sample plus cached terms (creek tiles, corridor
  segment hash, land-use cells), read by scatter workers, terrain chunks (T4 attribute) and the planet bake (T5).
  Jobs are dependency-ordered (network region → creek tile → chunk / scatter tile).
- **The main thread** only writes finished tiles into persistent per-species slabs (`addUpdateRange`, coalesced) and
  drops old ones. **WebGPU:** a compute pass culls, picks LOD and T3 rank, `atomicAdd`s per-LOD index lists and
  writes indirect args (`setIndirect` → `drawIndexedIndirect`, present in three.js r186). **WebGL2:** CPU per-tile
  frustum culling and range compaction only when the visible (tile, tier) set changes; T3 off.
- **Settlement network as H3 region tiles** (coarse cells with edge ≥ 12 km, the measured longest link span, and a
  one-ring halo), with local rules: population by tier and market-area habitability, relative-neighbourhood-graph
  planning (82 % of today's road links already are RNG links), ellipse-bounded A*, deterministic reuse order, one
  owner per link; plus a trunk level at ~2 km cells that covers the whole demo planet in a few regions.

**Per-frame budget** (streaming only): main thread ≤ 1 ms average / 2.5 ms peak on WebGPU, ≤ 2 ms / 4 ms on WebGL2;
upload ≤ 256 KB per frame average, 1 MB cap; workers ~0.1 core sustained at 100 m/s, ~2 s of worker time to a full
T0–T2 view (~0.7 s wall on 3 workers) then ~9 s for T3 and L1, faded in; GPU memory ≈ 290 MB on WebGPU (slabs
~22 MB, impostor atlases ≤ 200 MB, meshes ≤ 60 MB) and ≈ 110 MB on WebGL2. Per-tier rows are in the asset, §5.

**What each package needs.**

- **scatter:** data-only layer specs for workers; 64 m / 256 m / 1 km tiles; lattice heights for T2/T3; compact
  records with rank; persistent slabs with a tile-range allocator; WebGPU compute cull + indirect draws, WebGL2 tile
  culling + compaction; no more 1 m full refresh; `query()` unchanged.
- **trees:** `density` closure → data rule (biome species weight × `coverAt` × niche rules); species built on demand;
  impostor bakes lazy and cached (IndexedDB), atlas size by tree height; per-species `k` exposed.
- **biomes:** `WorldWorkers` pool and a generic job protocol in `worker.ts`; L0/L1 lattice tiles; `coverAt`; the T4
  `forest` chunk attribute; `coverAt` in the planet bake; dependency-ordered jobs and cache limits.
- **city:** tile-able population and networks (local rules above), H3 region keys with halo, trunk level, a
  `corridorAt` segment hash usable in workers; demo wiring in `createDemoWorld`, which calls neither generator today.

**Open questions** for the map: the local population rule against common 73's default counts; whether RNG-based
roads may differ from today's (18 % of links); chunk rebuild churn versus a cover texture for the cached terms; 16 m
lattice error on cliffs; GPU cost of the compute cull and draw submission in the browser (common 65); per-tile
tangent frames on planets; cube-face edges.

## Comments

- **2026-12-08** — Graduated from the map's "Streaming and build budget" fog once the tier chain (64) and network streaming (68) were decided.
- **2026-12-08** — Resolved by the coordinator's research helper.
