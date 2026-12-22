# 66: `<GdBuilding assets={…}>` fetches an unused manifest from the site root

**Status:** resolved
**Blocked by:** None (can start immediately)

`<GdBuilding>` given pre-loaded `assets` still called `useGdBuildingAssets('')`, which skipped the GLB load but
fetched the manifest anyway, from its default `manifestUrl` `'/assets/glb/manifest.json'`. That URL is
root-absolute, so on the Pages site (served under `/threejs-worldgen/demo/`) the GD building R3F demo logged
`Failed to load resource: 404 (https://askalice.github.io/assets/glb/manifest.json)`. The page itself rendered fine:
it loads its own manifest relative to the page and passes `assets`.

## Acceptance

- [x] `useGdBuildingAssets` with an empty `type` fetches nothing (`packages/city/src/gd-building-react.tsx`)
- [x] The live `city/react/gd-building-r3f.html` loads with no console errors

## Comments

- **2026-12-13** — Found by a headless check of the live GD building pages for common 134. Fixed in the hook, so every
  `<GdBuilding assets>` caller stops fetching. Type-based callers keep the root-absolute default; pass `manifestUrl`
  when the site isn't served from the root.
- **2026-12-13** — Live check after Pages deployed the fix (`a5de3a48`): `city/react/gd-building-r3f.html` ready at 10 s, 59.8 fps, 0 console errors, brownstone drawn; vanilla 59.9 fps, 0 errors. Shots: `~/.cache/threejs-worldgen-coord/shots/live-gd2/`.
