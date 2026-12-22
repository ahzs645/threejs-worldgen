# 31: Window glass and interiors that survive GLB

**What to build:** Replace the opaque teal glass. Glass becomes a glTF transmission material (KHR_materials_transmission + IOR) with low roughness, and every opening gets real interior geometry a short way behind the pane: a dark room box with a textured back wall, and random blinds or curtains, plus mullion depth. Storefronts and lobbies get simple interior silhouettes (shelves, counters). This replaces shader parallax, which glTF cannot carry.

**GLB constraint:** only changes that survive a glTF/GLB export of the asset: mesh geometry, normals, UVs, vertex colours and glTF PBR materials (base colour, metallic-roughness, normal, occlusion and emissive image textures; KHR transmission, IOR, clearcoat, sheen, specular, emissive_strength). Procedural shader nodes must be baked to image textures. No render, lighting, world, layout or camera changes. The source review is ticket 28 (common).

**Files:** `scripts/blender/toon_kit.py` (`window()`, `door()`), interior helpers

**Blocked by:** 30: GLB-safe PBR material system (shares `toon_kit.py`)

**Status:** done

## Acceptance

- [x] R6: transmission glass with IOR 1.5 on every window, door light, storefront and curtain wall
- [x] Interior geometry per opening (room box, blinds or curtains, chosen per instance from module variants)
- [x] Storefront and lobby interiors with simple fixtures
- [x] Glass reads as reflective from outside in the round-trip render
- [x] Re-rendered with `scripts/blender/render_assets.py --only <asset>`, and the before/after images are linked in Comments
- [x] A GLB export round trip (export, re-import into an empty scene) shows the same look

## Comments

- 2026-12-06: Split from ticket 28 (common) on request: one ticket per area, GLB-retainable changes only.
- 2026-12-06: Implemented GLB-safe transmissive glass and real low-poly interior geometry in `scripts/blender/toon_kit.py` (all existing call signatures preserved; zero edits to module files):
  - **Transmissive reflective glass (R6):** Upgraded `Window Glass`, `Window Glass Warm`, and `Curtain Glass` in `mat()`, `_tune_surface_params()`, and `palette()` to Principled BSDF `Transmission Weight = 1.0` (`KHR_materials_transmission`), `IOR = 1.5`, low roughness (`0.025–0.03`), high-gloss clearcoat (`Coat Weight = 0.60–0.85`, `Coat Roughness = 0.02`, `KHR_materials_clearcoat`), calibrated glass transmittance tint + glTF `alphaMode: BLEND` coverage (`0.34–0.52`), `use_raytrace_refraction = True`, `use_transparent_shadow = True`, and `surface_render_method = 'BLENDED'` so direct EEVEE renders match glTF re-imports 1:1.
  - **Real low-poly interior geometry (`<= 38` tris/opening, avg `19.0` tris/opening, `0` cell-bounds violations across all 78 glazed modules in 22 building types):**
    - Added `interior_palette()` (256px baked GLB-safe PBR interior wall, wood/tile floor, ceiling, blind, curtain with `KHR_materials_sheen`, shelf, booth, and stocked-goods materials; zero unbaked procedural nodes) and low-poly `Part.quad()`, `Part.sheet()`, and `Part.reveal_liner()` (`bevel=False`).
    - Upgraded `window()` with full-depth recessed mullions, single-sheet transmissive glass, dark curved reveal liners for arches/portholes, and deterministic per-module/per-opening shallow dark room boxes + 5 blind/curtain/roller-shade variants.
    - Upgraded `door()` to cut real glazed door-light openings into solid doors (and proper kickplates/stiles on glazed French/commercial doors) with recessed foyer/vestibule interiors behind them.
    - Added automatic `Part` interception for curtain walls (`Office Tower` staggered per-bay office blinds, acoustic ceiling panels, desks; `Office Tower` lobby columns, reception desk, elevator portal, and revolving-door internal wings), storefronts (`Supermarket` stocked metal gondola aisles + aisle banners; `Diner` red booths, tables, mirror rails; `Bakery`/`Apartments` display counters and stocked shelves), projecting bay/bow windows (`Brownstone`/`Bakery`/`Apartments` cut wall holes + transom rail + bay room + curtains), and surface-mounted glazing (`Supermarket` sliding doors, garage glass lights, dormers, stair tower).
  - **Triangle budget (`world.py --seed 3 --no-rural`):**
    - Buildings: `14,991,422` -> `15,196,846` (`+205,424` tris, `+1.37%`; whole world `29,833,718` -> `30,483,642`, where non-building delta was concurrent prop/road work).
    - Per-module evaluated deltas: `Brownstone Wall` `1,820 -> 1,830` (`+10`), `Office Tower Wall` `576 -> 592` (`+16`), `Office Tower Ground` `952 -> 970` (`+18`), `Supermarket Ground` `1,340 -> 1,368` (`+28`), `Colonial Wall` `3,500 -> 3,510` (`+10`), `Diner Wall` `1,620 -> 1,636` (`+16`).
  - **Before / after renders (`render_assets.py --out /tmp/gdshots/t31`):**
    - Brownstone: before `/tmp/gdshots/t30/city-brownstone.png` -> after `/tmp/gdshots/t31/city-brownstone.png` (`/tmp/gdshots/t31/city-brownstone-modules.png`).
    - Office Tower: before `/tmp/gdshots/assets/city-office-tower.png` -> after `/tmp/gdshots/t31/city-office-tower.png` (`/tmp/gdshots/t31/city-office-tower-modules.png`).
    - Supermarket: before `/tmp/gdshots/assets/suburban-supermarket.png` -> after `/tmp/gdshots/t31/suburban-supermarket.png` (`/tmp/gdshots/t31/suburban-supermarket-modules.png`).
    - Colonial: before `/tmp/gdshots/t30/suburban-colonial.png` -> after `/tmp/gdshots/t31/suburban-colonial.png` (`/tmp/gdshots/t31/suburban-colonial-modules.png`).
    - Diner: before `/tmp/gdshots/t30/city-diner.png` -> after `/tmp/gdshots/t31/city-diner.png` (`/tmp/gdshots/t31/city-diner-modules.png`).
  - **GLB round trip:** Exported `/tmp/gdshots/t31/city-brownstone.glb` (21.77 MB, 90 meshes, 30 materials; `KHR_materials_transmission` `transmissionFactor: 1`, `IOR 1.5`, `KHR_materials_clearcoat`, `KHR_materials_sheen`, `KHR_texture_transform`), re-imported into an empty scene, and rendered `/tmp/gdshots/t31/city-brownstone-glb-roundtrip.png` — visually identical to `/tmp/gdshots/t31/city-brownstone.png` with reflective glass, bay curtains, arched-window depth, and blinds intact.
  - **World check:** `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --no-rural --check` passed (`check: ok`).
- 2026-12-06 (coordinator re-review, current code, `renders/review/r31-32-buildings.png` in the coordinator scratchpad): Accepted. Glass and interiors read correctly; roofs planar with eaves, School T-wing closed.
