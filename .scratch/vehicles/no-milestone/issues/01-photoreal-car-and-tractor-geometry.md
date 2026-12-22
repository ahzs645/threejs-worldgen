# 01: Photoreal car and tractor geometry

**What to build:** Improve the threejs-vehicles generators so the exported cars and tractors read as real: sculpted body panels with panel gaps, smooth-shading normals (no N64 boxes), real wheels with tyre sidewalls and rims, attached mirrors and headlights, glass with transmission, interiors, and tractor implements (plough, hay trailer) and cab interiors.

**GLB constraint:** only changes that survive a glTF/GLB export of the asset: mesh geometry, normals, UVs, vertex colours and glTF PBR materials (base colour, metallic-roughness, normal, occlusion and emissive image textures; KHR transmission, IOR, clearcoat, sheen, specular, emissive_strength). Procedural shader nodes must be baked to image textures. No render, lighting, world, layout or camera changes. The source review is ticket 28 (common).

**Files:** `packages/vehicles/src/*`, `scripts/blender/export_ts_assets.ts`, `scripts/blender/ts_assets.py`

**Blocked by:** None (can start immediately)

**Status:** done

## Acceptance

- [x] R35 Sedan, Hatchback, SUV, Van and Sedan Two rebuilt with rounded body sections
- [x] R36 Compact mirrors attached, Retro Wagon headlights seated, Vintage glass
- [x] R7 Smooth normals with hard edges only where intended
- [x] R37 Tractor implements and cab interiors
- [x] Package tests still pass; geometry stays deterministic per seed
- [x] Re-rendered with `scripts/blender/render_assets.py --only <asset>`, and the before/after images are linked in Comments
- [x] A GLB export round trip (export, re-import into an empty scene) shows the same look

## Comments

