# 141: `check:options` fails: the world panel misses Scatter's `tileReach`

**Status:** resolved
**Blocked by:** None (can start immediately)

Found while finishing [133 — Demo world background trees follow the cover field](133-demo-world-trees-follow-cover.md).
`npm run check:options` exits 1 on `main` at `8cfd8e2e`, before any 133 change:

```
✗ worldgen/shared/world.panel.ts threejs-scatter Scatter
    not in the panel: tileReach
✗ worldgen/react/world-r3f.tsx (via worldgen/shared/world.panel.ts) Scatter
    not in the panel: tileReach
```

[115 — Scatter tile pyramid and slabs](115-scatter-tile-pyramid-and-slabs.md) added the `tileReach` setting
(`packages/scatter/src/scatter.ts`, default `[600, 2400]`: where the 256 m and 1 km tile levels start). The world
showcase's panel manifest (`example/worldgen/shared/world.panel.ts`) neither lists it nor skips it with a reason.

## Acceptance

- [x] `world.panel.ts` lists `tileReach` or skips it with a reason (the panel edits scalars only; it is a tuple, like
      `wind.direction`)
- [x] `npm run check:options` exits 0 on `main`

## Comments

- **2026-12-13** — Fixed with 133's push: `world.panel.ts` skips `tileReach` as a tuple (`...tuples('tileReach')`, next
  to the other Scatter skips). `npm run check:options` exits 0 ("skip tileReach: a tuple: this panel edits scalars
  only" on `world.panel.ts` and `world-r3f.tsx`); it exited 1 on `8cfd8e2e` before.
