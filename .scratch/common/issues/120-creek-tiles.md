# 120: Creek tiles

**Status:** done
**Blocked by:** [111 — Shared world worker pool](111-shared-world-worker-pool.md), [112 — Cover field v1](112-cover-field-v1.md), [119 — Routing in heightfield](119-routing-in-heightfield.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Build 1 km creek tiles with a 512 m halo in the pool. Add `creekAt`, carve the channels into terrain, raise riparian cover, draw creek water ribbons and clear plants from the channels.

## Acceptance

- [x] Creeks continue across tile borders without seams (node test on neighbouring tiles)
- [x] `creekAt` returns distance, width, depth and flow
- [x] Channels are carved into terrain; water ribbons sit in them
- [x] Riparian cover is higher along creeks; scatter avoids the channel
- [x] Gate 110 passes

## Comments

- **2026-12-13** — [119](119-routing-in-heightfield.md) is done. `fillDepressions`, `flowReceivers` and
  `flowAccumulation` are exported from `threejs-heightfield` (`packages/heightfield/src/routing.ts`). The outlet mask
  and the running-minimum bed with `maxBreach` (see `research/creeks.md` §6) do not exist yet. Add them to the same
  file, with tests.

- **2026-12-13** — Unblocked by 112 (done on main, `e1342b64`). Claimed by a delegated agent (own worktree, pushes to `main`).

- **2026-12-13** — Slices 1–2 on main.
  - `4f1dda1b` feat(heightfield): `fillDepressions`/`flowReceivers` take an outlet mask; new `monotoneBed` (running
    minimum with `maxBreach`, ponds past deeper rims via `fillDepth`), re-exported from `threejs-water`. Tests in
    `packages/heightfield/test/routing.test.ts` ("outlet cells end the routing…", "monotoneBed cuts through a rim no
    deeper than maxBreach", "…ends a channel before a rim deeper than maxBreach…", "…never rises downstream on a routed
    surface").
  - `5fc9ae70` feat(biomes): `packages/biomes/src/creeks.ts`. 16 m lattice, 1 km tiles, 512 m halo; `creekAt` /
    `world.creekAt`; `CreekTiles` + `biomes.creek` pool job; `sampleAt` carving (band limited by the new `spacing`
    argument), `WorldSample.creek`, chunk climate wetness `max(river, creek)`, `cover.riparian`. `creeks.enabled` is off
    by default, so nothing changes until a page opts in.
  - Tests in `packages/biomes/test/creeks.test.ts` (all pass; heightfield + biomes + water suites 205/205):
    - "creek tiles are the same whichever is built first…": four tiles built in opposite orders in two worlds are
      byte-identical. 3 creeks cross x = 1024 m; at ±1 cm across the edge distance < 5 cm and surface, width and
      depth agree within 1 cm.
    - "…built on the worker pool match tiles built on this thread": 2-worker pool, tiles (0,0) and (1,0).
    - "creekAt gives distance, width, depth, bed, surface, catchment and flow…".
    - "creek water never rises downstream and ends at or above the river or sea…": 575 links in 3×3 tiles, monotone
      within tiles; Water ends never below the water they join; creeks join both rivers and the sea.
    - "creeks cut channels…" and "riparian strips raise cover along creeks; the channel itself is bare".
  - Known limit: each tile routes only its own halo, so a creek whose upstream cut lies beyond the next tile's halo
    can enter that tile up to `maxBreach` higher. A seed-11/seed-3/globe probe over 5×5 tiles found 1–2 such links in
    37–72 tile-edge links (max 1.4 m). A 1024 m halo cut it to 0–1 (max 0.3 m). Values still match exactly on both
    sides of the edge; per-segment water (what `creekAt` and drawing read) still falls.
  - Remaining: water ribbons + `waterAt` creeks (threejs-water), demo opt-in (CreekTiles prefetch in demo-world for
    vanilla + R3F), scatter clearing check, shots, gate 110.

- **2026-12-13** — Slices 3–5 on main. All boxes ticked.
  - `a8cf2eb5` feat(biomes): the creek's water surface is the same at every level of detail. A channel narrower than
    three vertex spacings is widened and made shallower, but never above its water. `creekLocal` is exported (planet:
    gnomonic projection of the main frame, within 60° of its centre).
  - `070445dd` feat(water): `Rivers` draws creek ribbons (one mesh per 1 km creek tile within `maxDistance`, built once
    the tile and its 8 neighbours are routed; `CreekTiles` prefetch on the pool, `pool` option on `Rivers` and
    `<Rivers>`) with the `'flow'` material. `waterAt` returns `kind: 'creek'` for a `World` source.
  - `09492149` fix(water,biomes): creek ribbons have their own foam width (0.05: white only at the edges), and widened
    channels are less wet, so there is no 10 m mud strip at 200 m.
  - `b1d760bb` fix(grass): [grass 29](../../grass/no-milestone/issues/29-a-tile-whose-centre-is-a-hole-rebuilds-every-frame-at-any-height.md).
    A grass tile whose centre is a hole was rebuilt every frame under a high camera. It caused the gate's orbit
    regression (below).
  - `81d608a6` feat(demo): the scatter pages turn creeks on (`?nocreeks` turns them off). Trees, shrubs and rocks
    skip channels (worker veg rules); grass gets density 0 there.
  - Shots: `~/.cache/threejs-worldgen-coord/shots/forest-120/` (the coordinator's cache, not the repo).
    `run2/{vanilla,react}-webgpu/{gate-ground,creek-ground,creek-200m}.png`. `run1/` also has `vanilla-webgl` and
    `vanilla-nocreeks-webgpu` (same views without creeks). Ground views (`cam=30,17.6,185,70,15.8,222`, seed 11): a
    carved channel with the water ribbon in it, bare of grass and plants. 200 m view (`cam=-60,215,60,50,15.7,210`):
    the creek network as thin ribbons through the forest, no mud strips. Errors [] in every capture.
  - Riparian cover (test "riparian strips raise cover along creeks; the channel itself is bare", plus a probe near
    the gate area on the demo globe): 538 channel points, all cover 0. Bank cover 6–12 m from the channel is 0.677
    with the riparian term and 0.195 without (mean riparian 0.936). Within 700 m of (283, 283), mean cover is 0.510
    with creeks and 0.482 without.
  - Gate 110 (`npm run gate:forest`, baseline `scripts/forest-gate.baseline.json` as on main): **24/24 views pass**,
    errors 0 on every view, both backends (`shots/forest-120/gate3/results.json`). mainMs:

    | view | scatter webgpu | scatter webgl | scatter-r3f webgpu | scatter-r3f webgl |
    | --- | --- | --- | --- | --- |
    | ground | 5.99 | 9.01 | 6.02 | 7.77 |
    | treetop | 5.33 | 7.23 | 6.19 | 7.29 |
    | 500m | 4.75 | 6.38 | 5.38 | 5.66 |
    | 5km | 3.69 | 5.26 | 4.59 | 4.13 |
    | 30km | 2.90 | 3.21 | 2.78 | 3.13 |
    | orbit | 2.54 | 2.86 | 2.44 | 2.91 |

  - The orbit regression and its cause:
    - The first two gate runs failed only `orbit|webgpu`: main 3.87–4.3 ms vs 2.34–2.58 ms, upload +15–20 KB per
      frame. An orbit-only A/B (2 runs each) gave 3.4–3.76 ms with creeks and 2.28–2.33 ms without.
    - A CPU profile of the page at orbit (creeks on vs `?nocreeks`) put the difference in `Grass.update →
      TileStream.buildTile → terrain()`: 350–500 ms per 5 s vs ~8 ms.
    - Cause: a grass tile under the camera's ground point whose centre is a hole (a creek channel under water) was
      treated as level with the camera. It was rebuilt every other frame, 220 km up.
    - Fixed in grass (`b1d760bb`). After the fix, orbit is 2.54/2.44 ms with upload 387.1 KB per frame, the same as
      without creeks.
    - Prefetching creek tiles in the cover reader made no difference (3.48–3.76 ms) and was dropped.
  - Known limits, not in this ticket's acceptance:
    - Each tile routes only its own halo, so a creek can enter the next tile up to `maxBreach` higher (1–2 of 37–72
      edge links, max 1.4 m; see the earlier comment).
    - The L1 (32 m) cover lattice has no riparian term (`creekAt` is only read at level 0).
    - Each worker builds and caches its own creek tiles, and the main thread builds its own on a cache miss (about
      100 ms per tile). The sandbox's main-thread grass samples build them synchronously wherever `Rivers` has not
      prefetched them (above 1 km).
    - On a planet, creeks exist only within 60° of the main frame's centre (no per-face lattices).
    - Ribbons overlap at confluences. *Fixed in [121](121-ponds-marshes-washes.md): tributaries stop at the bank.*
    - `waterAt` gives creek flow only for a `World` source.
    - Planet rivers (not creeks) drift off their channels away from the frame centre: [water 89](../../water/no-milestone/issues/89-planet-rivers-drift-off-their-channels-away-from-the-frame-centre.md).

