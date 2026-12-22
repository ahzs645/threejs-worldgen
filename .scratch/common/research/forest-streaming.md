# Research: streaming and build budget for forests and the settlement network

Asset for [common 74](../issues/74-research-streaming-and-build-budget-for-forests-and-networks.md) on the map
[Forests from ground to orbit](../map.md). Written 2026-12-08. Builds on [forest-lod.md](forest-lod.md) (common 64: tiers
T0–T5) and [creeks.md](creeks.md) (common 69: creek tiles), and on the answers of common 67 (cover field), 68 (corridors
from the shared settlement network), 72 (creek character) and 73 (farmland and land use as cover-field terms).
Perf floor: 60 fps WebGPU / 30 fps `?webgl` on an RTX 3070 at 1280×720, pixel ratio ≤ 1.5.

## TL;DR

**Recommendation: one world-anchored tile pyramid built in a shared worker pool, persistent per-species GPU
instance slabs written once per tile, and culling by backend** (GPU compute + indirect draws on WebGPU, CPU tile
culling on WebGL2). The settlement network becomes **H3 region tiles with a one-ring halo** and local rules, so it
streams with deterministic seams on infinite worlds and planets.

Measured on the current code (Node 24, medians of ≥ 3 runs, loaded machine, see §2):

- **The 1 m refresh is the main-thread problem.** The real `Scatter` re-sorts and refills every instance on each 1 m
  move: **7.1 ms and ~4.2 MB marked for upload at 169k instances** (1.5 km ring), 2.8 ms at 77k, 0.46 ms at 11k.
  It grows linearly (~42 ns per instance), so the T2+T3 ring of forest-lod (~400k) would cost ~17 ms per move.
- **Placement cost is terrain sampling, not the density callback.** `placeTile` costs **38–42 µs per placed tree**
  with the demo's world density or a constant one alike, because each point samples the height 5 times
  (`World.sampleAt` ≈ 6.4 µs). Reading heights from a cached 16 m lattice cuts it to **1.8–4.7 µs per tree** (mean
  height error 0.02–0.04 m on gentle land).
- **Small tiles waste Poisson work.** `poissonDisk` evaluates a 7 × spacing margin; at 6 m spacing that is
  267 ms/km² on 64 m tiles against 19 ms/km² on 256 m and 14 ms/km² on 1 km tiles.
- **The settlement network is cheap but global.** `generatePopulation` + `generateNetworks` take ~100 + 35 ms for the
  24 km disc and ~380 + 300 ms at 48 km. Two overlapping discs agree on every central-place cell, but only 10 of 57
  settlement populations agree within 10 % (12 km offset) and road cells overlap at IoU 0.93: rank-size, rural
  normalisation and the spanning tree are global, so naive re-centring would move roads.

Budget (per frame, streaming only, excluding draw submission): **main thread ≤ 1 ms WebGPU / ≤ 2 ms WebGL2,
≤ 256 KB upload**; workers ~0.1 core sustained at 100 m/s, ~2 s of worker time to the first complete T0–T2 view
and ~9 s more for T3 and the 8 km cover level, faded in; **GPU memory ≈ 300 MB WebGPU / ≈ 110 MB WebGL2**,
dominated by impostor atlases and tree meshes, not instances (§5).

## 1. What the code does today (read 2026-12-08)

### Scatter (`packages/scatter/src`)

- **Defaults:** 64 m tiles, `maxDistance` 600 m, `buildBudget` 4 ms, `lodHysteresis` 0.1, `refreshDistance` 1 m
  (`scatter.ts:147-154`). With a `scene`, `update()` runs from `scene.onBeforeRender`, at most every 4 ms
  (`scatter.ts:296-300`).
- **Tile walk:** every update walks the whole square of tiles within reach and generates missing (tile, group) pairs
  nearest-first until `buildBudget` is spent (`scatter.ts:445-485`). One tile is always built per call, even at
  budget 0 (`:480-485`).
- **Placement:** on the main thread, `generate()` → `placeTile()` per tile and per layer group (`scatter.ts:540-552`).
  `placeTile` is pure and documented as worker-safe (`placement.ts:173-176`), but layers carry closures
  (`density` functions, geometries, materials), so nothing can be posted to a worker today. Each group samples the
  terrain itself; the demo has seven groups (broadleaf, conifer, aridWoodland, shrub, understory, boulder, rock).
- **Height sampling:** a per-tile height grid (≤ 12² cells) is used only when a tile has ≥ 96 points
  (`placement.ts:197`). Tree tiles (spacing 6–9 m → 37–65 points per 64 m tile) never get it, so each point calls
  `height()` once plus four times for its normal when any slope rule is set (`placement.ts:225-241`). The demo's
  height function is `world.height` (`demo-world.ts:1025`) → `LocalFrame.sample` → `World.sampleAt` (`world.ts:960,1210-1220`).
- **Density:** called once per point per layer (`placement.ts:251`). The demo closure caches the last point's world
  sample (`demo-world.ts:973-1006`).
- **Instance record:** 20 floats (80 B) per instance, full matrix included, for every tier (`placement.ts:85`).
- **Poisson margin:** every tile evaluates candidates `(2·ROUNDS + 1)·spacing` = 7 × spacing beyond its edge
  (`poisson.ts:10,33`).
