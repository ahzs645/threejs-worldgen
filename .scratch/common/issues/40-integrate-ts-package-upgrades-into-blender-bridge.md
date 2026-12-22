# 40: Integrate the TS package upgrades into the Blender asset bridge

**What to build:** Apply the integration notes from the props, vehicles and trees tickets to the two bridge files in one
pass, so the Blender world and the per-asset GLB export use the upgraded TS geometry.
`scripts/blender/export_ts_assets.ts`:
- export the per-vertex normals and UVs that the packages now produce;
- add the new prop kinds (storm-drain, manhole, street-name-sign, speed-limit-sign, curbside-bin,
  power-pole/transformer, hedge-block, garden-bed; the exact tuples are in props 02's comment);
- pick up the new car, tractor and tree options.

`scripts/blender/ts_assets.py`:
- drop `_stop_face()` (the props package now builds the rim and STOP lettering);
- use custom split normals (or smooth by angle at about 38°);
- update the material table: daytime street-lamp emission 0; constant RGB emission on the signal lenses so the GLB
  `emissiveFactor` keeps its colour; glTF transmission and IOR on glass; new entries for wood, concrete, stone,
  plastic, cable, foliage and soil.

Then regenerate `scripts/blender/assets/ts_assets.json`.

**GLB constraint:** only changes that survive a glTF/GLB export (geometry, normals, UVs, vertex colours, glTF PBR
materials and KHR extensions).

**Files:** `scripts/blender/export_ts_assets.ts`, `scripts/blender/ts_assets.py`

**Blocked by:** None (props 01, props 02, vehicles 01 and trees 01 are done; `ts_assets.py` builds its own materials, so common 30 is not a dependency)

**Status:** done

## Acceptance

- [x] Every integration note in props 01, props 02, vehicles 01 and trees 01 is applied
- [x] `render_assets.py --only prop-`, `--only car-`, `--only tractor-` and `--only tree-` re-rendered; images linked in Comments
- [x] `world.py --seed 3 --check` passes, with the new clutter props available to place later
- [x] A GLB round trip of one prop, one car and one tree keeps its normals, materials and emission colours

## Comments

- 2026-12-06: Filed when props 01 and 02 landed. The three TS tasks were told not to touch the bridge files, so their
  bridge changes land here in one pass. Common 39 (per-asset GLB export) is now also blocked by this ticket.
- 2026-12-06: vehicles 01 and trees 01 landed. Their integration notes (normals, transmission/IOR/clearcoat glass and paint, hay trailer coupling, streetTrees and the PBR texture maps, and the Blender 5.3 Mix-node socket gotcha) are in their ticket comments. The dependency on common 30 was dropped because `ts_assets.py` does not use `toon_kit`.
- 2026-12-06: Applied all integration notes from props 01, props 02, vehicles 01 and trees 01 to `scripts/blender/export_ts_assets.ts` and `scripts/blender/ts_assets.py`, and regenerated `scripts/blender/assets/ts_assets.json`.
  - **`scripts/blender/export_ts_assets.ts`:**
    - Extended `Acc` to transform per-vertex normals via `Matrix3.getNormalMatrix(m)` + axis mapping (`carAxes` / `propAxes`) and emit base64 `normal` (and `uv` for trees & props) across trees, cars, tractors and props.
    - Switched trees to `streetTrees[sp]` (10.2–17.5 m mature heights) at `detail: 0.85` with `height: params.height`, and exported full 512×512 PBR texture sets from `getTreePBRMaterialData()` under `leaves[leafShape]` (albedo, normal, ORM, transmission, transmissionFactor, ior, specularFactor, normalScale, alphaCutoff, diffuseTransmission) and `barks[barkKey]` (albedo, normal, ORM, normalScale), storing `barkKey` on each tree record.
    - Coupled the articulated hay trailer onto `Tractor Hay` (`piece: 'trailer'` shifted along vehicle `+z` by `model.hitch.coupling - (tr.hitch?.kingpin ?? 0)`).
    - Added all 10 new street-clutter prop entries (`Storm Drain`, `Storm Drain Grate`, `Manhole`, `Manhole Utility`, `Street Name Sign`, `Speed Limit Sign`, `Curbside Bin`, `Utility Pole`, `Hedge Block`, `Garden Bed`), mapping painted prop parts to `prop_paint` so road signs keep satin enamel while cars use automotive metallic clearcoat `paint`.
  - **`scripts/blender/ts_assets.py`:**
    - Removed `_stop_face()` and `_white()` (Stop Sign border & lettering now come natively from `threejs-props`).
    - Applied exported custom split normals (`use_smooth = True` + `me.normals_split_custom_set_from_vertices(...)`) after `me.validate()`.
    - Updated `LOOKS` and `material()` for GLB-compatible PBR: `glow_street` emission `0.0`; constant RGB emission on `glow_red` `(0.95, 0.06, 0.03)`, `glow_amber` `(0.98, 0.48, 0.02)`, `glow_green` `(0.04, 0.85, 0.28)`; transmissive Fresnel `glass` (`Transmission Weight = 0.78`, `IOR = 1.52`, `Roughness = 0.04`, `Coat Weight = 0.8`, `surface_render_method = "BLENDED"`, `use_raytrace_refraction = True`); automotive `paint` (`Roughness = 0.22`, `Metallic = 0.45`, `Coat Weight = 1.0`, `Coat Roughness = 0.04`) and satin `prop_paint`; added `wood`, `concrete`, `stone`, `adobe`, `hay`, `plastic`, `cable`, `foliage`, `soil`, `lamp`; updated `fruit` with clearcoat & IOR 1.45.
    - Wired packed species `bark` and `leaf` PBR textures (`sRGB` albedo, `Non-Color` normal/ORM/transmission, `glTF Material Output` `Occlusion`, `ShaderNodeMix` `data_type='RGBA'` using Blender 5.3 socket indices `6`, `7` → `2` with `Factor = 1.0`).
  - **Verification:**
    - `render_assets.py --out /tmp/gdshots/t40 --only <x>` (`tree-`, `tractor-`, `car-`, `prop-`):
      - Trees (6): `/tmp/gdshots/t40/tree-{maple,oak,beech,birch,apple,cypress}.png`
      - Cars (8): `/tmp/gdshots/t40/car-{sedan,hatchback,suv,van,compact,retro-wagon,vintage,sedan-two}.png`
      - Tractors (3): `/tmp/gdshots/t40/tractor-{cab,plough,hay}.png`
      - Props (21 TS + 3 Blender): `/tmp/gdshots/t40/prop-{fence-rail,fence-picket,traffic-light,traffic-light-post,stop-sign,hydrant,street-lamp,bench,bin,mailbox,bus-stop,storm-drain,storm-drain-grate,manhole,manhole-utility,street-name-sign,speed-limit-sign,curbside-bin,utility-pole,hedge-block,garden-bed}.png`
      - Contact sheets: `/tmp/gdshots/t40/sheets/{vehicles,props-01,props-02}.png`
    - GLB round trip (export -> empty scene re-import -> render, report at `/tmp/gdshots/t40/glb/report.json`):
      - Prop (`Traffic Light`, 9,552 tris): `/tmp/gdshots/t40/glb/prop-traffic-light.glb` → `/tmp/gdshots/t40/glb/prop-traffic-light-roundtrip.png` (`NORMAL` + custom normals preserved; `TS glow_red` `emissiveFactor: [1, 0.063, 0.032]`, `emissiveStrength: 9.5`; `TS glass` transmission 0.78, IOR 1.52, clearcoat 0.8).
      - Car (`Car Sedan`, 26,912 tris): `/tmp/gdshots/t40/glb/car-sedan.glb` → `/tmp/gdshots/t40/glb/car-sedan-roundtrip.png` (`NORMAL` + custom normals preserved; `TS paint` clearcoat 1.0 / metallic 0.45 / roughness 0.22; `TS glass` transmission 0.78 / IOR 1.52 / clearcoat 0.8).
      - Tree (`Tree Birch`, 15,464 tris, 7 embedded PNGs): `/tmp/gdshots/t40/glb/tree-birch.glb` → `/tmp/gdshots/t40/glb/tree-birch-roundtrip.png` (`NORMAL` + custom normals preserved; `TS bark birch` albedo/normal/ORM; `TS leaf birch` `alphaMode: MASK`, `doubleSided: true`, albedo/normal/ORM + `KHR_materials_transmission` with `transmissionTexture` & `transmissionFactor: 0.32`, `KHR_materials_ior: 1.45`).
    - `world.py --seed 3 --no-rural --check`: passed (`check: ok`, 186 suburban houses, 223 parked cars).
    - `world.py --seed 3 --check` (with rural): passed (`check: ok`, 6 tractors, 725 fence segments, 45 rural trees).
- 2026-12-06 (coordinator re-review, `renders/review/r40-props.png`): Integration accepted; trees good. Car and street-prop realism is still below the bar, noted on vehicles 01 and props 01.
