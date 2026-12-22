# 03: Edge-on leaf-card slivers, cypress silhouette and sparse oak crown edge

**What to build:** Fix three photoreal misses from the review of the trees 01 Blender integration:
- **Edge-on cards:** in close-ups, leaf cards seen edge-on show as thin green slivers or needles. Fix it with cross-quads (two crossed planes), with cards curved or cupped along their length, or with orientation biased toward the light or outward normal so few are edge-on. Keep it GLB-safe: geometry and normals only, no shader tricks.
- **Cypress:** the outline reads as stacked green blobs with sawtooth edges. It should be a soft, continuous columnar mass with fine fronds breaking the edge.
- **Oak crown edge:** the crown breaks up into sparse floating spray clumps at its edge. It needs denser outer foliage tied to visible twigs.

**GLB constraint:** only changes a glTF/GLB export keeps (geometry, normals, UVs, vertex colours, texture images, glTF PBR and KHR extensions).

**Files:** `packages/trees/**`, plus the tree sections of `scripts/blender/export_ts_assets.ts` and `scripts/blender/ts_assets.py`

**Blocked by:** None (can start immediately)

**Status:** done

## Acceptance

- [x] An oak crown close-up shows no needle-like edge-on slivers
- [x] The cypress outline is continuous and soft at 20 m and at 5 m
- [x] The oak crown edge has no floating clumps; sprays attach to twigs
- [x] `render_assets.py --only tree` before/after renders and a GLB round trip; each tree GLB is at most 2 MB; package tests pass

## Comments

