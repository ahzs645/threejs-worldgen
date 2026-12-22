# 21: React component nits found while building the R3F sandboxes (#65)

**What to build:** - `usePopulation` recomputes the whole model on every input change, which is slow while dragging a slider. Memoise or debounce inside the hook.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Behaviour described in the imported issue body is implemented

**Type:** task · imported from GitHub

## Imported issue

- Imported from: [#68](https://github.com/AskAlice/threejs-worldgen/issues/68)
- State: OPEN
- Milestone: none
- Labels: bug, ready-for-agent, task, project:threejs-worldgen, package:population, package:props
- Packages: population, props
- Opened: 2026-10-13

- `usePopulation` recomputes the whole model on every input change, which is slow while dragging a slider. Memoise or debounce inside the hook.
- `<Props>` calls `props.reset()` during render instead of in an effect. Move it into an effect.

## Comments

- **2026-11-29** — Fixed in `packages/city/src/react.tsx` and `packages/props/src/react.tsx`:
  - `usePopulation` now tracks the key it was constructed/last applied with (skipping the redundant initial mount `reset`) and debounces `population.reset(input)` (default `150` ms, configurable via optional 3rd argument `debounce`; `0` for immediate).
  - `<Props>` and `<RoadPath>` now call `props.reset(options)` and `path.set(options)` inside `useEffect(..., [instance, key])` instead of during render, which also ensures options are re-applied when the underlying instance is recreated.
- **2026-11-29** — Review of PR #93 (ticket 24): `usePopulation`'s `debounce` now defaults to `0`, so existing callers
  keep the immediate reset; pass `150` for slider-driven settings.
