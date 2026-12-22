# 147: Distant creek ribbons break into dashes

**Status:** ready-for-human
**Blocked by:** None (can start immediately)

Seen from 80–200 m up, creek water a few hundred metres away shows as short dashes with gaps between them, not a
continuous thread. Near creeks are whole. It is already in the 120 shots (`shots/forest-120/run2/*/creek-200m.png`,
top left), so it predates 121.

Cause (confirmed, see the 2026-12-14 comment): `sampleAt` skipped the creek carve once the terrain's vertex spacing
passed four times `creeks.maxWidth` (12 m), so coarse tiles kept the uncut ground over the ribbon drawn at the creek's
surface; below 12 m, the widened trench's creases stepped along the vertex grid (the sawtooth). Fixed in biomes and
water: one band-limited carve for every spacing, ribbons lifted over the coarse ground at their distance (capped at
their own uncut ground), widened to at least 1.5 px with alpha to match, and open creek banks in the cover at every
lattice level.

Left for a human: on WebGL a few creeks 0.5–1.2 km off still show short gaps (4–40 px) that WebGPU draws whole
([water 91](../../water/no-milestone/issues/91-far-creek-ribbons-show-small-gaps-on-webgl.md)). Before the fix they did
not show at all. Decide whether that blocks this ticket or 91 carries it.

## Acceptance

- [ ] A creek reads as one continuous line (or fades out as a whole) at 80, 200 and 500 m camera height, with no
      dashes, in the scatter sandbox on WebGPU and WebGL — met on WebGPU (vanilla and R3F) and on WebGL at 80 and
      200 m; on WebGL at 500 m one creek at 1.1–1.2 km has two short gaps, and pond-80m's horizon creeks break up
      (water 91)
- [x] Channel banks at 30–150 m height show no sawtooth (marsh-150m, wash-30m; band-limit test in biomes `creeks.test.ts`)
- [x] No near-field change: the carve and ribbons at ground level look the same as now (creek-ground, before vs
      `after4/`; cover keeps the old open banks, 75 of 5886 lattice points differ)

## Comments

- **2026-12-13** — Found while shooting [121](121-ponds-marshes-washes.md) (`shots/forest-121/run2/vanilla-webgpu/pond-80m.png`,
  bottom right; `marsh-150m.png`, top centre). Possible fixes: stop drawing ribbons past the carve's band limit and
  let a terrain wetness tint carry the line, or lift far ribbons to the coarse ground.
  On WebGL the same view (`run2/vanilla-webgl/pond-80m.png`) shows no distant creek water at all, only the dark
  channel line, so depth precision may also play a part there.
- **2026-12-13** — Same family: at 30–150 m height, channel banks a few hundred metres off show a sawtooth along the
  terrain grid (`shots/forest-121/run3/*/marsh-150m.png` bottom, `wash-30m.png`). This is likely the band-limited
  carve on coarse vertices.
- **2026-12-13** — Triaged by the forest coordinator: ready-for-agent, no blockers. Start by confirming the
  suspected cause (carve skipped on coarse terrain while ribbons keep the creek surface) with a debug view before
  choosing a fix; prefer one place for the band limit shared by carve and ribbons. Not dispatched yet: the GPU lock
  queue is long; it goes out when a capture slot frees.