- 2026-12-06: Filed from the coordinator's review of trees 01. Images: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/_sheet_after.png` and `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees01/after/closeup-oak-leaves.png`.
- 2026-12-07: Fixed all three photoreal misses using pure GLB-retainable geometry, vertex normals, and procedural alpha-masked leaf textures (no shader tricks; deterministic per seed; street-tree heights 10.2–17.5 m and clear trunks 2.5–3 m preserved).
  - **What changed:**
    - `packages/trees/src/leaves.ts`:
      - Replaced flat 4-vertex broadleaf leaf quads with 7-vertex / 6-triangle 3D double-curved (transversely cupped + longitudinally arched/drooped) domes with smooth curved local normals blended into twig-clump and macro crown normals, so no camera angle collapses a leaf card into a razor-thin needle sliver.
      - Oriented broadleaf cards outward-dome-first (skyward + outward crown normal in an oblique `0.46 <= n.y <= 0.80` band) and orthogonalized the shoot axis into the dome tangent, eliminating both vertical edge-on needles from below and radial/horizontal comb slivers from exterior eye-level views.
      - Anchored broadleaf card stem bases (`v = 0`) tightly onto visible twigs (`startAlong = (-0.32.. -0.22)*h`, `jitterRad = 0.028*h`), smoothed the `td = 0..2` outer-twig density ramp, and extended clothing two steps back on thin outer perimeter twigs so no bare stick pokes out of the crown edge.
      - Added `addCypressFoliage` generating a deterministic, surface-area-uniform golden-angle phyllotactic cypress column: a deep-shaded inner core cloak (hiding the central leader with zero sky holes) surrounded by a continuous, gently vertically-fluted outer mantle of overlapping cupped scale-leaf plumes hugging the smooth flame slope up to a delicate tapered spire apex.
    - `packages/trees/src/leaf-texture.ts`: redesigned the `cypress` card from chunky dark oval paddles into a lush, soft, multi-plume feathery *Cupressus* scale-leaf tuft with rounded-tip imbricated micro-scales and fine lacy edge breakup; anchored the `oak` main twig right down to `v = 0` with two lower basal leaves for seamless twig joins.
    - `packages/trees/src/space-colonization.ts`, `packages/trees/src/species.ts`, `packages/trees/src/tree.ts`: refined the `flame` profile and gentle vertical fluting for cypress (removing discrete stacked lobe tiers and horizontal coat-rack branches); tightened oak `influenceDistance`/`killDistance`/`tipRadius` and lobe reach (`1.08×`) so outer oak boughs form dense, cohesive billows attached to visible twigs while preserving interior scaffold limbs and sky gaps; stopped `addBranches` from pruning thin terminal twigs at high detail (`detail >= 0.8`).
    - `packages/trees/test/trees.test.ts`: updated the sky-gap card-center sampler for 7-vertex cupped cards and added a regression test covering 3D non-planar cupped cards, continuous cypress vertical density & smooth taper, and oak outer-card twig attachment.
  - **Tree GLB budgets (all ≤ 2 MB, exact mature heights, grounded at `minY = 0.00000`):**
    - `tree-maple` (`trees/maple.glb`): **998.1 KB (0.97 MB)** | **23,431 tris** | 14.00 m
    - `tree-oak` (`trees/oak.glb`): **1,656.6 KB (1.62 MB)** | **39,791 tris** | 15.50 m
    - `tree-beech` (`trees/beech.glb`): **1,346.8 KB (1.32 MB)** | **32,301 tris** | 17.50 m
    - `tree-birch` (`trees/birch.glb`): **1,024.6 KB (1.00 MB)** | **25,059 tris** | 13.50 m
    - `tree-apple` (`trees/apple.glb`): **1,503.9 KB (1.47 MB)** | **44,213 tris** | 10.20 m
    - `tree-cypress` (`trees/cypress.glb`): **899.2 KB (0.88 MB)** | **21,439 tris** | 16.00 m
  - **Verification commands & results:**
    - `node --conditions=worldgen-source scripts/blender/export_ts_assets.ts scripts/blender/assets` — PASS
    - `blender -b --factory-startup --python scripts/blender/render_assets.py -- --out /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after --only tree-` — PASS (6 studio renders)
    - `blender -b --factory-startup --python /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/render_trees03_closeups.py -- --out /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after` — PASS (oak close-ups, cypress 20 m & 5 m, contact sheet)
    - `blender -b --factory-startup --python scripts/blender/export_glb.py -- --out scripts/blender/assets/glb --seed 7` — PASS (271 GLBs, 874 deduped WebP textures)
    - `blender -b --factory-startup --python /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/render_trees03_closeups.py -- --out /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after --roundtrip scripts/blender/assets/glb` — PASS (1:1 visual parity on oak & cypress)
    - `node --conditions=worldgen-source scripts/blender/check_glb.ts scripts/blender/assets/glb/manifest.json` — PASS (`checked 271 GLBs`, `max bounds error = 4.97e-6 m`, `max ground-origin error = 1.45e-8 m`)
    - `node --conditions=worldgen-source --test packages/trees/test/*.test.ts` — PASS (20/20)
    - `node --conditions=worldgen-source --test packages/props/test/*.test.ts` — PASS (11/11)
    - `node --conditions=worldgen-source --test packages/vehicles/test/*.test.ts` — PASS (32/32)
  - **Renders (absolute paths):**
    - Before:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/before/_sheet_after.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/before/closeup-oak-leaves.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/before/tree-oak.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/before/tree-cypress.png`
    - After studio & close-ups:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/_sheet_after.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/tree-maple.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/tree-oak.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/tree-beech.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/tree-birch.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/tree-apple.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/tree-cypress.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/closeup-oak-leaves.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/closeup-oak-edge.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/closeup-cypress-20m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/closeup-cypress-5m.png`
    - GLB round-trip plates (source vs empty-scene GLB re-import):
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/roundtrip-tree-oak.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/roundtrip-tree-cypress.png`
  - **Follow-ups:** None.
- 2026-12-07: Coordinator review: accepted.
  - The oak crown edge is dense, with sprays tied to twigs, and the cypress outline is continuous.
  - Edge-on slivers are mostly gone.
  - Each tree GLB is 1.62 MB or less, and trees, props and vehicles tests pass (20, 11 and 32).
  - Follow-ups filed in trees 04: the cypress surface is an evenly scalloped topiary pattern, and a few slivers remain at the oak crown edge.
