# Research: creek networks in infinite and planet worlds

Asset for [common 69](../issues/69-research-creek-networks-in-infinite-worlds.md) on the map
[Forests from ground to orbit](../map.md). Written 2026-12-08. Builds on [forest-lod.md](forest-lod.md) (common 64): creeks
feed the shared **forest-cover** function, with riparian strips 20–80 m wide along channels (from the common 67
grilling).

## TL;DR

**Recommendation: "creek tiles".** Run tile-wise flow routing on a fixed, world-anchored lattice, with a padding
(halo) of context around each tile, in workers. It reuses the Priority-Flood → D8 → accumulation code that already
ships in `threejs-water` (`hydrology.ts`). This is the bounded-context pattern of LayerProcGen and
TerraFirmaCraft-style partitioning. The routing runs on the real terrain heights, so creeks always run downhill,
merge at confluences, have a catchment area and a Strahler order, and end in the sea or in today's noise rivers.

Measured on the default world (seed 11):

- **Seams.** 1 km tiles at 16 m cells with a 512 m halo agree with a 6 km reference run on:
  - **100 %** of creek cells (the creek mask);
  - **100 %** of D8 flow directions;
  - **98 %** of Strahler orders;
  - **99 %** of catchment areas, within 5 %, once area is clamped at 0.25 km².
- **Cost.** About **105 ms per tile** in plain JS, and about 26 ms once neighbouring tiles share cached height samples.
  Almost all of that is sampling `World.sampleAt` (6.3 µs per call). The routing itself is a few ms.

The other candidates each fail on something that matters here:

- **Noise creeks** have no flow direction and no confluences. They also do not sit where water collects: 91 % of
  today's noise-river channel cells drain less than 0.04 km².
- **Dendry** would have to replace the terrain generator, and costs about 30–40× `sampleAt` per sample.
- **Partition-local tracing** has exact seams, but no creek can cross a partition border.
- **Erosion simulation** only works on bounded maps.

What each package needs:

- **Routing primitives** move down to `threejs-heightfield`, where both biomes and water can use them.
- **`threejs-biomes`** owns a creek layer:
  - a deterministic tile cache, also built inside the chunk workers;
  - a `creekAt` query;
  - a band-limited carve in `sampleAt`;
  - the riparian term of the forest-cover function.
- **`threejs-water`** draws creek ribbons from the creek polylines, with flow along them.
- **`threejs-scatter`** keeps the channel clear, and uses the riparian strip in the density callback.

Far from the camera, creeks are a forest-cover input only, carried by a coarser second creek-tile level.

## 1. What the repo has today (facts read 2026-12-08)

- **Rivers are one noise field.** `RiverOptions` is at `packages/biomes/src/world.ts:79-95`. The defaults are
  `scale 3400`, `width 0.018`, `valleyWidth 0.11`, `depth 3` and `maxHeight 320` (`world.ts:294`).
  - In `sampleAt` (`world.ts:584-608`), a river is where a warped `|fbm|` field is near zero, masked by height,
    coast and volcanoes.
  - The water surface comes from a smoothed low-frequency height (`base + hills·0.35 + mountains·0.15`), not from
    flow. The channel is a trench `depth` metres below that surface.
  - `river` and `valley` (0…1) go into `WorldSample`. The `valley` term adds moisture (`riverMoisture`, `world.ts:639`).
  - There is no size class, no direction and no network. The zero set of a smooth field is a set of disjoint
    curves, so these rivers never branch and never meet.
- **Bounded-map hydrology.** `packages/water/src/hydrology.ts` contains:
  - Priority-Flood+ε filling (`:191`), D8 receivers (`:239`) and accumulation in topological order (`:274`);
  - `analyzeHydrology` (`:297`), which gives lakes, rivers from `riverArea` 0.25 km², and widths
    `4·(A/1 km²)^0.5` clamped to 1.5–120 m;
  - `riverModifiers` (`:583`), which carves rivers as `FlattenPath` modifiers;
  - `hydrologyWaterAt` (`:649`);
  - spherical `gravity`, which handles tangent-frame heights on planets.

  It runs only on a caller-chosen rectangle: `example/water/vanilla/water.ts:1602,1662` and
  `example/biomes/vanilla/terrain.ts:927`. `createDemoWorld` never calls it.
