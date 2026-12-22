# 27: Blender toy-town street: gradient-descent buildings, ten types, street nodes

**What to build:** A cartoon city street in Blender 5.3 where every building comes from one Geometry Nodes group. A
3D grid of cells runs projected gradient descent (massing target with setbacks and seeded height noise, smoothness,
support, binarisation). The ground floor is pinned solid and floating cells are removed. The grid is scaffolding
only: it decides which designed module goes where (front ground bays, entrance, walls, convex corners, cornices, roof
caps, one landmark, rooftop clutter), so buildings read as buildings, not voxels. Ten building types have their own
modules, motifs and roles. A second node group builds the road, the raised sidewalks with curbs (mesh boolean),
centre and lane dashes, zebra crosswalks, trees, lamps, hydrants and parked cars, with traffic lights at one crossing
and stop signs at the other. Everything shares one art style (`toon_kit.py`).

Files: `scripts/blender/toon_kit.py` (materials and primitives), `building_types.py` (ten types),
`gd_building.py` (building nodes), `city_street.py` (street nodes, props, lot packing, scene, checks).

**Blocked by:** None (can start immediately).

**Status:** ready-for-human (review the renders)

## Acceptance

- [x] Ten building types with their own module meshes, motifs and roles: Brownstone, Diner, Bakery, Fire Station, Library, Office Tower, Apartments, Town Hall, Cinema, School
- [x] Buildings vary in width, depth, height and massing (setbacks, height noise); the grid never shows as cubes
- [x] Street geometry nodes: road, sidewalks with curbs, markings, crosswalks, stop signs, traffic lights, trees, hydrants, parked cars (plus lamps)
- [x] One shared art style (materials, bevels, palette) across buildings, cars and props
- [x] Seeded and deterministic; every type appears at least once (`--check`)
- [x] Each building has exactly one entrance and one landmark (`--check`)
- [x] No floating cells: ground floor pinned, unsupported cells removed by the grounding pass (fixes the earlier brutalist bug)
- [x] Trees, cars, traffic lights, stop signs, hydrants and street lamps come from the TS packages (threejs-trees, threejs-vehicles, threejs-props) via `export_ts_assets.ts` and `ts_assets.py`
- [x] Buildings are not plain prisms: L, U, T and courtyard footprints, lower side wings, setbacks, generated gable and hip roofs
- [x] Geometry differs per type and per building: real window openings with reveals, alternating bays (oriels, bow windows, fire escapes, niches, fins), centre features, attic floors, roof-corner ornaments, turrets
- [ ] Human review of the renders against the Pixar-style target
- [ ] Bring the TS trees and cars into the toy art style (they are realistic low-poly next to the cartoon buildings)

## Comments

- 2026-12-06: First version was a brutalist block (boxes, planters, pillars, stairs). Translate Instances works in the
  instance's local space by default, so a Z offset of H moved planters up by H² rather than H; fixed.
- 2026-12-06: Rendered six seeds; single cells floated with nothing touching them. Superseded by the redesign below.
- 2026-12-06: Redesign on request: the result looked like Minecraft. The grid is now only for stitching modules
  together. Ten building types, a street node group and a shared toy style replace the brutalist modules. Bugs fixed
  along the way:
  (1) Blender's brick texture is 2D in XY, and facades lie in XZ, so every wall sat on one mortar line and rendered as
  solid mortar. Walls now map from (x + y, z).
  (2) The default clear coat made the asphalt look wet under ray tracing; coat is now opt-in (cars, glass, gold).
  (3) Random Value's sockets are dynamic per data type in 5.3 and have to be addressed by name.
  Seed 3 gives 15 buildings, 30 trees, 26 cars, 16 lamps, 8 hydrants, 4 traffic lights and 4 stop signs.
- 2026-12-06: Feedback: use the TS trees and cars (and keep traffic lights and stop signs); buildings were giant
  rectangular prisms with re-textured identical geometry. Done:
  (1) TS assets are exported to `scripts/blender/assets/ts_assets.json` (gitignored, regenerated on demand) and
  imported with vertex colours. The TS stop sign has no lettering, so the importer adds the rim and STOP text. The TS
  cobra lamps (8.9 m) are scaled to 0.68 on the street.
  (2) Wall slabs are now built last with every window and door cut through them, so glass sits in a 0.07-cell reveal.
  (3) The descent target takes footprint templates and a wing drop. Roofs are generated in nodes: each solid cell's
  distance to the footprint edge along each axis comes from a repeat zone, and a fan per roof cell plus gable-end
  walls is lifted onto it (hip = min over 4 axes, gable = front/back only, capped for mansards).
  (4) Each type has 11 slots (wall alt, feature, attic, roof corner added) and per-type footprint and roof choices,
  picked from the building seed.
  Landmark bug found: U and courtyard footprints removed the centre cell, so the landmark vanished; it now falls back
  to the front centre column.
- **2026-12-08** — `scripts/blender/assets/` (635 MB: `ts_assets.json`, `baked/`, `cc0/`, `wfc/`) is now committed through
  Git LFS (`.gitattributes`) instead of gitignored, as asked by the user. These files were generated on 2026-12-06 by
  the generators as of `4760ae6`; `export_ts_assets.ts`, `bake.py` and `wfc_tiles.py` have changed a lot since, so
  regenerate them and commit the result before relying on the committed copies.
- **2026-12-08** — Every `.blend` this work produced on this Mac (`/tmp/gd.blend`, `/tmp/street.blend`,
  `/tmp/street-ts.blend`, `/tmp/world.blend`) and the `/tmp` renders were lost when the machine rebooted, because the
  scripts' `--save` / `--render` examples point at `/tmp`. They are deterministic from the seed, so they can be rebuilt;
  keep future saves somewhere durable, such as a `scripts/blender/out/` folder tracked through LFS.
- **2026-12-08** — Can the lost scenes be rebuilt? `street.blend` and `world.blend`: yes (`city_street.py` / `world.py`
  `--seed 3 --save <path>`; seeded `random.Random`, no unseeded randomness), though the current scripts give the newer
  look, and the street now always uses the TypeScript trees/cars/props, so today's street is the old `street-ts.blend`
  (same command plus `--shots street,crossing`). `gd.blend`: not with current code. `gd_building.py`'s own
  `--save/--render/--check` entry point existed only in T3 checkpoint `7e43f41` (2026-12-06 01:44) and was removed before
  the first commit. Restore a small `__main__` (one building, seeded) so a single building can be saved and rendered.
- **2026-12-08** — Restored: `gd_building.py` runs standalone again, building one seeded building of any city type:
  `blender -b --factory-startup --python scripts/blender/gd_building.py -- --type "Office Tower" --seed 7 --check --render <png> --save <blend>`.
  It reuses the city street's materials, clutter, lighting and checks. `--check` passed for Office Tower seed 7 (T
  footprint, 12 floors) and Brownstone seed 3 (L footprint); renders reviewed.
