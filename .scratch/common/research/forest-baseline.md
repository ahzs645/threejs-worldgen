# Forest baseline: reference shots, fps and per-tier cost

Ticket [65](../issues/65-task-forest-baseline-shots-and-cost.md), map [Forests from ground to orbit](../map.md). Measured
2026-12-08 on base `b8f3d17`, against the tier plan in [forest-lod.md](forest-lod.md): T0 mesh 0–40 m, T1 far mesh,
T2 impostors to 1.5 km, T3 thinned impostors, T4 terrain canopy shading, T5 planet maps. The numbers in this doc are
what every later forest ticket compares against.

## TL;DR

- **Trees stop at 190–360 m, and nothing forest-like is drawn from 1 km up.** Every page cuts trees at its scatter
  `maxDistance` (gallery 190 m, world 220–280 m, createDemoWorld 360 m); beyond that is bare terrain colour. The
  planet views at 1 km, 10 km, 100 km and orbit draw 0 trees, 30–117 draws and 0.2–0.4M triangles, at 59.5 fps on
  both backends.
- **The heaviest view is `world.html?view=forest`.** It draws 38 T0 and 1020 T1 trees in a 280 m ring (11 and 212 of
  them on screen): 13.5M triangles and 263 draws per frame, capped at 21 fps WebGPU (loaded machine) and 56 fps WebGL.
  `?impostors` moves 642 of those trees to T2 and cuts the frame to 7.7M triangles (34 / 60 fps) with no visible change.
- **Per-tier GPU cost per 10k trees** (WebGPU, RTX 3070; fps lost from a 60 fps frame in brackets):
  - **T0 full mesh: 94 ms** (51 fps), 9.4 µs per tree including its shadow pass.
  - **T1 today's simplified mesh: 28 ms** (38 fps), 2.8 µs per tree.
  - **T2 impostor: ≈ 0** (≤ 0.7 ms): 24.8k impostors out to 1.5 km stay within the noise.
  - WebGL agrees on T1 (20–33 ms) and T2 (≈ 0); its T0 (≤ 256 ms) is an inflated upper bound.
  - Mesh cost tracks triangles at 0.23–0.43 ms per 1M pool triangles.
- **Each page has a fixed GPU floor, and trees sit on top of it.** createDemoWorld pages cost ~11–15 ms of GPU per frame
  on both backends, from the ground to 100 km. The gallery and world pages cost **~2× more on WebGPU** than on WebGL
  (27–38 vs 12–16 ms) at the same tree and draw counts, which is why they cap at 20–34 fps on WebGPU. That gap is not
  the forest; filed as [common 79](../issues/79-gallery-and-world-pages-cost-2x-gpu-on-webgpu.md).
- **T1 is what costs today.** Pools are not frustum-culled: the heightfield ground view draws 404 T1 trees (5.2M
  triangles) for 11 on screen.
- **The binding cost is CPU.**
  - Filling the plan's 1.5 km T2 ring took **~10 s of main-thread tile generation** (2097 tiles, ~4.8 ms each).
  - Each 1 m of camera movement refreshes every instance: **2–4 ms at 25k instances**.
  - The impostor bake adds 3–6 s to page load on WebGPU (~1 s on WebGL).
- **Load.** Every number was taken on a machine shared with up to four other agents, with CPU load bursts to ~600. All
  values are medians of 3 runs; GPU-timestamp deltas are the trustworthy per-tier numbers (§4).

## 1. Setup and load

- **Machine.** RTX 3070 (WebGPU adapter `nvidia/ampere`; WebGL `ANGLE (NVIDIA, Vulkan 1.4.357 (NVIDIA GeForce RTX 3070
  (0x00002484)))`), a second RTX 2080 Ti that the browser does not use, CachyOS Linux. Every run records its adapter,
  and all runs here were on the 3070.
- **Browser.** Headless Chrome (`--headless=new`, ANGLE/Vulkan, `--enable-unsafe-webgpu` for WebGPU), 1280×720
  window, `devicePixelRatio` 1. The pages render below the window size (the gallery canvas is 896×503 inside its
  layout). `?webgl` selects three's WebGL2 backend (`forceWebGL`).
- **Two clocks.**
  - **Capped**: the default compositor caps `requestAnimationFrame` at 60 Hz. This is the fps a user sees, but anything
    with headroom reads 59.5.
  - **Uncapped** (`--disable-gpu-vsync --disable-frame-rate-limit`): rAF runs as fast as frames complete, so frame
    time shows headroom. With `--gputime`, three's timestamp queries give **GPU ms per frame** (sum of all render
    passes, WebGPU `timestamp-query` / WebGL `EXT_disjoint_timer_query_webgl2`).
