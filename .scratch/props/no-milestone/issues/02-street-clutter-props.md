# 02: New street-clutter props

**What to build:** Add the missing street-clutter kinds to threejs-props: storm drain inlet, manhole cover, street-name sign, speed-limit sign, curbside wheeled bin with lid, utility pole with transformer and crossarms (it extends the existing power pole), hedge block and garden bed.

**GLB constraint:** only changes that survive a glTF/GLB export of the asset: mesh geometry, normals, UVs, vertex colours and glTF PBR materials (base colour, metallic-roughness, normal, occlusion and emissive image textures; KHR transmission, IOR, clearcoat, sheen, specular, emissive_strength). Procedural shader nodes must be baked to image textures. No render, lighting, world, layout or camera changes. The source review is ticket 28 (common).

**Files:** `packages/props/src/*`

**Blocked by:** None (can start immediately)

**Status:** done

## Acceptance

- [x] R65 (asset part): every new kind in the props catalogue with variants and tests
- [x] Each kind is exported through `export_ts_assets.ts` and visible in `render_assets.py`
- [x] Re-rendered with `scripts/blender/render_assets.py --only <asset>`, and the before/after images are linked in Comments
- [x] A GLB export round trip (export, re-import into an empty scene) shows the same look

## Comments

- 2026-12-06: Split from ticket 28 (common) on request: one ticket per area, GLB-retainable changes only.
- 2026-12-06: Implemented all 8 street-clutter items (7 new `PropKind`s + extended `power-pole`) in `packages/props/` (`src/catalog.ts`, `src/geometry.ts`, `src/materials.ts`, `src/assets.ts`, `test/props.test.ts`):
  - `storm-drain` (`variants: ['curb', 'grate']`): combined curb-throat catch basin + gutter grate inlet, and flush roadway square cast-iron grate with dark interior pit & corner bolts.
  - `manhole` (`variants: ['iron', 'utility']`): round cast-iron sewer/storm cover with asphalt halo, seating ring, concentric tread rings, 8 radial lugs & pick holes; rectangular twin-leaf ribbed telecom/electric vault cover.
  - `street-name-sign` (`variants: ['cross', 'single']`): galvanized post with footing & finial, cast-aluminum cross-piece clamps, double-sided bordered aluminum blades with raised geometric street names (`MAIN ST`, `OAK AVE`, `ELM RD`, etc.); also shared by `sign/name`.
  - `speed-limit-sign` (`variants: ['25', '35', '45', '55']`): perforated galvanized `u-channel` post with mounting bolts, aluminum backplate, MUTCD R2-1 white face with inset black border and bold geometric `SPEED / LIMIT / <N>` legend; also shared by `sign/speed`.
  - `curbside-bin` (`variants: ['trash', 'recycling', 'compost']`): tapered ribbed HDPE residential cart with overhanging sloped hinged lid, rear push-handle bar, front steel lifter catch bar, steel axle & 2 hubcapped wheels resting on `y = 0`; also shared by `bin/wheelie`.
  - `power-pole` extended (`variants: ['wood', 'concrete', 'transformer']`): upgraded dual crossarms with steel saddle plates, V-braces & tiered porcelain/glass insulators, pole-mounted cylindrical distribution transformer (always on `transformer`, seeded on `wood`/`concrete`) with mounting straps, cooling fins, ribbed HV porcelain bushings, fuse cutout & jumper cables, plus vertical ground conduit & climbing rungs (preserving `attach.length === 3`).
  - `hedge-block` (`variants: ['trimmed', 'natural']`, honours `length`): densely layered organic `foliage` clusters over a shaded woody stem core using new `'foliage'` material (calibrated olive/boxwood greens).
  - `garden-bed` (`variants: ['timber', 'stone', 'brick']`, honours `length`): raised sleeper timber / dry-stack stone / clay brick edging, mounded dark loamy `'soil'` bed, and layered ornamental shrubs, perennials & muted flower clusters (`'foliage'`).
  - **Renders & GLB round-trip proof:**
    - Contact sheet (all new kinds): `/tmp/ts-assets-props/renders/sheet-ticket02.png`
    - Isolated renders: `/tmp/ts-assets-props/renders/ticket02-{storm-drain-curb,storm-drain-grate,manhole-iron,manhole-utility,street-name-sign,speed-limit-sign,curbside-bin,utility-pole-transformer,hedge-block-trimmed,hedge-block-natural,garden-bed-timber,garden-bed-stone}.png`
    - GLB round trip (`/tmp/ts-assets-props/glb/props_roundtrip.glb` re-imported into an empty scene): `/tmp/ts-assets-props/renders/sheet-glb-roundtrip.png`
  - **Integration notes for `scripts/blender/export_ts_assets.ts` and `scripts/blender/ts_assets.py` (not edited here due to file ownership):**
    1. Add these entries to `PROPS` in `scripts/blender/export_ts_assets.ts`:
       ```ts
       ['Storm Drain', 'storm-drain', 'curb', 1],
       ['Storm Drain Grate', 'storm-drain', 'grate', 2],
       ['Manhole', 'manhole', 'iron', 1],
       ['Manhole Utility', 'manhole', 'utility', 2],
       ['Street Name Sign', 'street-name-sign', 'cross', 1],
       ['Speed Limit Sign', 'speed-limit-sign', '35', 1],
       ['Curbside Bin', 'curbside-bin', 'recycling', 1],
       ['Utility Pole', 'power-pole', 'transformer', 1],
       ['Hedge Block', 'hedge-block', 'trimmed', 1, 2.5],
       ['Garden Bed', 'garden-bed', 'stone', 2, 2.4]
       ```
    2. Add `foliage` (`rough=0.72, metal=0, coat=0`) and `soil` (`rough=0.95, metal=0, coat=0`) entries to `LOOKS` in `scripts/blender/ts_assets.py` (alongside the normal-export and material updates noted in ticket 01).
    3. Re-run `node --conditions=worldgen-source scripts/blender/export_ts_assets.ts scripts/blender/assets` and `blender -b --factory-startup --python scripts/blender/render_assets.py -- --only prop-`.
