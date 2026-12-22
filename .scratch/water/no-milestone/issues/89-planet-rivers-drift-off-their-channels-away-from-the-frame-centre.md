# 89: Planet rivers drift off their channels away from the frame centre

**Status:** ready-for-agent
**Blocked by:** None (can start immediately)

Found while adding creek ribbons ([common 120](../../../common/issues/120-creek-tiles.md)). On a planet, `Rivers`
(`packages/water/src/rivers.ts`) samples each tile at frame-local (x, z) (`frame.sample`, which samples the sphere in
the direction of `frame.basePoint(x, z)`) but places the vertex at frame-local (x, y, z), i.e. at
`basePoint(x, z) + up · y`, not on the radial line through the sample. Terrain chunks put the ground at
`normalize(basePoint) · (R + elevation)`. The two differ horizontally by about `d³ / 2R²` at distance `d` from the
frame centre. On the 120 km demo globe:

| Distance from the frame centre | Horizontal offset of a river vertex from its ground |
|---|---|
| 1 km | 5 cm |
| 5 km | 3.9 m |
| 20 km (`reframeDistance`) | 270 m |
| 22 km | 359 m |

The frame re-centres only when the camera is 20 km away, and tiles draw out to `maxDistance` (1.2–1.8 km in the demos)
around the camera. A camera that has moved 5–20 km since the last re-centre therefore sees rivers metres to hundreds
of metres off their valleys. Creek ribbons place their vertices radially and are not affected.

## Acceptance

- [ ] River tile vertices sit on the radial line through the point they sampled: place them at
      `worldToFrame(frame, normalize(basePoint(x, z)) · (R + level))`, as the creek ribbons do. Lowering
      `reframeDistance` alone would still leave an offset of `d³ / 2R²` at the edge of every frame.
- [ ] Node test on a sphere world: every river vertex is within 5 cm horizontally of its sample point's radial line
      with the camera 15 km from the frame centre.
- [ ] Shot on the demo globe with the camera ~15 km from where it loaded: the river surface sits in its channel.

## Comments

- **2026-12-13** — Measured with `World.frameAt(60, 30)` on the demo globe settings: `toWorld(x, localHeight(x, z, e), z)`
  against `normalize(basePoint(x, z)) · (R + e)`.
- **2026-12-14** — The d³ / 2R² part is gone with the common 140 frame fix (`46aa0760`).
  - `basePoint(x, z)` is now the radial through the base sphere straight below render (x, z).
  - `localHeight` is the exact height of a shell straight below (x, z).
  - So a river vertex at `(x, waterLevel, z)` sits on its water shell at render (x, z).

  What is left: the vertex is d·level/R horizontally from the radial it sampled, 2.5 m at 15 km for a 20 m level. That
  is the same residual as [common 152](../../../common/issues/152-placement-off-the-ground-on-high-slopes-far-out.md),
  so take it there.