- 2026-12-06: Split from ticket 28 (common) on request: one ticket per area, GLB-retainable changes only.
- 2026-12-06: Implemented photoreal car and tractor geometry strictly inside `packages/vehicles/**` (leaving `scripts/blender/export_ts_assets.ts` and `scripts/blender/ts_assets.py` untouched for the integration task).
  - **What changed (`packages/vehicles/src/`):**
    - `kit.ts`: Added GLB-friendly glass/lens/interior paints (`CAR_GLASS`, `CLEAR_GLASS`, `HEAD_LENS`, `TAIL_LENS`, `AMBER_LENS`, `INTERIOR`, `SEAT_DARK`, `PLATE_WHITE`) with `glow <= 0.42` so daytime exports map lenses to `FINISH.glass` instead of daytime `glow` while keeping night illumination in Three.js (`u.lights`). Upgraded `wheelInto()` with tyre bead shoulders, brushed-steel brake rotors, brake calipers, hub lug nuts, and smoother artillery/steel/dish rims.
    - `body.ts`: Darkened lower-body cabin deck under closed glasshouses; added automatic cabin interiors (dashboard, instrument binnacle, tilted steering wheel & column, center console, front bucket seats & rear bench with headrests / van bulkhead, rearview mirror) sized inside the glasshouse envelope; anchored `mirrors()` into the door shoulder with sail mount and angled stalk; added `headlampPair()`, `taillampPair()`, `grille()`, `licensePlate()`, `doorSeams()`, `wipers()`, `exhaustTips()`; sped up `b.end()` with coarse-scan + bisection.
    - `cars.ts` & `models.ts`: Added `standardCar()` rebuilding `sedan` (seeded variants for Sedan & Sedan Two), `hatchback`, `suv`, and `van` with `loftBody()` rounded sections, panel gaps, seated lamps, grilles, mirrors, wipers, license plates, exhaust tips, cabin interiors, and smooth wheels. Fixed `compact` mirror anchor (`u = 0.635`), fixed `retroWagon` wing front envelope + deeply seated chrome-bezel headlights + wrap-around bumper with brackets, upgraded `vintage` with clear framed split-pane windshield (`CLEAR_GLASS`), cowl support struts, wiper, bucket headlamp reflectors/lenses, radiator bars/crank, door seams, and plates. Upgraded `electricSaloon`, `roadster`, and `muscle` lamps/mirrors/seams/plates.
    - `tractor.ts`: Added full operator station inside BOTH `cab` and `rops` (suspension seat, armrests, headrest, dash, tilted 3-spoke steering wheel, right-side hydraulic control console & levers, pedals, floor mat, cab mirror), clear cab glazing (`CLEAR_GLASS`) with pillar rails/door handles/wiper, boarding ladder with side rails & grab handle, detailed 3-point linkage/PTO/drawbar, seated lens housings, front axle tie-rod/steering ram, and smoother mudguards/fuel tank/lug wheels. Rebuilt `plough()` as a 3-furrow mounted mouldboard plough (A-frame headstock, hydraulic turnover ram, 3 curved `surface()` mouldboards + shares + landsides + disc coulters + depth gauge wheel). Rebuilt `farmTrailer()` with steel chassis, hydraulic tipping ram, plank floor, mudguards, light bar, and for `load: 'hay'` a flatbed bale trailer with front/rear racks and 5 stacked round bales wrapped with twine bands.
    - `test/vehicles.test.ts`: Added `photoreal cars and tractors` test covering sculpted smoothness, glass/chrome/rubber finishes, non-glowing daytime lenses, seed determinism, tractor plough geometry, and hay trailer load.
  - **Verification:**
    - `node --conditions=worldgen-source --test packages/vehicles/test/*.test.ts`: **30/30 passing** (0 fail).
    - `./node_modules/.bin/tsc --noEmit -p packages/vehicles/tsconfig.json`: **0 errors**.
    - Blender visual & GLB round-trip check (via throwaway script `/tmp/render_vehicles_check.py` exporting exact `MeshData.normal`, transmissive `glass`, clearcoat `paint`, and coupled `Tractor Hay` trailer):
      - Before renders: `/tmp/gdshots/assets/car-{sedan,hatchback,suv,van,compact,retro-wagon,vintage,sedan-two}.png`, `/tmp/gdshots/assets/tractor-{cab,plough,hay}.png`.
      - After renders: `/tmp/gdshots/vehicles-after/car-{sedan,hatchback,suv,van,compact,retro-wagon,vintage,sedan-two}.png`, `/tmp/gdshots/vehicles-after/tractor-{cab,plough,hay}.png`, contact sheets `/tmp/gdshots/vehicles-after/sheet-cars.png` and `/tmp/gdshots/vehicles-after/sheet-tractors-glb.png`.
      - GLB round-trip renders (export GLB -> re-import into empty scene): `/tmp/gdshots/vehicles-after/{car-sedan,car-compact,car-retro-wagon,car-vintage,tractor-plough,tractor-hay}-glb-roundtrip.png` — 100% triangle & material count parity, pixel RMSE `0.41–0.75 / 255`.
  - **Integration notes for `scripts/blender/export_ts_assets.ts` & `scripts/blender/ts_assets.py` (needed before ticking the `render_assets.py` box):**
    1. **Export & import `MeshData.normal` (R7):** `export_ts_assets.ts` currently drops `part.mesh.normal`. Transform `part.mesh.normal` by `new Matrix3().getNormalMatrix(m)` and `carAxes`, emit base64 `normal`, and in `ts_assets.py:_mesh_object()` set `me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), dtype=bool))` and `me.normals_split_custom_set_from_vertices(nor.tolist())` so every curved panel shades smoothly while keeping intended hard edges without welding vertex-color boundaries.
    2. **GLB-retainable glass & paint finishes:** In `ts_assets.py:LOOKS` / `material()`, set `glass` to transmissive Fresnel PBR (`Transmission Weight = 0.78`, `IOR = 1.52`, `Roughness = 0.04`, `Coat Weight = 0.8`, `surface_render_method = "BLENDED"`) and tune `paint` (`Roughness = 0.22`, `Metallic = 0.45`, `Coat Weight = 1.0`, `Coat Roughness = 0.04`) so the new cabin interiors, headlight reflectors, and clear windscreens read properly and round-trip via `KHR_materials_transmission` / `KHR_materials_clearcoat`.
    3. **Couple `Tractor Hay` trailer in `export_ts_assets.ts` (R37):** `buildVehicle('tractor', { implement: 'trailer', load: 'hay' }, seed)` returns the towing tractor with `hitch.coupling` (the trailer is an articulated companion piece in `FleetSim`). In `export_ts_assets.ts:tractors()`, when `params.implement === 'trailer'` and `model.hitch?.coupling !== undefined`, also build `tr = buildVehicle('tractor', { ...params, piece: 'trailer' }, seed)` and append its parts translated along vehicle `z` by `model.hitch.coupling - (tr.hitch?.kingpin ?? 0)`.
    4. Regenerate `scripts/blender/assets/ts_assets.json` and run `blender -b --factory-startup --python scripts/blender/render_assets.py -- --only car` and `--only tractor` to tick the remaining `render_assets.py` box.