- 2026-12-06: Completed Blender integration, MSFS-2020 photorealism pass, standard + `--closeup` renders, GLB round-trip plates, and GLB pipeline re-export:
  - **Changes made:**
    - `packages/props/src/catalog.ts`: moved `speed-limit-sign` hex mounting bolts out of the lettering into the top/bottom white margins (`cy ± 0.305`), smoothed `curbside-bin` body taper with a molded waist stiffening belt and lid channels, warmed/lifted cast-iron base reflectance and added 16 outer anti-slip checker lugs on `manhole`, recessed the `hedge-block` woody basal stem core inside the foliage volume, and added subtle block-to-block masonry jitter on `garden-bed` stone/brick edging.
    - `scripts/blender/export_ts_assets.ts`: routed all 10 street-clutter props to GLB-surviving PBR materials (`cast_iron`, `bin_plastic`, `bin_rubber`, `ceramic`, `soil`, `foliage_core`, `foliage_card`, `flower_card`, `sign_speed_35`, `sign_street_main`, `sign_street_elm`); replaced smooth `foliage` spheres on `hedge-block` and `garden-bed` with a compact recessed dark-core AO interior + dense two-shell cupped 4-triangle outward-fanned botanical leaf-sprig & blossom cards with outward-blended normals and chlorophyll tonal variation; added crisp planar front/back MUTCD sign-face quads on `speed-limit-sign` and `street-name-sign`; added per-vertex weathering (tyre-polished iron ribs + crevice rust/silt, HDPE grabber-band scuffs & under-lid AO, creosote utility-pole base gradient & transformer lid rain streaks, damp concrete gutter & garden-bed stone base staining).
    - `scripts/blender/ts_assets.py` (prop LOOKS/materials only; vehicle code paths untouched): added packed GLB-surviving 512px PBR texture sets for `cast_iron` (sand-cast micro-pitting, ~20% warm rust oxidation in pits/recesses, strong bare-iron vs matte-rust roughness/metallic contrast), `bin_plastic` (rotational-molded HDPE stipple + localized organic scuffs), `bin_rubber` (matte dusty wheel rubber), `soil` (toroidal shredded dark bark mulch + loamy humus), `foliage_core` (dense overlapping shadowed boxwood leaf-mat), alpha-cutout `MASK` + `doubleSided` 2×-supersampled botanical sprig cards (`foliage_card` with ~64 ovate leaves & twigs, `flower_card` with 5-petal perennial florets, both with RGB alpha-bleed dilation for zero mipmap/WebP edge halos), glazed `ceramic` porcelain look for utility-pole insulators/HV bushings, and 2×-supersampled anti-aliased Highway-Gothic MUTCD sign face textures (`sign_speed_35`, `sign_street_main`, `sign_street_elm`) with subtle retroreflective micro-prism grain.
  - **Verification commands & results:**
    - `node --conditions=worldgen-source scripts/blender/export_ts_assets.ts scripts/blender/assets` — exited 0; all 21 props exported cleanly.
    - `blender -b --factory-startup --python scripts/blender/render_assets.py -- --out /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/before --only prop-hydrant` and `--only prop-bus-stop` and `--only prop-` — 24 baseline renders saved.
    - `blender -b --factory-startup --python scripts/blender/render_assets.py -- --out .../renders/props02/after --only prop-` and `--closeup` — 48 after + closeup renders saved.
    - GLB round-trip & per-prop GLB sizing (via `glb_utils.export_blender_asset_to_glb`, external shared WebP, max 1024px, grounded) + `node --conditions=worldgen-source scripts/blender/check_glb.ts .../glb_props02/manifest.json` — **PASS** (`checked 10 GLBs, 46,004 total rendered tris, 40 unique verified textures, max bounds error = 4.57e-6 m, max ground-origin error = 0.00e+0 m`). Every new prop is well under the 1 MB budget:
      - `Storm Drain`: `87.0 KB`, `1,072 tris` (`max 512px`)
      - `Storm Drain Grate`: `60.7 KB`, `704 tris` (`max 512px`)
      - `Manhole`: `89.0 KB`, `1,608 tris` (`max 512px`)
      - `Manhole Utility`: `36.7 KB`, `432 tris` (`max 512px`)
      - `Street Name Sign`: `99.9 KB`, `2,492 tris` (`max 1024px`)
      - `Speed Limit Sign`: `60.6 KB`, `982 tris` (`max 512px`)
      - `Curbside Bin`: `171.5 KB`, `2,952 tris` (`max 512px`)
      - `Utility Pole`: `628.5 KB`, `16,260 tris` (`max 512px`)
      - `Hedge Block`: `731.2 KB`, `12,146 tris` (`max 512px`, `TS foliage_card` exported as glTF `MASK` + `doubleSided`)
      - `Garden Bed`: `445.1 KB`, `7,356 tris` (`max 512px`, `TS foliage_card` & `TS flower_card` exported as glTF `MASK` + `doubleSided`)
    - `blender -b --factory-startup --python scripts/blender/export_glb.py -- --out scripts/blender/assets/glb --seed 7` + `node --conditions=worldgen-source scripts/blender/check_glb.ts scripts/blender/assets/glb/manifest.json` — **PASS** (`255 GLBs, 22 building types, 3,572,143 total rendered tris, 804 unique verified textures, max bounds error = 4.97e-6 m, max ground-origin error = 1.45e-8 m`).
    - `node --conditions=worldgen-source --test packages/props/test/*.test.ts` — **PASS** (`11/11 pass, 0 fail`).
    - `node --conditions=worldgen-source --test packages/vehicles/test/*.test.ts` — **PASS** (`32/32 pass, 0 fail`).
  - **Renders (absolute paths):**
    - Before baseline & pre-pass renders:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/before/prop-hydrant.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/before/prop-bus-stop.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/before/sheet-before-1.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/before/sheet-before-2.png`
    - After renders (all 10 new props + contact sheets):
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/after/sheet-after-1.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/after/sheet-after-2.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/after/prop-{storm-drain,storm-drain-grate,manhole,manhole-utility,street-name-sign,speed-limit-sign,curbside-bin,utility-pole,hedge-block,garden-bed}.png`
    - Close-ups (`--closeup`):
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/after/sheet-after-closeups.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/after/closeup-prop-{curbside-bin,speed-limit-sign,manhole,hedge-block,garden-bed,street-name-sign,storm-drain,utility-pole}.png`
    - Side-by-side GLB round-trip plates (Source vs GLB re-imported into an empty scene):
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/after/roundtrip-prop-hedge-block.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/after/roundtrip-prop-garden-bed.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/after/roundtrip-prop-manhole.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/after/roundtrip-prop-speed-limit-sign.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/after/roundtrip-prop-curbside-bin.png`
  - **Follow-up (coordinator edit to `scripts/blender/export_glb.py`, not edited here per file ownership):**
    - `scripts/blender/export_glb.py` currently skips the 10 street-clutter props by name via `SKIPPED_TS_PROPS` (lines 76–87), lists them in `SKIPPED_SUMMARY` (lines 103–108), and filters them at lines 420–421. To include all 10 street-clutter GLBs in `scripts/blender/assets/glb/manifest.json`:
      1. Remove `SKIPPED_TS_PROPS` (lines 75–87) and the `props/02` dict entry from `SKIPPED_SUMMARY` (lines 103–108).
      2. Remove `if pname in SKIPPED_TS_PROPS: continue` (lines 420–421) and add the 10 seeds to `ts_prop_seeds` (lines 414–418): `"Storm Drain": 1, "Storm Drain Grate": 2, "Manhole": 1, "Manhole Utility": 2, "Street Name Sign": 1, "Speed Limit Sign": 1, "Curbside Bin": 1, "Utility Pole": 1, "Hedge Block": 1, "Garden Bed": 2`.
      3. Re-run `blender -b --factory-startup --python scripts/blender/export_glb.py -- --out scripts/blender/assets/glb --seed 7` and `node --conditions=worldgen-source scripts/blender/check_glb.ts scripts/blender/assets/glb/manifest.json`.
- 2026-12-06: Coordinator review: accepted.
  - Signs have crisp legends, the cast iron has rust in its recesses, and the storm drains, manholes and utility pole read well.
  - The coordinator removed the props 02 skip list from `export_glb.py` and re-ran the export.
  - Follow-ups in props 03: the bin looks like a toy, and the hedge leaves are oak-sized.
