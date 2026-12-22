# 103: From a globe view, dragging rotates about the planet centre (Google Earth style)

**Status:** in-progress (implemented; needs a hand check in a real GPU browser)
**Blocked by:** none
**Found:** 2026-12-10, user request
**Files:** `packages/biomes/src/controls.ts`, `packages/biomes/test/controls.test.ts`, `example/shared/globe-pivot.ts`, `example/globe-pivot.test.ts`, `example/shared/demo-world.ts`, `example/shared/demo-world-r3f.tsx`

## Problem

Zoomed out to a globe view, dragging swung the camera around a spot on the surface, so the planet slid sideways
across the screen. The user wants the rotation to pivot on the centre of the earth when far out, and on the ground
when close up, so the camera never clips through land. That is how Google Earth behaves.

## Rule

- Close to the ground (altitude, or distance to the focus, under `0.2 × radius`), the controls orbit the point being
  looked at, keeping their existing ground clearance.
- Far out (`1.5 × radius` and up), a drag spins the globe about the planet centre.
- In between, the two blend on `pivotBlend`'s smoothstep. The view never jumps when the pivot moves.

## Design

- **`SurfaceControls` (threejs-biomes):** a left-drag is split by `t = pivotBlend(distance, radius)`. The fraction
  `1 − t` changes azimuth and elevation, which orbits the ground focus. The fraction `t` slides the focus over the
  sphere, which spins the globe. The camera already looked towards the centre as `t` rose. Pan now travels the
  great circle (`globeStep`) instead of stepping along the tangent and snapping back, so long drags from orbit rotate
  correctly.
- **`OrbitControls` in the demo worlds (`createDemoWorld`, `<DemoWorld>`):** `globePivot` moves `controls.target`
  along the view ray. Near the ground it leaves the target alone. Far out it slides the target to the ray's closest
  approach to the planet centre, so OrbitControls orbits and dollies about the centre. Because the target only moves
  along the ray, the view never jumps.

## Acceptance

- [x] `SurfaceControls`: far-out drags spin the globe, close-up drags orbit the ground focus, blended in between
- [x] Demo-world `OrbitControls` (vanilla and R3F) pivot on the planet centre from orbit, and leave the ground pivot alone up close
- [x] Unit tests: `globeStep` follows the great circle, and `globePivot` keeps the view direction, leaves the near pivot alone and reaches the centre from orbit
- [ ] Checked by hand in a real GPU browser: drag from orbit, then zoom in to the ground and drag, with no clipping

## Comments

- 2026-12-10: Implemented. A side effect on the OrbitControls demos: `maxDistance` (350 km) is now measured to a
  pivot near the planet centre, so the farthest zoom-out is about 230 km of altitude instead of 350 km. The whole
  120 km-radius globe still fits on screen; raise `maxDistance` if it feels cramped.
