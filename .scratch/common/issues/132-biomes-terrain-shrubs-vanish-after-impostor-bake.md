# 132: Biomes terrain shrubs vanish once the far-flora impostors are baked

**Status:** done
**Blocked by:** None (can start immediately)

Found while comparing reference shots for [common 111](111-shared-world-worker-pool.md) (WebGPU, headless Chrome,
RTX 3070, main `1504534e`). On `biomes/vanilla/terrain.html?clean` and `biomes/react/terrain-r3f.html?clean` the
default view (rocky desert, camera 175 m from focus) places 2785 flora instances in 105 tiles, and they draw as meshes
until `bakeVegetationImpostors` (threejs-trees, run from `afterFirstFrame` in `example/biomes/shared/terrain-scene.ts`)
finishes and `floraScatter.set({ layers })` swaps the impostor levels in. After that swap every shrub in view, including
ones 20 m from the camera, stops drawing; the scatter still reports the same tiles, instances and meshes. With
`&impostors=0` the shrubs stay. Whether a given shot shows shrubs depends only on whether the idle-time bake ran
before the capture, so the same page differs between runs.

It may share a cause with [131](131-webgpu-demo-world-pages-draw-nothing-multisampled-depth-binding.md) (the bake
renders into its own targets on the same renderer).

**Root cause:** not 131 and not the LOD swap. The impostor material (`packages/scatter/src/impostor.ts`, was line 467,
`cameraPosition.sub(center)`) turned each quad towards the world-space camera while `center` comes from
`scatterPosition`, which `Scatter` writes in its group's local space. Since `c706bcdc` a Scatter with a `frame` or
`origin` rotates and moves that group; the default terrain page is the planet, whose flora frame tilts the group's up
axis to (-0.19, -0.56, 0.81) in world space, so every impostor quad faced 124–169° away from the camera and was culled.
Shown here since `a5a00b76` turned the impostors on by default. **Fix:** `29f8b56a` takes the camera into the mesh's
local space (`modelWorldMatrixInverse`) and the object-space normal back out (`modelWorldMatrix`) before lighting.

## Acceptance

- [x] After the impostor bake, shrubs near the camera still draw as meshes and far ones draw as impostors
- [x] `biomes/vanilla/terrain.html?clean` shows the same shrubs with and without `&impostors=0` once settled
- [x] Shots of that view no longer depend on when the bake finished

## Comments

- **2026-12-13** — Filed from common 111. Shots: `noimp-*` (impostors off, shrubs present) and `long-*` (15 s
  settle, shrubs gone once baked) under the coordinator's `shots/forest-111/` directory.

- **2026-12-13** — Claimed by a delegated agent from the forest coordinator (own worktree, pushes to `main`).

- **2026-12-13** — Root cause and fix (`29f8b56a`, `fix(scatter): turn impostors towards the camera in the scatter's
  local space`). `createImpostorMaterial` built the quad from `center = scatterPosition.xyz + …` (the Scatter group's
  local space) but aimed it with `toCamRaw = cameraPosition.sub(center)`, `cameraPosition` being world space
  (`packages/scatter/src/impostor.ts:467` before the fix), and lit it with the object-space normal as if it were a
  world normal (`:555`). Both lines date from `b563543d` (2026-10-10), when the Scatter group was never transformed;
  `c706bcdc` (2026-12-07) gave `Scatter` its `frame` / `origin` and rotates and moves the group in `apply()`, which made
  them wrong; `a5a00b76` (2026-12-10, common 105) baked the impostors by default on this page, which made it visible.
  `terrain.html` is the planet by default (`?surface=plane` is the flat world) and `floraScatter` uses `frameAtFocus`,
  so the group is rotated. Scatters without a frame or origin (the scatter and `createDemoWorld` pages, gate 110)
  were never affected; framed ones (weathering planet, worldgen and gallery with `world.frame`) go through the same
  fix (not shot here). The LOD and layer
  swap were right: on the default view 472 instances draw as meshes before the bake and 20 meshes + 452 impostors
  after (shrub full mesh to 7.8 m, far mesh to 19.8 m, impostor to 50 m; trees scaled up by size), the same on main
  and with the fix. Live probe (main `ce859cab`): group up axis in world (-0.186, -0.559, 0.808), camera world
  (-25, -159, -68.6) vs local (-39.8, 53.5, 166.1); for the first instance of each impostor pool the direction the
  shader used was 124–169° off the true one (sagebrush 129°, rabbitbrush 124°, creosote 169°), so the quads showed
  their back faces and were culled. 131 (scene-depth sample count) is unrelated: the bake's targets were fine, the
  impostors draw as soon as they face the camera.

- **2026-12-13** — Evidence (WebGPU, headless, 1280×720, 15 s after ready, one Chrome at a time under the GPU lock;
  `~/.cache/threejs-worldgen-coord/shots/fix-132/run1/`, probe `~/.cache/threejs-worldgen-coord/fix-132-probe.mjs`,
  batch `fix-132-batch.sh`). Main without the fix: `base-vanilla2-late.png`, `base-r3f-late.png`: no shrubs or junipers
  past the near meshes once baked. With the fix: `fix-vanilla2-late.png`, `fix-r3f-late.png` show every shrub and tree
  of `fix-vanilla-noimp2-late.png` / `fix-r3f-noimp-late.png` (`&impostors=0`) and of the pre-bake shots
  (`*-early.png`), in the same places, vanilla and R3F. The impostors read fuller than the meshes they replace (sparse
  shrubs as solid pale blobs, two bare junipers leafy): filed as common 137. Regression check: the Node test
  `bakeImpostor: the quad faces the camera in its own object space…` in `packages/scatter/test/scatter.test.ts`
  (fails on main, passes with the fix); browser check: `node fix-132-probe.mjs '<page>?clean' <out> 15000` under the
  GPU lock, which prints the impostor pools and their instance counts and saves early/late shots.

- **2026-12-13** — Forest gate on `80549617` (fix included, own dev server, WebGPU and `?webgl`, vanilla and R3F):
  24/24 views passed in 268 s, 0 console or GPU errors, no regression against the baseline (its scatter pages have no
  frame or origin, so the change is a no-op there). Shots and `results.json` in the coordinator's `shots/fix-132/gate/`.
  Done; the remaining mesh-vs-impostor look difference is common 137.
