# 35: Farm buildings and structures

**What to build:** Fix the farm types and structures: farmhouse, barn, machine shed and chicken coop; silos, water trough and round bale.

**GLB constraint:** only changes that survive a glTF/GLB export of the asset: mesh geometry, normals, UVs, vertex colours and glTF PBR materials (base colour, metallic-roughness, normal, occlusion and emissive image textures; KHR transmission, IOR, clearcoat, sheen, specular, emissive_strength). Procedural shader nodes must be baked to image textures. No render, lighting, world, layout or camera changes. The source review is ticket 28 (common).

**Files:** `scripts/blender/rural_types.py`; the structure builders in `scripts/blender/rural.py`

**Blocked by:** 30 (materials), 32 (roof-dependent items)

**Status:** resolved

## Acceptance

- [x] R30 Farmhouse (porch stairs open, clapboard cut)
- [x] R31 Barn (batten cut, cupola on the ridge)
- [x] R32 Machine Shed
- [x] R33 Chicken Coop (real scale, wire mesh)
- [x] R59 Silos (hollow ladder cage, dome seam, unloader chute)
- [x] R60 Water Trough (hollow, corrugated, water surface)
- [x] R61 Round Bale
- [x] Re-rendered with `scripts/blender/render_assets.py --only <asset>`, and the before/after images are linked in Comments
- [x] A GLB export round trip (export, re-import into an empty scene) shows the same look

## Comments

