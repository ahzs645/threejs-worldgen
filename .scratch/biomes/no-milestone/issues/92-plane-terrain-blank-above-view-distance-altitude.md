# 92: Plane terrain draws no ground once the camera is higher than `viewDistance`

**Status:** resolved

**Blocked by:** None

On a plane world, `WorldTerrain` keeps a chunk only while its 3D distance from the camera, less its radius, is under
`viewDistance` (`packages/biomes/src/lod.ts:127`, default 24 km at `packages/biomes/src/terrain.ts:60`). The camera's
height counts toward that distance, so above about 24 km every chunk is culled and the frame is sky only. The terrain
demo's `?surface=plane` view at 50 km up shows no ground at all; with `terrain.set({ viewDistance: 120000 })` the same
view is full of lakes, peaks and ground cover.

- [x] A plane world at 50 km camera height shows ground with the default options (e.g. the visible radius grows with
      camera height, or `viewDistance` is measured along the ground)
- [x] Frame cost at 1 km and 50 km on `biomes/vanilla/terrain.html?surface=plane` is measured before and after

## Comments

- **2026-12-08** — Found while capturing common 05 at 1/5/20/50 km. Default plane at 50 km: sky only
  (`lookAt(origin, 59420, { elevation: 1 })`); with `viewDistance` 120 km the same view renders the terrain
  at about 59 fps on WebGPU.
- **2026-12-08** — Fixed in `selectChunks` (`packages/biomes/src/lod.ts`): on a flat world the cull distance (and
  the range of root tiles visited) is now `viewDistance + max(0, camera height)`, so the drawn ground is a disk of
  radius √(d² + 2·d·h) round the point below the camera: 25 km at 1 km up, 54 km at 50 km up, unchanged on the
  ground. Planets still cull by the horizon. Test: `packages/biomes/test/lod.test.ts` "flat-world LOD still draws the
  ground from above viewDistance (biomes #92)" (failed before with 0 roots drawn from 50 km; also checks the ground
  ring still ends near `viewDistance` from 10 m up). The terrain demo also gained `?azimuth=`/`?elevation=` (radians)
  for reproducible framing, and its HUD no longer ends in "lakes…" when the camera is beyond lake range (the capture
  harness read that as "still loading" and never shot high views). Captures, WebGPU, `biomes/vanilla/terrain.html?
  surface=plane&clean&distance=59420&elevation=1` (49.99 km up) and `distance=2200` (~1 km up), two runs each:

  | view | before | after |
  |---|---|---|
  | 1 km | 54.3 / 57.6 fps, 379k-530k tris | 50.4 / 55.4 fps, 379k tris (same scene: run-to-run noise on the shared GPU) |
  | 50 km | 59.9 / 59.8 fps, 109k tris, sea only | 59.9 / 59.2 fps, 752k tris, full ground |

  Shots: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3b-biomes/92-before/` and `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3b-biomes/92-after/`. The far edge of the ground disk is visible against the sky at 50 km
  (a plane has no horizon); raise `viewDistance` for a wider disk.