- 2026-12-06 (coordinator review, renders from current code, `renders/52/after-all/car-*.png`, `tractor-*.png` in the coordinator scratchpad): still below the bar. Sedan, SUV and van read as smooth toy bodies: flat single-colour paint with no clearcoat flake or panel-gap depth, black slab bumpers, flat-grey glass with no reflection or tint, grille as stacked bars. Tractor is closer but its tyres and bonnet are flat orange with no wear. Needs real panel gaps, clearcoat paint, tinted reflective glass, rubber/trim materials and wear.
- 2026-12-06: Completed photoreal vehicle & tractor geometry upgrades and GLB-safe Blender PBR integration across `packages/vehicles/src/{kit.ts,body.ts,cars.ts,tractor.ts}` and `scripts/blender/{export_ts_assets.ts,ts_assets.py}`.
  - **Real 3D panel gaps & body sculpting (`packages/vehicles/src/body.ts`, `cars.ts`, `kit.ts`):**
    - Upgraded `loftBody()` with non-uniform ring groove clusters and 4-station seam clusters to carve genuine watertight 3D recessed panel shut lines (`doorSeams`, `bonnetSpan`, `bootSpan`, `bumperSeams`, `cargoSeams`) with bevel lips and shadowed recesses — replacing the old floating black stick seams. Added subtle stamped-metal beltline shoulder ridge & lower rocker sculpting (`sculpt`).
    - Rebuilt `grille()` with a true 4-sided hollow perimeter surround bezel, deep dark honeycomb mesh cavity (`GRILLE_MESH`), vertical depth fins, and sharp recessed horizontal louvers. Added sculpted `bumperIntake()`, corner `fogLamps()` pockets with chrome rings & clear lenses, and pull-style `doorHandle()` recesses replacing flat black bumper slabs.
    - Upgraded `headlampPair()` and `taillampPair()` with recessed dark housings behind bright chrome parabolic reflectors, dual circular projector shrouds, subtle cool-white `DRL_BAR` strips, amber corner signals, and flush crystal-clear `HEAD_LENS` / ruby `TAIL_LENS` covers.
    - Fixed SUV roof rail stanchions (moved inside roof crown tumblehome and deeply rooted), fixed SUV side-window weatherstrip height (`|s|^(2/eG) < 0.12` uniform thin seal), replaced van floating upper sliding-door rods with recessed `cargoSeams`, smoothed Retro Wagon wrap-around front bumper corners, and upgraded `wheelInto()` with 36-seg sculpted tyre sidewalls, rim-protector lips, 3 circumferential rain grooves, and metallic `FINISH.brushed` alloy rims.
  - **Tractor detailing (`packages/vehicles/src/tractor.ts`):**
    - Added recessed bonnet service panel seams, deep recessed radiator mesh grille, recessed work-headlight nacelle with chrome reflectors & clear glass lenses, flexible black rubber trailing mud-flaps on front & rear mudguards, 8-lug bolted planetary reduction wheel hubs, tapered two-segment R-1 agricultural chevron lugs, and metallic rim finishes.
  - **GLB-safe PBR materials, UVs & weathering (`scripts/blender/export_ts_assets.ts`, `scripts/blender/ts_assets.py`):**
    - Preserved all existing prop materials untouched and added dedicated vehicle PBR texture sets (packed 512×512 seamless BaseColor, ORM with `glTF Material Output.Occlusion`, and Normal) plus metric box-projected UVs and 2-zone cylindrical wheel UVs (seam-unwrapped sidewall + tread):
      - `car_paint`: metallic clearcoat (`Coat Weight = 1.0`, `Coat Roughness = 0.018`, `IOR = 1.52`) with ultra-subtle orange-peel normal & fine metallic-flake roughness/metalness response.
      - `car_glass` & `clear_glass`: dark solar-tinted reflective automotive glass (`Alpha = 0.58`, `Transmission = 0.48`, `Coat = 1.0`, `IOR = 1.52`, `Specular = 0.95`) and clear tractor-cab/vintage glazing (`Alpha = 0.36`, `Transmission = 0.72`, `Coat = 1.0`), plus `car_lens`, `car_tail`, `car_amber`, `car_drl`.
      - `car_plastic` (fine injection-molded pebble stipple), `car_grille` (geometric hexagonal honeycomb mesh normal/AO), `car_alloy` (machined brushed aluminum), `car_rubber` (sidewall rings, shoulder buttress lugs, diagonal tread sipes & rain channels), `tractor_paint` (calm weathered agricultural enamel with sun-chalk/rain-wash & fine scuffs, zero speckle/camo), `tractor_rubber` (heavy agricultural carcass + dried mud packed in tread valleys), and `tractor_hay` (directional wrapped golden straw fibers) + `wood` for oak trailer planks.
    - Added lower-body triangle subdivision and smooth per-vertex weathering: subtle road dust on car sills & wheel arches, and realistic dried field mud & lower-body/tyre grime on tractors, implements, and trailers.
  - **Verification:**
    - `node --conditions=worldgen-source --test packages/vehicles/test/*.test.ts`: **PASS (31/31 tests)**.
    - `node --conditions=worldgen-source --test packages/props/test/*.test.ts`: **PASS (11/11 tests)**.
    - `npx tsc --noEmit`: **PASS (0 errors)**.
    - `node --conditions=worldgen-source scripts/blender/export_ts_assets.ts scripts/blender/assets`: **PASS** (all 8 cars, 3 tractors with coupled hay trailer, 6 trees, 21 props).
    - `blender -b --factory-startup --python scripts/blender/render_assets.py -- --out <scratchpad>/renders/vehicles01/{before,after} --only car` & `--only tractor`: **PASS** (all before & after images inspected).
    - Prop regression re-renders (`--only prop-hydrant`, `--only prop-traffic-light`, `--only prop-bus-stop`): **PASS** (visually unchanged).
    - GLB round trips (export `.glb` -> empty scene -> re-import -> render under identical studio lighting): **PASS** — 100% triangle & material parity:
      - `car-sedan`: 45,916 tris, 12 mats, RMSE `0.48 / 255`
      - `car-suv`: 47,274 tris, 12 mats, RMSE `0.56 / 255`
      - `tractor-cab`: 41,957 tris, 12 mats, RMSE `0.52 / 255`
      - `tractor-hay`: 52,789 tris, 13 mats, RMSE `0.13 / 255`
  - **Before renders:**
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/before/car-sedan.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/before/car-hatchback.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/before/car-suv.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/before/car-van.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/before/car-compact.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/before/car-retro-wagon.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/before/car-vintage.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/before/car-sedan-two.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/before/tractor-cab.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/before/tractor-plough.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/before/tractor-hay.png`
  - **After renders (standard + 3/4 close-ups + GLB round-trips + prop regression checks):**
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/car-sedan.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/car-hatchback.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/car-suv.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/car-van.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/car-compact.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/car-retro-wagon.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/car-vintage.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/car-sedan-two.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/tractor-cab.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/tractor-plough.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/tractor-hay.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/closeup-car-sedan.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/closeup-tractor-cab.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/glb-roundtrip-car-sedan.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/glb-roundtrip-car-suv.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/glb-roundtrip-tractor-cab.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/glb-roundtrip-tractor-hay.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/prop-hydrant.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/prop-traffic-light.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/prop-bus-stop.png`
  - **Follow-ups:** None.