- 2026-12-06: Split from ticket 28 (common) on request: one ticket per area, GLB-retainable changes only.
- 2026-12-06: Completed all farm building types (`scripts/blender/rural_types.py`) and farm structures (`scripts/blender/rural.py`: `silo()`, `trough()`, `hay_bale()` and private helpers only) with 100% GLB-safe geometry and baked PBR textures:
  - **R30 Farmhouse:** Clipped horizontal clapboards (`laps()`) around all window and door openings via `p.slabs`; split `ENTRANCE` porch railing around an open `1.43 m` stair gap with newel posts, 3 bullnose steps, cheek stringers, and sloped handrails; raised porch railing to real `0.92 m` and front door to `0.95 m × 2.15 m` with sidelights and unlit coach lanterns; added turned porch posts at every bay corner, planked porch deck, ground-floor stone foundation plinth (with clean floor-2 `attic`/`feature` modules), desaturated heritage dark hunter-green shutters, and brick chimney step-flashing collar + corbel crown + terracotta clay flue pots.
  - **R31 Barn:** Clipped vertical battens (`boards()`) cleanly around all windows and doors; added a continuous `0.50 m` rough stone foundation plinth around floor 0 only (`wall`, `ground`, `entrance`, with clean floor-2 `attic`); upgraded double sliding doors with overhead iron box-rail track, 4 iron hanger straps, steel trolley wheels, pull handles, and sloped galvanized rain hood; replaced the 4 icosphere hay balls on the loft with a projecting peaked gable hay hood, timber knee braces, trolley beam, and iron pulley wheel; refined the ridge-seated cupola with galvanized flashing collar, recessed dark louver cavity, open angled slats on all 4 sides, overhanging cornice, pyramidal tin cap, and detailed wrought-iron weathervane with cardinal arms.
  - **R32 Machine Shed:** Clipped corrugated steel ribs cleanly around side windows; replaced the overlapping blue box in `ENTRANCE` with a properly separated, recessed `0.95 m × 2.15 m` steel personnel man-door with concrete threshold, drip hood, and utility lantern beside a `2.90 m × 3.80 m` recessed roll-up bay; upgraded roll-up doors with concrete aprons, rubber bottom seals, steel jambs, `metal` horizontal slats, and yellow safety bollards; replaced the 3 mushroom-sphere ventilators with 3 louvered galvanized agricultural turbine exhaust vents on ridge flashing.
  - **R33 Chicken Coop:** Rescaled coop cell to `(2.0, 2.15)` (`uv_scale` set explicitly to match) for a real-scale `0.78 m × 1.85 m` walk-in Z-braced timber human door with iron strap hinges; replaced masonry-brick planks with weathered rough-sawn vertical timber planks (`wood_batten`) and timber foundation skids; replaced opaque grey chicken wire with real 3D hexagonal galvanized wire mesh (`_wire_mesh()`) over recessed dark shadowed coop interiors with wooden roost bars; recessed the chicken pop hole with dark interior backing, vertical slide tracks, raised wooden guillotine hatch, and 7-cleat ramp; rebuilt the exterior nest box in weathered wood with sloped shingled lift-lid and wooden knee braces; replaced the buried red blob weathervane with a small slatted wooden ridge cupola vent seated cleanly on the ridge.
  - **R59 Silos (`Silo Concrete` & `Silo Harvestore`):** Built chamfered concrete foundation pads; replaced the scalloped icosphere seam with a smooth 36-segment UV lathe dome sharing the exact cylinder ring, flanged eave overhang drip lip, 18 standing-seam dome ribs, roof inspection hatch, and conical apex cap; replaced the 10 solid ladder shelves with 11 open semicircular hollow safety-cage hoops and 5 vertical cage straps; added a full-height arched corrugated galvanized unloader discharge chute with bottom hopper and a grounded `0.22 m` curved galvanized forage blower pipe sweeping over the dome into the apex cap; baked GLB-safe precast concrete stave textures (with rust drip stains below 16 bottom-weighted tension hoops) and deep glossy cobalt-navy bolted enamel sheet textures for Harvestore.
  - **R60 Water Trough:** Replaced the solid silver brick with a true hollow oval-ended corrugated galvanized stock watering tank (4 horizontal swaged stiffening ribs, tubular rolled top rim, galvanized float-valve guard box with brass supply pipe, dark interior mineral/algae waterline band, and recessed rippled transmissive water surface with `IOR = 1.333`, `Transmission = 0.90`, `Coat = 0.45`).
  - **R61 Round Bale:** Built an organic slumped round bale resting flat on `z = 0` with pillowed shoulders, 6 taut sisal baling twine wraps, subtle stray straw wisps, and baked GLB-safe circumferential straw-fiber (`Hay Bale Side`) and organic spiral windrow (`Hay Bale End`) PBR textures.
  - **Verification:**
    - Full world check: `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --check` -> exited 0, printed `check: ok` and `rural: {'farmhouse': 3, 'barn': 3, 'machine shed': 3, 'chicken coop': 3, 'silos': 6, 'fence segments': 725, 'cows': 21, 'sheep': 41, 'pigs': 15, 'chickens': 42, 'corn fields': 5, 'corn plants': 130338, 'wheat fields': 3, 'wheat plants': 36663, 'tractors': 6, 'trees': 45}`.
    - GLB round trip (export -> empty scene re-import -> render, all 5 visually identical to direct renders):
      - `rural-chicken-coop`: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/glb/rural-chicken-coop.glb` (8053.5 KB, 26 meshes, 30,676 tris, 8 materials incl. `Chicken Wire Steel`, `KHR_texture_transform`) -> `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/glb/rural-chicken-coop-roundtrip.png`
      - `rural-farmhouse`: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/glb/rural-farmhouse.glb` (18967.7 KB, 48 meshes, 118,714 tris, 28 materials, `KHR_materials_clearcoat`, `KHR_materials_transmission`, `KHR_materials_ior`, `KHR_texture_transform`, `KHR_materials_sheen`) -> `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/glb/rural-farmhouse-roundtrip.png`
      - `farm-silo-concrete`: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/glb/farm-silo-concrete.glb` (5932.3 KB, 1 mesh, 10,004 tris, 6 materials, `KHR_texture_transform`) -> `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/glb/farm-silo-concrete-roundtrip.png`
      - `farm-water-trough`: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/glb/farm-water-trough.glb` (3900.0 KB, 1 mesh, 4,314 tris, 5 materials, `KHR_materials_clearcoat`, `KHR_materials_transmission`, `KHR_materials_ior`, `KHR_texture_transform`) -> `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/glb/farm-water-trough-roundtrip.png`
      - `farm-round-bale`: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/glb/farm-round-bale.glb` (3143.7 KB, 1 mesh, 5,063 tris, 3 materials, `KHR_texture_transform`) -> `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/glb/farm-round-bale-roundtrip.png`
    - Side-by-side contact sheets:
      - Buildings before/after: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/sheets/compare-buildings.png`
      - Modules before/after: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/sheets/compare-modules.png`
      - Structures before/after: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/sheets/compare-structures.png`
      - Direct vs GLB round-trip: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/sheets/compare-glb-roundtrip.png`
    - Individual before/after renders (all under `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/35/{before,after}/`):
      - `rural-farmhouse.png`, `rural-farmhouse-modules.png`
      - `rural-barn.png`, `rural-barn-modules.png`
      - `rural-machine-shed.png`, `rural-machine-shed-modules.png`
      - `rural-chicken-coop.png`, `rural-chicken-coop-modules.png`
      - `farm-silo-concrete.png`, `farm-silo-harvestore.png`
      - `farm-water-trough.png`, `farm-round-bale.png`
- 2026-12-06: Coordinator review: accepted. Big gains on the trough (hollow, corrugated, with water), the bale (twine,
  straw texture) and the silos (dome seam, chute, ladder cage); the farmhouse stairs are open and the barn cupola sits
  on the ridge. Nits (concrete silo reads as a wire cage; bale end rings too regular) and the agent's `toon_kit` items
  moved to ticket 51.
