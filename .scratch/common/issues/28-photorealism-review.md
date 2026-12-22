# 28: Photorealism review — procedural Blender world and isolated assets

**What to build:** Upgrade the procedural Blender world (`scripts/blender/`) from its current toy/cartoon style to an MSFS-2020 / aerial-and-ground photography photorealism bar: physically based lighting and sky, real-world materials with micro-roughness/normal relief and weathering (no camo noise, no sparkle/aliasing, no jaggies), geometrically sound pitched roofs and cut openings, realistic vehicles/RVs/livestock/crops/props, believable terrain and horizon composition, and corrected real-world proportions.

Audit source: 97 isolated asset, module-sheet, road, and world-overview renders generated at `1280x960` in Blender 5.3 EEVEE via `scripts/blender/render_assets.py` into `/tmp/gdshots/assets/`.

**Blocked by:** None (can start immediately).

**Status:** split into child tickets (this file stays as the review record)

---

## Global recommendations

### Renderer and settings

- **R1 (P0) — Add a Cycles final-render path and harden EEVEE raytracing/anti-aliasing (`city_street.py`, `world.py`).**
  - *Observed:* In EEVEE (`city_street.setup_scene()`), thin geometry (railings, window mullions, corn rows in `world-farm-aerial.png`, alpha-clipped tree leaves) exhibits faint aliasing/moiré shimmer, indirect bounce light is weak in overhangs/porches, and glass lacks true multi-bounce reflections.
  - *Change:* Add a `--engine {eevee,cycles}` flag (default `cycles` for hero stills, `eevee` for fast previews). For Cycles: GPU (`METAL` on macOS) with OpenImageDenoise (`use_denoising = True`, `denoising_input_passes = 'RGB_ALBEDO_NORMAL'`), `max_bounces = 8`, `diffuse_bounces = 4`, `glossy_bounces = 4`, `transmission_bounces = 6`, `transparent_max_bounces = 12` (for dense leaf cards), `sample_clamp_indirect = 8.0`, `adaptive_threshold = 0.015`, 128–256 samples. For EEVEE: set `taa_render_samples = 128`, `raytracing_options.resolution_scale = '1'` (full-res traces), enable `use_shadow_jitter_viewport`/`shadow_resolution_scale = 1.0`, clamp indirect glossy spikes, and ensure `pixel_filter_type = 'BLACKMAN_HARRIS'` (`filter_width = 1.5`) to eliminate jaggies and sparkle.

### Lighting, sky, and HDRI

- **R2 (P0) — Replace flat `Toy Sky` with a physical Nishita sky (plus optional HDRI) and calibrated sun (`city_street.py`).**
  - *Observed:* `Toy Sky` uses two flat constant-colour `Background` shaders (ambient `(0.62, 0.72, 0.9)` strength `0.55` + camera sky `(0.3, 0.6, 1.0)` strength `1.1`) plus a `5.5` Sun with `3°` angle. Every shot (`world-downtown-street.png`, `world-overview.png`, all building renders) shows a flat pastel-blue wall with zero horizon haze, zero zenith-to-horizon Rayleigh gradient, weak chalky midtones, and dead reflections on glass/metal.
  - *Change:* Replace the World shader with `ShaderNodeTexSky` (`sky_type = 'NISHITA'`, `sun_disc = True`, `sun_size = math.radians(0.545)`, `sun_elevation = math.radians(32)`, `sun_rotation = math.radians(-38)`, `altitude = 120`, `air_density = 1.2`, `dust_density = 1.4`, `ozone_density = 1.5`, world strength `0.15–0.25` calibrated with exposure) — or allow loading a calibrated 32-bit EXR sky HDRI via `--hdri`. Remove the redundant separate `SUN` lamp when `sun_disc = True` (or match its angle strictly to `0.545°` and sync its azimuth/elevation/colour temperature). Add gentle distant atmospheric perspective via a world-bounded aerial mist/volume scatter or compositor Mist pass (`Mist` blended into horizon sky colour beyond `350 m`) so the horizon dissolves naturally instead of cutting off sharply.

- **R3 (P1) — Remove daytime emissive bulbs, neon washout, and flat glowing windows (`toon_kit.py`, `ts_assets.py`, `building_types.py`, `suburban_types.py`).**
  - *Observed:* `Bulb Glow` (`emit=6.0`), `Neon Red` (`emit=8.0`), `Window Glass Warm` (`emit=0.6`), `Poster` (`emit=1.5`), and vehicle `glow` (`emit=3.0`) create floating white/pastel-pink glowing marbles and glowing cream shop windows in broad daylight (`city-diner.png`, `city-brownstone.png`, `city-supermarket.png`, `world-downtown-street.png`).
  - *Change:* Introduce a `time_of_day` / `daylight` scene parameter. In daytime renders, set porch/awning/marquee/street-lamp bulbs to frosted glass (`Transmission = 0.7`, `Roughness = 0.25`, `Emission = 0.0`), disable daytime emission on shop windows and posters, and drive traffic-signal active state per intersection phase (only ONE of red/amber/green lit at a time; unlit lenses use dark tinted Fresnel glass `Roughness = 0.08`, `Emission = 0.0`).

### Colour management and physically plausible albedos

- **R4 (P0) — Calibrate colour management and enforce physically based albedo ranges (`city_street.py`, `toon_kit.py`, `building_types.py`, `suburban_types.py`, `rural_types.py`).**
  - *Observed:* `AgX - Punchy` combined with cartoon sRGB-like linear values (`Trim White` `(0.92, 0.9, 0.85)`, `Bakery Pink` `(0.96, 0.62, 0.68)`, `Deco Plum` `(0.45, 0.2, 0.58)`, `Stucco Sunflower` `(0.97, 0.78, 0.4)`, `Diner Teal` `(0.1, 0.6, 0.6)`, `Signal Red` `(0.85, 0.08, 0.06)`) yields Fisher-Price plastic saturation and blown-out highlights.
  - *Change:* Use `AgX` with `AgX - Medium High Contrast` (or `Base Contrast`) and tune `exposure` (`-2.5` to `-3.5` EV with Nishita sky). Clamp physical diffuse linear albedos to real-world reflectance ranges: white plaster/paint `0.58–0.72` (never `>0.80`), brick `0.12–0.28`, asphalt `0.04–0.09`, fresh paint accents desaturated by 30–50%, grass/foliage `0.05–0.16` olive-green (never neon/mint green).

### Shared material model and procedural shaders

- **R5 (P0) — Overhaul `toon_kit.mat()` into a physically based PBR material library with multi-scale normal/bump, roughness variation, ambient occlusion, and weathering (`toon_kit.py`).**
  - *Observed:* Every material in `toon_kit.py` plugs flat colours or a smooth 2D `ShaderNodeTexBrick` only into `Base Color`, with constant scalar `Roughness`, zero `Normal`/`Bump`, zero `Ambient Occlusion`, and zero ground-level grime or edge wear. Every wall, roof, concrete slab, and trim reads as smooth matte/glossy injection-moulded plastic.
  - *Change:* Upgrade `mat()` (or create a sibling `pbr_kit.py` used everywhere) with material archetypes (`brick`, `ashlar`, `stucco`, `siding`, `batten`, `concrete`, `asphalt`, `shingles`, `standing_seam`, `corrugated_metal`, `wood`, `painted_metal`, `copper_patina`):
    1. **Bump/Normal relief:** Drive `ShaderNodeBump` (`Distance = 0.005–0.02 m`, low-frequency-safe detail) from mortar masks (`TexBrick` `Fac`), siding lap ramps, standing-seam ribs, wood grain waves, and micro-grain noise (`ShaderNodeTexNoise` at `Scale` tuned to real metres, `Roughness = 0.6`, `Detail = 4–6`, NEVER blotchy mid-frequency camo!).
    2. **Roughness maps:** Modulate `Roughness` per archetype (e.g., mortar `0.92` vs fired brick `0.65–0.80`; asphalt aggregate `0.78–0.92` with smoother `0.55–0.65` wheel ruts; painted wood `0.38–0.58`; oxidized metal `0.35–0.65`).
    3. **Weathering & AO:** Multiply `ShaderNodeAmbientOcclusion` (`Distance = 0.4–1.2 m`, `Inside = False`) into `Base Color` to darken reveals, eaves, and corners; blend subtle world-Z splash-zone dirt darkening for `z < 0.6 m` and subtle vertical rain-streak darkening beneath sills/cornices using stretched object-space noise.
    4. **Per-brick / per-board colour variation:** Use `TexBrick` `Color1`/`Color2` plus low-contrast subtle variation (within ±8% value, ±4% hue) so walls read naturally without noisy speckle.

- **R6 (P0) — Replace opaque flat blue/beige window glass with reflective translucent glass + dark interior room depth (`toon_kit.py`, `building_types.py`, `suburban_types.py`, `rural_types.py`).**
  - *Observed:* `Window Glass` is opaque flat cyan `(0.12, 0.27, 0.36)` (`city-brownstone.png`, `city-office-tower.png`, `suburban-mid-century.png`), and `Window Glass Warm` is flat glowing cream (`city-diner.png`, `suburban-supermarket.png`). Windows look like painted cyan stickers.
  - *Change:* Build a two-layer window assembly: (a) outer glazing pane using architectural Fresnel glass (`MixShader` of `Transparent BSDF` tinted `0.85` and `Glossy BSDF` `Roughness = 0.02–0.05` driven by `Layer Weight -> Fresnel IOR 1.52`, with subtle `Noise` normal warp `Strength = 0.008` so reflections bow realistically across panes), and (b) a recessed dark interior backing box (`depth = 0.35–0.5 m` behind the glass, or interior-mapping parallax shader with per-window seeded blinds/curtains/ceiling-grid/dim warm room bounce) so windows show crisp sky reflections at grazing angles and believable dark room depth straight-on.

- **R7 (P0) — Enable weighted/auto-smooth normals and PBR detail on all imported TS meshes (`ts_assets.py`).**
  - *Observed:* `load_cars()`, `load_tractors()`, and `load_props()` call `_mesh_object(rec, coll)` with `smooth=()`, leaving every curved hood, fender, wheel, hydrant dome, trash bin, mailbox, and exhaust pipe harshly flat-shaded (`car-compact.png`, `car-retro-wagon.png`, `tractor-cab.png`, `prop-hydrant.png`, `prop-bin.png`, `prop-mailbox.png`).
  - *Change:* Mark curved materials smooth (or apply `Smooth by Angle` / `WeightedNormal` modifier at `35°–42°` angle threshold on all TS vehicle and prop meshes) and enrich `ts_assets.material()` with procedural micro-roughness, metallic flake/orange-peel on `paint`, cast-iron bump on `steel`/hydrants, tire rubber grain, and subtle dirt gradients near `z = 0`.

### Geometry Nodes roof & module system

- **R8 (P0) — Fix the pitched-roof generator's faceted pyramid ridges, even-`ny` landmark burial, missing gable walls, and lack of eaves/overhangs (`gd_building.py`, `building_types.py`, `suburban_types.py`, `rural_types.py`).**
  - *Observed:*
    - `rise_at()` lifts an independent 4-triangle fan per cell onto a Manhattan distance field; on odd `ny` or capped `Roof Max Rise`, every house (`suburban-ranch-house.png`, `suburban-colonial.png`, `suburban-craftsman.png`, `suburban-cape-cod.png`, `suburban-modern-farmhouse.png`, `rural-farmhouse.png`, `rural-machine-shed.png`) gets jagged sawtooth pyramid peaks along the ridge and white gable triangles poking straight through the roof!
    - On `city-bakery.png`, the steep mansard hip turns into lumpy folded origami triangles.
    - On `city-school.png`, the T-footprint gable leaves a huge open triangular void under the rear wing roof.
    - On `city-apartments.png`, pitched hip roofs slice into upper setback wings and leave the water tower perched on a sloped ridge.
    - On `rural-barn.png` and `rural-chicken-coop.png` (even `ny`), `mid_y = floor(NY * 0.5)` places the `Landmark` 0.5 cells OFF the ridge so the cupola and weathervane are buried halfway inside the roof.
    - Every pitched roof terminates flush with the wall with zero eave/rake overhang, fascia, soffit, or ridge cap.
  - *Change:*
    1. Replace the per-cell distance-field triangle fan with clean analytical gable/hip/mansard roof shells computed per continuous rectangular wing (or smooth straight-skeleton / continuous extruded gable prism along the dominant axis with proper cross-gable valley intersection for L/T/U footprints), including `0.35–0.55 m` eave and rake overhangs, fascia boards, soffits, and ridge/hip cap trim.
    2. Compute `Landmark` placement on the true ridge centerline `(center_x, center_y)` (using `(NY - 1) * 0.5` rather than `floor(NY * 0.5)` when centered on a ridge) and evaluate exact ridge height, plus add a flat roof curb/flashing base under chimneys and cupolas.
    3. Restrict pitched roofs on stepped/multi-wing buildings (Apartments, Library, School) so every roof wing cleanly meets adjacent vertical walls with step-flashing and closed gable-end triangles.
    4. Replace `paving` (1x1 square bathroom-tile grid) in `shingles()`, `Standing Seam Charcoal`, `Barn Roof Tin`, `Farmhouse Roof`, `Shed Roof`, `Coop Roof`, and `Roof Tile Red` with dedicated roof shaders: staggered architectural asphalt shingles (offset `0.5`, narrow aspect `bw=0.35, rh=0.14`, tab shadows + granule bump), vertical standing-seam metal ribs (parallel vertical ridges `spacing = 0.4 m` with bump), corrugated sinusoidal ribs, or overlapping terracotta barrel/flat tiles.

