# 50: FluidSurface far silhouette of a grazing top face shows texel stair-steps and glints

**What to build:** The far edge of a flat `FluidSurface` face seen almost edge-on should be a smooth line.

**Context:** Found while fixing #49. With the sim frozen and the camera at 6° elevation, the jelly's top face is now
smooth inside, but its far silhouette row is stair-stepped at depth-texel size (`resolution` 0.65, nearest-sampled),
with a few white glints at the far-left corner (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3h-fluid/ev49/el1-0-2-6-old-new.png`, last row).

That row has no on-surface texel on its far side, so the blur keeps its raw impostor depth. But a one-sided slope
fallback (+1/+2 texels on the inner side) changed nothing visible (`ev49/onesided-fallback-ab.png`). The likely source is
the composite: the one-sided normal difference at the last texel, or coverage taken from the thickness on a nearest
buffer. Not yet root-caused.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Frozen jelly at 6° elevation: the far silhouette of the top face shows no texel stair-steps or glints
- [x] `mpm.html` at the default camera is unchanged or better
- [x] Silhouettes of drops in front of a pool stay sharp (`mpm-water.html`)

## Comments

- **2026-12-09** — Root-caused by reading back `depthRT`, `smoothRT`, and `thickRT` across the 6° far silhouette:
  1. **Blur slope drop within `b` texels of the silhouette (`packages/particles/src/fluid-surface.ts`, `blurMaterial`).**
     At `b = 7` texels, every row within `b` texels of empty sky (`firstY .. firstY + 6`) had `dm = 0`, dropping straight
     from `±7` to the `±1` fallback (which sat inside a single 3-texel particle sphere and mis-estimated the macro plane
     slope, causing depth inversions at `firstY + 4..5`) and `0` at `firstY` (letting the one-sided Gaussian average pull
     `dS[firstY]` ~0.31 m closer toward the camera). That flattened the far rows into a vertical wall (`N` tilting toward
     the camera → dark-brown horizontal stair-step bars, and sweeping through the sun half-vector at the corners → white
     glints). Fixed by stepping `±b` → symmetric `±k` (`k = max(floor(b/2), 2)`) → one-sided `+k/+2k` and `-k/-2k`
     (using the interior pair `(dp2k - dpk)/k` / `(dmk - dm2k)/k` under a tighter `0.75 * range` planarity bound so raw
     edge-sphere bumps are smoothed onto the interior plane instead of amplified) → `±1` → `0`.
  2. **Nearest-filtered depth quantization and hard `hasWater` cutoff at `resolution < 1` (`compositeMaterial`).**
     `smoothRT` is `NearestFilter` (`r32float`) at `resolution: 0.65` (~1.54 screen px per depth texel), so binary
     `hasWater = dSmooth > 0` and nearest-sampled normals stepped on 1.54 px blocks along the far silhouette. Added
     depth-aware 2×2 bilinear upsampling (`bilinDepth`, mirrored by `fluidBilinearDepth`) that averages only taps within
     `range` of the nearest non-zero tap (preventing drop-over-pool depth smearing), computes the valid footprint's
     center-of-mass `cEff` so edge normals keep a full 1-texel span (with `step >= 0.5` guards and planar central
     differences), and multiplies coverage by the bilinear all-tap occupancy `edgeOcc` (smoothly anti-aliasing sky edges
     while staying `1.0` on drop-over-pool and reducing identically to nearest sampling at `resolution = 1`).
  - Added unit tests in `packages/particles/test/mpm-water.test.ts` for `fluidBlurSlope` and `fluidBilinearDepth`.
  - Verified before/after screenshots in `/tmp/w3n-r3f-fluid/` (`cmp4-el6-top-3x.png`, `cmp4-default.png`,
    `final-mpm-el2.png`, `final-mpm-water.png`, `final-mpm-water-fall.png`): 6° and 2° far silhouettes are smooth with
    zero stair-steps or glints; default camera edges are smoother; `mpm-water.html?pause=9` drops and waterfall sheets
    stay razor-sharp; `mpm.html?check` parity unchanged (`max |Δ| position 1.18e-7` at 1 substep, `1.22e-6` at 24 substeps).
