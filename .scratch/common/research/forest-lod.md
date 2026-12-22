# Research: rendering forests from the ground to orbit

Asset for [common 64](../issues/64-research-far-field-forest-representation.md) on the map
[Forests from ground to orbit](../map.md). Written 2026-12-08. Target: wooded hillsides out to the horizon and trees that
read correctly from orbit, at ≥ 60 fps WebGPU / ≥ 30 fps `?webgl` on an RTX 3070 at 1280×720 with pixel ratio ≤ 1.5
(so up to 1920×1080 rendered pixels).

## TL;DR

Every shipped engine surveyed uses the same overall pattern, and so should we:

1. **Mesh trees near**, from a few hundred down to a few thousand per view.
2. **Per-tree octahedral impostors** out to 1–2 km (MSFS, Ghost Recon, Fortnite/UE, three.js precedent), lit live from
   baked normals.
3. **Far forest as terrain shading**, not more geometry. Serious Sam 4 "splats" it into the terrain beyond the
   impostor range. Bruneton & Neyret's shader-maps do it with view- and light-dependent terms.

The two failure modes are CPU streaming and visible seams between tiers. Neither is a GPU triangle problem. Our code
already has tiers 0–2. It is missing the far tiers, culling, and one shared forest-cover function.

**Recommended chain** (distances for a 15 m reference tree; tiers T0–T2 keep `layers.ts`'s per-species `k` scaling):

| Tier | Representation | Range (WebGPU) | Range (`?webgl`) |
| --- | --- | --- | --- |
| T0 | Full mesh, wind, casts shadows | 0 – 40 m ×k | 0 – 30 m ×k |
| T1 | Far mesh (new ≤ 3k-tri level) | 40 – 120 m ×k | 30 – 90 m ×k |
| T2 | Per-tree octahedral impostor (existing `bakeImpostor`) | 120 m ×k – 1.5 km | 90 m ×k – 0.8 km |
| T3 | Thinned + enlarged impostors (same draw as T2; canopy species only) | 1.5 – 6 km | off (forest-detail high only) |
| T4 | Canopy shading in `terrain-material.ts` from a per-vertex forest-cover attribute | floor tint from 0 m; canopy ramps 1.5 → 6 km; alone to ~150 km altitude | same, canopy ramp 0.8 → 3 km |
| T5 | Forest-aware planet albedo/roughness bake (`planet-maps.ts`) | existing 120–320 m/px `planetBlend` (≈ 150–400 km altitude at nadir) | same |

Each switch crossfades over a band of ±10 % (the existing `lodHysteresis`). Every tier from T3 out stays continuous
because it reads the same forest-cover function and the same mean canopy colour, taken from the impostor bake.

## 1. What the repo has today (facts read 2026-12-08)

- **Tree levels** — `createVegetationLayers` (`packages/trees/src/layers.ts`) builds three levels per variant: full
  mesh, simplified mesh at `simplifiedDetail`, and an optional baked impostor. Default end distances are `[28, 85, 420]`
  m (`layers.ts:81`). Each species scales them by `k = clamp(size / 15, 0.12, 3)` (`layers.ts:127`). With no renderer
  there are no impostors, and the simplified mesh runs out to `420·k` (`layers.ts:194`). Impostors and simplified
  meshes never cast shadows.
- **Measured triangle counts** (`generateTreeLevels`, seed 7, run 2026-12-08), as trunk/leaves:

  | Species | Full | Simplified 0.35 (demo) | Simplified 0.22 (default) |
  | --- | --- | --- | --- |
  | oak | 21.1k/28.8k = **50k** | 3.6k/11.5k = 15k | 3.1k/9.6k = 12.7k |
  | beech | 18.9k/31.7k = **51k** | 4.3k/11.5k = 15.8k | 3.9k/7.8k = 11.7k |
  | maple | 15.8k/11.1k = 27k | 4.8k/3.9k = 8.7k | 4.1k/2.4k = 6.5k |
  | spruce | 9.3k/25.2k = 34k | 2.6k/8.8k = 11.4k | 2.6k/5.4k = 8k |
  | fir | 6.3k/16.3k = 23k | 1.6k/5.7k = 7.4k | 1.6k/3.7k = 5.3k |
  | pine | 9.3k/16.7k = 26k | 3.6k/6k = 9.7k | 3.5k/3.8k = 7.3k |
  | birch | 16.9k/17.8k = 35k | 4.5k/6.2k = 10.8k | 4.3k/3.9k = 8.2k |
  | redwood (48 m) | 11.7k/20.3k = 32k | 6.5k/7.1k = 13.6k | 6.2k/4.3k = 10.5k |
  | juniper | 9.3k | 2.9k | 2.2k |

  The simplified level is still 7–16k triangles, roughly a third of the full mesh. That is too heavy for a tier that
  covers ~15× the area of T0.
- **Impostor** — `bakeImpostor` (`packages/scatter/src/impostor.ts`) bakes an 8×8 hemi-octahedral atlas (1024 px,
  `impostor.ts:124`). It has an albedo atlas plus a surface atlas (RG normal, B roughness, A mask), mips and dilation,
  3-frame barycentric view blending, and live PBR lighting with weather (`applyImpostorWeather`). There is no AO,
  thickness/translucency or depth channel. One bake costs about 11 MB of VRAM per variant
  (2 × 1024² × 4 B × 4/3 for mips).
- **Scatter streaming** — `Scatter` (`packages/scatter/src/scatter.ts`): 64 m tiles, `maxDistance` 600, `buildBudget`
  4 ms, `refreshDistance` **1 m** (`scatter.ts:147-154`).
  - Placement runs per tile on the main thread (`placeTile` + density callback).
  - Every refresh loops over **all** instances with a 3D distance (`scatter.ts:553-620`, `:576`) and re-uploads the
    compacted buffers.
  - Pools are `frustumCulled = false` (`scatter.ts:667`), so all 360° are drawn.
  - Draws: one per layer × level × material part (bark/leaves/fruit split, `scatter.ts:641-662`), plus shadow passes.
- **Demo wiring** — `example/shared/demo-world.ts:1010-1029`: `variants: 1`, `simplifiedDetail: 0.35`, impostors off
  ("fast multi-demo loading"), `maxDistance: 360`. `example/worldgen/vanilla/gallery.ts:868-910`: LOD
  `[45, 115, 240]`, impostors only with `?impostors` (frames 4, 128 px), `maxDistance: 190`. So no tree draws past
  190–360 m. Inside that radius every tree beyond T0 is a 9–16k-triangle mesh, drawn in all directions.
- **Terrain** — `createTerrainMaterial` (`packages/biomes/src/terrain-material.ts`):
  - Takes ground colour from the vertex `color` attribute (`:219`). That colour is biome `groundTint` × ground mix.
  - Adds a moss "forest floor" tint in lush biomes (`:691`).
  - Blends to the baked planet maps at 120–320 m/px (`planetBlend`, `:263`, `:841-842`).
  - Has no notion of forest cover. Chunk vertices carry `climate = (aboveSea, temperature, river, slope)`
    (`chunk.ts:369-372`), with no spare channel.
- **Planet maps** — `bakePlanetMaps` (`planet-maps.ts:293-306`) darkens toward rainforest/taiga colours from
  temperature and moisture heuristics. That is independent of where scatter actually places trees.
- **Planet scale** — the demo globe is R = 120 km (`example/shared/globe.ts:12`). Horizon distance is 0.69 km from a
  2 m eye, 4.9 km from 100 m and 15.5 km from 1 km altitude. Drop below the tangent plane is 9.4 m at 1.5 km and 150 m
  at 6 km, with a 2.9° up-vector tilt at 6 km.

## 2. Survey: how shipped engines and papers do it

| # | Engine / technique | What it does (primary source) | Cost | Fit for three.js WebGPU + WebGL2 |
| --- | --- | --- | --- | --- |
| 1 | **MSFS 2020** (Asobo) | Vegetation is drawn with **octahedral impostors**. Each species variation has an impostor atlas (`frames` per side, texture-array index, wind `stiffness`). Impostors are **tinted by the aerial photo under them**, with a `MaskColor` that keeps trunks out of the tint ([SDK: Species Definitions](https://docs.flightsimulator.com/html/Content_Configuration/Environment/Vegetation/Species_Definitions.htm)). Forum reports say the tree LOD ring is tied to the terrain-LOD setting, with visible 50–100 m impostor popping ([forum](https://forums.flightsimulator.com/t/tree-draw-distance-lod-issues/300672?page=8), user reports). | 1 quad per tree, texture-array atlases. | **High.** We already have octahedral impostors. Tinting each impostor by the ground colour under it is a cheap continuity trick for T2→T4. |
| 2 | **MSFS 2024** | Biome- and ecoregion-driven procedural vegetation over 30 biomes. Asobo says it knows "where every tree is" (3 trillion trees). 3D trees near, impostors further out; users report aggressive 3D→2D falloff since SU3 ([PC Gamer](https://www.pcgamer.com/games/sim/microsoft-flight-simulator-2024-will-simulate-3-trillion-trees-and-is-borrowing-all-its-animals-from-planet-zoo), [SDK SimpleBiomes](https://docs.flightsimulator.com/msfs2024/html/7_Samples_Tutorials/Samples/Sceneries/SimpleBiomes.htm), [forum](https://forums.flightsimulator.com/t/the-resolution-degradation-with-increasing-distance-of-3d-trees-is-far-too-aggressive-in-vr-since-su3/737783)). No official rendering write-up was found. | — | Confirms the mesh → impostor chain. The popping complaints argue for crossfades. |
| 3 | **X-Plane 12** | "Millions of trees". **Compute shaders cull per tree and pick LOD on the GPU**, then build **indirect draws**. The CPU sends whole multi-km forests. "A few hundred" 3D trees near, then **fade** to camera-facing billboards. Not possible on their OpenGL path ([X-Plane dev blog](https://developer.x-plane.com/2021/08/next-generation-trees-and-opengl/)). | ~0 CPU per tree; one indirect draw per LOD. | **WebGPU yes, WebGL2 no.** three.js `IndirectStorageBufferAttribute` is WebGPU-only, and the WebGL backend emulates compute with transform feedback and no indirect dispatch ([WebGLBackend.js](https://github.com/mrdoob/three.js/blob/dev/src/renderers/webgl-fallback/WebGLBackend.js), [docs](https://github.com/mrdoob/three.js/blob/dev/docs/pages/IndirectStorageBufferAttribute.html)). WebGL2 needs a CPU-culled path. |
| 4 | **Outerra** (whole-planet engine) | Forum posts by its developers, 2009–2012: trees are **billboards** with models up close. Max density ~44,000 trees/km² (one per 4.8 m cell); 400–500k trees in dense views; density from land class ([Outerra forum](https://forum.outerra.com/index.php?topic=15.0); the page returned 502 on 2026-12-08, so these quotes come from the search index). | Fill-bound billboards. | Shows planet-scale tree counts are feasible with quads plus a land-class-driven density. Old, so nothing else is borrowed. |
| 5 | **Horizon Zero Dawn** (Decima) | **All vegetation is placed at runtime on the GPU** from artist **density maps**. Placement is deterministic and **locally stable**, with layers resolved by dithering against each other ([Guerrilla](https://www.guerrilla-games.com/read/gpu-based-procedural-placement-in-horizon-zero-dawn), [slides PDF](https://www.guerrilla-games.com/media/News/Files/GDC2017_VanMuijden_GPUBasedProceduralPlacementInHorizonZeroDawn.pdf), [GDC Vault](https://www.gdcvault.com/play/1024120/GPU-Based-Run-Time-Procedural)). The slide index reports ~250 µs average GPU load; the 238 MB PDF was not read in full. Vegetation art talk: [GDC 2018](https://www.gdcvault.com/play/1025530). | Sub-ms GPU; no CPU placement. | The *principle* fits: deterministic, density-driven and locally stable, as `placeTile` already is. A GPU port of our JS biome density is large, so put placement in **workers** first. |
| 6 | **Ghost Recon Wildlands** (AnvilNext) | Vegetation rules cascade (big trees spawn smaller ones). **LOD distances are modulated by local density**: denser stands switch to the impostor sooner. Impostors are **baked in-engine from the same model**, with extra channels for light direction, **fake shadowing and translucency**. Roads, rails, water and paths are removed automatically ([80.lv, M. Cleda](https://80.lv/articles/vegetation-generation-in-ghost-recon-wildlands), [GDC 2017](https://gdcvault.com/play/1024029/)). | — | **High.** Density-scaled LOD distances are cheap. AO/translucency channels fix our flat-lit impostors. Corridor clearing matches map ticket "corridors". |
| 7 | **UE5 Nanite Foliage + World Partition HLOD** | Nanite **Assemblies** instance parts. **Voxels** take over from triangles once clusters are pixel-sized, so no billboards are needed. Wind uses skinning. 500k instances of 1–10M-triangle trees (UE 5.9 doc). Non-Nanite platforms get a simplified fallback mesh ([Nanite Foliage](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-foliage)). HLOD layers (Instancing / Merged / Simplified / Approximated) give a single proxy per cell for distant or unloaded areas ([WP HLOD](https://dev.epicgames.com/documentation/en-us/unreal-engine/world-partition---hierarchical-level-of-detail-in-unreal-engine)). | Needs a software rasteriser, mesh-shader-class culling and large streaming. | **Out of reach.** Nothing like it exists in WebGPU/three.js. HLOD "one proxy per cell" is the idea behind clump impostors (§3, rejected for hillsides). |
| 8 | **SpeedTree runtime** | Continuous LOD from 1.0 to −1.0. Branches **scale outlying twigs toward their centre line**. Leaves: **fewer, bigger cards** with distance. The billboard **fades in while the 3D tree fades out**, which is smooth with alpha-to-coverage. A separate **overhead billboard** crossfades in for top-down views ([SpeedTree LOD](https://docs.unity3d.com/speedtree-runtime-sdk/manual/level-of-detail.html)). | Vertex-shader only. | **High.** The "fewer, bigger leaf cards" scheme is how to build our ≤ 3k-tri T1. Fade-in/fade-out is the crossfade model. Our hemisphere octahedral bake already covers top-down. |
| 9 | **Octahedral impostors** (Brucks / Fortnite) | Views on a (hemi-)octahedron grid. The quad blends the 3 nearest frames, and normals, depth and PBR channels let it be relit ([shaderbits](https://shaderbits.com/blog/octahedral-impostors), [Arycama write-up](https://arycama.github.io/2024/10/05/Imposters.html)). **three.js precedent:** 200k trees on a 3 km terrain with `InstancedMesh2`, BVH frustum culling, a meshoptimizer LOD at 15–100 m and impostors beyond 100 m; runs on mobile ([agargaro, three.js forum](https://discourse.threejs.org/t/a-forest-of-octahedral-impostors/85735)). | 2 tris + ~6 texture taps per pixel. | **Already implemented** (`impostor.ts`). The precedent puts the impostor switch at ~100 m and proves per-instance culling is the missing piece. |
| 10 | **Forest as terrain shader** (Bruneton & Neyret, EG 2012) | **z-fields** (light field + height field per tree) near and **shader-maps** far. The shader-map is a location-, view- and light-dependent shader *on the terrain* that sums sub-pixel effects: gap fraction, canopy self-shadow, the sun **hot-spot**. The two transition seamlessly with no popping or aliasing ([HAL](https://inria.hal.science/hal-00650120), DOI 10.1111/j.1467-8659.2012.03016.x). | One terrain pass, ~tens of ALU per pixel. | **High for T4**, using a simplified analytic version. z-fields are too much memory per model and block animation, as the paper notes. |
| 11 | **Volumetric textures / billboards** (Decaudin & Neyret 2004, 2009) | Forest samples as aperiodically tiled **volumetric textures** over the terrain, sliced on the GPU ([DN04](https://phildec.users.sourceforge.net/Research/DN04.php), [Volumetric Billboards](https://phildec.users.sourceforge.net/Research/VolBlbCGF09.php)). | Many slices: fill-heavy. | **Low.** 3D textures and slicing cost too much fill at 1080p on WebGL2. A canopy *height-shell* with parallax is the cheap relative (§3, deferred). |
| 12 | **Serious Sam 4** (Croteam, GDC 2019) | 128×128 km world. Near 3D trees on a **jittered ~8 m grid**, **forest impostors** mid-range, and **distant forest splatted into the terrain** beyond the impostor range ([slides PDF](https://gpuopen.com/gdc-presentations/2019/gdc-2019-agtd2-4-million-acres-serious-sam-4.pdf); the 23 MB PDF was not read in full, so these points come from the search index). | — | **High.** The same three-stage shape as our recommendation, shipped at a comparable world scale. |

Background for T3 (not re-read for this ticket): progressive blue-noise ordering, where every prefix of the list is
still blue noise (Yuksel, "Sample Elimination for Generating Poisson Disk Sample Sets", EG 2015).

## 3. Options weighed for the far field (beyond ~1.5 km)

At 1080 rendered rows and a 50° vertical FOV, a 15 m tree is ~155 px tall at 120 m, ~12 px at 1.5 km, ~4 px at
~4.7 km and ~3 px at 6 km (its crown ~1.5 px wide). It is sub-pixel only past ~18 km. From ~1.5 km out, tree count grows with d² while each tree's screen value falls. The
options:

| Option | Verdict | Why |
| --- | --- | --- |
| Keep per-tree impostors to 6 km | **No** | ~1.6M trees in the 1.5–6 km ring at 15k/km². That is too much CPU placement (~26k tiles of 64 m) and memory, and it breaks on WebGL2. |
| **Clump/stand impostors** (bake a 32–64 m patch with `bakeImpostor`, one quad per cell) | **No (for v1)** | A patch baked on flat ground floats or sinks on slopes: on a 30° slope a 64 m patch spans 37 m of height. Hillsides are the target case. Fine for flat stands; revisit as an option later. |
| **Canopy height-shell** (second terrain pass offset by canopy height, parallax-shaded) | **Deferred to a prototype** | Gives fuzzy ridge silhouettes. Costs an extra terrain pass plus 8–16 parallax taps of fill, looks like a carpet up close, and has to follow the geomorph `morphPosition`. |
| **Thinned + enlarged impostors** (keep rank < (1.5 km/d)², widen crowns by its inverse square root, height ≤ ×1.5) | **Yes, T3** | Same draw and material as T2, so there are no seams. Instance count is roughly constant per distance octave. Works on slopes and keeps ridge silhouettes. This is SpeedTree's "fewer, bigger cards" idea at stand scale. |
| **Canopy shading in the terrain material** (Bruneton shader-map, simplified) | **Yes, T4** | Zero geometry. Continuous to orbit. Feeds the planet bake. Needed anyway so the gaps between impostors are not brown `groundTint`. |

## 4. Recommended tier chain

Reference density for estimates: **15,000 canopy trees/km²** (≈ 8 m mean spacing). That is Serious Sam 4's grid, a
third of Outerra's maximum, and close to Poisson-disk output at our `spacing` 6–8 for spruce, oak and beech. The
visible fraction is 25 % of a full ring (79° horizontal FOV at 16:9, plus margin), or 50 % for T0. Figures are
**worst case, 100 % forest in view**. Typical mixed views are about half.

| Tier | Range (WebGPU, 15 m tree) | Instances in ring → visible | Tris / instance | Tris visible | Draws (8 species × 2 variants in view) | Shadows |
| --- | --- | --- | --- | --- | --- | --- |
| T0 full mesh | 0 – 40 m ×k | 75 → ~40 | 23–51k (measured) | ~1.8M (+ ~3.4M shadow) | 16 layers × 2 materials (fruit merged into leaves) = 32 | yes; layers ≥ 3.5 m tall only (as now) |
| T1 far mesh | 40 – 120 m ×k | 600 → ~150 | **≤ 3k target** (today 7–16k) | ~0.45M (today ~2M) | 32 | no |
| T2 impostor | 120 m ×k – 1.5 km | 105k → ~26k | 2 | ~52k | **8**: one per species, variants as atlas-array layers | no; baked AO instead |
| T3 thinned impostor | 1.5 – 6 km (canopy species only) | 294k → ~74k (≈ 147k per octave) | 2 | ~148k | 0 extra (same draws as T2) | no |
| T4 terrain canopy | floor tint 0 m+, canopy 1.5 → 6 km, then alone | 0 | 0 | 0 | 0 (inside terrain draws) | analytic self-shadow |
| T5 planet bake | 120–320 m/px (existing) | 0 | 0 | 0 | 0 | — |
| **Total** | | **~100k visible quads + ~190 meshes** | | **~2.5M (+3.4M shadow)** | **~72 + T0 shadow (32 per cascade)** | |

Today's demo is the comparison point. Within 360 m, all 360°, there are ~6k trees at 9–16k triangles each (≈ 70M
triangles if fully forested), which is why biome densities have been kept sparse.

**GPU budget check (RTX 3070, 1080 rendered rows).** About 6M triangles including shadows, plus ~100k alpha-tested
impostor quads with 6 texture taps each, plus T4 at ~30 extra ALU ops per terrain pixel. This should fit in a ~4–5 ms
forest share of the 16.7 ms frame. The unknown is **leaf-card overdraw in T0/T1**, which only a measured prototype can
settle. Make it the first prototype ticket.

**WebGL2 profile (30 fps).** The limit is the CPU, not the GPU: no compute, no indirect draw, and higher per-draw
cost. Use T0 30 m, T1 90 m, T2 to 0.8 km (~30k quads in ring → ~7.5k visible), T3 off, T4 canopy ramp 0.8 → 3 km. The
map's parametric **forest-detail** option (0..1) scales T0–T2 distances, the T3 on/off and keep rate, and impostor
atlas size. Hysteresis bands stay at ±10 %.

**Altitude behaviour** (LOD uses 3D distance, `scatter.ts:576`):

- Up to ~1 km altitude: all tiers as above.
- ~1.5–6 km: only T3 impostors and T4 remain. T3 reads correctly top-down because the bake is a hemi-octahedron.
- From ~6 km up to the existing `planetBlend` (≈ 150 km at nadir with 1080 rows): T4 alone.
- Beyond that: T5.

### What each tier needs from the existing packages

- **T0 full mesh** (`threejs-trees`, `threejs-scatter`)
  - Keep `generateTreeLevels` detail 1.
  - Merge the fruit group into leaves so a level is 2 draws, not 3 (`mergeTreeGeometry`, `scatter.ts:641-662`).
  - Add a per-instance **dithered crossfade** (screen-door alpha from a `fade` value in `scatterParams.w`, which is free
    today) across the hysteresis band, in place of hard switches (SpeedTree, X-Plane).
- **T1 far mesh** (`threejs-trees`)
  - Add a third generated level, `farDetail`, with a ≤ 3k-tri budget: trunk and a few main limbs as low-segment tubes,
    plus **fewer, larger leaf cards** (SpeedTree leaf LOD). Measured 0.22 simplification is still 5–13k triangles.
  - The impostor stays baked from the full mesh.
- **T2 impostor** (`threejs-scatter` `impostor.ts`, `threejs-trees` `layers.ts`)
  - Turn impostors on by default in `createDemoWorld`.
  - Bake into **one texture-array atlas per species** with variants as layers, for one draw per species. Size the atlas
    by tree height: 1024 for k ≥ 1, down to 256 for shrubs.
  - Add a baked **AO / thickness channel** (Ghost Recon's "fake shadowing and translucency") so forest beyond the
    shadow-cascade range is not flat-lit.
  - Optionally tint by the terrain colour under the tree, as MSFS does with the aerial photo, keeping trunks out of the
    tint with the existing `mask`.
  - **Cache bakes** (IndexedDB, keyed by species params + seed + bake version) so load time does not grow with species
    count.
- **T3 thinned impostor** (`threejs-scatter`)
  - Give each placed point a **progressive rank**, so far tiles generate only the kept prefix and the kept set is always
    a subset of the near set.
  - Fade by rank in the impostor vertex shader (scale up and fade in, no material switch).
  - Use coarser far tiles: 256 m for T2, 1 km for T3. Only canopy-forming species (height ≥ 8 m) take part.
  - Use **density-scaled switch distances** (Ghost Recon): denser stands enter T3 sooner.
- **T4 terrain canopy** (`threejs-biomes` `chunk.ts`, `terrain-material.ts`, `world.ts`)
  - Add a chunk vertex attribute `forest = (cover 0..1, canopyHeight, canopyType)` from the **same forest-cover
    function** that drives scatter density (biome scatter probability × slope/height rules × low-frequency cluster
    noise, minus corridors and creeks).
  - In the material:
    - mix `forestFloorBase` toward a shaded litter floor wherever `cover > 0`, at every distance;
    - beyond the T3 start, blend toward a **canopy albedo**. That albedo is the impostor atlas's mean colour per
      species, uploaded as a small LUT;
    - weight the blend by a view-dependent gap fraction `1 − exp(−τ·cover / max(cosθv, ε))`, so grazing views see
      solid canopy;
    - add a sun-dependent self-shadow term and a small **hot-spot** brightening when the view is near the sun
      direction (Bruneton & Neyret);
    - add crown-scale noise in albedo and normal, faded by `pxFootprint`.
  - Weather uniforms (snow on conifers) and the night path must apply here too.
- **T5 planet** (`threejs-biomes` `planet-maps.ts`)
  - Replace the `tropicalLush` / `borealDark` heuristics (`planet-maps.ts:293-306`) with the **same forest-cover
    function** and the **same canopy albedo LUT** as T4.
  - Lower roughness contrast and add canopy darkening in `surfaceMask` G, so the 120–320 m/px blend matches T4 exactly.
- **Streaming** (`threejs-scatter` `scatter.ts`)
  - Move `placeTile` and the density callback into **Web Workers**. `threejs-biomes` already ships `worker.ts` for
    chunks. Placement must stay deterministic (no `Math.random`).
  - Replace the all-instances refresh every 1 m with **per-tile classification**: whole tiles are assigned to a tier
    unless they straddle a boundary.
  - Keep **persistent per-tile instance ranges** in a GPU buffer instead of re-compacting and re-uploading everything.
  - **WebGPU:** a compute pass does frustum + LOD + compaction and writes indirect args (X-Plane).
  - **WebGL2:** CPU per-tile frustum culling and `instanceCount` ranges.

## 5. Open risks

1. **Streaming and CPU (highest).**
   - Today's refresh walks every instance and re-uploads every buffer whenever the camera moves 1 m. At T2/T3 counts
     (≈ 400k instances in ring) that is several ms and ~13 MB of upload per frame while flying.
   - Main-thread `placeTile` with a JS biome-density callback per candidate point will not keep up with 1.5 km rings
     at aircraft speed (~70 tiles/s of 64 m tiles at 100 m/s).
   - Workers, coarse far tiles, progressive ranks and GPU culling on WebGPU are all required, not optional.
     Deterministic output across workers must be tested (`scripts/no-runtime-random.test.mjs` already guards
     `Math.random`).
2. **Popping and seams.**
   - All switches are hard today (hysteresis only). T1 is a different silhouette from the full-mesh-baked impostor.
   - T3 thinning must use a stable rank or it shimmers.
   - The T3→T4 hand-off only works if T4's canopy colour equals the impostors' mean colour, so that colour has to come
     from the bake, not be hand-tuned.
   - A forest-cover mismatch (impostors where T4 says no forest, or the reverse) shows as halos at forest edges, so
     one shared cover function is required.
3. **Lighting continuity.**
   - Impostors have no AO, self-shadow or translucency, and nothing receives shadows past the shadow-cascade range, so
     far forest goes flat and bright.
   - T4 needs analytic self-shadow and hot-spot terms that match the impostor look at the T3→T4 boundary.
   - Aerial perspective, weather (`threejs-weathering` snow and wetness via `applyImpostorWeather`) and night lighting
     must go through every tier the same way.
   - Wind is frozen in the bake. Fade wind amplitude to zero by the end of T1.
4. **WebGL2 limits.**
   - No compute shaders (three.js emulates them with transform feedback, with no indirect dispatch).
   - No indirect draw (`IndirectStorageBufferAttribute` is WebGPU-only) and no storage buffers, so instance data stays
     in instanced attributes (already the case for impostors) and culling stays on the CPU.
   - Per-draw CPU overhead is higher, so the 8-draw impostor target matters more here.
   - Alpha-to-coverage needs MSAA, so use screen-door dithering for crossfades instead.
   - Texture arrays are fine (`sampler2DArray`).
   - Node-material compile time on the GL backend grows with tier and species permutations, so keep one impostor
     material per species.
5. **Planet altitude hand-off.**
   - Scatter places trees in a flat tangent frame (`ScatterFrame`). On the 120 km globe that frame sits 150 m above
     the surface at 6 km out, and its up vector is 2.9° off. So T3 needs per-instance radial up and height, or T3 is
     limited to ~3 km on planets.
   - From the ground the horizon is only ~0.7 km away, so the far tiers matter mostly from the air.
   - T4 has to carry the look from ~6 km to ~150 km altitude by itself, and must equal the T5 bake at 120–320 m/px.
   - "Reads correctly from orbit" then reduces to a shared forest-cover map plus a canopy albedo in `bakePlanetMaps`.
6. **VRAM and bake time.**
   - A 1024² dual atlas is ~11 MB per variant, so 39 species × 2 variants is ~870 MB.
   - Bake time grows linearly; today it is why impostors are off by default.
   - Mitigate with height-scaled atlas sizes, variants packed as texture-array layers, cached bakes and lazy baking
     (show T4 first, then stream impostors in).

## 6. Suggested follow-up tickets (for `/to-spec`)

1. **Prototype:** measure T0/T1 overdraw and frame time on the 3070 with impostors on at 1.5 km, WebGPU and `?webgl`.
2. **Grilling:** settle the forest-cover function's owner (biomes) and its inputs, and the terms forest, stand, canopy
   and cover in `CONTEXT.md`.
3. **Scatter:** workers, per-tile tiers, persistent buffers, GPU culling + indirect (WebGPU) and CPU culling (WebGL2).
4. **Trees:** ≤ 3k-tri far level, fruit merged into leaves, texture-array impostor bake with AO, bake cache.
5. **Biomes:** forest attribute plus T4 canopy shading, and a forest-aware planet bake.
6. **Scatter:** T3 progressive-rank thinning, plus radial up on planets.
