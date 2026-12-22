# 142: `?cam=` and `__DEMO_SHOT__.setCamera` misplace the camera on SurfaceControls pages

**Status:** resolved
**Blocked by:** None (can start immediately)

Found while shooting [common 137](137-far-flora-impostors-read-fuller-than-their-meshes.md). `installDemoShot`'s
`setCamera(pos, target)` (`example/shared/demo-shot.ts`), which `?cam=x,y,z,tx,ty,tz` also goes through, handles
SurfaceControls (the biomes terrain pages, vanilla and R3F) through its `lookAt` branch:
`ctrl.lookAt(target, |pos - target|)`. Two things go wrong there:

- `SurfaceControls.lookAt` takes a planet-centred focus, but `target` is in render space, which is a floating origin
  at the current focus. Any target away from the current focus sends the camera to the wrong place: on
  `biomes/vanilla/terrain.html?clean`, a target 96 m from the start view put the camera under the sea at night
  (`~/.cache/threejs-worldgen-coord/shots/forest-137/r3/after-h-sagebrush-d19.8-t0.png`).
- `pos` only sets the distance: the view direction stays the controls' current azimuth and elevation.

So `?cam=` shots on terrain pages are not reproducible, and the coordinates `getCamera` reports cannot be fed back.
The common 137 probe worked around it by calling `controls.lookAt(renderPos + controls.origin, d, { elevation })`
directly.

## Acceptance

- [x] On a SurfaceControls page, `setCamera(pos, target)` and `?cam=` put the camera at `pos` (render space at call
      time) looking at `target`: focus = `target + origin`, distance = `|pos - target|`, and azimuth/elevation from
      `pos - target` in the local frame at the focus. New `SurfaceControls.lookFrom(position, focus)` (planet-centred)
      does the frame maths; `setCamera` adds the origin and calls it. Tests "sphere/plane: setCamera(pos, target) puts
      the camera at pos looking at a target away from the focus" (`example/demo-shot.test.ts`); headless, 96 m from the
      start focus on both pages: focus off its up 2e-12 m, camera 7e-12 m from `pos - target`, view dot 1.0
      (`shots/common-142/{vanilla,r3f}-away.png`, daylight coast instead of under the sea)
- [x] `getCamera()` then `setCamera(...)` with its output reproduces the view (unit test with a stub world, or a
      headless shot pair). `getCamera` now reports the focus (`[0, 0, 0]`) as the target. Tests "sphere/plane: ?cam=
      from getCamera() on a fresh load reproduces the view"; headless pair (orbit + zoom, `getCamera`, reload with
      `?clean&cam=`): focus 0 m, camera 8e-12 m, rotation 0 on vanilla and R3F
      (`shots/common-142/{vanilla,r3f}-{A,B}.png`, `result.json`)

## Comments

- **2026-12-13** — Filed from common 137 (forest coordinator's delegated agent).
- **2026-12-13** — Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-13** — Resolved (shots under `~/.cache/threejs-worldgen-coord/shots/common-142/`). Also fixed: the R3F
  terrain page applied `?cam=` when its controls mounted, before its initial (coast) view replaced it; it now applies
  the URL view again after that view, so one `?cam=` frames the same shot on both pages (`vanilla-B` vs `r3f-B`
  mean pixel difference 1.3/255). Known limit: `?cam=` is relative to the page's start focus, so a `getCamera()` taken
  after the focus moved (a pan, or a `setCamera` to another target) reproduces in the same session but not from the
  URL on a fresh load.