- **2026-12-13** — Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-14** — Fixed in `fb1418b3`, `f004b78e`, `8c2a9e3d` and `5c06096e` (biomes, water).
  - **Cause (confirmed).** The suspected cause was right. `sampleAt` dropped the creek carve once vertex spacing
    passed 4 × `maxWidth` (12 m), and `Rivers` drew the ribbon at the creek surface under that uncut ground.
    A node probe put the terrain mesh under 2899 ribbon centre points (seed 11). At 0.5–12 m spacing, 3–10% were
    hidden. At 16 and 24 m, 97–98% were hidden: the dashes are the few spots where the coarse ground dips under
    the water. The sawtooth came from the widened trench used below 12 m. Its creases fell between coarse
    vertices, so the banks stepped along the grid. That same probe showed plants floating: at 2 m spacing, 12.8%
    of plant spots by creeks had the mesh more than 10 cm below their ground (21% at 3 m).
  - **Fix.**
    - `carveCreek` band-limits the channel (one place, used by every spacing). The full-resolution cut is
      averaged across the creek with a tent of half-width `3·spacing − width/2`, so coarse meshes keep the ground
      plants stand on: at 2 m spacing, floating drops from 12.8% to 2.0%, with no sawtooth.
    - Creek ribbons rise over the coarse terrain drawn at their distance (`creekLift`). The lift is capped per
      creek at its uncut ground (`aRise`), so it never stands above the bank.
    - Ribbons narrower than `creekMinPixels` (1.5 px) are widened, with alpha cut by the same share. A far creek
      fades as a whole and does not break up.
    - Four regressions, found in the shots and gate runs and fixed:
      - Near field: the coarse cover lattice no longer saw creek water along most channels, so canopy closed
        over creeks (creek-ground changed). Cover now keeps 4 m of open bank either side of a running creek.
        That matches the old cleared strip: 75 of 5886 lattice points differ, and mean cover is unchanged
        (0.8349).
      - Ponds vanished on the GPU under the ribbon material's position wrapper, though the math was identical
        and lift and widening were off. Swapping in the plain creek material brought them back. Ponds now draw
        in their own geometry group with the plain creek water. The exact three.js cause is not pinned down;
        it is a material-level effect, not geometry.
      - Round 3 (gate): creek tiles without ponds carried an empty pond draw group, and WebGPU warned on the draw
        ("Draw with an index count of 0 is unusual"). That failed `scatter|ground|webgpu` and
        `scatter-r3f|ground|webgpu`. Only non-empty groups are added now.
      - Round 3 (shots): canopy levels above 0 route no creeks, so the old trench's fake water used to keep their
        lattice points bare along creeks. The band-limited carve does not. On L1 around the scatter start
        (5776 points), 301 lie by running creeks: 273 were bare on `main`, 230 on the branch, with mean cover
        0.078 vs 0.201. The far canopy closed over creeks (creek-200m lost its open strip). Cover now keeps the
        running channel the sample marks (`s.creek > 0`) bare at levels above 0.
  - **Tests** (each fails without its fix):
    - biomes `creeks.test.ts` "band-limited channels: coarse meshes keep the ground plants stand on, with no
      sawtooth along the vertex grid"
    - biomes `cover.test.ts` "running creeks keep open banks: no canopy within 4 m of the channel, however creek
      channels are band-limited"
    - water `creeks.test.ts` "far creek ribbons rise over the coarse terrain drawn at their distance, no higher
      than their ground"
    - biomes `cover.test.ts` "canopy lattice levels keep running creeks open as well, with no creek routing
      there"
    - water `creeks.test.ts` "Rivers draws ponds as still water at their level, and nothing along dry washes"
      (pond group and material; no empty groups, every triangle drawn)
    - water `creeks.test.ts` "Rivers draws creek ribbons at the creek water surface, sitting in the carved
      channels" (no empty groups)
  - **Shots** (`~/.cache/threejs-worldgen-coord/shots/forest-147/`; scatter vanilla and R3F, WebGPU and `?webgl`;
    same 7 cameras):
    - `before/` is at `1bc1bf38`. `after/` and `after2/` are rounds 1 and 2 (`after2/` shows the creek-ground
      and pond regressions).
    - `pond-debug/` and `pond-exp/` are the pond experiments.
    - `after3/` is round 3; `after4/` is the final code; `after4-settle20/` repeats it with a 20 s settle per view.
      In `after4/`, the R3F pond-80m and marsh-150m (react-webgpu pond, react-webgl pond and marsh) had no trees.
      With the 20 s settle they have all of them and match vanilla: the trees were still streaming under load
      (the capture settles on river tiles only). Tree placement (cover level 0) did not change in round 4.
    - Views: creek-80m, creek-200m, creek-500m, marsh-150m, pond-80m, creek-ground, wash-30m.
    - Round 4 reading: creeks are continuous at 80, 200 and 500 m on WebGPU (vanilla and R3F), apart from where tree
      crowns cover them. The banks show no sawtooth in marsh-150m and wash-30m. Creek-ground matches before. The
      short dash in marsh-150m (near 395,117) is a whole creek: a node projection of the camera finds 3 lattice
      points, 45 m, ending in a pit (the cells downstream are dry and 2 m higher). No other creek lies within 80 m
      of its end. On WebGL, a few creeks 0.5–1.2 km off still have short gaps (creek-500m far left; pond-80m
      horizon). Before the fix they did not show at all. Depth precision is ruled out (1–2 cm per step there,
      against 0.2–0.6 m of lift margin), so the cause is open:
      [water 91](../../water/no-milestone/issues/91-far-creek-ribbons-show-small-gaps-on-webgl.md).
      Missing far creeks in some R3F WebGL runs were creek tiles still streaming:
      [water 92](../../water/no-milestone/issues/92-rivers-stats-do-not-count-creek-tiles-still-to-stream.md).
  - **Gate** (`npm run gate:forest`, baseline not re-recorded):
    - Round 1: 40/40 (`gate/`, 662 s).
    - Later rounds fail the gallery rows on main as well. That is
      [154](154-gallery-renderer-hangs-or-crashes-after-framing-the-overview.md); the gallery world has creeks off.
    - Round 3: the two `ground|webgpu` empty-draw rows, now fixed.
    - Round 4: scatter rows only, as an A/B under the lock, back to back: main (`gate4-main-scatter/`) 20/24,
      branch (`gate5/`) 22/24. Every row has `err 0`. Every failure is main-thread time over the baseline, on main
      as on the branch, with no consistent direction. Examples: `scatter|ground|webgpu` 6.93 ms on main against
      4.66 ms on the branch; `scatter-r3f|30km|webgpu` 3.97 ms on main against 3.40 ms on the branch. Load was
      26–126 on 48 cores. Neither main nor the branch passes the gate's main-thread check at this load; a clean
      40/40 needs a quiet machine.
