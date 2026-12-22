# 04: Cypress surface irregularity and residual leaf slivers

**What to build:** Polish left over from the trees 03 review:
- **Cypress:** the column outline is now continuous, but the surface is evenly scalloped, which reads as clipped topiary. Real Italian cypress has irregular vertical flame-like foliage masses, deep dark recesses, a few protruding sprays, and lighter yellow-green tips on the sunlit side. Break the even scallop pattern with seeded variation in mass size and depth.
- **Oak close-up:** a few long, streaky edge-on slivers remain at the crown edge (top right of the close-up from below). Find which cards stay near edge-on and cup or re-orient them.

**GLB constraint:** only changes a glTF/GLB export keeps.

**Files:** `packages/trees/**`

**Blocked by:** None (can start immediately)

**Status:** done

## Acceptance

- [x] The cypress at 20 m and at 5 m shows irregular flame-like masses, with no regular scallop grid
- [x] The oak close-up from below shows no streaky slivers
- [x] `render_assets.py --only tree` before/after renders and a GLB round trip; each tree GLB is at most 2 MB; package tests pass

## Comments

- 2026-12-07: Filed from the coordinator's review of trees 03. Images: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/_sheet_after.png` and `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees03/after/closeup-oak-leaves.png`.
- 2026-12-07: Resolved both polish items using pure GLB-retainable geometry, split normals, UVs, and linear vertex colours (`COLOR_0`), preserving deterministic generation per seed, mature street-tree heights (10.2–17.5 m), and clear trunk heights (2.75–3.0 m).
  - **What changed:**
    - `packages/trees/src/leaves.ts`:
      - Replaced the golden-angle phyllotactic cypress shingle grid in `addCypressFoliage` with a multi-layer organic *Cupressus sempervirens* structure: a deep-shaded cool-green inner core cloak, a continuous recessed valley mantle, ~42 seeded irregular vertical flame-like foliage masses (widely varied heights, widths, radial depths, warmth, and volumetric radial fill so proud flame masses never leave hollow sky gaps in profile), paired protruding fastigiate sprays rooted inside parent flame bellies, and a staggered irregular spire apex.
      - Added per-flame-mass 3D lobe normals (blending local cupped plume, flame-mass spine, and macro column normals), random horizontal UV mirroring (`u -> 1 - u`), and per-vertex `COLOR_0` shading transitioning from deep cool dark recesses to slightly lighter warm yellow-green sunlit tips.
      - Fixed residual streaky edge-on oak leaf slivers by replacing the steep ~50° broadleaf tip-droop hinge (`arch + cup + droop` over `0.5 * h`) with a smooth, gentle 3D saucer cup (`~14–18°` facet slope, zero steep tip curtains) and shifting broadleaf outer-crown normals out of the from-below grazing cone (`0.62 <= n.y <= 0.80` with wider bouquet azimuthal diversity).
    - `packages/trees/src/leaf-texture.ts`: redesigned the `cypress` card from a mirror-symmetric semicircular scallop fan into an asymmetric, flame-tapered cluster of staggered ascending scale-leaf shoots with darker shaded base and fresher tips (`ASPECT.cypress = 0.8`).
    - `packages/trees/src/space-colonization.ts`: tucked interior cypress crown skeleton branches inside `0.42 * crownRadius` so bare woody branch elbows never poke out through deep vertical foliage recesses while leaving trunk flare, buttress, and central leader intact.
    - `packages/trees/test/trees.test.ts`: added `trees 04` regression test verifying seeded cypress radial depth variation, deep dark recesses, lighter warm yellow-green vertex-colour tips, tucked interior cypress branches, and zero oak steep tip curtains or vertical knife-blade cards.
  - **Tree GLB budgets (all ≤ 2 MB, grounded at `minY = 0.00000`):**
    - `tree-maple` (`trees/maple.glb`): **998.1 KB (0.97 MB)** | **23,431 tris**
    - `tree-oak` (`trees/oak.glb`): **1,656.6 KB (1.62 MB)** | **39,791 tris**
    - `tree-beech` (`trees/beech.glb`): **1,346.8 KB (1.32 MB)** | **32,301 tris**
    - `tree-birch` (`trees/birch.glb`): **1,024.6 KB (1.00 MB)** | **25,059 tris**
    - `tree-apple` (`trees/apple.glb`): **1,503.9 KB (1.47 MB)** | **44,213 tris**
    - `tree-cypress` (`trees/cypress.glb`): **876.8 KB (0.86 MB)** | **19,433 tris**
  - **Verification commands & results:**
    - `node --conditions=worldgen-source scripts/blender/export_ts_assets.ts scripts/blender/assets` — PASS
    - `blender -b --factory-startup --python scripts/blender/render_assets.py -- --out /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after --only tree-` — PASS (6 studio renders)
    - `blender -b --factory-startup --python /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/render_trees03_closeups.py -- --out /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after` — PASS (oak close-ups, cypress 20 m & 5 m, contact sheet)
    - `blender -b --factory-startup --python scripts/blender/export_glb.py -- --out scripts/blender/assets/glb --seed 7` — PASS (271 GLBs, 874 deduped WebP textures)
    - `node --conditions=worldgen-source scripts/blender/check_glb.ts scripts/blender/assets/glb/manifest.json` — PASS (`checked 271 GLBs`, `max bounds error = 4.97e-6 m`, `max ground-origin error = 1.45e-8 m`)
    - `blender -b --factory-startup --python /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/render_trees03_closeups.py -- --out /tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after --roundtrip scripts/blender/assets/glb` — PASS (1:1 visual parity on oak & cypress)
    - `node --conditions=worldgen-source --test packages/trees/test/*.test.ts` — PASS (21/21)
    - `node --conditions=worldgen-source --test packages/props/test/*.test.ts` — PASS (11/11)
    - `node --conditions=worldgen-source --test packages/vehicles/test/*.test.ts` — PASS (32/32)
  - **Renders (absolute paths):**
    - Before:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/before/_sheet_after.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/before/tree-cypress.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/before/closeup-cypress-20m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/before/closeup-cypress-5m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/before/closeup-oak-leaves.png`
    - After studio & close-ups:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after/_sheet_after.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after/tree-maple.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after/tree-oak.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after/tree-beech.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after/tree-birch.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after/tree-apple.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after/tree-cypress.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after/closeup-oak-leaves.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after/closeup-oak-edge.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after/closeup-cypress-20m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after/closeup-cypress-5m.png`
    - GLB round-trip plates (source vs empty-scene GLB re-import):
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after/roundtrip-tree-oak.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/trees04/after/roundtrip-tree-cypress.png`
  - **Follow-ups:** None.
- 2026-12-07: Coordinator review: accepted.
  - The cypress reads as irregular flame-like masses at 20 m, with no scallop grid.
  - The oak close-up from below has no streaky slivers.
  - Trees, props and vehicles tests pass (21, 11 and 32). Each tree GLB is 1.62 MB or less.
  - Not blocking: a few ragged card strips hang off the cypress sides at 20 m.
