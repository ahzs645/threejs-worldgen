# 37: RVs, campground and parking props, rooftop clutter

**What to build:** Rebuild the RV models and the small suburban and rooftop props at real detail.

**GLB constraint:** only changes that survive a glTF/GLB export of the asset: mesh geometry, normals, UVs, vertex colours and glTF PBR materials (base colour, metallic-roughness, normal, occlusion and emissive image textures; KHR transmission, IOR, clearcoat, sheen, specular, emissive_strength). Procedural shader nodes must be baked to image textures. No render, lighting, world, layout or camera changes. The source review is ticket 28 (common).

**Files:** `scripts/blender/suburbs.py` (`rv_models`, `picnic_table`, `cart_corral`), `scripts/blender/city_street.py` (`build_clutter`)

**Blocked by:** 30 (materials)

**Status:** done

## Acceptance

- [x] R48 Class A motorhomes (recessed windshield, wheel arches, coach detail)
- [x] R49 Travel trailer (tandem axle, hitch, door)
- [x] R50 Aluminium caravan (true cross-section, riveted panels)
- [x] R51 Picnic table
- [x] R52 Cart corral and shopping carts
- [x] R47 Rooftop AC, dish, skylight and vent
- [x] Re-rendered with `scripts/blender/render_assets.py --only <asset>`, and the before/after images are linked in Comments
- [x] A GLB export round trip (export, re-import into an empty scene) shows the same look

## Comments

