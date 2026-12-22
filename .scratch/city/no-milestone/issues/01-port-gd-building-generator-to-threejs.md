# 01: Port the gradient-descent building generator to three.js

**What to build:** The same building generator in threejs-city: the cell grid, the projected gradient descent (target with setbacks, footprints and height noise, smoothness, support, binarise), the grounding pass, the module routing (ground, garage, entrance, wall, wall alt, feature, attic, corner, cornice, roof, roof corner, landmark, clutter), and generated hip and gable roofs from the distance field. Modules come from the per-asset GLBs (common 39) as instanced meshes. It is fully parametric, seeded and deterministic, plain three.js first with an optional R3F component, and uses InstancedMesh and BufferGeometry. Given the same seed and inputs, it produces the same layout as the Blender node group.

**Files:** `packages/city/src/gd-building*.ts`, `packages/city/test/`

**Blocked by:** None (common 32 and 39 done)

**Status:** done

## Acceptance

- [x] Pure-TS solver: unit tests pin the occupancy field and the module placements for fixed seeds against values exported from Blender
- [x] Generated roofs (hip, gable, mansard cap) match the Blender output
- [x] Instanced rendering of the modules; a demo page with the building types
- [x] Options documented and parametric (repo option conventions)
- [x] Optional R3F wrapper

## Comments

