# Blender models → runtime three.js/TS generators

Research for common 102 (packages ship their Blender assets). Question: which models built by `scripts/blender/*.py`
could be generated procedurally in TS at runtime, so the libraries don't need GLBs at all?

Short answer: almost all of them. The heaviest set, the 22 catalog buildings (~95 MB of geometry), needs no new port.
TS already has the solver and the roofs. Only the livestock (SDF sculpt, OpenVDB meshing, baked hide) is worth keeping
as GLBs. Textures are the real dependency, not geometry: a shared ~1.5–3 MB archetype atlas replaces 696/874 per-material
bakes.

## What the Blender side actually does

- **Geometry is plain bmesh, not modelling.** `toon_kit.Part` has `box`, `prism`, `ring`, `cyl`, `sphere`, `quad`,
  `sheet` and `text`. Openings are cut by `_build_slabs()`, which splits a wall slab into a grid of boxes around the
  registered holes, plus arch and round fill pieces. Nothing uses mesh booleans except one sidewalk boolean in
  `city_street.py` (Geometry Nodes). There's no subsurf, remesh or cloth (the "cloth" in `building_types.py` is a
  6-segment flag ribbon). Every `Part.obj()` gets a weight-limited **Bevel modifier** (12 mm, 3 segments, harden
  normals) and box-projected metric UVs.
- **Assembly is Geometry Nodes.** `gd_building.py` (gradient-descent occupancy plus Chebyshev straight-skeleton roofs),
  `roads.py` (curve sweep) and the crop rows. The GD solver and roofs **are already ported** to
  `packages/city/src/gd-building-solver.ts` and `gd-building-roof.ts`, and that port is seed-exact.
- **Text:** 6 signs use Blender font curves (`OPEN`, `DINER`, `BAKERY`, `FIRE DEPT`, `PUBLIC LIBRARY`, `SKYLINE`),
  all in `building_types.py`.
- **Livestock:** `rural.py` builds an SDF on a numpy grid, polygonises it with OpenVDB, decimates it, runs Smart UV
  Project and bakes the hide (albedo, AO, roughness and normal from the full-res SDF). Common 86 caches the result.
- **Materials:** every `mat()` goes through `bake.py`. That's a Poly Haven CC0 1k scan (gitignored `assets/cc0/`,
  40 MB) plus procedural detail (mortar, lap shadows, battens, shingles, standing seam, corrugation, control joints,
  crevice AO, weathering), baked to basecolor/ORM/normal per material key. There are only **~26 archetypes**
  (wood 55 uses, stucco 40, painted_metal 40, concrete 28, brushed_metal 28, metal 21, ashlar 13 …). Each colour
  variant is baked separately, which is why there are 696 webp files (catalog) and 874 (glb set), most of them 512².
  `rural.py` adds a few custom numpy bakes (straw fibres, silo staves, hide).

## Why the GLBs are so big

The size is geometry, not textures. `catalog/meshes` is 97 MB and `catalog/textures` only 12.8 MB. The catalog
exporter (`export_assets.py` → `realize_to_single_mesh`) **flattens every instance**: `city-library` is 274,679 tris
and 11.6 MB, but only 50,306 of those tris are unique. The untracked `glb/` set keeps the instancing (same building,
2.0 MB). No GLB uses meshopt, Draco or quantization, and none of the TS loaders set up a decoder.

## Per-family assessment

MB saved = GLB bytes plus the textures only that family uses, for the set it would otherwise ship. Catalog sizes are
from `catalog/meshes` and the texture attribution, the module and road sizes from the untracked `glb/manifest.json`,
and cfg/wfc from their directories.

