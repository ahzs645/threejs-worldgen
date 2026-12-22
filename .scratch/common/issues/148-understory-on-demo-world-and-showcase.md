# 148: Understory by canopy light on createDemoWorld and the world showcase

**Status:** needs-triage
**Blocked by:** None (can start immediately)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Split from
[138 — Place understory and forest-floor flora on the forest pages by canopy light](138-place-understory-by-canopy-light.md).

138 placed the biomes' understory (`BiomeDef.understory`: herbs, bilberry, fungi, deadfall, stumps, hazel,
rhododendron, tree ferns, understory palms, saplings) on the scatter sandboxes only, through
`createUnderstoryDensity` in `example/shared/cover-density.ts`. The background vegetation of `createDemoWorld`
(`DEFAULT_BG_SPECIES` in `example/shared/demo-world.ts`, shown by most demo pages) and the world showcase
(`VEGETATION_SPECIES` in `example/worldgen/shared/world-scene.ts`, world.html and world-r3f.html) still grow trees on a
bare forest floor. They were left out because neither page is in gate 110 and the showcase's WebGL forest view sits near
the 30 fps floor (32.9 fps at 133), so the extra layers need their own measurement. On the scatter pages the 14
species cost ~110 MB of GPU memory until their impostors baked at half the atlas size (256 px); start from that.

## Acceptance

- [ ] `createDemoWorld`'s background vegetation and the world showcase place the understory through
      `createUnderstoryDensity` (the same cover reader as their trees; no copy), saplings as young canopy trees
- [ ] Ground shots of world.html (vanilla and R3F) show the shade layer under closed canopy and saplings and shrubs at
      edges, none on open grassland
- [ ] fps at world.html's forest view stays ≥ 30 on WebGL and within 10 % of its baseline on WebGPU (thin or shorten
      the floor clutter's draw distance if needed); gate 110 passes

## Comments

- **2026-12-13** — Filed from 138 (scatter pages done; these two pages left out to stay within gate 110).