- **Consumers of the river field.**
  - `Rivers` (`packages/water/src/rivers.ts`) streams 128 m tiles and builds water wherever
    `river ≥ minStrength` and `waterLevel` is set (`:447-454`). It derives flow from the surface slope (`:140-146`).
    The demo streams it to 1.8 km (`example/shared/demo-world.ts:943`).
  - Chunks pack `river` into `climate.z` (`packages/biomes/src/chunk.ts:270,371`). The terrain shader turns it into
    wet mud (`terrain-material.ts:491,520`).
  - The planet bake tints channels and adds riparian greening (`planet-maps.ts:172,309-332`).
  - The demo's vegetation density only removes plants below `waterLevel + 0.35` (`demo-world.ts:986-1006`). There
    is no bank or riparian logic.
- **Plumbing that constrains a creek layer.**
  - `World.addModifier` calls `prepare()`, which rebuilds the whole `ModifierGrid` (`world.ts:437,461-489`).
  - `WorldTerrain` re-posts the **entire** `world.options`, modifiers included, to every worker on every change
    (`terrain.ts:580-583`, `worker.ts:27-29`). Streaming thousands of creek modifiers through that path would not
    scale.
  - Chunks sample with `minWavelength = 0` at every LOD (`chunk.ts:208`), so a narrow carve would alias on coarse
    chunks.
  - Terrain LOD reaches 1 m chunks with 33² vertices (`terrain.ts:53-60`). That is centimetre spacing at the camera,
    about `d/64` m at distance d.
- **Packages.** `threejs-water` depends on `threejs-biomes`. Both depend on `threejs-heightfield`.

## 2. Measurements (probe scripts, run 2026-12-08)

Setup: Node 24, default `World` with seed 11 (a land window at x ≈ −1.5 km, z ≈ −5.5 km), and the repo's own
`sampleGrid` / `analyzeHydrology`. The creek threshold is a catchment of 0.04 km² (see §3, channel heads). The scripts
live in the session scratchpad and are not committed.

| What | Result |
| --- | --- |
| `World.sampleAt` cost | 6.30 µs/call (5.31 µs with `minWavelength` 16) |
| Reference routing, 6 km square at 8 m (751² cells) | 3.47 s sampling + 0.23 s analysis |
| Creek network ≥ 0.04 km² in 36 km² | Strahler 1: ~48 km, 2: ~23 km, 3: ~12 km, 4: ~1 km (D8 cell-length count) → drainage density ≈ 2.3 km/km² |
| Creek cells inside a noise-river valley / channel | 50.5 % / 27.2 %; flow-routed creeks largely ignore the noise rivers |
| Noise-river channel cells draining < 0.04 km² | **91 %**; the noise channels are not where water collects |
| Noise-river water cells with no lower wet neighbour | 207 of 29,478 (0.7 %); the river surface has pits, so it has no consistent downhill |
| Tile 512 m, halo 0 / 256 / 512 / 1024 m (8 m cells): creek-mask recall | 14.9 / 83.9 / 98.5 / 100 % (precision 51 → 100 %) |
| Tile 1024 m, halo 0 / 256 / 512 / 1024 m (8 m cells): creek-mask recall | 59.8 / 98.6 / 100 / 100 % |
| Tile 1024 m + halo 512 m, 8 m cells | mask 100 %, D8 dir 100 %, Strahler 98.3 %, area ≤ 0.25 km² within 5 %: 99.2 %, **≈ 415 ms/tile** |
| Tile 1024 m + halo 512 m, **16 m cells** | mask 100 %, D8 dir 100 %, Strahler 98.2 %, area ≤ 0.25 km² within 5 %: 99.4 %, **≈ 105 ms/tile** |
| Same, area clamped at 1 km² instead | only 83–85 % within 5 %; clamp size at ≤ 0.25 km² for seam safety |
| ±32 m riparian strip around creeks | covers 14.8 % of the land window |
| Same strip from a 16 / 32 / 64 m lattice vs 8 m (IoU) | 73–76 % / 63–69 % / 38–46 %; the lattice choice moves creeks, so keep one lattice per LOD level |
| Pure-function proxies for that strip (area-matched IoU) | concavity at 64–128 m: 27–28 %; noise `valley`: 25 %; random: 8 % |
| Coarse-lattice routing cost (no halo) | 16 m: 25 ms/km²; 32 m: 6.6 ms/km²; 64 m: 1.7 ms/km² |