- **R9 (P0) — Fix façade dressings/wainscots/clapboards/battens blocking window and door openings (`toon_kit.py`, `building_types.py`, `suburban_types.py`, `rural_types.py`).**
  - *Observed:* Across multiple module sheets, decorative wall layers are added as solid boxes in front of `FACE` without respecting `p.holes`:
    - `city-library-modules.png` (`GROUND`, `ENTRANCE`) and `city-town-hall-modules.png` (`GROUND`, `ENTRANCE`): rustication courses completely wall over ground-floor windows and doors in solid stone.
    - `city-diner-modules.png` (`ENTRANCE`): red horizontal band cuts straight across the door threshold.
    - `suburban-ranch-house-modules.png` (`GARAGE`, `ENTRANCE`) and `suburban-craftsman-modules.png` (`GARAGE`): brick wainscot / stone foundation walls cover the bottom 18–30% of the garage and front doors.
    - `rural-farmhouse-modules.png` (`WALL`, `WALL ALT`, `ENTRANCE`), `rural-barn-modules.png` (`WALL`, `FEATURE`), and `rural-machine-shed-modules.png` (`WALL`): horizontal clapboards, vertical barn battens, and corrugated ribs run straight through window glass and doors like prison bars.
  - *Change:* Add a `p.dress_slab(...)` / hole-clipping helper in `Part` (reusing the `_build_slabs()` grid subdivision against `self.holes`) so wainscots, rustication courses, horizontal clapboards, vertical battens, and decorative bands are automatically cut around every registered window, door, and garage opening.

### Ground, terrain, and world composition

- **R10 (P0) — Replace the flat green world slab with undulating terrain, multi-biome ground materials, edge transitions, and distant backdrop (`world.py`, `city_street.py`, `suburbs.py`, `rural.py`).**
  - *Observed:* In `world-overview.png` and `world-farm-aerial.png`, the entire 2.2 km world sits on a razor-flat uniform olive-green rectangle (`Lawn`) ending abruptly in a square cliff over a blue void. Pastures, yards, medians, and surrounding countryside share one featureless flat green colour; trees punch directly through solid concrete downtown sidewalks with no tree pits; unused TS props (`Bench`, `Bin`, `Bus Stop`) are never placed.
  - *Change:*
    1. Build a subdivided terrain mesh (or displacement map) with gentle rolling hills outside the flattened urban/road corridors (`±8–25 m` elevation away from roads, smooth road-corridor grading) and extend a low-res distant landscape skirt (`10–15 km`) fading into horizon mist so no world edge is ever visible.
    2. Blend macro-scale ground shaders via world-space masks: manicured lawns (subtle mowing stripes + fine grass grain, never camo), pasture grass with worn dirt paths near farm gates/troughs, gravel yards with feathered grass verges, dark loamy tilled soil with furrow ridges under corn, golden stubble under wheat, and surrounding meadows/woodlots.
    3. Add sidewalk tree pits (recessed dark soil + cast-iron tree grates or granite curb rings) wherever street trees sit on concrete in `city_street.py`.
    4. Scatter the already-exported `Bench`, `Bin`, and `Bus Stop` props along the downtown sidewalk and avenue, plus utility poles/manholes/storm drains/fences/hedges between suburban lots.

### Real-world scale and proportion checks

- **R11 (P1) — Fix undersized doors, railings, mature trees, crop density, and oversized chickens (`building_types.py`, `suburban_types.py`, `rural_types.py`, `rural.py`, `export_ts_assets.ts`).**
  - *Observed & measured:*
    - `Brownstone` entrance door is only `1.49 m` tall (`0.48 * 3.1 m`); `Apartments` and `Farmhouse` doors are `1.86 m` tall; `Chicken Coop` people door is `0.47 m` wide × `1.43 m` tall (unusable).
    - Suburban house garage doors (`0.62 * 3.0 = 1.86 m`) are shorter than standard `2.13 m` (7 ft) garage doors; `Fire Station` engine bay doors (`2.85 m`) are too low for real fire apparatus (`3.4–3.8 m`).
    - `Apartments` balcony railings (`0.78 m`) and `Farmhouse` porch railings (`0.72 m`) are below real `0.91–1.07 m` guard height.
    - Mature street/rural trees (`5.0–8.0 m` in `export_ts_assets.ts`) read as saplings next to 3-storey brownstones, 15 m silos, and 40 m towers.
    - `Chicken` meshes are `0.58 m` tall (~1.6× real hen height of `0.35 m`).
    - `Corn` in-row plant spacing (`0.60 m`) and `Wheat` tuft spacing (`0.50 m`) are 3–4× too sparse, exposing bare soil grids.
  - *Change:* Standardize exterior human doors to `0.90–1.00 m` wide × `2.10–2.20 m` tall (double doors `1.65–1.85 m` wide), residential garage doors to `2.45–2.75 m × 2.15 m`, fire-engine bays to `3.6 m × 3.8 m`, porch/balcony railings to `0.92–1.07 m`, mature Oaks/Maples/Beeches/Cypresses to `11–18 m` (with younger `6–8 m` street saplings mixed in), chickens to `0.35 m` tall, corn plant spacing to `0.22–0.28 m` (with denser foliage), and wheat spacing to `0.20–0.25 m` (or dense multi-stalk clumps).

---

## Per-asset review

### City buildings (10 types)

#### 1. Brownstone (`city-brownstone.png`, `city-brownstone-modules.png`)
- **Problems seen:**
  - Bay windows (`WALL ALT` oriel) are giant solid cyan-blue slabs with zero mullions, transoms, sash rails, or interior room depth.
  - Brick is overly bright salmon-orange with thick uniform smooth white mortar and zero bump/roughness contrast; limestone quoins, lintels, and stoop look like clean plastic blocks.
  - Entrance door (`1.49 m` tall) is visibly dwarfish next to the tall stoop; a bright glowing white sphere (`bulb`) floats right next to the door.
  - Flower boxes hold cartoon green/red/yellow icosphere balls; rooftop has Lego-like AC boxes, stubby chimneys with no clay flue pots, and a stick cross TV antenna; flat tar roof lacks parapet flashing/scuppers/membrane seams.
- **R12 (P1) — Brownstone geometry, glazing, and masonry overhaul (`building_types.py:brownstone`).**
  - Raise entrance door to `2.15 m` tall (`0.69` cell height) with recessed panelled wood door, transom fanlight, and brass/iron wall lantern (glass + frame, not a floating sphere).
  - Add proper double-hung sash mullions, transoms, and recessed dark interiors to `bay_window()` (3-panel front + side sashes) and replace icosphere flower-box balls with simple alpha-card leaf/flower sprigs or remove cartoon flowers.
  - Deepen brick albedo to aged terracotta/brownstone (`(0.24, 0.10, 0.07)` linear) with mortar bump, subtle soot/rain streaks under sills and cornice brackets, and weathered sandstone quoins/stoop with subtle tread wear; add clay chimney pots and roof-membrane flashing.

#### 2. Diner (`city-diner.png`, `city-diner-modules.png`)
- **Problems seen:**
  - Looks like a Fisher-Price toy: oversaturated turquoise (`0.1, 0.6, 0.6`) and bright red (`0.85, 0.08, 0.06`) plastic walls, flat glowing beige windows, and a pastel-pink glowing `"DINER"` billboard topped by a chunky gold star and glowing orb bulbs.
  - `ENTRANCE` bug: the red horizontal band runs straight across the bottom of the doorway (`z = 0.1–0.16`), blocking entry.
  - `"OPEN"` sign floats outside on the solid wall instead of hanging inside a window; roof has mushroom-like satellite dishes and a flat uniform grey slab with no kitchen exhaust hood/grease duct.
  - Classic American diners are brushed/fluted stainless steel with enamel trim, not smooth teal plastic.
- **R13 (P1) — Diner realistic stainless-steel cladding, doorway fix, and signage (`building_types.py:diner`).**
  - Cut the lower chrome/red bands at the doorway in `entrance` so the vestibule threshold meets the sidewalk cleanly; add recessed double aluminum-frame glass doors with push bars and a metal kickplate.
  - Replace smooth turquoise walls with brushed/fluted stainless steel (`Metallic = 0.9`, anisotropic/ribbed vertical bump, `Roughness = 0.22–0.35`) accented by desaturated enamel burgundy/teal stripes (`albedo < 0.25`), recessed stainless entry vestibule, and transparent windows showing dark interior booths/counter silhouettes.
  - Redesign the rooftop sign as an open steel truss frame holding realistic unlit-by-day glass neon tubes + painted steel channel letters (remove cartoon gold star/marble bulbs), and add a stainless kitchen exhaust hood + HVAC unit on the roof.

#### 3. Bakery (`city-bakery.png`, `city-bakery-modules.png`)
- **Problems seen:**
  - Most cartoonish asset in the city: bubblegum-pink stucco (`0.96, 0.62, 0.68`), mint shutters, lavender mansard roof, and a **giant cartoon cupcake sculpture** on the roof.
  - `CORNER` turret bug: `disc(..., axis="X")` places flat white circular discs sticking out sideways off the turret corners like little ears (visible on both left and right edges of `city-bakery.png`).
  - Mansard hip roof has lumpy triangulated origami creases with dormers awkwardly clipping through the slopes.
  - Display cakes are icospheres on cylinders behind flat glowing cream glass; striped awning is thick blocky polygon wedges with no frame/valance/supports.
- **R14 (P0) — Bakery de-cartoonization, mansard fix, and turret bugfix (`building_types.py:bakery`).**
  - Replace the bubblegum-pink/mint/lavender palette with a grounded historic European/North-American storefront palette (warm aged ochre/cream lime plaster or painted brick, dark charcoal/slate mansard shingles with real overlapping tile bump, forest-green or burgundy painted wood storefront and canvas awning).
  - Replace the giant rooftop cupcake `landmark` with a realistic architectural rooftop feature (slate-clad dormer gable/clock cresting, brick chimney stack, or modest wrought-iron/painted hanging bakery sign blade on the facade).
  - Fix `turret` porthole orientation (orient normal radially at `-135°` matching the corner, flush with the cylinder wall, or replace with proper curved corner pilasters/window) and fix the mansard geometry via R8 so dormers sit cleanly with cheek walls and flashing.
  - Replace icosphere cakes with dark interior shop depth + warm recessed display case lighting and a framed fabric awning with iron brackets.

#### 4. Fire Station (`city-fire-station.png`, `city-fire-station-modules.png`)
- **Problems seen:**
  - Bright cherry-red brick and flat red roof tiles using `paving` (1x1 square bathroom grid); gable brick lacks rake trim/flashing.
  - Engine bay garage doors sit nearly flush with a flat cyan stripe (`r == 3`) and are only `2.85 m` tall (too low for real fire trucks); no deep door reveal, rubber weatherstrip, concrete driveway apron, or bay numbers.
  - `ENTRANCE` bug: the gold/red circular badge (`z = 0.62`) overlaps and clips into the top of the arched door frame.
  - Hose-drying tower is a narrow stub with a stiff flat rectangle red flag; parapet crenellations and corner pinnacles look like chess pawns/Lego teeth.
- **R15 (P1) — Fire Station architectural proportions, badge fix, and masonry (`building_types.py:fire_station`).**
  - Raise engine-bay opening height to `3.6–3.8 m` (adjust `cell` floor height or extend arch/header), recess sectional glazed-panel apparatus doors `0.25 m` into brick arch reveals with visible steel jambs/bollards, and add bay numbers (`1`, `2`).
  - Move the fire-department medallion above the doorway clear of the arch keystone (`z = 0.68+`) or integrate it into the stone entablature; replace flat `"FIRE DEPT"` box with carved stone frieze relief.
  - Replace square-grid roof tiles with realistic weathered standing-seam metal or slate/terracotta tiles (R8), refine the hose tower with proper louvers, wider masonry proportions, copper roof flashing, and a draped cloth flag mesh.

#### 5. Library (`city-library.png`, `city-library-modules.png`)
- **Problems seen:**
  - **CRITICAL BUG:** In `GROUND` and `ENTRANCE`, the 5 horizontal rustication boxes (`z = i*0.2..i*0.2+0.19`) sit in front of `FACE`, **completely bricking over every ground-floor window and the entrance door** in solid limestone.
  - **CRITICAL CLIPPING BUG:** The portico pediment peak (`z = 1.26` on ground floor) collides straight through the 2nd-floor Palladian window balcony (`balcony` at `z = 0.06`), slicing the balustrade in half.
  - Dome and hip roof are flat smooth mint-green plastic (`Copper Patina`) with zero standing ribs, oxidized bronze/verdigris mottling, or metallic roughness variation.
  - Classical columns are plain smooth tapered cylinders between flat square blocks (no flutes, molded Attic bases, or Ionic/Corinthian capitals); `WALL ALT` bronze statue is a tiny bowling pin (`cyl + sphere`); `PUBLIC LIBRARY` is tiny black extruded letters.
