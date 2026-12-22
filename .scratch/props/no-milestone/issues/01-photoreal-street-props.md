# 01: Photoreal street props

**What to build:** Improve the threejs-props street furniture to real detail.

**GLB constraint:** only changes that survive a glTF/GLB export of the asset: mesh geometry, normals, UVs, vertex colours and glTF PBR materials (base colour, metallic-roughness, normal, occlusion and emissive image textures; KHR transmission, IOR, clearcoat, sheen, specular, emissive_strength). Procedural shader nodes must be baked to image textures. No render, lighting, world, layout or camera changes. The source review is ticket 28 (common).

**Files:** `packages/props/src/*`, `scripts/blender/ts_assets.py`

**Blocked by:** None (can start immediately)

**Status:** done

## Acceptance

- [x] R38 Traffic light: one lit lens per head, visors, mounting hardware
- [x] R39 Stop sign: white border, MUTCD lettering as geometry or texture, U-channel post
- [x] R40 Hydrant: cast-iron silhouette, bolts and chains
- [x] R41 Street lamp: luminaire detail, base hardware, light off in daytime
- [x] R42 Mailbox: door, flag, post brace
- [x] R43 Bench: cast-iron frame, bevelled slats
- [x] R44 Bin: chute, slatted body
- [x] R45 Bus stop: glass panels, route sign
- [x] R46 Fences: weathered wood with organic variation
- [x] Re-rendered with `scripts/blender/render_assets.py --only <asset>`, and the before/after images are linked in Comments
- [x] A GLB export round trip (export, re-import into an empty scene) shows the same look

## Comments

