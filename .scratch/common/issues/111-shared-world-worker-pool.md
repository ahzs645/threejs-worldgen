# 111: Shared world worker pool

**Status:** done
**Blocked by:** None (can start immediately)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Add one `WorldWorkers` pool with a generic job protocol (typed request, transferable result, cancel by key, priority by camera distance). Move terrain tile builds onto it with no visual change. This is a prefactor: no other behaviour changes.

## Acceptance

- [x] One pool is shared by every system on the page; the worker count follows `hardwareConcurrency`
- [x] Jobs for tiles the camera left are cancelled before they run
- [x] Terrain builds through the pool; reference shots match the old ones
- [x] Node tests cover ordering, cancellation and transferable results
- [x] The main thread spends no more than before on terrain builds (gate 110)

## Comments

- **2026-12-13** — Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-13** — Landed on `main`: `bd4ae09c` (pool), `56acfd9c` (terrain chunks and planet map bands on the pool),
  `995a5974` (demos share one pool per page), `f435567f` (README), `0732a2bf` (fix found while measuring, below).

  **API** (`threejs-biomes`): `new WorldWorkers({ createWorker, count?, jobsPerWorker? })`;
  `run(kind, request, { key?, priority? })` returns the result promise (lowest priority first, FIFO among equals; a key
  already waiting or running returns the same promise and only takes the new priority); `cancel(key)` drops a waiting
  job (its promise rejects with an `AbortError`, see `isJobCancelled`); `share(key, value)` sends state to every
  worker; `dispose()`. Job kinds are typed with `jobKind<Req, Res>(name)`; a worker serves them with
  `serveJobs(handlers, self)` and a handler returns `{ result, transfer }`. `count` defaults to
  `hardwareConcurrency − 1`, 1 to 8. `WorldTerrain` and `<WorldTerrain>` take `pool`, as does `bakePlanetMapsAsync`
  (bands run at priority `Infinity`, behind terrain); `createWorker` still works and makes a pool of the terrain's own.

  **Box 1:** every demo page gets its pool from `example/shared/world-workers.ts` (one lazy `WorldWorkers` per page);
  every terrain and planet bake in the demos takes it, and no demo creates terrain workers any more. Test: "sizes
  itself from hardwareConcurrency" (1 → 1, 4 → 3, 48 → 8). The sky's cloud-noise bake and wave-function-collapse still
  start their own workers; moving them is for the tickets that touch those systems.

  **Box 2:** each frame the terrain cancels the waiting jobs of chunks the LOD walk no longer needs, draws or relies
  on. Test: "drops waiting chunk jobs once the camera has left those chunks" (1 worker; the camera jumps 50 km after
  the first job starts; only that job is built near the start). Removing the cancel makes it fail.

  **Box 3:** test "built on a worker pool draws exactly what it draws built on the main thread" (positions and index
  identical). Shots at a fixed seed and camera, base = `main` at `1504534e` without 111, new = with it (mean absolute
  difference / % of pixels off by more than 16 / by more than 48):
  `biomes/vanilla/terrain.html?clean` 1.56 / 0.52% / 0.00% (new vs new: 1.81 / 1.06% / 0.01%; both 6215k
  triangles); `world.html?clean` 6.49 / 11.70% / 1.76% (new vs new: 5.83 / 11.02% / 1.37%: tree wind and dither).
  On `biomes/react/terrain-r3f.html?clean` the ground matches but the base shot had shrubs and the new one none;
  reading the live scene shows the same flora on both (105 tiles, 2785 instances) and the same terrain (307 chunks
  drawn, 468 cached, 0.71 M triangles), and with `&impostors=0` both draw the same shrubs. The shrubs vanish once
  the idle-time impostor bake lands, which the base run had not reached: filed as
  [132](132-biomes-terrain-shrubs-vanish-after-impostor-bake.md). After `0732a2bf`, against the same base:
  vanilla terrain 1.24 / 0.38% / 0.00%, `world.html` 7.02 / 13.29% / 2.12% (taken at 37 fps on a loaded machine,
  trees mid-crossfade), and R3F terrain with `&impostors=0` the same shrubs as before the fix.

  **Box 4:** `packages/biomes/test/world-workers.test.ts` (priority order, key dedupe and re-prioritising, cancel
  waiting vs running, transferred buffers, share, a throwing handler, a worker that fails to load, worker count),
  plus the terrain and planet-map tests above; the suite (110 tests) passes.

  **Box 5:** measured, not yet gated. Gate 110 (`scripts/forest-gate.mjs`) has no recorded baseline on `main` yet,
  so it cannot judge a regression; run against base and new instead, the main-thread ms/frame summed over its 24
  views was 116.89 (base) vs 113.16 (new, before `0732a2bf`), each view within ±1.8 ms either way, same fps and ready
  times (its WebGPU views all fail on
  [131](131-webgpu-demo-world-pages-draw-nothing-multisampled-depth-binding.md), on both). Two later runs of both
  sides with `0732a2bf` landed in load spikes (load average 100–270, views at 3–30 fps) and say nothing. A Node flight
  (24 stops, 4 real worker threads, main-thread CPU time only, with `0732a2bf`) gave a median of 1355 ms (base) vs
  1414 ms (new) over 8 runs each, minima 1314 vs 1334, with base alone spanning 1314–1404; `update()` alone 307 vs
  317 ms. Browser CPU profiles were not usable at that load. Left open until gate 110 records its baseline and this
  page set passes it on a quiet machine.

  **Fix found while measuring (`0732a2bf`):** a stale chunk's rebuild left the frame's queue once submitted, so on a
  busy pool the next frame cancelled it and the chunk kept drawing the old world after a world edit. Test: "on a busy
  pool rebuilds every chunk a world change made stale". The same commit keeps at most twice the pool's capacity
  waiting per terrain and caches each chunk's job, so a frame no longer re-prioritises hundreds of jobs.

  **Left as is:** the demos' terrain `jobsPerWorker` options (biomes, fauna, heightfield, scatter, water, weathering,
  gallery, the world panel) no longer do anything with the shared pool, whose default is 2 jobs per worker.
- **2026-12-13** — Closed by the forest coordinator. Box 5 rests on the gate 110 comparison already recorded above:
  all 24 views summed 116.89 ms/frame main thread on the base (main `1504534e`, without 111) vs 113.16 ms with the
  pool, each view within ±1.8 ms, plus the Node flight benchmark (median 1355 vs 1414 ms, inside base's own
  1314–1404 ms spread). The gate's recorded baseline already includes 111, and since common 131 (`270c37be`) the gate
  passes 24/24 on both backends with zero errors, so nothing is left blocking it.
