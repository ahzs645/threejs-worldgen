# 64: Network jobs route creek tiles along every link

**Status:** ready-for-agent
**Blocked by:** None (can start immediately)

With creeks on (the scatter pages), a `city.network` job that draws its region spends almost all its time routing creek
tiles: the ribbons read `frame.height` at every station, which cuts creek channels and so builds the 1 km creek tile
(plus halo) under every link, tens of kilometres of them for a trunk tile. Each worker builds its own.

Measured in Node (seed 11 demo globe, the start's region and trunk tile, `DEFAULT_CORRIDOR_DRAW`): local 7.2 s and
trunk 40.4 s with creeks on, against 0.22 s and 0.62 s with them off. The page stays smooth (two network jobs at a
time, off the main thread; gate 110 passed with it), but the network shows up late and holds two workers for a minute.

Crossings ([common 124](../../../common/issues/124-crossings.md)) also read `creekAt` along the drawn links, so they
need the same tiles; any fix has to keep crossings exact near the camera.

## Acceptance

- [ ] A drawn trunk job with creeks on costs within 2× of one with creeks off, or its creek work is shared with the
      creek tiles other jobs already build
- [ ] Crossings and ribbons stay identical on every thread and in any build order (existing tests)

## Comments

- **2026-12-13** — With 124's crossings on main (`ef3e4443`): trunk job 40 s, local 5.2 s. Of the trunk's 40 s,
  crossing detection takes 31 s (it touches the creek tiles first; the ribbons after it take 1.6 s on the cached tiles),
  so the cost is still the creek tiles along 486 km of links, now paid in `linkCrossings` instead of `frame.height`.
  `creekAt` returns `Infinity` past each creek's own riparian strip (≥ 10 m), so the 6 m scan cannot skip ahead on it.