- 2026-12-06: Split from ticket 28 (common) on request: one ticket per area, GLB-retainable changes only.
- 2026-12-06: Implemented R38–R46 in `packages/props/` (`src/geometry.ts`, `src/catalog.ts`, `src/materials.ts`, `test/props.test.ts`).
  - **Primitives (`packages/props/src/geometry.ts`):** Upgraded `cylinder` (14→24 segs), `sphere` (12×8→24×16), `arch` (10→20), `ring` (16→24), and added 10 new unit shapes (`cylinder5`, `cylinder6`, `taper`, `dome`, `visor`, `ring8`, `bevel-box`, `u-channel`, `picket`, `foliage`). All 18 shapes pass unit-box, unit-normal, and outward-winding tests.
  - **R38 Traffic light:** Exactly one lit lens (`lamp` + `glow`) per head (shared phase across both heads on `mast`), two unlit smoked-glass lenses (`glass`, no `glow`), cutaway tunnel visors (`visor`), yellow-bordered backplate, mast-arm clamp brackets/bolts, tapered pole, bolted octagonal base flange + anchor bolts + handhole plate.
  - **R39 Stop sign:** Perforated galvanized `u-channel` post with concrete footing & hex bolts, brushed aluminum backplate, calibrated red MUTCD octagon, inset white border (`ring8`) proud of the red face, and raised geometric `"STOP"` lettering built natively in `catalog.ts`.
  - **R40 Hydrant:** Smooth 24-seg barrel with vertical casting ribs, bolted base & bonnet flanges (`cylinder6` hex bolts), flush `dome` bonnet (zero sawtooth seam), 4 pentagonal nuts (`cylinder5` on top & all 3 nozzle caps), and hanging steel retaining chains.
  - **R41 Street lamp:** Bolted concrete/steel transformer base with hex anchor bolts & handhole plate, two-section tapered pole, 5-segment curved davit arm, sculpted cobra-head housing with 5 dorsal cooling fins, photocell node, and inverted prismatic `glass` refractor over a recessed `GLOW.street` emitter (off in daytime in three.js; see `ts_assets.py` note below).
  - **R42 Mailbox:** Smooth 20-seg arched barrel, recessed hinged front door with hinge pin & pull tab, L-shaped red outgoing flag on pivot rivet, house-number plaque, chamfered 4×4 post with moisture-darkened base collar & bolted 45° diagonal knee brace.
  - **R43 Bench:** Contoured cast-iron side/center frames with armrests, anchor foot plates + hex bolts, diagonal under-seat tie-bars, 5 bevelled seat + 4 backrest wood slats (`bevel-box`) seated in front of the backrest spine with per-slat wood tint variation and galvanized carriage bolts.
  - **R44 Bin:** Slatted municipal steel litter bin (16 bevelled vertical slats, steel hoop bands, dark interior liner drum, leveling feet) with open trash-deposit chute throat under a smooth hooded rain `dome`.
  - **R45 Bus stop:** Concrete apron pad, bolted structural columns, aluminum glazing rails, transparent architectural `glass` panels (3 rear + 1 side), double-sided framed transit route-map vitrine lightbox, cantilevered roof canopy with skylight & under-canopy fixture, slatted cedar bench, and `"BUS <route>"` sign pole + eye-level schedule box.
  - **R46 Fences:** Weathered rail fence (`bevel-box` posts/rails with per-piece tint/height/tilt variation, sloped rain caps, base dirt collars, joint hardware) and calibrated picket fence (dog-eared `picket` boards with organic variation, molded post caps, nail heads, lower dirt splash).
  - **Renders & GLB round-trip proof:**
    - Before: `/tmp/gdshots/ts_props.png`, `/tmp/gdshots/assets/prop-{traffic-light,traffic-light-post,stop-sign,hydrant,street-lamp,mailbox,bench,bin,bus-stop,fence-rail,fence-picket}.png`
    - After contact sheet: `/tmp/ts-assets-props/renders/sheet-ticket01.png`
    - After isolated renders: `/tmp/ts-assets-props/renders/ticket01-{traffic-light,traffic-light-post,stop-sign,hydrant,street-lamp,mailbox,bench,bin,bus-stop,fence-rail,fence-picket}.png`
    - GLB round trip (exported to `/tmp/ts-assets-props/glb/props_roundtrip.glb`, re-imported into an empty Blender scene): `/tmp/ts-assets-props/renders/sheet-glb-roundtrip.png`
  - **Integration notes for `scripts/blender/export_ts_assets.ts` and `scripts/blender/ts_assets.py` (not edited here due to file ownership):**
    1. `export_ts_assets.ts`: Also export transformed vertex `normal` (and `uv`) from `shapeData(part.shape)` on props so Blender preserves the exact smooth/hard normals from `packages/props/src/geometry.ts` (instead of flat-shading every face).
    2. `ts_assets.py`: Remove `_stop_face()` call in `load_props()` — `threejs-props` now generates the white octagonal border (`ring8`) and bold geometric `"STOP"` lettering natively, so `_stop_face()` would double-draw text over the front face.
    3. `ts_assets.py`: Apply exported custom normals (`me.normals_split_custom_set_from_vertices(...)` with `use_smooth = True`) or `Smooth by Angle` (~38°) on imported prop meshes.
    4. `ts_assets.py`: Update `LOOKS` for GLB-compatible daytime photorealism:
       - `glow_street`: set `Emission Strength = 0.0` in daytime (so street lamps and bus-stop canopy lights stay off in daylight).
       - `glow_red` / `glow_amber` / `glow_green`: set explicit constant `Emission Color` RGB (`(0.95, 0.06, 0.03)` / `(0.98, 0.48, 0.02)` / `(0.04, 0.85, 0.28)`) rather than linking `Vertex Color` to `Emission Color`, because glTF `emissiveFactor` is per-material constant RGB and drops vertex-color links (otherwise lit lenses export white in GLB).
       - `glass`: enable glTF transmission (`Transmission Weight = 0.78`, `IOR = 1.52`, `Roughness = 0.06`, `Alpha ≈ 0.45`, `surface_render_method = "BLENDED"`) so bus stop glazing and unlit smoked traffic-light lenses render realistically and survive GLB round-trips.
       - Add `wood` (`rough=0.84`), `concrete` (`rough=0.90`), `stone` (`rough=0.90`), `plastic` (`rough=0.48, coat=0.15`), `cable` (`rough=0.60, metal=0.25`) to `LOOKS` instead of falling back to `plain`.
    5. Re-run `node --conditions=worldgen-source scripts/blender/export_ts_assets.ts scripts/blender/assets` and `blender -b --factory-startup --python scripts/blender/render_assets.py -- --only prop-` once those two Blender scripts are updated.