| Family (count) | Blender technique | Baked-texture dependent | TS today | Effort | Recommendation | MB saved |
|---|---|---|---|---|---|---|
| Catalog buildings: city 10, suburban 8, rural 4 | GD Geometry Nodes + `Part` modules, flattened | yes (shared archetypes) | Solver and roofs ported. `GdBuilding` already assembles a type from module GLBs | **S** (no geometry port) | **Drop.** Assemble at runtime from the TS solver at the type's `representativeSeed`/`representativeSize` | **~104** (94.6 geom + ~9.3 tex) |
| Building modules: 192 (22 types × ~9 slots) | `Part` bmesh primitives, slab-hole grid, interiors, bevel modifier, 6 font signs | yes | none (loads GLBs) | **L** (port `Part` once, then ~4,600 py lines of type builders in 3 groups) | **Hybrid:** TS geometry + archetype atlas | 19.3 (not shipped yet; this avoids shipping it) |
| Rooftop clutter: 4 | `Part` primitives | yes | none | S | Port (pilot for `Part.ts`) | 0.22 + tex |
| WFC tiles: 70 | `wfc_tiles`/`wfc_profiles`: `Part`, bisect, read-only adapter over the module builders, bevel | yes | `synthetic-tileset.ts` (17 grey base tiles) | M once the modules are ported (it reuses them) | Hybrid | **10.6** (5.7 + 4.9 tex) |
| CFG volume tiles + `mb_*`: 95 | `cfg_kit` bmesh components, linked by a rule table, bevel | yes | `volume/synthetic-meshes.ts` (grey, all 55 configs, no subtypes or detail, wrong multiblock ids) | M–L | Hybrid. Reuse `Part.ts`, fix the ids (`mb_rooftop_water_tower`, `mb_corner_tower_cap`) | **14.1** (10.5 + 3.6 tex) |
| Farm structures: 2 silos, bale, trough | bmesh lathes and cylinders, custom numpy bakes (staves, straw) | yes, custom | `city/farm.ts` silos and `architecture.ts` cone roofs (coarse). `props` has a `hay-bale` rule | S–M | Port, straw and staves as `DataTexture` (`roof-materials.ts` pattern) | 2.4 (1.18 + 1.25 tex) |
| Props: picnic table, cart corral | bmesh boxes and tubes | light | `props/geometry.ts` primitive kit (`bevel-box`, cylinders) | S | Port into `props` | 1.0 |
| RVs: 4 | `suburbs.rv_models`, 989 lines of bmesh. Riveted Alclad bake | partly | `vehicles` loft body kit (`body.ts`), trailers in `trucks.ts` | M | Port into `vehicles`. Rivets as a normal pattern | 3.5 (3.29 + 0.22 tex) |
| Crops: corn stalk, wheat tuft | bmesh cards + alpha leaf bakes, GN crop rows | yes (alpha) | `grass/corn.ts` procedural corn | S | Drop corn (TS covers it). Wheat tuft: geometry trivial, ship its 2 alpha maps in the atlas | 0.2 |
| Livestock: 6 | SDF sculpt → OpenVDB → decimate → Smart UV → hide bake | **yes, unique per mesh** | none (fauna has birds and fish only) | L (SDF + surface nets is doable; decimation, unwrap and bake are not worth it) | **Keep GLB** (3–5k tris, ~100–155 KB each) | 0 (1.3 stays) |
| Road pieces: 3 | GD Road curve sweep | yes (asphalt etc.) | `city/road-mesh.ts`, `road-material.ts`, `props/roads.ts` | S (check curbs and the cul-de-sac bulb) | Drop | 0.5 (untracked) |
| TS-origin: cars 8, tractors 3, trees 6, street props 21 | built in TS, exported to Blender (`export_ts_assets.ts`) | baked copies | already the source | — | Don't ship (as 102 already says) | 46 (untracked) |

The tracked LFS sets add up to ~110 MB catalog + 14.1 cfg + 10.6 wfc. With everything except livestock ported,
**~133 MB comes out of the ship list**. What remains is ~1.3 MB of livestock plus a ~1.5–3 MB texture atlas. The
114 MB untracked `glb/` set never needs to be committed. It stays a dev and parity reference.

## Runtime cost

- **Triangles.** Unique module tris are ~410k for all 192 modules (~2.1k each). The Bevel modifier accounts for a lot
  of that. In TS, emit bevels only on boxes (a hand-built 1-segment chamfer or `RoundedBoxGeometry`-style corners).
  Prisms, rings and cylinders get no bevel, plus a normal-based edge highlight in the shader. From the air a 12 mm
  bevel can't be seen, so a 1-segment chamfer at LOD0 and none at LOD1+ is enough.
- **Generation time.** Modules are built once per type and then instanced (`GdBuilding` already uses one
  `InstancedMesh` per module/material). Estimated budget: a few ms per module, <50 ms per type, done in a worker like
  the volume WFC. Not measured. Measure it in the pilot.
- **Booleans in JS: not needed.** The slab-hole grid is a 2D rectangle split. Arch and round fills are small prisms.
  The single GN boolean (sidewalk platform) belongs to the road sweep, which TS builds without one.