- **Refresh:** on any tile change or a 1 m move (`scatter.ts:487`) it loops over **all** instances twice: 3D distance
  and `selectLod` per instance, then rewrites every pool from instance 0 (`scatter.ts:555-622`). `finishPool` marks
  the whole used range for upload (`scatter.ts:749-770`).
- **Pools:** one pooled mesh per layer × level × material part; pools grow to 2 × count, each growth a new GPU buffer
  (`scatter.ts:632`); retired pools are left to GC (`scatter.ts:685-687`). Pools are `frustumCulled = false`
  (`scatter.ts:669`), so everything in 360° is drawn.
- **Startup:** `Scatter.createAsync` builds tiles in 12 ms slices for up to `warmupMs` on the main thread
  (`scatter.ts:263-285`); the demo passes 900 ms (`demo-world.ts:1022-1031`).

### Trees (`packages/trees/src/layers.ts`)

- LOD ends `[28, 85, 420]` m for a 15 m tree, scaled by `k = clamp(size/15, 0.12, 3)` (`layers.ts:81,127,193-194`).
- `VegetationOptions.density` is a closure `(species, x, z) => number` (`layers.ts:61`), wrapped per variant
  (`layers.ts:140-142`). Impostors are baked on the main thread with the renderer (`layers.ts:158-174`).
- Variants of a species share one point set (`group: sp.group ?? sp.name`, `layers.ts:178`).

### Biomes (`packages/biomes/src`)

- `WorldTerrain` owns its workers: `cores − 1`, at most 4 (`terrain.ts:196-203`), 2 jobs in flight each
  (`terrain.ts:61`), main-thread `buildBudget` 6 ms only without workers (`terrain.ts:29-30,380-392`).
- The worker protocol has two messages, `world` and `build` (`worker.ts:27-44`). Every world change re-posts the
  whole `world.options` to every worker (`terrain.ts:580-583`) and marks touched chunks stale; stale chunks keep
  drawing until rebuilt (`terrain.ts:356-362,585-590`).
- `buildChunk` calls `World.sampleAt` once per vertex of a 35² grid (33² + ring), with `minWavelength = 0`
  (`chunk.ts:208,245-247`). Measured ≈ 9.7 ms per chunk (§2).
- Default `viewDistance` 24 km (`terrain.ts:59`). The demo globe uses workers (`example/shared/globe.ts:144-156`).

### City (`packages/city/src`)

- `generatePopulation` (`population-model.ts:719-750`) works on an H3 disc of fine cells (~500 m, `cellSize`) around
  `center` with `radius` 24 km (`:132-137`, `:350-363`). Steps and their locality:
  - habitability: 3 world samples per cell (`:418-457`) — **local**;
  - central places: per tier, the best cell of each coarser H3 parent, kept if a local maximum among its one-ring
    (`:490-546`) — **local** (needs a halo of about two coarse cells);
  - rank-size: the r-th site gets P₁ / r^zipf of the urban budget (`spreadUrbanPeople`, `:548-600`) — **global**;
  - rural people normalised by the disc-wide sum (`computeRuralRange` `:602-627`, `:737-739`) and integer counts by
    largest remainder over the disc (`:740`, `:1025`) — **global**;
  - land use from density and habitability, farmsteads from a seeded hash per farmland cell (`:629-696`) — local
    except through the population counts.
- `generateNetworks` (`population-network.ts:91-100`):
  - plan: Prim's minimum spanning tree, O(n²), over all non-farmstead settlements, plus gravity links that cut
    detours (`:175-249`) — **global**;
  - routing: A* over the whole disc's cells, allocating two arrays of `cells.length` per route (`:315-326`), with a
    discount on cells used by earlier routes (`:283-284,341`), routed in a fixed global order (`:63-69`) —
    **order-dependent**;
  - power lines: straight spans along a spanning tree of settlements above `powerlinePopulation` (`:75-79,298-312`).
- Both have `…Async` variants that time-slice on the main thread (`population-model.ts:753`,
  `population-network.ts:106-146`). The H3 lattice is global and planet-native (`hex.ts`), which is what makes a
  tiled version possible.
- `generatePlanetPopulation` scans the whole planet at H3 res 2 and draws land corridors for night lights
  (`planet-population.ts:297-374`).
- **`createDemoWorld` does not call either generator today** (no match in `example/shared/demo-world.ts`); only the
  city demo does (`example/city/shared/city.panel.ts:61-62,80-86`).

### three.js r186 (`node_modules/three`, version 0.186.1)

- **Indirect draws:** `BufferGeometry.setIndirect(attribute, offset)` (`core/BufferGeometry.js:253`); the WebGPU
  backend issues `drawIndexedIndirect` / `drawIndirect` (`renderers/webgpu/WebGPUBackend.js:2151-2187`) and indirect
  compute dispatch (`:1925-1929`). `IndirectStorageBufferAttribute` is documented as WebGPU-only
  (`renderers/common/IndirectStorageBufferAttribute.js:6-8`).
- **Compute and atomics:** `renderer.compute()`, `instancedArray` / `storage` buffers (`nodes/accessors/Arrays.js:47`,
  `StorageBufferNode.js:405`) and `atomicAdd` (`nodes/gpgpu/AtomicFunctionNode.js:259`).
