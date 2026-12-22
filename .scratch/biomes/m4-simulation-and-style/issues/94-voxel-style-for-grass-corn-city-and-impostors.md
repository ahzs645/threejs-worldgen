# 94: Voxel style for grass, corn, city buildings and lots, and scatter impostors

**Status:** ready-for-agent

**Blocked by:** None (can start immediately).

Follow-up of #43. The shared voxel style lives in `threejs-heightfield` (`packages/heightfield/src/voxel.ts`):
`voxel` 0 … 1 and `voxelSize`, `voxelizeMaterial(material, uniforms, 'solid' | 'card')`, `voxelDelta`,
`voxelCardDelta`, `voxelNormal`/`voxelNormalView` and the CPU `voxelSnap`. #43 wired the terrain, the tree, rock and
fruit materials (`setTreeEnvironment({ voxel, voxelSize })`), water (`WaterAppearance`), scatter placement and the
worldgen page's `voxel (all)` slider. These parts of #43's approach are still smooth at `voxel` 1:

- **Grass and corn** (`packages/grass/src/material.ts`, `corn-material.ts`): a blade is far thinner than a voxel, so
  the `'solid'` snap collapses it and the `'card'` snap would fill every voxel with an opaque face. Needs a design
  (blades fold into the block top, or one cross-plane tuft per voxel). The grass is vertex-bound, so build the voxel
  nodes only when `voxel` > 0 (through `materialKey`) and keep the default shader unchanged.
- **City buildings** (`packages/city/src/facade-material.ts`, roof material): `voxelizeMaterial(m, u)` in `'solid'`
  mode fits boxes; add `voxel`/`voxelSize` to `DEFAULT_CITY` and `example/city/shared/city.panel.ts`.
- **City lots** (`packages/city/src/lots.ts`, `plan.ts`): snap lot corners and building placement with `voxelSnap`.
- **Scatter impostors** (`packages/scatter/src/impostor.ts`): far trees stay smooth billboards at `voxel` 1.
- **Terrain LOD seams at intermediate values**: between 0 and 1 the skirts show as small light risers along LOD
  seams. A fine chunk's edge vertex snaps on its own while the coarse neighbour's edge stays a straight line between
  two snapped vertices (a T-junction); the skirts cover the gap, so there is no hole, but their vertical faces shade
  as block sides. At 0 and 1 the seams are clean.
- The worldgen `voxel (all)` slider should then also drive grass and the city.

- [ ] Grass and corn take the voxel style; the default grass shader is unchanged at 0
- [ ] City buildings and lot placement take the voxel style
- [ ] Scatter impostors take the voxel style
- [ ] No skirt risers along terrain LOD seams at intermediate `voxel` values
- [ ] worldgen's `voxel (all)` drives all of the above

**Type:** task

## Comments

- **2026-12-08** — Filed while working #43: the remaining scope of its approach, plus the seam risers seen at
  `voxel` 0.5 on `biomes/vanilla/terrain.html?surface=plane&clean&distance=40&azimuth=3.74&elevation=0.45`.