- **R16 (P0) — Library rustication hole-cutting, portico/balcony clearance, and dome realism (`building_types.py:library`).**
  - Cut rustication courses cleanly around ground-floor window and door openings (R9) so recessed glass and heavy paneled oak double doors are visible.
  - Resolve the portico-vs-2nd-floor-balcony collision: lower the pediment apex below `z = 1.0` (or convert the portico roof into a proper walkable terrace aligned with the 2nd-floor balustrade).
  - Add standing seam ribs (`24` radial ribs), drum window openings, and procedural oxidized copper-patina shading (mottled dark bronze/verdigris variation, `Metallic = 0.65`, `Roughness = 0.35–0.65`) to the dome and roof.
  - Add fluted column shafts with torus bases/capitals, deepen limestone ashlar mortar bump and weathering streaks, and replace the bowling-pin niche statue with a proper carved stone relief plaque or draped classical bust silhouette.

#### 6. Office Tower (`city-office-tower.png`, `city-office-tower-modules.png`)
- **Problems seen:**
  - Curtain wall looks like an opaque baby-blue plastic block with zero sky/city Fresnel reflection, zero internal floor slabs, zero ceiling lights/blinds behind glass, and uniform grey steel strips.
  - Mechanical louver modules (`attic`) appear on every single setback roof level as chunky protruding grey bars.
  - Lobby revolving door is a solid opaque blue cylinder (`p.cyl(..., P["glass"])`); `SKYLINE` text is tiny; setback roofs are barren grey slabs with 1–2 Lego AC units and no cooling towers, stair bulkheads, or parapet coping.
- **R17 (P1) — Office Tower curtain-wall depth, lobby glazing, and mechanical roofs (`building_types.py:office_tower`).**
  - Replace opaque `Curtain Glass` with high-IOR reflective tinted architectural glass (R6) over dark recessed spandrel boxes, interior floor-slab edges, and seeded office-blind/ceiling-grid depth planes so individual floors and rooms read credibly.
  - Replace the solid blue revolving-door cylinder with a transparent glass drum, thin stainless frame rings, 4 internal door wings, and a cantilevered glass-and-steel lobby canopy with tension rods.
  - Enrich setback roofs with metal coping caps, realistic rooftop chiller/cooling-tower penthouses with louvers and fan shrouds, maintenance rail, and a tapered lattice/tubular broadcast spire with aviation warning light housing.

#### 7. Apartments (`city-apartments.png`, `city-apartments-modules.png`)
- **Problems seen:**
  - **CRITICAL BUG (`WALL`):** `p.box((-0.32, FACE - 0.225, 0.31), (0.16, FACE, 0.33), rail)` creates a **solid flat green roof/tabletop over the entire balcony** instead of a thin perimeter handrail.
  - **CRITICAL BUG (`FEATURE`):** The fire escape (`fire_escape()`) renders as a **solid thick black zig-zag Z-plank** (extruded solid prism between floors with no open stringers, treads, handrails, or drop ladder) and ends in midair at floor 2.
  - **Roof/Landmark bug:** The pitched terracotta hip roof slices diagonally into the upper wing and the wooden water tower perches precariously on a sloped roof ridge.
  - Oversaturated sunflower-yellow smooth stucco + flat orange terracotta; balcony railings (`0.78 m`) and entrance door (`1.86 m`) are undersized; corner shop has bright mint blocky awnings, flat glowing cream windows, and unreadable white `"CORNER SHOP"` text; water tower lacks wood staves, hoop turnbuckles, riser pipe, and ladder.
- **R18 (P0) — Apartments balcony/fire-escape geometry fix, flat-roof water tower, and masonry (`building_types.py:apartments`).**
  - Fix balcony handrail in `wall()` to only span the front edge `y in [FACE - 0.225, FACE - 0.20]` (leaving the balcony open above!), raise railing height to `1.05 m`, and raise entrance door to `2.15 m`.
  - Rebuild `fire_escape()` with open metal-grate landings (thin perimeter frame + slatted grate), slender dual side stringers, open perforated stair treads, sloped handrails, and a retractable vertical drop ladder on floor 2.
  - Restrict Apartments to flat roofs (with proper brick parapet + coping flashing) so the water tower sits firmly on a flat structural dunnage steel frame; add vertical cedar-stave bump, rusty steel hoops with tension lugs, insulated riser pipe, and access ladder to the water tower.
  - Tone down sunflower stucco to realistic aged buff/ochre brick or textured lime stucco with mortar/plaster bump and rain weathering; give the corner storefront recessed transparent glass, dark interior depth, and framed fabric awnings.

#### 8. Town Hall (`city-town-hall.png`, `city-town-hall-modules.png`)
- **Problems seen:**
  - **CRITICAL BUG:** Same as Library — `GROUND` and `ENTRANCE` rustication boxes sit in front of `FACE`, **completely sealing over the ground-floor arched windows and entrance door** with solid white marble!
  - Left blue flag overlaps and obscures `"CI"` of `"CITY HALL"`; flags are stiff flat plastic boxes with no cloth drape/folds.
  - Uniform sterile chalk-white marble with pastel powder-blue window frames and flat untextured grey roof triangles showing cell-grid seams.
  - Clock tower faces are plain cream circles with thick black L-shaped sticks (no hour markers/numerals, no recessed bezel glass, no louver detail in the belfry).
- **R19 (P0) — Town Hall rustication cut, entrance clearance, clock detail, and stone shading (`building_types.py:town_hall`).**
  - Cut ground-floor rustication courses cleanly around all arched windows and the entrance portal (R9).
  - Reposition entrance flags further outward/angled from wall brackets (or onto ground-mounted flagpoles flanking the steps) with wavy cloth meshes so `"CITY HALL"` carved stone lettering is completely unobstructed.
  - Add radial hour tick marks / Roman numerals, tapered clock hands, recessed glass crystal over the dial, louvered/columned belfry openings, and a ribbed weathered copper/zinc spire roof; give the main hip roof slate-course bump, ridge flashing, and clean U/T intersection (R8).
  - Warm and weather the marble/limestone (`albedo 0.62–0.70`, ashlar block variation, mortar bump, dark bronze/charcoal window mullions instead of pastel baby-blue).

#### 9. Cinema (`city-cinema.png`, `city-cinema-modules.png`)
- **Problems seen:**
  - Extreme toy palette: bright cartoon purple (`0.45, 0.2, 0.58`) + shiny yellow-gold trim.
  - `BIJOU` blade sign is a flat purple slab topped by a gold star sitting isolated in the middle of the flat roof (instead of cantilevered from the front facade above the marquee), with letters facing `-X/+X` and a blank front edge.
  - `WALL ALT` deco fins (`blade`) stick straight out of the side walls like giant white dominoes; ticket booth is a solid beige glowing cylinder (`0.68 m` wide, looks like a candle!); movie posters are flat solid glowing orange/blue rectangles; marquee is a flat box with glowing round orbs and tiny `"NOW SHOWING"` text; roof has 4 mushroom satellite dishes.
- **R20 (P1) — Cinema Art Deco realism, cantilevered blade sign, and marquee redesign (`building_types.py:cinema`).**
  - Replace cartoon purple/gold with an authentic 1930s Art Deco palette (aged cream/buff terracotta tiles, deep charcoal/burgundy/teal glazed terra-cotta accents, weathered patinated bronze trim `Metallic = 0.85, Roughness = 0.35–0.50`).
  - Move the vertical `BIJOU` blade sign to cantilever from the front center facade above the marquee (with steel strut brackets, channel-letter housing, and perimeter bulb/neon sockets); replace the solid glowing cylinder ticket booth with a recessed octagonal glazed-and-brass box office centered in the lobby alcove.
  - Redesign the marquee with diagonal steel tie-rods anchored into the facade, backlit white opal-glass attraction panels with horizontal letter tracks and readable dark changeable-letter text, and a coffered underside soffit. Replace solid-colour glowing poster boxes with glass-fronted poster cases containing multi-tone graphic artwork (unlit or subtle interior lighting).

#### 10. School (`city-school.png`, `city-school-modules.png`)
- **Problems seen:**
  - **CRITICAL GEOMETRY BUG #1 (`FEATURE`):** `stair_tower` builds only `x in [-0.32, 0.32]` without calling `slab(p, brick)`, leaving **gaping open vertical holes into the hollow building** on both sides of the stair tower!
  - **CRITICAL GEOMETRY BUG #2 (Roof):** The T-footprint gable roof leaves a **large open triangular void** where the rear wing gable meets the main roof.
  - Roof is completely smooth mint-green plastic (`Cupola Green`) with zero shingles/standing seams/overhangs/gutters.
  - Entrance clock is a completely blank white circle (no hands, no ticks); entrance canopy rests on spindly thin rods; bell cupola has a stiff flat blue rectangle flag; peach-orange brick looks clean and flat.
- **R21 (P0) — School wall-gap fix, T-gable roof closure, and historic brick/roof detail (`building_types.py:school`).**
  - Add `slab(p, brick)` behind `stair_tower` (cutting the window hole cleanly) to eliminate the open vertical chasms into the building interior, and fix the T-wing gable intersection so all gable ends are closed (R8).
  - Replace smooth mint-green roof with dark weathered standing-seam copper/zinc or charcoal architectural shingles with eaves overhang, gutters, and downspouts.
  - Add clock hands, hour markers, and bezel glass to the entrance clock; thicken canopy columns with brick/stone bases and steel fascia; deepen brick to classic reddish-brown collegiate brick (`albedo ~0.22`) with weathered limestone belt courses and concrete foundation base.

---

### Suburban buildings (8 types)

#### 11. Ranch House (`suburban-ranch-house.png`, `suburban-ranch-house-modules.png`)
- **Problems seen:**
  - **CRITICAL BUG:** Brick `wainscot` runs straight across `GARAGE` and `ENTRANCE` (`z = 0..0.3`), **bricking up the bottom 30% of the garage door and front door**.
  - Lumpy sawtooth pyramid ridge on the hip/gable roof + giant square bathroom-tile brown shingles (`paving`); zero roof overhang at gables.
  - Plain uniform grey rectangles for driveway and walkway (zero expansion joints, concrete texture, curb apron, or wheel wear); glowing sphere above garage; bare slender chimney with no flashing or crown; garage door (`1.86 m`) is too short.
- **R22 (P0) — Ranch House wainscot opening cut, roof fix, and concrete/siding PBR (`suburban_types.py:ranch`).**
  - Cut `wainscot()` around the garage door and front door openings (R9), raise garage door to `2.15 m` (`0.71` floor height) with realistic recessed rail/panel bevels, weatherstrip jamb, and recessed coach-lamp sconces (not glowing spheres).
  - Apply R8 for a clean straight-ridge hip/gable roof with `0.45 m` eaves, fascia, half-round gutters + downspouts, and staggered architectural asphalt shingles with granule bump.
  - Texture driveways and walkways with brushed concrete noise, scored control joints every `1.5–2.0 m`, subtle tire darkening, and chamfered edges; add real clapboard lap profile/bump to tan siding and flashing/crown to the brick chimney.

#### 12. Colonial (`suburban-colonial.png`, `suburban-colonial-modules.png`)
- **Problems seen:**
  - Lumpy pyramid peaks along the ridge + white triangular gable wall spikes poking through the roof (`ny=3` fan bug); square bathroom-tile grey shingles.
  - Flat baby-blue siding with faint 2D lines and zero lap relief; bright cartoon fire-engine red door with two glowing white sphere lamps; portico columns lack bases/capitals/cornice molding; carriage garage door has flat chunky X-boards and opaque cyan panes; untextured concrete driveway/walkway.
- **R23 (P1) — Colonial roof/gable fix, authentic clapboard, and portico trim (`suburban_types.py:colonial`).**
  - Fix the jagged ridge and protruding gable spikes via R8; replace square tiles with charcoal/slate architectural shingles, add gable rake returns/cornice molding, gutters, and downspouts.
  - Upgrade siding to real horizontal clapboard shadow-lap bump (`albedo` muted historic slate-blue/grey), refine the entry portico with classical column capitals/bases, fanlight mullions, muted heritage crimson/navy paneled door, and brass coach lanterns; texture driveway/walkway concrete.

#### 13. Craftsman (`suburban-craftsman.png`, `suburban-craftsman-modules.png`)
- **Problems seen:**
  - **CRITICAL BUG:** Stone foundation `base(p)` (`z = 0..0.18`) runs straight across the bottom of the `GARAGE` door, blocking cars from entering.
  - Lumpy ridge on gable roof + square-tile brown shingles; exposed rafter tails stick out like flat white toothpicks with no soffit sheathing or gable knee brackets.
  - Porch has chunky flat stone boxes, 4-sided prism columns (`seg=4`), no porch railing/balusters, and a flat un-trimmed gable porch roof; ganged windows have thick boxy trim and flat cyan glass.
- **R24 (P0) — Craftsman garage base cut, authentic porch joinery, and roof/stone PBR (`suburban_types.py:craftsman`).**
  - Cut the stone `base()` around the garage door opening (R9) and raise garage door to `2.15 m`.
  - Fix the main gable roof and shingle shader (R8), add wood soffits + triangular knee-brace brackets on the gable ends and porch gable, add tapered wood columns with cap/base collars sitting on cap-stoned river-rock/fieldstone piers (real irregular stone bump + mortar relief), and add a low craftsman porch balustrade flanking the steps.

#### 14. Cape Cod (`suburban-cape-cod.png`, `suburban-cape-cod-modules.png`)
- **Problems seen:**
  - **Severe roof & dormer bugs:** Steep `pitch=1.1` hits `rise=1.3` cap, creating a flattened gambrel-like ridge with lumpy triangles and white gable spikes poking through; the 3 dormers sit far too low and deep in the roof slope so only tiny half-windows peek out like periscopes.
  - Flat white cedar-shingle walls (barely visible horizontal lines, zero wood-shake stagger/bump), flat cobalt-blue shutters, unsupported floating white arch ring above the red door, square-tile grey roof, and no garage/driveway option.