- **Load.** The GPU is shared with up to four other agents' headless Chromes and builds. `sampler.sh` logged
  `nvidia-smi` and the load average every 10 s:

  | pass | what | CPU load avg, median (max) | GPU0 (3070) util, median | other GPU processes (Chrome GPU procs, median) |
  |---|---|---|---|---|
  | sheet, WebGPU | capped, §2.2 | 14 (20) | 48 % | 9 |
  | sheet, WebGL | capped, §2.2 | 10 (18) | 7 % | 5 |
  | toggle, WebGPU | uncapped, §4 | 16 (**395**) | 99 % | 17 |
  | toggle, WebGL | uncapped, §4 | 29 (109) | 100 % | 15 |
  | rerun, WebGPU | capped, §2.2 notes | 36 (278) | 100 % | 15 |
  | uncapped sheet, WebGPU | §2.3 | 42 (**616**) | 36 % | 19 |
  | uncapped sheet, WebGL | §2.3 | 35 (49) | 79 % | 10 |

  GPU utilisation includes this harness's own rendering (an uncapped page drives it to 100 % by design). The load
  maxima are bursts from another project's job that used all 48 cores for 1–2 minutes at a time; 129 of the 1575
  ten-second samples had a load average above 100 (max 616).

  Frame time under this load is noisy: the same capped WebGPU view gave 47, 22 and 14 fps in three runs. Every number
  below is a **median of 3 runs** (3 fresh browser launches). The per-tier costs use **paired** windows and GPU
  timestamps so that drift in other processes' load cancels (§4).

## 2. Shot sheet

Screenshots are in the session temp dir, not committed:
`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p9-forest-baseline/`,
named `<job>--<view>--<backend>[-uncapped].jpg` (run 1 of each job). Contact sheets: `contact-demos-webgpu.jpg`,
`contact-planet-webgpu.jpg`.

**Tree tiers in the tables** are the scatter's LOD pools: T0 = `lod0` (full mesh), T1 = `lod1` (today's simplified
mesh, 7–16k tris, not yet the ≤ 3k far mesh the plan wants), T2 = `impostor` (octahedral, 2 tris). "In ring" counts
every instance the scatter draws. Pools are `frustumCulled = false`, so the whole 360° ring is drawn; "in frustum"
counts the instances whose position projects inside the view.

### 2.1 Views and framing

| job | page and query | camera | what it shows |
|---|---|---|---|
| gallery | `worldgen/vanilla/gallery.html` | page default (overview) | biome gallery, flora scatter `maxDistance` 190, LOD `[45, 115, 240]` |
| world | `world.html` | default `coastal` preset | globe surface, trees `maxDistance` 280 (WebGPU) / 220 (WebGL) |
| world-forest | `world.html?view=forest` | `forest` preset | forested valley, the densest tree view |
| world-orbit | `world.html?view=orbit` | `orbit` preset | whole globe from ~265 km |
| city | `city/vanilla/city.html` | page default | createDemoWorld + city |
| vehicles | `vehicles/vanilla/vehicles.html` | page default | createDemoWorld + vehicles |
| fauna | `fauna/vanilla/fauna.html` | page default | createDemoWorld; default view is the underwater species lineup, no trees in view |
| heightfield / planet ground | `heightfield/vanilla/heightfield.html` | page default | createDemoWorld planet (R = 120 km), trees `maxDistance` 360 |
| planet alt1km | same | 1 km above the default target, 1.73 km back (30° down) | |
| planet alt10km | same | 10 km up, 17.3 km back (30° down) | |
| planet alt100km | same | 100 km up, 20 km back (~79° down) | |
| planet orbit | same | 240 km up, 1 km back (nadir) | |

`-imp` jobs add `?impostors` (gallery, world and vehicles/city/fauna/heightfield through the new createDemoWorld flag,
§6). The planet altitudes use the heightfield page because it is the createDemoWorld planet; `world.html?view=orbit`
is the second orbit reference.

### 2.2 Capped fps (60 Hz rAF), median of 3 runs

First pass, 3 fresh launches per job and backend; WebGPU ran first, then WebGL (load in §1). "fps (runs)" is the
median and each run. Tree instances are per tier T0 / T1 / T2: in ring (in frustum), with WebGL listed separately where
its ring differs (world.html uses `maxDistance` 220 m on WebGL vs 280 m on WebGPU). "Tree triangles" counts the
scatter pools' triangles (instances × mesh triangles, one pass); the T0 shadow pass draws its pool a second time, which
shows up in triangles / frame. Draws are actual draw calls per frame, counted
through `renderer.info.update`.

