# 90: A straight tone seam crosses the plane terrain at 1-5 km

**Status:** resolved

**Blocked by:** None

On `biomes/vanilla/terrain.html?surface=plane`, aerial views from about 1 to 5 km show a dead-straight line across
open ground where the ground tone steps (lighter on one side). Plane chunks are axis-aligned squares, and the line runs
along a chunk axis for the view's azimuth, so it is probably a chunk or LOD-level boundary where a per-vertex input
(slope, curvature, colour) or a per-chunk uniform differs between the two sides.

- [x] Find which input steps across the line (vertex attribute vs per-chunk uniform vs shadow cascade edge)
- [x] No straight tone step on the plane at 1, 3 and 5 km in a before/after capture

## Comments

- **2026-12-08** — Found while capturing common 05. Visible in both the committed shader and the common 05 change
  (same position in both), e.g. `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-56ba73ef-2d51bb07127840c3/7b3fe1da-e647-4afd-b343-c3f5f0e085bc/scratchpad/shots/cd-side3k.jpg` (camera 3 km from
  the plane origin, azimuth 3.74, elevation 0.45: line from the lower centre towards the river bend) and the q1k/q5k
  baselines in `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-56ba73ef-2d51bb07127840c3/7b3fe1da-e647-4afd-b343-c3f5f0e085bc/scratchpad/shots/t2base/plane/`.
- **2026-12-08** — Input that steps: the far-detail noise coordinate, a per-chunk uniform. `WorldTerrain` gives each
  chunk `userData.farOffset = centre mod FAR_DETAIL_PERIOD` (262 144 m) and the shader samples the 2.4 km / 760 m /
  240 m far octaves at vertex-local + that offset. `mx_noise_float` is not periodic, and `mod` wraps at 0: chunks with
  centres just below 0 got an offset near 262 144, so along x = 0 and z = 0 (through the plane origin, and through the
  pole origin of the demo globe) the far field jumped by a whole period. That field drives the aerial soil tone
  (sand/snow/rock jitter, strata elevation warp, far bump), so the ground tone stepped along a chunk axis through the
  view's focus. Centring the wrap made the line vanish in the same view, so it is not slope, curvature or shadows.
  Fix: `farDetailOffset` (`packages/biomes/src/detail.ts`) wraps into [−131 072, 131 072), used by
  `packages/biomes/src/terrain.ts`. No wrap at all within 131 km of the origin (plane) and on the 120 km demo globe;
  on larger planets the remaining wrap planes sit at ±131 km + k × 262 km, off every axis. Test:
  `packages/biomes/test/detail.test.ts` "far detail is continuous across a chunk boundary" now includes chunk pairs
  straddling 0 (fails with the old `mod`). Captures (WebGPU, `terrain.html?surface=plane&clean&azimuth=3.74&
  elevation=0.45&distance=1000|3000|5000`), all 59.9-60 fps before and after: A/B sheet `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3b-biomes/90-ab-sheet.jpg`
  (left before, right after), full frames in `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3b-biomes/90-before/` and `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3b-biomes/90-after/`. The near/mid detail wraps the
  same way every 4096 m and shows at close range (two cuts through the origin at 120 m); filed as biomes 93.
