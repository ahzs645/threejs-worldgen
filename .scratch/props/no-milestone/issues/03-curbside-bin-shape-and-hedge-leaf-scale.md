# 03: Curbside bin shape and hedge leaf scale

**What to build:** Fix two photoreal misses from the props 02 review.
- **Curbside bin:** it reads as a toy. Make it a real wheeled cart: the body tapers to a narrower base, has rounded vertical corners and molded (not boxy) ribs, the lid is thin and sits flush with a small overhang, and the colour is a muted, slightly faded HDPE blue or green, not saturated primary blue.
- **Hedge block and garden bed foliage:** leaf cards show oak-like leaves about 10 cm long. A trimmed hedge should read as dense fine privet or boxwood leaves (2–4 cm) with a clipped flat face. Scale the leaf texture or cards down, and pack them denser.

**GLB constraint:** only changes a glTF/GLB export keeps (geometry, normals, UVs, vertex colours, glTF PBR textures, KHR extensions). No render, lighting or camera changes.

**Files:** `packages/props/src/*`, `scripts/blender/export_ts_assets.ts` and `scripts/blender/ts_assets.py` (prop materials only)

**Blocked by:** None (can start immediately)

**Status:** done

## Acceptance

- [x] Bin silhouette tapers, has rounded corners and a thin flush lid, in muted HDPE colour; close-up passes the photo bar
- [x] Hedge and garden-bed leaves read at 2–4 cm scale; the hedge has a clipped face, not loose oak sprigs
- [x] Before/after `render_assets.py --only` renders and a GLB round trip
- [x] Each prop GLB stays at or under 1 MB; props tests pass

## Comments