- **Text.** Don't port font curves. Put the 6 signs in the atlas as alpha decals on a thin box, or emissive for neon.
- **Livestock** stays a GLB, so it needs no runtime cost work.

## Texture strategy without GLBs

1. **Archetype atlas (recommended).** Ship one neutral tile set per archetype (~26 × basecolor-detail/ORM/normal at
   512², webp or KTX2). At the current average of ~18 KB per 512² webp that's **~1.5 MB**, plus ~1 MB of custom tiles
   (straw, staves, sign decals, wheat alpha). One TSL material, a TS twin of `toon_kit.mat()`, takes per-material
   `rgb`/`rough`/`weathering`/`tile` uniforms and tints the neutral tile. That's what `bake.py` does offline today.
   Calibrated albedo (R4) carries over as data. It removes the per-colour-variant explosion (696 and 874 files).
2. **Pure TSL procedural (fallback/LOD).** Painted metal, stucco, concrete, standing seam, corrugation, lap siding and
   shingles are already pattern-shaped. `wave-function-collapse/src/grammar/roof-materials.ts` and
   `city/src/facade-material.ts` show the pattern with `DataTexture`/TSL. Brick, ashlar and wood lose scan realism
   close up, so use TSL for LOD1+ and when the atlas fails to load. It's also the zero-download fallback that 102
   asks for.

The CC0 scans have to be redistributed inside the atlas. They're CC0 (Poly Haven), so keep `cc0/manifest.json`
attribution with the atlas.

## Order of work

0. **Quick win, no port:** `blender-city.ts` mounts `GdBuilding` (TS solver plus module GLBs) instead of the flattened
   catalog buildings. Move `manifest.buildingTypes` (22 small entries) into TS data. That takes ~95 MB out of the
   catalog. Separately, `EXT_meshopt_compression` plus quantization on any GLB that remains is worth a try (not
   measured: no gltfpack/gltf-transform in the repo).
1. Archetype atlas + TS `mat()` (TSL), with the pure-TSL fallback. Everything after this depends on it.
2. `Part.ts` (box, prism, ring, cyl, sphere, quad, slab-hole grid, metric box UVs, chamfer) in `city`. Pilot it on the
   4 rooftop clutter items with the parity test below.
3. Module types, simplest first: suburban (mid-century, modern-farmhouse, ranch, craftsman, cape-cod, colonial,
   supermarket, rv-park-office), then rural (4), then city (10; library and town-hall last, they're the densest).
   Delete module GLBs from the ship list as each type passes parity.
4. WFC tiles (most reuse the module builders), then CFG kit + multiblocks (fix the fallback ids on the way).
5. Farm structures and props (S), then RVs (M).
6. Drop the road pieces and corn GLB once parity screenshots match.
7. Livestock: keep. Revisit only if a fauna mammal generator gets built for other reasons.

## Parity test

- **Geometry (vitest, automatic):** load each Blender module GLB in Node (`GLTFLoader.parse`) and build the TS module
  with the same type, slot and seed. Assert that the AABB matches within 5 mm, that per-material surface area is
  within 2%, that the hole rectangles match (sample rays through the openings), and that a sampled symmetric surface
  distance is < 1 cm. The tri count isn't compared, because the bevels differ on purpose. Runs whenever the
  untracked/LFS GLBs are present and skips otherwise, like the existing real-asset tests do.
- **Visual (screenshot harness in `~/.cache/threejs-worldgen-coord`):** a side-by-side page that loads the Blender GLB
  (left) and the TS module or building (right) under the same camera, sun and environment, in two passes: flat grey
  (shape) and full PBR (material). Use a top-down aerial view and a 45° oblique view, plus an image diff. Blender's own
  `render_assets.py`/`wfc_render.py` can stay the reference renders. Respect the NVIDIA headless-WebGPU limit (memory
  note): run the captures serially or on SwiftShader.

## Effect on common 102

The distribution decision shrinks to: livestock GLBs (~1.3 MB) and the texture atlas (~2.5–3 MB) in each package's
`assets/` (option 1 fits easily under any tarball budget). Catalog, module, cfg, wfc and road GLBs become build-time
references for parity tests and are not shipped. Suggest re-scoping 102 toward "ship the atlas + livestock, generate
the rest", with step 0 above as its first PR.