- 2026-12-06: Split from ticket 28 (common) on request: one ticket per area, GLB-retainable changes only.
- 2026-12-06: Rebuilt all RV models, suburban props (`scripts/blender/suburbs.py`: `rv_models`, `picnic_table`, `cart_corral`) and rooftop clutter (`scripts/blender/city_street.py`: `build_clutter`) at real-world dimensions using GLB-safe PBR `toon_kit.mat()` materials and instancing-friendly watertight UV-mapped `Part` geometry:
  - **R48 Class A motorhomes (`RV Motorhome Sand`, `RV Motorhome White`):** Sculpted fiberglass front cap with real recessed curved wraparound tinted windshield (A-pillars, rubber gaskets, center mullion, wipers, dark cab interior with dashboard/seats/steering wheel), radiator grille, bumper, non-glowing clear headlight assemblies, amber clearance markers, bus-style side mirrors; recessed dark wheel arches with fender flares, single front wheels and **dual rear wheels** with chrome simulators/lug nuts; body-coloured entry door with window, latch, grab handle, and 2-tier fold-out steps; curb-side and driver-side slide-out rooms with rubber perimeter seams and toppers; individual framed side windows (clear of door), basement luggage-bay doors with latches, patio awning rail with rolled fabric and support arms, twin aerodynamic roof AC shrouds, roof vents, satellite dome, and rear roof access ladder.
  - **R49 Travel trailer (`RV Travel Trailer`):** Lofted rounded aerodynamic coach profile with diamond-plate lower nose rock guard and aluminum perimeter J-rail, steel I-beam chassis with corner stabilizer jacks, tandem axle wheels with alloy rims inside flared dark fenders, entry door with window, grab handle, and 2-tier fold-out steps, front pass-through storage hatch, individual framed windows, patio awning, V-shaped steel A-frame hitch with ball coupler, safety chains, grounded hand-crank tongue jack, twin 20 lb propane tanks + regulator, battery box, roof AC shroud/vents, rear bumper with spare tire, and rear ladder.
  - **R50 Aluminium caravan (`RV Aluminium Caravan`):** True flat-bottomed, rounded-shoulder, arched-crown Airstream cross-section lofted to multi-station bullet nose/tail caps in brushed aircraft aluminum (`rough=0.25, metal=0.92`), geometric circumferential riveted panel lap-seams with physical rivet heads, wraparound beltline rub-rail, curved lower nose rock guards, attached continuous steel A-frame tongue welded directly into the belly chassis with grounded electric tongue jack and aluminum LP shroud, curved 3-panel wraparound front/rear panoramic windows, rounded-top Airstream entry door with retractable step, side awning windows + Zip-Dee awning, tandem wheels with chrome moon hubcaps inside aluminum wheel-well skirts, and low-profile roof AC/vents.
  - **R51 Picnic table (`Picnic Table`):** 5 beveled 2×6 tabletop planks and 2×2 beveled bench planks with 1.2 cm gaps, splayed A-frame 2×6 legs resting flat on `z = 0`, horizontal bench/table cleats, central spine beam with diagonal anti-racking braces, galvanized carriage bolts, and weathered timber PBR.
  - **R52 Cart corral (`Cart Corral`):** Galvanized tubular steel cage with upper/middle/lower rails, curved U-bend end loops, protective green bumper rails, 4 posts per side on bolted square anchor base plates, rear wheel-stop bar/curb, double-sided overhead `"CART RETURN"` sign arch, and 4 realistic nested open-wire shopping carts with 16 caster wheels resting on `z = 0`, tubular chassis/racks, see-through tapered wire baskets, child-seat flaps, and push handles.
  - **R47 Rooftop clutter (`Clutter AC`, `Clutter Vent`, `Clutter Skylight`, `Clutter Dish`):** Galvanized commercial AC condensing unit on isolation rails and roof curb with louvered intakes, recessed top fan well, 4 angled fan blades visible through concentric wire grille, electrical disconnect, and copper/insulated refrigerant lines; galvanized vent stack with flashing apron, tapered rubber boot, stainless clamp, crimped seam bands, 3 standoff struts, and conical rain cap; flashed skylight curb with recessed dark light-well interior, aluminum hip mullions, and transparent Fresnel glass; non-penetrating weighted ballast sled with 2 concrete blocks, tripod mast, 38°-tilted concave parabolic dish shell, and offset LNB feed horn on boom arm.
  - **Before / after renders:**
    - Motorhome Sand: before `/tmp/gdshots/assets/rv-motorhome-sand.png` -> after `/tmp/gdshots/t37/rv-motorhome-sand.png`, GLB round-trip `/tmp/gdshots/t37/rv-motorhome-sand-glb-roundtrip.png` (from `/tmp/gdshots/t37/rv-motorhome-sand.glb`: 17/17 materials with baseColor, metallicRoughness, normal, occlusion textures; 51 embedded images; 1 mesh / 7,960 polys / UVMap preserved identically on re-import).
    - Motorhome White: before `/tmp/gdshots/assets/rv-motorhome-white.png` -> after `/tmp/gdshots/t37/rv-motorhome-white.png`.
    - Travel Trailer: before `/tmp/gdshots/assets/rv-travel-trailer.png` -> after `/tmp/gdshots/t37/rv-travel-trailer.png`.
    - Aluminium Caravan: before `/tmp/gdshots/assets/rv-aluminium-caravan.png` -> after `/tmp/gdshots/t37/rv-aluminium-caravan.png`.
    - Picnic Table: before `/tmp/gdshots/assets/prop-picnic-table.png` -> after `/tmp/gdshots/t37/prop-picnic-table.png`.
    - Cart Corral: before `/tmp/gdshots/assets/prop-cart-corral.png` -> after `/tmp/gdshots/t37/prop-cart-corral.png`.
    - Rooftop Clutter: before `/tmp/gdshots/assets/prop-rooftop-clutter.png` -> after `/tmp/gdshots/t37/prop-rooftop-clutter.png`.
  - **World check:** `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --no-rural --check` passed (`check: ok`; `suburbs: {'houses': 186, 'cul-de-sacs': 30, 'supermarkets': 2, 'rv pads': 30, 'parked cars': 223}`).
- 2026-12-06 (coordinator re-review, `renders/review/r37-38-props-roads.png`, `zoom-rv-road.png`): Geometry accepted (motorhome, trailer, caravan, picnic table, corral). RV body and glass materials fail the bar: follow-up ticket 55.