- 2026-12-06: Split from ticket 28 / 29 (common). The Blender reference is `scripts/blender/gd_building.py`.
- 2026-12-06: Ported the Blender 5.3 gradient-descent building generator (`scripts/blender/gd_building.py`) to TypeScript in `threejs-city`.
  - **What changed:**
    - `packages/city/src/gd-building-solver.ts`: Pure-TS solver with zero DOM/Three.js dependencies — exact Blender 5.3 `BLI::noise` 4D Perlin noise (`blenderPerlin4D`), `FunctionNodeRandomValue` (`blenderRandomFloat`, `blenderRandomInt`), and CPython MT19937 (`PythonRandom`, `selectGdBuildingForm`) for seeded footprint/roof/wing-drop selection; cell grid & massing target (setbacks, height noise, footprints `rect`/`L`/`U`/`T`/`courtyard`, wing drop); projected gradient descent (target, 6-neighbour smoothness Laplacian, vertical support, annealed binarisation); grounding pass; exterior eave/gable edge classification & Chebyshev `L∞` distance field; routing of all 12 module slots (`ground`, `garage`, `entrance`, `wall`, `wall_alt`, `feature`, `attic`, `corner`, `cornice`, `roof`, `roof_corner`, `landmark` with 3x3 ridge-peak snapping) and flat-roof `clutter`.
    - `packages/city/src/gd-building-roof.ts`: Procedural Three.js `BufferGeometry` builder for hip, gable, and mansard-cap roofs — 5x5 diagonal-split roof surface with `capSplitS`/`remap5` truncation lines, mitered eave overhangs, soffits, fascias, extruded 6-point U-channel gutters, rake overhangs, sloped bargeboards, closed solid gable-end walls, convex ridge/hip caps (6-point scaled hexagon sweep), pitched-roof landmark flashing curbs, flat normals, and metre-scale slope-aligned UVs in glTF `+Y`-up coordinates.
    - `packages/city/src/gd-building-three.ts`: Manifest & GLB module loader (`loadGdAssetManifest`, `loadGdBuildingAssets`, `createGdAssetCache`) with mipmap + anisotropic texture filtering (`applyGdTextureFilteringToMaterial`), Blender-parity cornice overhang/lift inference (`inferGdCorniceProfile`), landmark unit-cell bounds extraction (`extractGdLandmarkUnitBounds`), fallback roof/gable PBR material lookup from `buildingAsset` when absent from module GLBs (`fire-station`, `school`, `rv-park-office`, `machine-shed`), and `GdBuilding` plain three.js class rendering modules & clutter via one `THREE.InstancedMesh` per unique `(module, mesh/material)`.
    - `packages/city/src/gd-building.ts` & `packages/city/src/index.ts`: Barrel module re-exported from `threejs-city`.
    - `packages/city/src/gd-building-react.tsx`: Optional React Three Fiber `<GdBuilding>` component and `useGdBuildingAssets` hook.
    - `packages/city/test/fixtures/gd-building-reference.json` & `packages/city/test/gd-building.test.ts`: Compact Blender 5.3 headless reference fixture (4 buildings: `office-tower-92`, `bakery-41`, `colonial-24`, `library-75`, plus 25-point 4D Perlin & RandomValue probe) and unit tests pinning occupancy (`< 2e-5`), solid mask (`0` diffs), eave/gable edges (`0` diffs), all 899+ module/clutter placements (`0` mismatches), exact roof+ridge triangle counts (`1264`, `1356`, `1720`), roof bounds, grounding invariant, and `GdBuilding` `InstancedMesh` rendering.
    - `packages/city/README.md`: Added "Gradient-descent building generator" section and `GdBuildingOptions` table.
    - `example/city/vanilla/gd-building.html` + `gd-building.ts` and `example/city/react/gd-building-r3f.html` + `gd-building-r3f.tsx`: Vanilla and R3F interactive demos with all 22 building types, seed slider, footprint/roof/massing controls, `RoomEnvironment` PMREM lighting, and crisp shadow bias.
  - **Verification:**
    - `node --conditions=worldgen-source --test packages/city/test/*.test.ts` → **51 passed, 0 failed**.
    - `npm run typecheck` (`tsc --noEmit`) → **0 errors**.
    - `.agents/skills/_prove-it/scripts/checks.sh city` → **51 passed, 155 exports, 0 removed**.
    - `npm run check:options` → **pass**.
    - `npx biome check` on all new TS/TSX files → **0 errors**.
    - Headless Chrome (`--headless=new`, WebGL2 fallback, 0 console/page errors across all 7 captures; Chrome + Vite killed when done):
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/city01/after/gd-brownstone-ui.png` (side-by-side layout match with Blender reference `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/39/after/city-brownstone.png` and `roundtrip-pair-city-brownstone.png`)
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/city01/after/gd-brownstone.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/city01/after/gd-bakery-mansard.png` (hip mansard cap, parapet, corner turrets, flashing curb)
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/city01/after/gd-colonial-gable.png` (L-shaped gable roof, eaves/soffits/fascias/gutters/bargeboards, garage & driveway)
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/city01/after/gd-office-tower.png` (setback + 4D Perlin height noise + wing drop + clutter + spire)
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/city01/after/gd-barn-gable.png` (rural gable roof, hayloft beam eave lift `0.36 m`, cupola + curb)
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/city01/after/gd-r3f-colonial.png` (R3F `<GdBuilding>` with multi-level stepped `wingDrop=1` gable roofs)
  - **Follow-ups (outside this ticket's allowed file scope):**
    - To re-export `<GdBuilding>` and `useGdBuildingAssets` from the `threejs-city/react` entry point, add `export * from './gd-building-react.tsx'` to `packages/city/src/react.tsx`.
    - When `threejs-city` is built for npm (`packages/city/package.json`), `tsup` bundles `src/react.tsx` and will automatically include `gd-building-react.tsx` once re-exported there.
    - Note: Blender's `mix(same_lvl, d_m, 1e6)` in `build_roof_dist_group` quantizes float32 `rd` to `1/16 m` (`~0.005–0.02 m` on non-dyadic cell widths); the TS solver uses exact float64 Chebyshev distance, which eliminates that minor wobble while matching all roof triangle counts and module layouts identically.
- 2026-12-06: Coordinator review: accepted.
  - The brownstone, bakery (mansard, turrets, dormers) and colonial (gables, L wing) demos match the Blender layouts and roofs.
  - I re-ran the checks: city tests pass (51 of 51) and typecheck is clean.
  - I exported `<GdBuilding>`, `GdBuildingImpl` and `useGdBuildingAssets` from `threejs-city/react` with explicit names, because `export *` clashed with the three.js `GdBuilding` class.
  - The flat demo lighting is filed as city 53.
