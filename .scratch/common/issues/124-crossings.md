# 124: Crossings

**Status:** in-progress
**Blocked by:** [120 — Creek tiles](120-creek-tiles.md), [122 — Settlement network in tiles](122-settlement-network-in-tiles.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Where corridors meet creeks, place culverts, fords or bridges depending on corridor kind and creek size.

## Acceptance

- [x] Every corridor–creek crossing gets a crossing
- [x] Small creeks under tracks use fords, under roads culverts; large ones get bridges
- [ ] No road dips under water and no bridge floats (shots)

## Comments

- **2026-12-13** — Unblocked by 120 (done, `093c36ab`). Claimed by the forest coordinator; a delegated agent is on it.
- **2026-12-13** — Built (`feec65d7`, `ac8eef7c`, `ef3e4443`, docs `97d29c3f`, all on main).
  - **Design.** `packages/city/src/crossings.ts`: `linkCrossings(link, world, frame, surface)` scans a link's centre
    line every 6 m with `creekAt`, finds each nearest approach under the channel's half-width and picks the rule
    (`crossingType`): creeks ≥ 1.8 m get a bridge; narrower ones a ford under tracks and a culvert under roads,
    highways and rail. A track's small creek that a neighbouring crossing's ramp already carries it over gets a culvert
    (`raisedOver`). Heights in one place, `crossingTop`: bridges (highest water under the footprint + 0.5 m clearance +
    0.45 m deck) and culverts (pipe + 0.35 m cover, ≥ water + 0.3 m) are level over the footprint and ramp down at the
    kind's grade (highway 4 %, road 6 %, track 12 %, rail 2 %) as far as `crossingReach`; a ford's track is the plane
    best fitting the water under it, falling downstream, raised to clear all of it. It only ever lifts the surface.
    Pure function of link and world, run inside the existing `city.network` job (WorldWorkers): identical in any worker,
    on the main thread and in any tile order (test). Drawn into the corridor ribbon buffer (no new draw calls):
    embankments (kind 4), bridge deck/parapets/abutments and culvert headwalls (5, concrete), pipe bores (6), wet ford
    gravel (track kind + up to `FORD_WET`, dry washes stay dry). No bridge/culvert mesh existed to reuse (city bridges
    are coupled to `RoadGraph`; no props), so they are built from the ribbon rows. Vanilla and R3F share
    `createDemoWorld`'s `NetworkTiles`, so both get it; `NetworkTiles.crossings` lists the loaded ones.
  - **Numbers** (seed 11 demo globe, start's links cut to 6 km, Node test): 147 centre-line channel runs, 147 crossings:
    track ford 84, track bridge 53, track culvert 3, road culvert 5, road bridge 2. 572 ribbon vertices over channels,
    none under water; culvert/bridge ones ≥ 0.3 m over it; worst ford track 0.76 m above its water (a creek stepping
    down under the track). Trunk tile (486 km of highway/road/rail): 649 crossings (highway 36 bridge / 103 culvert,
    road 51 / 157, rail 80 / 221); job 40 s (as before crossings; detection 31 s is mostly building creek tiles the
    ribbons then reuse), 375k vertices (82k before). Local region job 5.2 s, 59k vertices, 251 crossings.
  - **Fixed on the way:** ramps ran along the whole link (a bridge 680 m on lifted a track 40 m); fords were level at the
    highest water (up to 2.4 m over a steep channel); toe and ramp ground sampling cost 133 s on the trunk tile.
  - **Checks:** `npm test` 998/998, `npx tsc --noEmit` clean, biome clean on changed files. `npm run gate:forest --
    --lock-wait 3600` on `97d29c3f`: 40/40 views pass, WebGPU and WebGL, fps 45.3 (gallery overview, WebGL) to 60;
    scatter views ≥ 56.
  - **Filed:** [city 63](../../city/no-milestone/issues/63-network-links-run-under-river-water.md) (links under river
    water), [city 64](../../city/no-milestone/issues/64-network-jobs-route-creek-tiles-along-every-link.md) (network jobs
    pay for creek tiles along every link), [city 65](../../city/no-milestone/issues/65-network-links-run-through-ponds.md)
    (links through 121's ponds).
  - **Shots pending (box 3 open).** Five `flock -w 1800` waits on the GPU lock (2.5 h in all) timed out
    behind other batches; nothing was captured. The job is ready: `~/.cache/threejs-worldgen-coord/forest-124-shots.sh`
    (own Vite on 5324, scatter vanilla + R3F on WebGPU, WebGL spot checks; shots to `shots/forest-124/`). Cameras
    (`?worldseed=11&sun=35,210&cam=…`, absolute local y): road culvert `-2170.8,-86.8,-4347.9,-2176.0,-90.2,-4357.2`,
    road bridge `-3146.5,-93.9,-4062.2,-3152.0,-97.3,-4072.5`, track bridge
    `-2081.5,-79.6,-4188.8,-2086.0,-83.0,-4195.0`, track ford `-2579.9,-85.7,-4117.1,-2583.5,-88.1,-4114.8`. The heights
    the shots are to show are covered by the Node test (no ribbon vertex under water; abutments buried at both ends).
- **2026-12-13** — Coordinator's shot attempts for box 3, still no images:
  1. The script pointed at the 124 agent's worktree, which was removed when the task ended, and Vite refused a second
     dev server in the fallback checkout (`vite:command-lock`). Stopped.
  2. Re-run from the coordinator's checkout with `--bypass-lock`: it waited ~1.5 h for the GPU lock, then ran ~30 min
     (culvert and road bridge pages loaded at 55–60 fps, 0 errors) until the 2 h task limit stopped it. No image was
     kept: `demo-shot.mjs --targets` splits its list on commas, so each `cam=` / `sun=` value became its own target
     and the single-file `mv` failed.
  Fixed in both scripts (`forest-124-shots.sh`, `forest-124-shots-main.sh` in the coordinator's directory): commas in
  the query are sent as `%2C`, which `URLSearchParams` decodes. The `-main` copy runs from a checkout the coordinator
  owns. The shots take ~12 min once the lock is held; run under `flock -w 7000` when the queue is short.