- **R25 (P1) — Cape Cod true steep gable roof, properly seated dormers, and cedar shakes (`suburban_types.py:cape_cod`).**
  - Remove the flat `rise` truncation (R8) so Cape Cod gets a crisp, continuous 45°–50° steep gable roof with clean eaves/rake trim; reposition dormers higher and proud of the roof plane with proper cheek walls, full double-hung 6-over-6 windows, trim pilasters, and gable overhangs.
  - Give walls authentic staggered cedar-shake wood grain & bump (weathered silver-grey or painted cream), add proper scroll brackets supporting the entry arch hood, and desaturate shutters/door.

#### 15. Modern Farmhouse (`suburban-modern-farmhouse.png`, `suburban-modern-farmhouse-modules.png`)
- **Problems seen:**
  - **WORST ROOF BUG IN THE REPO:** On the L-footprint, `gd_building.py` creates **4 jagged dark pyramid mountain peaks** along the roof AND **3 white triangular gable wall spikes sticking straight out above the roofline**!
  - `"Standing Seam Charcoal"` uses `paving` (1x1 square grid!), rendering as giant dark bathroom tiles instead of vertical standing-seam steel panels.
  - Window frames (`ft=0.035 * 3.5 m = 12.2 cm`) look overly thick and chunky; entry awning is a bare thin flat bar with tiny upside-down cones; garage carriage door has thick flat X-bars; white board-and-batten is too bright (`0.93`) with minimal vertical batten relief.
- **R26 (P0) — Modern Farmhouse roof overhaul, real standing-seam metal, and slim black windows (`suburban_types.py:modern_farmhouse`).**
  - Fix the L/T-footprint intersecting gable roofs via R8 (clean continuous ridges and valleys, zero pyramid peaks or protruding gable triangles).
  - Replace the square-grid roof material with true vertical standing-seam metal ribs (`0.4 m` seam spacing, crisp raised seam bump, dark charcoal matte-metallic `Metallic = 0.75, Roughness = 0.35–0.48` with subtle oil-canning wave normal).
  - Slim window frame thickness (`ft` from `0.035` to `0.018–0.022`, i.e., `6–7 cm` real aluminum/clad frame), lower white board-and-batten albedo to `0.68–0.72` with real 3D/bumped vertical battens, and upgrade the entry porch to a proper standing-seam shed canopy with timber posts/brackets and detailed gooseneck sconce fixtures.

#### 16. Mid-Century (`suburban-mid-century.png`, `suburban-mid-century-modules.png`)
- **Problems seen:**
  - **CRITICAL OVERHANG BUG:** The deep `0.45`-cell (`1.6 m`) cornice overhang leaves **missing square corner cutouts** at all 4 outer corners of the flat roof (`suburban-mid-century.png`) because no corner eave fill exists!
  - **Breeze-block screen** in `ENTRANCE` renders as 20 fat floating white oval rings (looks like stacked toilet-paper rolls) with zero structural masonry grid/frame.
  - Floor-to-ceiling windows are solid opaque cyan slabs with zero interior depth; flat roof gets random industrial clutter (2 pyramid skylights, 1 mushroom dish, 3 tall vents, 1 AC unit — excessive for a house); `LANDMARK` is just a tiny bare black pipe stub.
- **R27 (P1) — Mid-Century corner eave closure, architectural breeze blocks, and glass/wood realism (`suburban_types.py:mid_century`).**
  - Add a `roof_corner` module filling the `0.45 × 0.45` cell corner overhang (matching fascia + soffit) so the cantilevered roof plane wraps continuously around every corner.
  - Replace the floating oval rings with a proper mortar-joined square concrete breeze-block screen (`0.3 × 0.3 m` square blocks with geometric diamond/circle cutouts set inside a slender steel/wood frame).
  - Replace opaque cyan glazing with clear architectural glass + dark warm mid-century interior backing (wood ceiling beams/drapery); add rich vertical walnut wood-grain bump + specular variation; replace industrial roof clutter with a clean architectural stone chimney + subtle low-profile HVAC/skylight.

#### 17. Supermarket (`suburban-supermarket.png`, `suburban-supermarket-modules.png`)
- **Problems seen:**
  - Giant `50 × 40 m` featureless flat grey slab box; all 3 non-front walls are completely blank identical concrete panels (no rear loading docks, roll-up freight doors, electrical transformers, trash compactor, or service exits).
  - Storefront is a wall of flat glowing beige vertical slits (`glass_lit`) with zero interior shelving/checkout depth; entry tower has a cartoon **shiny red sphere-with-stick apple logo** and flat glowing `"FRESH MARKET"` text on a smooth bright-green rectangle.
  - Massive empty roof dotted with tiny toy AC blocks and mushroom dishes instead of realistic commercial RTUs, ductwork, parapet flashing, and roof hatches.
- **R28 (P1) — Supermarket architectural detailing, real storefront glazing, and commercial rooftop kit (`suburban_types.py:supermarket`).**
  - Replace opaque glowing beige storefront with clear reflective curtain-wall glass (R6) backed by recessed dark interior vestibule, supermarket aisle/signage parallax, and automatic glass sliding doors with aluminum transom headers and safety bollards.
  - Replace the cartoon 3D sphere apple with clean flat architectural channel-letter signage (extruded brushed-metal returns, acrylic face) and a subtle stylized flat emblem; add tilt-up concrete reveal joints, subtle concrete mottling/water-stain weathering, and rear/side service bay modules (loading dock doors, bumpers, steel service doors, exterior light packs).
  - Populate the roof with properly scaled commercial packaged RTUs (`3–5 m` galvanized units with supply/return ducts, louver banks, condensers), steel parapet coping flashing, and gravel ballast texture.

#### 18. RV Park Office (`suburban-rv-park-office.png`, `suburban-rv-park-office-modules.png`)
- **Problems seen:**
  - `"Log Siding"` is flat smooth tan boxes with painted horizontal lines and vertical smooth corner cylinders (real log cabins have curved half-log siding profiles and interlocking saddle-notched horizontal log corners!).
  - Green roof uses square bathroom-tile `shingles`; flat smooth green shutters; bare plain brown porch slab with 2 square sticks and no railing/steps/rocking chairs; `"PINE HOLLOW RV"` sign is a flat board stuck straight onto the roof fascia; plain walkway ribbon.
- **R29 (P2) — RV Park Office log profile, rustic porch, and cabin materials (`suburban_types.py:rv_office`).**
  - Add curved horizontal log-lap bump/normal relief + wood grain/knots/chinking mortar lines, and replace vertical corner tubes with interlocking notched log corner ends (or timber corner boards with bevels).
  - Fix roof shingles to weathered dark architectural shingles or standing-seam forest-green metal (R8), add rustic timber porch posts with angled knee braces, steps, porch railing, carved hanging wooden sign under the porch beam, and stone chimney with irregular river-rock bump + flashing.

---

### Rural buildings (4 types)

#### 19. Farmhouse (`rural-farmhouse.png`, `rural-farmhouse-modules.png`)
- **Problems seen:**
  - **CRITICAL BUG #1:** `laps(p, lap)` draws horizontal clapboard strips **straight across every window and across the red front door** like horizontal prison bars!
  - **CRITICAL BUG #2:** The front porch balustrade (`railing`) runs **continuously right across the top of the front steps** with NO walkway gap!
  - **CRITICAL BUG #3:** Jagged sawtooth pyramid peaks along the ridge + white gable spikes poking above the roof; square bathroom-tile metal roof (`Farmhouse Roof` uses `paving`).
  - Porch railing (`0.72 m`) and front door (`1.86 m`) are undersized; clapboard is overly clean/flat white; porch deck lacks plank gaps/wood grain.
- **R30 (P0) — Farmhouse clapboard cut, open porch stairs, roof fix, and rustic weathering (`rural_types.py:farmhouse`).**
  - Cut clapboard strips cleanly around all window and door openings (R9) — or bake clapboard shadow laps into the PBR shader bump/normal + subtle beveled siding profile that respects `p.holes`.
  - Split the `ENTRANCE` porch railing around `x in [-0.18, 0.18]` with newel posts flanking the steps so the front stairs actually lead onto the porch; raise railing height to `0.92 m` and door height to `2.15 m`.
  - Fix the gable roof geometry and replace square roof tiles with real standing-seam metal or weathered architectural shingles (R8); add weathered wood-plank texture to porch decking, turned porch posts with trim capitals, and subtle foundation stone skirting + ground dirt splash.

#### 20. Barn (`rural-barn.png`, `rural-barn-modules.png`)
- **Problems seen:**
  - **CRITICAL BUG #1:** `boards(p, red)` draws vertical red battens **straight across the windows** (`WALL`, `FEATURE`) like vertical jail bars!
  - **CRITICAL BUG #2:** The cupola (`LANDMARK`) is **buried halfway inside the gable roof** (even `ny=4` off-ridge bug in `gd_building.py`), with only its pyramid cap and weathervane sticking out.
  - Hay loft sill holds 4 tiny beige icosphere balls (`hay`) sitting like bread rolls.
  - Bright spotless cherry-red plastic siding (`(0.5, 0.07, 0.05)`) with zero weathered/faded wood grain or stone/concrete foundation stem wall; gable ends are completely flat red triangles with no vertical battens or eaves overhang; roof uses square checkerboard `paving` tiles instead of corrugated/standing-seam galvanized metal.
- **R31 (P0) — Barn batten cut, cupola ridge alignment, and weathered wood/metal realism (`rural_types.py:barn`).**
  - Cut vertical battens cleanly around window and door openings (R9) and extend board-and-batten lines onto the gable-end walls; add a `0.5 m` rough stone/concrete foundation plinth around the barn base.
  - Center the cupola squarely on the gable ridge via R8 with proper roof flashing collar and open louvered sides; add a classic hay-hood gable projection over the hay pulley beam and remove the 4 icosphere bread-roll hay balls.
  - Replace smooth cherry-red with weathered faded barn-red painted timber (`albedo ~0.18–0.24`, vertical wood grain bump, subtle sun-fade/peel variation, base mud/dirt); replace square roof tiles with oxidized galvanized corrugated/standing-seam steel (subtle rust patches + rib bump) and add gable rake overhangs + iron door track rollers/handles.

#### 21. Machine Shed (`rural-machine-shed.png`, `rural-machine-shed-modules.png`)
- **Problems seen:**
  - **CRITICAL BUG #1:** Corrugation ribs on `WALL` run **straight across the side windows** like vertical metal jail bars!
  - **CRITICAL BUG #2:** `ENTRANCE` sticks a flat blue vertical rectangle (`p.box((0.3, ...))`) overlapping the right edge of the roll-up door instead of a real recessed man-door.
  - Lumpy capped roof ridge + square bathroom-tile grey roof (`paving`); the 3 roof ventilators (`LANDMARK`) look like shiny silver mushroom/bowling-pin spheres on tubes.
  - Clean toy steel-blue trim and uniform smooth grey steel with zero rust, panel fasteners, concrete floor apron, or gutters.
- **R32 (P1) — Machine Shed rib clipping, proper man-door, corrugated metal roof, and turbine vents (`rural_types.py:machine_shed`).**
  - Clip vertical wall ribs around side windows (R9) and replace the overlapping blue rectangle in `ENTRANCE` with a properly recessed steel personnel door (separate from the roll-up door, with frame, handle, and threshold).
  - Fix the low-pitch gable roof (R8) with corrugated galvanized steel shading (parallel rib bump, subtle zinc spangle/oxidation/rust streaks, ridge cap, eaves gutters/downspouts), and replace the sphere-on-tube ventilators with realistic slatted ridge vents or louvered turbine/cupola exhaust housings.

#### 22. Chicken Coop (`rural-chicken-coop.png`, `rural-chicken-coop-modules.png`)
- **Problems seen:**
  - **CRITICAL BUG #1:** `"Coop Planks"` uses `brick=((...), 9.0)` which renders as **TAN MASONRY BRICKS** instead of wooden planks!
  - **CRITICAL BUG #2:** The weathervane (`LANDMARK`) is **buried inside the roof ridge** (even `ny=2` bug), leaving only a tiny red octagonal lump poking out.
  - Human door (`0.47 m × 1.43 m`) is unrealistically tiny; `"Chicken Wire"` is a flat opaque grey slab; pop hole is a solid black box protruding from the wall; roof uses giant brown bathroom tiles; `WALL ALT` nest box is bright cartoon teal.
- **R33 (P1) — Chicken Coop wood-plank material, real wire mesh, roof/scale fix (`rural_types.py:chicken_coop`).**
  - Replace `brick` on `"Coop Planks"` with horizontal/vertical weathered rough-sawn lumber planks (wood-grain bump, plank seam grooves, faded cedar/barn-wood colour — and natural wood or muted barn-red for the nest box).
  - Fix the roof (corrugated tin or weathered asphalt shingles + overhang, R8) and fix `LANDMARK` ridge placement (or remove the tiny cartoon red blob weathervane in favour of a small gable vent).
  - Widen the people door to `0.75 × 1.85 m`, recess the pop hole into the wall with a sliding wooden hatch + hardware, and replace opaque grey `"Chicken Wire"` with an alpha-masked hexagonal wire-mesh shader over a dark shadowed coop interior.

---

### TS Trees (6 species)

