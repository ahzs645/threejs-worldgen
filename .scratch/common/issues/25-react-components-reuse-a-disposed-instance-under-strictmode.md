# 25: React components reuse a disposed instance under StrictMode

**What to build:** Several React components build their instance in `useMemo` and dispose it in a separate effect
cleanup. React StrictMode (development) runs effects, their cleanup, then the effects again, so the instance is disposed
and then reused. Move each to the pattern `<Scatter>`, `<Sky>` and (since PR #93) `<Props>` / `<RoadPath>` use: create
and dispose inside one effect, held in state.

**Blocked by:** None (can start immediately).

**Status:** resolved

**Type:** bug

Components with the pattern (`useMemo(() => new …)` plus `useEffect(() => () => x.dispose(), [x])`):

- [x] `packages/vehicles/src/react.tsx`: `<Fleet>`, `<Traffic>`, `<Vehicle>`, `<Exhaust>`
- [x] `packages/sky/src/react.tsx`: stars and meteors
- [x] `packages/weathering/src/react.tsx`: `<Weather>` owned `StateField`, `<Precipitation>`, `<Lightning>`, `<Wildfire>`
- [x] `packages/particles/src/react.tsx`: `<ParticleGrid>`
- [x] `packages/trees/src/react.tsx`: `<Tree>` (same pattern, caught in audit)
- [x] Each R3F demo of those packages renders with `?strict` and no console errors

## Comments

- **2026-11-29** — Found while fixing the same bug in `threejs-props` (ticket 24). Only props was confirmed broken
  (its `dispose()` clears the meshes and `reset()` skips the unchanged layout); the others are listed from the code
  pattern and not yet reproduced, so whether each one visibly breaks depends on what its `dispose()` tears down.
  `example/shared/r3f-shared.tsx` now accepts `?strict` to check.
- **2026-11-30** — Moved every remaining `useMemo`/`useState(() => new …)` + `dispose` component across
  `vehicles`, `sky`, `weathering`, `particles`, and `trees` to create and dispose inside a single `useEffect`
  (or `useInstance` for `<ParticleGrid>`), and added `setSolar(null)` in `<SolarSystem>`'s cleanup. Verified
  in headless Chrome with `?strict` on `vehicles-r3f.html?strict`, `particles-r3f.html?strict`,
  `mpm-lava-r3f.html?strict` (mounts `<Sky>`), and `mpm-water-r3f.html?strict` — all rendered non-blank with 0
  console errors. All 432 tests, typecheck, workspace builds, and Biome checks pass. Closing as resolved.
