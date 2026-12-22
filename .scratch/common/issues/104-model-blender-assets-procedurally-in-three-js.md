# 104: Model the Blender assets procedurally in three.js instead of shipping GLBs

**Status:** ready-for-agent
**Blocked by:** None for step 0. The later steps follow the order below.

Research: `.scratch/common/research/blender-to-threejs-procedural.md` (2026-12-10). Every Blender family except
livestock can be generated in TS. The Blender builders are plain bmesh boxes and extrusions: openings are cut by
splitting walls into a grid (no booleans), with a 12 mm bevel and a few font signs. Only livestock is sculpted (SDF,
OpenVDB, baked hide).

The GLB weight is geometry, not texture: the catalog buildings are 97 MB of mesh against 12.8 MB of texture, because
the export flattens every instance (`city-library` is 274,679 triangles, 50,306 of them unique). The ~700–870 webp files
come from about 26 material types baked once per colour. One neutral atlas tinted by a TSL material would be about
1.5–3 MB, with pure TSL as the fallback.

| Family | Plan | Effort | MB off the ship list |
|---|---|---|---|
| Catalog buildings (22) | Build at runtime with the TS building solver (seed-exact port exists) + modules | S | ~104 |
| Building modules (192) | TS geometry + atlas | L | 19.3 |
| Rooftop clutter (4) | Port (pilot for the primitive kit) | S | 0.2 |
| WFC tiles (70) | TS, reusing the module builders | M | 10.6 |
| CFG tiles + multiblocks (95) | TS; fix the `mb_*` fallback ids from common 102 on the way | M–L | 14.1 |
| Farm structures (4) | Port, with procedural straw and stave materials | S–M | 2.4 |
| Picnic table, cart corral | Port into `props` | S | 1.0 |
| RVs (4) | Port into `vehicles`, reusing the car body kit | M | 3.5 |
| Crops | Drop the corn GLB (TS has it); wheat textures go into the atlas | S | 0.2 |
| Road pieces (3) | Drop; TS already sweeps roads | S | 0.5 |
| Cars, tractors, trees, street props | Already TS-native; don't ship them back | — | 46 |
| Livestock (6) | **Keep as GLB** | — | 0 |

## Acceptance

- [x] Step 0: catalog buildings come from the TS solver + modules at runtime, not the 22 catalog GLBs
- [ ] Step 1: shared material atlas (about 26 types, neutral, tinted in TSL) plus a pure-TSL fallback
- [ ] Step 2: shared TS primitive kit (box grid with openings, bevel, extrude), piloted on the 4 rooftop clutter items;
      generation time per building type measured (target under 50 ms, in a worker)
- [ ] Step 3: module types ported, suburban, then rural, then city
- [ ] Step 4: WFC tiles, then CFG tiles and multiblocks
- [ ] Step 5: farm structures and props, then RVs
- [ ] Step 6: road and corn GLBs dropped
- [ ] Each ported model lives in the package that matches its type (city, wave-function-collapse, props, vehicles,
      grass), following common 102
- [ ] Parity test: a vitest compares each Blender GLB with its TS mesh (bounding box, area per material, opening
      positions, sampled surface distance) and skips when the GLBs are absent. A side-by-side capture page shows grey
      and full material, top-down and at 45°.
- [ ] Demos (vanilla and R3F) still look the same or better; city load time drops (common 103)

## Comments

- **2026-12-10** — Filed from the user's suggestion that models built by the Blender Python scripts could be modelled in
  three.js without GLBs. The generation-time figures are estimates; the clutter pilot must measure them. Meshopt
  compression was not measured, because no gltfpack or gltf-transform is installed.
- **2026-12-10** — Step 0 done (worktree branch `worktree-agent-a09c374589134962a`):
  - `packages/city/src/gd-building-types.ts` holds the 22 `buildingTypes` and the 196 module/clutter entries they use
    (ids, files, bounds, cell offsets, material names), generated from the GLB manifest by
    `packages/city/scripts/gen-gd-building-types.mjs`. No 834 KB manifest fetch.
  - `packages/city/src/gd-catalog-buildings.ts`: `loadGdCatalogBuildingTemplate(id)` loads the type's module GLBs from
    `glb/` (one HEAD probe per base URL first), runs `GdBuilding` at the representative seed and size, and flattens it
    into one mesh per material (`gdBuildingTemplate`), grounded and centred like the catalog export.
    `fetchFallbackRoofMaterials` is off, so no flattened building GLB is fetched for roof materials.
  - `loadBlenderAssetTemplate` uses it for `category: 'building'` by default (`buildings: 'modules'`); `'glb'` keeps the
    flattened catalog GLBs for parity. City option: `wfc.blenderBuildings` (`'modules' | 'glb'`, panel choice).
    Props, livestock, RVs, farm, clutter and crops still load from the catalog unchanged.
  - Fallback: when the module GLBs aren't served (worktrees, CI, the built site: `assets/glb/` is still untracked), the
    template is `null` and the city re-plans without that building, so the lot keeps its procedural building
    (`building-mesh.ts`). So the deployed demo shows procedural buildings on those lots until common 102 ships modules
    or step 3 ports them.
  - Parity test (bounding boxes only): `packages/city/test/gd-catalog-buildings.test.ts` builds each type with
    box stand-ins spanning every module's exported bounds and compares the AABB with the catalog GLB's (read from the
    GLB JSON, no textures). 21 of 22 match within 0.15 m. cape-cod is +0.29 m high, because a box overshoots a sloped
    module. Tolerance 0.3 m. Skips without the LFS GLBs.
  - Solver plus roof cost per type, in Node: 0.1–12 ms (bakery 12.1, library 11.4), 88 ms for all 22.
  - Not done: area per material, opening positions and surface-distance checks; the side-by-side capture page; a
    browser look comparison (the headless GPU had no adapter; see common 103). Meshes are merged per material on the
    main thread. Move that into a worker if it shows up in a profile.
- **2026-12-10** — Review fix: `buildings: 'modules'` returned null wherever `assets/glb/` isn't served (CI, the Pages site),
  which left procedural boxes on those lots. It now falls back to the tracked catalog GLB. Step 0 saves the ~104 MB only
  where the module GLBs are served, so common 102 (shipping the modules) is what makes the saving real in production.

- **2026-12-10** — The maintainer asked to port all the Blender-modelled models to three.js/TypeScript (steps 1–6) and
  chose to plan it with /wayfinder first, since it's more than one session. Open question for that plan: livestock.
  The research says keep them as GLBs (SDF sculpt, OpenVDB, baked hide). "All" may mean a procedural TS livestock
  (SDF to mesh in TS, or a low-poly sculpt-like build in fauna) is wanted too.