- **WebGL2 fallback:** compute runs as transform feedback (`renderers/webgl-fallback/WebGLBackend.js:918-960`) and
  rejects an indirect count (`:963-965`); there is no indirect draw path. `WEBGL_multi_draw` is used only for
  `BatchedMesh` (`WebGLBackend.js:1054-1075`, `WebGLBufferRenderer.js:59-77`), with no base-instance support.
- **Partial uploads work on both backends:** `addUpdateRange` ranges become one `writeBuffer`
  (`webgpu/utils/WebGPUAttributeUtils.js:223-262`) or `bufferSubData` (`webgl-fallback/utils/WebGLAttributeUtils.js:201-216`)
  per range.
- Per-object frustum culling only (`renderers/common/Renderer.js:3268`); one pooled mesh is one object.

## 2. Measurements (probe scripts, run 2026-12-08)

Setup: Node 24.16 on a 24-core Threadripper PRO 7965WX, `--conditions=worldgen-source` (repo sources), the demo's
globe world (`createGlobeWorld` inputs: seed 11, R = 120 km, sphere) unless noted. **Other agents loaded the machine
(load average 20–27 on 48 threads)**; every figure is a median of ≥ 3 runs (5–15 for the short ones), and single
runs varied by up to ±40 %. A gaming CPU paired with a 3070 is likely ~1.3–1.5× slower per thread; budgets in §5
allow for that. Scripts live in the session scratchpad and are not committed.

