# 60: Downtown sidewalk UVs, rooftop clutter smooth metals, crack-free Roof Tar

**Status:** done
**Blocked by:** none (single Blender agent rule, ticket 29)
**Found:** 2026-12-06, ticket 59 and 57 agent reports, confirmed in coordinator review
**Files:** `scripts/blender/city_street.py`, `scripts/blender/bake.py`

## Problem

- `city_street.py` downtown `sidewalk` mesh (from `GeometryNodeMeshBoolean`) has no `UVMap`, so sidewalks render one flat colour without paving joints.
- `city_street.py:45-52` rooftop clutter still uses old textured `metal` (`AC Grey`, `Clutter Steel Dark`, `Dish Reflector`, `Skylight Frame` should be `painted_metal`; `Clutter Copper Pipe` should be `brushed_metal`). Remaining box of ticket 57.
- `bake.py` `asphalt` archetype still tiles raw `asphalt_02` with its 3 m vertical crack; other callers (`Roof Tar`) inherit it. Ticket 56/59 synthesis (`roads._synthesize_seamless_cc0`) is the fix.

## Acceptance

- [x] Sidewalk has 1:1 metre `UVMap`; paving joints visible in `world-downtown-street`
- [x] Rooftop clutter on smooth archetypes; no 2 m blotches on AC units
- [x] `asphalt` archetype crack-free; `Roof Tar` checked on a flat-roof building
- [x] Before/after renders; GLB round trip; `world.py --seed 3 --check` ok

## Comments

- 2026-12-06: Fixed downtown sidewalk UVs, rooftop clutter smooth metal archetypes, and crack-free `asphalt` archetype baking in `scripts/blender/city_street.py` and `scripts/blender/bake.py`:
  - **Downtown sidewalk UVs (`scripts/blender/city_street.py`):** Stored exact 1:1 metre `UVMap` (`FLOAT2`, `CORNER`) on the `GeometryNodeMeshBoolean` `sidewalk` mesh in `build_street_group()` using face `True Normal` box projection (`(X, Y)` on top/bottom slabs, `(X, Z)` / `(Y, Z)` on vertical curb risers so curb control joints align with the 1.25 m top paving grid and normals stay non-degenerate).
  - **Rooftop clutter smooth metals (`scripts/blender/city_street.py`):** Switched `AC Grey`, `Clutter Steel Dark`, `Dish Reflector`, and `Skylight Frame` from `archetype="metal"` to `archetype="painted_metal"`, and `Clutter Copper Pipe` to `archetype="brushed_metal"` (closes remaining box 1 of ticket 57).
  - **Crack-free `asphalt` archetype (`scripts/blender/bake.py`):** Bumped `BAKE_VERSION` from `3` to `4`, widened `asphalt` default tile to `(6.0, 6.0)` m (`85.3 px/m` at 512 px), added `_synthesize_asphalt_cc0()` reusing `roads._downsample_array` and `roads._synthesize_seamless_cc0` over the crack-free vertical band `x in [205, 585]` of 1024 px CC0 `asphalt_02` (leaving `_load_cc0_set` raw for `roads.py`/`world.py`), and switched `asphalt` weathering in `_procedural_overlay()` to subtle isotropic meso/micro grain (no vertical wall rain streaks).
  - **Verification:**
    - `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --check` -> exited 0 (`check: ok`; 10 city building types, 186 suburban houses, 30 cul-de-sacs, 2 supermarkets, 30 RV pads, 223 parked cars; rural 288,978 corn plants, 78,588 wheat plants).
    - GLB round trips:
      - `downtown-street-piece.glb` (19,182,536 bytes; 2 primitives `Sidewalk` and `GD Road Asphalt Base`, both with `POSITION`, `NORMAL`, `TEXCOORD_0`; 6 images / 6 textures) re-imported into an empty scene and rendered with crisp 1.25 m concrete paving joints, aligned curb joints, and crack-free asphalt.
      - `clutter-ac.glb` (1,095,312 bytes; 6 primitives `Rubber`, `Clutter Steel Dark`, `Skylight Well Dark`, `AC Grey`, `Clutter Copper Pipe`, `Charcoal`, all with `POSITION`, `NORMAL`, `TEXCOORD_0`; 18 images / 18 textures) re-imported into an empty scene and rendered identically with smooth blotch-free painted metal and brushed copper pipe.
  - **Renders (all visually inspected — no crack repeat, no 2 m blotches, no sparkle):**
    - Before:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/before/world-downtown-street.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/before/downtown-sidewalk-closeup.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/before/rooftop-ac-3m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/before/roof-tar-3m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/before/roof-tar-30m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/before/clutter-kit-3m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/before/clutter-ac-closeup.png`
    - After & GLB round trips:
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/after/world-downtown-street.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/after/downtown-sidewalk-closeup.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/after/rooftop-ac-3m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/after/roof-tar-3m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/after/roof-tar-30m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/after/clutter-kit-3m.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/after/clutter-ac-closeup.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/after/downtown-street-glb-roundtrip.png`
      - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/60/after/clutter-ac-glb-roundtrip.png`
  - **Follow-ups:** none.
- 2026-12-06 (coordinator review): accepted (sheet `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/review/r60.png`). Roof Tar crack repeat gone at 3 m and 30 m; AC units and dishes smooth painted metal, no blotches; sidewalk shows concrete grain. Minor, not blocking: AC units and dishes now look factory-clean (could take light grime/edge wear later); sidewalk paving joints are faint at street height.
