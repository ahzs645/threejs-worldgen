# 122: Settlement network in tiles

**Status:** done
**Blocked by:** [111 — Shared world worker pool](111-shared-world-worker-pool.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Build the settlement network in tiles from H3 regions, in the pool. Add `corridorAt` for highways, roads, tracks, rail and power lines. Draw roads, rail and pylons in every demo built on `createDemoWorld`.

## Acceptance

- [x] The network is deterministic per seed and continuous across regions (node test)
- [x] `corridorAt` returns kind, distance and width (highway 40 m, road 20 m, track 6 m, rail 25 m, power line 40 m)
- [x] Roads, rail and pylons are drawn in createDemoWorld pages
- [x] Builds run in the pool; gate 110 passes

## Comments

- **2026-12-13** — Unblocked by 111 (done on main, `05c79aae`). Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-13** — Done. On `main`: `55ec40cb` (share site sampler, cell A*, proximity plan), `c5e0117a` (`NetworkRegions` + `corridorAt`), `26d9a6d9` (network jobs on the shared pool), `b7f613ce` (ribbons stay above coarse terrain levels), `bd90aad8` (demo draws the network), `6ce67f38` (two network jobs at a time, unload above 20 km), `24cf7a75` (props: matrices no longer re-upload every frame), `9d9ec2a6` (pylon re-placement throttle).
  - **API.** `NetworkRegions` (threejs-city) builds H3 res-1 regions (~9 km edge) with a one-ring halo, plus res-0 trunk tiles for highways, rail and power lines routed on res-3 cells. Settlements are local rules, RNG seeded per cell, Christaller blocking; links come from a seeded proximity plan and ellipse-bounded A*; the region owning a link's `from` settlement builds it. `corridorAt(x, z)` → `{ kind, distance, width }` or null (highway 40, road 20, track 6, rail 25, power line 40 m) via `CorridorHash` (256 m buckets, plain arrays, usable inside workers). `NetworkTiles` streams regions around the camera as `city.network` jobs (`runNetworkJob`, `cityJobs`, `threejs-city/worker`) on `WorldWorkers`: two jobs at a time behind terrain and cover, hidden and unloaded above 20 km. It draws ground-draped ribbons (asphalt with lane paint, gravel, ballast with sleepers and rails) and pylons with cables (`Props`). `createDemoWorld` stage 8 uses it in place of the hand-placed power line, as the `city` demo package (`?nocity` turns it off; city pages omit it).
  - **Tests** (`packages/city/test/network-regions.test.ts`): "NetworkRegions builds the same network in any order, from fresh engines", "a link crossing a region border is built identically from both sides" (≥ 6 crossings), "regions built on two pool workers in either order match the main thread", "corridorAt returns the kind, distance and cleared width of the nearest corridor" (all five kinds seen on real links), "settlement densities average the spec near the start (±25 %)". `scripts/no-runtime-random.test.mjs` passes. Props test now asserts matrices are static and only re-flagged on change.
  - **Counts.** Seed 11 within 24 km: 1 city (~695 k), 2 towns, 22 villages, 146 hamlets, 466 farmsteads. 16-seed mean: 1.0 / 2.06 / 20.1 / 156 / 475.
  - **Shots** (`worldseed=11&sun=28,50`, WebGPU drew fine), in `~/.cache/threejs-worldgen-coord/shots/forest-122/`: vanilla `v1-webgpu/town.png`, `town-high.png`, `rail.png`, `rail-near.png`, `v2-webgpu/pylon-span.png`, `powerline-*.png`; R3F `r3f-webgpu/town.png`, `town-high.png`, `rail-near.png`, `pylon-close.png` (`cam=-2160,-74,-4853,-2049,-95,-4953`), `pylon-span.png`, `powerline-*.png`.
  - **Gate 110** (`npm run gate:forest`, baseline untouched): first run 16/24 with upload regressions at 5 km (925 vs 389 KB) and orbit, and main-thread ones on R3F ground. Cause 1: network jobs filled every worker and kept arriving after the camera left. Fixed by capping and unloading. Cause 2: `Props` set `DynamicDrawUsage` on instance matrices, and three re-uploads dynamic attributes every frame. 40 pylons (3680 parts, 4560 cable segments) made that 536 KB/frame. Fixed at the root in props. Final run: **24/24 pass**, exit 0, not under load. 5 km is 407 KB against 389 KB (the ribbons and pylons themselves, within tolerance). Shots in `.../forest-122/gate3`.
  - Out of scope, left for 123: no forest clearing or farmland along corridors yet (trees stand under the line). Filed city 60 for a PopulationOverlay ribbon bug found on the way.