| job · view | WebGPU fps (runs) | WebGL fps (runs) | tree instances T0 / T1 / T2, in ring (in frustum) | tree triangles (pools) | triangles / frame GPU · GL | draws / frame GPU · GL |
|---|---|---|---|---|---|---|
| gallery · overview | **26** (30.1, 26, 18) | **59.5** (59.5, 59.5, 56.1) | 0 / 34 (7) / 0 | 372k | 1.4M · 1.4M | 267.3 · 265.5 |
| gallery-imp · overview | **20.3** (29.1, 20.3, 15.9) | **59.5** (59.5, 59.5, 59.5) | 0 / 3 (0) / 31 (7) | 38k | 1.1M · 1.0M | 266.3 · 263.5 |
| world · coastal | **21.7** (47, 21.7, 14.1) | **59.6** (59.6, 59.7, 59.6) | 6 (3) / 258 (54) / 0 · GL 6 (3) / 191 (44) / 0 | 2.2M | 4.1M · 3.3M | 240 · 230.4 |
| world-imp · coastal | **53.3** (54.5, 53.3, 52.5) | **59.6** (59.6, 59.6, 59.6) | 6 (3) / 58 (22) / 200 (32) · GL 6 (3) / 58 (22) / 133 (22) | 751k | 2.4M · 2.3M | 244.7 · 237.5 |
| world-forest · forest | **21.3** (22.2, 16.4, 21.3) | **56.3** (53.9, 56.3, 56.4) | 38 (11) / 1020 (212) / 0 · GL 38 (11) / 745 (153) / 0 | 10.5M | 13.5M · 10.7M | 262.9 · 255.4 |
| world-forest-imp · forest | **34** (35.7, 34, 25.1) | **59.6** (59.6, 59.6, 45.6) | 38 (11) / 378 (77) / 642 (135) · GL 38 (11) / 376 (77) / 369 (76) | 5.0M | 7.7M · 7.5M | 266.3 · 260.4 |
| city · default | **52.3** (53.1, 50.8, 52.3) | **50.2** (49.9, 50.2, 51) | — | 0 | 8.2M · 8.2M | 1656.5 · 223.5 |
| vehicles · default | **59.5** (26.5, 59.6, 59.5) | **59.5** (59.5, 59.5, 59.5) | 0 / 17 (8) / 0 | 234k | 3.1M · 3.1M | 318.8 · 317.8 |
| vehicles-imp · default | **59.5** (59.5, 59.6, 59.5) | **59.5** (59.5, 58.6, 59.5) | 0 / 0 / 17 (7) | 34 | 2.9M · 2.8M | 317.8 · 316.8 |
| fauna · default | **59.5** (59.5, 59.6, 59.5) | **59.5** (59.5, 59.6, 59.4) | — | 0 | 78k · 78k | 30.2 · 30.2 |
| heightfield · ground | **59.4** (59.5, 59.4, 59.4) | **40.1** (40.1, 36.7, 59.5) | 0 / 404 (11) / 0 | 5.2M | 6.5M · 6.5M | 179 · 179.5 |
| heightfield-imp · ground | **59.5** (59.5, 59.4, 59.5) | **59.5** (59.5, 59.5, 59.5) | 0 / 9 (0) / 395 (11) | 115k | 1.4M · 1.4M | 177 · 177 |
| planet · ground | **59.6** (59.4, 59.6, 59.6) | **36.6** (59.7, 36.5, 36.6) | 0 / 404 (11) / 0 | 5.2M | 6.5M · 6.5M | 179 · 179.6 |
| planet · alt1km | **59.4** (59.4, 59.4, 59.6) | **59.5** (59.7, 59.5, 59.4) | — | 0 | 388k · 388k | 116.6 · 116.6 |
| planet · alt10km | **59.5** (59.5, 59.5, 59.4) | **59.6** (43.6, 59.6, 59.6) | — | 0 | 278k · 278k | 60.3 · 60.3 |
| planet · alt100km | **59.5** (59.5, 59.7, 59.5) | **59.4** (59.4, 59.7, 59.4) | — | 0 | 246k · 246k | 46.3 · 46.3 |
| planet · orbit | **59.6** (59.7, 59.6, 59.5) | **59.5** (59.5, 59.5, 59.6) | — | 0 | 209k · 209k | 30.2 · 30.2 |
| world-orbit · orbit | **59.6** (59.7, 59.6, 59.5) | **59.5** (59.5, 59.7, 59.4) | — | 0 | 139k · 139k | 23.1 · 23.1 |

Screenshots for each row: `<job>--<view>--webgpu.jpg` and `--webgl.jpg` (for example `world-forest--forest--webgpu.jpg`,
`planet--alt10km--webgl.jpg`).