- 2026-12-06: Filed from the coordinator's review of props 02. Sheets: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props02/after/sheet-after-2.png`, `sheet-after-closeups.png`.
- 2026-12-06: Fixed curbside bin shape/colour and hedge/garden-bed leaf scale (2 iterations with visual close-up review and GLB round-trip verification):
  - **Changes made:**
    - `packages/props/src/geometry.ts`: added two smooth lofted rounded-rectangle unit primitives (`bin-body` and `bin-lid`) to `SHAPES` with 6-segment rounded vertical corners, authentic base-to-rim taper, lower rear wheel-well recess, subtle smoothly contoured vertical stiffening flutes & waist contour (~6–7 mm relief, zero slab protrusions), recessed front automated-lift pocket, flared top rim collar, and a thin flush-fitting crowned lid (`6.6 cm` total height with `~2 cm` wrap-around skirt and `~1 cm` overhang).
    - `packages/props/src/catalog.ts`: rebuilt `buildCurbsideBin` around `bin-body` + `bin-lid` with flush lid seating, sleek front finger-lift lip, compact rear handle/hinge knuckles, recessed steel catch bar, tucked low front wear skids, and 200 mm rubber-tired wheels nested cleanly into the lower rear wheel-well; calibrated muted sun-weathered HDPE palettes for `recycling` (faded slate-blue `#3c5468`/`#425b70`/`#374d60`), `compost` (muted dark green `#324938`/`#38513e`/`#2d4232`), `trash` (muted charcoal `#3c4045`/`#363a3f`/`#43474c`), and `bin/wheelie`; refined garden-bed flower tuft scale to match small foliage.
    - `packages/props/test/props.test.ts`: added assertions verifying `curbside-bin` variants use `bin-body` + thin `bin-lid` with desaturated HDPE colour (`sat < 0.55`).
    - `scripts/blender/export_ts_assets.ts`: made `curbside-bin` HDPE vertex weathering colour-agnostic (subtle chalky grabber-band scuffs, under-lip shadow AO, sun-faded lid crown); added `emitTrimmedHedge` for manicured `hedge-block` (`trimmed`) with a recessed rounded-top dark-AO `foliage_core` wrapped in dense tangential fine-leaf `foliage_card` shingling across all 5 clipped faces, rounded top shoulders, and 4 vertical corners with `1.8 cm` clip tolerance and grounded foliage skirt; upgraded `emitFoliageCluster` (used by `garden-bed` and `hedge-block/natural`) to use a recessed smooth spherical `foliage_core` (`r = 0.34`, eliminating pointy octahedron facets) plus denser, smaller imbricated fine-leaf cards (`11.5–15.2 cm` cards, `82` per shrub).
    - `scripts/blender/ts_assets.py` (prop materials only; vehicle paths untouched): refined `bin_plastic` to calmer semi-matte HDPE pebble stipple (`rough=0.58`, `coat=0.04`, `nscale=0.14`) with subtle chalky scuffs; deepened `foliage_core` to a dense dark-AO ~2 cm boxwood leaf-mat; rebuilt `foliage_card` with ~52 distinct dark-rimmed smooth ovate 2–3 cm boxwood/privet leaves across 3 tonal depth layers and crisp inter-leaf alpha gaps (eliminating oak-leaf blob fusion); scaled down `flower_card` florets to match fine-leaf perennials.
  - **Verification commands & results:**
    - `node --conditions=worldgen-source scripts/blender/export_ts_assets.ts scripts/blender/assets` — exited 0 (`Curbside Bin`: `5,380 tris`; `Hedge Block`: `7,888 tris`; `Garden Bed`: `9,396 tris`).
    - `blender -b --factory-startup --python scripts/blender/render_assets.py -- --out .../renders/props03/after --only prop-{curbside-bin,hedge-block,garden-bed}` (standard + `--closeup`) — all 6 after renders saved & reviewed across 2 iterations.
    - `blender -b --factory-startup --python scripts/blender/export_glb.py -- --out scripts/blender/assets/glb --seed 7` — exited 0 (`265 GLBs`).
    - `node --conditions=worldgen-source scripts/blender/check_glb.ts scripts/blender/assets/glb/manifest.json` — **PASS** (`265 GLBs, 22 building types, 3,618,357 total rendered tris, 832 unique verified textures, max bounds error = 4.97e-6 m, max ground-origin error = 1.45e-8 m`).
    - Prop GLB sizes (all ≤ 1 MB):
      - `scripts/blender/assets/glb/props/curbside-bin.glb`: `229.5 KB` (`234,968 bytes`)
      - `scripts/blender/assets/glb/props/hedge-block.glb`: `481.5 KB` (`493,076 bytes`)
      - `scripts/blender/assets/glb/props/garden-bed.glb`: `536.8 KB` (`549,700 bytes`)
    - GLB round-trip verification (re-imported exported `.glb` into fresh empty Blender scene, verified `MASK` + `doubleSided` foliage survival and rendered side-by-side against source) — 1:1 visual match across bin, hedge, and garden bed.
    - `node --conditions=worldgen-source --test packages/props/test/*.test.ts` — **PASS** (`11/11 pass, 0 fail`).
    - `node --conditions=worldgen-source --test packages/vehicles/test/*.test.ts` — **PASS** (`32/32 pass, 0 fail`).
  - **Renders (absolute paths):**
    - Before (`props02/after` copies):
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/before/prop-curbside-bin.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/before/closeup-prop-curbside-bin.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/before/prop-hedge-block.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/before/closeup-prop-hedge-block.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/before/prop-garden-bed.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/before/closeup-prop-garden-bed.png`
    - After (individual + before/after comparison sheets):
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/after/prop-curbside-bin.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/after/closeup-prop-curbside-bin.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/after/prop-hedge-block.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/after/closeup-prop-hedge-block.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/after/prop-garden-bed.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/after/closeup-prop-garden-bed.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/after/sheet-before-after-standard.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/after/sheet-before-after-closeup.png`
    - GLB round-trip plates (Source vs GLB re-imported into an empty scene):
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/after/roundtrip-prop-curbside-bin.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/after/roundtrip-prop-hedge-block.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/props03/after/roundtrip-prop-garden-bed.png`
  - **Follow-ups:** None.
- 2026-12-06: Coordinator review: accepted.
  - The hedge reads as a clipped fine-leaf boxwood block, and the garden-bed shrubs have small leaves.
  - The bin is now a tapered cart with rounded corners, a thin flush lid and faded HDPE colour.
  - Props tests pass (11 of 11) and vehicles tests pass (32 of 32).
  - Not blocking: the bin's side panels shade slightly wavy at close range, like dented plastic. Fix it if the bin is ever shown in a hero shot.
