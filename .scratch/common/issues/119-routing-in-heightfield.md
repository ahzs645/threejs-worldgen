# 119: Routing in heightfield

**Status:** done
**Blocked by:** None (can start immediately)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Move the flow-routing primitives (fill, flow direction, accumulation, channel extraction) into heightfield. Water re-exports them so nothing downstream changes. This is an expand step: the old exports stay.

## Acceptance

- [x] The routing primitives live in heightfield, with tests
- [x] Water imports from heightfield and re-exports the same names
- [x] No change to water output (existing tests and shots pass)

## Comments

- **2026-12-13** — Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-13** — Done in `3cf1a3ed`.
  - **Moved** from `packages/water/src/hydrology.ts` to `packages/heightfield/src/routing.ts`: `fillDepressions`
    (Priority-Flood, optional ε and sea level), `flowReceivers` (D8) and `flowAccumulation` (area plus topological
    order), with the private `MinHeap`. They are exported from `threejs-heightfield`. Heightfield imports nothing from
    water or biomes.
  - **Water** imports the three functions from `threejs-heightfield` and re-exports them from `hydrology.ts`, so
    `threejs-water` still exports them. Everything else stays in water: `sampleGrid`, `analyzeHydrology`, lakes,
    rivers, modifiers and `hydrologyWaterAt`. Water already depended on `threejs-heightfield`, so `package.json` is
    unchanged. `npm run build` succeeds for both packages. Water's `dist` imports the functions from
    `"threejs-heightfield"` and re-exports them in `index.d.ts`, and heightfield's `dist` loads in Node without the
    source condition. `npm run check:manifests` passes.
  - **Tests.** `packages/heightfield/test/routing.test.ts` has 5 tests:
    - a closed basin fills exactly to its spill level;
    - after an ε-fill every non-outlet cell drains strictly downhill to an outlet;
    - D8 picks the steepest neighbour, with diagonal distances weighted by √2;
    - flow accumulation conserves area;
    - sea cells are outlets and are never filled.

    `packages/water/test/routing-reexport.test.ts` checks that water's three exports are the heightfield functions
    themselves (`===`). The water tests are unchanged and pass. Heightfield and water together pass 108 of 108 tests.
    `tsc --noEmit` passes. Biome reports no new findings; it repeats one existing `noNonNullAssertion` warning in
    water's lake flood.
  - **No output change.** A Node script hashed the output of `computeHydrology` (with the water demo's options),
    `riverModifiers` and the grid arrays on the seed-1 flat world. It used 3 regions and 2 values of `riverArea`, which
    gave 0 to 19 rivers and 0 to 1 lakes. All 6 hashes are identical before and after the move. Shots of
    `water/vanilla/water.html?surface=plane` were taken after "bounded hydrology" ran, with a fixed camera and headless
    WebGPU, one at a time under the GPU lock. The two before shots differ by RMSE 0.0085, because the water is
    animated. The after shot differs from them by 0.0033 and 0.0082, which is within that noise. Lakes, the river and
    the coast look identical. The hashes and shots are kept outside the repo, in the coordinator's `shots/forest-119/`
    directory.
  - **Not done here (still needed for creek tiles, [120](120-creek-tiles.md)).** Some primitives the spec lists do not
    exist yet, so they were not invented in this ticket:
    - the **outlet mask**;
    - the **running-minimum bed with `maxBreach`**;
    - a standalone **channel extraction**. Today rivers are extracted inside water's `analyzeHydrology`, together with
      widths, lakes and smoothing, so that code stayed in water.

    Add the first two to `packages/heightfield/src/routing.ts` next to the moved functions, as
    `research/creeks.md` §6 proposes.
