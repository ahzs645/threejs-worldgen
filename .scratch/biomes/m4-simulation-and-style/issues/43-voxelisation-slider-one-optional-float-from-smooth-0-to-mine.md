# 43: Voxelisation slider: one optional float from smooth (0) to Minecraft (1)

**What to build:** Additional to-do item: one optional float value that parametrically controls how voxelised the entire engine and its geometry are, from zero (smooth) up to Minecraft-style blocks.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] Behaviour described in the imported issue body is implemented
  - [x] One shared option `voxel` (0 = off, default) with a `voxelSize`, and a shared TSL node
  - [x] Terrain snaps to the voxel grid, blended by the float, with no cracks at chunk seams
  - [x] Meshes: trees, rocks and fruit, and water, with normals turned to the axes at 1
  - [x] Placement: scatter bases on the grid
  - [x] Works per package and globally through the worldgen page
  - [x] 0 identical to today; values between blend; 1 looks block-built
  - [ ] Grass, corn, city buildings and city lots (moved to #94)

**Type:** task · imported from GitHub

## Imported issue

- Imported from: [#19](https://github.com/AskAlice/threejs-worldgen/issues/19)
- State: OPEN
- Milestone: threejs-worldgen · M4 — Simulation and style
- Labels: enhancement, ready-for-agent, story, project:threejs-worldgen, package:biomes, package:scatter, package:trees, package:water, package:city, package:grass, package:worldgen
- Packages: biomes, city, grass, scatter, trees, water, worldgen
- Opened: 2026-10-13

## Request

Additional to-do item: one optional float value that parametrically controls how voxelised the entire engine and its geometry are, from zero (smooth) up to Minecraft-style blocks.

## Approach

* One shared option `voxel: number` (0 = off, default) with a `voxelSize` (1 m at full).
* Terrain: quantise heights to `voxelSize` steps blended by the float; at 1 switch chunk builds to block geometry (top + side faces).
* Meshes (trees, rocks, buildings, grass, water): a shared TSL node that snaps world positions to the grid, blended by the float; normals snapped to axes at 1.
* Placement (scatter, city lots): snap to the grid.
* Works per package and globally through threejs-worldgen.

## Acceptance criteria

* 0 is byte-identical to today; values between blend smoothly; 1 looks block-built; no cracks at chunk seams.

---
<sub>Migrated from Linear ASK-16 · created 2026-10-09 by Alice Knag · </sub>
<!-- linear-id: ASK-16 -->

## Comments

- **2026-12-08** — Reconciled against working tree: not started — no `voxel`/`voxelSize` option exists in any package (grep of packages/*/src only finds the cloud Worley helper `evalWorleyVoxel` in packages/sky/src/cloud-noise.ts:108 and a WFC massing comment in packages/city/src/wfc-buildings.ts:48). Terrain quantisation, the shared TSL snap node, placement snapping and the worldgen-level option all remain.
- **2026-12-08** — Done in part on `t3/biomes-detail-wrap-voxel`; the rest is #94, so this stays open.
  - **Shared node** (`packages/heightfield/src/voxel.ts`): `VoxelOptions { voxel, voxelSize }` (default 0 / 1 m),
    `createVoxelUniforms`, `voxelDelta` (nearest lattice point; with a normal, the axis it points along goes to that
    face of the voxel, so a trunk or rock thinner than a voxel keeps one voxel of thickness), `voxelCardDelta` (an
    alpha card opens into its voxel's mid-plane by its uv corner, so leaves become leaf-textured block faces),
    `voxelNormal`/`voxelNormalView` (shading normal toward the face's world axis), `voxelizeMaterial(material, u,
    'solid' | 'card')` (wraps a material's own `positionNode`, after instancing and wind) and the CPU `voxelSnap`.
    Every blend is `x + (y − x)·clamp(voxel, 0, 1)`: exactly `x` at 0. A first cut used `select`, which TSL emits as
    an if/else, and the smooth terrain rendered black at 0 because the base normal was first built in the voxel
    branch (the biomes #91 pattern); now nothing is set in a branch and read outside it.
  - **Terrain**: `material.voxel` / `material.voxelSize`. Each vertex snaps to the world lattice in a chunk-local frame
    offset by `voxelOffset(centre, size)` (the centre modulo a whole number of voxels near 4096 m), so two chunks snap
    a shared vertex alike and the coordinate stays float32-exact. Near chunks are tessellated far finer than a voxel,
    so the snap already makes flat block tops and vertical sides; no separate block-geometry build was needed.
    Triplanar weights and the shading normal follow the block faces.
  - **Trees, rocks, fruit**: `setTreeEnvironment({ voxel, voxelSize })`; bark, fruit and rock are `'solid'`, leaves
    `'card'`. **Water**: `voxel`/`voxelSize` in `WaterAppearance` (ocean, rivers, lakes), `'solid'` snap and a flat
    normal. **Scatter**: `voxel`/`voxelSize` settings; `placeTile` puts each base on its voxel column centre and the
    yaw on a quarter turn (changing either rebuilds the tiles).
  - **Panels**: ranges in the terrain, scatter and water sandboxes and `world.panel.ts`; the terrain sandbox's
    voxel sliders also style its trees. The worldgen page has `voxel (all)` / `voxel size (all)` (and
    `?voxel=&voxelSize=`) driving terrain, trees, scatter, ocean and rivers.
  - **Evidence** (shots in the coordinator's `shots/w3i-biomes/v43/`): terrain plane at 40 m, `voxel` 0 matches the
    base commit (`base/` vs `r0/`), 1e-6 matches too, 0.5 and 1 are snapped (`r0.5/`, `r1/`); worldgen forest at
    `voxel=1` has square trunks, leaf-block crowns and blocky rocks and plants (`w1/` vs `w0/`). Known limit: at
    intermediate values the skirts show as small risers along LOD seams (no holes); filed in #94 with grass, corn,
    city buildings and lots, and impostors.
  - **Tests**: `voxelSnap` (identity at 0, snaps at 1, blends) and WGSL/GLSL compiles of `voxelizeMaterial` in both
    modes (`packages/heightfield/test/voxel.test.ts`); a shader-mirror test that two chunks either side of a period
    line snap a shared world point to one lattice point for sizes 1, 0.25, 1.5 and 3 (fails if the offset uses the
    4096 m period for 1.5 m voxels); scatter placement at 0 equals the default bit for bit, and at 1 lands on column
    centres and quarter turns.
  - **fps** at the default `voxel` 0, base `2f0c36d` vs this change, alternated (base, new, base, new) on a loaded
    machine: terrain default 43.9 / 52.2 / 55.1 / 60; heightfield 34.1 / 58.4 / 60.4 / 41.4; plane 1 km 15.6 / 30.8
    / 30.6 / 24.3 (re-run 28.7); plane 3 km 59 / 59.8 / 59.9 / stalled (re-run 59.9); plane 8 km 49 / 60 / 59.7 /
    59.9; plane close 8 m 28.4 / 59.7 / 42.3 / 34.5; sky 1, 5, 10 km about 60 in every run except one base stall at
    10 km. No difference beyond the run-to-run noise. Gates: typecheck, `npm test` 782/782, `check:options`,
    `check:manifests` all pass.