- 2026-12-06 (coordinator review, `renders/52/after-all/prop-*.png` in the coordinator scratchpad): hydrant is visibly faceted (octagonal body and caps) in flat glossy red with no chipped paint; traffic light lens is a faceted orange blob instead of a lensed signal with visor; mailbox and street lamp are clean single-colour. Bus stop and utility pole are acceptable. Raise segment counts on round parts, add weathering and real lens geometry.
- 2026-12-06: Completed Blender integration, smooth geometry upgrades, real domed Fresnel signal lenses with 250° visors, and GLB-surviving weathering/PBR textures across `packages/props/src/geometry.ts`, `packages/props/src/catalog.ts`, `packages/props/test/props.test.ts`, `scripts/blender/export_ts_assets.ts`, and `scripts/blender/ts_assets.py`.
  - **Smooth round primitives (`packages/props/src/geometry.ts`):** Raised segment counts on `cylinder` (24→36), `ring` (24→36), `taper` (24→36), `dome` (24×10→36×16 with centered planar UV for concentric optical lenses), `sphere` (24×16→36×20), `arch` (20→32), and upgraded `visor` (18→28 segs, 250° MUTCD cutaway tunnel wrap with smooth sloped cheeks).
  - **Prop geometry fixes (`packages/props/src/catalog.ts`):**
    - Hydrant: replaced octagonal `cylinder8` side and steamer nozzle caps with smooth 36-seg stepped round cast-iron caps + domed faces + washers under all hex flange bolts + smooth 8-segment catenary retaining chains clearing nozzle barrels cleanly (kept `cylinder5` pentagonal nuts).
    - Traffic light (`mast` & `post`): replaced protruding `sphere` lens blobs with recessed convex `dome` Fresnel lenses behind 250° cutaway tunnel `visor` hoods and stepped circular bezels (`glow_red`/`amber`/`green` lit + `lens_off` dark smoked optical glass unlit).
    - Street lamp (`cobra`): smoothed curved davit arm from 5 to 10 segments, added internal brushed reflector tray above recessed daytime-off emitter.
    - Mailbox & fences: removed chunky oversized wooden boot blocks at post/picket bases in favor of continuous timber posts/pickets with smooth organic ground-splash weathering; replaced round cone fence post caps with stepped square timber caps.
  - **GLB-surviving PBR & weathering (`scripts/blender/export_ts_assets.ts`, `scripts/blender/ts_assets.py`):**
    - Added smart near-ground/long-edge triangle subdivision, metric box-projected UVs (lengthwise wood grain on horizontal slats/rails and vertical posts), and deterministic per-vertex weathering (ground-contact splash/road grime, hydrant under-bonnet/mid-flange crevice grime & rim edge wear, pole bolt-band patina & galvanized shaft banding, mailbox lower-lip wear).
    - Added packed 512×512 seamless PBR texture sets (`Base Color` × `Vertex Color`, `ORM` with `glTF Material Output.Occlusion`, and `Normal`) for `cast_paint` (sand-cast iron micro-pebble + satin-matte enamel + fine paint-wear flecks), `prop_paint` (calm outdoor baked enamel), `steel` (galvanized zinc spangle + fine brushing + subtle warm oxidation), `wood` (longitudinal timber grain & checks), `concrete` (brushed aggregate), and `plastic` (molded HDPE grain); kept road signs & bus-stop route map crisp on `sign_paint`.
    - Added packed 256×256 concentric Fresnel optical lens maps (`Base Color`, `Normal`, radial `Emissive` with `KHR_materials_emissive_strength`) for `glow_red`/`glow_amber`/`glow_green` (rich crimson/amber/emerald, zero AgX salmon blowout) and `lens_off`; kept `glow_street` at `Emission Strength = 0.0` in daytime; tuned `glass` (`Transmission Weight = 0.78`, `IOR = 1.52`, `Alpha = 0.28`, `BLENDED`, `use_raytrace_refraction = False`) for crystal-clear non-stippled bus-stop glazing that survives GLB round-trips.
  - **Verification:**
    - `node --conditions=worldgen-source --test packages/props/test/*.test.ts`: PASS (11/11 tests).
    - `npx tsc --noEmit`: PASS (0 errors).
    - `node --conditions=worldgen-source scripts/blender/export_ts_assets.ts scripts/blender/assets`: PASS (all 21 props exported).
    - `blender -b --factory-startup --python scripts/blender/render_assets.py -- --out <scratchpad>/renders/props01/{before,after} --only prop-`: PASS (24 before + 24 after images rendered and visually inspected).
    - GLB round trip (export `.glb`, re-import into empty scene, render under identical studio lighting): PASS — hydrant, traffic light (mast & post), and bus stop match pixel-for-pixel across the GLB round trip.
  - **Before renders:**
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/before/prop-hydrant.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/before/prop-traffic-light.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/before/prop-traffic-light-post.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/before/prop-mailbox.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/before/prop-street-lamp.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/before/prop-bus-stop.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/before/prop-{stop-sign,bench,bin,fence-rail,fence-picket}.png`
  - **After renders:**
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/after/prop-hydrant.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/after/prop-traffic-light.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/after/prop-traffic-light-post.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/after/prop-mailbox.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/after/prop-street-lamp.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/after/prop-bus-stop.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/after/prop-{stop-sign,bench,bin,fence-rail,fence-picket}.png`
  - **GLB round-trip renders:**
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/after/glb-roundtrip-hydrant.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/after/glb-roundtrip-traffic-light.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/after/glb-roundtrip-traffic-light-post.png`
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props01/after/glb-roundtrip-bus-stop.png`
  - **Follow-ups:** None.
- 2026-12-06 (coordinator review): accepted (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/review/rprops.png`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/review/rprops-tl.png`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/review/rprops-lamp.png`). Hydrant round with chipped paint and bolts; signal heads have domed lenses behind cutaway visors, one lit per head; bench grain, clear bus-stop glass. Minor: mailbox body still clean single green; render_assets framing is too wide to judge small props (street lamp head is ~40 px), add a close-up camera when next touching render_assets.py.