#### 23. Tree Maple, Tree Oak, Tree Beech, Tree Birch, Tree Apple, Tree Cypress (`tree-*.png`)
- **Problems seen:**
  - **Bark shader (all 6):** Smooth vertex-coloured plastic tube with zero bark fissure bump/normal, zero roughness variation, and zero root-collar dirt/moss. Most glaring on **Birch** (plain pale-grey plastic stick lacking birch's black horizontal lenticels and peeling papery bark) and **Cypress** (coarsely faceted 5–6 triangle cone flare at the base!).
  - **Foliage shader (all 6):** Flat opaque paper leaf cards (`Roughness = 0.7`, zero `Subsurface` / `Translucent BSDF` backlighting, zero waxy leaf specular/normal vein bump), hard binary alpha clip (`GREATER_THAN 0.5`) causing slight edge harshness/shimmer at distance.
  - **Crown silhouette & species accuracy:**
    - **Birch (`tree-birch.png`):** Too sparse and hollow — large empty gaps and floating disconnected leaf sprigs give a sickly winter-bare look.
    - **Apple (`tree-apple.png`):** Very sparse twigs, low branches dragging on the ground (blocks downtown sidewalks in `world-downtown-street.png`), tiny red fruit balls.
    - **Maple (`tree-maple.png`), Oak (`tree-oak.png`), Beech (`tree-beech.png`):** All share overly similar serrated pinnate sprig cards (Maple lacks palmate 5-lobed leaves, Oak lacks lobed oak leaves) and slightly spherical lollipop outlines (`detail: 0.6`).
    - **Cypress (`tree-cypress.png`):** Reads as a spruce/fir conifer rather than a columnar cypress, and has a jagged low-poly trunk flare.
  - **Scale:** Exported at `5.0–8.0 m` tall — too small for mature urban/suburban/farm trees (see R11).
- **R34 (P0) — Photorealistic tree shaders (translucent backlit leaves + species bark bump), crown density, and species tuning (`ts_assets.py`, `export_ts_assets.ts`).**
  - In `ts_assets.material("leaf")`: mix `Principled BSDF` (`Roughness = 0.38–0.52`, subtle `Specular` waxy sheen, leaf-vein normal bump derived from the leaf texture) with `ShaderNodeBsdfTranslucent` (`15–25%` factor tinted warm yellow-green) so sunlight glows realistically through canopies; add per-island/world-space subtle hue/value variation (`±10%`) to break up flat uniform green, and use soft alpha-hashed / higher-res leaf cards (`512px`) to eliminate shimmer.
  - In `ts_assets.material("bark")`: add procedural vertical ridged bark bump + roughness (`0.78–0.95`) and a dedicated **Birch bark** procedural shader (chalky off-white base with dark charcoal horizontal lenticels and peeling patches); add subtle root-flare AO darkening near `z = 0`.
  - Increase `export_ts_assets.ts` tree export `detail` (`0.85–1.0`), raise **Birch** and **Apple** leaf density + prune Apple's lowest branches above `2.0 m` when used as street trees (or exclude orchard Apple and conifer Cypress from downtown city sidewalks, reserving them for yards/farms), smooth/subdivide the **Cypress** trunk flare, and diversify mature tree heights to `10–18 m`.

---

### TS Cars (8 models)

#### 24. Boxy Low-Poly Cars — Sedan, Sedan Two, Hatchback, SUV, Van (`car-sedan.png`, `car-sedan-two.png`, `car-hatchback.png`, `car-suv.png`, `car-van.png`)
- **Problems seen:**
  - **Catastrophically low-poly (1990s N64 / Minecraft look):** Two sharp-edged stacked boxes with zero body curves, zero wheel wells/arches, zero A/B/C pillars (greenhouse is a solid opaque dark-teal trapezoidal slab), zero grille, zero side mirrors, zero door seams/handles, zero license plates, zero wipers.
  - **Wheels:** 8-sided octagonal black rings with a bizarre vertical black `"I"` bar painted on a flat grey disc!
  - **Van (`car-van.png`):** Giant sharp-edged grey toaster block with a solid dark-teal wraparound band and glowing red rectangles on the back (`world-downtown-street.png` right foreground!).
  - **SUV (`car-suv.png`):** Identical boxy sedan with two tiny black roof sticks.
  - **Headlights/bumpers:** Flat glowing white rectangular bricks slapped onto the front vertical wall.
- **R35 (P0) — Replace boxy cars (`Sedan`, `Hatchback`, `SUV`, `Van`, `Sedan Two`) with sculpted photorealistic vehicle meshes and PBR car materials (`export_ts_assets.ts`, `ts_assets.py`, or dedicated Blender procedural/asset library).**
  - Replace all 5 boxy vehicle meshes with properly proportioned, smooth-shaded vehicles featuring: sculpted hoods/fenders/roofs with real wheel-arch cutouts, distinct A/B/C pillars with clear high-IOR Fresnel glass over dark seats/dashboard/steering-wheel interiors, recessed multi-bar grilles, glass-covered headlight & taillight assemblies (non-glowing in daytime unless parked/running lights), side mirrors on stalks, door panel gaps/handles, license plates, exhaust tips, and 24–32-segment curved rubber tires with proper multi-spoke alloy rims + brake rotors behind them.
  - Upgrade `TS paint` to realistic automotive clearcoat (`Metallic = 0.25–0.75` for metallic finishes, `Roughness = 0.18–0.28`, `Coat Weight = 1.0`, `Coat Roughness = 0.03–0.06`, subtle micro-flake + faint lower-body road dust near `z < 0.35 m`).

#### 25. Sculpted Cars — Compact, Retro Wagon, Vintage (`car-compact.png`, `car-retro-wagon.png`, `car-vintage.png`)
- **Problems seen:**
  - **All 3:** Harsh flat-shaded faceted polygons (`smooth=()` in `ts_assets.py`), solid opaque dark-navy glass with zero interior visibility (even on the open-sided `Vintage` windshield!), glowing white solid headlight blobs, zero door seams/license plates/wipers.
  - **`Car Compact` (`car-compact.png`) CRITICAL BUG:** The passenger-side wing mirror **floats detached in midair ~30 cm away from the car** with no stalk connecting it to the A-pillar/door!
  - **`Car Retro Wagon` (`car-retro-wagon.png`) CRITICAL BUG:** Headlights protrude straight out sideways from the fenders like floating white marshmallows; front bumper floats cleanly away from the valence.
  - **`Car Vintage` (`car-vintage.png`):** Charming Model-T silhouette, but faceted curved fenders/canopy/seats, opaque windshield, flat glowing white headlight discs, and visually out-of-era if mixed at equal frequency with modern traffic.
- **R36 (P0) — Fix floating mirrors/headlights, enable auto-smooth normals, and add glass/detail on Compact, Retro Wagon, and Vintage (`ts_assets.py`, `export_ts_assets.ts` / `threejs-vehicles`).**
  - Enable `Smooth by Angle` (`40°`) + `WeightedNormal` on all car body/fender/wheel meshes immediately (R7).
  - Fix `Compact` wing mirror attachment (anchor both mirrors to the door/A-pillar with stalks) and fix `Retro Wagon` headlight housing seating + bumper brackets so nothing floats.
  - Replace opaque dark glass on all three with transparent Fresnel glass (especially critical on `Vintage`'s open windshield!) over dark interior cabins; replace glowing white headlight slabs with recessed reflector bowls behind clear glass lenses; add grille mesh/emblem, door seams, and license plates. Lower spawn weight of `Vintage` so it reads as an occasional classic car rather than 1 in 8 parked cars.

---

### TS Tractors (3 models)

#### 26. Tractor Cab, Tractor Plough, Tractor Hay (`tractor-cab.png`, `tractor-plough.png`, `tractor-hay.png`)
- **Problems seen:**
  - **CRITICAL MISSING-IMPLEMENT BUG:** `Tractor Plough` (`implement: 'plough'`) has **NO plough** (only a tiny rear hitch stub), and `Tractor Hay` (`implement: 'trailer', load: 'hay'`) has **NO trailer and NO hay load**!
  - **Flat-shaded faceted geometry (`smooth=()`):** Hood, arched fenders, exhaust stack, fuel tank, and tire sidewalls all show harsh flat polygon facets.
  - **Opaque black cab glass** (zero interior seat/console/steering wheel visible in Cab tractors); glowing white/yellow flat polygons for headlights and roof beacon; overly shiny spotless toy paint (`coat=0.8`) with zero mud/dust on tires and undercarriage; missing boarding steps, handrails, radiator mesh, and hydraulic hoses.
- **R37 (P1) — Tractor smooth normals, missing plough/hay-trailer implements, cab interiors, and farm dirt (`ts_assets.py`, `export_ts_assets.ts` / `threejs-vehicles`).**
  - Investigate and fix `export_ts_assets.ts` / `threejs-vehicles` so `Tractor Plough` actually exports its 3-point-hitch multi-bottom moldboard plough and `Tractor Hay` exports its flatbed farm trailer loaded with textured hay bales.
  - Enable `Smooth by Angle` (`38°`) on all curved tractor parts; replace opaque cab glass with clear Fresnel glass showing the seat, steering column, and control console inside; replace glowing headlight stickers with lens housings.
  - Add realistic farm weathering: matte dust/mud gradient on lower tires, wheel hubs, and fenders (`Roughness = 0.85–0.95`), darkened exhaust soot on the muffler tip, metallic grille mesh, boarding ladder steps, and cab grab handles.

---

### TS Street Props (11) & Rooftop Clutter

#### 27. Traffic Light (Mast) & Traffic Light Post (`prop-traffic-light.png`, `prop-traffic-light-post.png`)
- **Problems seen:**
  - **ALL THREE SIGNAL LIGHTS (red, amber, green) GLOW SIMULTANEOUSLY**, with red blowing out to pastel pink under AgX (`glow_red=10.0`, `glow_amber=0.4`, `glow_green=0.4`).
  - Zero cylindrical sun visors/hoods over the lenses; flat circular stickers on a plain sharp-edged black box; bare untapered pole with zero base flange, anchor bolts, electrical access door, or mast-arm mounting clamps; zero pedestrian signal or street-name sign.
- **R38 (P0) — Traffic light signal state, lens visors, mounting hardware, and pole detail (`ts_assets.py`, `city_street.py`, `export_ts_assets.ts`).**
  - Create distinct signal-state materials (e.g. North-South Green / East-West Red) so ONLY ONE lens per head is illuminated at a time (realistic deep saturated LED red/green with subtle lens fresnel, other two lenses dark smoked glass `Roughness = 0.08`, `Emission = 0.0`).
  - Add cylindrical/tunnel lens visors (`0.18 m` deep) over all 3 lenses, mounting clamp brackets to the mast arm, a tapered galvanized/dark-painted steel pole with octagonal base flange + anchor bolts + electrical handhole plate, and metallic roughness/weathering variation.

#### 28. Stop Sign (`prop-stop-sign.png`)
- **Problems seen:**
  - **CRITICAL BUG:** The white octagonal border rim added by `ts_assets._stop_face()` is **completely invisible on the front** — it sits behind the red face and its circumradius `r * 1.08` equals the red octagon's own circumradius (`r / cos(22.5°) = 1.0824 r`).
  - Uses thin default Blender Bfont instead of bold MUTCD Highway Gothic lettering; bare smooth grey square post (no U-channel perforations or mounting bolts); zero retroreflective micro-roughness or aluminum back-plate detail.
- **R39 (P1) — Fix Stop Sign white border rim, bold MUTCD typography, and U-channel post (`ts_assets.py:_stop_face`).**
  - Place a thin inset white octagonal border ring (`outer = 0.97 * R_circum`, `inner = 0.90 * R_circum`) `0.002 m` IN FRONT of the red face (matching real MUTCD R1-1 proportions), thicken/bold the `"STOP"` font (use Highway Gothic / bold sans-serif), add subtle retroreflective clearcoat sheen (`Roughness = 0.25–0.35`, fine micro-grain bump), and replace the plain square stick with a perforated galvanized steel U-channel post + 2 mounting hex bolts.

#### 29. Hydrant (`prop-hydrant.png`)
- **Problems seen:**
  - Severely faceted low-poly red plastic (`smooth=()`), jagged sawtooth intersection between dome bonnet and barrel, flat cylinder nozzle stubs with zero pentagonal wrench nuts, zero nozzle chains, zero base/bonnet flange bolts, and smooth shiny red paint with zero cast-iron texture or paint wear.
- **R40 (P1) — Hydrant high-res cast-iron silhouette, bolts/chains, and chipped paint PBR (`ts_assets.py` / `threejs-props`).**
  - Increase radial segments (`>= 24`) with smooth normals, add distinct bolted flange rings at base and bonnet, pentagonal operating nut on top and on all 3 nozzle caps, hanging steel retaining chains, and a cast-iron pebble bump + slightly weathered/scuffed fire-hydrant red enamel shader (`Roughness = 0.35–0.65`, subtle dark grime in crevices).

#### 30. Street Lamp (`prop-street-lamp.png`)
- **Problems seen:**
  - Bare skinny faceted grey stick with sharp bend to a tiny flat grey box; zero bolted concrete/cast base flange, zero contoured cobra-head luminaire housing/cooling fins/glass refractor, zero brushed/galvanized metal roughness variation, and daytime emissive glow (`glow_street=4.0`).
- **R41 (P1) — Street Lamp luminaire detail, base hardware, and daytime light shutoff (`ts_assets.py`, `city_street.py`).**
  - Turn off daytime emission on `glow_street` (use clear/frosted prismatic glass lens); add a tapered octagonal/round galvanized pole with bolted transformer base + handhole door, smoothly curved mast arm, sculpted cobra-head housing with ribs + photocell node, and brushed anodized aluminum roughness/weathering. Consider a decorative pedestrian pole variant (`4.5–5.5 m`) for downtown sidewalks.

#### 31. Mailbox (`prop-mailbox.png`)
- **Problems seen:**
  - Flat-shaded faceted dark green half-cylinder on a smooth flat brown 4×4 box post; missing the iconic red outgoing-mail flag, front hinged door lip/latch/handle, mounting cross-brace, house numbers, wood grain on post, and metal weathering.
- **R42 (P2) — Mailbox door, red flag, post brace, and wood/metal PBR (`ts_assets.py` / `threejs-props`).**
  - Enable smooth normals on the arched metal barrel, add recessed hinged front door with handle/lip, red pivoting side flag, diagonal wooden support bracket under the box, subtle house-number decal, weathered painted metal shader (`Roughness = 0.35–0.55`), and wood-grain bump + ground-contact moisture darkening on the 4×4 post.

#### 32. Bench (`prop-bench.png`)
- **Problems seen:**
  - Blocky solid black slab legs instead of cast-iron/tubular frames with armrests; flat uniform untextured brown planks with razor-sharp edges and zero carriage bolts; also **never placed anywhere in the world**.
- **R43 (P2) — Bench cast-iron frame, beveled wood slats, and world placement (`ts_assets.py`, `city_street.py`, `suburbs.py`).**
  - Replace solid block legs with contoured cast-iron/powder-coated steel side frames + armrests and ground anchor feet, bevel the wood slats with weathered cedar/teak wood grain bump + carriage bolt heads, and place benches along downtown sidewalks, bus stops, and parks.

#### 33. Bin (`prop-bin.png`)
- **Problems seen:**
  - Low-poly 12-sided faceted shiny blue cylinder (`smooth=()`) with a solid flat dark cap and **no trash deposit opening**; mysterious tiny nub poking out the lower right side; **never placed anywhere in the world**.
- **R44 (P2) — Bin opening chute, slatted/perforated body, and world placement (`ts_assets.py`, `city_street.py`).**
  - Smooth and refine the cylinder (`>= 24` segs) or build a realistic slatted-steel/perforated municipal litter receptacle with a hooded rain dome + recessed side trash chute opening, dark interior liner, base foot ring, scuffed dark powder-coated metal PBR, and place bins near downtown crosswalks and bus stops.

#### 34. Bus Stop (`prop-bus-stop.png`)
- **Problems seen:**
  - Side and back glazing panels are **opaque flat blue-grey metal/plastic** (looks like a dark booth/stall instead of clear safety glass); sign pole holds a **blank solid red square** (no bus icon, text, or route sign); zero route map/schedule frame, roof fascia/gutter, or concrete pad; **never placed anywhere in the world**.
- **R45 (P2) — Bus Stop clear glass panels, route signage, and avenue/downtown placement (`ts_assets.py`, `city_street.py`, `suburbs.py`).**
  - Convert side/back panels to clear architectural tempered glass (`IOR 1.52`, subtle reflection + aluminum perimeter mullions/clamps), add a framed timetable/ad vitrine box, real bus-stop sign graphic (`BUS` icon + route numbers on reflective aluminum blade), cantilevered dark steel roof fascia with under-canopy light fixture, slatted bench, and place shelters along the downtown street and suburban avenue.

#### 35. Fence Rail & Fence Picket (`prop-fence-rail.png`, `prop-fence-picket.png`)
- **Problems seen:**
  - **Fence Rail:** Perfectly smooth untextured tan cylinders stuck through razor-sharp untextured square posts; zero wood splits/bark/grain, zero silvered weathering, zero soil/grass transition at post bases.
  - **Fence Picket:** Spotless bright white flat square-top sticks (`albedo` too bright) with zero bevels, zero wood grain, zero fasteners, zero bottom dirt splash.
- **R46 (P1) — Weathered wood PBR and organic detailing for rail and picket fences (`ts_assets.py` / `threejs-props`).**
  - Add procedural longitudinal wood-grain bump, subtle weathered silver-brown colour variation per post/rail (so 50 consecutive fence segments along a pasture don't tile identically), slight natural post/rail irregularity, chamfered/dog-eared picket tops + post caps, and subtle z-height mud/grass dirt darkening on the lower `0.25 m`.

#### 36. Rooftop Clutter (`prop-rooftop-clutter.png`)
- **Problems seen:**
  - **Dish:** Literally looks like a **white patio umbrella / mushroom table** (flat horizontal flattened sphere on a straight pole)!
  - **AC:** Toy white cube with 5 black stripes and a flat grey circle on top (no fan grille/blades, roof curb, or conduit).
  - **Skylight:** Solid opaque cyan-blue pyramid with chunky white border.
  - **Vent:** Plain white tube with a dark cone cap (no flashing boot or rain-cap standoffs).
- **R47 (P1) — Rebuild rooftop clutter (`AC`, `Dish`, `Skylight`, `Vent`) to real mechanical detail (`city_street.py:build_clutter`).**
  - **Dish:** Model a real tilted (`35°–45°`) concave parabolic reflector dish (`0.7–0.9 m`), offset LNB feed horn on a forward boom arm, and weighted steel tripod/ballast sled.
  - **AC:** Model a galvanized-steel HVAC condensing unit on a roof curb with recessed top wire-grille cage over 4 angled fan blades, louvered metal side panels, refrigerant copper/insulated lines, and weathered sheet-metal PBR.
  - **Skylight:** Use transparent Fresnel glass (R6) over a dark interior light-well shaft with thin dark-aluminum glazing mullions.
  - **Vent:** Galvanized sheet-metal stack with rubber/lead base flashing cone, crimped seam bands, and 3 standoff struts supporting the rain cap.

---

### Suburban RVs & Props (6 models)

#### 37. RV Motorhome Sand & RV Motorhome White (`rv-motorhome-sand.png`, `rv-motorhome-white.png`)
- **Problems seen:**
  - **CRITICAL WINDSHIELD BUG:** The front windshield prism (`x = 5.37..5.72`) is **completely buried inside the solid opaque nose body** (`x = 5.2..5.75`)! Both motorhomes are blind windowless rectangular bricks!
  - Zero headlights, grille, front/rear bumpers, side mirrors, windshield wipers, wheel-well cutouts (wheels poke underneath a flat box), storage-bay compartment seams, entry steps, awning roller, or rear ladder.
  - Side window is a single continuous cyan ribbon painted on the outside (`y = ±1.28`) with the door outline cutting straight through it; roof AC is a plain white cube.
- **R48 (P0) — Rebuild Class A Motorhomes with visible recessed windshield, wheels/arches, and coach exterior detail (`suburbs.py:rv_models`).**
  - Place a recessed wraparound curved dark-tinted Fresnel windshield proud of the nose cavity with center pillar, wipers, and dim cab interior behind it; add front grille, chrome/composite bumper, headlights, amber roof clearance markers, and extended bus-style side mirrors.
  - Cut wheel wells around realistic multi-lug wheels with chrome simulators/tires, separate individual framed side windows (clear of the entry door!), add lower basement luggage-bay seam lines, entry grab handle + folding step, rolled patio awning along the roofline, sculpted low-profile roof AC shroud + vent fans, and rear taillights/ladder.

#### 38. RV Travel Trailer (`rv-travel-trailer.png`)
- **Problems seen:**
  - Plain sharp-edged white shoebox (`bevel=0.25` was completely clamped by flush side stripes!) sitting on 2 solid black rimless cylinders; **NO door**, **NO wheel wells/fenders**, **NO V-shaped A-frame tongue** (just a single black stick with a plain white cylinder sitting on top), **NO stabilizing jacks**, **NO roof AC/vents**, **NO clearance/tail lights**.
- **R49 (P1) — Rebuild Travel Trailer with rounded coach profile, tandem wheels, door, and proper hitch (`suburbs.py:rv_models`).**
  - Build a real curved-roof travel trailer profile (corrugated aluminum or fiberglass gelcoat siding with subtle panel seams), recessed entry door with window/screen and fold-out steps, individual framed windows, tandem axle wheels inside flared fender wells with alloy rims, proper V-shaped steel A-frame tongue with coupler, hand-crank tongue jack, twin covered propane bottles, roof AC shroud, rolled awning, and marker lights.

#### 39. RV Aluminium Caravan (`rv-aluminium-caravan.png`)
- **Problems seen:**
  - **CRITICAL HITCH BUG:** The hitch tongue (`x = 3.8..5.2`) **floats completely disconnected in midair** in front of the nose!
  - **Silhouette:** Looks like a giant shiny chrome sausage/gas cylinder (`cyl` + 2 spheres) instead of an Airstream-style caravan (flat chassis belly pan, arched upper walls, riveted multi-segment aluminum skin).
  - Flat cyan window rectangle clips awkwardly into the curved wall; wheels are solid black rimless discs; mirror-chrome material (`rough=0.18, metal=1.0`) reflects empty grey ground like liquid mercury.
- **R50 (P1) — Rebuild Aluminium Caravan with true Airstream cross-section, attached hitch, and riveted aluminum shader (`suburbs.py:rv_models`).**
  - Replace the round cylinder with a flat-bottomed, rounded-shoulder Airstream cross-section lofted to curved multi-panel end caps, attach a continuous steel A-frame tongue directly to the chassis frame, add curved wraparound front/rear windows + side awning windows + rounded entry door, wheel-well skirts with chrome-hubcap wheels, roof vents/AC, and a brushed riveted-aluminum PBR shader (`Metallic = 0.92`, `Roughness = 0.22–0.32` with subtle panel-seam bump and rivet rows).

#### 40. Picnic Table (`prop-picnic-table.png`)
- **Problems seen:**
  - Monolithic smooth brown plastic blocks (`p.box` solid tabletop and solid vertical wall legs) — zero individual spaced lumber planks, zero splayed A-frame legs or diagonal cross-braces, zero weathered wood grain/knots/bolts.
- **R51 (P2) — Picnic Table planked construction and A-frame timber joinery (`suburbs.py:picnic_table`).**
  - Construct the tabletop from 5–6 distinct beveled 2×6 planks with `1 cm` gaps, benches from 2 planks each, splayed A-frame 2×6 legs with horizontal seat cleats and diagonal center braces, galvanized carriage bolts, and weathered cedar/pressure-treated pine wood-grain PBR.

#### 41. Cart Corral (`prop-cart-corral.png`)
- **Problems seen:**
  - **CRITICAL BUG:** The 4 overlapping shopping-cart boxes fuse into **one solid floating chrome brick suspended 40 cm above the ground** with zero wheels, zero legs, zero wire basket, and zero handles!
  - Corral frame has only a single top bar on thin posts (no lower bumper rail, no back stop, no `"CART RETURN"` overhead sign, no anchor base plates).
- **R52 (P1) — Cart Corral realistic tubular cage and nested wire shopping carts (`suburbs.py:cart_corral`).**
  - Build the corral with dual upper/lower galvanized steel pipe rails, U-bend end loops, rear wheel-stop bar, bolted base plates, and a double-sided overhead `"CART RETURN"` sign arch.
  - Replace the floating chrome brick with actual nested shopping carts: lower tubular chassis frame on 4 rubber caster wheels touching `z = 0`, tapered open wire-grid basket (or alpha-masked wire mesh), angled plastic child-seat flap, and coloured ergonomic push handles.

---

### Rural Livestock (6 models)

#### 42. Cow Holstein & Cow Brown (`livestock-cow-holstein.png`, `livestock-cow-brown.png`)
- **Problems seen:**
  - **Literal Minecraft box cows:** Razor-sharp rectangular prism body (`bevel` clamped by intersecting spots/legs), boxy cube head, pink cube snout with 2 black dots, 4 rigid vertical cylinder peg legs, and bulging flat black icosphere pancakes stuck onto the Holstein's sides! Zero organic anatomy (neck, brisket, spine/hips, leg joints, ears, udder/tail detail) and zero hide/hair shader.
- **R53 (P0) — Replace boxy cows with organic low-to-mid-poly sculpted cattle meshes and procedural hide shaders (`rural.py:cow`).**
  - Replace the box primitives with a proper smooth-shaded organic quadruped mesh (subdivision-smoothed lofted torso with shoulders/ribcage/pelvis/dewlap, angled muscular neck, tapered muzzle/jaw, curved ears and horns, articulated front/hind legs with knees/hocks/fetlocks and split hooves, hanging tail with tuft, subtle head/grazing pose variants).
  - Replace floating black pancake spheres with a seamless procedural Holstein coat shader (`ShaderNodeTexNoise` / `Voronoi` thresholded with soft hair-edge feathering + fine short-hair bump, `Roughness = 0.72–0.85`, subtle dust on lower legs; reddish-brown/Hereford coat variation for brown cows).

#### 43. Sheep (`livestock-sheep.png`)
- **Problems seen:**
  - Cartoon bubble-cloud snowman (9 overlapping faceted icospheres) perched on 4 thin smooth dark straight sticks (no joints/hooves), faceted black egg head with a faceted white diamond lump on top, zero fleece texture/subsurface.
- **R54 (P1) — Replace bubble-cluster sheep with organic woolly body mesh and fleece shader (`rural.py:sheep`).**
  - Build a unified subdivision-smoothed organic sheep body (barrel fleece torso, tapered dark head with drooping ears/eyes/muzzle, articulated slender legs with hooves, varied grazing/standing poses) shaded with multi-scale curly-fleece bump/normal + soft `Sheen` (`0.5–0.7`) and subtle lanolin/dirt tinting (`off-white` to dusty beige on underside).

#### 44. Pig (`livestock-pig.png`)
- **Problems seen:**
  - Smooth pale-pink balloon piggy-bank (`sphere` + `sphere` + `cyl`), 4 smooth pink peg legs with no trotters/joints, **4 tiny disconnected icosphere beads floating in midair behind its rump** as a "curly tail", flat triangle ears, zero mud/bristle/skin shading.
- **R55 (P1) — Replace balloon pig with organic hog mesh, connected tail, and mud-dusted skin shader (`rural.py:pig`).**
  - Build a smooth-shaded organic pig mesh (tapered snout/jowl, arched back, drooping folded ears, articulated legs ending in dark split trotters, continuous curved tube tail attached to the rump) with realistic pinkish-tan/spotted skin (`Subsurface Weight = 0.15`, fine bristle/pore bump, `Roughness = 0.55–0.75`, and mud splatter on belly/legs matching the pig pen).

#### 45. Chicken White & Chicken Brown (`livestock-chicken-white.png`, `livestock-chicken-brown.png`)
- **Problems seen:**
  - Faceted sphere birds with a **thick flat rectangular paddle box** sticking out the back as a tail, **ZERO wings**, **ZERO feet/toes** (just 2 yellow toothpicks!), tiny 1-pixel eyes, 3 red icosphere blobs for comb, and **1.6× oversized (`0.58 m` tall)**.
- **R56 (P1) — Rescale chickens to `0.35 m` and build organic hen geometry with wings, fanned tail, and feet (`rural.py:chicken`).**
  - Scale hens down to `0.32–0.38 m` tall; model a smooth organic avian body (curved breast, folded side wings with layered feather silhouettes, fanned multi-feather tail instead of a solid box, tapered neck/head, curved beak, sculpted comb/wattle, angled drumsticks/tarsi ending in 3-toed splayed feet resting on `z = 0`, and subtle feather-barb bump/sheen).

---

### Rural Crops (2 models)

#### 46. Corn Stalk (`crop-corn-stalk.png`)
- **Problems seen:**
  - Spindly rigid 6-sided green pole with only 7 flat narrow untextured strips, a weird elongated green **icosphere balloon** ear with a tiny beige sphere "silk", and 5 flat sticks for a tassel. When instanced at `0.60 m` spacing (`world-farm-aerial.png`), fields show sparse stippled moiré over bare dirt.
- **R57 (P1) — Upgrade Corn Stalk geometry, leaf translucency, and field planting density (`rural.py:corn_stalk`, `rural.py:field`).**
  - Model segmented stalks with subtle node rings, `10–14` broader arching V-creased leaves (central pale midrib + wavy margins + translucent backlit leaf shader matching R34, slight dry yellowing on lowest leaves), tapered husk-wrapped ears with drooping fibrous silk strands, and a branched fine-panicled tassel.
  - Tighten in-row `Plant Spacing` from `0.60 m` to `0.24–0.28 m` (with slight random lean/yaw/scale and 4–5 stalk variants) and add raised tilled furrow ridges to the field soil mesh so aerial views read as lush, continuous corn rows without moiré stippling.

#### 47. Wheat Tuft (`crop-wheat-tuft.png`)
- **Problems seen:**
  - **CRITICAL DISCONNECTION BUG:** Several faceted diamond wheat heads **float in midair completely detached from their stems** (`leaf()` ends at `r = 0.2125 h, z = 0.85 h` while `tip` places the head at `r = 0.18 h, z = 0.86 h`, and 2D ribbon stems vanish edge-on!).
  - Each wheat head is a crude 8-sided diamond crystal with zero grain spikelets, zero awns (whiskers), and zero narrow flag leaves; tuft density (12 stems per `0.25 m²`) is far too sparse.
- **R58 (P0) — Fix detached wheat heads, add realistic grain spikes/awns, and densify wheat fields (`rural.py:wheat_tuft`, `rural.py:field`).**
  - Build stems as slim 3-sided curved tubes (never vanishing edge-on) and attach each wheat ear directly to the exact terminal stem vertex with matched tangent orientation.
  - Replace diamond icospheres with multi-segment tapered grain ears (staggered spikelet bump/alpha card + fine translucent awns and slender curling golden flag leaves), pack `28–40` varied stems per clump, and tighten grid spacing to `0.28–0.32 m` with subtle wind-wave flow noise across the field.

---

### Rural Structures (4 models)

#### 48. Silo Concrete & Silo Harvestore (`farm-silo-concrete.png`, `farm-silo-harvestore.png`)
- **Problems seen:**
  - **CRITICAL LADDER-CAGE BUG:** `rural.py:183–185` builds **10 solid flat horizontal shelves** blocking the ladder every `1.2 m` instead of hollow circular safety-cage hoops!
  - **CRITICAL DOME SEAM BUG:** A jagged scalloped wave appears around the top rim of both silos where the icosphere dome (`sub=3`) intersects the 28-sided cylinder at identical radius `2.8 m`.
  - Missing essential real-world silo hardware: vertical unloader discharge chute, forage blower filler pipe, top roof hatch/vent, and concrete foundation pad.
  - Concrete silo lacks stave mortar bump and rust streaks dripping from steel tension hoops; Harvestore silo is overly bright matte-ish blue instead of deep glossy cobalt glass-fused-to-steel bolted sheets with bolt flange rings.
- **R59 (P0) — Fix Silo ladder cage & dome seam, add unloader chute/blower pipe, and upgrade shaders (`rural.py:silo`).**
  - Replace the 10 solid box shelves with open semicircular tubular safety hoops (`radius = 0.38 m`) connected by 3 vertical cage bars so the ladder is actually climbable.
  - Build the dome as a smooth UV hemisphere/lathe sharing the exact 32-vertex circular ring of the cylinder with a flanged overhang drip lip (eliminating the scalloped intersection seam).
  - Add a full-height sheet-metal unloader chute housing the ladder (or flanking it), a `0.22 m` curved galvanized filler/blower pipe sweeping over the dome cap, concrete base ring, and realistic materials: weathered precast concrete staves with vertical rust stains below hoops (`Concrete`) and deep cobalt-navy glass-enamel bolted panels (`Metallic = 0.45, Coat = 0.9, Roughness = 0.18–0.28`, subtle panel-bolt bump) for `Harvestore`.

#### 49. Water Trough (`farm-water-trough.png`)
- **Problems seen:**
  - **CRITICAL BUG:** The steel box is completely **SOLID** up to `z = 0.55` while the water box ends at `z = 0.52`, so **the water is completely sealed inside a solid silver brick**! Zero interior cavity, zero rolled rim, zero corrugated galvanized walls, and zero visible water.
- **R60 (P0) — Hollow out Water Trough with corrugated galvanized walls and realistic water surface (`rural.py:trough`).**
  - Build a true open-topped oval or rectangular trough (4 thin walls `0.03 m` thick + bottom floor + tubular rolled top lip + horizontal corrugated stiffening ribs + float-valve box on one end) in weathered galvanized zinc (`Roughness = 0.35–0.60`, subtle algae/mineral water-line ring inside).
  - Place a rippled clear/slightly murky water plane (`z = 0.46`, `IOR = 1.333`, `Transmission = 0.9`, subtle fine wave bump) visibly inside the open basin.

#### 50. Round Bale (`farm-round-bale.png`)
- **Problems seen:**
  - Smooth, featureless beige 20-sided cylinder (reads like a giant roll of clay or toilet paper) with zero straw fiber relief, zero spiral windrow layers on the flat ends, zero baling twine/net wrap, and rigid geometric symmetry.
- **R61 (P2) — Round Bale organic slumped shape, straw fiber bump, and twine/net wrap (`rural.py:hay_bale`).**
  - Slightly flatten the bottom contact patch (`z = 0`) and apply subtle low-frequency organic displacement so bales look heavy and settled; wrap with 4–6 thin sisal-twine/black-net rings around the circumference.
  - Build a procedural hay shader with radial spiral layers on the flat ends, circumferential straw-fiber anisotropic bump/normal (`Noise` stretched along cylinder circumference/spirals), golden-tan/olive dried-grass colour variation, and optional scattered stray-straw alpha tufts on hero bales.

---

### Roads (3 types)

#### 51. Avenue, Residential Street with Cul-de-Sac, Country Road (`road-avenue.png`, `road-residential-culdesac.png`, `road-country.png`)
- **Problems seen:**
  - **CRITICAL CUL-DE-SAC BUG (`road-residential-culdesac.png`):** The 360° circular concrete sidewalk ring around the bulb **cuts straight across the incoming road mouth**, creating a 15 cm raised concrete wall blocking cars from entering the cul-de-sac!
  - **CRITICAL DASH OVERHANG BUG (`road-avenue.png`, `road-country.png`):** White lane dashes and yellow centre dashes overshoot past both start and end points of the road mesh into empty space (`CurveToPoints` samples at `0` and `L`).
  - **Flat plastic asphalt & sidewalks:** All 3 road kinds use uniform flat medium-grey asphalt (`rough=0.85`, zero aggregate grain, zero wheel-track wear/oil staining, zero crack-seal tar lines, zero slight road crown/camber), pristine unbroken paint stripes, flat olive-green median strip, and world-aligned XY sidewalk slab grids that cut diagonally across curved sidewalks and cul-de-sac rings.
  - **Razor-straight edges:** Country road shoulders (`-0.02 m`) are flat untextured tan ribbons with razor-sharp borders; residential sidewalks lack driveway curb-cut aprons, grass verges, and storm drains.
- **R62 (P0) — Fix cul-de-sac mouth boolean, dash endpoint clipping, curve-aligned sidewalk UVs, and PBR asphalt/shoulder shaders (`roads.py`, `world.py`).**
  - Boolean-subtract the incoming roadway corridor from the cul-de-sac sidewalk `ring` (or sweep an open arc stopping cleanly at the left/right curb tangents with smooth fillet curb returns) so the road flows seamlessly into the bulb.
  - Trim the dash-sampling curve by `2.0 m` at both start and end (using `GeometryNodeTrimCurve` before `GeometryNodeCurveToPoints`) so paint dashes never extend beyond the asphalt.
  - Store spline `factor`/`length` and lateral profile coordinate as UV attributes on swept road/sidewalk meshes so: (a) sidewalk concrete control joints follow the curve tangentially and radially, (b) asphalt has realistic dark worn aggregate PBR (`albedo 0.05–0.08`, fine micro-grain bump, darkened slightly glossier wheel tracks in each lane center, occasional sealed tar cracks, and weathered/chipped thermoplastic lane paint), (c) country road gravel shoulders have irregular rocky gravel bump and a feathered grass-edge blend mask, and (d) subtle `3–4 cm` roadway crown + beveled `15 cm` curbs with gutter pans replace razor-sharp vertical steps.

---

### World Overviews (3 views)

#### 52. World Overview, Downtown Street, Farm Aerial (`world-overview.png`, `world-downtown-street.png`, `world-farm-aerial.png`)
- **Problems seen (composition & world-level integration):**
  - `world-overview.png`: Flat green tabletop ending in a sharp square cliff; RV park looks like a giant sterile crop circle of identical white shoeboxes; subdivisions sit as isolated grey road islands on empty green felt with sparse trees and zero parcel fences/hedges/parks/power lines; supermarkets sit as barren grey rectangles.
  - `world-downtown-street.png`: Flat pastel sky wall; glossy Minecraft-box van and faceted cars dominate the foreground; all 3 traffic-light bulbs lit simultaneously; street trees punch straight through bare concrete with zero tree pits/grates (and low-hanging orchard Apple + forest Cypress look out of place on a city sidewalk); office tower and cinema look toy-like next to realistic trees; zero benches, bins, bus stops, manholes, or curb ramps.
  - `world-farm-aerial.png`: Identical flat green billiard-table lawn across cow/sheep pastures and surrounding countryside; crisp geometric crop rectangles with aerial moiré stippling on corn; missing plough on headland tractor; sparse toy windbreak row; buried barn cupola, lumpy shed/farmhouse roofs, solid metal-brick trough, and Lego cows; RV park sits right against the cow pasture with zero tree buffer.
- **R63 (P1) — World-level realism pass: land-cover zoning, suburban/rural dressing, and downtown streetscape integration (`world.py`, `city_street.py`, `suburbs.py`, `rural.py`).**
  - Integrate R2 (Nishita sky + aerial horizon haze) and R10 (rolling terrain skirt + multi-biome ground masks) so all aerial overviews read like MSFS-2020 photography.
  - **Downtown (`city_street.py`):** Restrict downtown street trees to pruned deciduous urban species (Maple, Oak, Beech, Birch with `2.4 m+` clear trunk height) planted inside recessed soil/grate tree pits; add curb ramps at crosswalks, manhole covers, storm grates, street-name signs, and placed `Bench`, `Bin`, and `Bus Stop` props; ensure street lamps never clip tree canopies.
  - **Suburbs (`suburbs.py`):** Add subtle backyard fences/hedges, denser varied trees/shrubs (`3–6` per lot + wooded buffer belts between subdivisions, supermarkets, and the RV park), reshape the RV park loop into a realistic rounded-rectangle campground road with shade trees between pads, and add parking-lot perimeter curbs/landscaped tree islands/light-pole bases around supermarkets.
  - **Rural (`rural.py`):** Give pastures distinct textured grazing-grass shaders with mud/dirt wear rings around gates and troughs; surround farm fields with multi-row dense windbreaks/hedgerows (varied heights/species); add gravel-to-grass feathered driveway edges, drainage ditches along the country road, and wooden utility poles carrying lines along the road corridor.

---

## Acceptance

- [ ] **R1 (P0):** Cycles final-render path (`--engine`) added and EEVEE raytracing/anti-aliasing hardened (zero jaggies/sparkle/moiré).
- [ ] **R2 (P0):** Physical Nishita sky (or EXR HDRI) + calibrated sun + distant horizon haze replaces flat `Toy Sky`.
- [ ] **R3 (P1):** Daytime emissives disabled on bulbs, shop windows, posters, street lamps, and unlit traffic-signal lenses.
- [ ] **R4 (P0):** `AgX` contrast/exposure calibrated and diffuse albedos brought into physically plausible reflectance ranges.
- [ ] **R5 (P0):** Shared PBR material library in `toon_kit.py` adds procedural bump/normal, roughness maps, AO, and weathering (no camo noise).
- [ ] **R6 (P0):** Architectural Fresnel glazing + dark interior room depth replaces opaque cyan/cream window glass.
- [ ] **R7 (P0):** Auto-smooth normals (`35°–42°`) and PBR micro-detail enabled on all imported TS vehicles and street props.
- [ ] **R8 (P0):** Pitched roof generator fixed (no sawtooth pyramid ridges, no protruding gable spikes, closed T/L/U roofs, eaves/fascia/ridge caps, centered ridge landmarks, realistic shingle/standing-seam/corrugated roof shaders).
- [ ] **R9 (P0):** Wall dressings (rustication, wainscots, clapboards, battens, ribs, bands) automatically cut cleanly around all window/door/garage holes.
- [ ] **R10 (P0):** Undulating terrain + distant horizon skirt + multi-biome ground cover + sidewalk tree pits + unused TS props placed.
- [ ] **R11 (P1):** Real-world scale fixes applied (door heights, garage/fire-bay heights, guard railing heights, mature tree heights `10–18 m`, `0.35 m` chickens, realistic crop spacing).
- [ ] **R12 (P1):** Brownstone doors, bay-window mullions, dark aged brick/sandstone PBR, and roof/flowerbox realism upgraded.
- [ ] **R13 (P1):** Diner doorway band cut, brushed/fluted stainless cladding, interior glazing, and realistic roof sign/exhaust hood added.
- [ ] **R14 (P0):** Bakery de-cartoonized (grounded palette, cupcake removed, turret porthole fixed, clean mansard & awning).
- [ ] **R15 (P1):** Fire Station engine-bay heights raised, entrance badge overlap fixed, hose tower and masonry/roof upgraded.
- [ ] **R16 (P0):** Library ground rustication cut around openings, portico/balcony collision resolved, ribbed oxidized copper dome and fluted columns added.
- [ ] **R17 (P1):** Office Tower curtain-wall glass/interior depth, transparent revolving door, and realistic mechanical roof equipment added.
- [ ] **R18 (P0):** Apartments solid balcony "lid" fixed, open steel fire escape rebuilt, flat-roof water tower detailed, and stucco/shopfront de-cartoonized.
- [ ] **R19 (P0):** Town Hall ground rustication cut around openings, flags cleared from `"CITY HALL"`, detailed clock faces and weathered stone added.
- [ ] **R20 (P1):** Cinema palette grounded, `BIJOU` blade sign cantilevered on front facade, glazed box office and backlit letter-board marquee built.
- [ ] **R21 (P0):** School `stair_tower` wall-gap closed, T-wing gable void closed, clock hands added, and weathered brick/roof applied.
- [ ] **R22 (P0):** Ranch House brick wainscot cut around garage/front doors, roof/shingles fixed, and textured concrete driveway/walkway added.
- [ ] **R23 (P1):** Colonial jagged roof/gable spikes fixed, clapboard bump + classical portico trim + architectural shingles added.
- [ ] **R24 (P0):** Craftsman stone base cut around garage door, authentic porch piers/railings/brackets and roof shingles added.
- [ ] **R25 (P1):** Cape Cod steep continuous gable roof, properly seated full-height dormers, and weathered cedar-shake siding added.
- [ ] **R26 (P0):** Modern Farmhouse L/T gable peaks/spikes fixed, true vertical standing-seam metal roof added, and window frames slimmed.
- [ ] **R27 (P1):** Mid-Century roof overhang corners filled, framed concrete breeze-block screen built, clear glass/walnut PBR and appropriate roof kit added.
- [ ] **R28 (P1):** Supermarket storefront glazing/interior depth, rear loading docks, architectural signage (no sphere apple), and commercial RTUs added.
- [ ] **R29 (P2):** RV Park Office curved log siding/corners, rustic porch/signage, and cabin roof/stone chimney upgraded.
- [ ] **R30 (P0):** Farmhouse clapboards cut around openings, porch railing opened at steps, roof fixed, and weathered deck/clapboard PBR added.
- [ ] **R31 (P0):** Barn vertical battens cut around windows, cupola centered on ridge, icosphere hay removed, and weathered barn wood/corrugated metal added.
- [ ] **R32 (P1):** Machine Shed wall ribs cut around windows, proper man-door added, roof/vents upgraded to corrugated steel and realistic ventilators.
- [ ] **R33 (P1):** Chicken Coop brick-pattern replaced with wood planks, alpha wire mesh added, people door resized, and roof/ridge landmark fixed.
- [ ] **R34 (P0):** TS Trees upgraded with backlit translucent leaf shaders, species-accurate bark bump (incl. Birch lenticels), fuller Birch/Apple crowns, smooth Cypress flare, and mature heights.
- [ ] **R35 (P0):** Boxy cars (`Sedan`, `Hatchback`, `SUV`, `Van`, `Sedan Two`) replaced with sculpted smooth-shaded meshes, proper wheels, clear glass, and automotive clearcoat PBR.
- [ ] **R36 (P0):** Floating mirror (`Compact`) and protruding headlights (`Retro Wagon`) fixed; smooth normals, clear glass (incl. `Vintage`), and detail added.
- [ ] **R37 (P1):** `Tractor Plough` and `Tractor Hay` implements exported and visible; smooth normals, clear cab interiors, and mud/soot weathering added.
- [ ] **R38 (P0):** Traffic light active-phase shading (one lens lit), lens visors, mounting clamps, and flanged pole hardware added.
- [ ] **R39 (P1):** Stop Sign white front border rim fixed, bold MUTCD font applied, and perforated galvanized U-channel post added.
- [ ] **R40 (P1):** Hydrant high-seg smooth cast-iron geometry, bolts/pentagonal nuts/chains, and weathered enamel shader added.
- [ ] **R41 (P1):** Street Lamp daytime glow disabled, luminaire/base hardware modeled, and galvanized metal PBR added.
- [ ] **R42 (P2):** Mailbox smooth barrel, hinged door, red flag, post brace, and wood/metal weathering added.
- [ ] **R43 (P2):** Bench contoured metal frame, beveled wood slats, and world sidewalk placement added.
- [ ] **R44 (P2):** Bin smooth slatted/perforated body with trash chute opening and world sidewalk placement added.
- [ ] **R45 (P2):** Bus Stop clear glass panels, route signage/schedule box, and avenue/downtown placement added.
- [ ] **R46 (P1):** Rail and picket fences upgraded with weathered wood-grain PBR, per-segment variation, and base dirt.
- [ ] **R47 (P1):** Rooftop clutter (`AC`, `Dish`, `Skylight`, `Vent`) rebuilt with tilted parabolic dish + LNB, real HVAC fan grille, transparent skylight, and flashed vent.
- [ ] **R48 (P0):** Class A Motorhomes (`Sand`, `White`) fixed with visible recessed wraparound windshields, separate windows, wheel wells, mirrors, and coach details.
- [ ] **R49 (P1):** Travel Trailer rebuilt with rounded coach profile, entry door, tandem wheels/fenders, V-tongue, and roof AC.
- [ ] **R50 (P1):** Aluminium Caravan rebuilt with flat-bottomed Airstream profile, attached hitch tongue, curved windows, and riveted brushed-aluminum PBR.
- [ ] **R51 (P2):** Picnic Table rebuilt with spaced planks, splayed A-frame legs/braces, and weathered lumber PBR.
- [ ] **R52 (P1):** Cart Corral rebuilt with dual rails, overhead sign, and wheeled open-wire nested shopping carts resting on `z = 0`.
- [ ] **R53 (P0):** Minecraft-box cows replaced with organic smooth-shaded cattle meshes and seamless procedural coat shaders.
- [ ] **R54 (P1):** Bubble-cluster sheep replaced with organic sheep meshes and procedural curly-fleece shader.
- [ ] **R55 (P1):** Balloon pig and floating tail beads replaced with organic hog mesh, connected tail, and mud-dusted skin shader.
- [ ] **R56 (P1):** Oversized sphere chickens rescaled to `0.35 m` with wings, fanned tails, 3-toed feet, and feather shading.
- [ ] **R57 (P1):** Corn stalk upgraded with denser V-creased translucent leaves, detailed ears/tassels, tilled furrows, and `0.25 m` in-row spacing.
- [ ] **R58 (P0):** Detached wheat heads fixed on 3D curved stems, realistic spikelets/awns added, and field density increased.
- [ ] **R59 (P0):** Silo solid ladder shelves replaced with hollow safety hoops, scalloped dome seam fixed, unloader chute/blower pipe added, and concrete/Harvestore shaders upgraded.
- [ ] **R60 (P0):** Water Trough hollowed out with corrugated galvanized walls and visible rippled water surface inside.
- [ ] **R61 (P2):** Round Bale given slumped organic form, twine/net wrap, and spiral straw-fiber bump shader.
- [ ] **R62 (P0):** Cul-de-sac sidewalk wall cut open at road mouth, overshooting lane dashes trimmed, curve-aligned sidewalk UVs added, and realistic asphalt/shoulder PBR applied.
- [ ] **R63 (P1):** World-level dressing applied (urban tree pits & sidewalk furniture, suburban yards/tree buffers/campground layout, rural pastures/hedgerows/ditches/utility poles).
- [ ] **R64 (P0):** No two instances identical: per-instance random tint, roughness and age on buildings, cars, mailboxes, fences and animals (object-info random); small placement jitter (±1–2°, a few cm) on fences, posts, mailboxes and parked cars; varied setbacks and lot orientation.
- [ ] **R65 (P1):** Street clutter: power poles with sagging wires along suburban and country roads, street-name and speed signs, storm drains and manholes in curbs and roads, curbside bins, hedges and fences between yards, garden beds, cars in driveways.
- [ ] **R66 (P1):** Photographic cameras: eye-level (about 1.7 m) shots at 28–50 mm with slight depth of field, subtle vignette, and light grain and chromatic aberration in the compositor; keep the aerials as secondary shots.
- [ ] **R67 (P0):** Scanned CC0 PBR texture sets (albedo, normal, roughness, AO) for brick, siding, shingles, asphalt, concrete, grass, soil and bark, fetched through the repo's `cc0-assets.json` / `scripts/fetch-assets.mjs` convention. Box-mapped in world space, with macro variation so tiling never shows. These are the base layer that R5's procedural detail builds on.

---

## Comments

- **2026-12-06:** Created isolated showcase renderer `scripts/blender/render_assets.py` and rendered 97 images (`1280x960`, EEVEE, neutral studio ground under `city_street.setup_scene()` lighting) to `/tmp/gdshots/assets/`: 22 assembled buildings (10 city, 8 suburban, 4 rural), 22 building module sheets, 6 TS trees, 8 TS cars, 3 TS tractors, 11 TS street props, 1 rooftop clutter sheet, 4 RVs, 2 suburban props (picnic table, cart corral), 6 livestock meshes, 2 crops, 4 farm structures (2 silos, water trough, round bale), 3 road sections (avenue, residential cul-de-sac, country road), and 3 world overviews (`world-overview`, `world-downtown-street`, `world-farm-aerial`). Every image was inspected individually to produce recommendations R1–R63 above.
- **2026-12-06 (Claude):** Merged Claude's independent evaluation (ticket 29 comment, about 2/10 overall). Everything
  it raised is already in R1–R63 except per-instance variation (R64), street clutter (R65), photographic cameras
  (R66) and scanned CC0 texture sets (R67), which are added above. The implementation pass covers R1–R67.
- **2026-12-06 (Claude):** Split on request into one ticket per area, keeping only changes a GLB export of the
  assets retains (geometry, normals, UVs, vertex colours, glTF PBR image textures and KHR extensions):
  common 30 materials and UVs, 31 glass and interiors, 32 roof generator, 33 city modules, 34 suburban modules,
  35 farm buildings and structures, 36 livestock and crops, 37 RVs and props, 38 roads, 39 per-asset GLB export;
  city 01 three.js port; vehicles 01 cars and tractors; props 01 street props, props 02 street clutter;
  trees 01 tree materials and scale.
  **Out of scope, not retained in a GLB (wontfix for this pipeline):** R1 renderer settings, R2 sky and sun,
  R4 colour-management part, R10 terrain and world ground, R63 world dressing and layout, R64 placement-jitter part,
  R65 placement part, R66 cameras. R6's interior parallax becomes real interior geometry (31), and R5's procedural
  detail is baked to textures (30).

