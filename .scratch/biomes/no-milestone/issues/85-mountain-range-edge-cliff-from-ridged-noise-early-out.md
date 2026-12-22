# 85: Mountain range edge cuts a straight ~0.9 m cliff into the heightfield (ridged-noise early-out)

**Priority:** P1
**Blocked by:** None (can start immediately).
**Status:** resolved

`World.sampleAt` skipped the ridged mountain noise wherever `rangeMask <= 0.001`. Mountains are
`height × ridge × rangeMask`, so at the cut-off the height jumped from `950 m × 0.001 × ridge ≈ 0.9 m` to 0. The range
field is low frequency (`rangeScale` 7 km), so the jump ran along an almost straight contour. On the worldgen gallery
(seed 7, north-pole globe) it rendered as a diagonal, jagged, charcoal "seam" across the terrain near the spawn
area: the 1 m cliff was rasterised as a staircase and shaded as steep rock. The rain-shadow upwind probe had the
same `mask > 0.001` cut-off (a tiny moisture step).

The seam showed on both WebGPU and WebGL2 (earlier reports said WebGPU only; at 2d4cc43 it reproduces on both).
Hiding the scatter or sun shadows only seemed to remove it because unrelated LOD-collapse frames (#86) hid it on some
frames.

- [x] Height is continuous across the range edge: the early-outs fire only when the mask is exactly 0
  (`packages/biomes/src/world.ts` mountains and rain-shadow `upwind`)
- [x] Regression test: transect across the old cliff in the gallery world, max |Δh| per 5 cm < 0.05 m
  (`packages/biomes/test/world.test.ts`, "World height stays continuous across a mountain range edge"; 0.835 m before)
- [x] Gallery seam gone in the browser at the old camera (seam darkness metric 13.7 → ~2, noise floor)

## Comments

- **2026-12-08** — Found while debugging worldgen #01. Bisection: per-layer toggles (rivers, ocean, grass, props,
  scatter, shadows) were confounded by #86's broken frames. `world.height()` itself stepped 3.05 → 2.22 m across
  1 m. Isolating each world term offline with the page's dumped `world.options`: only `mountains.height = 0` removed
  the step, and `mountainShare` read 0.00097 on one side and 0 on the other. Fix: `rangeMask > 0` /
  `mask > 0`. The noise is still skipped wherever the smoothstep is exactly 0, which covers most of the world, so
  the cost is negligible.