- **City trees.** The city draws its own street and farm trees (300 instances, 12 InstancedMeshes, 1.74M triangles,
  from the rerun's `cityTrees` counter), not scatter trees. Its hills are bare.
- **Heightfield / planet ground on WebGL** ran at 36.6–40.1 fps in 2 of 3 runs, and at 59.5 with impostors. The WebGL
  pass was the quietest of the session (load average 10), so this may be real. The uncapped WebGL GPU time for that
  view was 15.1 ms (11.8–22.9), against 10.9 ms with impostors: close to the 16.7 ms budget. The 404 un-culled T1 trees
  are the difference.
- **Capped WebGPU rerun** (3 more launches of the noisiest views, during heavier load bursts): gallery 1.7 / 9.9 /
  24.3 fps, world coastal 12.7 / 16.1 / 54, world forest 20.6 / 10.3 / 13.3, city 48.5 / 16.2 / 51.2. The first-pass
  medians above stand. Load explains the spread between runs, but not the gap to WebGL: these pages need ~2× the GPU
  time on WebGPU (§2.3).

### 2.3 Uncapped frame time and GPU ms

GPU ms per frame from three's timestamp queries (all render passes summed), with uncapped rAF and `--gputime`.
WebGPU ran all 11 sheet jobs. WebGL ran the six views needed for the backend comparison. Planet on WebGPU has 2 runs,
because run 2 hit a CDP timeout during a load burst. The load was the heaviest of the session (CPU load average
median 35–42, max 616), so single runs vary by up to 3×; read the medians.

**Uncapped frame time is not reported.** On WebGPU it read 30–115 ms on every view, even at orbit with 30 draws and
7 ms of GPU, while the same views hold 59.5 fps capped. Headless WebGPU with vsync and the frame-rate limit disabled
appears to pace frames badly under CPU load. WebGL uncapped frames were 2–20 ms. Use GPU ms for headroom and the
capped fps (§2.2) for what a user sees.

| job · view | WebGPU GPU ms, median (runs) | WebGL GPU ms, median (runs) | tree instances T0 / T1 / T2 (in frustum) | triangles / frame | draws / frame GPU · GL |
|---|---|---|---|---|---|
| gallery · overview | **27.4** (19.4, 31.7, 27.4) | **15.1** (14.5, 15.1, 16.6) | 0 / 34 (7) / 0 | 1.4M | 251.9 · 250.5 |
| gallery-imp · overview | **25.8** (37.3, 25.8, 23.0) | **12.4** (13.8, 12.4, 10.5) | 0 / 3 (0) / 31 (7) | 1.0M | 249.9 · 248.2 |
| world · coastal | **34.2** (36.8, 30.9, 34.2) | — | 6 (3) / 258 (54) / 0 | 4.1M | 240.3 · — |
| world-imp · coastal | **39.1** (29.3, 84.5, 39.1) | — | 6 (3) / 58 (22) / 200 (32) | 2.4M | 251.5 · — |
| world-forest · forest | **38.2** (37.8, 54.1, 38.2) | **15.8** (15.8, 15.3, 16.5) | 38 (11) / 1020 (212) / 0 | 13.5M | 252.6 · 185.3 |
| world-forest-imp · forest | **28.3** (28.1, 28.3, 29.1) | **15.2** (15.0, 15.2, 15.2) | 38 (11) / 378 (77) / 642 (135) | 7.7M | 269.7 · 252.8 |
| city · default | **10.4** (10.4, 10.9, 10.4) | — | 0 / 0 / 0; city trees 300 | 8.3M | 1680.3 · — |
| vehicles · default | **15.0** (15.6, 15.0, 10.2) | — | 0 / 17 (8) / 0 | 3.1M | 323.6 · — |
| vehicles-imp · default | **10.4** (11.1, 10.4, 9.8) | — | 0 / 0 / 17 (7) | 2.9M | 323.5 · — |
| heightfield-imp · ground | **11.2** (11.2, 7.9, 12.8) | **10.9** (10.9, 36.5, 10.7) | 0 / 9 (0) / 395 (11) | 1.4M | 180 · 177 |
| planet · ground | **12.9** (12.8, 13.1) | **15.1** (11.8, 22.9, 15.1) | 0 / 404 (11) / 0 | 6.7M | 183.6 · 178.9 |
| planet · alt1km | **11.4** (11.3, 11.4) | **11.6** (11.4, 11.6, 24.7) | — | 393k | 118.2 · 116.7 |
| planet · alt10km | **11.5** (12.6, 10.4) | **11.5** (11.5, 8.3, 24.9) | — | 285k | 61.9 · 60.2 |
| planet · alt100km | **12.8** (13.6, 12.0) | **14.0** (14.0, 10.4, 17.1) | — | 251k | 47.2 · 46.2 |
| planet · orbit | **6.9** (7.8, 5.9) | **7.1** (7.1, 5.8, 7.5) | — | 213k | 30.9 · 30.1 |

- **Fixed cost per page.** createDemoWorld pages cost about 11–15 ms of GPU per frame whatever the trees are doing.
  That holds on the ground, at 1–100 km and down to ~7 ms at orbit, and both backends agree. Sky, atmosphere, terrain
  and shadows set this floor, not the forest. The 404 un-culled T1 trees on the planet ground view add ~1–2 ms over
  `heightfield-imp`, in line with §4.
- **The gallery and world pages cost about 2× more GPU on WebGPU.** gallery 27 vs 15 ms, gallery with impostors
  26 vs 12, world forest 38 vs 16, world forest with impostors 28 vs 15. The tree and draw counts are the same on both
  backends. This is why those pages capped at 20–34 fps on WebGPU and 56–60 fps on WebGL in §2.2. The trees are not
  the cause: the forest view with impostors still pays the gap, and the createDemoWorld pages do not show it. Filed as
  [common 79](../issues/79-gallery-and-world-pages-cost-2x-gpu-on-webgpu.md).
- **City is CPU-bound on WebGPU.** It needs only 10 ms of GPU, but issues ~1680 draws per frame, because WebGPU has no
  BatchedMesh multi-draw (§3).

## 3. What the shots show

- **Trees stop at 190–360 m.** Every page draws trees only inside its scatter `maxDistance`: gallery 190 m, world
  280 m (WebGPU) / 220 m (WebGL), createDemoWorld 360 m. Beyond that ring the ground is the terrain's vertex colour
  (biome `groundTint`): brown or olive with no canopy. Visible in `heightfield--ground`, `vehicles--default` (backdrop)
  and `city--default`, where the hills around the town are bare.
- **Nothing forest-like from 1 km up.** The planet views at 1 km, 10 km, 100 km and orbit draw **0 trees**, 30–117 draws and
  0.2–0.4M triangles (§2.2). At 1 km the view is mostly aerial haze. At 10 km the terrain is green/brown patches with
  lakes and clouds. At 100 km and 240 km the globe reads as a camouflage pattern of green, brown and white blotches, with
  no forest cover as such. `world.html?view=orbit` looks coherent (continents, ocean, clouds) but also has no forest
  signal. This is the T4/T5 gap the plan describes: there is no representation between "last tree at 360 m" and the
  planet bake.
- **The ring is drawn in all directions.** Pools are not frustum-culled, so on the heightfield ground view 404 T1 trees
  (5.2M pool triangles) are drawn while 11 are on screen; in the world forest valley 1020 are drawn and 212 are on
  screen. Shadow passes draw the T0 pool again (T0 draws 8–18 per frame for 6–38 trees).
- **T1 is the expensive tier today.** In the densest view (`world.html?view=forest`) T1 meshes are 9.6M of the 13.5M
  triangles per frame. Impostors (`?impostors`) move 642 of the 1020 T1 trees to T2 and cut the frame to 7.7M
  triangles, at no visible cost: `world-forest--forest--webgpu.jpg` and `world-forest-imp--forest--webgpu.jpg` are
  nearly identical (the impostor switch is at 85 m ×k today).
- **Backends differ in draw counts, not work.** The city draws 1656 times per frame on WebGPU and 223 on WebGL for the
  same 8.2M triangles. The city's `BatchedMesh` is one multi-draw call on WebGL but one `drawIndexed` per batch item
  on WebGPU (`three/src/renderers/webgpu/WebGPUBackend.js:2131`). That is three's backend, not ours. Tree pools are
  `InstancedMesh`, so their draw counts match across backends.
- **fauna** opens on the underwater species lineup, which has no trees in view; it is a no-tree control (30 draws,
  78k triangles, 59.5 fps on both backends).

## 4. Per-tier marginal cost

**Method (paired toggle).** On the heightfield ground view (`?impostors`), the harness forces every tree layer into
one tier by rewriting the scatter's LOD end distances (non-tree layers hidden, hysteresis off), generates all tiles at
once, then alternates pairs of 24-frame windows with the scatter **visible** and **hidden** (12 pairs on WebGPU with
`toggles.json`, 8 on WebGL with `toggles-hf.json`). The cost of the tier is
the median of the paired differences in frame time and in GPU time, uncapped. Other processes' load drifts slowly, so
it cancels in each pair. "fps drop per 10k @60" is the fps lost if that much work is added to a 60 fps frame
(`60 − 1000 / (16.67 + ms per 10k)`). States:

- `default`: the page as it ships with `?impostors` (9 T1 + ~480 T2 trees in ring; WebGPU only).
- `t0`, `t1`, `t2`: every tree in that tier out to the page's `maxDistance` (360 m, ~493 trees).
- `t1@700`: T1 meshes out to 700 m (~5.5k trees).
- `t2@1500`: impostors out to 1.5 km (~25k trees), the plan's T2 ring.

**Which number to trust: GPU-timestamp deltas, on both backends.**

- **Frame time was swamped by load.** During the toggle runs, other agents' and other projects' jobs kept the CPU load
  average at a median of 16–29, with bursts to 395, and uncapped WebGPU frames ran 20–80 ms. The paired frame-time
  deltas (last column) jump around and even go negative, so they are not the cost estimate.
- **GPU deltas repeat.** They agree across runs to within about ±1 ms. Contention still inflates GPU elapsed time: the
  scatter-hidden base frame read 6.3–7.0 ms of GPU in the least-loaded WebGPU run and 17–35 ms in the others. So the
  tables give the median and every run, and the cheapest run is the least-contended estimate.
- **WebGL's timer runs high under load.** ANGLE's `EXT_disjoint_timer_query_webgl2` summed to 20–35 ms of GPU per frame
  in the loaded runs while the uncapped frame interval was 5–10 ms. That only happens if the timers overlap frames in
  flight. In the least-loaded WebGL run the base frame read 6.7–11 ms and T0 cost 5.9 ms, the same as WebGPU. Read the
  WebGL medians as upper bounds.
- **Noise floor.** "≈ 0" means the median delta is below the ~1.2 ms run-to-run spread seen on the near-zero states.
  The bound in brackets is the worst run divided by the tree count.

**WebGPU**, heightfield ground view, 3 runs

| state | trees in ring (in frustum) | pool triangles | Δ GPU ms, median (runs) | **GPU ms per 10k trees** | µs per tree | GPU ms per 1M pool tris | fps drop per 10k at 60 fps | Δ frame ms (median) |
|---|---|---|---|---|---|---|---|---|
| as shipped (`?impostors`) | 493 (19) | 115k | **-0.02** (-0.02, -0.02, 0.98) | **≈ 0 (≤ 19.8)** | ≈ 0 | — | 0 | 0.2 |
| T0 full mesh | 493 (19) | 20.0M | **4.62** (4.62, 3.82, 5.97) | **93.6** | 9.36 | 0.23 | 51 | 5.9 |
| T1 today (simplified mesh) | 493 (19) | 6.2M | **1.41** (1.62, 1.41, 0.88) | **28.7** | 2.87 | 0.23 | 38 | 1.5 |
| T2 impostor | 493 (19) | 986 | **-0.03** (-0.04, -0.03, 0.82) | **≈ 0 (≤ 16.6)** | ≈ 0 | — | 0 | 4.7 |
| T1 today, ring to 700 m | 5476 (1237) | 35.2M | **15.07** (11.01, 15.07, 17.16) | **27.5** | 2.75 | 0.43 | 37 | 1.2 |
| T2 impostor, ring to 1.5 km (plan) | 24.8k (5746) | 50k | **1.07** (-0.77, 1.07, 1.75) | **≈ 0 (≤ 0.7)** | ≈ 0 | — | 0 | -1.2 |

**WebGL (`?webgl`)**, heightfield ground view, 3 runs

| state | trees in ring (in frustum) | pool triangles | Δ GPU ms, median (runs) | **GPU ms per 10k trees** | µs per tree | GPU ms per 1M pool tris | fps drop per 10k at 60 fps | Δ frame ms (median) |
|---|---|---|---|---|---|---|---|---|
| T0 full mesh | 493 (19) | 20.0M | **12.64** (12.64, 17.33, 5.91) | **256.3** | 25.63 | 0.63 | 56 | 1.5 |
| T1 today (simplified mesh) | 493 (19) | 6.2M | **1.63** (1.38, 1.97, 1.63) | **33.1** | 3.31 | 0.26 | 40 | 0.6 |
| T2 impostor | 493 (19) | 986 | **-0.04** (0.07, -0.04, -0.22) | **≈ 0 (≤ 4.4)** | ≈ 0 | — | 0 | 0.5 |
| T1 today, ring to 700 m | 5476 (1237) | 35.2M | **11.06** (17.04, 9.30, 11.06) | **20.2** | 2.02 | 0.31 | 33 | 0.7 |
| T2 impostor, ring to 1.5 km (plan) | 24.8k (5746) | 50k | **-1.29** (-2.33, -0.79, -1.29) | **≈ 0 (≤ 0.9)** | ≈ 0 | — | 0 | 1.0 |

**Per-tier cost per 10k instances (the budget split).** These are WebGPU medians. WebGL agrees for T1 and T2, and
its T0 is an upper bound.

| tier | GPU ms per 10k trees | fps drop per 10k at 60 fps | per tree | per 1M pool triangles | notes |
|---|---|---|---|---|---|
| T0 full mesh (40.6k tris/tree incl. leaves, casts shadows) | **94** (WebGL 256; its least-loaded run 120) | 51 (WebGL 56) | 9.4 µs | 0.23 ms | shadow pass included; ~2× the triangles actually drawn |
| T1 today (simplified, 6.4–12.7k tris/tree, no shadow) | **28** near / **28** to 700 m (WebGL 33 / 20) | 37–38 (WebGL 33–40) | 2.0–3.3 µs | 0.23–0.43 ms | cost tracks triangles; the plan's ≤ 3k-tri T1 should cost ~0.7–1.3 µs per tree |
| T2 impostor (2 tris, alpha-tested) | **≈ 0**, ≤ 0.7 at 1.5 km (WebGL ≤ 0.9) | ≈ 0 | < 0.07 µs | — | 24.8k impostors to 1.5 km are within the noise floor |

What this means for the plan's ring sizes (forest-lod.md §4), on WebGPU:

- **T0** at ~40 trees in view costs ~0.4 ms. It is affordable, but every T0 tree costs as much as ~3 of today's T1
  trees or over 100 impostors, so the 40 m ×k cutoff should stay tight.
- **T1 is today's real cost.** The 404 T1 trees on the heightfield ground view cost ~1.2 ms of GPU for 11 trees on
  screen, because pools are not frustum-culled. At the plan's 600 trees in ring, today's 7–16k-tri mesh would cost
  ~1.7 ms. The ≤ 3k-tri far mesh brings that to ~0.4–0.8 ms, and frustum culling (~150 visible) to ~0.1–0.2 ms.
- **T2 at 1.5 km is cheap on the GPU**: ≤ 1.75 ms for 24.8k impostors in the worst run, ~0 in the median. The plan's
  ~105k in ring would be ≤ ~7 ms unculled at that worst-run rate, or ≤ ~2 ms at the 25 % visible fraction the plan
  assumes. So T2 needs culling (per tile, or coarse 256 m far tiles), but not fewer instances. These impostors were
  mostly small and far; near-field impostors (120 m) cover more pixels, so prototype 66 should re-measure overdraw.
- **The binding cost is CPU, not GPU** (§5): filling the 1.5 km ring took 10 s of main-thread tile generation, and
  each refresh at 25k instances takes 2–4 ms. This matches forest-lod.md's risk 1.

## 5. Streaming and load-time cost

The GPU numbers in §4 are for a **static** camera. The CPU side is what moves with the plan's ring sizes, as
forest-lod.md predicted:

| work | today (360 m ring, ~145 tiles, ~500 trees) | T1 to 700 m (473 tiles, 5.5k trees) | T2 to 1.5 km (2097 tiles, 24.8k trees) |
|---|---|---|---|
| tile generation, main thread (`Scatter.update` with an unlimited budget) | < 1 ms (already built) | **2.4 s** | **9.8–10.2 s** (≈ 4.8 ms per 64 m tile) |
| `refresh` (walk all instances, compact, re-upload), on every 1 m of camera movement | 0.2–0.5 ms | 0.8–1 ms | **1.8–3.7 ms** |

At the default `buildBudget` of 3–4 ms per frame, the 1.5 km ring takes 2500–3400 frames (40–55 s at 60 fps) to fill, and
flying at 1 m per frame adds the refresh cost to every frame. Both scale with instance count, so T3 (~300k instances
to 6 km) is out of reach without workers, coarser far tiles and an incremental refresh. Common 74
([`forest-streaming.md`](forest-streaming.md)) measures these costs in more depth in Node and proposes the streaming
architecture. These are the in-browser numbers: ~75–150 ns per instance per refresh at 24.8k instances, and ~4.8 ms per
64 m tile of placement.

**Impostor bake (page ready time, median of 3, loaded machine).** `?impostors` bakes one octahedral atlas per tree
species at load:

| page | WebGPU off → on | WebGL off → on |
|---|---|---|
| gallery | 15.3 → 21.7 s (+6.4) | 10.2 → 10.8 s (+0.7) |
| world (coastal) | 14.9 → 18.1 s (+3.2) | 11.6 → 13.0 s (+1.4) |
| world (forest) | 14.4 → 17.4 s (+3.0) | 11.1 → 12.4 s (+1.2) |
| heightfield | 13.1 → 17.3 s (+4.2) | 10.2 → 11.0 s (+0.7) |
| vehicles | 23.7 → 25.6 s (+1.9) | 11.1 → 12.2 s (+1.1) |

The bake costs 3–6 s on WebGPU against ~1 s on WebGL, which supports the plan's bake cache (IndexedDB) before
impostors are turned on by default.

## 6. Debug hooks added for this measurement

Both are opt-in behind URL flags and change nothing without them:

- `?forestdebug` — `exposeScatterForDebug(scatter)` in `example/shared/demo-shot.ts` pushes the scatter instance onto
  `window.__SCATTERS__`. It is called from `createDemoWorld` (`demo-world.ts`), `gallery.ts` and `world.ts`. The
  harness reads `scatter.stats`, the private `input.layers` and `settings`, and calls `set`, `update` and `refresh` to
  force tiers.
- `?impostors` on any createDemoWorld page — passes the renderer to `createVegetationLayers` so impostors are baked,
  as `gallery.html?impostors` and `world.html?impostors` already did.

## 7. Capture recipe

The harness and job files are committed next to this doc in [`forest-baseline/`](forest-baseline/):
- `forest-shot.mjs`: the harness.
- `sheet.json`: the capped sheet.
- `sheet-uncapped.json`: uncapped + GPU ms.
- `toggles-hf.json`: per-tier cost, the recommended job.
- `toggles.json`: the WebGPU run, which adds a `default` state and a forest-valley job. That job was dropped under
  load: it ran too slowly.
- `tiers.json`: the earlier sequential method, superseded.
- `summarize.py`: median-of-runs tables.
- `doc_tables.py`: the tables in this doc.
- `sampler.sh` and `load.py`: the load log and its per-window summary.

 `forest-shot.mjs` extends the agents' headless `demo-shot.mjs`: same Chrome flags and canvas
readback, plus framing, counters and tier forcing.

```sh
# 1. Dev server (detached so it outlives a 30-min tool timeout)
(setsid nohup npx vite example --port 8479 --strictPort --host 127.0.0.1 > /tmp/forest-shots/vite.log 2>&1 &)

# 2. Captures (each job: fresh Chrome, load, wait for the page's ready flag, then measure; screenshots on run 1)
R=.scratch/common/research/forest-baseline; O=/tmp/forest-shots
node $R/forest-shot.mjs --jobs $R/sheet.json --runs 3 --shots $O --out $O/sheet-webgpu.jsonl
node $R/forest-shot.mjs --jobs $R/sheet.json --runs 3 --webgl --shots $O --out $O/sheet-webgl.jsonl
node $R/forest-shot.mjs --jobs $R/sheet-uncapped.json --runs 3 --uncapped --gputime --shots $O --out $O/uncapped-webgpu.jsonl
node $R/forest-shot.mjs --jobs $R/sheet-uncapped.json --runs 3 --uncapped --gputime --webgl --shots $O --out $O/uncapped-webgl.jsonl
node $R/forest-shot.mjs --jobs $R/toggles-hf.json --runs 3 --uncapped --shots $O --out $O/toggle-webgpu.jsonl
node $R/forest-shot.mjs --jobs $R/toggles-hf.json --runs 3 --uncapped --webgl --shots $O --out $O/toggle-webgl.jsonl

# 3. Tables
python3 $R/summarize.py $O/sheet-webgpu.jsonl $O/sheet-webgl.jsonl
python3 $R/summarize.py $O/toggle-webgpu.jsonl $O/toggle-webgl.jsonl
python3 $R/doc_tables.py capped $O/sheet-webgpu.jsonl $O/sheet-webgl.jsonl     # §2.2
python3 $R/doc_tables.py uncapped $O/uncapped-webgpu.jsonl $O/uncapped-webgl.jsonl   # §2.3
python3 $R/doc_tables.py toggle $O/toggle-webgpu.jsonl $O/toggle-webgl.jsonl   # §4
```

Start `sampler.sh > $O/gpu-load.log &` first, and note the epoch at the start and end of each pass so that
`load.py` can report the load per pass.

What the harness does per job and run:

1. Launches headless Chrome with a fresh profile: `--headless=new --use-gl=angle --use-angle=vulkan --enable-gpu
   --ignore-gpu-blocklist --enable-features=Vulkan`, plus `--enable-unsafe-webgpu --disable-vulkan-surface` for
   WebGPU and `--disable-gpu-vsync --disable-frame-rate-limit` for `--uncapped`. `DISPLAY` is unset.
2. Opens `<base><page>?forestdebug&<query>[&webgl]` at 1280×720 (`Emulation.setDeviceMetricsOverride`, scale 1) and
   polls every 250 ms until `#demo-loader` is hidden, `body[data-demo-loading]` is not `true`, the HUD text no longer
   ends in "…", the largest canvas has a size and `window.__DEMO_SHOT__.renderer` exists ("ready s" in the tables;
   150 s timeout).
3. Hooks `renderer.info.update(object, count, instanceCount)` to count draws and triangles per frame, split by scatter
   pool (`:lod0`, `:lod1`, `:impostor`, else "other"). `info.render.calls` is cumulative, so do not read it as draws
   per frame. Shadow passes are included.
4. For each view: frames the camera (`cam` is either the page default or `{alt, back, lookAhead}` relative to the
   default target), waits `settleMs` (4 s; 7 s for the altitude views, so the globe LOD settles), then records
   `measureMs` (3 s) of rAF deltas, draws, triangles and, with `--gputime`, GPU ms. It then reads the scatter
   counters and, on run 1, saves a canvas readback JPEG (CDP screenshots of a WebGPU canvas come back black).
5. Per-tier jobs (`toggleCost`) then run the paired toggle in §4.

Reading results: `summarize.py` prints the median of runs per backend, job and view (fps, frame ms median/p95, draws,
tris, tree instances per tier in ring and in frustum, ready time). Treat single-run numbers as meaningless under shared
load.

## 8. Caveats

- **Shared, loaded machine.** Every number was taken while up to four other agents' headless Chromes, dev servers and
  builds shared the 3070 and the 48-core CPU. Bursts from another project's job used all 48 cores (load average ~300–616)
  for a minute or two at a time. Capped fps below 59.5 in a single run is usually such a burst, and the medians of 3
  dampen it, but do not remove it. Re-measure a view on a quiet machine before you treat a < 5 fps difference as real.
- **Static camera.** The per-tier costs are for a camera at rest. Moving the camera refreshes every instance each metre
  (§5), which is CPU work the toggle does not see.
- **Not frustum-culled today.** Tree counts "in ring" are what gets drawn. Per-tree costs therefore include off-screen
  vertex work; with culling the per-*visible*-tree cost will look higher and the per-ring cost lower.
- **One scene for tier costs.** The tiers were forced on the heightfield ground view (createDemoWorld planet, its species
  mix). Per-triangle costs should transfer; per-tree costs depend on the species' triangle counts. T1 averaged 12.7k
  tris/tree within 360 m but 6.4k to 700 m, because forcing a range extends every species to it, including small
  species whose own LOD range (scaled by `k`) normally ends much closer.
- **The tier forcing** edits LOD end distances, so a forced tier uses the same geometry and material as in normal use,
  but its range differs. "T1" is today's simplified mesh (`simplifiedDetail` 0.35), not the plan's ≤ 3k-tri far mesh.
- **Uncapped clocks** (`--disable-gpu-vsync --disable-frame-rate-limit`) are for headroom only. Users see the capped
  numbers.
- **The WebGL timer** overlaps frames under load (§4); treat WebGL GPU ms as upper bounds.
- **City trees** are the city package's own street-tree meshes, not scatter pools, so the tier counters skip them. The
  city view's tree count comes from the `cityTrees` counter: instances of the InstancedMeshes under the scene's
  `CityTrees` group, counting each trunk/leaves pair once.