| What | Result |
| --- | --- |
| `World.sampleAt`, flat default world | 5.83 µs/call |
| `world.frame.sample` on the globe (the demo's height and density path) | 6.43 µs/call (5.18 µs with `minWavelength` 32) |
| scatter `fbm2`, 3 octaves (clumping noise) | 0.06 µs/call |
| Cover-field-like evaluation (one sample + 2 noise terms) on a lattice | 8 m: 103 ms/km² · **16 m: 25.6 ms/km²** · 32 m: 6.4 ms/km² · 64 m: 1.6 ms/km² (one thread) |
| `buildChunk`, globe, 33² vertices | 9.7 ms/chunk |
| `poissonDisk`, 6 m spacing | 64 m tile: 0.24–1.1 ms (**≈ 60–270 ms/km²**, unstable under load) · 256 m: 1.3 ms (19 ms/km²) · 1 km: 15 ms (14 ms/km²) |
| `placeTile`, 3 species in one group, 64 m tile, 6 m spacing, demo-like world density | 2.6 ms/tile, 64 trees → **40.6 µs per tree** (constant density: 38.2 µs) |
| `placeTile`, same, 8 m spacing, 64 / 128 / 256 m tiles | 41.9 / 41.2 / 37.7 µs per tree |
| `placeTile`, understory 2 m spacing, 64 / 128 / 256 m tiles | 13.3 / 25.9 / 36.0 µs per plant (the ≤ 12² height grid helps only small tiles) |
| `placeTile`, 7 m spacing, heights from a cached lattice (bilinear) | 16 m lattice: **4.3 µs/tree on 64 m tiles, 1.8 µs/tree on 256 m tiles**; 8 m lattice: 4.7 / 1.9 µs; mean height error 0.04 m (16 m) / 0.02 m (8 m) |
| Building that lattice (one sample per cell, 1 km tile) | 16 m: 28 ms · 8 m: 112 ms · 4 m: 428 ms |
| Real `Scatter`, flat ground, 4 tree layers in 2 groups (7 m), LOD 40/120 m + impostor to `maxDistance` | see next table |
| `generatePopulation` + `generateNetworks`, 12 km, 600k people | 30 + 8 ms; 666 cells, 65 settlements + 67 farmsteads, 154 edges |
| same, 24 km, 600k | **103 + 33 ms**; 2,647 cells; 8 towns, 76 villages, 148 hamlets, 640 farmsteads; 535 edges, 1,339 km |
| same, 24 km, 1.5 M (defaults) | 89 + 39 ms; 623 settlements; 544 edges |
| same, 48 km, 2.4 M | **380 + 299 ms**; 9,999 cells; 1,758 settlements; 1,618 edges, 4,749 km |
| same, 48 km at 2 km cells (a trunk-level run) | 51 + 12 ms; 1,428 cells; 297 settlements |
| `generatePlanetPopulation`, whole R = 120 km globe | 99 ms; 750 settlements; 140 corridors |
| Seams: two 24 km discs 6 km / 12 km apart, compared ≥ 8 km inside both | central-place cells 76/76 and 57/57 identical; class 76/76 and 52/57; **population within 10 %: 63/76 and 10/57**; farmsteads 218/224 and 155/163; land use 98 % and 96 %; road + rail cells IoU **0.93** both |
| Road and rail links (24 km, 600k) | routed length median 2.5 km, p95 5.2 km, max 15.0 km; straight span p95 4.1 km, **max 11.8 km** |
| Relative-neighbourhood graph (RNG) over the same settlements | 295 edges; **82 %** of the MST + gravity road links are RNG edges |

**Scatter refresh against instance count** (the real class; flat ground, so tile builds cost Poisson + matrices
only; "update" moves the camera 1.01 m, which re-sorts everything):

| `maxDistance` | Tiles | Instances | Drawn (360°) | Initial build (main thread) | Update after a 1 m move | Update standing still | Marked for upload per refresh |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 360 m (demo default) | 144 | 11,003 | 7,699 | 87 ms | **0.46 ms** | 0.02 ms | ≈ 0.29 MB |
| 600 m | 370 | 29,066 | 21,039 | 163 ms | 1.27 ms | 0.06 ms | ≈ 0.72 MB |
| 1,000 m | 949 | 76,537 | 58,002 | 417 ms | 2.77 ms | 0.14 ms | ≈ 1.9 MB |
| 1,500 m (T2 end) | 2,094 | 168,820 | 129,749 | 959 ms | **7.08 ms** | 0.23 ms | ≈ 4.2 MB |

Readings:

- Refresh is ~42 ns per instance and fires on every 1 m of movement, so above ~60 m/s it runs every frame. The T2 +
  T3 ring of forest-lod (~400k instances) would cost ~17 ms of main thread and ~13 MB of upload per frame while
  flying. Per-tile tiers and persistent buffers are required, as forest-lod said; this puts numbers on it.
- With real terrain the initial build is ~7× slower than the flat-ground row (40 µs vs ~5.7 µs per tree), so a
  1.5 km ring at 15k trees/km² (~106k trees) is ~4 s of main-thread placement today.
- The lattice cache is the single biggest placement win (10–20×), and the 16 m lattice is the one creek tiles
  (common 69) already need, so the work is shared.
- 256 m tiles are the sweet spot for T2: the Poisson margin drops from 6.4× to 1.9× of the tile area.
- The population's *sites* are already local (same cells in every overlap); its *numbers* are not. The roads follow
  the numbers (link types, gravity links, reuse order), hence 7 % of road cells differ.

## 3. Outside practice

The engine sources already surveyed in [forest-lod.md](forest-lod.md) §2 still hold: X-Plane 12 culls trees and picks
LOD in compute shaders with indirect draws (not on its OpenGL path); Horizon Zero Dawn places vegetation on the GPU
from density maps, deterministic and locally stable; Serious Sam 4 and MSFS stream tiers by distance. New here
(read unless marked **snippet only**; fetched 2026-12-08 by a research helper):

| # | Source | What it says (numbers) | Use here |
| --- | --- | --- | --- |
| 1 | **UE PCG generation modes** ([docs](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-pcg-generation-modes-in-unreal-engine)) | Runtime generation is time-sliced by `pcg.FrameTime` (16.667 ms default, 50 ms in editor), 16 components generating in parallel, pooled partition actors; partitions named by grid (e.g. 128 m); cleanup radius ≥ generation radius, larger grids get larger radii | Tile grids per tier, each with its own generation and cleanup radius (our hysteresis) |
| 2 | **UE `PCGRuntimeGenerationRadii`** ([API](https://dev.epicgames.com/documentation/en-us/unreal-engine/python-api/class/PCGRuntimeGenerationRadii)) | One radius per hierarchical grid size, 4 m … 2 km doubling, plus unbounded; per-grid cleanup scalar. Default values not published | Same pyramid idea as our 64 m / 256 m / 1 km tiles |
| 3 | **UE World Partition** ([docs](https://dev.epicgames.com/documentation/en-us/unreal-engine/world-partition-in-unreal-engine)) | Runtime grid default cell 128 m, loading range 256 m; `MaxLoadingStreamingCells` 4 concurrent loads | Bounded concurrent jobs per worker |
| 4 | **UE landscape grass** (`LandscapeGrass.cpp` 5.4.4 via a third-party cvar wiki, [page](https://indxzero.github.io/ue544cvarwiki/articles/grass.maxcreateperframe)) | `grass.MaxCreatePerFrame` = 1 component per frame, `MaxAsyncTasks` = 4; created at 1.3× and discarded at 1.4× the cull distance; kept ≥ 30 frames | Async build, at most a few tiles integrated per frame, create/destroy hysteresis |
| 5 | **Unity async upload pipeline** ([blog](https://unity.com/blog/engine-platform/understanding-the-async-upload-pipeline)) | Uploads time-sliced at 2 ms per frame (4 ms during loads) through a 4–16 MB ring buffer; 16 MB / 4 ms loaded ≥ 2× faster | Basis for the ≤ 256 KB / 1 MB per-frame upload cap |
| 6 | **BRG Instanced Renderer** (Unity product, [docs](https://milk-drinker01.github.io/BRGInstancedRenderer/articles/components/brg-terrain-registerer.html)) | Detail chunks 32 m streamed by worker jobs; tree chunks 256 m uploaded once; throttles and hysteresis configurable | Same split: small near tiles, 256 m tree tiles written once |
| 7 | **Chrome: rendering large scenes with WebGPU** ([guide](https://developer.chrome.com/docs/modern-web-guidance/guides/performance/large-scene-rendering)) | Compute pass writes the visible count, `drawIndexedIndirect` reads it; reset the count each frame; no multi-draw-indirect in core WebGPU (one indirect draw per mesh); keep `firstInstance` 0 without `indirect-first-instance`; 128 MiB storage binding, 256 MiB buffer defaults; WebGL2 fallback = CPU culling + `bufferSubData` | The WebGPU and WebGL2 paths recommended here |
| 8 | **WebGPU spec** ([W3C](https://www.w3.org/TR/webgpu/), partly read) | `maxStorageBuffersPerShaderStage` 8; `maxStorageBuffersInVertexStage` 8, but 0 in compatibility mode | Reading a culled index list in the vertex stage needs core WebGPU, not compat mode |
| 9 | **web3dsurvey** ([indirect-first-instance](https://web3dsurvey.com/webgpu/features/indirect-first-instance), [WEBGL_multi_draw](https://web3dsurvey.com/webgl2/extensions/WEBGL_multi_draw)) | `indirect-first-instance` in 99.99 % of WebGPU reports; `WEBGL_multi_draw` 91.9 % overall but 5.1 % on Firefox, 61.8 % on Linux | Do not build the WebGL2 path on multi-draw |
| 10 | **three.js `IndirectStorageBufferAttribute`** ([docs](https://threejs.org/docs/pages/IndirectStorageBufferAttribute.html), `examples/webgpu_struct_drawindirect.html`) | WebGPU backend only; the example writes an atomic `instanceCount` in a TSL storage struct each frame, with reset and write passes; no culling | Confirms the r186 indirect path read in `node_modules` (§1) |
| 11 | **`@three.ez/instanced-mesh` (InstancedMesh2)** ([thread](https://discourse.threejs.org/t/three-ez-instancedmesh2-enhanced-instancedmesh-with-frustum-culling-fast-raycasting-bvh-sorting-visibility-management-lod-skinning-and-more/69344)) | Per-instance CPU culling by default, optional BVH for mostly static content, distance LOD; demos of 1M static trees and 250k on WebGPU; a WebGPU rewrite in beta. **Snippet only:** `webgl_batch_lod_bvh` with 500k instances, 5 LODs | Per-instance CPU culling works on WebGL2 for static sets; we cull per tile instead because tiles stream |
| 12 | **three.js forum: procedural instanced forest** ([thread](https://discourse.threejs.org/t/procedural-instanced-forest-high-performance-real-trees/88610)) | One world-spanning `InstancedMesh` was never culled (~1M instances in the vertex shader); splitting into 20 clusters gave ~3× fps on WebGPU; visible instances packed to the front | The same failure as `frustumCulled = false` pools (`scatter.ts:669`) |
| 13 | **Mozilla bug 1968102** ([bugzilla](https://bugzilla.mozilla.org/show_bug.cgi?id=1968102)) | Firefox: 41.7 ms of a 283 ms frame in `writeBuffer`; Unity demos spent 58–71 % there at 1.5k–4.5k small writes per frame; partly fixed, still open | Coalesce slab writes: few large ranges per frame, never thousands |
| 14 | **Toji, WebGPU buffer uploads** ([guide](https://toji.dev/webgpu-best-practices/buffer-uploads)); Chrome WebGPU [126](https://developer.chrome.com/blog/new-in-webgpu-126) / [144](https://developer.chrome.com/blog/new-in-webgpu-144) notes | Start with `writeBuffer`, staging rings only if measured; Chrome 126 Vulkan fast path, 144 up to 2× faster `writeBuffer` | `addUpdateRange` → `writeBuffer` is fine at our volumes |
| 15 | **CesiumJS `Cesium3DTileset`** ([API](https://cesium.com/learn/cesiumjs/ref-doc/Cesium3DTileset.html)) | Tile cache 512 MiB (+512 MiB overflow), screen-space error 16, screen-centre priority, skip requests while the camera moves | Priority order and cache limits for the tile pyramid |
| 16 | **LayerProcGen** (runevision: [contextual generation](https://runevision.github.io/LayerProcGen/md_ContextualGeneration.html), [effect distance](https://runevision.github.io/LayerProcGen/md_EffectDistance.html), [planning at scale](https://runevision.github.io/LayerProcGen/md_PlanningAtScale.html)) | Deterministic layers; a chunk's request is padded by the effect distance of what modifies it, and effect distances add up per pass; pathfinding is made local by searching only a band around the start–goal segment; each path is computed by exactly one owning chunk, and the deformation layer collects all paths overlapping it | The halo, ellipse-bounded A* and link ownership of N2 |
| 17 | **Minecraft structure placement** ([structure set](https://minecraft.wiki/w/Structure_set), [JSON format](https://minecraft.wiki/w/Structure/JSON_format)) | One placement attempt per spacing × spacing region with a bounded offset (villages 34/8 chunks); jigsaw structures reach at most 128 blocks from their start | Bounded reach makes a fixed halo sufficient |
| 18 | **Boris the Brave, infinite modifying in blocks** ([post](https://boristhebrave.com/2021/11/08/infinite-modifying-in-blocks)); **marian42, infinite WFC** ([post](https://marian42.de/article/infinite-wfc/)) | Order-independent infinite generation by offset block layers at ~4× cost; seams regenerated on an offset grid with deterministic corner patches | Alternatives if a one-ring halo proves too small |
| 19 | **Sepp 2018, "Infinite Procedural Infrastructured World Generation"** (Tartu MSc, [PDF](https://core.ac.uk/download/237085004.pdf), **snippet only**: 403) | Multi-tier infinite road networks, cities and power lines generated deterministically piece by piece | Precedent for tiered infinite networks |

Not found: published default PCG radii, measured `writeBuffer` throughput in MB/s, any primary source on MSFS
vegetation tile caching, and a primary source that makes MST or A* local beyond LayerProcGen's band search and
owner rule. The RNG-for-MST substitution in §4 rests on a textbook property (MST ⊆ RNG ⊆ Gabriel ⊆ Delaunay), not on
a source read for this ticket.

## 4. Candidate architectures

### Forest instances

| | A. Fix the main-thread scatter | **B. Worker tile pyramid + persistent slabs + per-backend culling** | C. GPU placement (Horizon-style) |
| --- | --- | --- | --- |
| **How** | Keep placement on the main thread; per-tile tier classification instead of per-instance refresh; `addUpdateRange` per changed tile; lattice heights; bigger far tiles | Data-only layer specs go to a shared worker pool; workers place per tile (64 m near, 256 m T2, 1 km T3) from cached lattices and return compact records; the main thread writes each tile once into a per-species slab; WebGPU culls and picks LOD in a compute pass with indirect draws, WebGL2 culls tiles on the CPU and compacts ranges | A compute shader places T2/T3 instances from a height + cover texture each frame or per tile; CPU placement only for T0/T1, `query()` and WebGL2 |
| **Main thread / frame** | 1–4 ms while flying (placement at 2–5 µs/tree × 4.5k trees/s at 100 m/s, plus tile writes); T3's ~300k far instances still impossible | ≤ 1 ms WebGPU, ≤ 2 ms WebGL2 (intake + slab writes + tile walk) | ≈ 0 for T2/T3 on WebGPU |
| **Workers** | none | ~0.1 core sustained at 100 m/s | height/cover textures still built in workers |
| **Seams / determinism** | same as today (pure `placeTile`) | same; worker and main thread run the same `placeTile` | GPU floats vs JS doubles: GPU and CPU placements differ, so `query()` (collision) and WebGL2 disagree with what is drawn |
| **WebGL2** | same path | CPU path, T3 off | needs a second, CPU path anyway |
| **Work** | small | medium–large (scatter, trees, biomes) | large: density, cover and biome tables ported to TSL, height clipmap |
| **Verdict** | not enough: fine for T0–T1, fails T3 and flight | **recommend** | revisit later for T3 on WebGPU only |

### Settlement network

| | N1. Re-centre the disc | **N2. H3 region tiles with a halo** | N3. Whole planet once |
| --- | --- | --- | --- |
| **How** | Re-run today's `generatePopulation` + `generateNetworks` in a worker when the camera moves ~12 km | Regions are coarse H3 cells (edge ≥ 12 km, the measured max link span); each region is built from its cell plus the one-ring around it, with local rules (below), and owns the links whose lower settlement id lies in it | Build the whole network at startup |
| **Cost** | 0.14 s (24 km) – 0.68 s (48 km) per re-centre | ~0.2–0.3 s per region (≈ a 24 km disc), one new region per ~4 min at 100 m/s | demo globe (181,000 km²) at 500 m cells ≈ 280k cells: tens of seconds (extrapolated); fine at 2 km cells for trunk links only |
| **Seams** | **bad:** populations change (10/57 within 10 %), 7 % of road cells move, roads and their cuts jump | deterministic by construction once the global steps are made local | none, but finite worlds only |
| **Verdict** | reject | **recommend** (local level) | use for the **trunk level** on planets only, which N2 gets for free from a coarser region level |

The local rules N2 needs (all in `threejs-city`):

1. **Population per settlement from its tier and the habitability of its market area**, not from a disc-wide Zipf
   rank; rural people per cell from a local density rule; no disc-wide largest-remainder rounding.
2. **Plan links with a local proximity graph** (relative-neighbourhood graph, which contains the minimum spanning
   tree and is decided by the nodes inside each link's lune) plus gravity links checked only against nodes in the
   halo. 82 % of today's road links are already RNG links.
3. **A* bounded to an ellipse** around each link (detour factor), with arrays sized to that corridor.
4. **Deterministic reuse:** a link gets the reuse discount only from links of a higher class, or of the same class
   with a lower link id, all of which the halo contains.
5. **Two levels:** trunk links (highway, rail, power line between towns and up) from a coarse region level at
   ~2 km cells; roads and tracks from the fine level. On the demo globe the coarse level covers the whole planet in a
   few regions, which replaces the separate planet-corridor heuristic for anything visible from the air.

## 5. Recommendation

### Architecture

1. **One shared worker pool** (`threejs-biomes`), extracted from `WorldTerrain`: `min(4, cores − 1)` workers, each
   holding a `World` copy and caches. Jobs: terrain chunk, lattice tile, creek tile, scatter tile, population/network
   region. Jobs go to the worker that owns their key (hash of the key), so caches never duplicate and no
   `SharedArrayBuffer` (and its COOP/COEP headers) is needed. Priority: holes in the terrain, then T0/T1, L0 lattice
   and creeks, T2, network regions, then T3 and L1.
2. **A world-anchored tile pyramid**, keyed `(level, face, ix, iz)` (face −1 on flat worlds), every tile a pure
   function of `(seed, world version, options, key)`:

   | Layer | Tile | Ring (WebGPU / WebGL2) | Contents |
   | --- | --- | --- | --- |
   | L0 lattice | 1 km, 16 m cells, 512 m halo | 2 km | heights, the pure cover terms, creek routing (common 69) |
   | L1 lattice | 2 km, 32 m cells, 1 km halo | 8 km / 3 km | coarse heights, cover, riparian (common 69) |
   | Near scatter (T0/T1, understory, rocks) | 64 m | ≤ 120 m × k / ≤ 90 m × k | exact heights |
   | T2 scatter | 256 m | ≤ 1.5 km / ≤ 0.8 km | heights and cover from L0 |
   | T3 scatter | 1 km, canopy species only | 1.5–6 km / off | kept-rank prefix, heights and cover from L1 |
   | Network region | coarse H3 cell, edge ≥ 12 km, one-ring halo | regions within `viewDistance` (24 km) | settlements, land use, links, a segment hash for `corridorAt` |
   | Trunk region | coarser H3 level, ~2 km cells | whole planet / ~100 km | towns and up, highways, rail, power lines |

3. **The cover field is a function, not a buffer.** `coverAt(x, z)` combines the pure terms (biome target, moisture,
   aspect, slope, treeline, patch noise; common 67) with terms read from deterministic caches: riparian from creek
   tiles, zero cover in corridors from the network region's segment hash (common 68), land use from the region's
   cells (common 73). Scatter workers call it per point (bilinear on the lattice); terrain chunks call it per vertex
   for the T4 `forest` attribute; the T5 planet bake calls it per texel. One function, so every tier agrees.
   - Jobs are **dependency-ordered** (network region → creek tile → chunk / scatter tile), so a chunk is built after
     the caches it reads. A region landing late marks touched chunks stale through the existing `onChange(region)`
     path; that is rare because regions are prefetched one ring ahead.
4. **Scatter on the main thread does three things only**: take finished tiles from workers, write each into a
   per-species slab (a free-list of tile ranges in one instanced/storage buffer, `addUpdateRange` per tile), and
   drop tiles that left the ring. No per-instance work on WebGPU. Writes are coalesced into a few large ranges per
   frame, never thousands of small ones (Firefox spends most of such frames in `writeBuffer`, source 13).
   - **Records:** 32 B per far instance on the GPU (position + scale, yaw + tint + rank + variant), ≤ 16 B on the
     CPU; the 80 B matrix record stays for near tiles only.
   - **WebGPU:** one compute pass per frame over live slab ranges: frustum, distance, T3 keep-rank, dithered
     crossfade value; `atomicAdd` into per-LOD index lists and the `instanceCount` of an indirect args buffer; one
     indirect draw per species and LOD (`setIndirect`). Indices start at 0, so the optional `indirect-first-instance`
     feature is not needed. The vertex stage reads the index list from storage, which core WebGPU allows but
     compatibility mode does not (0 vertex-stage storage buffers, source 8): such devices take the WebGL2 path.
   - **WebGL2:** per-tile frustum test on tile bounds; tiles inside one tier band contribute their whole range;
     only tiles straddling a band boundary (± hysteresis) are split per instance. Visible ranges are copied into a
     compact per-species buffer only when the set of (visible tile, tier) pairs changes, i.e. on rotation or tile
     arrival, never per metre.
   - **T0/T1** (a few hundred instances) keep per-instance LOD and the dithered crossfade on both backends, and are the
     only tier that casts shadows.
5. **Population and network regions** (above) run in the same pool and feed corridors, land use, road meshes near the
   camera and planet night lights.

### Per-frame budget split

Streaming work only; draw submission and GPU raster are forest-lod's (≈ 72 draws + T0 shadows, ~4–5 ms GPU).

| Budget | WebGPU, 60 fps (16.7 ms) | `?webgl`, 30 fps (33.3 ms) |
| --- | --- | --- |
| Main thread, streaming (tile intake, slab writes, tile walk, cull dispatch or CPU cull + compaction) | **≤ 1.0 ms** average, ≤ 2.5 ms peak | **≤ 2.0 ms** average, ≤ 4 ms peak |
| Main thread, forest draw submission (forest-lod's draw count) | ≤ 1.5 ms (not measured here) | ≤ 3 ms (not measured here) |
| Upload | ≤ 256 KB/frame average, 1 MB cap (at 100 m/s it is ~3 KB/frame) | ≤ 512 KB/frame average (compaction on rotation), 1 MB cap |
| GPU compute cull | ≤ 0.3 ms for ~400k instances (estimate, unmeasured) | — |
| Workers, sustained at 100 m/s | ~0.1 core: L0 lattice 13, creeks L0 10–42, L1 lattice + routing 22, near tiles 16, T2 8, T3 19, network 1 ms/s (×1.3–1.5 on a gaming CPU) | ~0.07 core (no T3, L1 to 3 km) |
| Workers, startup | ~2 s worker time to a complete T0–T2 view (L0 lattice 0.64 s, creek L0 0.42 s, T2 0.25 s, home network region 0.15–0.3 s; ~0.7 s wall on 3 workers), then ~9 s for T3, L1 and creeks L1 (~3 s wall), faded in while T4 shows | ~1 s, then ~3 s |
| CPU memory | ~6 MB far instance records, ~3 MB lattices, ~1 MB creek polylines, ~2 MB network regions | ~3 MB |
| GPU memory | ~20 MB instance slabs (400k × 32 B + 50 % slack) + 2 MB index lists; ≤ 200 MB impostor atlases (height-scaled, texture arrays); ≤ 60 MB tree meshes (species on demand); ~4 MB terrain `forest` attribute → **≈ 290 MB** | ~2 MB slabs; ≤ 64 MB atlases (512²); ≤ 40 MB meshes → **≈ 110 MB** |

Per tier (WebGPU ring; 15k canopy trees/km², 100 % forest, worst case):

| Tier | Tile | Instances in ring | Worker cost per tile (measured parts) | Main thread | Culling WebGPU / WebGL2 |
| --- | --- | --- | --- | --- | --- |
| T0 + T1 | 64 m | ~675 | ~2.6 ms (exact heights, 40 µs/tree) | per-instance LOD + crossfade, < 0.05 ms | CPU per instance / same |
| T2 | 256 m | ~106k (WebGL2: ~30k to 0.8 km) | ~1.8 ms including Poisson (≈ 1k trees at 1.8 µs, lattice heights) | one ~32 KB slab write per tile | compute + indirect / CPU tile frustum + compaction |
| T3 | 1 km | ~294k kept | ~15 ms Poisson + ~5 ms kept prefix (2.8k trees/km² on average; check the rank before sampling) | one slab write per tile | compute with keep-rank / off |
| T4 | terrain chunk | 0 | +1 cover evaluation per vertex (the sample is already taken) | 0 | terrain |
| T5 | planet bake | 0 | `coverAt` per texel at bake time | 0 | — |
| L0 / L1 lattice | 1 km / 2 km | — | 28 ms / 26 ms core sampling (≈ 0.1 s with halo, shared with neighbours through the cache), + creek routing (common 69) | 0 | — |
| Network region | coarse H3 | — | ~0.2–0.3 s | road and pylon meshes near the camera (not measured) | — |

The parametric forest-detail option (forest-lod) scales the T2/T3 rings, T3 on/off and atlas sizes, and with them
every row above.

### What it needs from each package

- **`threejs-scatter`**
  - Data-only layer specs (placement rules + a named density spec) that a worker can rebuild; geometry and material
    stay on the main thread.
  - The tile pyramid (64 m near, 256 m T2, 1 km T3) with per-group tile ranges; T3 keep-rank from the existing
    per-point random (`u`, record index 19) or a blue-noise rank (forest-lod).
  - Heights from a supplied lattice for T2/T3; exact heights for near tiles. All groups of a tile share one lattice
    read instead of sampling the terrain seven times.
  - Persistent per-species slabs with a tile-range allocator and `addUpdateRange` per tile; drop the 1 m full refresh
    (`refreshDistance` stays only for the near tier).
  - WebGPU compute cull + indirect draws; WebGL2 tile culling + range compaction; dithered crossfade for T0/T1.
  - `query()` keeps working by running the same `placeTile` on demand.
- **`threejs-trees`**
  - `createVegetationLayers` returns data-only specs plus GPU assets; the `density` closure (`layers.ts:61`) becomes a
    data rule (species weight from the biome tables × `coverAt` × niche rules from common 67/70).
  - Species built on demand (only biomes in range), impostor bakes cached in IndexedDB and baked lazily, atlas sizes
    by tree height, so GPU memory stays inside the budget above; the far level and atlas arrays from forest-lod.
  - Expose each species' `k` so tiles can be assigned to tiers per species.
- **`threejs-biomes`**
  - A `WorldWorkers` pool shared by terrain, lattices, creeks, scatter and the city regions; a generic job protocol in
    `worker.ts` (today `world` + `build` only); key-affine caches with size limits; dependency-ordered jobs.
  - L0/L1 lattice tiles (shared with creek tiles), `coverAt` with its pure and cached terms, and the T4 `forest`
    chunk attribute; `coverAt` in the T5 bake.
- **`threejs-city`**
  - Tile-able population: local population and rural rules, no disc-wide normalisation; regions keyed by coarse H3
    cells with a one-ring halo; a trunk level at ~2 km cells.
  - Tile-able networks: RNG-based planning, ellipse-bounded A*, deterministic reuse order, link ownership by region;
    a segment hash for `corridorAt` (cleared width and type, common 68) usable inside workers.
  - Runs inside the shared pool; replaces the planet-corridor heuristic for anything visible from the air.
- **`example/shared/demo-world.ts`**: wire the network into `createDemoWorld` (not called today), pass data-only
  density specs, set per-backend rings from the forest-detail option.

## 6. Open questions

1. **Local population rule.** Can the demo defaults of common 73 (1 city of ~500k, 2 towns, 20 villages, ~150
   hamlets, ~450 farmsteads in 24 km) be produced with settlement size set by tier and market-area habitability,
   without a disc-wide Zipf rank? Today 600k people give no city at all (8 towns, 76 villages, 148 hamlets).
2. **Network shape.** Is an RNG-based plan acceptable where it differs from today's spanning tree + gravity links
   (18 % of road links)?
3. **Async cover terms on terrain.** Do dependency-ordered jobs keep chunk rebuild churn low enough, or do the cached
   terms (creeks, corridors, land use) need a camera-centred cover texture instead of the vertex attribute?
4. **Lattice heights.** Is a 16 m lattice good enough for T2 on steep mountains (mean error 0.04 m measured on gentle
   land; maximum error on cliffs not measured), and 32 m for T3?
5. **GPU side.** What do the compute cull pass and three.js r186's indirect path cost at ~400k instances, and how
   much main thread does forest draw submission take on each backend? Needs the browser (baseline, common 65).
6. **Planet frames.** Per-tile tangent frames for scatter tiles (fixes forest-lod's 2.9° tilt at 6 km) or
   per-instance radial up?
7. **Cube-face edges.** Do scatter tiles, lattices and network regions join across the planet's cube-face edges (the
   same open question as creek tiles)? H3 regions avoid it for the network; the lattices do not.
