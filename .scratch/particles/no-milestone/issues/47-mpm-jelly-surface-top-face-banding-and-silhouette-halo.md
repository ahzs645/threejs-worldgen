# 47: MPM Jelly surface shows banded white streaks on its top face and a soft halo round its silhouette

**What to build:** The settled jelly block on `mpm.html` / `mpm-r3f.html` should read as one glossy gelatin
surface: a smooth sky highlight on the top face and a crisp edge against the grass.

**Context:** Seen while verifying #06 (block now settles in frame at the default camera, so it is easy to see).
In captured frames over ~12 s of sim, the flat top face shows wavy white bands with dark gaps rather than one
continuous highlight, and a translucent blurred fringe a few pixels wide surrounds the silhouette. #06 changed only
the drop site, so this predates it. Likely in the screen-space `FluidSurface` path (`JELLY_SURFACE` in
example/particles/shared/mpm-scene.ts, `packages/particles/src/fluid-surface.ts`): depth-filter normals on a flat
grazing face, and thickness or blur spill past the depth edge.

**Root cause:** two separate faults.
1. *Banding.* `FluidSurface`'s bilateral depth blur removes the local depth slope before the range weights. It dropped
   that slope whenever `|slope·b| > 1.5·range`, a guard meant for a drop in front of a pool. Seen at a grazing angle,
   the jelly's planar top face is steep enough in screen space to trip it. With the slope dropped, the 0.35 m range
   weights cut the plane into terraces. Normals then jump between terraces, giving the white blocks and dark-red
   dashes. The guard came in with a13872b (#04), so it predates #06. The fix tests whether the neighbours lie on one
   plane rather than how steep it is. A plane is linear in 1/depth across the screen, so the bend
   `|d0/dp + d0/dm − 2|·d0` is ~0 for any plane and large for a drop in front of one (`fluidBlurSlope` mirrors it on
   the CPU).
2. *Halo.* `JELLY_SURFACE.radius` 1.35 spacings makes the spheres overhang the block by ~0.13 m. With `edge` at
   0.002 m, the thin chords through that overhang still got full coverage, so a translucent, darkened-grass fringe
   sat outside the particles. `edge` 0.06 fades out those chords, which puts the silhouette on the particle hull.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] At the default camera, the settled jelly's top face shows a continuous highlight with no banding
- [x] No halo or ghost fringe outside the jelly's silhouette against the terrain
- [x] `?check` parity and particles tests still pass

## Comments

- **2026-12-08** — Triaged and fixed.
  - *Repro.* `mpm.html`, default camera (~16° elevation). Of 6 frames 2 s apart, the top face banded in 2.
    Freezing the sim (`mpm.step = () => {}`) and orbiting to 12° elevation reproduces it every time.
  - *Fix.* `fluid-surface.ts` blur: replaced the slope-size guard with the 1/depth planarity test above, plus a CPU
    mirror `fluidBlurSlope` and a test in `mpm-water.test.ts`. The test fails on the old guard: a 1.8 m-over-14-texel
    plane lost its slope. It also checks that a drop 1 m in front and an empty neighbour both still drop the slope.
    `mpm-scene.ts`: `JELLY_SURFACE.edge` 0.002 → 0.06.
  - *Alternatives tried.* `radius` 1.0 and 1.1 also pull the silhouette in, but they add sparkle where the block meets
    the ground.
  - *Evidence.* Shots are in `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3e-sky-particles/`.
    - `47-default-before-after.png`: 6 frames each. Before, q-t1 and q-t4 band; after, all 6 are clean.
    - `47-grazing-before-after.png`: frozen, 12° and 20°. The white blocks and dashes are gone at 12°.
    - `47-edge-before-after.png`, plus `r-base.png` and `r-e06.png` against the particle hull `r-particles.png`. With
      the hull outline overlaid, the old fringe lies outside it and the new silhouette sits on it.
    - `s-r3f.png`: `mpm-r3f.html`.
  - *Checks.*
    - `mpm.html?check`: max |Δ| position 1.22e-6 and velocity 7.93e-6 over 24 substeps.
    - `mpm-water.test.ts` + `mpm.test.ts`: 30/30 pass.
    - `mpm-water.html` (`w-before-*` / `w-after-*`): no new artifacts in the stream or falls.
  - *fps (harness).* `mpm.html` 60.8 → 60.0. `mpm-r3f.html` 55.9 after.
  - *Left over, filed separately.*
    - #48: a translucent rim inside the hull on the side faces, with row-by-row horizontal streaks. It persists with
      refraction 0, absorption 0 and smoothing 5.
    - #49: at extreme grazing (~6° elevation) the top face is only a few texels tall and still shows blocky
      highlights, though fewer than before.
