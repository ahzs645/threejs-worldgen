# 33: City building modules: openings, proportions and per-type detail

**What to build:** Fix the geometry of the ten city types. Wall dressings (rustication, wainscots, bands) are cut around every registered opening. Doors and railings get real dimensions. Each type's per-type items are applied as geometry plus its materials from ticket 30; the stylised elements (giant cupcake, neon star, cartoon signage) become realistic equivalents.

**GLB constraint:** only changes that survive a glTF/GLB export of the asset: mesh geometry, normals, UVs, vertex colours and glTF PBR materials (base colour, metallic-roughness, normal, occlusion and emissive image textures; KHR transmission, IOR, clearcoat, sheen, specular, emissive_strength). Procedural shader nodes must be baked to image textures. No render, lighting, world, layout or camera changes. The source review is ticket 28 (common).

**Files:** `scripts/blender/building_types.py`

**Blocked by:** 30 (materials), 32 (roof-dependent items)

**Status:** resolved

## Acceptance

- [x] R9 (city): no dressing covers a window or door opening on any city type
- [x] R11 (city): doors at least 2.1 m, railings 1.0–1.1 m
- [x] R12 Brownstone
- [x] R13 Diner
- [x] R14 Bakery (no cupcake, realistic mansard and turret)
- [x] R15 Fire Station
- [x] R16 Library
- [x] R17 Office Tower
- [x] R18 Apartments (open balconies, real fire-escape lattice)
- [x] R19 Town Hall
- [x] R20 Cinema
- [x] R21 School (stair-tower gaps)
- [x] Re-rendered with `scripts/blender/render_assets.py --only <asset>`, and the before/after images are linked in Comments
- [x] A GLB export round trip (export, re-import into an empty scene) shows the same look

## Comments

