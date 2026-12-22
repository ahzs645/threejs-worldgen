# 152: Things on high, steep ground far from the frame origin float or sink

**Status:** needs-triage
**Blocked by:** None (can start immediately)

Found while fixing [140](140-white-ground-band-far-from-the-demo-origin.md). `LocalFrame` reads the ground at local
(x, z), and every field keyed by local (x, z) (cover, creeks, land use, farmland), on the radial through the base sphere
straight below render (x, z) (`basePoint`). The terrain mesh is the true sphere, so the ground on that radial sits
d·h/R further out than (x, z), where d is the distance from the frame origin, h the elevation and R the radius.
Something placed at `(x, height(x, z), z)` is therefore off the rendered ground by the slope times d·h/R. Before 140
this came on top of a d⁴ / 2R³ float, which 140 removed.

Placement error against the rendered sphere on the demo globe (seed 11, 4000 random points per disc around the
origin):

| Within | Mean | p95 | Max | Before 140: mean / max |
|---|---|---|---|---|
| 0.5 km | 0.005 m | 0.02 m | 0.06 m | 0.004 / 0.06 m |
| 2 km | 0.20 m | 1.06 m | 15.4 m | 0.19 / 14.4 m |
| 8 km | 1.9 m | 11.6 m | 36.9 m | 1.7 / 25.8 m |
| 20 km | 3.1 m | 19.0 m | 113 m | 31.6 / 357 m |

The large values are on high, steep ground (a 100 m hill 5.5 km out is about 2 m off).

Tried and reverted during 140: re-reading the ground on the radial through the height it found (a fixed point, about
two reads per sample) puts heights within 2 cm out to 8 km. The fields stay keyed by the base radial, though, so
heights and fields then disagree by d·h/R horizontally. Roads met creeks 9 m below their fords in the crossings test.

Fix direction: place radially. An object at local (x, z) goes on the radial through `basePoint(x, z)`, at the render
position of `(R + h)·p̂`. That could be a `LocalFrame.surfacePoint(x, z)` that returns render `[X, Y, Z]`. Every placer
(scatter, grass, city, fauna, and the water rivers of [water 89](../../water/no-milestone/issues/89-planet-rivers-drift-off-their-channels-away-from-the-frame-centre.md))
then draws at X, Z instead of x, z. Fields and heights still agree, and both land on the mesh. The alternative is to read
the fields at `localOf` of the rendered point, which costs one more sample per lookup.

## Acceptance

- [ ] Node test: scatter, grass and city placements on the demo globe land within 5 cm of the rendered sphere out to
      20 km from the frame origin
- [ ] Roads still meet creeks at their crossings (city crossings tests)
- [ ] Shots of a hillside forest about 8 km from the origin, before and after: no floating or buried trees
- [ ] Gate 110 passes