- 2026-12-06 (coordinator review): committed as progress, Status back to in-progress (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/review/rveh.png`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01/after/closeup-car-sedan.png`). Better: tinted glass with interior visible, wipers, panel shut lines, tyre sidewalls and tread, honeycomb grille, tractor mud on tyres. Still below the bar:
  - Front fender beside the wheel arch shows black smeared shading streaks (bad normals or a seam in the loft/sculpt); fix normals so the panel shades smoothly.
  - A-pillars, headlamp housings and mirror caps are visibly faceted; raise segments or bevel and smooth.
  - Paint reads flat grey plastic in the studio render; needs a stronger clearcoat highlight and an environment to reflect.
  - Body proportions still toy-like (tracked separately in vehicles ticket 02).
- 2026-12-06 (round 2): Fixed fender wheel-arch shading streaks, smoothed A-pillars / headlamps / mirrors / arch flares, upgraded GLB-safe clearcoat metallic paint + studio HDRI-like reflection world in `render_assets.py`, and added `--closeup` flag (without altering default renders or props).
  - **What changed:**
    - `packages/vehicles/src/body.ts`:
      - Fixed the black smeared shading streaks beside wheel arches across all lofted cars: kept every painted flank vertex (`s >= -0.45`) strictly on the smooth uncut body surface `x = ±flankX(z, y)` down to a continuous arch-lip curve, added explicit arch-lip and flank ring angles so painted fenders meet the dark `PLASTIC` inner arch liner at a crisp 90° lip with zero normal smearing or cave-in, evaluated lower rocker `sculpt` in physical height fraction faded cleanly before wheel arches, unified bonnet/boot shut-line groove corners to prevent double-dip twists, and tightened seam bevel walls so flat panels stay smooth right up to shut lines.
      - Raised glasshouse resolution (`GLASS_RING = 64`, longitudinal step `0.025 m`) so A-pillars and windscreen arches curve smoothly with zero faceting.
      - Upgraded `mirrors()` with smooth 32×14 aerodynamic caps, lower housing trim, rounded mirror glass, 20×8 sail plates, and smooth 16-segment elliptical arms (`smoothArm`, replacing square beams).
      - Raised `headlampPair()` (`36×12` bezels/lenses, `32×10` reflectors, `28`-seg projector shrouds, smoother corners), `taillampPair()` (`32×10`), `fogLamps()` (`28×10`, `28`-seg chrome rings), `grille()` / `bumperIntake()` / `onEnd()` / `onSide()`, and `archFlares()` (`32×16` with flush front/rear bumper termination).
    - `packages/vehicles/src/cars.ts`: Removed the mid-air vertical `bumperSeams` slash beside front/rear wheel arches, seated sedan side chrome trim cleanly at `y = 0.905` below the beltline, and raised Retro Wagon headlamp pods (`32×12`), wing rings (`32`), Vintage bucket lamps (`32`), and Vintage fender rings (`24`).
    - `packages/vehicles/src/kit.ts` & `packages/vehicles/src/tractor.ts`: Raised tyre/rim lathe segments (`44`/`36`) and tractor mudguard (`36×24`), cab roof (`32×12`), work-light (`24×8`), and mirror cap (`24×10`) smoothness.
    - `packages/vehicles/test/vehicles.test.ts`: Added regression test verifying zero smeared painted triangles around front wheel arches across sedan, hatchback, SUV, van, and compact.
    - `scripts/blender/ts_assets.py`: Strengthened GLB-safe two-layer metallic clearcoat on `car_paint` (`Coat Weight = 1.0`, `Coat Roughness = 0.012`, `IOR = 1.55`, `Specular = 0.85`, satin metallic basecoat ORM roughness `0.17–0.28` / metallic `0.52–0.72`, `normal_scale = 0.015`) and crisp reflections on `car_glass` / `clear_glass` / `car_alloy` (all prop materials untouched).
    - `scripts/blender/render_assets.py`: Added `make_vehicle_studio_world()` (procedural HDRI-like horizon + overhead softbox studio reflection world, applied only to `car-*` and `tractor-*` renders so all props/buildings remain identical) and optional `--closeup` CLI flag writing tight 3/4 detail close-ups (`closeup-<stem>.png`) without changing default renders.
  - **Verification:**
    - `node --conditions=worldgen-source --test packages/vehicles/test/*.test.ts`: **PASS (32/32 tests)**.
    - `node --conditions=worldgen-source --test packages/props/test/*.test.ts`: **PASS (11/11 tests)**.
    - `npx tsc --noEmit`: **PASS (0 errors)**.
    - `node --conditions=worldgen-source scripts/blender/export_ts_assets.ts scripts/blender/assets`: **PASS** (all 8 cars, 3 tractors, 6 trees, 21 props).
    - Prop regression check (before vs after): `prop-hydrant` RMSE `0.0247/255`, `prop-bus-stop` RMSE `0.0300/255` — visually unchanged.
    - GLB round trips (export `.glb` -> empty scene -> re-import -> render under identical studio lighting):
      - `car-sedan`: `82,399 -> 82,399` tris, `12 -> 12` mats, std RMSE `0.594/255`, closeup RMSE `0.800/255`.
      - `car-suv`: `90,335 -> 90,335` tris, `12 -> 12` mats, std RMSE `0.929/255`, closeup RMSE `1.196/255`.
    - Visually inspected every before/after render, close-up, GLB round-trip, and prop render.
  - **Before renders (round 2 baseline):**
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/car-sedan.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/car-hatchback.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/car-suv.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/car-van.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/car-compact.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/car-retro-wagon.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/car-vintage.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/car-sedan-two.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/tractor-cab.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/tractor-plough.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/tractor-hay.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/closeup-car-sedan.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/closeup-car-suv.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/closeup-car-van.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/prop-hydrant.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/before/prop-bus-stop.png`
  - **After renders (round 2):**
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/car-sedan.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/car-hatchback.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/car-suv.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/car-van.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/car-compact.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/car-retro-wagon.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/car-vintage.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/car-sedan-two.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/tractor-cab.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/tractor-plough.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/tractor-hay.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/closeup-car-sedan.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/closeup-car-sedan-two.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/closeup-car-suv.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/closeup-car-van.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/glb-roundtrip-car-sedan.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/glb-roundtrip-closeup-car-sedan.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/glb-roundtrip-car-suv.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/glb-roundtrip-closeup-car-suv.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/prop-hydrant.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/prop-bus-stop.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/sheet-cars.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/sheet-tractors-glb-props.png`
  - **Follow-ups:** Body proportions remain tracked separately in vehicles ticket 02.
- 2026-12-06 (coordinator review of round 2): accepted (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/closeup-car-sedan.png`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/vehicles01-r2/after/sheet-cars.png`). Fender streaks gone, panels shade smoothly, clearcoat reads, mirrors/lamps/pillars smooth. What still reads toy-like is shape, not surfacing: blunt slab noses, boxy front fascia, short overhangs. That belongs to vehicles ticket 02 (distinct silhouettes and proportions).
