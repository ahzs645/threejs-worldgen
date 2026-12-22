# 29: A grass tile whose centre is a hole rebuilds every frame, at any camera height

**Status:** done
**Blocked by:** None (can start immediately)

Found while gating creeks ([common 120](../../../common/issues/120-creek-tiles.md)). `TileStream.heightGap`
(`packages/grass/src/grass-tiles.ts`) measures a tile's height gap to the camera from its built blade bounds, or, before
the tile is built, from the terrain height at the tile centre (cached in `centreY`). When that centre is a hole
(`terrain()` returns NaN: sea, a lake, a river or creek channel), `heightGap` returns 0, so the tile counts as level
with the camera at any height.

The loop: the tile is created and built. Its blade bounds then put it far from a high camera, so it is dropped. On the
next frame it is recreated from the cached NaN centre and built again. On the scatter page at orbit (camera 220 km up,
over (283, 283)), a creek channel under the camera kept `Grass.update → stepWarmup → TileStream.buildTile` busy for
350–500 ms of every 5 s, about +1.2 ms of main thread per frame (CPU profile of the page with creeks on vs
`?nocreeks`). Rivers (`river > 0.2` returns NaN in the scatter demo's grass terrain) can do the same wherever a channel
lies under the camera's ground point.

The scatter demo's grass also returns NaN where the ground is under water (`elevation <= waterLevel + 0.55`), and a
creek channel sets `waterLevel` to the creek's surface, so creeks made more such holes.

## Acceptance

- [x] A tile whose centre is a hole but that has blades elsewhere is not rebuilt every frame with the camera 1 km
      or more above it (node test on `TileStream` with a terrain that is NaN at the tile centre)
- [x] Holes still get no blades, and tiles near a ground-level camera still build as before

## Comments

- **2026-12-13** — Suggested fix: when the centre is NaN, try the tile corners (or keep the last built `minY` in
  `centreY` when a built tile is dropped). Only a tile with no height anywhere should count as level with the camera,
  and such a tile builds empty and then stays put.

- **2026-12-13** — Fixed in `TileStream.update` (`packages/grass/src/grass-tiles.ts`). When a built tile is dropped,
  its blades' lowest point goes into `centreY`, so the tile comes back at that height, not level with the camera.
  This also covers a tile whose centre and corners are all holes. A tile that is a hole throughout builds empty and
  then stays put, as before.
  - Test: "a tile whose centre is a hole is not rebuilt every frame under a high camera (grass 29)" in
    `packages/grass/test/build-budget.test.ts`. Camera 5 km up, 4 m hole at a tile centre. Without the fix: 23 906
    terrain samples in 4 frames. With it: 0. Grass suite 63/63, including "a terrain hole still drops exactly the
    blades over it".