- 2026-12-06: Split from ticket 28 (common) on request: one ticket per area, GLB-retainable changes only.
- 2026-12-06: Overhauled all ten city building types and shared architectural helpers in `scripts/blender/building_types.py` (GLB-safe mesh geometry + `toon_kit.mat()` baked PBR materials only):
  - **R9 (opening-aware dressings):** Added `dress_band()` clipping horizontal wall dressings (rustication courses, plinths, wainscots, accent stripes) cleanly around every registered rectangular, arched, and circular hole in `Part.holes`; eliminated duplicate `ground(p)` calls inside Library and Town Hall `entrance(p)`. Programmatic 2D polygon audit verified `checked=56 openings across 10 city types, blocking_dressings=0`.
  - **R11 (real-world scale):** Standardized exterior doors to `>= 2.1 m` across all ten city types (Brownstone entrance `2.17 m` & Juliet `2.17 m`, Diner `2.36 m`, Bakery entrance `2.16 m` & balcony `2.16 m`, Fire Station pedestrian `2.35 m` & apparatus bays `3.57 m` on `4.2 m` floor, Library `2.64 m`, Office Tower revolving door `2.31 m`, Apartments `2.16 m`, Town Hall `2.69 m`, Cinema `2.35 m`, School `2.22 m`) and all balcony/stoop/fire-escape railings to `1.05–1.06 m`.
  - **R12–R21 per type:**
    - **R12 Brownstone:** Lowered stoop to 3 steps + `2.17 m` arched wood/fanlight door, `1.05 m` wrought-iron stoop & Juliet railings, bracketed wall lantern (no floating orb), double-hung sash mullions in `bay_window()`, wrought-iron window guards (no cartoon flower balls), sandstone quoins/lintels, twin brick chimneys with terracotta flue pots & roof skylight hatch (no stick TV antenna).
    - **R13 Diner:** Brushed/fluted stainless-steel cladding (`standing_seam`), desaturated burgundy & teal enamel stripes cleanly cut around the doorway, recessed double glass doors with push bars, `"OPEN"` plaque inside sidelight window, open steel truss rooftop sign with painted channel letters + unlit glass neon (no cartoon star/bulbs), rooftop stainless exhaust hood & HVAC unit.
    - **R14 Bakery:** Removed giant rooftop cupcake (replaced with Parisian zinc skylight monitor + brick chimney stack with clay flues); fixed turret sideways-ear porthole bug with flush `-135°` radial corner windows and zinc-ribbed conical slate cap; warm ochre lime plaster, dark charcoal mansard slate with zinc-flashed dormers, heritage forest-green storefront with clear display glazing (no icosphere cakes), hanging wrought-iron shop blade, burgundy/cream framed canvas awning with iron brackets.
    - **R15 Fire Station:** Raised floor height to `4.2 m` (`build_modules` passes explicit metric `uv_scale`), split `garage` (`"1"`) and `ground` (`"2"`) engine bays at `3.53 × 3.57 m` deeply recessed `0.26 m` behind steel jambs with individual glazed apparatus-door lights & yellow safety bollards, high-contrast `"FIRE DEPT"` carved limestone entablature with flanking medallions clear of the door arch, dark standing-seam roof with overhanging eaves/gutters, wider louvered hose-drying tower with copper roof & draped cloth flag.
    - **R16 Library:** Cut 5 limestone rustication courses around all ground windows and double oak entrance doors; resolved portico-vs-Palladian-balcony collision via a flush flat classical portico terrace at `z = 0.995` directly beneath the `1.06 m` Palladian balustrade; added fluted classical columns with Attic torus bases, windowed dome drum + 16 3D standing-seam copper ribs + columned cupola lantern, and classical bronze bust on a moulded pedestal in wall niches.
    - **R17 Office Tower:** Added spandrel/slab-edge definition and aluminum transoms over T31 transmissive office interiors, slim flush dark-anodized mechanical penthouse louvers (`attic`), taller `2.31 m` glazed revolving door + cantilevered glass-and-steel lobby canopy with diagonal steel tension rods, and rooftop chiller/cooling-tower penthouse with fan shrouds & tapered tubular broadcast spire.
    - **R18 Apartments:** Fixed solid green balcony roof bug (open cantilevered balconies with `1.05 m` wrought-iron railings & open side returns); rebuilt `fire_escape()` with open slatted metal-grate landings, wall brackets, `1.05 m` picket railings, dual slender stringers, 8 open treads, sloped handrail, and retractable drop ladder; restricted `Apartments` to `roofs=("flat",)` with brick parapet/flashing; rebuilt rooftop cedar-stave water tower on braced steel dunnage frame with 5 rusty hoops/turnbuckles, frost-box riser, and access ladder; buff brick + framed corner-shop awning & dark-backed signage.
    - **R19 Town Hall:** Cut 4 marble rustication courses around all ground-floor arched windows and oak entrance portal; moved flags outward onto ground plinths flanking the steps with wavy draped cloth so `"CITY HALL"` is 100% unobstructed; upgraded clock tower with 4 bright-ivory dials, 12 radial hour ticks, tapered hands, louvered belfry, and ribbed weathered copper/zinc spire; dark bronze window mullions & fluted colonnade columns.
    - **R20 Cinema:** Replaced cartoon purple/gold with 1930s Art Deco buff/dark-burgundy terracotta, glazed teal accents, and patinated bronze; moved vertical `"BIJOU"` blade sign to cantilever from the front center facade (`feature`, `nz=(2, 2)`) above the marquee (no rooftop star); replaced candle ticket booth with centered octagonal glazed-and-bronze box office flanked by twin lobby doors; added backlit opal-glass marquee with letter tracks, `"NOW SHOWING"`, coffered soffit & diagonal tie-rods; recessed glass-fronted multi-tone poster cases; replaced giant side domino fins with shallow fluted Art Deco pilasters; added flat-roof projection/HVAC penthouse.
    - **R21 School:** Added full-width `slab(p, brick)` behind `stair_tower` (eliminating vertical wall gaps); removed parapet above `z = 1.01` so `gd_building` generates full overhanging eaves, fascia, and gutters on the dark standing-seam roof plus corner downspouts; replaced spindly canopy rods with brick piers + limestone bases/caps; replaced blank white entrance clock with detailed ivory dial, hour ticks & hands; draped cloth flag on bell cupola.
  - **Verification:**
    - `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --no-rural --check` -> `check: ok` (all 10 city types placed deterministically).
    - R9 opening audit: `checked=56 openings across 10 city types, blocking_dressings=0`.
    - GLB round trips (realized GN instances exported via `bpy.ops.export_scene.gltf`, re-imported into empty scene via `bpy.ops.import_scene.gltf`, rendered identically):
      - `Library`: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/glb/city-library.glb` (`15.28 MB`, `277,592 -> 277,592` tris, `25 -> 25` materials, `98` objects) -> `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/glb/city-library-glb-roundtrip.png`
      - `Apartments`: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/glb/city-apartments.glb` (`24.71 MB`, `610,286 -> 610,286` tris, `41 -> 41` materials, `239` objects) -> `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/glb/city-apartments-glb-roundtrip.png`
      - `Cinema`: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/glb/city-cinema.glb` (`24.04 MB`, `146,978 -> 146,978` tris, `35 -> 35` materials, `102` objects) -> `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/glb/city-cinema-glb-roundtrip.png`
      - `Fire Station`: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/glb/city-fire-station.glb` (`13.53 MB`, `121,572 -> 121,572` tris, `25 -> 25` materials, `54` objects) -> `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/glb/city-fire-station-glb-roundtrip.png`
      - Full GLB comparison sheet: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/glb-roundtrip-compare.png`
      - Full JSON manifest of materials & tri counts: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/glb/roundtrip_summary.json`
  - **Before/after side-by-side contact sheets & renders (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/`):**
    - Buildings 1–5 (Brownstone, Diner, Bakery, Fire Station, Library): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/compare-buildings-1-5.png`
    - Buildings 6–10 (Office Tower, Apartments, Town Hall, Cinema, School): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/compare-buildings-6-10.png`
    - Modules 1–5: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/compare-modules-1-5.png`
    - Modules 6–10: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/compare-modules-6-10.png`
    - Individual before renders (`20` PNGs): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/before/city-{brownstone,diner,bakery,fire-station,library,office-tower,apartments,town-hall,cinema,school}{,-modules}.png`
    - Individual after renders (`20` PNGs): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/33/after/city-{brownstone,diner,bakery,fire-station,library,office-tower,apartments,town-hall,cinema,school}{,-modules}.png`
- 2026-12-06: Coordinator review: accepted. The cupcake, star, toy flower boxes and solid balconies are gone; the fire
  escape is a real lattice and the clock tower and spire read well. Nits (cinema merlons, black Town Hall glass,
  Apartments triangle count, Fire Station `CELL_SIZES`) moved to ticket 49.
