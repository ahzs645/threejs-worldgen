# 06: Keep the MPM Jelly block in view instead of tumbling down the sloped site

**What to build:** On `mpm.html` / `mpm-r3f.html` the jelly block no longer settles where the camera looks: within ~5 s it tumbles about 11 m downhill, piles against the invisible domain wall and leaves the frame. Keep the bounce-and-settle readable from the default camera.

**Priority:** P1
**Blocked by:** None (can start immediately).
**Status:** ready-for-human

- [x] With default params the jelly lands, bounces and settles inside the default camera view (centroid stays in frame for ≥ 10 s), on both `mpm.html` and `mpm-r3f.html`
- [x] The block does not visibly pile up against the domain boundary
- [ ] `?check` parity and `mpm.test.ts` still pass; fps ≥ 30

## Owned Files
- `example/particles/shared/mpm-scene.ts` (`findSite`, `dropAt`)
- `example/particles/vanilla/mpm.ts`
- `example/particles/react/mpm-r3f.tsx`

## Root Cause
- `findSite` (example/particles/shared/mpm-scene.ts:195) accepts 3–8 m of relief over the 28.8 m domain, so the block lands on a ~11° slope. The CPU `MPMReference` reproduces the same run (centroid x 0 → 11.4 m in 5 s, mean speed rising to 4.6 m/s), and friction 2.0 gives an identical trajectory, so it is scene setup, not a solver or GPU parity bug.
- Raising viscosity (5000–20000) slows it but pushes the dt limit past `maxSubsteps` 8.

## Options
- Lower the accepted relief in `findSite` (flatter pad), or pick the flattest candidate.
- Drop lower / closer to a local minimum, or have the camera target follow the jelly centroid.

## Comments
- **2026-12-08** — Found while verifying particles #01 `?check` (HUD mean 4.36 m/s at t 4.7 s, jelly out of frame).
- **2026-12-08** — Fixed in `findSite` (example/particles/shared/mpm-scene.ts:195): accept only sites with < 1.5 m
  relief over the 28.8 m domain (≲ 3°) instead of 3–8 m. The first match is now (80, 0), 1.41 m relief (1.9°).
  `dropAt`, the camera and both pages are unchanged; `check()` keeps its own slope scene. Measured from the GPU
  particle centroid in headless WebGPU Chrome. Before: drift 12.7 m, out of frame by t ≈ 5 s, 0.71 m from the
  domain wall. After, on `mpm.html` and `mpm-r3f.html` over 11–13 s of sim: drift 0.80–0.98 m, centroid NDC
  ≤ 0.34, ≥ 11.0 m from every wall. `?check` on both pages: max |Δ| GPU vs CPU position 1.22e-6, velocity
  7.93e-6. Particles tests 77/77 (incl. `mpm.test.ts`). Box 3 stays open on fps only: the GPU was at 100 % from
  other agents' headless runs. Back-to-back A/B on `mpm.html` measured HEAD 3–10 rAF fps (HUD 17–19) and the fix
  5–11 (HUD 14–22), so there is no attributable regression, but ≥ 30 fps still needs a check on an idle GPU.
