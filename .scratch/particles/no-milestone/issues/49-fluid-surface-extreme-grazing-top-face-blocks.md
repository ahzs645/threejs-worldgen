# 49: FluidSurface top face at extreme grazing angles (~6°) shows blocky highlights

**What to build:** A flat `FluidSurface` face seen almost edge-on should keep one smooth highlight.

**Context:** Found while fixing #47. With the sim frozen and the camera orbited to 6° elevation, the jelly's top face
is only ~8 depth texels tall (`resolution` 0.65). It still shows white blocks and dark-red dashes the size of a
texel. There are fewer than before #47's blur fix (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3e-sky-particles/q-before-el6.png` vs `p-after-el6.png`), and 12° and
above are clean.

Suspects:
- the blur's ±b planarity samples land off such a thin strip, so the slope is dropped;
- the composite normal picks the smaller one-sided difference on each axis, and on a curved, thin strip that choice
  flips from texel to texel.

**Root cause (triaged 2026-12-08):** the first suspect. The blur probes the plane at ±b texels (b = 2…7). On a strip
thinner than 2b texels those probes fall off the face, the slope is dropped to 0, and the range weights then reject
the steep strip's own neighbours, so each texel keeps its raw impostor depth. The fix falls back to the ±1 texels,
under the same 1/depth planarity test. An off-plane or empty ±1 pair (a drop's edge in front of the pool) still gives 0,
so silhouettes keep their depth jump.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Frozen jelly at 6° elevation shows no texel-sized blocks or dashes on the top face
- [x] Silhouettes of drops in front of a pool stay sharp (`mpm-water.html`)

## Comments

- **2026-12-08** — Fixed in the `fluid-surface.ts` blur: ±1-texel slope fallback (mirror `fluidBlurSlope(…, dp1, dm1)`;
  test "keeps the slope of a strip thinner than its probe … (particles #49)"). Frozen jelly (sim capped at 9 s), same
  load, fallback off/on at camera elevations 1°, 0°, 2° and 6°: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3h-fluid/ev49/el1-0-2-6-old-new.png` (odd rows old: white
  blocks and red dashes; even rows new: smooth). Water frozen with `?pause=9`, without/with the fallback:
  `ev49/water-drops-pre48-48-49.png` (middle vs right), sheet and drop silhouettes unchanged, 4431 px differ vs
  3794–4029 px noise. Left over: the far silhouette row stays stair-stepped at depth-texel size with a few glints at
  6°. A one-sided fallback for that row (+1/+2 texels on the inner side) changed nothing visible
  (`ev49/onesided-fallback-ab.png`), so it is not the blur slope. Filed as #50. fps (shared GPU, load avg ~88): see #48;
  the fallback adds two texture reads per pixel per blur pass.
- **2026-12-08** — fps check, interleaved on the same server (fluid-surface.ts at 416446c vs HEAD, alternating):
  mpm-water-r3f before 12.9 / 19 vs after 2.6 / 28 fps, mpm-r3f before 40.9 / 51.9 vs after 37.5 / 51.0 fps, load
  average 40–106. No consistent difference: the earlier single-run drops were load from other agents, not the change.
  `mpm.html?check`: max |Δ| position 1.22e-6 at 24 substeps (parity with #47).
