# 92: Rivers stats do not count creek tiles still to stream

**Status:** needs-triage
**Blocked by:** None (can start immediately)

`RiversStats.pending` counts river tiles waiting to be built. Creek tiles are routed on the worker pool and get their
ribbon mesh only once a tile and its eight neighbours are routed (`Rivers.updateCreeks`). Nothing in the stats says how
many are still to come. `stats.creeks` counts the meshes already built, but there is no total.

So a capture that waits for `pending === 0` can shoot before the creeks arrive. Under machine load this happens often.
In the 147 shots, the same scatter view has a different number of creek meshes from run to run, on `main` as on the
branch:

- `marsh-150m`, R3F WebGL: 7 creek tiles at low load, but 2 (4 s settle) and 3 (20 s settle) at load 40–80. The far
  creeks were missing from the frame.
- `creek-500m`, vanilla WebGPU, on `main`: 4 instead of 7.
- `pond-80m`, vanilla WebGL, on `main`: 6 instead of 9.

(`~/.cache/threejs-worldgen-coord/shots/forest-147/{before,after,r4,r4b}.log`, `"creeks"` in each view's network
stats.)

## Acceptance

- [ ] `RiversStats` reports the creek tiles in range that have no mesh yet (or folds them into `pending`), with the
      field documented
- [ ] A unit test: the count is above zero before the creek tiles are routed and zero once they are built
- [ ] The capture/gate scripts that wait on `pending` wait for creeks as well

## Comments

- **2026-12-14** — Filed by the 147 agent after missing far creeks in R3F WebGL shots turned out to be creeks still
  streaming in.
