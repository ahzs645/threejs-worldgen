# 61: Graph-grammar buildings: untextured roof shell, courtyard preset without courtyard

**Status:** done
**Blocked by:** none
**Found:** 2026-12-06, coordinator review of ticket 44 screenshots
**Files:** `packages/wave-function-collapse/src/grammar/model.ts`, `packages/wave-function-collapse/src/grammar/roof-materials.ts`, `packages/wave-function-collapse/src/grammar/examples.ts`, `packages/wave-function-collapse/src/grammar/grammar-builder.ts`, `packages/wave-function-collapse/test/grammar.test.ts`, `example/wave-function-collapse/vanilla/grammar.ts`

## Problem

- `GraphGrammarModel` shell roofs are flat untextured colours: mansard/hip caps a uniform blue-grey, flat roofs a plain light-grey membrane, stepped-tower decks flat tan. Reads as CG next to the textured tile facades (photorealism bar: MSFS-2020 / NASA photo).
- `courtyard-house` seed 19 stops after 1 derivation step: 4 vertices, 1 face, a plain box with no courtyard.

## Acceptance

- [x] Roof shell uses textured PBR materials (slate/standing-seam for mansard and hip, gravel or membrane matched to the tileset `rflat_s` look for flat roofs), with the `KHR_materials_variants` palettes
- [x] `courtyard-house` gives an inner courtyard on at least 9 of 10 seeds (test)
- [x] Screenshots of all 5 presets via one headless Chrome run; package tests pass

## Comments

- 2026-12-06: Fixed untextured roof shells and courtyard-house inner courtyard derivation.
  - **What changed:**
    - Added procedural band-limited PBR roof & shell materials in `packages/wave-function-collapse/src/grammar/roof-materials.ts` (512×512 cached `DataTexture` sRGB albedo + OpenGL normal + roughness maps, pure TS/Node-safe):
      - Flat roofs & stepped-tower decks: 8 m × 8 m dark low-contrast modified-bitumen / mineral-granule cap-sheet membrane with 1.6 m rolled lap seams, matched to the tileset `rflat_s` look (zero high-frequency speckle, zero tile repeat, zero camo).
      - Mansard & hip roof slopes: 4 m × 4 m architectural coursed slate shingles (`default`, `brownstone`) and standing-seam weathered zinc / dark steel (`limestone`, `industrial`), hooked into all 4 `KHR_materials_variants` palettes (`default`, `brownstone`, `limestone`, `industrial`).
      - Courtyard plaza pavers (6 m × 6 m) and brushed cast-stone parapet trim (4 m × 4 m) calibrated per palette.
    - Updated `packages/wave-function-collapse/src/grammar/model.ts`: fixed the cornice bevel overlap bug (`vol.height - 0.12 + 0.2 + 0.06` previously rose 6 cm above `matRoof`, burying flat roofs & stepped-tower decks under flat `matTrim`), added world-metre slope-aligned UVs to `buildRoofPolyhedronGeometries()`, separated mansard sloped skirt (`matMansard`) from its flat membrane crown (`matRoof`), and applied metric box UVs to parapet walls.
    - Updated `packages/wave-function-collapse/src/grammar/examples.ts` (`buildCourtyardHouseExample` is now a 12-vertex 4-sided enclosed quadrangular courtyard block with a stepped corner introducing both `+90°` and `-90°` exterior turns) and `packages/wave-function-collapse/src/grammar/grammar-builder.ts` (when an example defines an open courtyard/plaza face, start rules preserve an open courtyard instead of collapsing to plain 4-vertex boxes). `courtyard-house` now yields an enclosed 4-sided inner courtyard on 20/20 tested seeds (including seed 19: 7 steps, 24 vertices, 3 faces).
    - Added regression tests in `packages/wave-function-collapse/test/grammar.test.ts` (inner courtyard across seeds 1–10 plus seed 19; textured PBR roof materials, `KHR_materials_variants`, dark low-contrast flat roof stats, and mansard slope UVs).
    - Added `?closeup=mansard` and `?closeup=flat` ~5 m camera presets in `example/wave-function-collapse/vanilla/grammar.ts`.
  - **Verification:**
    - `node --conditions=worldgen-source --test packages/wave-function-collapse/test/*.test.ts`: 78/78 pass (0 fail).
    - `npx tsc --noEmit`: clean (0 errors).
    - `npx biome check packages/wave-function-collapse example/wave-function-collapse`: clean (0 errors; 0 warnings in touched files).
    - Headless Chrome (`/home/alice/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome --headless=new`) single-session run against Vite serving this worktree on port 8461 (port 8460 was held by another worktree's Vite process); real `/assets/wfc/tileset.json` GLBs loaded cleanly with 0 console/page errors; both Chrome and Vite killed on exit.
  - **Renders:**
    - Before (ticket 44 baseline): `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/61/before/` (`01-chamfered-manor-seed7.png` .. `05-stepped-tower-morph-seed3.png`)
    - After:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/61/after/01-chamfered-manor-seed7.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/61/after/02-hex-pavilion-seed11.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/61/after/03-courtyard-house-seed19.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/61/after/04-stepped-tower-seed3.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/61/after/05-floor-plan-seed5.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/61/after/06-closeup-mansard-standing-seam.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/61/after/07-closeup-mansard-slate.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/61/after/08-closeup-flat-roof.png`
  - **Follow-ups:** None.
- 2026-12-06 (coordinator review): accepted (sheet `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/review/r61.png`). Courtyard visible on seed 19; slate, standing-seam and membrane roofs textured, no speckle or repeat. Minor: flat membrane at 5 m is plain grey with faint lap seams; could take subtle ponding stains later.