The 6 km reference is itself bounded, so the seam numbers measure agreement with a larger context, not with an
infinite one. That is the right test for creeks. Catchments above ~1 km² need more context than a 512 m halo
provides, and that is why size is clamped.

## 3. Survey

| # | Source | What it says / does | Fit here |
| --- | --- | --- | --- |
| 1 | **Strahler / Horton stream order** ([Wikipedia: Strahler number](https://en.wikipedia.org/wiki/Strahler_number)\*; [Britannica: drainage patterns](https://britannica.com/science/river/Drainage-patterns)\*) | Two streams of order n make order n+1. The bifurcation ratio is ≥ 2 by definition, and about 3–5 in many basins. Low orders make up most of the network length. | Matches our probe (48 : 23 : 12 km). Order is useful for classing and debugging, but 2 % of cells flip order across seams, so visuals use clamped area instead. |
| 2 | **Channel heads** (Montgomery & Dietrich 1988, *Nature* 336:232, [doi](https://www.doi.org/10.1038/336232A0)\*) | Channels start where the catchment is large enough. The source area needed falls as the valley gets steeper (5–45°). | Creek threshold `sourceArea` (0.04 km² default), optionally scaled by slope (A·Sᵏ ≥ C). Arid biomes get larger source areas. |
| 3 | **Hydraulic geometry** (Leopold & Maddock 1953, [USGS PP 252](https://pubs.usgs.gov/publication/pp252)\*) | Downstream width grows as w = aQ^b with b ≈ 0.5, and discharge is often taken to scale with drainage area. The exponent is not universal. | Already in `hydrology.ts` (`widthExponent` 0.5). Creeks come out 0.8–2 m wide for 0.04–0.25 km². |
| 4 | **Priority-Flood** (Barnes, Lehman & Mulla 2014; cited in `hydrology.ts`), **parallel tiled versions** (Barnes 2016, [arXiv 1606.06204](https://arxiv.org/abs/1606.06204v1)\*; Barnes 2017, [arXiv 1608.04431](https://arxiv.org/abs/1608.04431)\*) | Tiles are solved separately. A small spill-over graph built from tile perimeters then gives the global answer; flow accumulation uses a fixed number of communication events per cell. | Shows tiling is the standard way to scale routing. Their exact global stitch needs the whole domain, so on an infinite world we use a halo instead (measured in §2). |
| 5 | **Breaching vs filling** (Lindsay 2016, *Hydrol. Process.* 30:846, [PDF](https://jblindsay.github.io/ghrg/pubs/2016_Lindsay_HP.pdf)\*) | Hybrid sink removal: carve a channel through shallow depression rims, and fill the deep ones. | The carve breaches pits up to a maximum depth (§5). Deeper pits end the creek. |
| 6 | **LayerProcGen** (R. S. Johansen, [docs](https://runevision.github.io/LayerProcGen/), [effect distance](https://runevision.github.io/LayerProcGen/md_EffectDistance.html)\*; fetch failed, so from search) | Infinite, deterministic, *contextual* generation in layers. A chunk's padding must be at least the **effect distance**. Too little padding keeps determinism but breaks seam integrity. | This is the creek-tile contract: halo ≥ effect distance (512 m measured). Layers form a DAG: heights → creek tiles → carve, cover, water and scatter. |
| 7 | **"Why are rivers so complicated?"** (alcatrazEscapee / TerraFirmaCraft, [gist](https://gist.github.com/alcatrazEscapee/8bd54572c8d3fe070d1ed92704dd6aed), read) | Sorts methods into context-free, bounded and unbounded. Noise rivers have no direction, cycles are common, and they have no source, drain or flow accumulation. Partition methods (TFC2 islands, the Streams mod's 16×16-chunk regions, TFC-TNG watersheds) bound the problem, but rivers never cross partitions. | Rules out pure noise for real networks. Bounded context is the only kind that works for infinite worlds. |
| 8 | **Plate-local rivers** (Davis 2026, [arXiv 2610.00301](https://arxiv.org/pdf/2610.00301), read) | Rivers are traced downhill per Voronoi-like plate on a low-res grid, with heights made monotone along each path, and cached lazily per plate (2.3–10 ms per plate, C++). Terrain blends to the river height on demand (1.13 µs per sample with an exhaustive segment scan). Downhill flow is guaranteed by keeping rivers a margin away from plate borders. Highest Strahler order is 2. | We borrow monotone bed heights and on-demand distance and height blending. The partition itself is rejected for creeks: plate borders become channel-free bands. |
| 9 | **Dendry** (Gaillard et al., I3D 2019, [paper](https://www.cs.purdue.edu/cgvlab/www/resources/papers/Gaillard-2019-Dendry_A_Procedural_Model_for_Dendritic_Patterns.pdf), [code](https://github.com/mgaillard/Noise), read) | A **locally computable** dendritic function. Jittered key points per grid level connect to their lowest neighbour (7×7 at level 0, 5×5 above), steered by a control function. It returns the distance to the implicit tree, and terrain heights come from that tree. Only 0.8 % depression area, against 24–36 % for ridged or multifractal noise. Cost: 47 s for 512² with n = 1, and 269 s for 1024² with n = 3, on one laptop core (≈ 180–260 µs/sample); about 10 s for 512² on four cores. | The best *pure-function* option. But it makes its own terrain: creeks run downhill on Dendry's heights, not on our hills and mountains. At ~30–40× `sampleAt` cost it needs caching anyway. Revisit if the terrain generator is ever rebuilt around drainage. |
| 10 | **River networks for instant procedural planets** (Derzapf, Ganster, Guthe & Klein, *CGF* 30(7) 2011, [EG](https://diglib.eg.org/handle/10.1111/v30i7pp2031-2040)\*; full text 403) | River-first on a planet. A coarse base network is refined during fly-throughs by GPU subdivision, and builds "complete planets with river networks within seconds". | Planet precedent for a coarse-to-fine river hierarchy. It is river-first, so it would replace our terrain. |
| 11 | **Génevaux et al. 2013**, *Terrain generation using procedural models based on hydrology* ([PDF](https://www.cs.purdue.edu/homes/bbenes/papers/Genevaux13ToG.pdf)\*) | Grows a hierarchical drainage graph inland from the coast outlets, then builds terrain from river and procedural patches. | Bounded and river-first. Out for infinite worlds. |
| 12 | **Procedural Riverscapes** (Peytavie et al., *CGF* 38(7) 2019, [PDF](https://www.cs.purdue.edu/homes/bbenes/papers/Peytavie19CGF.pdf)\*) | Takes bare-earth heightfields, derives hydrologically inspired river trajectories, carves riverbeds by river type (Rosgen classes, per a snippet only), and builds a water-surface tree. Covers meanders through rapids. | The model for later creek-scale detail: bed shape by slope (step-pool vs riffle) and rapids. Not needed for v1. |
| 13 | **Stream-power erosion** (Cordonnier et al. 2016, [CGF](https://diglib.eg.org/handle/10.1111/cgf12820)\*; Tzathas et al. 2024, analytical solution, [CGF](https://diglib.eg.org/handle/10.1111/cgf15033)\*; **FastFlow**, Jain et al. 2024, [CGF](https://diglib.eg.org/handle/10.1111/cgf15243)\*) | Physically based terrain where valleys and channels agree. The analytical version avoids thousands of iterations, and FastFlow does flow and depression routing on the GPU in O(log n) / O(log² n) passes (≈5× and 34–52× faster on 1024²). | Bounded domains. The erosion changes heights everywhere, so every consumer (far LOD, planet bake, city) would need stored eroded heights. No compute on WebGL2. Rejected for infinite and planet worlds, but could be a bake option for bounded demo maps. |
| 14 | **Erosion filter noise** (runevision 2025–26, [80.lv](https://80.lv/articles/fast-terrain-erosion-filter-that-emulates-erosion-without-simulation), read; [blog](https://blog.runevision.com/2026/03/fast-and-gorgeous-erosion-filter.html)\*) | A noise "filter" on any height function that gives branching gullies and ridges. Every point is evaluated in isolation, so it is GPU-friendly and chunk-friendly. | A cheap way to give hillsides gully texture that creek tiles would then route along. It is a terrain look, not a network with flow and area. A later terrain ticket, optional. |
| 15 | **mapgen4 rivers** (Red Blob Games, [notes](https://simblob.blogspot.com/2018/10/mapgen4-river-representation.html)\*, [code](https://raw.githubusercontent.com/redblobgames/mapgen4/main/map.ts)\*) | Downslope pointers and flow on a Delaunay/Voronoi dual mesh, with rainfall-weighted accumulation, drawing only the larger rivers. The author notes grid artefacts. | A graph variant of candidate C. A jittered point graph would avoid D8 zig-zag, at the cost of an irregular lattice that is harder to align across tiles. |
| 16 | **Riparian zones** (Naiman & Décamps 1997, *Annu. Rev. Ecol. Syst.* 28:621\*; Welsch 1991, USDA NA-PR-07-91 three-zone buffer, via [Wikipedia: riparian buffer](https://en.wikipedia.org/wiki/Riparian_buffer)\* and [EPA BMP](https://www.epa.gov/system/files/documents/2021-11/bmp-riparian-forested-buffer.pdf)\*; [Colorado Plateau riparian communities](https://webarchive.library.unt.edu/eot2008/20090116112837/http:/www.cpluhna.nau.edu/Biota/riparian_communities.htm)\*) | Riparian zones are unusually species-rich interfaces, shaped by flooding and channel processes. Buffers are zoned: undisturbed woody vegetation at the stream, managed forest upslope, then a herbaceous filter strip. In dry country, creeks carry **gallery forests** (alder, willow, cottonwood) as mesic strips through arid land. | Supports the 20–80 m strip decision. Riparian growth is a *species shift* inside forests and the *only trees* in grassland or semi-arid biomes, which makes it visible from the air. Exact zone widths are unverified (snippet only). |

\* Taken from a search result, abstract or listing only; the full text was not read. "Read" means the page or PDF
text was read for this ticket.

## 4. Candidates compared

Shared assumptions: creeks are the size class below today's noise rivers, ≈ 0.5–3 m wide. They must look right
within ~1–2 km on the ground. Beyond that they act only as a forest-cover input: the riparian strip of 20–80 m.

| | A. Noise creeks | B. Dendry-style dendritic function | **C. Creek tiles (halo routing)** | D. Partition-local tracing |
| --- | --- | --- | --- | --- |
| **How** | A second, finer `\|fbm\|` zero set (or an erosion-filter gully field) masked to valleys and moisture, inside `sampleAt` | Implicit tree of jittered key points per level, steered by our low-frequency elevation, carving its own valleys | 1 km tiles on a fixed 16 m lattice with a 512 m halo: Priority-Flood+ε → D8 → accumulation → polylines with area, order, width and monotone bed; built in workers | Fixed partitions (plates or cells). Trace downhill per partition, keeping creeks a margin away from its borders |
| **Cost** | ≈ one more fbm per sample (an estimate: `sampleAt` is 6.3 µs total) | ≈ 180–260 µs/sample in C++, single-thread (paper); needs a cache in JS | **105 ms per tile** (≈ 26 ms with a shared height cache) in workers; queries ≈ sub-µs with a segment hash | ms per partition (C++); ~1 µs per query |
| **Determinism / seams** | Pure function: perfect | Pure function: perfect | Deterministic per tile key. Measured: mask 100 %, D8 100 %, order 98 %, area 99 % within 5 % | Exact by construction: no creek crosses a border |
| **LOD consistency** | Perfect, but band-limit the carve | Built in (levels) | Creeks do not depend on terrain LOD. Far cover uses a coarser lattice level, with crossfade | Per partition, like C |
| **Planet fit** | Native 3D noise | Needs a 2D grid per cube face; face edges | Lattice per cube face. Face edges are an open question | Works (Davis's cube and sphere toys); borders show |
| **Real drainage?** | No direction, no confluences (zero sets never branch), loops, climbs hills; today's analogue: 91 % of channel cells drain < 0.04 km² | Yes, on *its* terrain; our hills and detail can cut across it unless Dendry owns the height | **Yes, on the actual terrain**: downhill, branching, sized by catchment, ends in sea or noise river | Yes, inside a partition; creeks never cross partition borders |
| **Biomes** | New field + carve | Rework of the height function | Creek layer + cache + carve + cover term | Partition function + cache + carve |
| **Water** | Ribbons need a guessed flow | Flow from tree direction | Ribbons with flow from polylines | Same as C |
| **Scatter / cover** | Strip from a field: cheap | Strip from the distance to the tree | Strip from the segment distance | Same as C |
| **Verdict** | Good only as far-field cover hint; even then IoU vs real creeks ≈ 25–28 % | Best pure function, wrong owner of the terrain; park | **Recommend** | Exact seams, but artefact bands along borders; keep its monotone bed and on-demand blend ideas |

## 5. Recommendation: creek tiles

### Data and algorithm (layer 1: depends only on world heights)

- **Lattice.**
  - On flat worlds: cells at multiples of `cellSize` = 16 m in world x/z. The lattice must be world-anchored, not
    tile-relative, or seams break (the probe hit exactly this misalignment bug).
  - On planets: the cube-face (u, v) lattice from `cubeToSphere`, per face.
- **Tiles.** `tileSize` = 1024 m with `halo` = 512 m. A tile key is `(level, face, ix, iz)`.
- **Inputs.** Heights are sampled with `minWavelength` = 2 × `cellSize`. They include city modifiers, so creeks avoid
  or route around pads. They exclude the creek carve, which keeps the layer DAG acyclic.
- **Outlets.**
  - Sea cells (as today's `seaLevel`).
  - **Noise-river channel cells** (`river ≥ minStrength` and a finite `waterLevel`). Creeks then end where they reach
    a river, and the river's pits stop mattering. This needs a new `outlets` mask argument in the routing code.
- **Routing.** Use the existing code: Priority-Flood+ε, then D8, then accumulation (`hydrology.ts:191-292`). Skip
  lake detection in v1.
- **Creek cells.** A cell is a creek cell when `A ≥ sourceArea`, which is 0.04 km² by default. An optional slope term
  follows Montgomery & Dietrich, and a moisture term lets arid biomes have larger source areas or dry washes.
- **Size.** `A* = min(A, maxArea)` with `maxArea` 0.25 km². Then:
  - width `w = clamp(4·(A*/1 km²)^0.5, 0.6, 3)` m;
  - depth `max(0.3, 0.12 w)`;
  - riparian half-width `10 + 30·clamp(ln(A*/sourceArea) / ln(maxArea/sourceArea))` m, which gives the decided
    20–80 m strip.

  Strahler order is stored for classing and debugging, never for anything visible.
- **Monotone bed.** Walk downstream taking the running minimum of `terrain − depth`. This breaches shallow pits, as in
  Lindsay's selective mode. Where a breach would be deeper than `maxBreach` (2 m), the creek ends in a sink. A wet
  patch or pond there is an open question.
- **Output per tile.**
  - Polylines for the cells the tile **owns** (its core). Each segment runs from an owned cell to its receiver, so
    neighbouring tiles meet at shared lattice points, because D8 directions agree.
  - Per point: position, bed, width, depth, A*, order.
  - Smoothing as in `smoothPath` (2 passes), plus an optional sub-cell snap to the local across-flow minimum.
  - A small segment hash, for 64 m buckets.
- **Determinism.** Output is a pure function of `(seed, world options version, creek options, tile key)`, with no
  `Math.random`. Each terrain worker can rebuild any tile it needs and get the same bytes. The main thread does
  the same for scatter and water.
  - Invalidation goes through the existing `world.onChange(region)`.
  - Cross-engine float differences (V8 vs SpiderMonkey) can only change near-tie D8 choices, and both engines never
    share a session.

### Queries (layer 2) and consumers (layer 3)

- **`world.creekAt(x, z, out)`** returns the distance to the nearest creek, bed, width, depth, A*, flow direction and
  riparian half-width.
  - It looks only at the owning tile and its neighbours within `maxInfluence` (strip 40 m + carve falloff).
  - Expected cost is ≤ 1 µs. Davis measured 0.85 µs for an *exhaustive* scan of ~150 segments, and we hash.
  - Tiles that are not built yet return "no creek", and a later rebuild (region change) fixes that, exactly as with
    city modifiers today.
- **Carve** (`sampleAt`, after modifiers): `h = min(h, carve)`.
  - `carve = bed` inside `w/2`. Outside it, `carve = bed + depth + (d − w/2)·bankSlope`, with a bank slope of about
    0.6 (an incised V-gully on hillsides, a plain channel in flat valleys).
  - Monotone downstream by construction.
  - **Band-limited:** chunks must pass their vertex spacing, because `minWavelength = 0` today (`chunk.ts:208`). The
    carve keeps its full shape only while spacing ≤ w/3. Up to spacing ≈ 4w it widens and gets shallower, and beyond
    that it is skipped. That avoids jaggies (rule common 19).
  - Geomorph handles the parent/child difference.
- **Terrain material.** `climate.z = max(river, creekWet)`. This reuses the mud/wet bank path
  (`terrain-material.ts:520`), and needs no new attribute.
- **Water.**
  - A `Creeks` surface: ribbon meshes along the polylines within ~600 m, with surface = bed + depth·fill.
  - It uses the existing `'flow'` water material. Flow direction is the polyline tangent and speed is
    `√slope`-scaled, as in `hydrologyWaterAt`.
  - `waterAt` learns about creeks, which particles and vehicles use.
- **Scatter.**
  - Density goes to 0 within `w/2 + 1 m`.
  - Bank and aquatic species (reed, from common 70's list) peak at the bank.
  - Riparian species weights ramp with the strip factor `s = smoothstep(hw, 0.4·hw, d)`.
- **Forest cover** (biomes, the function from common 64/67): a riparian term from `s`.
  - In dry biomes (grassland, savanna, semi-arid) it adds cover: gallery forest.
  - In forested biomes it shifts the species mix toward riparian species.
  - Inside the channel, cover is 0.
  - The T4 `forest` vertex attribute and the T5 bake read the same term (see LOD below).

### LOD and far field

The creek-tile pyramid follows the same idea as the terrain LOD:

| Level | Lattice | Tile + halo | Ring (ground) | Feeds |
| --- | --- | --- | --- | --- |
| L0 | 16 m | 1 km + 512 m | 0 – 2 km | carve, water, scatter, exact riparian cover |
| L1 | 32 m | 2 km + 1 km | 1.5 – 8 km (cover only) | T3/T4 riparian cover |
| (L2, open) | 64 m | 4 km + 2 km | to ~25 km, or at altitude | T4 cover from 1.5–10 km altitude |

- The levels disagree somewhat: a 32 m lattice's strips match an 8 m lattice's at 63–69 % IoU. Crossfade the cover
  term over the 1.5–2 km band, the same band where T2 hands over to T3 in forest-lod.md.
- Pure proxies are much worse: about 28 % IoU at best, against 8 % for random. They are only good enough for a
  statistical riparian tint in the T5 planet bake, where a strip is far below a pixel.
- Creek *water* is never drawn beyond L0.
- At altitude, L0 turns off above ~1.5 km and L1 follows the T3 rule (3D distance).

### Planet

- Lattice per cube face, with elevation (above the sea sphere) used directly as hydraulic head. Then no geoid
  correction is needed. `hydrology.ts`'s `gravity` path solves the same problem for tangent frames.
- Halo cells across a face edge are sampled through `sphereToFace` of the neighbouring face. Creeks that cross the
  12 face edges come from two different lattices and may not meet exactly; that is an open question.
- Forest-lod's planet caveats still hold: scatter has a flat-frame up vector, and T3 is limited to ~3 km on planets.
- The demo globe (R = 120 km) is ~181,000 km². Creek tiles are only ever built around the camera, never for the
  whole planet.

### Performance budget

- **Startup.** An L0 ring of 2 km is about 16 tiles × 105 ms ≈ 1.7 s of worker time, or about 0.6 s with the shared
  height cache. An L1 ring to 8 km is about 50 tiles of 4 km² at 32 m. With halo, each tile samples a 4 × 4 km square
  (≈ 15.6k samples, ≈ 0.1 s), so the ring is ≈ 5 s of worker time, built lazily nearest-first while T4 fades in.
- **Flying at 100 m/s.** About 0.4 new L0 tiles per second, which is about 40 ms/s of worker time.
- **Main thread.** Only `creekAt` lookups from scatter density, until scatter placement moves to workers (forest-lod
  §4).
- **Memory.** ≈ 16 KB of Float32 heights per km² of L0 lattice cache (a tile plus its halo spans 4 km², 64 KB),
  plus polylines (~150 points/km² at a drainage density of 2.3 km/km²).

### Parametric options (rule common 12)

Proposed shape, on `WorldOptions`:

```ts
creeks: {
  enabled: true,
  sourceArea: 40_000, // m² of catchment where a creek starts
  maxArea: 250_000, // m²: size saturates here (keeps tile seams consistent)
  sourceSlopeExponent: 0, // 0 = constant threshold; >0 = steeper valleys start creeks sooner (Montgomery–Dietrich)
  aridity: 1, // 0…1: dry biomes need larger catchments / become dry washes
  cellSize: 16, tileSize: 1024, halo: 512, // routing lattice (realism ↔ cost)
  widthFactor: 4, minWidth: 0.6, maxWidth: 3, depthFactor: 0.12, minDepth: 0.3,
  bankSlope: 0.6, maxBreach: 2,
  riparianWidth: [20, 80], // m, total strip at sourceArea → maxArea (common 67)
  radius: 2000, farRadius: 8000 // L0 / L1 rings
}
```

## 6. What each package needs

- **`threejs-heightfield`** (new home for pure routing):
  - move `fillDepressions`, `flowReceivers` and `flowAccumulation` (plus a min-heap) here from
    `water/src/hydrology.ts`. Water re-exports them, so its API is unchanged;
  - add an `outlets` mask;
  - add a running-minimum bed pass with `maxBreach`.

  Biomes cannot import from water, because water depends on biomes.
- **`threejs-biomes`**:
  - `creeks` options and sanitising;
  - a `CreekTiles` cache keyed by `(level, face, ix, iz)`, with a shared height-lattice cache;
  - `world.creekAt`;
  - the band-limited carve in `sampleAt`, with chunks passing their vertex spacing;
  - `climate.z` wetness;
  - building tiles inside `worker.ts`, deterministically per worker, instead of shipping them as modifiers;
  - invalidation through `onChange(region)`;
  - the riparian term of the forest-cover function, plus the T4 attribute and T5 bake input;
  - planet face lattices.
- **`threejs-water`**:
  - a `Creeks` renderer (polyline ribbons, `'flow'` material, nearest-first tile streaming as in `Rivers`);
  - creek support in `waterAt`;
  - optionally an `analyzeHydrology` that accepts the outlet mask, so bounded demos get creeks too.
- **`threejs-scatter`** and the demo density callbacks (`example/shared/demo-world.ts:986`): channel clearing, bank
  species and riparian species weights from `creekAt`. Species lists come from common 70.
- **Terrain material** (biomes): nothing new beyond `climate.z`. Optionally, a gravel or rock bed tint where
  `creekWet` is high.
- **City / corridors** (common 68): roads crossing creeks need culverts or bridges, and the city exclusion predicate
  should mask creeks inside town footprints.

## 7. Risks and open questions

1. **Halo cost.** Most of the cost is sampling `sampleAt` 4× the tile area. The shared lattice cache is required, not
   optional. If 16 m routing is still too slow, try 16 m tiles of 2 km, which halves the halo overhead.
2. **D8 artefacts.**
   - Zig-zags: smoothing plus a sub-cell snap.
   - Parallel creeks on ε-filled flats. Use the slope term (no creek below a minimum slope), or turn flats into
     wetland.
3. **Lattice disagreement between levels** (63–69 % strip IoU for 32 m vs 8 m). Crossfade within the T2/T3 band.
   Prototype how visible the hand-off is from the air.
4. **Pits and ponds.** Deep depressions end creeks. Whether they should become small ponds (lake detection is not
   seam-safe unless the pond lies fully inside a core) is open.
5. **Planet face edges.** Lattices are discontinuous at the 12 cube edges, so creeks there may not meet.
6. **Noise rivers stay as they are.** Their surfaces have pits and they do not follow drainage. Creeks now end in them,
   so the mismatch becomes more visible: a creek can meet a river reach whose surface rises downstream. Replacing
   the noise rivers by L1/L2 routing ("big creeks") is a larger, separate decision.
7. **Arid worlds.** Should creeks in deserts render as dry washes (a carved bed, no water), and at what aridity?

## 8. Suggested follow-up tickets (for `/to-spec`)

1. **Heightfield:** move the routing primitives, add the outlet mask and the breach bed pass, with tests (seam-agreement
   test: tile + halo vs reference, as in §2).
2. **Biomes:** creek tiles L0 (cache, worker build, `creekAt`, carve with band limit, `climate.z`), with a determinism
   test across two `World` instances and a seam test.
3. **Water:** a `Creeks` renderer and `waterAt` creek support.
4. **Scatter / demo:** channel clearing, bank and riparian density from `creekAt`.
5. **Biomes (with common 67):** the riparian term in forest cover, plus the L1 far level feeding T4.
6. **Prototype:** creek look in a forested valley and from 1–3 km altitude (carve depth, gully slope, strip
   crossfade). WebGPU ≥ 60 fps and `?webgl` ≥ 30 fps.
